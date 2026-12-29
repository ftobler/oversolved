// The sheet transaction (spine, K3). Every feature leaf runs inside it while a
// body is tracked, so a leaf that writes the store before it re-seats, deletes
// its tools first, or re-seats several bodies before a later one throws cannot
// leave a half-applied sheet: the whole leaf either commits or is rolled back.
//
// It wraps `dispatchFeature` in `kernel/solverRegistry.ts`, the one place the
// kind, the spec, `featuresById`, the handle table and the store meet. The
// builder stays unaware of sheets. Direct leaf callers (the geometry fuzz chain
// and leaf tests) go through `solveLeafWithSheets`, the same mechanism.

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { PartSolid } from '../types3d'
import type { RefusalHint } from '../errors'
import { constructionUuidToken, makeAncestryQuery } from '../query'
import { snapshotParts } from '../builderSnapshot'
import { resplitPart, splitSolids } from '../features/partSplit'
import { resolvePart } from '../features/shared/partResolution'
import { canonicalFaces } from '../occ/partNames'
import { deriveEdgeNames } from '../occ/constructionLineage'
import { SubShapeMap } from '../occ/subshapeIdentity'
import { mintFaceUuid, sheetEndFacePath } from '../constructionName'
import { copiedCapSides } from '../capSideTags'
import { buildFlatSolid } from './flatSolid'
import { recognizeBody } from './recognizeBody'
import { DEFAULT_K_FACTOR } from './defaultKFactor'
import { applySeedPatch, type SeedPatch } from './sheetFeature'
import { SHEET_POLICY, sheetPolicyRefusal, type SheetRole } from './sheetPolicy'
import { previousIdMap, type RipFaces, type SheetState } from './sheetState'
import { noteForApp, noteText, plainLabels, refusalText } from './sheetMessages'
import type { SheetRefusal, SheetSeed } from './sheetTypes'

/** Owner tag of the transaction's temporary retains. Cannot collide with a
 *  feature id (base64url), the same rule `RESTORE_OWNER` follows. */
export const SHEET_TX_OWNER = '\u0000sheet-tx'

/** A sheet refusal that named elements. The builder copies `hint` onto the
 *  exception result, so the MCP row can expose the queries without parsing the
 *  message. */
class SheetRefusalError extends Error {
  readonly hint?: RefusalHint

  constructor(message: string, hint: RefusalHint | undefined) {
    super(message)
    this.name = 'SheetRefusalError'
    this.hint = hint
  }
}

/** The canonical element indices a refusal names, as the construction-UUID
 *  queries a caller can paste into a later feature. */
function refusalHint(
  refusal: SheetRefusal,
  faceUuids: (string | null)[] | undefined,
  edgeUuids: (string | null)[] | undefined,
): RefusalHint | undefined {
  const query = (uuid: string | null | undefined): string | null =>
    uuid === null || uuid === undefined ? null : makeAncestryQuery([constructionUuidToken(uuid)])
  const faces = refusal.faces.map((index) => query(faceUuids?.[index]))
    .filter((entry): entry is string => entry !== null)
  const edges = refusal.edges.map((index) => query(edgeUuids?.[index]))
    .filter((entry): entry is string => entry !== null)
  if (faces.length === 0 && edges.length === 0) return undefined
  return { code: refusal.code, queries: [...faces, ...edges], faces, edges }
}

type Dict = Record<string, unknown>

/** The one feature result shape the dispatcher returns. */
export type LeafResult = Dict

export interface SheetTxContext {
  oc: OccModule
  scope: DisposeScope
  table: HandleTable
  store: Record<string, PartSolid>
  featureId: string
  kind: string
  // The canonical params under the kind's own key.
  params: Dict
  featuresById: Record<string, Dict>
}

/** Kinds that arm the transaction on their own, before any part is tracked. A
 *  sheet feature joins this set so its own refusal runs under the transaction's
 *  rollback even when its body is not tracked. */
const SHEET_KINDS: ReadonlySet<string> = new Set([
  'sheet_metal_start', 'sheet_metal_end', 'sheet_edge_flange', 'sheet_bend',
])

function trackedParts(store: Record<string, PartSolid>): boolean {
  return Object.values(store).some((part) => part.sheet !== undefined)
}

/** Replace the body's shape with the flat solid an End with `result: flat`
 *  leaves behind, registering faces and edges by construction. Faces keep
 *  their folded UUID where one flat face carries it, while each piece of a face
 *  that came out in several (and a face with no source) mints an End-scoped role
 *  UUID. Edge names still derive from the folded face identities so a
 *  former folded edge keeps its UUID. */
function installFlatEnd(
  ctx: SheetTxContext,
  partId: string,
  record: PartSolid,
  state: SheetState,
): void {
  const { oc, scope, table, store, featureId } = ctx
  if (record.shape === null) throw new Error('the sheet has no solid to flatten')
  const foldedShape = table.get<OccShape>(record.shape)
  const flat = buildFlatSolid(oc, scope, { sheet: state, foldedShape })
  const faces = canonicalFaces(oc, scope, flat.shape)
  if (flat.faceSource.length !== faces.length || flat.facePath.length !== faces.length) {
    throw new Error('the flat result does not match its face names')
  }
  const oldFaceAncestry = record.face_ancestry ?? {}
  const oldEdgeAncestry = record.edge_ancestry ?? {}
  const oldFaceCapAncestry = record.face_cap_ancestry ?? {}
  const oldFaceOwner = record.face_owner ?? {}
  const oldEdgeOwner = record.edge_owner ?? {}
  const faceNames = new SubShapeMap<string>()
  const sourceNames = new SubShapeMap<string>()
  const derivedFaceOwner: Record<string, string> = {}
  const derivedFaceAncestry: Record<string, string[]> = {}
  const faceAncestry: Record<string, string[]> = {}
  const faceCapAncestry: Record<string, string[]> = {}
  const faceOwner: Record<string, string> = {}
  const used = new Set<string>()
  const prefer = new Set<string>()
  const whole = (source: string): boolean => flat.faceSource.indexOf(source) === flat.faceSource.lastIndexOf(source)
  faces.forEach((face, index) => {
    const source = flat.faceSource[index] ?? ''
    const path = flat.facePath[index] ?? ''
    let uuid: string
    if (source !== '' && whole(source)) {
      uuid = source
    } else {
      const rolePath = path !== '' ? path : source !== '' ? `split|${source}` : 'flat'
      uuid = mintFaceUuid(sheetEndFacePath(featureId, rolePath))
      if (used.has(uuid)) {
        throw new Error(`the flat result has two faces with the same role path: ${rolePath}`)
      }
      prefer.add(uuid)
    }
    used.add(uuid)
    faceNames.set(face, uuid)
    // Edges derive from the folded face identity when there is one, so all
    // split pieces of a folded side face still derive the folded edges.
    const sourceName = source !== '' ? source : uuid
    sourceNames.set(face, sourceName)
    if (source !== '' && oldFaceAncestry[source] !== undefined) {
      // A piece of a folded face is another face than the folded one.
      faceAncestry[uuid] = prefer.has(uuid)
        ? copiedCapSides(oldFaceAncestry[source], featureId, uuid)
        : [...oldFaceAncestry[source]]
      derivedFaceAncestry[source] = [...oldFaceAncestry[source]]
    }
    if (source !== '' && oldFaceCapAncestry[source] !== undefined) {
      faceCapAncestry[uuid] = [...oldFaceCapAncestry[source]]
    }
    if (source !== '' && oldFaceOwner[source] !== undefined) {
      faceOwner[uuid] = oldFaceOwner[source]
      derivedFaceOwner[source] = oldFaceOwner[source]
    } else if (prefer.has(uuid)) {
      faceOwner[uuid] = featureId
      derivedFaceOwner[uuid] = featureId
    }
  })
  const derived = deriveEdgeNames(oc, scope, flat.shape, sourceNames, derivedFaceAncestry, {
    faceOwner: derivedFaceOwner,
    prefer,
  })
  const edgeOwner = { ...derived.edgeOwner }
  const edgeAncestry: Record<string, string[]> = {}
  for (const uuid of derived.edgeNames.values()) {
    if (oldEdgeOwner[uuid] !== undefined) edgeOwner[uuid] = oldEdgeOwner[uuid]
    if (oldEdgeAncestry[uuid] !== undefined) edgeAncestry[uuid] = [...oldEdgeAncestry[uuid]]
    else if (derived.edgeAncestry[uuid] !== undefined) edgeAncestry[uuid] = [...derived.edgeAncestry[uuid]]
  }
  record.modified_by.push(featureId)
  record.brep_diff = null
  record.brep_new = null
  const ids = resplitPart(oc, scope, table, store, record, flat.shape, featureId, {
    faceNames,
    edgeNames: derived.edgeNames,
    faceAncestry,
    edgeAncestry,
    capAncestry: faceCapAncestry,
    faceOwner,
    edgeOwner,
  })
  if (ids.length !== 1 || ids[0] !== partId) {
    throw new Error(`the flat result split the sheet into ${ids.length || 0} bodies`)
  }
}

/** The body ids a feature's own refs name, and how each took part. Resolving a
 *  ref is cheap and spec-only, so a body-mode pattern of a tracked body is
 *  caught even when the source body itself did not change. Exported so the
 *  pattern subject's role rule is pinned directly: the transaction also catches a
 *  reshaped tracked body through its store diff, which cannot tell a source from
 *  a merge target. */
export function partRoles(kind: string, params: Dict, store: Record<string, PartSolid>): Map<string, SheetRole> {
  const roles = new Map<string, SheetRole>()
  /** Name every part a ref (or ref list) resolves to. A part already named keeps
   *  the role that named it first, so a target naming the source leaves it the
   *  source. */
  const named = (role: SheetRole, refs: unknown): void => {
    const list = Array.isArray(refs) ? refs : refs === undefined || refs === null ? [] : [refs]
    for (const ref of list) {
      if (typeof ref !== 'string' || ref === '') continue
      try {
        const id = resolvePart(ref, store).id
        if (!roles.has(id)) roles.set(id, role)
      } catch {
        // A ref that names no body cannot name a tracked one.
      }
    }
  }
  if (kind === 'boolean') {
    named('target', params.target)
    named('tool', params.tools)
  } else if (kind === 'split' || kind === 'delete_body' || kind === 'transform') {
    named('target', params.bodies)
  } else if (kind === 'mirror') {
    named('target', params.subject === 'feature' ? params.target_body : params.body)
  } else if (kind === 'linear_pattern' || kind === 'circular_pattern'
    || kind === 'curve_pattern' || kind === 'instance_pattern') {
    if (params.subject === 'feature') {
      named('target', params.target_body)
    } else {
      named('source', params.source_body)
      // A Part-subject add fuses its array into the merge target and consumes
      // the source into it, so the target is a touched part too: a tracked sheet
      // in either role must be refused, not reshaped behind the recognizer.
      if ((params.operation ?? 'add') === 'add') named('target', params.target_body)
    }
  }
  return roles
}

/** The part ids a leaf result reports, in result order. */
function reportedParts(result: LeafResult): string[] {
  const ids: unknown[] = Array.isArray(result.body_ids)
    ? result.body_ids
    : result.body_id === undefined ? [] : [result.body_id]
  return ids.filter((id): id is string => typeof id === 'string' && id !== '')
}

/** Run `leaf` inside the sheet transaction. The result is the leaf's own, with
 *  the recognition notes merged into `solver_note` on commit. */
export function runSheetTransaction<R extends LeafResult>(ctx: SheetTxContext, leaf: () => R): R {
  const armed = SHEET_KINDS.has(ctx.kind) || trackedParts(ctx.store)
  if (!armed) return leaf()

  const { table, store, featureId } = ctx
  // A feature solves once per build, so a handle registered under this feature
  // id before the leaf ran cannot be live. If that ever changes, the leaf's own
  // new handles are the live-handle difference instead of the whole owner tag.
  const ownedBefore = new Set(
    table.liveHandles()
      .filter((entry) => entry.owners.includes(featureId))
      .map((entry) => entry.handle),
  )
  const liveBefore = new Set(table.liveHandles().map((entry) => entry.handle))
  const before = snapshotParts(store, (shape) => {
    table.retain(shape, SHEET_TX_OWNER)
    return shape
  })
  const roles = partRoles(ctx.kind, ctx.params, before)

  const rollback = (): void => {
    // Drop every handle the leaf minted, whatever owner it credited. A leaf
    // does not always register under its own feature id (the add path credits
    // the producing feature), so the live-handle difference is the reliable
    // set; `ownedBefore` is kept as the documented invariant check.
    void ownedBefore
    for (const entry of table.liveHandles()) {
      if (liveBefore.has(entry.handle)) continue
      for (const owner of entry.owners) table.releaseFor(entry.handle, owner)
      while (table.has(entry.handle)) table.release(entry.handle)
    }
    // Restore the records and the key set, then drop the transaction's claims.
    for (const id of Object.keys(store)) {
      if (!(id in before)) delete store[id]
    }
    // A leaf that re-seated a body released the producing feature's claim on the
    // superseded handle. Restore that claim when the leaf dropped it, or the
    // restored record points at a handle only the transaction keeps alive, and
    // releasing the transaction's claim would finalize it.
    const owners = new Map(table.liveHandles().map((entry) => [entry.handle, new Set(entry.owners)]))
    for (const [id, record] of Object.entries(before)) {
      store[id] = record
      const shape = record.shape
      if (shape === null) continue
      const producer = record.modified_by[record.modified_by.length - 1] ?? record.created_by
      const live = owners.get(shape)
      if (live === undefined || live.has(producer)) continue
      table.retain(shape, producer)
      live.add(producer)
    }
    table.releaseOwner(SHEET_TX_OWNER)
  }

  let result: LeafResult
  try {
    result = leaf()
  } catch (e) {
    rollback()
    throw e
  }

  // Touched bodies: a tracked body whose shape moved, whose history grew, whose
  // own feature ref names it, or that vanished, plus the start's target.
  const touched: { id: string; role: SheetRole }[] = []
  for (const [id, record] of Object.entries(before)) {
    // Only a tracked sheet is re-checked; an ended body carries no sheet.
    if (record.sheet === undefined) continue
    const now = store[id]
    const role = roles.get(id)
    if (now === undefined) {
      touched.push({ id, role: role ?? 'vanished' })
      continue
    }
    if (role !== undefined || now.shape !== record.shape
      || now.modified_by.length > record.modified_by.length) {
      touched.push({ id, role: role ?? 'target' })
    }
  }
  if (ctx.kind === 'sheet_metal_start') {
    for (const id of reportedParts(result)) {
      if (!touched.some((entry) => entry.id === id)) touched.push({ id, role: 'target' })
    }
  }

  const notes: string[] = []
  const appNotes: string[] = []
  const nextStates: [string, SheetState][] = []
  // End converts the sheet back into an ordinary part: pick the B-rep the
  // body continues with, then remove the sheet state (K4). No recognition runs.
  const endSheet = isDict(result.endSheet) ? result.endSheet : undefined
  try {
    if (endSheet !== undefined) {
      const partId = typeof endSheet.body === 'string' ? endSheet.body : ''
      const record = store[partId]
      const state = record?.sheet
      if (record === undefined || state === undefined) {
        throw new Error('the sheet this End names is no longer in the document')
      }
      const decision = SHEET_POLICY[ctx.kind as keyof typeof SHEET_POLICY]
      if (decision === 'refused') throw new Error(sheetPolicyRefusal(ctx.kind, ctx.params))
      if (endSheet.result === 'flat') installFlatEnd(ctx, partId, record, state)
      delete record.sheet
    }
    for (const { id, role } of touched) {
      const record = store[id]
      const policy = SHEET_POLICY[ctx.kind as keyof typeof SHEET_POLICY]
      const decision = typeof policy === 'function'
        ? policy(ctx.params, role, ctx.featuresById)
        : policy
      if (decision === 'refused') throw new Error(sheetPolicyRefusal(ctx.kind, ctx.params))
      // A tracked body the feature consumed outright ends its tracking with it
      // (a boolean tool already refused above; this is delete_body).
      if (record === undefined) continue
      if (record.shape === null) continue
      const shape = table.get<OccShape>(record.shape)
      const solids = splitSolids(ctx.oc, ctx.scope, shape)
      // A leaf that went through `resplitPart` has already broken the split
      // result into sibling bodies, so the parent's own shape is one solid; the
      // siblings are the new store records this feature minted from it.
      const siblings = Object.keys(store).filter(
        (sid) => !(sid in before) && store[sid].split_from?.body === id,
      )
      const pieceCount = solids.length + siblings.length
      if (pieceCount > 1) {
        throw new Error(
          `this feature splits the sheet into ${pieceCount} bodies; a tracked body cannot be split`,
        )
      }
      const seed = nextSeed(record, result)
      const recognition = recognizeBody(ctx.oc, ctx.scope, { solid: record, shape }, seed)
      if (!recognition.ok) {
        throw new SheetRefusalError(
          // The hint names the faces and edges; the text is what the app shows.
          refusalText(recognition.refusal, plainLabels),
          refusalHint(recognition.refusal, recognition.face_uuids, recognition.edge_uuids),
        )
      }
      // The start leaf reports the cut faces; a later recognition keeps the
      // model's rip walls but not the relief faces, so carry them forward.
      const ripFaces = (result.rip_faces as RipFaces[] | undefined) ?? record.sheet?.rip_faces
      const state: SheetState = {
        start: record.sheet?.start ?? ctx.featureId,
        seed: { ...seed, previous: previousIdMap(recognition.model) },
        model: recognition.model,
        flat: recognition.flat,
        notes: recognition.notes,
        roles: recognition.roles,
        face_uuids: recognition.face_uuids,
        edge_uuids: recognition.edge_uuids,
        ...(ripFaces !== undefined && { rip_faces: ripFaces }),
      }
      nextStates.push([id, state])
      for (const note of recognition.notes) {
        notes.push(noteText(note))
        appNotes.push(noteForApp(note, recognition.flat, recognition.edge_uuids))
      }
      // The Convert form shows what leaving a field empty would deduce, from
      // this same solve: no second build and no number the form invents. A
      // leaf that reports the radius it actually used (the edge flange) keeps
      // that value rather than the model's default deduction.
      result.thickness ??= recognition.model.thickness
      result.bend_radius ??= recognition.model.default_radius
    }
    for (const [id, state] of nextStates) store[id].sheet = state
  } catch (e) {
    rollback()
    throw e
  }

  if (notes.length > 0) {
    const existing = typeof result.solver_note === 'string' && result.solver_note !== ''
      ? [result.solver_note]
      : []
    result.solver_note = [...existing, ...notes].join('; ')
    // The tree row reads its own field: a sheet note is a valid build with a
    // named workaround, so it gets the yellow mark while remaining informational
    // in the drive reply (which reads `solver_note`, with the indices its other
    // tools take). A leaf's own `sheet_note` is kept beside the recognition
    // notes.
    const leafNote = typeof result.sheet_note === 'string' && result.sheet_note !== ''
      ? [result.sheet_note]
      : []
    result.sheet_note = [...leafNote, ...appNotes].join('; ')
  }
  table.releaseOwner(SHEET_TX_OWNER)
  return result as R
}

/** The seed to recognize with: the tracked seed, plus a sheet feature's patch
 *  (phase 6) or the start's initial seed. */
function nextSeed(record: PartSolid, result: LeafResult): SheetSeed {
  const current = record.sheet?.seed
  const patch = isDict(result.seedPatch) ? result.seedPatch as SeedPatch : undefined
  const initial = isSheetSeed(result.initialSeed) ? result.initialSeed : undefined
  const base: SheetSeed = current ?? initial ?? {
    fixed_face: null,
    k: DEFAULT_K_FACTOR,
    thickness: null,
    default_radius: null,
    rips: [],
    previous: { panels: [], bends: [] },
  }
  const label = typeof result.label === 'string' ? result.label : 'sheet feature'
  const patched = patch === undefined ? base : applySeedPatch(base, patch, label)
  // The start's own fixed face and K always win their first recognition: the
  // tracked body has no sheet yet, so there is nothing to carry forward.
  if (current === undefined && initial !== undefined) {
    return { ...patched, previous: { panels: [], bends: [] } }
  }
  return patched
}

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The start leaf's seed, narrowed by the fields every recognition reads. */
function isSheetSeed(value: unknown): value is SheetSeed {
  if (!isDict(value)) return false
  return typeof value.k === 'number'
    && Array.isArray(value.rips)
    && isDict(value.previous)
}

/** The one way a direct leaf caller (the fuzz chain, a leaf test) runs a leaf
 *  under the same gate as production (K4). */
export function solveLeafWithSheets<R extends LeafResult>(ctx: SheetTxContext, leaf: () => R): R {
  return runSheetTransaction(ctx, leaf)
}
