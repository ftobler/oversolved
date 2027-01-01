// Types and the state interface for sketchEditorStore. Kept apart so the store
// module reads as behavior, and so the pure helper modules can depend on the
// shape without reaching into the store's runtime.
import type { ActiveTool, SelectionDomain } from '@/types/cad'
import type { Quantity } from '@/utils/fieldUnit'
import type { FreezeProjectionMode } from '@/utils/yamlMutations/freezeProjection'
import type { SnapKind, DimensionPick } from '@/registry'
import type { SnapTarget } from '@/utils/geometry/snapDetection'
import type { FilletCornerMap } from '@/utils/geometry/filletCorner'
import type { SplitPending, SplitPreview } from '@/tools/SplitTool'
import type { TrimPreview } from '@/tools/TrimTool'
import type { ExtendPreview } from '@/tools/ExtendTool'

// A selected sketch vertex's fillet partner, published by Geometry3D next to
// entityKindMap. The map and its verdict live with the corner math so the gate,
// the store action and the publisher share one shape.
export type {
  FilletCornerCandidate,
  FilletCornerMap,
  FilletCornerPartner,
  FilletVertexKey,
} from '@/utils/geometry/filletCorner'

export interface DialogState {
  position: [number, number]
  label: string
  defaultValue?: string
  // The feature edit that owned the editor when the dialog opened, stamped by
  // the UI store's openDialog from editorState.editingFeatureId. The dialog
  // belongs to that edit and drops when the open edit no longer matches it.
  ownerFeatureId?: string | null
  // What the value measures, so the unit sits in the box and the accessible
  // name says it. Omitted for a compound entry (the pattern's "count pitch"),
  // which measures two different things.
  quantity?: Quantity
  // The dialog's leading glyph, resolved to an asset URL by the caller (the
  // dimension editor picks it per kind). Absent keeps the plain look the other
  // dialogs opened through this shell have always had.
  icon?: string
  onConfirm: (val: string, name?: string) => void
  onCancel?: () => void
  // The optional compact name box beside the value (a sketch dimension's
  // expression name). Its refusal is border-only like the value's.
  name?: {
    defaultValue?: string
    placeholder?: string
    validate?: (value: string) => string | null
  }
  // Return an error message to reject the input (dialog stays open and shows
  // it); return null to accept. Omit to accept any input.
  validate?: (val: string) => string | null
  // Live preview: runs on every keystroke and wheel notch that leaves a draft
  // `validate` accepts, so the caller can write it and re-solve while the
  // dialog is still open. A refused draft runs nothing and shows nothing; the
  // last accepted one stays applied until the next, and the red border stays a
  // confirm-time verdict. Omit for a confirm-only prompt.
  onPreview?: (val: string) => void
  // Optional secondary action rendered as an extra button (e.g. "Flip side" on
  // a directional dimension). Runs its handler and closes the dialog; it does
  // not go through `validate`/`onConfirm`. With an `icon` it is an icon-only
  // button whose accessible name and tip stay `label`.
  extraAction?: { label: string; onClick: () => void; icon?: string }
  // A reference-dimension switch between the value box and the verdict buttons.
  // A locked switch reports the measurement's fixed role without letting the
  // user turn it off. The dialog makes the value box read-only whenever the
  // switch is on: a driven dimension measures, it does not claim a value.
  toggle?: {
    label: string
    value: boolean
    locked?: boolean
    // Why the switch cannot move (the locked Driven reason). The dialog shows
    // it as a red error notice docked under the row, so it is not for plain
    // informational text.
    hint?: string
    // Returning false reverts the switch (used when un-driving would
    // overconstrain the sketch).
    onChange?: (value: boolean) => boolean | void
  }
  // A read-only value box (a driven dimension, or a measurement the probe
  // pinned) keeps the exact measured text and takes no wheel steps.
  readOnly?: boolean
}

// The drag state shape lives with the model types, so pure drag math can read
// it without importing this store layer. Re-exported for the store's callers.
import type { DragMember, VertexOrEdgeDrag } from '@/types/drag'
export type { DragMember, VertexOrEdgeDrag } from '@/types/drag'

// Dragging a dimension label to reposition it.
export interface DimLabelDrag {
  type: 'dim_label'
  constraintId: string
  featureId: string
  // World-space anchor for the label (midpoint of measured points, center, or vertex).
  anchorWorld: [number, number]
  startWorld: [number, number]
  currentWorld: [number, number]
}

// Dragging a feature editing handle (extrude/fillet/revolve arrow). Unlike the
// sketch drags this lives in world space: the cursor ray is mapped onto the
// handle's 3D axis and the travel converted to a field value via unitScale.
export interface FeatureHandleDrag {
  type: 'feature_handle'
  featureId: string
  field: string
  startValue: number
  currentValue: number
  axisOrigin: [number, number, number]  // world anchor at startValue
  axisDir: [number, number, number]  // unit world drag direction
  unitScale: number  // world units per field unit
  min: number
  max?: number
  // The handle's geometry family, carried so a live solve that fails can keep
  // the arrow on the gesture's own press-time descriptor instead of unmounting
  // it mid-drag. Optional for drags built without a solved handle (tests).
  handleKind?: 'linear' | 'angular'
}

export type DragState = VertexOrEdgeDrag | DimLabelDrag | FeatureHandleDrag

export interface EdgeVertexDragPending {
  type: 'edge' | 'vertex'
  vertexId: string
  featureId: string
  entityId: string
  vertexKey: string
  startWorld: [number, number]
  /** The whole moved set when the pressed element is part of a multi-selection;
   *  absent for a single drag. */
  group?: DragMember[]
  /** The pressed point's writable coordinate point-group members (anchor
   *  included), built at pointer-down. */
  pointMembers?: DragMember[]
  /** The pressed point's full real coordinate group, held/projected members
   *  included, for snap skips and the preview. */
  pointGroupMembers?: DragMember[]
}

export interface DimLabelDragPending {
  type: 'dim_label'
  constraintId: string
  featureId: string
  anchorWorld: [number, number]
  startWorld: [number, number]
}

export interface FeatureHandleDragPending {
  type: 'feature_handle'
  featureId: string
  field: string
  startValue: number
  axisOrigin: [number, number, number]
  axisDir: [number, number, number]
  unitScale: number
  min: number
  max?: number
  handleKind?: 'linear' | 'angular'
}

export type DragPendingState = EdgeVertexDragPending | DimLabelDragPending | FeatureHandleDragPending

// The single, store-owned pick-field coordinator (Layer 2 of the selection
// model). When non-null, exactly one feature field is consuming picks. There
// is no parallel plane-pick path: plane selection is just a field like any
// other.
export interface ActivePickField {
  featureId: string
  field: string
  multi?: boolean
  // What the field names, carried from its schema. `'body'` marks a field that
  // picks whole parts, so a panel that lists the document's parts can tell it
  // is a pick surface and show the bodies the chip resolves against. `'feature'`
  // marks a field that picks feature rows, so a viewport face or edge click
  // names the feature that made it.
  names?: 'body' | 'feature'
}

export interface SketchEditorState {
   // SELECTION SUBSYSTEM
  // Hovered selection, always reflects what entity/face/plane is directly under cursor.
  hoveredSelectionId: string | null
  // Per-primitive pick key of the hovered b-rep primitive (bodyKey#layer#index).
  // Set alongside hoveredSelectionId for edges so hover highlight can isolate the
  // single primitive under the cursor even when its query string is not unique.
  hoveredPickKey: string | null
  // Normal selection, traditional selection, persists until explicitly changed.
  // Query-keyed: the durable/ancestral identity every consumer reads.
  normalSelection: Set<string>
  // Live per-primitive refinement of the b-rep selection: query -> the SET of
  // pickKeys (bodyKey#layer#index) selected under that query. A click records
  // the exact primitive's pickKey here alongside its query in normalSelection,
  // so the viewport highlight isolates the primitives actually clicked even when
  // several of them share a query.
  //
  // A set, not a single key: a query is a many-to-one durable identity (two
  // primitives that earned no construction UUID legitimately share one), so a
  // single key per query made the query the de-facto selection identity and let
  // a second click on a colliding sibling evict the first. Grouping by query
  // still keeps the claims tied to their durable entry, so toggling a query off
  // drops every claim under it and no stale sibling key survives an off/on cycle.
  // Transient: unlike normalSelection it is not persisted and is empty after a
  // re-solve, where the query-keyed fallback takes over (see computeHighlight).
  // Cleared whenever the normal selection is cleared/reset, and by
  // clearSelectedPicks() at the solve seam, because a re-solve can re-tessellate
  // and shift a pickKey's positional index onto a different primitive.
  selectedPicks: Map<string, Set<string>>
  // Derived domain of the current normal selection.
  selectionDomain: SelectionDomain
  isPointerDown: boolean
  // The hovered query and its per-primitive pick key are ONE value: a
  // subscriber that saw the query with the previous primitive's key would
  // highlight a neighbour, and every writer that sets a live pair (hover
  // adapters, the draw-press publish, the solve seam) goes through this single
  // action; the reset paths null the same pair in one set. `pickKey` is null
  // when the hit carries no per-primitive identity (see hoverPickKey in
  // picking/pickKey.ts).
  setHover: (selectionId: string | null, pickKey: string | null) => void
  setIsPointerDown: (down: boolean) => void
  clearNormalSelection: () => void
  // The post-delete wipe: normalSelection plus the per-primitive claims, the
  // chip-owned mirror, the derived domain and the constraint-tile hover. Shared
  // by deleteSelected and Part's mixed Delete handler so both branches leave
  // the same post-condition (clearNormalSelection stops at the selection half).
  clearSelectionAfterDelete: () => void
  // Retires the whole selection subsystem AND every hover field at once, for a
  // context change that invalidates both (leaving a sketch).
  // clearNormalSelection covers selection but not hover; resetTransientState
  // covers both but also tears down tools/modes/dialogs a feature-to-feature
  // switch must keep. setActiveFeatureId delegates here so that transition
  // cannot hand-list a subset the way its drag reset once did.
  clearSelectionAndHover: () => void
  // Empties the per-primitive claims WITHOUT touching normalSelection. This is
  // the solve seam hook: a re-solve can shift primitive indices, so the claim a
  // pickKey encodes becomes stale and must not survive. The durable queries stay
  // and computeHighlight re-highlights by membership until the user picks again.
  clearSelectedPicks: () => void
  // Narrow a selected query to the one primitive `pickKey` names. A chip mirrors
  // its value by query alone; a holder that knows the exact primitive claims it,
  // so a sibling sharing the query is neither lit nor mistaken for the held one.
  claimPick: (id: string, pickKey: string) => void
  // Reset every transient interaction field to its create() default, leaving
  // user preferences (showConstraintTiles, ngonSides, entityKindMap) intact. Called from Part's unmount cleanup: the store is
  // module-level and survives a remount, so a new document would otherwise
  // inherit the previous one's picks, drags, and modes. Deliberately a plain
  // set, not the validation-running actions: it tears down a half-open state,
  // and validating that state would failLoud on the inconsistency being cleared.
  resetTransientState: () => void
  // `pickKey` refines the b-rep highlight to a single primitive; omit it for
  // selections with no per-primitive identity (sketch entities, planes).
  toggleNormalSelection: (id: string, pickKey?: string) => void
  // The Shift+click range: adds every id in `ids` and drops the rows in
  // `replaceRange`, which the caller narrowed to the rows the previous span
  // added (a plain-click row in that span is not passed, so it survives). One
  // write, so no subscriber sees the range half applied.
  selectRange: (ids: readonly string[], replaceRange: readonly string[]) => void
  // Add-only: puts `id` into normalSelection and touches nothing else. Unlike
  // toggleNormalSelection it leaves selectedPicks standing, so a pick persisted
  // earlier survives. Pair it with clearNormalSelection for replace semantics
  // (the callers today, useDimInteraction and Constraints.tsx, always do).
  addToNormalSelection: (id: string) => void
  // Replace the whole normal selection with exactly `ids` (the rubber-band
  // box set). A box resolves entities, never primitives, so selectedPicks
  // claims and chip-owned entries the old selection held must not survive.
  // selectionDomain is re-derived from the new set.
  setNormalSelection: (ids: ReadonlySet<string>) => void
  // Drop exactly the given ids, leaving every other entry standing (the chip's
  // own highlight mirror included). A refused pick consumes only what it
  // refused; clearNormalSelection would also take the mirror and leave the chip
  // unlit until its values change again.
  dropFromNormalSelection: (ids: Iterable<string>) => void

  // HOVER STATE
  // Vertex-specific hover data (for snap / visual highlight).
  hoveredVertexId: string | null
  hoveredVertexPosition: [number, number] | null
  hoveredSnapKind: SnapKind | null
  // Constraint tile hover, highlights related entities/vertices.
  hoveredConstraintEntityIds: Set<string>
  // Face geometry for the "Normal to" context menu entry.
  hoveredFaceNormal: [number, number, number] | null
  hoveredFaceCenter: [number, number, number] | null
  setHoveredVertex: (id: string | null, position: [number, number] | null, snapKind?: SnapKind | null) => void
  setHoveredConstraintEntities: (ids: Set<string>) => void
  setHoveredFaceGeometry: (normal: [number, number, number] | null, center: [number, number, number] | null) => void

  // DRAG TOOL STATE
  drag: DragState | null
  dragStartClient: [number, number] | null  // screen coordinates at pointer-down, before drag initiated (for lazy initiation)
  dragPending: DragPendingState | null  // pending drag info from onPointerDown, used for lazy initiation
  dragSnap: SnapTarget | null
  // Whether the gesture that last ended left a preview worth holding until its
  // solve lands. Only a geometry-moving drag that dispatched a mutation sets it:
  // a gesture that committed nothing has no solve coming, and a dim_label drag's
  // preview is `solved` itself. Written together with the drag in one store
  // action (see setDrag); the held-preview tracker reads both as one state.
  dragCommitted: boolean
  alignmentSnapPoint: [number, number] | null
  alignmentSnapKind: 'kinda_horizontal' | 'kinda_vertical' | null
  // `committed` is the gesture-end verdict. It defaults to false on every other
  // write (a drag start, a per-frame move, a dropped gesture), so only a real
  // committing pointer-up can leave a hold behind.
  setDrag: (drag: DragState | null, committed?: boolean) => void
  setDragStartClient: (pos: [number, number] | null) => void
  setDragPending: (pending: DragPendingState | null) => void
  setDragSnap: (snap: SnapTarget | null) => void
  setAlignmentSnap: (point: [number, number] | null, kind: 'kinda_horizontal' | 'kinda_vertical' | null) => void
  // Drops a live drag gesture (sketch vertex/edge, dimension label, or feature
  // handle) and its pointer/alignment residue WITHOUT touching the doc: used
  // where the doc is already being replaced (undo), so a pointer-up that
  // arrives afterward finds no drag to commit onto the new doc. Mirrors
  // clearPlacementState's rationale, and the assembly editor's equivalent
  // guard in resetTransientAssemblyState/applyUndoRedo.
  clearDragState: () => void

  // DRAW TOOL STATE
  drawPoints: [number, number][]
  drawHover: [number, number] | null
  drawSnapRefs: (string | null)[]
  // Transient draw mode: while a draw tool is armed, what it inserts from then
  // on is construction geometry. Not document state and not undoable.
  drawConstruction: boolean
  toggleDrawConstruction: () => void
  addDrawPoint: (pt: [number, number]) => void
  setDrawPoints: (pts: [number, number][]) => void
  setDrawHover: (pt: [number, number] | null) => void
  setDrawSnap: (refs: (string | null)[]) => void
  clearDraw: () => void
  // Stamp the in-progress drawing gesture down as its entity, the action Enter,
  // a right click and a double click perform. Returns false when the armed tool
  // has nothing left to finish, so the caller can leave the buffer untouched.
  finishDraw: () => boolean

  // NAVIGATION SUBSYSTEM
  isRotating: boolean
  setIsRotating: (rotating: boolean) => void

  // MODE STACK, tracks nested editor modes; must be empty when returning to "main"
  modeStack: string[]
  pushMode: (kind: string) => void
  popMode: (expectedKind?: string) => void

  // TOOL / SESSION STATE
  activeTool: ActiveTool
  activeFeatureId: string | null
  // The document origin (0,0,0) expressed in the ACTIVE sketch's local 2D frame.
  // [0,0] for the builtin planes, nonzero for a sketch on an offset or projected
  // face. Mirrors the kernel's `originLocal` so the origin snap can place a draw
  // click at the document origin instead of the plane-frame origin (a different
  // 3D point on a face-based plane). See wasm-kernel/partDocToSketches.ts.
  activeOriginLocal: [number, number]
  setActiveOriginLocal: (p: [number, number]) => void
  // Kinds of the active sketch's entities, published by Geometry3D while the
  // sketch is edited. Editor state, not a preference: applyConstraint's operand
  // validation reads it, so it lives with the state it gates.
  entityKindMap: Record<string, string>
  setEntityKindMap: (map: Record<string, string>) => void
  // The construction entities of the active sketch as `entity:<sketch>:<id>`
  // keys, published next to entityKindMap. mirrorSelectionPlan reads it to find
  // the centerline among several selected lines; being store state, a
  // construction toggle (or its undo) re-runs the toolbar verdict too.
  constructionEntityKeys: ReadonlySet<string>
  setConstructionEntityKeys: (keys: ReadonlySet<string>) => void
  // The active sketch's face-projection members as `entity:<sketch>:<id>` keys,
  // published next to constructionEntityKeys. The construction toolbar reads it
  // to warn that a member selection flips the whole wire, not one edge.
  faceProjectionMemberKeys: ReadonlySet<string>
  setFaceProjectionMemberKeys: (keys: ReadonlySet<string>) => void
  // The corner partner map of the active sketch, keyed by vertex selection id.
  // Published by Geometry3D from the same entities/constraints/initial it
  // renders; filletSelectionPlan reads it so the command gate and the store
  // action share one verdict.
  filletCornerMap: FilletCornerMap
  setFilletCornerMap: (map: FilletCornerMap) => void
  // Sticky-placement state: the picks the user has made inside the active
  // dimension-tool gesture. Empty until the first click, cleared on tool exit
  // or after the placement dialog closes.
  dimensionPicks: DimensionPick[]
  // Entity ids of projections this dimension gesture created on the active
  // sketch, so an aborted gesture can be recognised before the placement
  // transaction rewinds it, and so a replaced pick can drop its orphan.
  pendingBrepProjectionIds: string[]
  // The constraint id of the dimension the placement click just inserted, while
  // its editor is open. Guards that abandon a gesture (a tool switch, leaving
  // the sketch, arming a pick) read it together with the projection ids, since
  // a sketch-only placement has no projection to notice.
  pendingPlacementConstraintId: string | null
  // True while that marker names a row a label edit adopted rather than one a
  // placement inserted. A label is double-clicked under any tool, so only an
  // inserting gesture is bound to the dimension tool.
  pendingPlacementAdopted: boolean
  // Abandons the open placement: rewinds the transaction (its constraint and
  // every scratch projection go with no undo entries), drops the pick/commit
  // bookkeeping and closes the editor. Used when the gesture ends without a
  // commit (dialog cancel, tool switch, sketch exit).
  cancelPlacementGesture: () => void
  // Commits the open placement as one undo entry, then drops the bookkeeping.
  commitPlacementGesture: () => void
  // Opens the gesture a dimension label's value dialog writes live into: banks
  // any open placement first, then begins a placement that adopts the existing
  // row, so the dialog's writes land as one entry on commit and rewind on
  // cancel through the same funnels a fresh placement uses.
  beginValueEditGesture: (constraintId: string) => void
  // Drops the placement bookkeeping without touching the doc. Used where the
  // doc is already being replaced (undo), so a compensating rewind is unwanted.
  clearPlacementState: () => void
  // Latest cursor position in sketch-local world coords during dim placement.
  // Written by the R3F-side pointer projection on both pointermove and
  // pointerdown (see Drawing.tsx); read by finalizeDimensionPlacement to fill
  // `pos` on the new constraint so the dim lands at the press point instead of
  // the renderer's default offset.
  dimensionCursorWorld: [number, number] | null
  // The split tool's aim under the cursor, resolved by its marker from the
  // hover and read by its click (tools/SplitTool.ts). Transient, no undo.
  splitPreview: SplitPreview | null
  // A circle's first split point, held until the second click.
  splitPending: SplitPending | null
  // The trim tool's aim: the piece under the cursor and its bounding cuts,
  // resolved by its preview from the hover and read by its click
  // (tools/TrimTool.ts). Transient, no undo.
  trimPreview: TrimPreview | null
  // The extend tool's aim: the end under the cursor and the boundary it would
  // grow to, resolved by its preview from the hover and read by its click
  // (tools/ExtendTool.ts). Transient, no undo.
  extendPreview: ExtendPreview | null
  activePickField: ActivePickField | null
  chipOwnedSelection: Set<string>
  syncChipSelection: (values: string[]) => void
  clearChipSelection: () => void
  setActiveTool: (tool: ActiveTool) => void
  setActiveFeatureId: (id: string | null) => void
  // Returns a human-readable rejection when the selection cannot carry the
  // constraint (incompatible operand kinds), or null when the constraint was
  // authored or there was simply nothing to act on. The caller surfaces the
  // message; a devOnly console.warn reached nobody in a production build.
  applyConstraint: (kind: string) => string | null
  applyOffset: (distance: number) => void
  // Mirror the selection across its axis line (mirrorSelectionPlan). Returns a
  // human-readable rejection when the selection cannot carry the mirror, or
  // null when it was authored and there was nothing to reject.
  mirrorSelection: () => string | null
  // Fillet every selected sketch corner at `radius` (filletSelectionPlan).
  // Returns a human-readable rejection when the selection cannot carry the
  // fillet, or null when it was authored and there was nothing to reject.
  filletCorners: (radius: number) => string | null
  // Pattern the selected entities `count` times (source included) at `pitch`
  // along +X (patternSelectionPlan). Returns a human-readable rejection, or
  // null when it was authored or there was nothing to act on.
  patternEntities: (count: number, pitch: number) => string | null
  toggleConstruction: () => void
  deleteSelected: () => void
  // Convert every projected entity and projection tile in the selection to
  // ordinary geometry: `fixed` pins the baked position, `free` only breaks the
  // link. One undo entry for the whole selection; a target that cannot freeze
  // is reported through the sketch message port.
  freezeProjection: (mode: FreezeProjectionMode) => void
  addDimensionPick: (pick: DimensionPick) => void
  addBrepDimensionPick: (query: string, opts: { isVertexPick: boolean; sourceKind?: string | null }) => void
  clearDimensionPicks: () => void
  setDimensionCursorWorld: (p: [number, number] | null) => void
  setSplitPreview: (preview: SplitPreview | null) => void
  setSplitPending: (pending: SplitPending | null) => void
  setTrimPreview: (preview: TrimPreview | null) => void
  setExtendPreview: (preview: ExtendPreview | null) => void
  finalizeDimensionPlacement: (clientPos: [number, number]) => void
  // `seedSelection` is the insert-time exception to arming's clear rule: a
  // fresh add hands the user's standing selection to the new first chip, which
  // consumes it through usePickField once the editor mounts. A null field
  // ignores the seed.
  setActivePickField: (field: ActivePickField | null, seedSelection?: readonly string[]) => void
  // Clear the armed field only when it is still the named one, taking its
  // selection, mode entry and drag gesture with it. An unmounting row or a
  // hide calls this so a hidden chip cannot stay armed in the viewport.
  disarmPickField: (featureId: string, field: string) => void
}
