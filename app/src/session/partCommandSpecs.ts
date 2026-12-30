import { CONSTRAINTS, ENTITIES, CONSTRAINT_SHORTCUTS, ENTITY_SHORTCUTS } from '@/registry'
import type { ConstraintDef } from '@/registry'
import type { DocSession } from '@/session/DocSession'
import { errorResult, okResult, type Result, type SessionFailure } from '@/session/result'
import type { ActiveTool } from '@/types/cad'
import { filletSelectionPlan, mirrorSelectionPlan, patternSelectionPlan } from '@/utils/geometry/selectionPlans'
import { modalOwnsEscape } from '@/utils/core/modalEscape'
import { CORE_KEYBINDINGS, SKETCH_KEYBINDINGS } from '@/utils/core/keymaps'
import { canFinishDraw } from '@/utils/geometry/drawFinish'
import { narrowCommandName } from '@/utils/core/commandNames'
import { cannotEvaluate } from '@/utils/core/valueRules'
import { evalExpr } from '@/kernel/evalExpr'
import { planPatternEntities } from '@/utils/yamlMutations/sketchPattern'
import { MAX_PATTERN_INSTANCES } from '@/utils/geometry/sketchPattern'
import type { CommandName } from '@/utils/core/commandNames'
import { noParams, objectParams, Field, type CommandResult, type ErasedCommandSpec, type CommandSpec, type FieldSpec, type ParseOutcome } from '@/utils/core/commandSpec'
import { projectedSelectionTargets, type FreezeProjectionMode } from '@/utils/yamlMutations/freezeProjection'
import { edgeSelectionQuery, faceSelectionQuery } from '@/utils/query/faceSelection'
import { stripSelectionWrapper } from '@/utils/query/selectionId'
import { DEFAULT_EXTRUDE_DISTANCE } from '@/utils/yamlMutations'
import { NEEDS_SHEET_METAL } from '@/utils/sheetMetalPart'
import { NO_SHEET_TO_TOGGLE } from '@/utils/sheetView'
import { partFeatureToolGate, sketchToolGate } from '@/utils/sketchTool'
import { isDrawingTool } from '@/registry/toolRegistry'
import { gate, type ToolGate } from '@/utils/toolGate'
import type { FilletCornerMap } from '@/utils/geometry/filletCorner'

// The four ordered outcomes of the Escape key in the sketch editor. The first
// matching rule wins, so this is the single source of truth the `cancel_draw`
// command body and its tests both read from:
//   - 'modal'          a modal or the sketch value dialog owns Escape; do nothing.
//   - 'pick'           a pick field is open; clear the draw and drop the field.
//   - 'cancel_gesture' something is mid-draw (draw points or dimension picks);
//                      cancel just that, keep the armed tool so the next click
//                      starts a fresh entity.
//   - 'disarm'         nothing in progress; clear the draw and disarm the tool.
export type EscapeStage = 'modal' | 'pick' | 'cancel_gesture' | 'disarm'

export function escapeStage(fields: {
  modalOwns: boolean
  pendingDialog: unknown
  activePickField: unknown
  // drawPoints array from the store; length > 0 means an entity is half-placed.
  drawPoints: { length: number }
  // dimensionPicks array from the store; length > 0 means a dim is half-built.
  dimensionPicks: { length: number }
}): EscapeStage {
  if (fields.modalOwns || fields.pendingDialog !== null) return 'modal'
  if (fields.activePickField !== null) return 'pick'
  if (fields.drawPoints.length > 0 || fields.dimensionPicks.length > 0) return 'cancel_gesture'
  return 'disarm'
}

// The cancel half of the `cancel_draw` 'cancel_gesture' arm, shared with the
// undo command's first stage so the two cannot drift: both drop just the entity
// in progress and keep the armed tool for the next click. clearDraw first, then
// the dimension-only scratch cleanup that mirrors what setActiveTool does on a
// real tool switch (dropping the projections the gesture materialised).
export function cancelInProgressGesture(st: {
  clearDraw: () => void
  dimensionPicks: { length: number }
  cancelPlacementGesture: () => void
  clearDimensionPicks: () => void
}) {
  st.clearDraw()
  if (st.dimensionPicks.length > 0) {
    st.cancelPlacementGesture()
    st.clearDimensionPicks()
  }
}

export interface ShowMessagePayload {
  title: string
  message: string
  variant?: 'info' | 'success' | 'error'
}

// The part of the editor state a part command reads. It is structural rather
// than a store type so this table stays in the core: the page passes its live
// editor state, and a headless context passes the defaults no session drives.
export interface PartCommandState {
  activeFeatureId: string | null
  // The open feature editor's id, so the derive picker can be gated on an open edit.
  editingFeatureId?: string | null
  normalSelection: Set<string>
  entityKindMap: Record<string, string>
  constructionEntityKeys: ReadonlySet<string>
  filletCornerMap: FilletCornerMap
  activeTool: ActiveTool
  drawPoints: readonly [number, number][]
  dimensionPicks: readonly unknown[]
  // The constraint id a placement prompt is open for (null when no placement
  // editor is up) and the projections the gesture materialized. Undo and redo
  // resolve that gesture before they pop or reach history.
  pendingPlacementConstraintId: string | null
  pendingBrepProjectionIds: readonly string[]
  activePickField: unknown
  pendingDialog: unknown
  setActiveTool(tool: ActiveTool): void
  setActivePickField(field: unknown): void
  clearDraw(): void
  finishDraw(): boolean
  cancelPlacementGesture(): void
  commitPlacementGesture(): void
  clearDimensionPicks(): void
  toggleConstruction(): void
  toggleDrawConstruction(): void
  mirrorSelection(): string | null
  filletCorners(radius: number): string | null
  patternEntities(count: number, pitch: number): string | null
  applyOffset(distance: number): void
  applyConstraint(kind: string): string | null
  freezeProjection(mode: FreezeProjectionMode): void
}

/**
 * The live inputs of the sketch/part command table. The page builds one of
 * these around its session and page callbacks; a spec body reads everything it
 * needs from here, so a spec is static data and the table can be enumerated
 * headlessly. `state` and the page callbacks are the injected ports: the core
 * never imports the editor stores or the selection tools.
 */
export interface PartCommandContext {
  editor: 'part'
  // The live session. Undo/redo availability is read from its history, the
  // same stacks the toolbar mirrors.
  session: DocSession | null
  // The live editor state, read at call time. The page merges the L2 store and
  // the sketch UI store; a headless run supplies idle defaults.
  state(): PartCommandState
  undo(): void
  redo(): void
  // The page folds a mixed sketch and 3D selection through several stores and
  // returns nothing; a headless context that cannot perform the delete returns
  // a failure Result so the command never reads as an ok that did nothing.
  deleteSelectedFeatures(): CommandResult | void
  toggleSketchPlaneVisibility(): void
  togglePlaneVisibility(): void
  // Fit the model in view, the view cube's Home. Camera-only: a context with no
  // viewport (headless) has nothing to frame and does nothing.
  homeView(): void
  // The flat view's one command: flip the sheet the open feature works on,
  // the single selected tracked body, or the only tracked sheet. A context
  // with no sheet returns the failure the registry shows instead of an ok that
  // changed nothing.
  toggleSheetView(): CommandResult | void
  // Whether a tracked sheet body exists in the live solve, so "End sheet
  // metal" and the flat-view toggle are offered only when they can name one.
  // A context that cannot answer (a headless run) leaves them armed; the leaf
  // or page refuses by name.
  hasTrackedSheet?(): boolean
  // Whether the authored part is sheet metal, so the tools that need a body
  // report the same lock the toolbar shows. A context that cannot answer (the
  // headless command sweep) leaves them armed; the leaf refuses by name.
  hasSheetMetal?(): boolean
  // The project tool's selection-first action lives in the UI (it reads the
  // sketch store); a context that cannot project returns false.
  projectSelection(): boolean
  // A feature add: the session Result when the mutation ran, null when there
  // is no document yet.
  addFeature(kind: string, extra?: Record<string, unknown>): Result | null
  // Opens the derive source picker (the page owns the workspace list and guard).
  openDerivePicker?(): void
  // A refusal the user's action earned: the one transient surface, the toast.
  // The modal stays for what needs a decision or a long explanation.
  reject(message: string): void
  showMessage(payload: ShowMessagePayload): void
}

export type PartCommandSpec = ErasedCommandSpec<PartCommandContext>

// The canonical shortcut per command, first binding wins. The keymaps stay the
// single source; the specs mirror them for the docs table and tooltips.
function firstShortcut(pairs: readonly (readonly [string, CommandName])[]): Map<CommandName, string> {
  const map = new Map<CommandName, string>()
  for (const [key, command] of pairs) {
    if (!map.has(command)) map.set(command, key)
  }
  return map
}

const PART_SHORTCUTS = firstShortcut([
  ...CORE_KEYBINDINGS.map(b => [b.key, b.command] as const),
  ...SKETCH_KEYBINDINGS.map(b => [b.key, b.command] as const),
  ...CONSTRAINT_SHORTCUTS,
  ...ENTITY_SHORTCUTS,
])

function partShortcut(id: CommandName): string | undefined {
  return PART_SHORTCUTS.get(id)
}

function hasEntitySelection(st: PartCommandState): boolean {
  return Array.from(st.normalSelection).some(id => id.startsWith('entity:'))
}

/** The one verdict every sketch-only tool reports: true while a sketch is the
 *  open edit, otherwise the lock the toolbar button also shows. */
function sketchVerdict(ctx: PartCommandContext): ToolGate {
  return sketchToolGate(ctx.state().activeFeatureId)
}

/** The same verdict as a refusal, for a caller that executed a locked command
 *  anyway (a key binding or a script): the lock is not only a rendering
 *  concern, so a refused command arms and writes nothing. */
function sketchRefusal(ctx: PartCommandContext): SessionFailure | null {
  const verdict = sketchVerdict(ctx)
  return verdict === true ? null : errorResult('refused', verdict)
}

/** Wrap a spec that needs an open sketch: the sketch lock runs first, then the
 *  spec's own condition, and the body refuses rather than acting when a caller
 *  reaches it without passing the enabled check. */
function sketchOnly(spec: PartCommandSpec): PartCommandSpec {
  return {
    ...spec,
    enabled: ctx => {
      const verdict = sketchVerdict(ctx)
      return verdict === true ? spec.enabled(ctx) : verdict
    },
    run: (ctx, params) => sketchRefusal(ctx) ?? spec.run(ctx, params),
  }
}

/** The mirror of sketchVerdict: a sketch already owns the document, so no
 *  part-level add may run until its own OK or Cancel. */
function partFeatureVerdict(ctx: PartCommandContext): ToolGate {
  return partFeatureToolGate(ctx.state().activeFeatureId)
}

/** The same verdict as a refusal, for a caller that executed a locked add
 *  anyway (a key binding or a script). Reaching it writes nothing and leaves
 *  the sketch edit exactly as it was. */
function partFeatureRefusal(ctx: PartCommandContext): SessionFailure | null {
  const verdict = partFeatureVerdict(ctx)
  return verdict === true ? null : errorResult('refused', verdict)
}

/** Wrap a part-level feature add: the sketch-edit lock runs before the spec's
 *  own condition, and the body refuses rather than committing the sketch when a
 *  caller skips the enabled check. The sheet adds compose this outermost so a
 *  sketch edit reports its own lock before the sheet identity's. */
function partFeatureOnly(spec: PartCommandSpec): PartCommandSpec {
  return {
    ...spec,
    enabled: ctx => {
      const verdict = partFeatureVerdict(ctx)
      return verdict === true ? spec.enabled(ctx) : verdict
    },
    run: (ctx, params) => partFeatureRefusal(ctx) ?? spec.run(ctx, params),
  }
}

// A tool activation: disarm (null) or arm the tool id.
function toolSpec(id: CommandName, label: string, tool: ActiveTool): PartCommandSpec {
  return {
    id,
    label,
    shortcut: partShortcut(id),
    params: noParams(),
    enabled: () => true,
    undoable: false,
    run: ctx => {
      ctx.state().setActiveTool(tool)
      return okResult()
    },
  }
}

// A dimension placement is open when the store still names its prompt or holds
// the projections the gesture materialized. This is the tool switch's condition:
// every path that abandons a placement (undo, redo, a tool switch, leaving the
// sketch, arming a pick) resolves the same gesture.
function placementOpen(st: {
  pendingPlacementConstraintId: string | null
  pendingBrepProjectionIds: readonly string[]
}): boolean {
  return st.pendingPlacementConstraintId !== null || st.pendingBrepProjectionIds.length > 0
}

const undoSpec: PartCommandSpec = {
  id: 'undo',
  label: 'Undo',
  shortcut: partShortcut('undo'),
  params: noParams(),
  undoable: false,
  // The session owns the floor: inside a sketch with nothing of its own left to
  // revert this reads unavailable, so the toolbar and the shortcut grey out
  // instead of offering a keystroke that resolves to nothing. An open placement
  // is always undoable: the press cancels it even when no entry sits above the
  // session floor.
  enabled: ctx => {
    if (placementOpen(ctx.state())) return true
    return !ctx.session || !ctx.session.canUndo() ? 'nothing to undo' : true
  },
  run: ctx => {
    const st = ctx.state()
    // Undo shares Escape's cancel_gesture first stage: a half-placed draw
    // point or a half-built dimension is thrown away by the first Ctrl+Z
    // WITHOUT popping a real history entry. Without it, one keystroke both
    // discards the point and pops the stack -- two changes from one press.
    // With nothing in progress it falls through to the real undo unchanged.
    //
    // Deliberately NOT the 'pick' stage: an armed pick field is not a
    // half-placed gesture, it is part of the edit session that owns the
    // document (a just-added feature's editor arms one), and undo's contract
    // there is "commit the open work, then pop" -- Part.addFeatureCancel
    // pins Ctrl+Z removing the feature that armed the field. Escape's 'pick'
    // arm is about abandoning a gesture, so it stays with cancel_draw only.
    // A placement whose prompt is open owns the gesture: undo cancels it and
    // stops there, exactly as the keyboard path would. Without this the toolbar
    // undo would cancel the transaction in the session while the store's
    // pending id and the dialog survived against a constraint the rewind removed.
    if (placementOpen(st)) {
      st.cancelPlacementGesture()
      return okResult()
    }
    if (st.drawPoints.length > 0 || st.dimensionPicks.length > 0) {
      cancelInProgressGesture(st)
      return okResult()
    }
    ctx.undo()
    return okResult()
  },
}

const redoSpec: PartCommandSpec = {
  id: 'redo',
  label: 'Redo',
  shortcut: partShortcut('redo'),
  params: noParams(),
  undoable: false,
  enabled: ctx => (!ctx.session || !ctx.session.canRedo() ? 'nothing to redo' : true),
  run: ctx => {
    const st = ctx.state()
    // Redo resolves a placement the way the session does: the finished
    // dimension is kept by committing it. Clearing only in the session would
    // leave the store believing a prompt is still up.
    if (placementOpen(st)) {
      st.commitPlacementGesture()
      return okResult()
    }
    ctx.redo()
    return okResult()
  },
}

const deleteSelectedSpec: PartCommandSpec = {
  id: 'delete_selected',
  label: 'Delete selection',
  shortcut: partShortcut('delete_selected'),
  params: noParams(),
  undoable: true,
  enabled: () => true,
  // The page handler owns the whole selection: it folds a mixed sketch + 3D
  // selection into one commitMutationGroup, and otherwise defers the sketch
  // half to the store's own deleteSelected (which dispatches and wipes). It
  // must run first so it sees the full selection before any store wipe. A
  // context that cannot perform the delete (headless) returns a failure, which
  // is propagated instead of being flattened into an ok.
  run: ctx => ctx.deleteSelectedFeatures() ?? okResult(),
}

const toggleSketchPlaneVisibilitySpec: PartCommandSpec = {
  id: 'toggle_sketch_plane_visibility',
  label: 'Toggle reference geometry',
  shortcut: partShortcut('toggle_sketch_plane_visibility'),
  params: noParams(),
  undoable: true,
  enabled: () => true,
  run: ctx => {
    ctx.toggleSketchPlaneVisibility()
    return okResult()
  },
}

const togglePlaneVisibilitySpec: PartCommandSpec = {
  id: 'toggle_plane_visibility',
  label: 'Toggle planes',
  shortcut: partShortcut('toggle_plane_visibility'),
  params: noParams(),
  undoable: true,
  enabled: () => true,
  run: ctx => {
    ctx.togglePlaneVisibility()
    return okResult()
  },
}

// The view cube's Home button and the `f` key are this one command. It moves
// only the camera, so it records nothing and holds in every mode, a sketch
// edit included.
const viewHomeSpec: PartCommandSpec = {
  id: 'view_home',
  label: 'Home view',
  shortcut: partShortcut('view_home'),
  params: noParams(),
  undoable: false,
  enabled: () => true,
  run: ctx => {
    ctx.homeView()
    return okResult()
  },
}

// The flat view's command, with no default key binding: it flips the sheet the
// open feature works on, the single selected tracked body, or the only tracked
// sheet. The page owns that resolution (it reads the sheets map and the
// selection), so a headless context answers unsupported rather than silently
// doing nothing. It writes the persisted sheet view, so it is a part-level
// edit: a sketch edit locks it with the same gate as the adds, and a part that
// is not sheet metal reports the sheet-body lock the toolbar disables with.
// A tracked sheet is required too; several tracked sheets stay enabled because
// the click explains the choice.
const toggleSheetViewSpec: PartCommandSpec = {
  id: 'toggle_sheet_view',
  label: 'Toggle flat view',
  shortcut: partShortcut('toggle_sheet_view'),
  params: noParams(),
  undoable: true,
  enabled: toggleSheetVerdict,
  run: ctx => toggleSheetRefusal(ctx) ?? ctx.toggleSheetView() ?? okResult(),
}

// The store spells select mode `activeTool: null`, so this disarms rather
// than arming anything. Select behavior is the dispatchSketchClick fallback
// (`state.toggleNormalSelection`) plus the backplane clear, not a registered
// tool; `getEffectiveTool(null)` resolves to 'drag'. Kept as a
// programmatic-only command for toolbar/keymap compatibility.
const selectToolSpec = toolSpec('set_tool_select', 'Select tool', null)

const dragToolSpec = toolSpec('set_tool_drag', 'Drag tool', 'drag')

// Drawing-entity tools are derived from the registry so a newly registered
// entity (e.g. ellipse) automatically gets its set_tool_<activeTool> command
// -- the toolbar button dispatches set_tool_<activeTool>, so a missing entry
// silently makes the tool unclickable.
const entityToolSpecs: PartCommandSpec[] = ENTITIES
  .filter(e => e.activeTool && e.activeTool !== 'project')
  .map(e => toolSpec(narrowCommandName('set_tool_' + e.activeTool), `${e.label} tool`, e.activeTool!))

// Project is a selection action first, a pick tool second: with something
// already selected it projects the whole selection and consumes it, so the
// click that invoked the tool is also the click that finished it. Only an
// empty (or unprojectable) selection falls through to the pick flow.
const projectToolSpec: PartCommandSpec = {
  id: 'set_tool_project',
  label: 'Project tool',
  shortcut: partShortcut('set_tool_project'),
  params: noParams(),
  undoable: false,
  enabled: () => true,
  run: ctx => {
    if (!ctx.projectSelection()) ctx.state().setActiveTool('project')
    return okResult()
  },
}

// Rect, center_rect and n-gon are compound drawing tools with no ENTITIES
// entry, so their set_tool_<tool> commands are hardcoded (the toolbar
// buttons dispatch them; a missing entry would make a button silently inert).
const rectToolSpec = toolSpec('set_tool_rect', 'Rectangle tool', 'rect')
const centerRectToolSpec = toolSpec('set_tool_center_rect', 'Center rectangle tool', 'center_rect')
const ngonToolSpec = toolSpec('set_tool_ngon', 'N-gon tool', 'ngon')
const dimensionToolSpec = toolSpec('set_tool_dimension', 'Dimension tool', 'dimension')
// Split is a selection tool with no ENTITIES entry: it cuts the curve it is
// clicked on rather than drawing one.
const splitToolSpec = toolSpec('set_tool_split', 'Split tool', 'split')
// Trim is the same kind of selection tool: it removes the piece it is clicked on.
const trimToolSpec = toolSpec('set_tool_trim', 'Trim tool', 'trim')
// Extend grows the end it is clicked near along its carrier to a boundary.
const extendToolSpec = toolSpec('set_tool_extend', 'Extend tool', 'extend')

const toggleConstructionSpec: PartCommandSpec = {
  id: 'toggle_construction',
  label: 'Toggle construction (draw or selection)',
  shortcut: partShortcut('toggle_construction'),
  params: noParams(),
  undoable: true,
  enabled: () => true,
  run: ctx => {
    const st = ctx.state()
    if (st.activeTool !== null && isDrawingTool(st.activeTool)) st.toggleDrawConstruction()
    else st.toggleConstruction()
    return okResult()
  },
}

const freezeModeField: FieldSpec<FreezeProjectionMode> = {
  type: '"fixed" | "free"',
  parse: (raw): ParseOutcome<FreezeProjectionMode> => raw === 'fixed' || raw === 'free'
    ? { ok: true, value: raw }
    : { ok: false, error: 'expected "fixed" or "free"' },
}

// The freeze command is selection-driven: the context menu selects its picked
// entity or tile first, and the command palette uses the current selection.
// `enabled` reads the document because only a projection row (or a face
// projection's member) can be frozen; a plain entity selection is not enough.
const freezeProjectionSpec: CommandSpec<PartCommandContext, { mode: FreezeProjectionMode }> = {
  id: 'freeze_projection',
  label: 'Convert projection to fixed',
  shortcut: partShortcut('freeze_projection'),
  params: objectParams({ mode: freezeModeField }),
  undoable: true,
  enabled: ctx => {
    const st = ctx.state()
    if (st.activeFeatureId === null || st.normalSelection.size === 0) {
      return 'no projected entity or projection selected'
    }
    const feature = (ctx.session?.getDoc()?.features ?? [])
      .find(candidate => candidate.id === st.activeFeatureId)
    if (feature?.kind !== 'sketch') return 'no projected entity or projection selected'
    return projectedSelectionTargets(feature, st.normalSelection).length > 0
      ? true
      : 'no projected entity or projection selected'
  },
  run: (ctx, { mode }) => {
    ctx.state().freezeProjection(mode)
    return okResult()
  },
}

/**
 * Maps one constraint definition to its `apply_<kind>` command spec. The
 * not-implemented notice is reachable only for a constraint explicitly flagged
 * `implemented: false`; a missing keyboard shortcut never means "not
 * implemented", only that the constraint is not bound to a key. A refusal from
 * the applier is a rejection toast, not the notice modal.
 */
export function constraintCommandSpec(c: ConstraintDef): CommandSpec<PartCommandContext, null> {
  return {
    id: narrowCommandName(`apply_${c.kind}`),
    label: `Apply ${c.label}`,
    shortcut: partShortcut(narrowCommandName(`apply_${c.kind}`)),
    params: noParams(),
    undoable: true,
    enabled: () => true,
    run: ctx => {
      if (c.implemented === false) {
        ctx.showMessage({ title: 'Not Implemented', message: `Constraint "${c.label}" is not yet implemented.`, variant: 'info' })
        return okResult()
      }
      const reason = ctx.state().applyConstraint(c.kind)
      if (reason !== null) ctx.reject(reason)
      return okResult()
    },
  }
}

const constraintSpecs: PartCommandSpec[] = CONSTRAINTS.map(constraintCommandSpec)

// The keyboard/mouse stamp-down twin of cancel_draw: finishes the gesture in
// progress instead of throwing it away. Bound to Enter in sketch-edit mode; a
// right click and a double click on the draw plane call the same store action.
const finishDrawSpec: PartCommandSpec = {
  id: 'finish_draw',
  label: 'Finish drawing',
  shortcut: partShortcut('finish_draw'),
  params: noParams(),
  undoable: true,
  enabled: ctx => (canFinishDraw(ctx.state().activeTool, ctx.state().drawPoints) ? true : 'nothing to finish'),
  run: ctx => {
    ctx.state().finishDraw()
    return okResult()
  },
}

const cancelDrawSpec: PartCommandSpec = {
  id: 'cancel_draw',
  label: 'Cancel',
  shortcut: partShortcut('cancel_draw'),
  params: noParams(),
  undoable: false,
  enabled: () => true,
  run: ctx => {
    // Escape is shared. Every modal on the Dialog shell and the sketch value
    // dialog bind their own window listener, so both they and this command
    // see the same keystroke: without standing down, dismissing a message box
    // would also throw away the draw and the armed tool behind it. Each
    // dialog closes itself, so Escape still does exactly one thing.
    const st = ctx.state()
    switch (escapeStage({
      modalOwns: modalOwnsEscape(),
      pendingDialog: st.pendingDialog,
      activePickField: st.activePickField,
      drawPoints: st.drawPoints,
      dimensionPicks: st.dimensionPicks,
    })) {
      // A modal or the sketch value dialog owns Escape: leave everything as is.
      case 'modal':
        return okResult()
      // A pick field is open (invariant: activeTool is null here, so there is
      // no tool to keep). Clear both, pick before tool to satisfy the mode
      // stack ordering invariant.
      case 'pick':
        st.clearDraw()
        st.setActivePickField(null)
        st.setActiveTool(null)
        return okResult()
      // Something is mid-gesture under the armed tool: cancel just that,
      // leaving the tool armed so the next click starts a fresh entity. The
      // dimension branch also drops the scratch projections the gesture
      // materialised, mirroring what setActiveTool does on a real tool switch.
      case 'cancel_gesture':
        cancelInProgressGesture(st)
        return okResult()
      // Nothing in progress: the historical Escape, clear the draw and
      // disarm. Pick first, tool second: on a desynced stack with 'pick' on
      // top the tool's deactivate hook would otherwise pop the pick's entry.
      case 'disarm':
        st.clearDraw()
        st.setActivePickField(null)
        st.setActiveTool(null)
        return okResult()
    }
  },
}

// Mirror is a selection action like offset, not a draw mode: the selected
// entities are the sources and one selected line is the axis (the construction
// one when several lines are selected), so no value dialog is needed. `enabled`
// and the store action read the same mirrorSelectionPlan over the same store
// state, so a keyboard press on a selection that cannot carry the mirror is
// refused at the gate rather than silently dropped.
const mirrorSpec: PartCommandSpec = {
  id: 'mirror_entities',
  label: 'Mirror selection',
  shortcut: partShortcut('mirror_entities'),
  params: noParams(),
  undoable: true,
  enabled: ctx => {
    const st = ctx.state()
    const plan = mirrorSelectionPlan(st.normalSelection, st.activeFeatureId, st.entityKindMap, st.constructionEntityKeys)
    return 'reason' in plan ? plan.reason : true
  },
  run: ctx => {
    const reason = ctx.state().mirrorSelection()
    if (reason !== null) ctx.reject(reason)
    return okResult()
  },
}

// Fillet is a selection action like mirror: every selected sketch vertex is one
// corner and its partner comes from the published corner map. The radius is
// data, and the toolbar path collects it through openFilletDialog. `enabled` and
// the store action read the same filletSelectionPlan over the same state, so a
// press on a vertex with no unique line partner is refused at the gate.
const filletCornersSpec: CommandSpec<PartCommandContext, { radius: number }> = {
  id: 'fillet_corners',
  label: 'Fillet corners',
  shortcut: partShortcut('fillet_corners'),
  params: objectParams({ radius: Field.number() }),
  undoable: true,
  enabled: ctx => {
    const st = ctx.state()
    const plan = filletSelectionPlan(st.normalSelection, st.activeFeatureId, st.filletCornerMap)
    return 'reason' in plan ? plan.reason : true
  },
  run: (ctx, { radius }) => {
    const reason = ctx.state().filletCorners(radius)
    if (reason !== null) ctx.reject(reason)
    return okResult()
  },
}

// Pattern is a selection action like mirror: the selected entities of the
// active sketch are the sources. The dialog front end is the linear case along
// +X; grid, rotate and copy are drive modes. `enabled` and the store action
// read the same patternSelectionPlan, so the gate cannot drift from the action.
const patternEntitiesSpec: CommandSpec<PartCommandContext, { count: number; pitch: number }> = {
  id: 'pattern_entities',
  label: 'Pattern entities',
  shortcut: partShortcut('pattern_entities'),
  params: objectParams({ count: Field.number(), pitch: Field.number() }),
  undoable: true,
  enabled: ctx => {
    const st = ctx.state()
    const plan = patternSelectionPlan(st.normalSelection, st.activeFeatureId)
    return 'reason' in plan ? plan.reason : true
  },
  run: (ctx, { count, pitch }) => {
    // The applier refuses silently (a dev warn), so the document checks the
    // drive rule runs (the cap, a projected source, the entity limit) are run
    // here first and shown, instead of dispatching a step that writes nothing.
    const st = ctx.state()
    const selection = patternSelectionPlan(st.normalSelection, st.activeFeatureId)
    const doc = ctx.session?.getDoc() ?? null
    if (!('reason' in selection) && doc !== null) {
      const plan = planPatternEntities(doc, {
        featureId: st.activeFeatureId!, sourceIds: selection.sourceIds, mode: 'linear', count, pitch,
      })
      if ('reason' in plan) {
        ctx.reject(plan.reason)
        return okResult()
      }
    }
    const reason = st.patternEntities(count, pitch)
    if (reason !== null) ctx.reject(reason)
    return okResult()
  },
}

/** The pattern dialog's text, `count pitch` (or `count, pitch`), each an
 *  expression: `4 12` and `2*3 10` both read. A reason when it does not. Pure,
 *  so the dialog's parse is tested without a store. */
export function parsePatternInput(input: string): { count: number; pitch: number } | { reason: string } {
  const text = input.trim()
  const parts = (text.includes(',') ? text.split(',') : text.split(/\s+/)).map(s => s.trim()).filter(s => s !== '')
  if (parts.length !== 2) return { reason: `enter "count pitch", for example "4 12", got "${text}"` }
  const count = evalExpr(parts[0])
  const pitch = evalExpr(parts[1])
  if (isNaN(count)) return { reason: cannotEvaluate(parts[0]) }
  if (isNaN(pitch)) return { reason: cannotEvaluate(parts[1]) }
  if (!Number.isInteger(count) || count < 2) return { reason: `count must be a whole number of at least 2 (the source included), got ${count}` }
  if (count > MAX_PATTERN_INSTANCES) return { reason: `count ${count} is above the cap of ${MAX_PATTERN_INSTANCES} instances` }
  if (pitch === 0) return { reason: 'pitch must not be zero' }
  return { count, pitch }
}

// Offset is a selection action, not a draw mode: it operates on the currently
// selected sketch entities. The distance is data; the dialog below is only the
// user-facing front end that collects it and calls execute.
const offsetSpec: CommandSpec<PartCommandContext, { distance: number }> = {
  id: 'apply_offset',
  label: 'Offset selection',
  shortcut: partShortcut('apply_offset'),
  params: objectParams({ distance: Field.number() }),
  undoable: true,
  enabled: ctx => (hasEntitySelection(ctx.state()) ? true : 'no entities selected'),
  run: (ctx, { distance }) => {
    ctx.state().applyOffset(distance)
    return okResult()
  },
}

/** The one verdict the sheet-metal-body tools report: true, or the lock the
 *  toolbar also shows. Shared by the three sheet specs below. */
function sheetMetalVerdict(ctx: PartCommandContext): ToolGate {
  return ctx.hasSheetMetal === undefined ? true : gate(ctx.hasSheetMetal(), NEEDS_SHEET_METAL)
}

/** The same verdict as a refusal, for a caller that executed a locked command
 *  anyway (a script, a future key binding): the lock is not only a rendering
 *  concern, so a refused command writes nothing and names the reason. */
function sheetMetalRefusal(ctx: PartCommandContext): SessionFailure | null {
  const verdict = sheetMetalVerdict(ctx)
  return verdict === true ? null : errorResult('refused', verdict)
}

/** The flat view's verdict: the sketch lock, then the sheet-metal identity
 *  lock, then a tracked sheet to toggle. Several tracked sheets stay enabled;
 *  the click explains the choice. A headless context that cannot answer stays
 *  armed, like the sheet identity lock. */
function toggleSheetVerdict(ctx: PartCommandContext): ToolGate {
  const sketch = partFeatureVerdict(ctx)
  if (sketch !== true) return sketch
  const sheet = sheetMetalVerdict(ctx)
  if (sheet !== true) return sheet
  return ctx.hasTrackedSheet === undefined || ctx.hasTrackedSheet()
    ? true
    : NO_SHEET_TO_TOGGLE
}

function toggleSheetRefusal(ctx: PartCommandContext): SessionFailure | null {
  const verdict = toggleSheetVerdict(ctx)
  return verdict === true ? null : errorResult('refused', verdict)
}

export const DERIVE_FEATURE_EDIT_LOCK = 'finish or cancel the feature edit first'

function deriveFeatureVerdict(ctx: PartCommandContext): ToolGate {
  const editing = ctx.state().editingFeatureId ?? null
  return gate(editing === null, DERIVE_FEATURE_EDIT_LOCK)
}

function derivePartSpec(): PartCommandSpec {
  return {
    id: 'derive_part',
    label: 'Derive Part',
    shortcut: partShortcut('derive_part'),
    params: noParams(),
    undoable: true,
    enabled: ctx => deriveFeatureVerdict(ctx),
    run: ctx => {
      const locked = partFeatureRefusal(ctx)
      if (locked !== null) return locked
      const verdict = deriveFeatureVerdict(ctx)
      if (verdict !== true) return errorResult('refused', verdict)
      ctx.openDerivePicker?.()
      return okResult()
    },
  }
}

function addFeatureSpec(id: CommandName, label: string, kind: string, extra?: Record<string, unknown>): PartCommandSpec {
  return {
    id,
    label,
    shortcut: partShortcut(id),
    params: noParams(),
    undoable: true,
    enabled: () => true,
    run: ctx => ctx.addFeature(kind, extra) ?? okResult(),
  }
}

const addExtrudeSpec = addFeatureSpec('add_extrude', 'Add extrude', 'extrude', { sketchQuery: '', distance: DEFAULT_EXTRUDE_DISTANCE })
const addHoleSpec = addFeatureSpec('add_hole', 'Add hole', 'hole')
const addSurfaceMarkSpec = addFeatureSpec('add_surface_mark', 'Add surface mark', 'surface_mark')
const addTransformSpec = addFeatureSpec('add_transform', 'Add transform', 'transform')
const addShellSpec = addFeatureSpec('add_shell', 'Add shell', 'shell')
const addMoveFaceSpec = addFeatureSpec('add_move_face', 'Add move face', 'move_face')
const addDeleteFaceSpec = addFeatureSpec('add_delete_face', 'Add delete face', 'delete_face')
const addSplitSpec = addFeatureSpec('add_split', 'Add split', 'split')
const addLinearPatternSpec = addFeatureSpec('add_linear_pattern', 'Add linear pattern', 'linear_pattern')
const addCircularPatternSpec = addFeatureSpec('add_circular_pattern', 'Add circular pattern', 'circular_pattern')
const addCurvePatternSpec = addFeatureSpec('add_curve_pattern', 'Add curve pattern', 'curve_pattern')
const addInstancePatternSpec = addFeatureSpec('add_instance_pattern', 'Add instance pattern', 'instance_pattern')
const addWrapSpec = addFeatureSpec('add_wrap', 'Add wrap', 'wrap', { sketchQuery: '' })
const derivePartCommand = derivePartSpec()
// The start's face is the whole of its intent, so the command seeds it from an
// armed face selection; with none the form opens waiting for the pick.
const addSheetMetalStartSpec: PartCommandSpec = {
  ...addFeatureSpec('add_sheet_metal_start', 'Convert to sheet metal', 'sheet_metal_start'),
  run: ctx => {
    const face = [...ctx.state().normalSelection]
      .map(faceSelectionQuery)
      .find((query): query is string => query !== null)
    return ctx.addFeature('sheet_metal_start', face === undefined ? undefined : { fixed_face: face }) ?? okResult()
  },
}

// An edge selection arms the flange's edge list; with none the form opens
// waiting for the first outline-edge pick. The leaf owns the outline test, so a
// bend line or a thickness edge picked here lands as the feature's refusal with
// its nearest-outline hint. A plain part is refused up front by the same lock
// the toolbar disables with, from the one sheet-metal predicate.
const addSheetEdgeFlangeSpec: PartCommandSpec = {
  ...addFeatureSpec('add_sheet_edge_flange', 'Edge flange', 'sheet_edge_flange'),
  enabled: sheetMetalVerdict,
  run: ctx => {
    const locked = sheetMetalRefusal(ctx)
    if (locked !== null) return locked
    const edges = [...ctx.state().normalSelection]
      .map(edgeSelectionQuery)
      .filter((query): query is string => query !== null)
    return ctx.addFeature('sheet_edge_flange', edges.length === 0 ? undefined : { edges }) ?? okResult()
  },
}

// A sketch line selection arms the bend's line; with none the form opens
// waiting for the line pick. The leaf owns the straight-line and crossing
// tests, so an arc or a line ending inside the panel lands as the feature's
// own refusal. A plain part is refused by the same sheet-metal lock as Edge
// flange.
const addSheetBendSpec: PartCommandSpec = {
  ...addFeatureSpec('add_sheet_bend', 'Bend', 'sheet_bend'),
  enabled: sheetMetalVerdict,
  run: ctx => {
    const locked = sheetMetalRefusal(ctx)
    if (locked !== null) return locked
    const line = [...ctx.state().normalSelection]
      .map(selectionId => selectionId.startsWith('entity:') ? stripSelectionWrapper(selectionId) : null)
      .find((query): query is string => query !== null)
    return ctx.addFeature('sheet_bend', line === undefined ? undefined : { line }) ?? okResult()
  },
}

// The end is offered only when a tracked body exists to end, and only on a
// sheet part at all. The start id is left empty: the leaf resolves the one
// tracked sheet, and a document with several leaves the form to name one.
const addSheetMetalEndSpec: PartCommandSpec = {
  ...addFeatureSpec('add_sheet_metal_end', 'End sheet metal', 'sheet_metal_end'),
  enabled: ctx => {
    const sheet = sheetMetalVerdict(ctx)
    if (sheet !== true) return sheet
    return ctx.hasTrackedSheet === undefined || ctx.hasTrackedSheet()
      ? true
      : 'no tracked sheet body'
  },
}

/**
 * The sketch/part editor's full command table. Static data: every body reads
 * its inputs from the context it is handed, so the list can be registered for
 * any mounted editor and enumerated in tests without a DOM.
 */
export const PART_COMMAND_SPECS: readonly ErasedCommandSpec<PartCommandContext>[] = [
  undoSpec,
  redoSpec,
  deleteSelectedSpec,
  toggleSketchPlaneVisibilitySpec,
  togglePlaneVisibilitySpec,
  viewHomeSpec,
  // The shared select/drag modes stay available outside a sketch; everything
  // below that arms a sketch tool or acts on sketch entities needs one.
  selectToolSpec,
  dragToolSpec,
  ...entityToolSpecs.map(sketchOnly),
  sketchOnly(projectToolSpec),
  sketchOnly(rectToolSpec),
  sketchOnly(centerRectToolSpec),
  sketchOnly(ngonToolSpec),
  sketchOnly(dimensionToolSpec),
  sketchOnly(splitToolSpec),
  sketchOnly(trimToolSpec),
  sketchOnly(extendToolSpec),
  sketchOnly(toggleConstructionSpec),
  sketchOnly(freezeProjectionSpec),
  ...constraintSpecs.map(sketchOnly),
  sketchOnly(finishDrawSpec),
  cancelDrawSpec,
  sketchOnly(mirrorSpec),
  sketchOnly(filletCornersSpec),
  sketchOnly(patternEntitiesSpec),
  sketchOnly(offsetSpec),
  // Every part-level add is closed while a sketch is the open edit: an add
  // would have to commit the half-authored sketch to exist.
  partFeatureOnly(addExtrudeSpec),
  partFeatureOnly(addHoleSpec),
  partFeatureOnly(addSurfaceMarkSpec),
  partFeatureOnly(addTransformSpec),
  partFeatureOnly(addShellSpec),
  partFeatureOnly(addMoveFaceSpec),
  partFeatureOnly(addDeleteFaceSpec),
  partFeatureOnly(addSplitSpec),
  partFeatureOnly(addLinearPatternSpec),
  partFeatureOnly(addCircularPatternSpec),
  partFeatureOnly(addCurvePatternSpec),
  partFeatureOnly(addInstancePatternSpec),
  partFeatureOnly(derivePartCommand),
  partFeatureOnly(addWrapSpec),
  partFeatureOnly(addSheetMetalStartSpec),
  partFeatureOnly(addSheetEdgeFlangeSpec),
  partFeatureOnly(addSheetBendSpec),
  partFeatureOnly(addSheetMetalEndSpec),
  toggleSheetViewSpec,
]
