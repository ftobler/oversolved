import { create } from 'zustand'
import { mergeSnapshot, pickOwnedFields } from '@/stores/storeSnapshot'
import { assemblyHistory, setAssemblyHistoryMirror } from '@/stores/assemblyHistory'
import { useSectionStore } from '@/stores/sectionStore'
import type { HistoryEntry } from '@/session/History'
import type { AssemblyDoc, PartInstance, MateFeature, MateFeatureDef, MateRef, MateRefField, MateAnchorDescriptor, Transform3D, PartResult } from '@/types/cad'
import type { BundleSheet, EdgeCurve } from '@/kernel/partBundle'
import type { AssemblyLeaf } from '@/kernel/assemblyBundle'
import type { AssemblyEntityFacts, AssemblyThreadFaces } from '@/utils/assemblyBodies'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import {
  cycleIndex,
  refFromKey,
  refKey,
  resolveCandidates,
  resolveRevealCandidates,
  sameCandidateSet,
  type EntityMateRefs,
} from '@/utils/anchorCandidates'
import { refFrame, type AnchorDescriptorTable, type AnchorTable } from '@/utils/anchorGizmos'
import { poseAnchorTable } from '@/kernel/anchorPose'
import { findInstance, findMate, type MateParamPatch } from '@/utils/assemblyMutations'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import { reduceEditingSubject, type EditingSubject } from '@/utils/assemblyEditingSubject'
import {
  applyRowRange, pruneRowSelection, withoutRow,
  type AssemblyRowSelection, type AssemblySubject,
} from '@/utils/assemblySelection'
import { runAssemblyOperation } from '@/utils/assemblyOperations'
import { partFreeDof } from '@/utils/core/assemblyStatus'
import { ASSEMBLY_UNDO_LABELS, type AssemblyUndoLabel } from '@/utils/core/assemblyUndoLabels'
import { captureMatePickPatch } from '@/utils/mateCapture'
import { snapPoseForMate, type MateMover } from '@/utils/mateSnap'
import { isMateRefEmpty } from '@/utils/mateKinds'
import { ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'
import type { AssemblyMenuSubject } from '@/utils/assemblyContextMenu'
import type { AssemblyPickPart } from '@/utils/assemblyPick'
import { dropHiddenPicks } from '@/utils/assemblyVisibility'
import type { GizmoDragState } from '@/types/drag'
import {
  composeTransforms, IDENTITY_TRANSFORM, relativeTransform, transformsEqual, type Vec3,
} from '@/utils/transform3d'

/** The mate reference slot a pick currently writes into; null when not authoring. */
export interface MateFieldTarget {
  featureId: string
  field: MateRefField
}

/** The subject options `selectPart` accepts. */
export interface SelectPartOptions {
  from?: 'tree' | 'viewport'
}

// The triad gesture shape lives with the model types, so the pointer adapter
// can read it without importing this store layer. Re-exported for the store's
// renderer callers.
export type { GizmoDragState } from '@/types/drag'

/** One entity the ID buffer found under the cursor, resolver-ordered. */
export interface EntityHit {
  entityKey: string
}

function sameEntityHits(a: readonly EntityHit[], b: readonly EntityHit[]): boolean {
  return a.length === b.length && a.every((h, i) => h.entityKey === b[i].entityKey)
}

function sameAnchorPoint(a: readonly number[], b: readonly number[]): boolean {
  return Math.abs(a[0] - b[0]) <= 1e-6 && Math.abs(a[1] - b[1]) <= 1e-6 && Math.abs(a[2] - b[2]) <= 1e-6
}
import {
  beginPartManipulation,
  beginManipulation,
  canMove,
  commitManipulation,
  DRAG_UNMOVED_EPS,
  dragTranslate,
  gizmoRotate,
  manipulationDelta,
  setDragSolvedPose as setDragSolvedPoseOnSession,
  setDragTarget as setDragTargetOnSession,
  settledTransforms,
  type ManipulationSession,
} from '@/utils/partManipulation'

/** The one gate on opening a drag: here rather than in the pointer adapter, so no
 *  path opens a session on a part its mates hold. */
function partCanMove(doc: AssemblyDoc, handle: string, status: AssemblySolveStatus | null): boolean {
  return canMove(findInstance(doc, handle), partFreeDof(handle, status))
}

/**
 * Whether a triad move must ask for a solve. Returning to the seed after a
 * landed tick still needs one so the solved pose can follow the request back.
 */
function triadDragRequestsSolve(previous: ManipulationSession, next: ManipulationSession): boolean {
  const previousDelta = previous.poseObjective?.delta ?? IDENTITY_TRANSFORM
  const requestedDelta = next.poseObjective?.delta ?? IDENTITY_TRANSFORM
  return (
    !transformsEqual(previousDelta, IDENTITY_TRANSFORM, DRAG_UNMOVED_EPS) ||
    !transformsEqual(requestedDelta, IDENTITY_TRANSFORM, DRAG_UNMOVED_EPS) ||
    !transformsEqual(next.current, next.seed, DRAG_UNMOVED_EPS)
  )
}

/** One undo step as the UI consumes it: the pre-mutation document plus a short
 *  label for the toolbar tooltip. The History entry shape, because the stacks
 *  below are the session History's read mirror (stores/assemblyHistory.ts). */
export type AssemblyUndoEntry = HistoryEntry<AssemblyDoc>

/**
 * One open context menu: where it was opened and what it names. The subject,
 * not a prebuilt item list, so the page re-resolves the items on render and a
 * Fix or Hide toggled elsewhere cannot leave a stale label behind.
 */
export interface AssemblyContextMenu {
  position: [number, number]
  subject: AssemblyMenuSubject
}

export interface AssemblyEditorData {
  doc: AssemblyDoc | null
  instances: PartInstance[]
  mates: MateFeature[]
  // The whole solve verdict, including the per-mate and per-part marks. One
  // field so no consumer re-derives failure from a partial signal.
  solveStatus: AssemblySolveStatus | null
  // Count of applied full solves, not publications and not live drag ticks.
  // The viewport holds its unforced load-time zoom-to-fit until this is no
  // longer zero, so the one fit cannot spend itself on the plane fallback
  // before this document's first solved bodies arrive.
  solveApplied: number
  transforms: Record<string, Transform3D>
  /** Handles whose solved pose moved from the seed the last solve started
   *  from. The bake writes only these; a solve that echoes a part's seed
   *  leaves it out. A fixed part is never here. Undefined means no report
   *  reached the store (a legacy payload), so the bake writes every pose. */
  movedParts?: ReadonlySet<string>
  parts: Record<string, PartResult>
  // Analytic edges of the solved bodies, keyed by the same body id.
  edgeCurves: Record<string, EdgeCurve[]>
  // The flat leaves behind each top-level handle, at solved world poses. A
  // sub-assembly contributes every underlying part, which is what export names
  // instead of the assembly document.
  leaves?: Record<string, AssemblyLeaf[]>
  // Part handle -> each body's flat payload, aligned with the handle's body
  // order (an entry is absent for a body with no flat). Solve data, not view
  // state: it is what `Show flat` and the flat measure read.
  sheets?: Record<string, (BundleSheet | undefined)[]>
  // The measurement facts (raw edges + face facts) of the solved bodies, keyed
  // by the same body id. Optional only so older test payloads and a legacy
  // solve reply still type; the current solve always sets it.
  shapeFacts?: Record<string, AssemblyEntityFacts>
  // The tapped bore faces (cosmetic thread shading) of the solved bodies, keyed
  // by the same body id, in the solved pose. Absent for a body with none.
  threadFaces?: Record<string, AssemblyThreadFaces>
  // Entity pick id -> the mate refs it offers. The Stage 7 pick lookup.
  entityMateRefs: EntityMateRefs
  // Entity pick id -> every ref its hover reveals (a face's boundary edges and
  // corners included). Kept apart from entityMateRefs because highlight,
  // measurement and the ref -> owning-entity readers treat that table as one
  // entity's own refs.
  entityRevealRefs: EntityMateRefs
  // Anchor geometry in each PART frame, by part handle, plus the assembly's own
  // frame (already world space). Never read as world positions: a part is drawn
  // at its drawn pose, which a settling snap or a drag moves ahead of the last
  // solve, so readers pose this table at that pose (`drawnAnchors()` here, the
  // viewport's `drawnPoseTable` memo) through kernel/anchorPose.ts.
  localAnchors: AnchorTable
  // Authoring-only descriptor table keyed like `anchors`: part handle -> anchor
  // id -> the raw descriptor that id was minted from. Kept so a persisted ref
  // whose id went stale can re-find its element by descriptor (lookupAnchor).
  anchorDescriptors?: Record<string, Record<string, MateAnchorDescriptor>>
  // ID-layer registration payloads for the solved scene.
  pickGeometry: AssemblyPickPart[]
  // The solved pose `pickGeometry` was baked at. The ID buffer offsets from this
  // onto the drawn pose, so a committed drag's pick geometry follows the parts.
  pickGeometryPose: Record<string, Transform3D>
  // The tree subject: the one selected part handle or mate id, as a union so
  // "both a part and a mate are selected" is unrepresentable.
  subject: AssemblySubject | null
  // The tree's row selection: the rows drawn as selected and the targets a bulk
  // Hide/Show writes. Beside the subject, never instead of it: the gizmo, the
  // open editor, the viewport context menu and Delete still name exactly one.
  // A plain click keeps both in step; a Shift+click widens only this set.
  rowSelection: AssemblyRowSelection | null
  // The context menu opened from the viewport. The tree keeps its own menu
  // state (it stays presentational and standalone-testable); this slice is only
  // for the surface the page owns. Transient UI state, not a document write.
  contextMenu: AssemblyContextMenu | null
  // Which subject (if any) has its inline editor open. One tagged value instead
  // of two independent ids, so "a mate and an instance at once" is impossible.
  editingSubject: EditingSubject
  // The reference slot an aimed pick writes into. Null means picks only aim.
  activeMateField: MateFieldTarget | null
  /**
   * The non-default quarter turns picks have inferred, per mate id. While a mate
   * holds one of them (or no angle) a re-pick may infer again; any other value
   * was authored by the user and is kept. All of them, not just the last: an
   * undo or a cancelled edit puts an earlier one back. An inferred 0 is stored
   * as an absent angle and leaves no entry, so a typed 0 counts as typed.
   * Lives as long as the undo history, never in the document.
   */
  inferredMateAngles: Readonly<Record<string, readonly number[]>>
  /**
   * A reference was written since the field was armed. Committing a pick does not
   * re-solve (that would drop `pickCandidates` and kill the cycle), so the solve
   * is owed until the field closes.
   */
  mateFieldDirty: boolean
  /**
   * The mate references under the last pick, resolver-ordered, and which one is
   * aimed. A pick keeps the whole set: at a corner the user cycles through it
   * rather than re-clicking pixels until the right entity happens to win.
   * `pickIndex` is -1 exactly when the set is empty.
   */
  pickCandidates: MateRef[]
  pickIndex: number
  /**
   * The entities under the cursor right now. Empty is the resting state, and it
   * is what keeps a part's ~54 anchors from all being drawn at once: gizmos
   * exist only for what these hits resolve to.
   */
  hoverHits: EntityHit[]
  // Shift freezes the drawn anchor orbs where they are so the cursor can travel
  // onto one and click it; releasing Shift returns to live hover.
  hoverLatched: boolean
  // The drawn orb the latched cursor would click, highlighted in the viewport.
  hoveredOrbKey: string | null
  // The mate whose card has the pointer or keyboard focus on its Flip row. The
  // viewport brightens that mate's flip axis, so the switch and the line it
  // turns the part about read as one thing.
  flipRowMateId: string | null
  // Handles whose instance draws its flat pattern instead of the folded body.
  // View state only: never a document field, never an undo entry, and mates
  // keep solving on the folded body.
  flatInstances: ReadonlySet<string>
  /**
   * B-rep entities selected for measurement, keyed by `assemblyEntityKey`. Named
   * `entitySelection` so "which selection" has one answer: this is the entity
   * set, orthogonal to the tree `subject`. It is live only when no mate field is
   * armed: the viewport is a dock-connector picker while authoring a mate and a
   * plain B-rep selector otherwise. Positional keys renumber on re-solve, so a
   * solve clears it (as it does hoverHits).
   */
  entitySelection: Set<string>
  // The single entity under the cursor: written in both selector and mate-aim
  // mode, so the highlight names what the anchor orbs resolve from.
  hoveredEntity: string | null
  // The ID-buffer debug renderpass overlay lives in viewOptionsStore
  // (`collisionDebug`) now: one flag for both editors, drawn from the viewport's
  // own View Options dropdown. It left this store with the header button it
  // used to be toggled by.
  // Live drag/gizmo state; null between manipulations. This is the single
  // React-visible truth for "a drag is live": the viewport derives its orbit
  // lock and render gates from it, and the gesture machine in
  // picking/assemblyPointer is the only writer, so they cannot drift.
  manipulation: ManipulationSession | null
  // Which triad handle is being dragged right now; null when none is. Only the
  // gesture machine's open and move transitions publish it.
  gizmoDrag: GizmoDragState | null
  /**
   * Per-handle render offsets owed by a drag that is committed but not yet
   * re-meshed: the doc holds the new pose while the bodies are still baked at
   * the old one. Retired by the solve that re-bakes them.
   */
  settlingOffsets: Record<string, Transform3D>
  // Read mirror of the assembly History (stores/assemblyHistory.ts): the engine
  // republishes both stacks after every push, move and clear, and nothing else
  // writes them. The toolbar and tree tooltips subscribe here.
  undoStack: AssemblyUndoEntry[]
  redoStack: AssemblyUndoEntry[]
}

// Mint a fresh set of defaults. Every caller that needs a default for a LIVE
// store slot (the create() seed, resetTransientAssemblyState) must go through
// this rather than the exported constant: the constant's containers are shared,
// and a default Set handed to the store by reference would be poisoned by the
// first in-place `entitySelection.add(...)` for every later document in the tab.
export function createDefaultAssemblyEditorData(): AssemblyEditorData {
  return {
    doc: null,
    instances: [],
    mates: [],
    solveStatus: null,
    solveApplied: 0,
    transforms: {},
    movedParts: undefined,
    parts: {},
    edgeCurves: {},
    leaves: {},
    sheets: {},
    shapeFacts: {},
    threadFaces: {},
    entityMateRefs: {},
    entityRevealRefs: {},
    localAnchors: {},
    anchorDescriptors: {},
    pickGeometry: [],
    pickGeometryPose: {},
    subject: null,
    rowSelection: null,
    contextMenu: null,
    editingSubject: { kind: 'none' },
    activeMateField: null,
    inferredMateAngles: {},
    mateFieldDirty: false,
    pickCandidates: [],
    pickIndex: -1,
    hoverHits: [],
    hoverLatched: false,
    hoveredOrbKey: null,
    flipRowMateId: null,
    flatInstances: new Set(),
    entitySelection: new Set(),
    hoveredEntity: null,
    manipulation: null,
    gizmoDrag: null,
    settlingOffsets: {},
    undoStack: [],
    redoStack: [],
  }
}

// READ-ONLY. Exported for the many call sites and tests that pass a default to
// `setSnapshot`, which copies the top level before it writes. `setSnapshot` is
// the only permitted consumer of a mutable field here; a caller that needs a
// default for a live store slot uses `createDefaultAssemblyEditorData()`.
export const DEFAULT_ASSEMBLY_EDITOR_DATA: AssemblyEditorData =
  Object.freeze(createDefaultAssemblyEditorData())

/** Everything one solve produces. Grouped so a new derived artifact (anchors,
 *  pick geometry) cannot be added to the solve and forgotten at the store. */
export type AssemblySolveResult = Pick<
  AssemblyEditorData,
  'transforms' | 'movedParts' | 'parts' | 'edgeCurves' | 'leaves' | 'sheets' | 'shapeFacts' | 'threadFaces' | 'entityMateRefs' | 'localAnchors' | 'anchorDescriptors' | 'pickGeometry' | 'solveStatus'
> & {
  // Optional only so legacy/test solve payloads predate the reveal table.
  // setSolveResult always writes it (empty when absent) so a stale table never
  // survives a re-solve.
  entityRevealRefs?: EntityMateRefs
}

/**
 * Whether two instance lists describe the same parts in the same poses.
 *
 * Exists so `setSnapshot` can hand back the reference it already holds. The
 * page rebuilds the whole snapshot from the document on every doc change, so a
 * mutation that touches no part (flipping a built-in plane visible, editing a
 * mate) still arrives with a freshly built array. Passing that on re-keys the
 * viewport's `groups` memo (AssemblyViewport), which re-runs
 * `getAssemblyPartGroups` and mints a new `items` array for every part, so
 * every AssemblyPartMesh sees new props for a scene that did not change.
 *
 * Compared field by field rather than with an epsilon: this decides object
 * identity, and a pose that differs at all is a different pose. The element
 * fast path is the common case -- instances are the very objects held by the
 * doc's features, and an untouched feature is copied by reference.
 */
export function sameInstances(a: readonly PartInstance[], b: readonly PartInstance[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((inst, i) => {
    const other = b[i]
    if (inst === other) return true
    return (
      inst.handle === other.handle &&
      inst.doc_id === other.doc_id &&
      inst.part_id === other.part_id &&
      inst.doc_rev === other.doc_rev &&
      inst.visible === other.visible &&
      inst.fixed === other.fixed &&
      inst.transform.tx === other.transform.tx &&
      inst.transform.ty === other.transform.ty &&
      inst.transform.tz === other.transform.tz &&
      inst.transform.qx === other.transform.qx &&
      inst.transform.qy === other.transform.qy &&
      inst.transform.qz === other.transform.qz &&
      inst.transform.qw === other.transform.qw
    )
  })
}

// Fields owned exclusively by the store (not overwritten by setSnapshot). The
// solve lifecycle fields belong here because their writer is the async solve in
// useAssemblySolve, not page state a snapshot mirrors: a snapshot landing
// mid-solve must not clear a running flag or resurrect a solver verdict just retired.
// The undo stacks are the History's read mirror, written only by the engine's
// publish; the page spreads the current store into every setSnapshot, so they
// would survive anyway, but naming them here keeps setSnapshot's
// "React-mirrored state only" contract intact.
const STORE_OWNED_FIELDS = [
  'subject', 'rowSelection', 'contextMenu', 'manipulation', 'gizmoDrag', 'settlingOffsets',
  'pickGeometryPose',
  'activeMateField', 'inferredMateAngles', 'mateFieldDirty',
  'editingSubject',
  'pickCandidates', 'pickIndex', 'hoverHits', 'hoverLatched', 'hoveredOrbKey', 'flipRowMateId',
  'flatInstances',
  'entitySelection', 'hoveredEntity',
  'solveStatus', 'solveApplied', 'movedParts',
  'undoStack', 'redoStack',
] as const

// 'drag' marks one more move of a drag already on screen, which leaves the live
// solve before it valid. Every other request voids whatever is in flight.
export type SolveReason = 'drag'

/**
 * Host callbacks the AssemblyEditor registers, mirroring `setSketchCallback`
 * (sketchEditorStore): the store owns the manipulation state machine but does
 * not own the document, so committing a drag hands the new doc back to the page
 * and asks for exactly one re-solve.
 */
export interface AssemblyCallbacks {
  // One-shot mutations push an undo step immediately.
  mutateDoc: (label: AssemblyUndoLabel, mutation: AssemblyMutationWire) => boolean
  // A ref pick mid-authoring folds into the open edit session's coalesced step.
  mutateDocSession: (label: AssemblyUndoLabel, mutation: AssemblyMutationWire) => boolean
  requestSolve: (reason?: SolveReason) => void
}

let callbacks: AssemblyCallbacks | null = null

/**
 * Register the page's doc mutators and solve trigger.
 *
 * The solve trigger is wrapped, not stored, so every solve the store asks for
 * also settles the owed flag: a full solve reads the document the deferred mate
 * edit already landed in, so the debt is paid by definition. Clearing it on the
 * way through is what keeps a later disarm (the editor close, a delete, an
 * undo) from spending a second solve on an edit the first one already picked up.
 */
export function setAssemblyCallbacks(cb: AssemblyCallbacks | null): void {
  if (!cb) {
    callbacks = null
    return
  }
  callbacks = {
    ...cb,
    requestSolve: (reason) => {
      if (useAssemblyStore.getState().mateFieldDirty) useAssemblyStore.setState({ mateFieldDirty: false })
      cb.requestSolve(reason)
    },
  }
}

interface AssemblyEditorState extends AssemblyEditorData {
  setSnapshot: (data: AssemblyEditorData) => void
  // A fresh document must not inherit a previous one's undo history; see useAssemblyDoc.
  clearAssemblyHistory: () => void
  // Reset every store-owned interaction field to its create() default, EXCEPT
  // the undo/redo stacks (clearAssemblyHistory owns those). Mirrors
  // sketchEditorStore.resetTransientState: the store is module-level and
  // survives a document swap, so the new doc would otherwise inherit the
  // previous one's live drag, picks, and selection, which describe geometry it
  // does not have. Deliberately a plain set, not the lifecycle actions: it
  // tears down a half-open state (a live drag) that endPartManipulation would
  // try to commit into the new doc.
  resetTransientAssemblyState: () => void
  // The undo/redo reset path: same interaction cleanup as
  // resetTransientAssemblyState, but keeps solveApplied so an undo/redo rewind
  // never looks like a fresh document load and re-arms the viewport's load fit.
  resetTransientInteractionState: () => void
  // Set the tree subject to one part handle, or clear it. By construction a pick
  // drops any mate subject, so the two can never both be set. `from` is the pick's
  // origin: only a tree-origin subject tints the whole body, while a viewport
  // pick still arms the triad and highlights its row. A plain click is the only
  // caller that sets the row selection here: the clicked row becomes the one
  // selected row. A null clears both layers, because "deselect" is one gesture:
  // the rows must not stay highlighted for a menu to act on after the click that
  // dropped them. A delete prunes the rows instead (see deleteSubject); the
  // page's dangling-subject cleanup uses clearSubject so a live doc change does
  // not blank the rest of a range.
  selectPart: (handle: string | null, options?: SelectPartOptions) => void
  // Clear the primary subject only, leaving the row selection. Used when the
  // document retired the primary (a reload, an undo, a delete elsewhere) and the
  // other selected rows are still live. Disarms an armed mate field, so the
  // solve a deferred edit owes lands.
  clearSubject: () => void
  // Move the primary to a part without touching the row selection. The
  // Shift+click uses it after its span: the span runs first (its fallback anchor
  // reads the selection), then the primary follows the clicked row, so the gizmo
  // and the single-target verbs still name exactly one instance.
  focusPart: (handle: string) => void
  // The mate half of focusPart.
  focusMate: (id: string) => void
  // The Shift+click span of the instance list: adds `ids` and takes back the
  // rows the chain's previous span added. Runs before the click's primary write
  // (focusPart), so the span's fallback anchor reads the selection it extends.
  selectPartRange: (ids: readonly string[], replaceRange: readonly string[]) => void
  // Select exactly these part rows, the first as the subject: an insert and
  // a paste select what they created, so the next drag or Delete acts on it.
  selectPartRows: (handles: readonly string[]) => void
  // The same span for the mates list. A mate range is highlight only: Hide/Show
  // and Delete stay single-target.
  selectMateRange: (ids: readonly string[], replaceRange: readonly string[]) => void
  // Open the viewport's context menu on one subject, or close the open one.
  openContextMenu: (position: [number, number], subject: AssemblyMenuSubject) => void
  closeContextMenu: () => void
  // Show or hide one instance's flat pattern. Display state only: the document,
  // the history and the mate solve are untouched.
  toggleInstanceFlat: (handle: string) => void
  // Set the tree subject to one mate id, or clear it. Closing or deleting a mate
  // still disarms the armed field via the setActiveMateField side effect. A null
  // clears the row selection too: a mate editor's Accept/Cancel and an explicit
  // deselect are one gesture, and rows left highlighted would keep feeding the
  // row menu.
  selectMate: (id: string | null) => void
  // The editing subject is store-owned so the undo funnel and deleteSelected can
  // read it without the page threading it through every call.
  openInstanceEditor: (handle: string) => void
  openMateEditor: (id: string) => void
  // Close the open editor. Disarms the mate field first, so the solve a deferred
  // edit owes lands here rather than waiting for a disarm that never comes.
  closeEditor: () => void
  // Arm a reference slot for the next pick; `null` disarms and re-solves if owed.
  setActiveMateField: (target: MateFieldTarget | null) => void
  // Push a mate edit to the solver, unless a chip is armed; then it is owed.
  requestSolveOrDefer: () => void
  /** Forget every part's measured freedom, when the solve that would have
   *  measured the current document never finished. Unknown draws no free dot and
   *  can be dragged, and the solve after that drag measures again. */
  forgetFreeDof: () => void
  setSolveResult: (result: AssemblySolveResult) => void
  /**
   * A live-drag solve: merge the follower parts' new poses over the current
   * scene. Unlike setSolveResult it leaves the pick/hover/anchor state alone (a
   * drag has none) and does not clear the grabbed part's own entries, which the
   * caller drops so it keeps rendering from its drag offset.
   */
  setDragSolveResult: (result: Pick<AssemblyEditorData, 'transforms' | 'movedParts' | 'parts' | 'edgeCurves' | 'shapeFacts' | 'threadFaces' | 'solveStatus'>) => void
  // Resolve an ordered hit list into the candidate set, aiming its first entry.
  setPickFromHits: (hits: readonly EntityHit[]) => void
  // A plain click (or a latched Shift+click off every orb): re-aim, or advance
  // the cycle when it lands on the same set.
  pickFromHitsOrCycle: (hits: readonly EntityHit[]) => void
  /**
   * Aim one drawn orb of the hover set and keep that drawn set as the cycle
   * candidates. A repeat on an already aimed orb is a no-op unless another
   * candidate sits at the same point, in which case it advances through those
   * hidden coincident orbs.
   */
  /** `ref` is the clicked orb's own reference, so a committed orb re-aims with
   *  its descriptors intact; without it the key is parsed back to bare ids. */
  pickOrb: (key: string, ref?: MateRef) => void
  // Write the aimed reference into the armed mate slot. No-op when none is armed.
  commitAimToMateField: () => void
  // The user edited this mate's angle: from now on whatever it holds is theirs,
  // even a number an earlier pick had inferred.
  forgetInferredMateAngle: (id: string) => void
  // Repeated pixel clicks on the same candidate set: aim the next candidate.
  // No-op on an empty set.
  cyclePickCandidate: () => void
  clearPickCandidates: () => void
  // Shift down latches non-empty hover hits; Shift up or blur releases it.
  setHoverLatch: (shiftDown: boolean) => void
  // Pointer moved: reveal the hovered entities' anchors. Shift latches the first
  // non-empty set; while latched a set is a no-op.
  setHoverHits: (hits: readonly EntityHit[], shiftKey: boolean) => void
  clearHover: () => void
  setHoveredOrbKey: (key: string | null) => void
  setFlipRowMate: (id: string | null) => void
  // Add or remove one B-rep entity from the measurement selection.
  toggleSelection: (entityKey: string) => void
  clearSelection: () => void
  // The lone entity highlighted under the cursor, in either mode.
  setHoveredEntity: (entityKey: string | null) => void
  // The reference a mate pick chip would commit right now; the set is retained.
  activePickCandidate: () => MateRef | null
  /** The settled pose of one part: the last solve carried by any committed drag
   *  that has not been re-meshed yet. This is the ONLY pose read allowed outside
   *  the drag lifecycle. Undefined for an unknown handle. */
  settledPose: (handle: string) => Transform3D | undefined
  /** The settled poses of every instance, keyed by handle. Callers that bake a
   *  whole document use this; callers that place one part use settledPose. */
  settledPoses: () => Record<string, Transform3D>
  /** Every anchor at its part's settled pose, the pose the part is drawn at
   *  outside a drag. The only world-space anchor read the store makes: a pick,
   *  a snap and a flip capture measure what the user sees. */
  drawnAnchors: () => AnchorTable
  // Publish the triad gesture in progress, or null to retire it.
  setGizmoDrag: (drag: GizmoDragState | null) => void
  // Pointer-down on the triad. No-op for a part that cannot move (`canMove`).
  beginPartManipulation: (handle: string) => boolean
  /**
   * Pointer-down on a part body: begin a solver-driven grab, capturing the model
   * point under the cursor. `worldGrab` is that point in world space. No-op for a
   * part that cannot move (`canMove`).
   */
  beginPartDrag: (handle: string, worldGrab: Vec3) => boolean
  // Move where the grabbed point is pulled to; re-solves so the part tracks it.
  setDragTarget: (target: Vec3) => void
  /** Fold the drag solve's grabbed-part pose into the session (what it draws and
   *  commits), so the part shows the SOLVED pose rather than the raw cursor. */
  setDragSolvedPose: (solvedGrab: Transform3D) => void
  // `delta` / `angle` are measured from pointer-down, not from the last frame.
  // `pivot` is the world point the gesture is about, at pointer-down.
  dragPartTranslate: (delta: Vec3, pivot?: Vec3) => void
  rotatePartGizmo: (axis: Vec3, angle: number, pivot?: Vec3) => void
  // Pointer-up: write the seed transform, then re-solve once if it moved.
  endPartManipulation: () => void
  cancelPartManipulation: () => void
  /**
   * The [Delete] key's target: remove whatever the tree has selected, which is
   * the one `subject`. No-op when nothing is selected.
   */
  deleteSelected: () => void
  /**
   * Remove one named subject. The tree's row buttons route here, so the [Delete]
   * key and a row delete share the one implementation (which runs the delete
   * operation through the assembly operation table). Closes an editor that
   * named the deleted subject.
   */
  deleteSubject: (subject: AssemblySubject) => void
}

/**
 * The instance an editor pick's snap may move: the part of the slot just picked,
 * or the sibling when that part cannot move. A `fixed` instance is an authored
 * pin, and the assembly frame is stationary reference geometry with no instance
 * at all, so neither is ever moved. Null when neither side can move (both fixed):
 * the swap keeps today's unsatisfiable-solve report rather than writing a pose
 * over a pin.
 */
function snapMoverFor(
  doc: AssemblyDoc,
  pickedField: MateRefField,
  refA: MateRef | undefined,
  refB: MateRef | undefined,
): { handle: string; side: MateMover } | null {
  const canMove = (ref: MateRef | undefined): ref is MateRef =>
    !!ref && !isMateRefEmpty(ref) && ref.part !== ASSEMBLY_HANDLE &&
    findInstance(doc, ref.part)?.fixed !== true
  const picked = pickedField === 'ref_a' ? refA : refB
  const other = pickedField === 'ref_a' ? refB : refA
  if (canMove(picked)) return { handle: picked.part, side: pickedField === 'ref_a' ? 'a' : 'b' }
  if (canMove(other)) return { handle: other.part, side: pickedField === 'ref_a' ? 'b' : 'a' }
  return null
}

/** The pose write a completing pick adds to its set_mate_ref step, or undefined
 *  when no part may move or nothing resolves. The pose targets the params the
 *  mate holds once this pick lands (the flip and angle just inferred, else what
 *  is authored), so a re-pick re-snaps and a typed offset or angle survives. */
function snappedPickPose(args: {
  doc: AssemblyDoc
  mate: MateFeatureDef
  patch: MateParamPatch | null
  refA: MateRef | undefined
  refB: MateRef | undefined
  pickedField: MateRefField
  anchors: Readonly<AnchorTable>
  descriptors?: Readonly<AnchorDescriptorTable>
  transforms: Readonly<Record<string, Transform3D>>
}): { handle: string; transform: Transform3D } | undefined {
  if (!args.refA || !args.refB) return undefined
  const mover = snapMoverFor(args.doc, args.pickedField, args.refA, args.refB)
  if (!mover) return undefined
  const poseA = refFrame(args.anchors, args.refA, args.descriptors)
  const poseB = refFrame(args.anchors, args.refB, args.descriptors)
  if (!poseA || !poseB) return undefined
  // The assembly frame is stationary; a part's frame is its settled pose, the
  // same pose the anchor table was posed at, falling back to its authored seed
  // before the first solve touched it.
  const poseOf = (ref: MateRef): Transform3D | undefined => (
    ref.part === ASSEMBLY_HANDLE
      ? IDENTITY_TRANSFORM
      : args.transforms[ref.part] ?? findInstance(args.doc, ref.part)?.transform
  )
  const poses = { a: poseOf(args.refA), b: poseOf(args.refB) }
  if (!poses.a || !poses.b) return undefined
  const current = mover.side === 'a' ? poses.a : poses.b
  // A key the patch names is what the mate will hold, `undefined` included (it
  // deletes the key); every other param is whatever is already authored.
  const { flip, offset, angle } = { ...args.mate, ...args.patch }
  // An expression-valued angle/offset has no number to snap to yet: it reads as
  // 0 here, and the solve re-lands the part at the value once it evaluates.
  const transform = snapPoseForMate(
    args.mate.kind,
    { flip, offset, angle: typeof angle === 'number' ? angle : undefined },
    poseA,
    poseB,
    { a: poses.a, b: poses.b },
    mover.side,
  )
  return transformsEqual(transform, current) ? undefined : { handle: mover.handle, transform }
}

export const useAssemblyStore = create<AssemblyEditorState>((set, get) => ({
  ...createDefaultAssemblyEditorData(),
  setSnapshot: (data) => set((prev) => {
    const merged = mergeSnapshot<AssemblyEditorData>(data, prev, STORE_OWNED_FIELDS)
    // An unchanged part list keeps the reference it already had, so a doc edit
    // that moved no part cannot churn everything downstream of `instances`.
    // The updater stays pure: it reads `prev` and `data`, writes only the object
    // it just built, and re-running it is a fixed point.
    if (sameInstances(prev.instances, data.instances)) merged.instances = prev.instances
    // A doc change (undo, reload, live edit) can retire the edited subject. The
    // reducer clears it only when the named instance or mate is gone, so an
    // unrelated snapshot leaves an open editor alone.
    const nextSubject = reduceEditingSubject(prev.editingSubject, { type: 'subject_removed', doc: data.doc })
    if (nextSubject !== prev.editingSubject) merged.editingSubject = nextSubject
    // The row selection follows the same rule: a reload, an undo or a row-menu
    // delete that removed instances must not leave the vanished rows highlighted
    // as targets for the next bulk Hide/Show.
    const nextRows = pruneRowSelection(prev.rowSelection, (kind, id) => (
      data.doc !== null && (kind === 'part'
        ? findInstance(data.doc, id) !== undefined
        : findMate(data.doc, id) !== undefined)
    ))
    if (nextRows !== prev.rowSelection) merged.rowSelection = nextRows
    // Every document hide (the eye, the row menu, a key, an undo) arrives here,
    // so this is where a hidden part lets go of its measurement and hover picks.
    return { ...merged, ...dropHiddenPicks(prev, prev, merged) }
  }),
  // A part pick replaces the subject wholesale, which is what drops any
  // previously selected mate: there is one slot, so exclusion is structural
  // rather than a pair of clears that can disagree. The same click sets the row
  // selection to the one row it named, which is the plain-click rule the range
  // gesture builds on. A null is an explicit deselect and clears both layers;
  // deleteSubject prunes the rows itself, and clearSubject is the primary-only
  // clear.
  selectPart: (handle, options) => {
    set(handle === null
      ? { subject: null, rowSelection: null }
      : {
          subject: { kind: 'part', handle, from: options?.from ?? 'tree' },
          rowSelection: { kind: 'part', ids: new Set([handle]) },
        })
  },

  clearSubject: () => {
    get().setActiveMateField(null)  // a vanished mate must not stay armed
    set(prev => (prev.subject === null ? prev : { subject: null }))
  },

  focusPart: (handle) => set((prev) => {
    const subject = prev.subject
    if (subject?.kind === 'part' && subject.handle === handle) {
      return subject.from === 'tree' ? prev : { subject: { ...subject, from: 'tree' } }
    }
    return { subject: { kind: 'part', handle, from: 'tree' } }
  }),

  focusMate: (id) => {
    get().setActiveMateField(null)
    set((prev) => (
      prev.subject?.kind === 'mate' && prev.subject.id === id
        ? prev
        : { subject: { kind: 'mate', id } }
    ))
  },

  selectPartRows: (handles) => {
    if (handles.length === 0) return
    get().setActiveMateField(null)  // the new subject is a part; no field stays armed
    set({
      subject: { kind: 'part', handle: handles[0], from: 'tree' },
      rowSelection: { kind: 'part', ids: new Set(handles) },
    })
  },

  selectPartRange: (ids, replaceRange) => set((prev) => {
    // A mate range is a different list and cannot contribute rows: the span
    // starts from empty rather than reading mate ids as part handles.
    const current = prev.rowSelection?.kind === 'part' ? prev.rowSelection.ids : null
    const next = applyRowRange(current, ids, replaceRange)
    return next === null ? prev : { rowSelection: { kind: 'part', ids: next } }
  }),

  selectMateRange: (ids, replaceRange) => set((prev) => {
    const current = prev.rowSelection?.kind === 'mate' ? prev.rowSelection.ids : null
    const next = applyRowRange(current, ids, replaceRange)
    return next === null ? prev : { rowSelection: { kind: 'mate', ids: next } }
  }),

  openContextMenu: (position, subject) => set({ contextMenu: { position, subject } }),
  closeContextMenu: () => set(prev => (prev.contextMenu === null ? prev : { contextMenu: null })),

  toggleInstanceFlat: (handle) => set(prev => {
    const next = new Set(prev.flatInstances)
    if (next.has(handle)) next.delete(handle)
    else next.add(handle)
    return { flatInstances: next }
  }),

  openInstanceEditor: (handle) => set(prev => ({
    editingSubject: reduceEditingSubject(prev.editingSubject, { type: 'open_instance', handle }),
  })),
  openMateEditor: (id) => set(prev => ({
    editingSubject: reduceEditingSubject(prev.editingSubject, { type: 'open_mate', id }),
  })),
  // Closing an editor is a way of leaving a mate, so it goes through the same
  // disarm as selecting away: an armed chip left behind would keep aiming into
  // a closed editor and, worse, keep a deferred parameter edit owed with no
  // close left to settle it. Every close path (opening another editor, a
  // delete, undo) funnels here, so none of them can forget.
  closeEditor: () => {
    get().setActiveMateField(null)
    set(prev => ({
      editingSubject: reduceEditingSubject(prev.editingSubject, { type: 'close' }),
    }))
  },

  // The document swapped: the History (and through it the mirror) must not
  // carry the previous document's entries into the new one.
  clearAssemblyHistory: () => {
    assemblyHistory.clear()
    set({ inferredMateAngles: {} })
  },

  resetTransientAssemblyState: () => set(() =>
    // The stacks are omitted: a doc load clears them via clearAssemblyHistory,
    // and the reset is about interaction residue, not history. The inferred
    // angles go with them: an undo runs this reset and must not turn an inferred
    // angle into a typed one.
    pickOwnedFields(createDefaultAssemblyEditorData(), STORE_OWNED_FIELDS, ['undoStack', 'redoStack', 'inferredMateAngles'] as const),
  ),

  resetTransientInteractionState: () => set(() =>
    // Undo/redo is a rewind within the open document: keep solveApplied too,
    // so the viewport does not treat the marker as a document reset.
    pickOwnedFields(
      createDefaultAssemblyEditorData(),
      STORE_OWNED_FIELDS,
      ['undoStack', 'redoStack', 'inferredMateAngles', 'solveApplied'] as const,
    ),
  ),

  // The disarm is a required coupling, not incidental: the [Delete] path routes
  // through here so a mate delete leaves no armed field pointing at the vanished
  // feature, and the same for closing/cancelling a mate editor. A null clears
  // both layers: closing a mate editor or clicking away is one deselect gesture.
  selectMate: (id) => {
    get().setActiveMateField(null)  // leaving a mate settles the solve its picks owe
    set(id === null
      ? { subject: null, rowSelection: null }
      : { subject: { kind: 'mate', id }, rowSelection: { kind: 'mate', ids: new Set([id]) } })
  },

  // Disarming is where an authored mate reaches the solver. Committing a pick
  // cannot re-solve: setSolveResult drops the candidate set, so the second
  // click on a corner would re-aim its first entity instead of advancing,
  // and the entities behind the vertex would be unreachable.
  setActiveMateField: (target) => {
    const owed = target === null && get().mateFieldDirty
    // One click cannot serve two armed chips.
    if (target !== null) useSectionStore.getState().cancelPicking()
    set(prev => ({
      activeMateField: target,
      mateFieldDirty: owed ? false : prev.mateFieldDirty,
      // A disarmed chip cannot leave a latched hover or its hover-cued orb.
      ...(target === null ? { hoverLatched: false, hoveredOrbKey: null } : {}),
    }))
    if (owed) callbacks?.requestSolve()
  },

  // Any mate edit made while a chip is armed has to take the same deferral as a
  // pick. Typing an offset mid-authoring would otherwise re-solve, drop the
  // candidate set, and leave the armed field unable to cycle the corner it aims
  // at. The edit is owed along with the picks and lands when the field closes.
  requestSolveOrDefer: () => {
    if (get().activeMateField) {
      set({ mateFieldDirty: true })
      return
    }
    callbacks?.requestSolve()
  },

  forgetFreeDof: () => set(({ solveStatus }) => (solveStatus?.freeDof
    ? { solveStatus: { ...solveStatus, freeDof: undefined } }
    : {})),

  setSolveResult: (result) => set((prev) => ({
    ...result,
    solveApplied: prev.solveApplied + 1,
    // Both pick tables come from one solve and retire together: a re-solve
    // that carries no reveal table (a legacy/test payload) clears the old one
    // instead of leaving hover refs pointing into the previous rev.
    entityRevealRefs: result.entityRevealRefs ?? {},
    sheets: result.sheets ?? prev.sheets ?? {},
    // A solve that omits the descriptor table (a legacy/test payload) keeps the
    // one already on screen rather than blanking the descriptor fallback.
    anchorDescriptors: result.anchorDescriptors ?? prev.anchorDescriptors,
    // A re-solve can retire the anchors the aimed candidate named (a rebuilt
    // bundle sheds an anchor its feature deleted), so the stale set is dropped
    // rather than left pointing into the previous rev. The hover and its latch
    // go with it: their entity keys are positional and a rebuilt body renumbers
    // them. The B-rep entity selection is positional too, so it clears for the
    // same reason.
    pickCandidates: [], pickIndex: -1, hoverHits: [],
    hoverLatched: false, hoveredOrbKey: null,
    entitySelection: new Set(), hoveredEntity: null,
    // Every body comes back baked at its solved pose, which is what the settling
    // offsets were standing in for until now.
    settlingOffsets: {},
    // The pick snapshot landed with a solve: record the pose it was baked at so
    // the ID buffer can be offset onto wherever the parts are drawn.
    pickGeometryPose: result.transforms,
  })),

  setDragSolveResult: (result) => set((prev) => ({
    transforms: { ...prev.transforms, ...result.transforms },
    // Union with the committed solve's set: a live tick reports only the
    // followers it re-posed, and a part that moved on an earlier tick still
    // differs from its document seed at commit time. An absent set (a legacy
    // or test reply) leaves the previous report alone.
    ...(result.movedParts !== undefined && {
      movedParts: new Set([...(prev.movedParts ?? []), ...result.movedParts]),
    }),
    parts: { ...prev.parts, ...result.parts },
    edgeCurves: { ...prev.edgeCurves, ...result.edgeCurves },
    shapeFacts: { ...prev.shapeFacts, ...result.shapeFacts },
    threadFaces: { ...prev.threadFaces, ...result.threadFaces },
    solveStatus: result.solveStatus,
    // The parts this tick re-posed are re-baked with it; only a part it left
    // alone (the grabbed one) still owes its offset.
    settlingOffsets: Object.fromEntries(
      Object.entries(prev.settlingOffsets).filter(([handle]) => !(handle in result.transforms)),
    ),
  })),

  setPickFromHits: (hits) => set((prev) => {
    const pickCandidates = resolveCandidates(hits, prev.entityMateRefs, prev.localAnchors)
    return { pickCandidates, pickIndex: pickCandidates.length > 0 ? 0 : -1 }
  }),

  // Clicking the same corner twice must advance the aim rather than reset it to
  // the top candidate, or a user could never reach the face behind the vertex.
  // Clicking elsewhere re-aims, because the old set no longer describes what is
  // under the cursor.
  pickFromHitsOrCycle: (hits) => {
    const prev = get()
    // The plain click stamps the same axis context the drawn balls carry, so a
    // corner pixel commits the corner with the first edge or face under it.
    const next = resolveCandidates(hits, prev.entityMateRefs, prev.localAnchors)
    if (next.length > 0 && sameCandidateSet(next, prev.pickCandidates)) {
      prev.cyclePickCandidate()
    } else {
      set({ pickCandidates: next, pickIndex: next.length > 0 ? 0 : -1 })
    }
    get().commitAimToMateField()
  },

  pickOrb: (key, orbRef) => {
    const prev = get()
    // Coincidence is judged where the orbs are drawn, the same table the
    // viewport draws them from.
    const anchors = prev.drawnAnchors()
    // The drawn set is the reveal for the first hovered entity plus the other
    // hit entities' own refs, so an edge or corner orb on a face's border is a
    // member of the candidate set it aims into and can be cycled with the rest.
    // The same table stamps the axis context, so the orb keys match the drawn
    // ones and the committed ref carries the hovered entity's axis.
    let candidates = resolveRevealCandidates(prev.hoverHits, prev.entityMateRefs, prev.entityRevealRefs, anchors)
    let clicked = candidates.findIndex(ref => refKey(ref) === key)
    if (clicked < 0) {
      // A persistent committed orb of an open mate editor is drawn with the
      // latched hover set but need not be one of its candidates. Aim it alone
      // when the table resolves its frame; a key naming no live anchor is a
      // no-op. The orb's own ref keeps the durable descriptors the commit
      // rewrites; the parsed key (the overlay keys on resolved ids) is the
      // fallback for a caller that has only the key.
      const ref = orbRef !== undefined && refKey(orbRef) === key ? orbRef : refFromKey(key)
      if (!ref || !refFrame(anchors, ref, prev.anchorDescriptors)) return
      candidates = [ref]
      clicked = 0
    }
    // Two references at one anchor location draw orbs on top of each other and
    // the cursor always resolves the earlier one; repeating the click advances
    // through the coincident group instead of re-aiming the same orb forever.
    const clickedPoint = refFrame(anchors, candidates[clicked], prev.anchorDescriptors)?.point
    const coincident = clickedPoint
      ? candidates
          .map((ref, index) => ({ ref, index }))
          .filter(({ ref }) => {
            const point = refFrame(anchors, ref, prev.anchorDescriptors)?.point
            return !!point && sameAnchorPoint(point, clickedPoint)
          })
          .map(({ index }) => index)
      : [clicked]
    const currentKey = prev.pickIndex >= 0 ? refKey(prev.pickCandidates[prev.pickIndex]) : null
    let nextIndex = clicked
    if (currentKey !== null) {
      const activeInGroup = coincident.findIndex(index => refKey(candidates[index]) === currentKey)
      if (activeInGroup >= 0 && coincident.length > 1) {
        nextIndex = coincident[(activeInGroup + 1) % coincident.length]
      }
    }
    if (sameCandidateSet(prev.pickCandidates, candidates) && prev.pickIndex === nextIndex) return
    set({ pickCandidates: candidates, pickIndex: nextIndex })
    get().commitAimToMateField()
  },

  // An armed chip follows the aim: every click and every cycle rewrites the
  // reference, so the triad the user sees highlighted is the one the mate holds.
  // A hit on an anchor-less entity aims at nothing and therefore writes nothing.
  commitAimToMateField: () => {
    const { activeMateField, doc } = get()
    const ref = get().activePickCandidate()
    if (!activeMateField || !ref || !doc || !callbacks) return
    // Refuse a pick that would make both refs name the same part: the solver
    // guards against this too (a mate needs two different parts), but doing
    // it here gives the user feedback at the click instead of after the next
    // solve, and does not leave a half-armed field pointing at a dead end.
    const mate = findMate(doc, activeMateField.featureId)
    const otherField: MateRefField = activeMateField.field === 'ref_a' ? 'ref_b' : 'ref_a'
    const otherRef = mate?.[otherField]
    if (otherRef && otherRef.part === ref.part) return
    // A pick into an empty pair is the "click one part, click the other"
    // gesture: hand the aim to the sibling so the second click fills B instead
    // of re-aiming A. Once either slot is filled, the armed field is the one the
    // user chose and re-aim/cycle stays there.
    const advance = !!mate && isMateRefEmpty(mate[activeMateField.field]) && isMateRefEmpty(otherRef)
    // The pick that completes (or re-aims) the pair infers `flip` and the nearest
    // quarter turn: which of the square positions is nearest the pose the parts
    // are already in. Offset stays at what the mate holds (absent = 0), and the
    // picked part is snapped to that pose in the same step below, so two free
    // parts visibly meet instead of the solver splitting the correction between
    // them.
    const refA = activeMateField.field === 'ref_a' ? ref : mate?.ref_a
    const refB = activeMateField.field === 'ref_b' ? ref : mate?.ref_b
    // The flip and the snap measure the parts where they are drawn. The snap
    // pairs each anchor with its part's pose (an offset lives in A's frame, and
    // the mover's pose is built from its current one), so both come from the
    // same settled state: a drawn anchor against a baked pose would land a
    // re-pick made while an earlier snap still settles in the wrong place.
    const settled = get().settledPoses()
    const anchors = poseAnchorTable(get().localAnchors, settled)
    // An angle no pick inferred is the user's own and stays.
    const inferAngle = mate !== undefined && (
      mate.angle === undefined ||
      (get().inferredMateAngles[activeMateField.featureId] ?? []).some(quarter => quarter === mate.angle)
    )
    const patch = mate
      ? captureMatePickPatch(mate, refA, refB, anchors, get().anchorDescriptors, inferAngle)
      : null
    const snap = mate
      ? snappedPickPose({
        doc,
        mate,
        patch,
        refA,
        refB,
        pickedField: activeMateField.field,
        anchors,
        descriptors: get().anchorDescriptors,
        transforms: settled,
      })
      : undefined
    // The one ref write the operation table owns, shared with the drive (D9):
    // the captured flip and the snapped pose ride the same step, so undo reverts
    // ref, params and pose together.
    runAssemblyOperation('set_mate_ref', {
      id: activeMateField.featureId,
      field: activeMateField.field,
      ref,
      ...(patch !== null && { patch }),
      ...(snap !== undefined && { snap }),
    }, {
      doc,
      liveDoc: () => assemblyHistory.doc() ?? get().doc,
      transforms: get().settledPoses(),
      moved: get().movedParts,
      applySession: callbacks.mutateDocSession,
      applyOneShot: callbacks.mutateDoc,
      requestSolve: callbacks.requestSolve,
      requestSolveOrDefer: () => get().requestSolveOrDefer(),
    })
    // The doc holds the snapped pose but the bodies are still baked at the old
    // one, and the owe-and-defer contract keeps the re-solve until the field
    // closes. Handing the delta to the render as a settling offset is what makes
    // the snap visible at the pick; the solve that follows retires it.
    if (snap) {
      const baked = get().transforms[snap.handle]
      if (baked) {
        set(prev => ({
          settlingOffsets: {
            ...prev.settlingOffsets,
            [snap.handle]: relativeTransform(snap.transform, baked),
          },
        }))
      }
    }
    set({ mateFieldDirty: true })
    const quarter = patch?.angle
    if (typeof quarter === 'number') {
      const id = activeMateField.featureId
      set(({ inferredMateAngles }) => {
        const known = inferredMateAngles[id] ?? []
        return known.includes(quarter)
          ? {}
          : { inferredMateAngles: { ...inferredMateAngles, [id]: [...known, quarter] } }
      })
    }
    if (advance) {
      set({ activeMateField: { featureId: activeMateField.featureId, field: otherField } })
    }
  },

  forgetInferredMateAngle: (id) => set(({ inferredMateAngles }) => {
    const { [id]: _, ...others } = inferredMateAngles
    return { inferredMateAngles: others }
  }),

  cyclePickCandidate: () => set((prev) => ({
    pickIndex: cycleIndex(prev.pickCandidates.length, prev.pickIndex),
  })),

  clearPickCandidates: () => set({ pickCandidates: [], pickIndex: -1 }),

  setHoverLatch: (shiftDown) => set((prev) => {
    if (shiftDown) {
      // Shift over nothing latches nothing: the first non-empty hover while it
      // stays held latches that set instead.
      return !prev.hoverLatched && prev.hoverHits.length > 0 ? { hoverLatched: true } : prev
    }
    if (!prev.hoverLatched && prev.hoveredOrbKey === null) return prev
    return { hoverLatched: false, hoveredOrbKey: null }
  }),

  // Shift freezes the hover set as it is so the cursor can move to the orb it
  // wants; while latched, scheduler readbacks cannot replace the frozen set.
  // Releasing Shift clears the latch and the next move resumes live hover.
  //
  // A pointer resting on one face re-resolves the same hits every frame. Writing
  // them back would hand the viewport a fresh array each time, and every visible
  // triad would rebuild its geometry for a hover that never changed. Returning
  // the current state (not an empty patch) is what makes zustand skip the
  // notification entirely.
  setHoverHits: (hits, shiftKey) => set((prev) => {
    if (prev.hoverLatched) return prev
    if (sameEntityHits(hits, prev.hoverHits)) {
      return shiftKey && hits.length > 0 ? { hoverLatched: true } : prev
    }
    const latch = shiftKey && hits.length > 0
    return {
      hoverHits: [...hits],
      ...(latch ? { hoverLatched: true } : {}),
    }
  }),

  clearHover: () => set({ hoverHits: [], hoverLatched: false, hoveredOrbKey: null }),

  setFlipRowMate: (id) => set({ flipRowMateId: id }),

  setHoveredOrbKey: (key) => set((prev) => (
    prev.hoveredOrbKey === key ? prev : { hoveredOrbKey: key }
  )),

  toggleSelection: (entityKey) => set((prev) => {
    const next = new Set(prev.entitySelection)
    if (next.has(entityKey)) next.delete(entityKey)
    else next.add(entityKey)
    return { entitySelection: next }
  }),

  clearSelection: () => set((prev) => (prev.entitySelection.size === 0 ? prev : { entitySelection: new Set() })),

  // A hover that lands on the same entity returns the current state, so Zustand
  // skips the notification; only a real change re-renders the highlight.
  setHoveredEntity: (entityKey) => set((prev) => (
    prev.hoveredEntity === entityKey ? prev : { hoveredEntity: entityKey }
  )),

  activePickCandidate: () => {
    const { pickCandidates, pickIndex } = get()
    return pickIndex >= 0 ? pickCandidates[pickIndex] ?? null : null
  },

  settledPose: (handle) => settledTransforms(get().transforms, get().settlingOffsets)[handle],
  settledPoses: () => settledTransforms(get().transforms, get().settlingOffsets),
  drawnAnchors: () => poseAnchorTable(get().localAnchors, get().settledPoses()),

  setGizmoDrag: (drag) => set({ gizmoDrag: drag }),

  beginPartManipulation: (handle) => {
    const doc = get().doc
    if (!doc || !partCanMove(doc, handle, get().solveStatus)) return false
    const session = beginManipulation(doc, handle, get().settledPose(handle))
    if (!session) return false
    set({ manipulation: session })
    return true
  },

  beginPartDrag: (handle, worldGrab) => {
    const { doc } = get()
    if (!doc || !partCanMove(doc, handle, get().solveStatus)) return false
    // The grab landed on where the part is DRAWN: its settled pose, falling back
    // to the doc seed before the first solve.
    const drawn = get().settledPose(handle) ?? findInstance(doc, handle)?.transform
    if (!drawn) return false
    const session = beginPartManipulation(doc, handle, worldGrab, drawn)
    if (!session) return false
    set({ manipulation: session })
    return true
  },

  setDragTarget: (target) => {
    const { manipulation } = get()
    if (!manipulation?.dragObjective) return
    set({ manipulation: setDragTargetOnSession(manipulation, target) })
    // Every move re-solves: the grabbed part and the rest of the assembly are
    // solved together against the drag objective, so the whole scene stays rigid.
    callbacks?.requestSolve('drag')
  },

  setDragSolvedPose: (solvedGrab) => {
    const { manipulation } = get()
    if (!manipulation) return
    const drawnBaked = get().settledPose(manipulation.handle) ?? manipulation.seed
    set({ manipulation: setDragSolvedPoseOnSession(manipulation, solvedGrab, drawnBaked) })
  },

  // Every move re-solves so the rest of the assembly follows the dragged part
  // live (the host runs one coalesced solve per burst, targeting this part where
  // the pointer asked it). The guard reads both the previous and new requested
  // deltas plus `current`: a held part's first move leaves `current` at the
  // seed and still owes a solve, and dragging back to zero after a landed tick
  // must re-solve so the old pose is not committed. A zero-delta click from
  // rest asks for none, so a plain select stays free.
  dragPartTranslate: (delta, pivot) => {
    const { manipulation } = get()
    if (!manipulation) return
    const next = dragTranslate(manipulation, delta, pivot)
    set({ manipulation: next })
    if (triadDragRequestsSolve(manipulation, next)) callbacks?.requestSolve('drag')
  },

  rotatePartGizmo: (axis, angle, pivot) => {
    const { manipulation } = get()
    if (!manipulation) return
    const next = gizmoRotate(manipulation, axis, angle, pivot)
    set({ manipulation: next })
    if (triadDragRequestsSolve(manipulation, next)) callbacks?.requestSolve('drag')
  },

  endPartManipulation: () => {
    const { manipulation, doc } = get()
    // The drag state is retired here rather than by the caller so that a session
    // ending by any route leaves the triad whole again; a stale gizmoDrag would
    // keep it narrowed to a gesture that is no longer running.
    set({ manipulation: null, gizmoDrag: null })
    if (!manipulation || !doc || !callbacks) return
    // The grabbed part's own drawn pose is what the drag offset was drawn over,
    // so the commit must compose against it, not against the doc seed the mates
    // may long since have pulled the part away from.
    const solved = get().settledPoses()
    const solvedGrab = solved[manipulation.handle]
    const { changed } = commitManipulation(doc, manipulation, solvedGrab)
    // A click that never moved the part must not dirty the doc or re-solve.
    if (!changed) return
    // The doc now holds the dragged pose but the bodies are still baked at the
    // pre-drag one, and the re-solve that fixes that is a round trip away.
    // Handing the drag's offset over to the render as a settling offset is what
    // keeps the part where the user dropped it; clearing it here made the part
    // snap back to its pre-drag pose until the solve returned.
    set(prev => ({
      settlingOffsets: {
        ...prev.settlingOffsets,
        [manipulation.handle]: composeTransforms(
          manipulationDelta(manipulation),
          prev.settlingOffsets[manipulation.handle] ?? IDENTITY_TRANSFORM,
        ),
      },
    }))
    // Bake every follower's live-solved pose into its seed before committing the
    // grabbed part's new seed. A drag otherwise writes back only the grabbed
    // part, leaving the followers' seeds at their placement poses; the cold
    // pointer-up solve would then restart from those stale seeds and could
    // relax the whole assembly off the pose the drag just previewed. Baking
    // first (commitManipulation then overwrites the grabbed part) keeps the
    // seeds in step with the screen, the same discipline the fix toggle uses.
    // The committed pose is the manipulation's own, independent of the bake.
    // Rust bakes the other seeds and writes this transform in one step, in the
    // same order the old TS funnel did.
    const commit = commitManipulation(doc, manipulation, solvedGrab)
    if (!commit.changed) return
    const transform = findInstance(commit.doc, manipulation.handle)?.transform
    if (!transform) return
    const moved = get().movedParts
    callbacks.mutateDoc(ASSEMBLY_UNDO_LABELS.movePart, {
      type: 'set_part_transform',
      handle: manipulation.handle,
      transform,
      transforms: solved,
      ...(moved !== undefined && { moved: [...moved] }),
    })
    callbacks.requestSolve()  // one cold solve per pointer-up; no per-frame mate solve
  },

  cancelPartManipulation: () => {
    const { manipulation } = get()
    // The live solves moved the followers to track the abandoned drag; a solve
    // against the untouched doc puts them back at their pre-drag poses. The
    // grabbed part restores itself, drawn from its own bodies once the offset is
    // gone. A session that never moved has nothing to restore.
    const requested = manipulation?.poseObjective?.delta ?? IDENTITY_TRANSFORM
    const currentMoved = manipulation != null &&
      !transformsEqual(manipulation.current, manipulation.seed, DRAG_UNMOVED_EPS)
    // A requested move whose first solve never landed may still have a tick in
    // flight that moves followers; a landed tick that left `current` at the seed
    // is a held part, which moved nothing and owes no restore.
    const requestedPending = manipulation != null && !manipulation.tickLanded && (
      manipulation.dragRequested === true ||
      !transformsEqual(requested, IDENTITY_TRANSFORM, DRAG_UNMOVED_EPS)
    )
    const moved = currentMoved || requestedPending
    // A cancelled-but-moved session leaves followers at live-solved poses with a
    // restoring re-solve pending. The offset the drawer carries covers the
    // followers the abandoned drag moved until that solve lands.
    set({ manipulation: null, gizmoDrag: null })
    if (moved) callbacks?.requestSolve()
  },

  // The one delete implementation. The document mutation is the assembly
  // operation table's delete_part/delete_mate cell (bake, one-shot, solve), so a
  // row delete and the [Delete] key cannot drift; this wrapper adds the
  // selection and editor cleanup the document policy does not know about. A
  // deleted part's referencing mates are left in place on purpose
  // (removeInstance's contract): they surface as stale at the next solve rather
  // than being silently cascaded away.
  deleteSelected: () => {
    const subject = get().subject
    if (subject) get().deleteSubject(subject)
  },

  deleteSubject: (subject) => {
    const { doc, editingSubject } = get()
    if (!doc || !callbacks) return
    const host = {
      doc,
      liveDoc: () => assemblyHistory.doc() ?? get().doc,
      transforms: get().settledPoses(),
      moved: get().movedParts,
      applySession: callbacks.mutateDocSession,
      applyOneShot: callbacks.mutateDoc,
      requestSolve: callbacks.requestSolve,
      requestSolveOrDefer: () => get().requestSolveOrDefer(),
    }
    if (subject.kind === 'mate') {
      runAssemblyOperation('delete_mate', subject.id, host)
      // The deleted row leaves the row selection; the other selected rows stay,
      // because a delete names one subject and the user did not ask to deselect
      // the rest. The pruned set is captured first: the clear below is the
      // explicit-deselect path and drops both layers, so the surviving rows have
      // to be put back afterwards.
      const kept = withoutRow(get().rowSelection, 'mate', subject.id)
      // Clearing through the subject setter, not a bare `set`, so the mate field
      // this selection may have armed is disarmed too: a delete that leaves the
      // armed field pointing at the just-deleted mate strands a dangling
      // reference and an owed solve that never lands.
      get().selectMate(null)
      if (kept !== null) set({ rowSelection: kept })
      // An editor on the deleted subject has no doc to edit any more, so close
      // it. An editor on a DIFFERENT subject is deliberately left open: the
      // delete's one-shot already committed its session, and the user did not
      // ask to stop editing it.
      if (editingSubject.kind === 'mate' && editingSubject.id === subject.id) get().closeEditor()
    } else {
      runAssemblyOperation('delete_part', subject.handle, host)
      set((prev) => ({
        // A delete of one row must not blank a primary that names a DIFFERENT
        // row: the gizmo and the single-target verbs keep naming it. The
        // deleted row leaves the row selection either way.
        subject: prev.subject?.kind === 'part' && prev.subject.handle === subject.handle
          ? null
          : prev.subject,
        rowSelection: withoutRow(prev.rowSelection, 'part', subject.handle),
      }))
      if (editingSubject.kind === 'instance' && editingSubject.handle === subject.handle) get().closeEditor()
    }
  },
}))

// The History's only mirror writer, registered once. Every push, move and clear
// republishes through this, so the toolbar's disable state and tooltips read the
// engine's stacks rather than a copy a caller could forget to update.
setAssemblyHistoryMirror((undo, redo) => {
  useAssemblyStore.setState({ undoStack: undo, redoStack: redo })
})
