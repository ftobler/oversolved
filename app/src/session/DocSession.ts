import { stringify as stringifyYaml } from 'yaml'
import type { PartDoc, Mutation, PartConstraint, PartFeature, SketchData, SketchFeature } from '@/types/cad'
import { isVertexPointKey } from '@/types/vertexKeys'
import { mutationHandlers } from '@/hooks/mutationDispatch'
import type { MutationContext } from '@/hooks/mutationDispatch'
import {
  brepOperandsForMutations,
  resolveMutationForSession,
} from '@/hooks/mutationDispatch'
import type { FaceBoundaryLookup } from '@/kernel/features/faceBoundary'
import { describeMutation } from '@/utils/core/mutationDescriptions'
import type { EmptyProjectionPolicy } from '@/utils/yamlMutations/emptyProjections'
import { pruneSolveResults } from '@/utils/yamlMutations/solveResults'
import { threePointArcVertexKeys } from '@/utils/yamlMutations/sketchSugar'
import { getIdSource, planFilletCorners } from '@/utils/yamlMutations'
import { warn, MutationRefusal } from '@/utils/yamlMutations/helpers'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { isDimensionKind } from '@/registry/constraintRegistry'
import { MAX_UNDO_DEPTH } from '@/config/undoConfig'
import { unresolvedSelectionAid } from '@/drive/selectionAids'
import type { SeededIdSource } from '@/drive/seededIds'
import { CREATING_MUTATION_TYPES } from '@/types/mutationKinds'
import { reconcileDirty, type DirtyFacts, type DirtyPin } from '@/session/dirty'
import {
  errorResult,
  noOpResult,
  okResult,
  openedResult,
  type OpenedResult,
  type Result,
  type SessionErrorCode,
  type SessionFailure,
  type SessionSuccess,
} from '@/session/result'
import type { SolveOptions, SolveOutcome, SolveScheduler, SolveSchedulerState } from '@/session/SolveScheduler'
import { NO_FALLBACK_BREP_KINDS, featureKindOf } from '@/session/sessionDiff'
import { nonFiniteNumberPath, reconcile } from '@/session/partMutationBridge'
import {
  openPartSession,
  partFailureFromThrown,
  type PartHistoryEntry,
  type PartResult,
  type PartSessionHandle,
} from '@/session/partSession'
import type { PartMutationContext } from '@/persistence/partLoad'
import { installedPartEngineClass } from '@/persistence/partLoad'
import { allConsumedSketchIds } from '@/utils/query/consumedSketches'
import { docVisibleFeatureIds } from '@/utils/featureVisibility'
import { authoredHashOf, docHashOf } from '@/drive/docHash'

// The editor state the session does not own: the rollback bar position and the
// open feature editor are injected so the rollback mirror and the
// transaction-boundary rules keep working without importing a store.
export interface EditorFacts {
  editingFeatureId: string | null
  rollbackPosition: number | null
}

// One durable, replayable doc change: the mutations that produced it and the
// docs on either side, handed to the journal sink synchronously inside the
// apply, before any solve can write back. The sink hashes the docs there, so a
// replay hashing right after its own apply sees the same pre-write-back state.
export interface SessionJournalChange {
  // The document the session was opened on; the sink restarts its generation
  // when this changes, so a journal can never span two documents.
  docId: string | null
  kind: 'mutation' | 'batch'
  payload: Mutation | Mutation[]
  label: string
  beforeDoc: PartDoc
  afterDoc: PartDoc
  // True when a solve was pending or running as this apply landed: the before
  // doc is authored (pre-write-back), and a replay that settles each step will
  // reach a baked state this entry cannot chain onto. False for every apply of
  // a script or CLI run, which settles each step before the next.
  unsettled: boolean
  // The placement transaction the apply landed inside, when one was open. A
  // repro opens the same gesture during replay so its live value writes reset
  // to the same opening snapshot.
  placement?: string
  // The engine's own hashes at the apply edges, read synchronously inside the
  // apply before any settle. The journal prefers them and falls back to hashing
  // the docs for a double or an older host. They are equal to
  // `authoredHashOf(beforeDoc)` and `docHashOf(beforeDoc)` by the phase-1
  // parity, so a recorded hash never moves.
  beforeAuthoredHash?: string
  afterAuthoredHash?: string
  beforeHash?: string
  afterHash?: string
}

// The engine's hashes around one apply, read synchronously so the journal
// records the authored state rather than a settled one.
export interface EngineApplyHashes {
  beforeHash: string
  afterHash: string
  beforeAuthoredHash: string
  afterAuthoredHash: string
}

// The journal's view of the session. The sink is optional, so a session
// without one does no journal bookkeeping at all.
export interface SessionJournalSink {
  // Called synchronously before a mutation set runs, so the journal can open a
  // generation (draw its seed and install its id source) before any handler
  // mints an id, and note the source position the entry will start from.
  onBeforeApply(docId: string | null): void
  onDocChange(change: SessionJournalChange): void
  // The doc moved through a path no mutation can replay (undo/redo, a
  // transaction rewind). The journal restarts its generation from the doc the
  // next change starts from.
  onDocReset(): void
}

// The live document, owned by the adapter until editor-state-one-owner folds it
// in: the session reads and writes through this port, so the loader and the
// solver write-back (the one doc write outside the mutation path) stay visible
// without a second copy that could drift.
export interface DocPort {
  get(): PartDoc | null
  set(next: PartDoc | null): void
}

// The solver's result map. The session prunes it optimistically for
// content-removing edits and hands the pruned snapshots to the re-solve, so it
// reads and writes through the adapter's live copy.
export interface SolveResultsPort {
  get(): Record<string, SketchData>
  set(next: Record<string, SketchData>): void
}

export interface DocSessionDeps {
  cloneDoc: (doc: PartDoc) => PartDoc
  doc: DocPort
  solve: SolveScheduler<PartDoc>
  solveResults: SolveResultsPort
  editorFacts: () => EditorFacts
  // The live unsaved-changes facts (the UI-facing store until
  // editor-state-one-owner folds it in). The session owns the pin and the
  // reconcile decision; the facts are read at pin and reconcile time only.
  dirtyFacts: () => DirtyFacts
  docId?: string | null
  // Supplied by the adapter until editor-state-one-owner owns them; absent
  // means the inspection simply omits the field.
  getValidation?: () => unknown
  getParts?: () => unknown
  // A face projection's member ids are derived at add time from the face's
  // current boundary. The host injects the lookup (UI: the body registry;
  // headless: the last solved bodies), keeping the session free of geometry.
  projectionBoundary?: FaceBoundaryLookup
  // A projection's body source resolves only in the settled solve; the headless
  // host answers from its last build's repository. Absent in the editor and the
  // unit suites, where the document check and the pick's own scene are the gate.
  projectionResolves?: MutationContext['projectionResolves']
  // The journal sink (the part editor, the headless CLI). Absent in the unit
  // suites and the assembly editor: no sink, no bookkeeping. The part editor
  // supplies one in every build, because the recovery autosave borrows its
  // repro tail.
  journal?: SessionJournalSink
  // The id seed the live engine opens with. A host may pass a crypto
  // generation seed; the editor and the suites leave it at zero, and the
  // journal reseeds the engine from its own source before each apply.
  idSeed?: number
  // The history cap, defaulting to the module constant `undoEngine.test` mocks.
  historyCap?: number
  // The engine class, for a host that installed a package the module cannot
  // see; the browser and the Node setup both install it once.
  engineClass?: import('@/wasm-kernel/docWasm').PartLoadEngineClass | null
}

export interface SessionDiagnostic {
  code: SessionErrorCode
  message: string
}

export type TransactionId = string
export type TransactionKind = 'preview' | 'edit' | 'placement'

export interface TransactionSummary {
  id: TransactionId
  kind: TransactionKind
}

export interface BeginOptions {
  // preview: the caller's original doc; cloned here so the transaction owns an
  // independent rewind point. Defaults to the live doc.
  baseline?: PartDoc
  // edit: a suppressed (feature) session folds into one aggregate entry; a
  // sketch session keeps the per-action entries.
  suppressed?: boolean
  // placement: existing constraint ids the gesture adopts (a label edit), so
  // their value, sign and driven writes join it as an inserted row's do.
  adopt?: readonly string[]
}

export interface CommitOptions {
  // preview: the mutation the caller was handed. The label is composed from
  // the part_style diff when there is one; otherwise the entry carries this
  // mutation, so a same-value apply still names what the user did.
  mutation?: Mutation
}

// The per-apply facts a caller may add. The only one today belongs to the
// feature edit's exit press: it commits a focused field's draft on its way out,
// and that draft's own solve would be built at the edit pin and paint the
// truncated stack before the exit's request lands. Everything else about the
// apply (document write, journal entry, dirty flag, event) is unchanged.
export interface ExecuteOptions {
  suppressSolve?: boolean
}

export interface SessionInspection {
  docId: string | null
  dirty: boolean
  featureCount: number
  rollback: number | null
  editingFeatureId: string | null
  history: { undo: string[]; redo: string[] }
  transactions: TransactionSummary[]
  solve: SolveSchedulerState
  validation?: unknown
  parts?: unknown
}

// One history entry as the adapter reads it: the label, the snapshot a move
// restores, and the optional mutation behind the label.
export interface SessionHistoryEntry {
  label: string
  doc: PartDoc
  meta?: Mutation
}

// The events L1 emits. `historyRestored` is an undo/redo move and carries the
// entry the adapter needs for its editor writes; `inSession` says the move
// stayed inside an open unsuppressed session (the editor keeps its feature, and
// the adapter only sweeps the transients the restored doc invalidated).
// `transactionsDropped` is the editor teardown a move (or a blocked move that
// just resolved open work) performs; `changed` is every other observable state
// change, so a useSyncExternalStore adapter can re-render.
//
// `deadMove` tags the one teardown no solve follows: a move that was already
// dead but still committed the open session. The adapter releases a held
// viewport frame then, because nothing else will ever resolve it.
export type SessionEvent =
  | {
    type: 'historyRestored'
    direction: 'undo' | 'redo'
    entry: SessionHistoryEntry
    inSession: boolean
  }
  | { type: 'transactionsDropped'; deadMove?: true }
  | { type: 'changed' }

// The store's rollback bar after a restore, clamped to the restored feature
// list exactly as Part.tsx clamps a loaded doc. Exported pure so the UI
// adapter derives it from an event doc without importing the session.
export function clampRollbackPosition(doc: PartDoc): number {
  const featureCount = doc.features?.length ?? 0
  return Math.min(Math.max(doc.rollback ?? featureCount, 0), featureCount)
}

/**
 * Move an already-appended feature into the slot its add named. Add handlers
 * keep appending, so the flat-log shape stays independent of where the row
 * goes; this is the one place the insertion semantics live, which is what makes
 * a recorded add and its replay agree. A non-integer index is ignored rather
 * than truncated (nothing valid produces one), and an out-of-range index clamps
 * to the neighbours it could have named.
 */
export function insertFeatureAt(doc: PartDoc, featureId: string, insertAt: number): boolean {
  const features = doc.features
  if (!features || !Number.isInteger(insertAt)) return false
  const from = features.findIndex(f => f.id === featureId)
  if (from < 0) return false
  // The bar cannot sit above the built-ins, so an add cannot either. A doc may
  // legitimately have no built-ins (fixtures, hand-authored logs): there the
  // first non-builtin is position 0 and nothing is reserved.
  const firstUserIndex = features.findIndex(f => !BUILTIN_FEATURE_IDS.has(f.id))
  const floor = firstUserIndex < 0 ? features.length : firstUserIndex
  const to = Math.max(floor, Math.min(insertAt, features.length - 1))
  if (from !== to) {
    const [feature] = features.splice(from, 1)
    features.splice(to, 0, feature)
  }
  // True even when the append position already is the target slot: the row
  // exists, it just did not have to move.
  return true
}

// The label a preview commit falls back to when no caller mutation is handed
// in and the part_style diff is empty.
const PREVIEW_COMMIT_FALLBACK: Mutation = { type: 'preview_commit', description: 'apply previewed color' }

// The mutations that can add a doc-addressable id (a feature, an entity, a
// constraint). The id set is only diffed for dispatches that contain one, so
// the drag path pays nothing for a field it can never fill. The list itself
// lives in types/mutationKinds because the headless step outcome needs the same
// creator set to tell a refused creator from a legitimate no-op edit.
// The helpers whose reply lists entities and counts constraints instead of
// naming every constraint id.
const COMPACT_CREATED_TYPES = new Set<Mutation['type']>([
  'add_rect', 'add_center_rect', 'add_ngon',
  // The copy/trim sugar carries a constraint per copy or corner, and a paste
  // carries the clip's whole constraint set; the reply keeps the entity order
  // and collapses those to a count like a rect.
  'mirror_entities', 'pattern_entities', 'paste_sketch_entities', 'fillet_corners',
  // A split names its new pieces and counts the joint ties it authored.
  'split_entity',
  // A trim names the piece a middle cut mints and counts the ties to cutters.
  'trim_entity',
])

function contentIds(doc: PartDoc): Set<string> {
  const ids = new Set<string>()
  for (const feature of doc.features ?? []) {
    ids.add(feature.id)
    for (const id of childIds(feature)) ids.add(id)
  }
  return ids
}

// Entity and constraint ids are scoped to their sketch, so the created-id diff
// below must compare within a feature: an id a new entity shares with an entity
// in another sketch (the collision an unseeded source can mint) is still that
// sketch's new entity and must be reported.
function childIds(feature: PartFeature): Set<string> {
  const ids = new Set<string>()
  if (feature.kind !== 'sketch') return ids
  for (const entity of feature.entities ?? []) ids.add(entity.id)
  for (const constraint of feature.constraints ?? []) ids.add(constraint.id)
  return ids
}

/** The ids of the fixed constraints a freeze added. The plan's reply contract
 *  names those, not the member rows a face freeze also writes, so a freeze step
 *  reports the pins that hold the geometry rather than the baked rows. */
function createdFixedConstraintIds(before: PartDoc, after: PartDoc): string[] {
  const out: string[] = []
  for (const feature of after.features ?? []) {
    if (feature.kind !== 'sketch') continue
    const beforeFeature = before.features?.find(candidate => candidate.id === feature.id)
    const held = new Set(
      beforeFeature?.kind === 'sketch'
        ? (beforeFeature.constraints ?? []).map(constraint => constraint.id)
        : [],
    )
    for (const constraint of feature.constraints ?? []) {
      if (constraint.kind === 'fixed' && !held.has(constraint.id)) out.push(constraint.id)
    }
  }
  return out
}

function createdIdsBetween(before: PartDoc, after: PartDoc): string[] {
  const beforeIds = contentIds(before)
  const beforeChildren = new Map<string, Set<string>>()
  for (const feature of before.features ?? []) beforeChildren.set(feature.id, childIds(feature))
  const created: string[] = []
  for (const feature of after.features ?? []) {
    if (!beforeIds.has(feature.id)) created.push(feature.id)
    if (feature.kind !== 'sketch') continue
    const heldBefore = beforeChildren.get(feature.id)
    for (const entity of feature.entities ?? []) {
      if (!heldBefore?.has(entity.id)) created.push(entity.id)
    }
    for (const constraint of feature.constraints ?? []) {
      if (!heldBefore?.has(constraint.id)) created.push(constraint.id)
    }
  }
  return created
}

/** The id of a Group constraint this apply created, if any. An import_dxf
 *  authors exactly one over its rows; the reply names it beside the entity
 *  count instead of leaving the caller to read the document back. */
function createdGroupId(before: PartDoc, after: PartDoc): string | undefined {
  for (const feature of after.features ?? []) {
    if (feature.kind !== 'sketch') continue
    const beforeFeature = before.features?.find(f => f.id === feature.id)
    const beforeIds = new Set(
      beforeFeature?.kind === 'sketch' ? (beforeFeature.constraints ?? []).map(c => c.id) : [],
    )
    for (const constraint of feature.constraints ?? []) {
      if (constraint.kind === 'group' && !beforeIds.has(constraint.id)) return constraint.id
    }
  }
  return undefined
}

/**
 * The dimensional constraints a step replaced, old id to new id. Only a compact
 * sugar step can do this today: fillet_corners consumes the `length` a trimmed
 * side no longer satisfies and authors the dimension that keeps the size. The
 * reply names both ids because the old one is gone from the document and the
 * caller may need to carry a label or a selection across the step.
 */
function constraintRefKeys(
  _featureId: string,
  entities: readonly { id: string; kind: string }[],
): { kinds: Map<string, string>; ids: string[] } {
  return {
    kinds: new Map(entities.map(entity => [entity.id, entity.kind])),
    ids: entities.map(entity => entity.id).sort((left, right) => right.length - left.length),
  }
}

function normalizeConstraintRef(
  ref: unknown,
  featureId: string,
  entities: readonly { id: string; kind: string }[],
): { id: string; key?: string } | null {
  if (typeof ref !== 'string' || ref.length === 0) return null
  const { kinds, ids } = constraintRefKeys(featureId, entities)
  if (ref.startsWith('$')) {
    const bare = ref.slice(1)
    if (kinds.has(bare)) return { id: bare }
    for (const id of ids) {
      if (!bare.startsWith(id)) continue
      const key = bare.slice(id.length)
      if (isVertexPointKey(key)) return { id, key }
    }
    return null
  }
  if (ref.startsWith('entity:')) {
    const parts = ref.split(':')
    const id = parts.slice(2).join(':')
    return id.length > 0 ? { id } : null
  }
  if (ref.startsWith('vertex:')) {
    const parts = ref.split(':')
    const id = parts[2]
    if (id === undefined || id.length === 0) return null
    return { id, key: parts[3] }
  }
  if (ref.startsWith('@')) return null
  return kinds.has(ref) ? { id: ref } : null
}

function replacedDimensions(
  before: PartDoc,
  after: PartDoc,
  mutations: readonly Mutation[],
): Array<{ from: string; to: string }> | undefined {
  const pairs: Array<{ from: string; to: string }> = []
  for (const feature of after.features ?? []) {
    if (feature.kind !== 'sketch') continue
    const beforeFeature = before.features?.find(f => f.id === feature.id)
    if (beforeFeature?.kind !== 'sketch') continue
    const afterConstraints = feature.constraints ?? []
    const beforeConstraints = beforeFeature.constraints ?? []
    const afterIds = new Set(afterConstraints.map(c => c.id))
    const beforeIds = new Set(beforeConstraints.map(c => c.id))
    const removed = beforeConstraints.filter(
      c => c.kind === 'length' && typeof c.value === 'number' && !afterIds.has(c.id),
    )
    const added = afterConstraints.filter(
      c => isDimensionKind(c.kind) && typeof c.value === 'number' && !beforeIds.has(c.id),
    )
    const entities = feature.entities ?? []
    const kinds = new Map(entities.map(entity => [entity.id, entity.kind]))
    const wholeLineRef = (ref: unknown): boolean => {
      const normalized = normalizeConstraintRef(ref, feature.id, entities)
      return normalized !== null && normalized.key === undefined
        && kinds.get(normalized.id) === 'line'
    }
    const lineEndpointRef = (ref: unknown): boolean => {
      const normalized = normalizeConstraintRef(ref, feature.id, entities)
      return normalized !== null && (normalized.key === 'start' || normalized.key === 'end')
        && kinds.get(normalized.id) === 'line'
    }
    const overallLineDistance = (c: PartConstraint): boolean =>
      c.kind === 'line_distance' && typeof c.value === 'number'
      && ((wholeLineRef(c.a) && lineEndpointRef(c.b))
        || (wholeLineRef(c.b) && lineEndpointRef(c.a)))
    const mutation = mutations.length === 1 && mutations[0].type === 'fillet_corners'
      && mutations[0].featureId === feature.id ? mutations[0] : undefined
    let plannedAdds: Array<{
      kind: string
      targets: string[]
      value?: number
      afterIndex?: number
    }> | null = null
    if (mutation !== undefined) {
      const plan = planFilletCorners(beforeFeature as SketchFeature, mutation.radius, mutation.corners)
      if ('corners' in plan) {
        plannedAdds = plan.addConstraints.map(entry => ({ ...entry }))
        for (const planned of plannedAdds) {
          planned.afterIndex = added.findIndex((candidate, index) => {
            if (plannedAdds!.some(other => other.afterIndex === index)) return false
            if (candidate.kind !== planned.kind) return false
            if (typeof candidate.value !== 'number' || typeof planned.value !== 'number') return false
            if (Math.abs(candidate.value - planned.value) > 1e-9) return false
            if (planned.kind === 'length') {
              const expected = normalizeConstraintRef(
                planned.targets[0], feature.id, entities)
              const actual = normalizeConstraintRef(candidate.target, feature.id, entities)
              return expected !== null && actual !== null && expected.id === actual.id
            }
            if (planned.kind === 'line_distance') {
              const line = normalizeConstraintRef(planned.targets[0], feature.id, entities)
              const point = normalizeConstraintRef(planned.targets[1], feature.id, entities)
              const a = normalizeConstraintRef(candidate.a, feature.id, entities)
              const b = normalizeConstraintRef(candidate.b, feature.id, entities)
              return line !== null && point !== null && a !== null && b !== null
                && a.id === line.id && a.key === undefined
                && b.id === point.id && b.key === point.key
            }
            return false
          })
        }
      }
    }
    const used = new Set<number>()
    for (const old of removed) {
      const oldNormalized = normalizeConstraintRef(old.target, feature.id, entities)
      let index = -1
      if (plannedAdds !== null) {
        const candidates = plannedAdds.filter(entry => {
          if (entry.afterIndex === undefined || used.has(entry.afterIndex)) return false
          if (entry.kind === 'length') {
            const target = normalizeConstraintRef(entry.targets[0], feature.id, entities)
            return oldNormalized !== null && target !== null && target.id === oldNormalized.id
          }
          return entry.kind === 'line_distance' && typeof entry.value === 'number'
            && Math.abs(entry.value - Math.abs(old.value as number)) < 1e-9
        })
        if (candidates[0]?.afterIndex !== undefined) index = candidates[0].afterIndex
      } else {
        if (oldNormalized !== null) {
          index = added.findIndex((c, i) => {
            if (used.has(i) || c.kind !== 'length') return false
            const target = normalizeConstraintRef(c.target, feature.id, entities)
            return target !== null && target.id === oldNormalized.id
          })
        }
        if (index < 0) {
          index = added.findIndex((c, i) =>
            !used.has(i) && overallLineDistance(c)
            && Math.abs((c.value as number) - (old.value as number)) < 1e-9)
        }
      }
      if (index < 0) continue
      used.add(index)
      pairs.push({ from: old.id, to: added[index].id })
    }
  }
  return pairs.length > 0 ? pairs : undefined
}

function dragAnchorFor(m: Mutation): { featureId: string; entityId: string } | undefined {
  // A group move names several members; `drag_anchor` only has to make the
  // session bypass the checkpoint cache, so any member's id works and only its
  // presence matters (the transient field is ignored by the byte solver path).
  if (m.type === 'move_sketch_group') {
    const first = m.members[0]
    return first === undefined ? undefined : { featureId: m.featureId, entityId: first.entityId }
  }
  return m.type === 'move_vertex' || m.type === 'move_vertex_with_constraint'
    || m.type === 'move_entity' || m.type === 'resize_circle'
    ? { featureId: m.featureId, entityId: m.entityId }
    : undefined
}

type AnyHandler = (
  doc: PartDoc,
  m: Mutation,
  ctx?: MutationContext,
) => Mutation | void

// The framework-free L1 session: it owns solve scheduling, the dirty policy,
// the journal sink and the events; the document, history, transactions and
// floor live in the Rust part session behind `deps.doc`. Every doc write goes
// through execute, executeGroup, a transaction boundary or undo/redo. It
// imports no React and no store, so it runs headless in node; the UI adapter
// mirrors its state into React and the stores.
export class DocSession {
  private readonly deps: DocSessionDeps
  private readonly cloneDoc: (doc: PartDoc) => PartDoc
  private readonly listeners = new Set<(event: SessionEvent) => void>()
  private readonly diagnosticsLog: SessionDiagnostic[] = []
  // One Rust session per editor, created lazily from the live document. It
  // owns the history and the open transactions; the TS object stays the object
  // every consumer reads, reconciled from the engine snapshot per version.
  private engine: PartSessionHandle | null = null
  // The transaction facts the dirty policy needs, keyed by the engine id. The
  // engine owns the transactions; this is only the pin taken at begin.
  private readonly txnInfo = new Map<string, {
    kind: 'preview' | 'edit' | 'placement'
    suppressed: boolean
    pin: DirtyPin
  }>()
  // Retained pruned solve results, keyed by feature id, held across the undo
  // boundary. Edits hand their pruned snapshot to their own re-solve, but an
  // undo carries no solve results, so this stash is the one fallback a restored
  // entry can render from when the re-solve fails.
  private restoreStash: Record<string, SketchData> = {}
  private dirtyOverride: boolean | null = null
  private versionCounter = 0
  // A journal replay is running: its entries say what was removed and when, so
  // the write-back must not decide it a second time (see holdDerivedRemovals).
  private derivedRemovalsHeld = false

  constructor(deps: DocSessionDeps) {
    this.deps = deps
    // Capture the injected cloner and call it free. The session invokes it
    // directly for the before-doc copy and the transaction baselines the host
    // hands the engine.
    const cloneDoc = deps.cloneDoc
    this.cloneDoc = doc => cloneDoc(doc)
  }

  getDoc(): PartDoc | null {
    return this.deps.doc.get()
  }

  // ─── Change notification ───

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  // Bumps on every emitted event; the adapter's useSyncExternalStore snapshot.
  version(): number {
    return this.versionCounter
  }

  // The live document version the engine holds, the solver write-back's base.
  docVersion(): number {
    return this.engine?.version() ?? 0
  }

  /** The whole-document hash of the live document: the engine's own when one
   *  is open, the TypeScript function over `getDoc()` otherwise (a unit double
   *  or a session that never applied). */
  docHash(): string | null {
    if (this.engine) return this.engine.hash()
    const doc = this.deps.doc.get()
    return doc ? docHashOf(doc) : null
  }

  /** The authored projection's hash, invariant under the solver write-back.
   *  Same source preference as `docHash`. */
  authoredHash(): string | null {
    if (this.engine) return this.engine.authoredHash()
    const doc = this.deps.doc.get()
    return doc ? authoredHashOf(doc) : null
  }

  // ─── Editing ───

  execute(mutation: Mutation, opts?: ExecuteOptions): Result {
    return this.apply([mutation], false, opts)
  }

  executeGroup(mutations: Mutation[], opts?: ExecuteOptions): Result {
    if (mutations.length === 0) return okResult()
    return this.apply(mutations, true, opts)
  }

  undo(): boolean {
    return this.move('undo')
  }

  redo(): boolean {
    return this.move('redo')
  }

  canUndo(): boolean {
    return this.engine?.canUndo() ?? false
  }

  canRedo(): boolean {
    return this.engine?.canRedo() ?? false
  }

  idle(): Promise<void> {
    return this.deps.solve.idle()
  }

  // Every re-solve outside a mutation rides this: a document load, an edit
  // enter/exit, Rebuild, Clear cache. Routing them all through the scheduler is
  // what keeps pending/idle and inspect().solve honest, so a caller waiting on
  // idle() cannot be released mid-solve. Null means no document is open.
  requestSolve(opts?: SolveOptions): Promise<SolveOutcome> | null {
    const doc = this.deps.doc.get()
    if (!doc) return null
    return this.deps.solve.request(doc, opts)
  }

  // A solve of the current doc with no edit semantics: the adapter's session
  // exit paths (a cancel with no open session) use it to refresh the viewport.
  refreshSolve(): void {
    void this.requestSolve()
  }

  // Drops the retained pre-delete snapshot once a solve genuinely produced a
  // fresh result for it; called by the adapter from the solver's applied-solve
  // hook, after the request-id staleness guard.
  clearStashForSolved(featureIds: string[]): void {
    for (const featureId of featureIds) delete this.restoreStash[featureId]
  }

  // Records a caller-supplied snapshot as an edit entry. The transaction paths
  // push through the engine too; the shared undo-contract suite drives it
  // directly with fixture docs.
  pushUndo(label: string, doc: PartDoc, meta?: Mutation): void {
    let engine = this.ensureEngine()
    if (!engine && installedPartEngineClass()?.open_live !== undefined) {
      // The contract suite pushes onto a history with no live document. The
      // history still has to exist; undo and redo stay no-ops until a doc does.
      const empty: PartDoc = {}
      this.engine = this.createEngine(empty)
      engine = this.engine
    }
    if (engine) {
      engine.pushUndo(label, doc, meta)
      this.pruneTxnInfo(engine)
    }
    this.emit({ type: 'changed' })
  }

  historyEntries(): { undo: readonly SessionHistoryEntry[]; redo: readonly SessionHistoryEntry[] } {
    if (!this.engine) return { undo: [], redo: [] }
    const entries = this.engine.historyEntries()
    return { undo: entries.undo.map(toSessionEntry), redo: entries.redo.map(toSessionEntry) }
  }

  // ─── Transactions ───

  begin(kind: TransactionKind, opts: BeginOptions = {}): OpenedResult {
    const engine = this.ensureEngine()
    if (!engine) {
      const why = kind === 'preview' ? 'preview refused: no document'
        : kind === 'edit' ? 'edit session refused: no document'
          : 'placement refused: no document'
      return this.fault('no-document', why)
    }
    try {
      const id = engine.begin(kind, {
        ...(opts.baseline !== undefined && { baseline: opts.baseline }),
        ...(opts.suppressed !== undefined && { suppressed: opts.suppressed }),
        ...(opts.adopt !== undefined && { adopt: [...opts.adopt] }),
      })
      if (!this.txnInfo.has(id)) {
        this.txnInfo.set(id, { kind, suppressed: opts.suppressed ?? false, pin: this.pinDirty() })
      }
      this.pruneTxnInfo(engine)
      this.emit({ type: 'changed' })
      return openedResult(id)
    } catch (error) {
      const failure = partFailureFromThrown(error)
      return this.fault(failure.code, failure.message)
    }
  }

  commit(id: TransactionId, opts: CommitOptions = {}): Result {
    const engine = this.engine
    const info = this.txnInfo.get(id)
    if (!engine || !info) {
      return this.fault('unknown-transaction', `no open transaction with id '${id}'`)
    }
    let label: string | undefined
    let meta: Mutation | undefined
    if (info.kind === 'preview') {
      const fallback = opts.mutation ?? PREVIEW_COMMIT_FALLBACK
      label = describeMutation(fallback)
      meta = fallback
    } else if (info.kind === 'edit') {
      const featureId = this.deps.editorFacts().editingFeatureId ?? ''
      const mutation: Mutation = { type: 'edit_session', featureId }
      label = describeMutation(mutation)
      meta = mutation
    }
    const reply = engine.commit(id, label, meta)
    if (!reply.ok) return this.fault(reply.code, reply.message)
    this.txnInfo.delete(id)
    this.pruneTxnInfo(engine)
    const current = this.deps.doc.get()
    if (!reply.pushed && info.kind === 'edit' && info.suppressed && current) {
      // A suppressed session that netted to zero pushes no entry, but each of
      // its mutations set the dirty flag on the way through.
      this.reconcile(info.pin, false, current)
    }
    this.emit({ type: 'changed' })
    return okResult()
  }

  cancel(id: TransactionId): Result {
    const engine = this.engine
    const info = this.txnInfo.get(id)
    if (!engine || !info) {
      return this.fault('unknown-transaction', `no open transaction with id '${id}'`)
    }
    const reply = engine.cancel(id)
    if (!reply.ok) return this.fault(reply.code, reply.message)
    this.txnInfo.delete(id)
    this.pruneTxnInfo(engine)
    const current = this.deps.doc.get()
    if (current) {
      const next = this.reconcileEngineDoc(engine, current, 'fresh')
      if (reply.rewound) this.deps.journal?.onDocReset()
      this.reconcile(info.pin, reply.rewound, next)
      void this.requestSolve()
    }
    this.emit({ type: 'changed' })
    return okResult()
  }

  transactions(): TransactionSummary[] {
    if (!this.engine) return []
    return this.engine.transactions().map(txn => ({ id: txn.id, kind: txn.kind }))
  }

  // ─── Dirty policy ───

  isDirty(): boolean {
    return this.dirtyOverride !== null ? this.dirtyOverride : this.deps.dirtyFacts().dirty
  }

  // The dirty decision the last session call produced, if any, handed to the
  // adapter exactly once for the store mirror.
  takeDirtyDecision(): boolean | null {
    const decision = this.dirtyOverride
    this.dirtyOverride = null
    return decision
  }

  // The pin reads the live facts, exactly as the hook's store.pinDirty() did.
  pinDirty(): DirtyPin {
    const facts = this.deps.dirtyFacts()
    return { dirty: facts.dirty, saves: facts.saves }
  }

  // A save landed: the facts now describe the stored bytes.
  noteSaved(): void {
    this.dirtyOverride = null
  }

  // ─── Inspection ───

  diagnostics(): readonly SessionDiagnostic[] {
    return this.diagnosticsLog
  }

  inspect(): SessionInspection {
    const doc = this.deps.doc.get()
    const facts = this.deps.editorFacts()
    const validation = this.deps.getValidation?.()
    const parts = this.deps.getParts?.()
    const history = this.engine?.historyLabels() ?? { undo: [], redo: [] }
    return {
      docId: this.deps.docId ?? null,
      dirty: this.isDirty(),
      featureCount: doc?.features?.length ?? 0,
      rollback: doc?.rollback ?? null,
      editingFeatureId: facts.editingFeatureId,
      history,
      transactions: this.transactions(),
      solve: this.deps.solve.state(),
      ...(validation !== undefined && { validation }),
      ...(parts !== undefined && { parts }),
    }
  }

  // ─── Mutation funnels ───

  private apply(mutations: Mutation[], group: boolean, opts?: ExecuteOptions): Result {
    const current = this.deps.doc.get()
    if (!current) {
      return this.fault('no-document', 'execute called with no document')
    }
    // The union makes a missing handler unreachable inside the app, but the
    // drive surface casts untyped JSON to Mutation. Refuse before any clone,
    // journal entry or id draw, in every build.
    const handlers = mutationHandlers as Record<string, AnyHandler | undefined>
    for (const mutation of mutations) {
      if (!Object.hasOwn(handlers, mutation.type)) {
        return this.fault('unknown-mutation', `no handler for mutation type '${mutation.type}'`)
      }
    }
    const unsyncedRollback = this.unsyncedRollback(mutations)
    if (unsyncedRollback) {
      return this.fault('rollback-unsynced', 'set_rollback dispatched with the rollback store not pre-synced')
    }
    const engine = this.ensureEngine()
    if (!engine) return this.fault('no-document', 'execute called with no document')

    // Everything the host knows before the crossing: a selector that never
    // resolved is loud, a non-finite number cannot cross JSON, and a face
    // projection's derived ids are solved here.
    const resolved: Mutation[] = []
    for (const mutation of mutations) {
      const nonFinite = nonFiniteNumberPath(mutation, 'mutation')
      if (nonFinite !== null) {
        warn(`applyPortedMutation: refusing ${nonFinite}: it is not a finite number`)
        continue
      }
      const unresolved = unresolvedSelectionAid(mutation)
      if (unresolved !== null) {
        throw new Error(`a {selector} pick reached ${unresolved} unresolved; the drive resolves it before the step runs`)
      }
      const one = resolveMutationForSession(mutation, current, {
        projectionBoundary: this.deps.projectionBoundary,
        projectionResolves: this.deps.projectionResolves,
      })
      if (one === null) continue
      resolved.push(one)
    }
    if (resolved.length === 0) return noOpResult()

    // Read the solve state before this apply requests its own solve: a busy
    // solve means the live doc is still authored, which the journal marks.
    const unsettled = this.solveBusy()
    const before = this.cloneDoc(current)
    // The engine's own hashes at the entry edge, read only when a journal sink
    // will record them. The sink hashes synchronously inside this apply, so a
    // version capture would read a doc the settle already wrote back; the
    // engine hash is the authored state the apply is about to change. A
    // journal-less session (the fuzz and action-matrix harnesses, measure and
    // export) must not pay for hashes it discards, nor require a package that
    // predates `authored_hash`.
    const journal = this.deps.journal
    const beforeEngineHashes = journal === undefined
      ? null
      : { beforeAuthoredHash: engine.authoredHash(), beforeHash: engine.hash() }
    journal?.onBeforeApply(this.deps.docId ?? null)
    this.syncEngineSource(engine)
    engine.setContext(JSON.stringify(this.contextFor(resolved)))
    let reply: PartResult
    try {
      reply = group ? engine.executeGroup(resolved) : engine.execute(resolved[0])
    } catch (error) {
      this.syncSourceForward(engine)
      const failure = partFailureFromThrown(error)
      if (failure.code === 'no-document') {
        return this.fault(failure.code, failure.message)
      }
      // The type is known (the pre-check above), so this is a malformed
      // payload: the applier refusal the UI routes to its toast.
      throw new MutationRefusal(failure.message)
    }
    this.syncSourceForward(engine)
    this.pruneTxnInfo(engine)
    if (!reply.ok) {
      if (reply.code === 'no-document') {
        return this.fault(reply.code, reply.message)
      }
      throw new MutationRefusal(reply.message)
    }
    if (reply.noOp) return noOpResult()
    const afterEngineHashes = beforeEngineHashes === null
      ? null
      : { afterAuthoredHash: engine.authoredHash(), afterHash: engine.hash() }
    const engineHashes: EngineApplyHashes | null = beforeEngineHashes === null || afterEngineHashes === null
      ? null
      : { ...beforeEngineHashes, ...afterEngineHashes }

    // The engine recorded and bumped its version; reconcile the snapshot into
    // the caller's object so identity and key order survive.
    const next = this.reconcileEngineDoc(engine, current)
    let nextSolveResults = this.deps.solveResults.get()
    let restorable: Record<string, SketchData> | null = null
    for (const mutation of resolved) {
      const pruned = pruneSolveResults(mutation, nextSolveResults)
      nextSolveResults = pruned.next
      if (pruned.restorable) restorable = { ...(restorable ?? {}), ...pruned.restorable }
    }
    const created = this.createdIdsFor(resolved, before, next, reply.ok ? reply.created : null)
    const withScale = reply.scaled === undefined ? created : { ...created, scaled: reply.scaled }
    const placement = engine.transactions().find(txn => txn.kind === 'placement')?.id
    this.landApplied(before, next, resolved, nextSolveResults, restorable, unsettled, engineHashes, placement, opts)
    return withScale
  }

  // The doc swap and the solve request, shared by every path that lands a
  // mutation set.
  private landApplied(
    before: PartDoc,
    next: PartDoc,
    mutations: Mutation[],
    nextSolveResults: Record<string, SketchData>,
    restorable: Record<string, SketchData> | null,
    unsettled: boolean,
    engineHashes: EngineApplyHashes | null,
    placement: string | undefined,
    opts?: ExecuteOptions,
  ): void {
    // Every doc edit funnels through here, so this is the one place that flags
    // the document as having changes not yet saved.
    this.dirtyOverride = true
    if (nextSolveResults !== this.deps.solveResults.get()) {
      this.deps.solveResults.set(nextSolveResults)
    }
    this.stashRestorable(before, restorable)
    this.deps.doc.set(next)
    // The exit press owns the one solve for its gesture: this apply's own
    // request would be built at the edit pin, and it lands before the exit's
    // request at the restored bar. Only the request is skipped.
    if (opts?.suppressSolve !== true) this.solveAfterMutation(next, mutations, restorable)
    this.reportDocChange(mutations, before, next, unsettled, engineHashes, placement)
    this.emit({ type: 'changed' })
  }

  // Hand one durable apply to the journal sink with the docs as they stood
  // around it, synchronously inside the apply before any solve writes back.
  private reportDocChange(
    mutations: Mutation[],
    before: PartDoc,
    after: PartDoc,
    unsettled: boolean,
    engineHashes: EngineApplyHashes | null,
    placement?: string,
  ): void {
    const journal = this.deps.journal
    if (!journal) return
    const group = mutations.length > 1
    const journaled = mutations.map(journalForm)
    journal.onDocChange({
      docId: this.deps.docId ?? null,
      kind: group ? 'batch' : 'mutation',
      payload: group ? journaled : journaled[0],
      label: describeMutation(mutations[0]),
      beforeDoc: before,
      afterDoc: after,
      unsettled,
      ...(engineHashes ?? {}),
      ...(placement !== undefined && { placement }),
    })
  }

  // Whether a solve is still in flight as an apply lands. One worker, so
  // pending and running are the same slot.
  private solveBusy(): boolean {
    const state = this.deps.solve.state()
    return state.pending || state.running
  }

  private unsyncedRollback(mutations: Mutation[]): boolean {
    const facts = this.deps.editorFacts()
    if (facts.editingFeatureId !== null) return false
    const rollback = mutations.find(m => m.type === 'set_rollback') as
      | Extract<Mutation, { type: 'set_rollback' }>
      | undefined
    return rollback !== undefined && facts.rollbackPosition !== rollback.position
  }

  private createdIdsFor(
    mutations: Mutation[],
    before: PartDoc,
    after: PartDoc,
    replyCreated: string[] | null = null,
  ): SessionSuccess {
    // A freeze's reply names the fixed constraints that now pin the geometry.
    if (mutations.length > 0 && mutations.every(m => m.type === 'freeze_projection')) {
      return okResult(createdFixedConstraintIds(before, after))
    }
    if (!mutations.some(m => CREATING_MUTATION_TYPES.has(m.type))) return okResult()
    const created = createdIdsBetween(before, after)
    const groupId = mutations.some(m => m.type === 'import_dxf')
      ? createdGroupId(before, after)
      : undefined
    const entityIds = groupId === undefined ? created : created.filter(id => id !== groupId)
    const withGroup = (result: SessionSuccess): SessionSuccess =>
      groupId === undefined ? result : { ...result, groupId }
    const vertexKeys = mutations.length === 1 && mutations[0].type === 'add_three_point_arc'
      ? threePointArcVertexKeys(mutations[0].start, mutations[0].through, mutations[0].end) ?? undefined
      : undefined
    if (!mutations.every(m => COMPACT_CREATED_TYPES.has(m.type))) {
      return withGroup(okResult(entityIds, undefined, vertexKeys))
    }
    const createdConstraintIds = new Set<string>()
    for (const feature of after.features ?? []) {
      if (feature.kind !== 'sketch') continue
      const beforeFeature = before.features?.find(f => f.id === feature.id)
      const heldBefore = new Set(
        beforeFeature?.kind === 'sketch' ? (beforeFeature.constraints ?? []).map(c => c.id) : [],
      )
      for (const c of feature.constraints ?? []) {
        if (!heldBefore.has(c.id)) createdConstraintIds.add(c.id)
      }
    }
    const ids = entityIds.filter(id => !createdConstraintIds.has(id))
    // A fillet repeats a merged arc's id so the reply stays one id per corner
    // in corners order; the engine reports that order.
    const filletIds = mutations.length === 1 && mutations[0].type === 'fillet_corners'
      && replyCreated !== null && replyCreated.length > 0
      ? replyCreated
      : ids
    return withGroup(okResult(
      filletIds,
      entityIds.length - ids.length,
      undefined,
      replacedDimensions(before, after, mutations),
    ))
  }

  private solveAfterMutation(
    doc: PartDoc,
    mutations: Mutation[],
    restorable: Record<string, SketchData> | null,
  ): void {
    let opts: SolveOptions
    if (mutations.length > 1) {
      opts = { _suppressFirstSolve: true }
    } else {
      const dragAnchor = mutations.length === 1 ? dragAnchorFor(mutations[0]) : undefined
      opts = { bypassCache: dragAnchor !== undefined, dragAnchor, _suppressFirstSolve: true }
    }
    if (restorable) opts._restoreSolveResults = restorable
    void this.deps.solve.request(doc, opts)
  }

  // ─── Undo / redo ───

  private move(direction: 'undo' | 'redo'): boolean {
    const engine = this.engine
    const current = this.deps.doc.get()
    if (!engine || !current) return false
    const beforeTransactions = engine.transactions()
    const versionBefore = engine.version()
    const moved = direction === 'undo' ? engine.undo() : engine.redo()
    if (!moved) {
      // The move itself was dead, but resolving open work (a suppressed edit's
      // aggregate, a preview commit) still pushed an entry. It is the editor
      // teardown the old engine emitted after the commit, and the state did
      // change, so the adapter has to re-render. No solve follows: the tag lets
      // the adapter release a held viewport frame instead of waiting for one.
      if (engine.version() !== versionBefore) {
        this.pruneTxnInfo(engine)
        this.emit({ type: 'transactionsDropped', deadMove: true })
        this.emit({ type: 'changed' })
      }
      return false
    }
    const last = engine.lastMove()
    const placementPin = last === null
      ? this.cancelledPlacementPin(beforeTransactions, engine)
      : null
    this.pruneTxnInfo(engine)
    if (last) {
      // The editor teardown runs before the doc swap: the page callback still
      // sees the departing document (the old engine emitted it there).
      if (!last.inSession) this.emit({ type: 'transactionsDropped' })
      const next = this.reconcileEngineDoc(engine, current, direction === 'undo' ? 'fresh' : 'snapshot')
      // The restored doc is no longer the saved content, so it counts unsaved
      // until the user saves again.
      this.dirtyOverride = true
      // A history move installs a whole doc no mutation chain produced.
      this.deps.journal?.onDocReset()
      this.emit({
        type: 'historyRestored',
        direction,
        inSession: last.inSession,
        entry: toSessionEntry(last.entry),
      })
      this.emit({ type: 'changed' })
      this.restoreAwareSolve(next)
      return true
    }
    // A placement cancelled by undo: no entry, only the gesture's rewind. The
    // engine bumps its version only when the cancel actually moved the doc.
    const rewound = engine.version() !== versionBefore
    const next = this.reconcileEngineDoc(engine, current, 'fresh')
    if (rewound) this.deps.journal?.onDocReset()
    if (placementPin) this.reconcile(placementPin, rewound, next)
    void this.requestSolve()
    this.emit({ type: 'changed' })
    return true
  }

  private cancelledPlacementPin(
    before: readonly PartTransactionLike[],
    engine: PartSessionHandle,
  ): DirtyPin | null {
    const placement = before.find(txn => txn.kind === 'placement')
    if (!placement) return null
    if (engine.transactions().some(txn => txn.id === placement.id)) return null
    return this.txnInfo.get(placement.id)?.pin ?? null
  }

  private restoreAwareSolve(doc: PartDoc): void {
    const restore: Record<string, SketchData> = {}
    const entryIds = new Set((doc.features ?? []).map(f => f.id))
    for (const [featureId, snapshot] of Object.entries(this.restoreStash)) {
      if (entryIds.has(featureId)) restore[featureId] = snapshot
    }
    const restoreKeys = Object.keys(restore)
    void this.deps.solve.request(doc, restoreKeys.length > 0 ? { _restoreSolveResults: restore } : undefined)
  }

  // ─── Engine plumbing ───

  private ensureEngine(): PartSessionHandle | null {
    if (this.engine) return this.engine
    const doc = this.deps.doc.get()
    if (!doc) return null
    this.engine = this.createEngine(doc)
    return this.engine
  }

  private createEngine(doc: PartDoc): PartSessionHandle {
    const engineClass = this.deps.engineClass ?? installedPartEngineClass()
    if (!engineClass?.open_live) {
      throw new Error('the doc-wasm package has no PartEngine.open_live; run `just wasm`')
    }
    return openPartSession(
      engineClass,
      doc,
      this.deps.idSeed ?? 0,
      this.deps.historyCap ?? MAX_UNDO_DEPTH,
    )
  }

  // Reconcile the engine's snapshot into the caller's live object, so
  // insertion order and array element identity survive. A rewind installs the
  // stored snapshot as a fresh object, exactly as the old History did: the
  // restored document is a whole stored state, not an edit to this one.
  private reconcileEngineDoc(
    engine: PartSessionHandle,
    target: PartDoc,
    mode: 'live' | 'fresh' | 'snapshot' = 'live',
  ): PartDoc {
    const source: PartDoc = JSON.parse(engine.docJson())
    if (mode === 'fresh') {
      // A rewind installs the stored snapshot as a new object, exactly as the
      // old History did: the departing object must stay what the teardown saw.
      this.deps.doc.set(source)
      return source
    }
    if (mode === 'snapshot') {
      // A redo re-applies a newer snapshot to the older object's key order:
      // reconciling a copy reproduces the order the forward edit had, without
      // mutating the object the teardown probe still holds.
      const snapshot = this.cloneDoc(target)
      reconcile(snapshot, source)
      this.deps.doc.set(snapshot)
      return snapshot
    }
    reconcile(target, source)
    return this.publishDoc(target)
  }

  // The adapter's document state is consumed through identity-keyed memos
  // (`useMemo(() => extractFeatures(doc), [doc])`), so a change installs a
  // shallow snapshot: key order and nested row identity survive, while a
  // selector can see that the document moved. `features` and `part_style` are
  // the containers the page's identity memos read, and the in-place reconcile
  // would otherwise leave them with the same identity; part_style's entries
  // are copied too so a memo keyed on one entry moves as well.
  private publishDoc(target: PartDoc): PartDoc {
    const snapshot: PartDoc = {
      ...target,
      ...(target.features !== undefined && { features: [...target.features] }),
      ...(target.part_style !== undefined && {
        part_style: Object.fromEntries(
          Object.entries(target.part_style).map(([id, entry]) => [id, { ...entry }]),
        ),
      }),
    }
    this.deps.doc.set(snapshot)
    return snapshot
  }

  // The journal and the drive install a seeded id source; the engine must draw
  // from the same sequence, then hand the consumed position back so the next
  // apply starts where the recording says.
  private syncEngineSource(engine: PartSessionHandle): void {
    const source = getIdSource()
    if (isSeededSource(source)) {
      engine.reseed(source.seed)
      engine.seekId(source.index())
    }
  }

  private syncSourceForward(engine: PartSessionHandle): void {
    const source = getIdSource()
    if (isSeededSource(source)) source.seek(engine.idCursor())
  }

  private contextFor(mutations: readonly Mutation[]): PartMutationContext {
    const doc = this.deps.doc.get()
    const facts = this.deps.editorFacts()
    return {
      consumedSketchIds: [...allConsumedSketchIds(doc?.features ?? [])],
      visibleFeatureIds: [...docVisibleFeatureIds(doc?.features ?? [])],
      brepOperands: brepOperandsForMutations(mutations),
      editingFeatureId: facts.editingFeatureId,
      rollbackPosition: facts.rollbackPosition,
    }
  }

  private pruneTxnInfo(engine: PartSessionHandle): void {
    const open = new Set(engine.transactions().map(txn => txn.id))
    for (const id of [...this.txnInfo.keys()]) {
      if (!open.has(id)) this.txnInfo.delete(id)
    }
  }

  /**
   * The one non-recording doc write: the solver write-back. The host computes
   * the derived document; the engine type-checks it against its captured base
   * version, bumps its version and records no history entry. `pruneStyle`
   * records which part_style reconciliation the host ran (the headless path
   * prunes consumed bodies, the editor reconciles additively).
   *
   * `removal` is the one authored change such a document may already contain
   * (the empty projections, see emptyProjections.ts). It gets a journal entry
   * and still no undo entry: a replay solves at other moments than the
   * recording did, so only the entry can put the removal in the same place.
   */
  applyDerived(
    doc: PartDoc, baseVersion: number, pruneStyle = false, removal: Mutation | null = null,
  ): boolean {
    const engine = this.ensureEngine()
    const current = this.deps.doc.get()
    if (!engine || !current) return false
    const versionBefore = engine.version()
    const journal = removal === null ? undefined : this.deps.journal
    const before = journal === undefined ? null : {
      doc: this.cloneDoc(current),
      hashes: { beforeAuthoredHash: engine.authoredHash(), beforeHash: engine.hash() },
    }
    const reply = engine.applyDerived(doc, baseVersion, pruneStyle)
    if (!reply.ok) return false
    if (engine.version() === versionBefore) return true
    const next = this.reconcileEngineDoc(engine, current)
    if (removal !== null && before !== null) {
      journal?.onBeforeApply(this.deps.docId ?? null)
      this.reportDocChange([removal], before.doc, next, false, {
        ...before.hashes, afterAuthoredHash: engine.authoredHash(), afterHash: engine.hash(),
      })
    }
    this.emit({ type: 'changed' })
    return true
  }

  /** What a solve of the document as it stands does with the empty projections.
   *  They go only when the whole stack is built and no work is open: a
   *  transaction compares authored content to decide whether it changed
   *  anything, and an open edit is still being typed. The host asks when it
   *  requests the solve and again when the answer lands. */
  emptyProjectionPolicy(): EmptyProjectionPolicy {
    if (this.transactions().length > 0) return 'leave'
    const facts = this.deps.editorFacts()
    if (facts.editingFeatureId !== null) return 'leave'
    const doc = this.deps.doc.get()
    // A bar parked behind the last feature (an undo leaves it there) rolls
    // nothing back.
    const bar = facts.rollbackPosition ?? doc?.rollback ?? null
    if (bar !== null && bar < (doc?.features ?? []).length) return 'leave'
    return this.derivedRemovalsHeld ? 'hold' : 'remove'
  }

  // A journal replay holds the removals: the recorded entries carry them.
  holdDerivedRemovals(held: boolean): void {
    this.derivedRemovalsHeld = held
  }

  // ─── Solve-result retention ───

  private stashRestorable(current: PartDoc, restorable: Record<string, SketchData> | null): void {
    if (!restorable) return
    for (const featureId of Object.keys(restorable)) {
      const kind = featureKindOf(current, featureId)
      if (kind && NO_FALLBACK_BREP_KINDS.has(kind)) {
        this.stashPrunedResult(featureId, restorable[featureId])
      }
    }
  }

  // Capped like the undo stack: beyond MAX_UNDO_DEPTH the oldest entry falls
  // out and the feature renders via the normal re-solve after a successful
  // undo.
  private stashPrunedResult(featureId: string, snapshot: SketchData): void {
    const stash = this.restoreStash
    const keys = Object.keys(stash)
    if (!(featureId in stash) && keys.length >= MAX_UNDO_DEPTH) delete stash[keys[0]]
    stash[featureId] = snapshot
  }

  // ─── Dirty internals ───

  private reconcile(pin: DirtyPin, rewound: boolean, restored: PartDoc): void {
    this.dirtyOverride = reconcileDirty(
      this.deps.dirtyFacts(),
      pin,
      rewound,
      () => stringifyYaml(restored),
    )
  }

  private emit(event: SessionEvent): void {
    this.versionCounter++
    for (const listener of [...this.listeners]) listener(event)
  }

  private fault(code: SessionErrorCode, message: string): SessionFailure {
    this.diagnosticsLog.push({ code, message })
    return errorResult(code, message)
  }
}

interface PartTransactionLike {
  id: string
  kind: 'preview' | 'edit' | 'placement'
}

function toSessionEntry(entry: PartHistoryEntry): SessionHistoryEntry {
  return {
    label: entry.label,
    doc: entry.doc,
    ...(entry.meta !== undefined && { meta: entry.meta }),
  }
}

function isSeededSource(source: ReturnType<typeof getIdSource>): source is SeededIdSource {
  return source !== null
    && typeof source === 'function'
    && 'seed' in source
    && 'index' in source
    && 'seek' in source
}

// The journal records the public payload, not the host-expanded one: the
// drive's DXF parser and text expander fill internal `entities`/`rows` fields
// the catalog does not list, and replay re-derives them from `content`/`text`.
function journalForm(mutation: Mutation): Mutation {
  if (mutation.type === 'import_dxf') {
    const { entities: _entities, ...rest } = mutation as typeof mutation & { entities?: unknown }
    return rest
  }
  if (mutation.type === 'add_text') {
    const { rows: _rows, ...rest } = mutation as typeof mutation & { rows?: unknown }
    return rest
  }
  return mutation
}

export function createDocSession(deps: DocSessionDeps): DocSession {
  return new DocSession(deps)
}
