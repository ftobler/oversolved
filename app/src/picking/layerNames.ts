// Pure layer-name identifiers for the ID picking pipeline. Deliberately free of
// three.js (and any renderer code) so tool/selection policy modules can import
// them without dragging in the WebGL pipeline. This preserves the headless
// boundary: deleting the Viewport must not break core logic that only needs the
// names. The owning layer modules and the @/picking barrel re-export these so
// existing import sites keep working unchanged.
export const FACE_LAYER_NAME = 'face'
export const EDGE_LAYER_NAME = 'edge'
// Reference curves (the helix) are sketch-class geometry, not a body edge: the
// section must not clip them in the pick buffer because it does not clip them
// on screen. Their own layer, at the same rung as the body edges they draw
// beside, keeps that rule out of the B-rep edge layer without letting a
// reference curve outrank a nearer edge in the pick window.
export const REFERENCE_EDGE_LAYER_NAME = 'referenceEdge'
export const VERTEX_LAYER_NAME = 'vertex'
export const PLANE_LAYER_NAME = 'planeFace'
export const SKETCH_SURFACE_LAYER_NAME = 'sketchSurface'
export const SKETCH_ENTITY_LAYER_NAME = 'sketchEntity'
export const SKETCH_VERTEX_LAYER_NAME = 'sketchVertex'
export const ORIGIN_LAYER_NAME = 'originMarker'
export const DIMENSION_LABEL_LAYER_NAME = 'dimensionLabel'
export const FEATURE_HANDLE_LAYER_NAME = 'featureHandle'
// The assembly triad's grab regions. Its own name rather than a reuse of
// featureHandle: both editors share the layer-name namespace, and a part-editor
// dispatch switch must never see an assembly gizmo id.
export const GIZMO_HANDLE_LAYER_NAME = 'gizmoHandle'

export interface PickLayerRung {
  readonly name: string
  readonly priority: number
}

/**
 * The pick precedence ladder as data.
 *
 * Two readers depend on this one list: `IdPipeline` mounts each layer at its
 * rung priority (so the render order and the resolver's layer ranking follow
 * it), and the scene probe ranks its hit candidates by the same numbers.
 * Keeping it here, next to the names, is what stops the probe from restating
 * the ladder as a second literal table that can drift.
 *
 * Within a layer, later-rendered primitives win their pixels; across layers the
 * resolver orders by priority descending first, distance second (see
 * IdResolver.resolvePixelWindowAll). Two layers may share a rung: an equal
 * priority is decided by distance inside the pick reach, then by position in
 * this list (the pipeline's explicit render tie-break, not insertion order).
 * referenceEdge shares edge's rung for that reason, and sketchSurface shares
 * face's: an area is a plane, and a plane sits below every edge, reference
 * curve and vertex, so those pick through it while a nearer B-rep face is
 * decided by distance alone.
 *
 * The one intentional inversion is the origin marker at 45, below the sketch
 * vertex at 50: see the construction note in IdPipeline.
 */
export const PICK_LADDER: readonly PickLayerRung[] = [
  { name: PLANE_LAYER_NAME, priority: -10 },
  { name: FACE_LAYER_NAME, priority: 0 },
  // Right after face: same rung, and it renders right after the faces so the
  // pipeline's depth restore runs between the area and the edges that follow.
  { name: SKETCH_SURFACE_LAYER_NAME, priority: 0 },
  { name: EDGE_LAYER_NAME, priority: 10 },
  { name: REFERENCE_EDGE_LAYER_NAME, priority: 10 },
  { name: VERTEX_LAYER_NAME, priority: 20 },
  { name: SKETCH_ENTITY_LAYER_NAME, priority: 40 },
  { name: ORIGIN_LAYER_NAME, priority: 45 },
  { name: SKETCH_VERTEX_LAYER_NAME, priority: 50 },
  { name: DIMENSION_LABEL_LAYER_NAME, priority: 70 },
  { name: FEATURE_HANDLE_LAYER_NAME, priority: 80 },
  { name: GIZMO_HANDLE_LAYER_NAME, priority: 90 },
]

/** Layer name -> priority, derived from PICK_LADDER so the two cannot drift. */
export const PICK_LAYER_PRIORITIES: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(PICK_LADDER.map(rung => [rung.name, rung.priority])),
)

/** Layer name -> position in PICK_LADDER. The pipeline's render tie-break for
 *  two layers on one rung, so an equal priority draws in ladder order instead
 *  of in registration order. An unknown layer sorts after the known ones. */
export const PICK_LADDER_POSITIONS: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(PICK_LADDER.map((rung, position) => [rung.name, position])),
)

/** Ladder position of `layer`, or a large value for a layer the ladder omits. */
export function pickLadderPosition(layer: string): number {
  return PICK_LADDER_POSITIONS[layer] ?? Number.MAX_SAFE_INTEGER
}

/** Priority of `layer`, defaulting to 0 like the resolver's own fallback. */
export function pickPriorityOf(layer: string): number {
  return PICK_LAYER_PRIORITIES[layer] ?? 0
}

/**
 * Every ID layer the part editor picks from, in one place so the tool presets
 * (toolPickConfig.ts) and the dispatcher's consumed set
 * (useIdBufferPointerDispatch.ts) are partitions of a single list rather than
 * hand-kept inclusion lists that silently drop a newly added layer. gizmoHandle
 * is deliberately absent: it is the assembly editor's namespace.
 */
export const PART_EDITOR_PICK_LAYER_NAMES = [
  FACE_LAYER_NAME, EDGE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME, VERTEX_LAYER_NAME,
  PLANE_LAYER_NAME, SKETCH_SURFACE_LAYER_NAME,
  SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME,
  DIMENSION_LABEL_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME,
] as const
