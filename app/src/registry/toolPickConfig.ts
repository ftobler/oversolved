import type { ActiveTool } from '@/types/cad'
import {
  FACE_LAYER_NAME,
  SKETCH_SURFACE_LAYER_NAME, DIMENSION_LABEL_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME,
  REFERENCE_EDGE_LAYER_NAME, PLANE_LAYER_NAME, PART_EDITOR_PICK_LAYER_NAMES,
  SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME,
} from '@/picking/layerNames'

/**
 * The complete, typed interaction policy for a tool. Every field that a tool
 * could vary about picking/selection/arming lives here so the set is in one
 * place and is reset by construction: the active tool's config fully replaces
 * the previous one, so there is no per-knob "set on activate, forget to reset
 * on deactivate" hazard. Switching tools switches the whole record atomically.
 *
 * The forcing functions this design buys (see TOOL_PICK_CONFIG below):
 *   - add a field here  -> every preset / entry fails to compile until it
 *     supplies a value, so a new knob can never be silently skipped;
 *   - add an ActiveTool -> the exhaustive Record fails to compile until the new
 *     tool declares its policy, so a new tool can never fall through to a
 *     hidden default.
 *
 * IMPORTANT: never fill gaps with `{ ...DEFAULT, ...override }`. A spread/Partial
 * default merge silently satisfies a missing field and destroys both guarantees.
 * Defaults must come from explicit, fully-typed presets only.
 */
export interface ToolPickConfig {
  /**
   * ID layers the pointer dispatcher (and rubber-band select) may route a pick
   * from. `null` means "all layers" (no filter). A non-null set is intersected
   * with the consumer's own consumed-layer set.
   */
  allowedLayers: ReadonlySet<string> | null
  /**
   * Whether entering this tool clears the current normal selection. Used so a
   * tool that gathers its own picks (e.g. dimension) is not contaminated by a
   * pre-existing selection.
   */
  clearsSelectionOnEnter: boolean
  /**
   * Whether committing a gesture leaves the tool armed for the next one. false
   * disarms back to idle select, the historical one-shot behaviour. The flag
   * owns the decision, not the tool: the adapter consults it after a commit.
   */
  staysArmedAfterCommit: boolean
  /**
   * Whether a sketch that is not being edited registers its entity and vertex
   * pick ids while this tool is armed. Idle select and every drawing tool keep
   * inactive sketches inert so a click inside one sketch never selects another
   * sketch's line; the project tool needs those ids because a foreign sketch is
   * a projection source. See `sketchPickRegistrationEnabled`.
   */
  picksInactiveSketches: boolean
  /**
   * Whether the sketch being edited registers its own pick ids (area surfaces,
   * entities, vertices, inferred contacts, dimension labels and the origin
   * marker). True for every tool that works with the sketch; false for project,
   * which can never target the edited sketch and whose ids would otherwise paint
   * over the B-rep the click is aiming at.
   */
  picksEditedSketch: boolean
}

// Every filtered preset is the full pick-layer list minus an explicit exclusion
// set, so a layer added to PART_EDITOR_PICK_LAYER_NAMES is pickable under every
// tool until that tool deliberately excludes it. The exclusion lists are the
// policy; keep them exhaustive.
function allExcept(excluded: readonly string[]): ReadonlySet<string> {
  const drop = new Set(excluded)
  return new Set(PART_EDITOR_PICK_LAYER_NAMES.filter(name => !drop.has(name)))
}

// Drawing tools: no dimension labels (clicks must reach draw points), no feature
// handles, no body FACE (a face under the cursor is never a snap; body vertices
// and edges are, through the snap sketch), no reference edges and no sketch
// surface. The B-rep vertex and edge layers stay allowed: a draw click snaps to
// them and the commit projects the body element.
export const SKETCH_DRAW_EXCLUDED = [
  DIMENSION_LABEL_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME,
  FACE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME,
  SKETCH_SURFACE_LAYER_NAME,
] as const

// Project tool: adds the B-rep layers back so 3D geometry can be projected;
// still no dimension labels or feature handles. The document planes are dropped
// too: a plane is not a projection source, so under project it is a dead click
// and a misleading hover. sketchSurface stays excluded as the second gate, but
// the edited sketch's own layers are not registered at all while project is
// armed (see `picksEditedSketch`), so they are not merely "excluded but
// blocking".
export const PROJECT_EXCLUDED = [
  DIMENSION_LABEL_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME, SKETCH_SURFACE_LAYER_NAME,
  PLANE_LAYER_NAME,
] as const

// Dimension tool: the document planes name no point or curve, so they are no
// dimension target. Left pickable, a click on one resolved as a plane hit and
// toggled the plane into the selection instead of reading as the empty-space
// click that places the dimension; the planes fill most of the view behind a
// sketch, so placement failed wherever the label landed over one.
export const DIMENSION_EXCLUDED = [PLANE_LAYER_NAME] as const

// ─── Presets: the only sites where a new field's default is decided ───
// Select / drag / offset can pick anything (no filter). The dimension tool
// drops the planes and additionally wipes selection on enter.
const FULL_PICK: ToolPickConfig = {
  allowedLayers: null, clearsSelectionOnEnter: false, staysArmedAfterCommit: false,
  picksInactiveSketches: false, picksEditedSketch: true,
}
const DIMENSION_PICK: ToolPickConfig = {
  allowedLayers: allExcept(DIMENSION_EXCLUDED), clearsSelectionOnEnter: true, staysArmedAfterCommit: true,
  picksInactiveSketches: false, picksEditedSketch: true,
}
const SKETCH_DRAW: ToolPickConfig = {
  allowedLayers: allExcept(SKETCH_DRAW_EXCLUDED), clearsSelectionOnEnter: false, staysArmedAfterCommit: true,
  picksInactiveSketches: false, picksEditedSketch: true,
}
// Split tool: aims at the edited sketch's curves and the vertices and
// inferred contacts that snap the cut, the same layers a drawing tool reads.
// It gathers its own target, so a standing selection is dropped on enter, and
// it stays armed so the user can cut curve after curve.
const SPLIT_PICK: ToolPickConfig = {
  allowedLayers: allExcept(SKETCH_DRAW_EXCLUDED), clearsSelectionOnEnter: true, staysArmedAfterCommit: true,
  picksInactiveSketches: false, picksEditedSketch: true,
}
// Trim tool: aims at the edited sketch's curves; the cuts come from the cut
// query, not a snap, but the same layers keep the hover on what a draw tool
// sees. It gathers its own target and stays armed, so the user removes piece
// after piece.
const TRIM_PICK: ToolPickConfig = {
  allowedLayers: allExcept(SKETCH_DRAW_EXCLUDED), clearsSelectionOnEnter: true, staysArmedAfterCommit: true,
  picksInactiveSketches: false, picksEditedSketch: true,
}
// Extend tool: aims at the edited sketch's curves, the boundary coming from
// the extension query rather than a snap. It gathers its own target and stays
// armed, so the user extends end after end.
const EXTEND_PICK: ToolPickConfig = {
  allowedLayers: allExcept(SKETCH_DRAW_EXCLUDED), clearsSelectionOnEnter: true, staysArmedAfterCommit: true,
  picksInactiveSketches: false, picksEditedSketch: true,
}
// Project can never target the edited sketch, so it registers none of its ids:
// whatever they painted (area, curves, label, origin) would hide the B-rep the
// click is aiming at. A foreign sketch still registers because it is a source.
const PROJECT_PICK: ToolPickConfig = {
  allowedLayers: allExcept(PROJECT_EXCLUDED), clearsSelectionOnEnter: false, staysArmedAfterCommit: true,
  picksInactiveSketches: true, picksEditedSketch: false,
}

/**
 * Exhaustive per-tool policy table. Keyed on the full `ActiveTool` union (minus
 * null) so the compiler forces an entry for every present and future tool. The
 * null (no active tool = idle select) case is handled by `getToolPickConfig`.
 * Exported for the test that reads every row, so a new tool is covered by the
 * per-field pins without a second hand-kept tool list.
 */
export const TOOL_PICK_CONFIG: Record<NonNullable<ActiveTool>, ToolPickConfig> = {
  drag: FULL_PICK,
  dimension: DIMENSION_PICK,
  project: PROJECT_PICK,
  split: SPLIT_PICK,
  trim: TRIM_PICK,
  extend: EXTEND_PICK,
  offset: FULL_PICK,
  line: SKETCH_DRAW,
  rect: SKETCH_DRAW,
  center_rect: SKETCH_DRAW,
  circle: SKETCH_DRAW,
  arc: SKETCH_DRAW,
  ellipse: SKETCH_DRAW,
  spline: SKETCH_DRAW,
  fit_spline: SKETCH_DRAW,
  point: SKETCH_DRAW,
  ngon: SKETCH_DRAW,
  mirror: SKETCH_DRAW,
}

// No active tool behaves like the neutral selection cursor: pick anything,
// never wipe selection.
const NULL_TOOL_PICK_CONFIG: ToolPickConfig = FULL_PICK

/** The complete interaction policy for the given tool (null = no active tool). */
export function getToolPickConfig(tool: ActiveTool): ToolPickConfig {
  return tool === null ? NULL_TOOL_PICK_CONFIG : TOOL_PICK_CONFIG[tool]
}

/**
 * Per-tool allow-list of ID layers the pointer dispatcher will route from.
 * `null` means "all layers" (no filter). Thin accessor over `getToolPickConfig`
 * kept for the pick dispatch / rubber-band call sites.
 */
export function getToolAllowedLayers(tool: ActiveTool): ReadonlySet<string> | null {
  return getToolPickConfig(tool).allowedLayers
}

/**
 * The layers a pick may resolve from for `tool`, given the consumer's own
 * consumed-layer set: the tool's allowedLayers intersected with `consumed`, or
 * `consumed` itself (by identity) when the tool applies no filter. The single
 * place the `consumed ∩ toolAllowed` composition lives, so the dispatcher, the
 * rubber band, the project-commit resolve and the debug readout cannot drift.
 */
export function effectiveAllowedLayers(
  consumed: ReadonlySet<string>,
  tool: ActiveTool,
): ReadonlySet<string> {
  const allowed = getToolAllowedLayers(tool)
  if (!allowed) return consumed
  const out = new Set<string>()
  for (const layer of consumed) if (allowed.has(layer)) out.add(layer)
  return out
}

// Sketch geometry a rubber band may collect while a sketch edit is open: drawn
// entities and their vertices only. The sketch surface (area fills) and the
// origin marker are deliberately absent: an area under the box would replace
// the selection with regions the sketch tools do not act on, and the origin is
// not geometry the user drew. Body faces, edges, vertices, planes, labels and
// handles are dropped with them; clicks still use the full tool filter so they
// can reach B-rep edges and vertices to project and snap.
const SKETCH_BAND_LAYERS: ReadonlySet<string> = new Set([
  SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME,
])

/**
 * Whether a sketch edit is open: the store's `activeFeatureId` names the
 * sketch being edited. The click dispatcher's guards and the band's sketch-only
 * policy both read this fact through here, so the two cannot drift.
 */
export function sketchEditOpen(activeFeatureId: string | null | undefined): boolean {
  return activeFeatureId !== null && activeFeatureId !== undefined && activeFeatureId !== ''
}

/**
 * The layers a rubber-band box may commit for `tool`, given the consumer's
 * consumed-layer set. Outside a sketch edit this is `effectiveAllowedLayers`
 * unchanged. While a sketch edit is open it is intersected with
 * `SKETCH_BAND_LAYERS`, so a box selects only the active sketch's drawn
 * geometry (`sketchEntity` and `sketchVertex`).
 */
export function bandAllowedLayers(
  consumed: ReadonlySet<string>,
  tool: ActiveTool,
  editingSketch: boolean,
): ReadonlySet<string> {
  const effective = effectiveAllowedLayers(consumed, tool)
  if (!editingSketch) return effective
  const out = new Set<string>()
  for (const layer of effective) if (SKETCH_BAND_LAYERS.has(layer)) out.add(layer)
  return out
}

/**
 * Whether a band-collected selection key belongs to the active sketch. While a
 * sketch edit is open, `entity:` / `vertex:` keys carry their sketch id as the
 * second colon-delimited segment, and a key naming another visible sketch on
 * the same face is dropped. Projected entities are stored under the active
 * sketch's own id, so they pass. Other key forms pass here because the layer
 * policy already limits a sketch-edit box to sketch layers.
 */
export function bandKeyAllowed(
  entityKey: string,
  activeFeatureId: string | null | undefined,
): boolean {
  if (!sketchEditOpen(activeFeatureId)) return true
  if (entityKey.startsWith('entity:') || entityKey.startsWith('vertex:')) {
    return entityKey.split(':')[1] === activeFeatureId
  }
  return true
}

export interface SketchPickRegistrationFacts {
  // The sketch being edited, if any.
  activeFeatureId: string | null | undefined
  // Whether the sketch asking is the one being edited.
  isEditing: boolean
  activeTool: ActiveTool
  // Whether the viewport draws this sketch (the folded visibility set).
  visible: boolean
  // The document's suppression flag for this feature.
  suppressed: boolean
}

/**
 * Whether a sketch registers its entity and vertex pick ids.
 *
 * The rule is stated once here so the viewport wiring, the tool table and the
 * unit tests cannot disagree. While a sketch is being edited it registers only
 * under a tool that declares `picksEditedSketch` (today every tool but
 * project), because project can never target the sketch and its ids would hide
 * the B-rep the click is aiming at. Without an active sketch every drawn sketch
 * registers; while a sketch is being edited an inactive one registers only
 * under a tool that declares `picksInactiveSketches` (today only project). A
 * hidden or suppressed sketch never registers, whichever tool is armed: there
 * is nothing on screen to pick.
 */
export function sketchPickRegistrationEnabled({
  activeFeatureId, isEditing, activeTool, visible, suppressed,
}: SketchPickRegistrationFacts): boolean {
  if (!visible || suppressed) return false
  if (isEditing) return getToolPickConfig(activeTool).picksEditedSketch
  if (!activeFeatureId) return true
  return getToolPickConfig(activeTool).picksInactiveSketches
}
