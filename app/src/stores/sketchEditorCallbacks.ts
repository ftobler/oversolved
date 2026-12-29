// Callbacks dispatched from pure-layer store actions back into React state.
// Registered by Part.tsx on mount via setSketchCallback(); torn down on unmount.
// Stored outside Zustand so function references don't pollute serializable snapshots.
// Invariant: onMutation/onRebuild/onExitSketch must be non-null while a sketch
// editing session is active; the remaining slots are optional hooks.
//
// This registry lives in its own module so the callback teardown contract has a
// single owner: the store imports it, and helpers import it, but there is still
// exactly one module-level instance for the app lifetime. It was the private
// `_sketchCbs` const before the store was split; the contract is unchanged.
import type { Mutation, PartDoc, ProjectionMemberReportData, Sketch } from '@/types/cad'
import type { DimensionPick } from '@/registry'
import type { RecordedProjection } from '@/tools/operandProjection'
import type { ProjectionPrelude } from '@/kernel/features/constraintProbe'
import type { DialogState } from './sketchEditorTypes'
import { devOnly } from './stateInvariants'

export interface PlacementBeginOptions {
  adopt?: readonly string[]
}

export const sketchCallbacks: {
  // The mutation sink. It returns the session Result (or null with no document)
  // so an insert can report the ids it created; every caller that does not need
  // them ignores the return. The live feature-handle pump waits on
  // `awaitSolveIdle` instead, never on this return.
  onMutation: ((m: Mutation) => unknown) | null
  onMutationBatch: ((ms: Mutation[]) => void) | null
  // The solve the last mutation requested, for the live feature-handle pump:
  // it keeps one rebuild in flight by awaiting this. Separate from onMutation
  // because the Result the sink returns is not a promise.
  awaitSolveIdle: (() => Promise<void>) | null
  onRebuild: (() => void) | null
  onExitSketch: (() => void) | null
  getSketch: ((featureId: string) => Sketch | null) | null
  // The live document, for the delete action's freeze route: it needs the
  // constraint rows and the solved member report, and this store stays free of
  // the session and the part-editor store. Registered by the Part page's
  // session-port effect.
  getDoc: (() => PartDoc | null) | null
  // The document feature's recorded projections (source, held entity and that
  // entity's declared kind). The solved map carries geometry only, so this is
  // how the projection planner reuses a `projection` whose solve has not
  // landed yet.
  getProjectedSources: ((featureId: string) => readonly RecordedProjection[] | null) | null
  // The kind a B-rep edge query will have in the active sketch, plus whether it
  // is seen end-on. Read from the body dispatch tables and the sketch frame;
  // the dimension tool reads the hover's own kind instead. Absent in a headless
  // store use, where an edge projects with the line default.
  resolveProjectedEdge: ((query: string, featureId: string) => { kind: string; degenerate: boolean } | null) | null
  // Whether an edit transaction is open. A feature arrow's unmount restore
  // must not write into a session that OK, Cancel or a command already closed:
  // it would land as a second undo entry or dirty a rewound document. Absent in
  // a headless store use, where the arrow's own tests keep the restore.
  isEditSessionOpen: (() => boolean) | null
  // The solved face-projection members for one sketch, so the delete action can
  // freeze them without importing the published part-editor store (this store
  // stays free of the session and the solver). Registered by the Part page's
  // session-port effect; null in a headless store use, where a delete freezes
  // nothing.
  getProjectionMembers: ((featureId: string) => Record<string, ProjectionMemberReportData> | null) | null
  // Opens the placement gesture and returns its transaction id (the same id
  // when the call joins an open gesture). `adopt` names existing constraint
  // rows a label edit opens it over, so their value, sign and driven writes
  // join the gesture as an inserted row's do.
  beginPlacement: ((opts?: PlacementBeginOptions) => string | null | void) | null
  commitPlacement: (() => void) | null
  cancelPlacement: (() => void) | null
  // A first length dimension scaled a sketch by `factor` about the sketch-local
  // `centre`: the viewport follows so the picture stays put while the numbers
  // change. Registered by the page (it owns the viewport and the sketch frame);
  // a headless store use has no camera and no port.
  followSketchScale: ((featureId: string, factor: number, centre: [number, number]) => void) | null
  // The authoring gate for a new constraint: true when the add is redundant and
  // must be refused, 'conflict' when the draft is unsatisfied (also refused),
  // 'hold' when it is redundant but satisfied and is worth keeping (one
  // add_constraint with hold: true), null when the mutation layer would drop it
  // (the caller emits nothing, planned projections included), false to author
  // normally. Registered by Part.tsx (it owns the doc and the solver probe); a
  // headless store use has no port and allows every add.
  checkRedundantAdd: ((pending: PendingConstraint) => boolean | null | 'hold' | 'conflict') | null
  // True when an existing dimension must stay driven: asked as if it were added
  // at the end of the sketch, with the row itself removed from the probe copy.
  // The edit dialog presets and locks its toggle from this, the same answer the
  // placement dialog gets from checkRedundantAdd.
  checkConstraintDriven: ((featureId: string, constraintId: string) => boolean) | null
  // Surfaces an authoring refusal the store itself decides on, so it reaches
  // the user through the same message dialog as a command rejection. Null in a
  // headless store use, where there is no dialog to show.
  showMessage: ((payload: SketchMessage) => void) | null
  // The value dialog lives in the UI store (sketchEditorStore). The editor
  // state store reaches it through these ports instead of importing the UI
  // store, which would close an import cycle between the two stores.
  openDialog: ((dialog: DialogState) => void) | null
  closeDialog: (() => void) | null
} = {
  onMutation: null,
  onMutationBatch: null,
  awaitSolveIdle: null,
  onRebuild: null,
  onExitSketch: null,
  getSketch: null,
  getDoc: null,
  getProjectedSources: null,
  getProjectionMembers: null,
  resolveProjectedEdge: null,
  isEditSessionOpen: null,
  beginPlacement: null,
  commitPlacement: null,
  cancelPlacement: null,
  followSketchScale: null,
  checkRedundantAdd: null,
  checkConstraintDriven: null,
  showMessage: null,
  openDialog: null,
  closeDialog: null,
}

/** A would-be add_constraint, before it becomes a mutation: the shape the
 *  redundancy gate answers about. `value`/`pos`/`sign` are what a dimension
 *  carries; the dimension confirm path passes all three so a duplicate
 *  dimension is a real probe candidate (a value-less dimension contributes no
 *  solver rows and can never read redundant). */
export interface PendingConstraint {
  featureId: string
  kind: string
  targets: string[]
  value?: number | string
  pos?: [number, number]
  sign?: number
  driven?: boolean
  /** The projections the add depends on, applied to the probe's draft copy
   *  first so a target that does not exist in the document yet resolves. */
  prelude?: readonly ProjectionPrelude[]
}

/** One user-facing message the store can raise without a command context. */
export interface SketchMessage {
  title: string
  message: string
  variant?: 'info' | 'success' | 'error'
}

export { CANNOT_APPLY_TITLE } from '@/utils/core/applyTitles'

/** Whether an `onMutation` reply says the document refused the change. The sink
 *  returns the session Result for a live document and nothing headless, so the
 *  shape is checked rather than assumed. The sink has already voiced it. */
export function isRefusedResult(result: unknown): boolean {
  return typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === false
}

export function setSketchCallback(key: 'onMutation', cb: ((m: Mutation) => unknown) | null): void
export function setSketchCallback(key: 'onMutationBatch', cb: ((ms: Mutation[]) => void) | null): void
export function setSketchCallback(key: 'awaitSolveIdle', cb: (() => Promise<void>) | null): void
export function setSketchCallback(key: 'onRebuild' | 'onExitSketch', cb: (() => void) | null): void
export function setSketchCallback(key: 'getSketch', cb: ((featureId: string) => Sketch | null) | null): void
export function setSketchCallback(key: 'getDoc', cb: (() => PartDoc | null) | null): void
export function setSketchCallback(key: 'getProjectedSources', cb: ((featureId: string) => readonly RecordedProjection[] | null) | null): void
export function setSketchCallback(key: 'getProjectionMembers', cb: ((featureId: string) => Record<string, ProjectionMemberReportData> | null) | null): void
export function setSketchCallback(key: 'resolveProjectedEdge', cb: ((query: string, featureId: string) => { kind: string; degenerate: boolean } | null) | null): void
export function setSketchCallback(key: 'isEditSessionOpen', cb: (() => boolean) | null): void
export function setSketchCallback(key: 'beginPlacement', cb: ((opts?: PlacementBeginOptions) => string | null | void) | null): void
export function setSketchCallback(key: 'commitPlacement' | 'cancelPlacement', cb: (() => void) | null): void
export function setSketchCallback(key: 'followSketchScale', cb: ((featureId: string, factor: number, centre: [number, number]) => void) | null): void
export function setSketchCallback(key: 'checkRedundantAdd', cb: ((pending: PendingConstraint) => boolean | null | 'hold' | 'conflict') | null): void
export function setSketchCallback(key: 'checkConstraintDriven', cb: ((featureId: string, constraintId: string) => boolean) | null): void
export function setSketchCallback(key: 'showMessage', cb: ((payload: SketchMessage) => void) | null): void
export function setSketchCallback(key: 'openDialog', cb: ((dialog: DialogState) => void) | null): void
export function setSketchCallback(key: 'closeDialog', cb: (() => void) | null): void
export function setSketchCallback(key: keyof typeof sketchCallbacks, cb: unknown): void {
  (sketchCallbacks as Record<string, unknown>)[key] = cb
}

export function getSketchCallback<K extends keyof typeof sketchCallbacks>(key: K): (typeof sketchCallbacks)[K] {
  return sketchCallbacks[key]
}

// The editor-session ports, as one list. openDialog/closeDialog are store
// plumbing registered by sketchEditorStore at module scope, not editor
// session state, so a teardown must leave them live.
const SESSION_CALLBACK_KEYS = [
  'onMutation',
  'onMutationBatch',
  'awaitSolveIdle',
  'onRebuild',
  'onExitSketch',
  'getSketch',
  'getDoc',
  'getProjectedSources',
  'getProjectionMembers',
  'resolveProjectedEdge',
  'isEditSessionOpen',
  'beginPlacement',
  'commitPlacement',
  'cancelPlacement',
  'followSketchScale',
  'checkRedundantAdd',
  'checkConstraintDriven',
  'showMessage',
] as const satisfies readonly (keyof typeof sketchCallbacks)[]

// The canonical callback teardown: editor unmount and the test harnesses drop
// every session port in one place rather than hand-listing slots, so a port
// added here cannot be left pointing at a dead editor.
export function clearSketchCallbacks(): void {
  for (const key of SESSION_CALLBACK_KEYS) sketchCallbacks[key] = null
}

export function requireMutation(name: string): ((m: Mutation) => void) | null {
  const onMutation = sketchCallbacks.onMutation
  if (!onMutation) {
    if (devOnly) console.warn(`[sketchEditorStore] onMutation: callback not registered -- ${name} will be a no-op.`)
  }
  return onMutation
}

// Deletes the given sketch entities with no undo entry. Used when a dimension
// gesture replaces a pick: the projection was scratch work, so neither it nor
// the delete that removes it may appear in the history. The delete joins the
// open placement, which records no entry until the editor commits. No trailing
// cancelPlacement here: the replace path needs the placement baseline to
// survive for the gesture's eventual commit, and the abort path cancels it
// explicitly after this returns.
export function dispatchWithheldDelete(targets: string[]): void {
  const onMutation = sketchCallbacks.onMutation
  if (!onMutation || targets.length === 0) return
  sketchCallbacks.beginPlacement?.()
  onMutation({ type: 'delete', targets })
}

// Entity id of the projection a brep pick targets, from its wire target
// ('entity:<fid>:<eid>' or 'vertex:<fid>:<eid>:xy'). Only a brep pick carries
// the source query, which is what distinguishes it from a plain sketch pick.
export function pickProjectionEntityId(pick: DimensionPick, featureId: string): string | null {
  if (!pick.source) return null
  const parts = pick.target.split(':')
  if (parts[1] !== featureId) return null
  if (parts[0] !== 'entity' && parts[0] !== 'vertex') return null
  return parts[2] ?? null
}
