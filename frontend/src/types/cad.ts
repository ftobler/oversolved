// ─── Base Types ───

import type { DragMember } from './drag'

export type Point = [number, number]

// A numeric parameter that the user may also enter as a math expression string
// (e.g. "50+25", "width*2"). Plain numbers are kept for legacy docs and zero
// overhead; expression strings are resolved to numbers in the solve pipeline
// (kernel/evalExpr.ts) before the leaf solver runs.
export type NumberOrExpr = number | string

// The store's activatable tool union. Select is NOT here: idle select is
// activeTool === null (the dispatchSketchClick fallback), so the union is
// exactly the registry key type minus null (see toolRegistry.ts ToolId).
// mirror/offset are forward-compat placeholders with no registered tool.
export type ActiveTool = 'dimension' | 'line' | 'rect' | 'center_rect' | 'circle' | 'arc' | 'ellipse' | 'spline' | 'fit_spline' | 'point' | 'ngon' | 'project' | 'drag' | 'split' | 'trim' | 'extend' | 'mirror' | 'offset' | null

// Which geometric space the current selection lives in.
export type SelectionDomain = 'sketch_2d' | 'body_3d' | 'plane_3d' | 'mixed'

export type ExtrudeDirection = 'normal' | 'reverse' | 'symmetric'
export type ExtrudeOperation = 'add' | 'cut' | 'new'
export type ExtrudeTermination = 'blind' | 'up_to' | 'up_to_next' | 'through_all'

export type ExtrudeFeatureDef = {
  sketch: string | string[]
  // Required for blind and both up-to stops; only up_to uses it as the fallback
  // when its target does not resolve (up_to_next sizes itself from the first
  // body it meets). A through_all cut sizes itself from the bodies and stores
  // no distance: the add and setter drop one, and the loader settles old docs.
  distance?: NumberOrExpr
  // Legacy spelling of `distance` a pre-rename document may still store; the
  // loader and the kernel read it as the same field. Never written by a new
  // edit, and the termination switch settles it under `distance`.
  depth?: NumberOrExpr
  // Degrees of draft along the sweep: positive narrows the profile, negative
  // widens it, and every lateral wall (holes included) drafts with it. Absent
  // or 0 is the straight prism.
  taper?: NumberOrExpr
  // Degrees of rotation of the profile about the sweep axis, spread evenly over
  // `distance` (the TOTAL angle, not per length). Positive turns right-handed
  // about the direction of travel, so `reverse` mirrors the geometry and keeps
  // the same handedness. Absent or 0 is the straight prism; refused with a taper
  // and outside a blind one-sided sweep.
  twist?: NumberOrExpr
  direction?: ExtrudeDirection
  // 'blind' (default) extrudes by `distance`; 'up_to' terminates at the element
  // referenced by `up_to` (a plane, point, or any face); 'up_to_next' stops at
  // the first body it meets; 'through_all' is a cut sized from the live bodies,
  // which is why it carries no distance at all.
  termination?: ExtrudeTermination
  up_to?: string
  // Material-signed stop offset for up_to and up_to_next: positive is outward
  // of the target's material (past a datum plane/point along the sweep).
  up_to_offset?: NumberOrExpr
  // 'surface' builds the slab between the stop surface and its offset instead
  // of the solid from the profile to the stop: the emboss/deboss mode. Absent
  // is 'sketch'.
  up_to_start?: 'sketch' | 'surface'
  operation?: ExtrudeOperation
  merge_target?: string
}

export type FilletFeatureDef = {
  edges: string[]
  radius: NumberOrExpr
}

export type ChamferFeatureDef = {
  edges: string[]
  distance: NumberOrExpr
  kind?: 'distance' | 'angle_distance' | 'two_distance'
  angle?: NumberOrExpr
  // Two-distance only: the leg on the face opposite the reference face.
  distance2?: NumberOrExpr
  // Angle-distance and two-distance: measure `distance` on the edge's other
  // face. Ignored by a plain distance chamfer, kept so a kind switch back does
  // not lose it.
  reverse?: boolean
}

export type ShellDirection = 'inward' | 'outward'

/** The shell corner treatment: sharp (intersection) or arc (rounded). */
export type ShellJoin = 'sharp' | 'arc'

export type ShellFeatureDef = {
  // Removed faces (the openings), may be empty for a closed hollow. Then
  // `source_body` is required, since no face names the body.
  faces: string[]
  thickness: NumberOrExpr
  direction?: ShellDirection
  join?: ShellJoin
  source_body?: string
}

export type MoveFaceFeatureDef = {
  // Faces to move, each along its own outward normal. Applied in list order.
  faces: string[]
  // Signed along each face's outward normal: positive adds material, negative
  // removes. 0 is the identity.
  distance: NumberOrExpr
}

// Removed faces and healed by extending the neighbours' surfaces. No parameters:
// the picked set IS the whole spec. A connected group of picks (faces sharing an
// edge) is removed or refused as a unit, so a partial pick heals what it can.
export type DeleteFaceFeatureDef = {
  faces: string[]
}

export type BooleanFeatureDef = {
  operation: 'union' | 'subtract' | 'intersect'
  target: string
  tools: string[]
  keep_tools?: boolean
  // Signed mm, subtract only: the tool grows (+) or shrinks (-) isotropically
  // before the cut. Absent means 0 (no offset at all).
  clearance?: NumberOrExpr
}

// The feature kinds that repeat a subject. Later kinds (a curve pattern, an
// instance pattern) join this list; every runtime check that used to spell the
// retired `pattern` kind reads it, so adding a kind is one line rather than a
// hunt through the kernel, the drive and the tree.
export const PATTERN_KINDS = ['linear_pattern', 'circular_pattern', 'curve_pattern', 'instance_pattern'] as const
export type PatternKind = (typeof PATTERN_KINDS)[number]

export function isPatternKind(kind: string | undefined): kind is PatternKind {
  return kind !== undefined && (PATTERN_KINDS as readonly string[]).includes(kind)
}

/** The payload bag a pattern feature stores its own fields in. Spelled locally
 *  rather than reusing `FieldBag`, because the types layer must not import from
 *  utils; the bag stays opaque here, and the appliers give its keys meaning. */
export type PatternSubBag = { [key: string]: unknown }

/** The sub-definition a pattern feature stores its own fields in, or null for
 *  any other kind. Every pattern kind names its sub-dict after its kind (the
 *  `subKey` of its editor schema), so joining PATTERN_KINDS is the whole
 *  registration: there is no second list here to forget a later kind on. The
 *  one cast is the lookup the union cannot express, `feature[feature.kind]`. */
export function patternSubOf(feature: PartFeature | undefined): PatternSubBag | null {
  if (feature === undefined || !isPatternKind(feature.kind)) return null
  const sub: unknown = (feature as PatternSubBag)[feature.kind]
  return typeof sub === 'object' && sub !== null && !Array.isArray(sub)
    ? sub as PatternSubBag
    : null
}

// Both pattern kinds repeat either a whole body or one or more earlier
// solid-producing features' own add/cut. A body pattern copies the source body
// with `operation` add or new; a feature pattern reapplies each source feature's
// tool inside the body it already shaped, inheriting that feature's own
// operation. The source fields are shared, so the source rows are one table in
// the editor and the published schema.
export type PatternSubject = 'body' | 'feature'

export type PatternSourceDef = {
  subject?: PatternSubject
  // Part subject.
  source_body?: string
  operation?: 'add' | 'new'
  // Feature subject. Every source is reapplied at each grid instance; instance
  // and UUID order follows the features' order in the log, not this list's order.
  source_features?: string[]
  // The pre-multi-source spelling. The loader folds it into `source_features`;
  // the kernel still reads it as a one-element list for a document that skipped
  // the ladder, and the drive accepts the old name for compatibility.
  source_feature?: string
  // The body to apply to when the source features touched more than one.
  target_body?: string
}

// How one linear direction gets its step. `direction_distance` is the original
// and the default of a document written before the field existed, so an old doc
// solves byte-identically; `directive_length` takes the pick's own length as the
// spacing (a 15 mm edge puts neighbours 15 mm apart) and reads no pitch;
// `manual` takes `direction` as the whole step vector, magnitude included.
export type LinearDirectionMode = 'direction_distance' | 'directive_length' | 'manual'

// A linear pattern repeats along one direction, or along two when the second
// direction is on. `count` is the total on direction 1, the source's own slot
// included: 1 keeps only the original and is a quiet no-op, 2 makes one copy.
// `centered` also generates the reverse side (-1, -2, ...), so a centered count
// n generates 2n - 1 instances. With `second_direction` the grid is the same
// row-major one the retired rectangular mode built: direction 1 is the column,
// direction 2 the row, the seed cell (0, 0) is the source, and each axis centers
// on its own flag. 1 x 1 is the same quiet no-op as count 1. `skip` leaves
// instances out, as a signed 1D index or an `i:j` cell (a bare integer means
// i:0). A legacy document may still carry `include_source`; the loader accepts
// it and the kernel ignores it, because the source is always instance 0.
//
// Each direction carries its own mode. Switching mode keeps every field in the
// document, so a vector authored in `manual` survives a trip through
// `directive_length`; the kernel reads only the active mode's fields, and the
// drive refuses a field the mode does not read (pitch under `manual`).
export type LinearPatternDef = PatternSourceDef & {
  count?: NumberOrExpr
  centered?: boolean
  skip?: (number | [number, number])[]
  // Direction 1: the spacing along `direction` in the document's unit.
  direction_mode?: LinearDirectionMode
  pitch?: NumberOrExpr
  direction?: [NumberOrExpr, NumberOrExpr, NumberOrExpr]
  direction_query?: string
  invert?: boolean
  // Direction 2, the retired rectangular mode.
  second_direction?: boolean
  count_2?: NumberOrExpr
  centered_2?: boolean
  direction_2_mode?: LinearDirectionMode
  pitch_2?: NumberOrExpr
  direction_2?: [NumberOrExpr, NumberOrExpr, NumberOrExpr]
  direction_2_query?: string
  invert_2?: boolean
}

// A circular pattern repeats about an axis. `angle` is degrees, 360 by default,
// and `equal_spacing` (true by default) selects what it means:
// - equal spacing: the full sweep the instances spread over. A full turn gives
//   step 360 / total, where total is count or 2*count - 1 centered, so no
//   instance lands on the source. A smaller sweep puts the end instances ON the
//   sweep ends: step = angle / (count - 1), or angle / (2 * (count - 1))
//   centered so +-(count-1) sits at +-angle/2.
// - not equal spacing: the increment between neighbours.
// A negative angle is refused; reverse the sense with `invert_axis`. An angle
// above a full turn with equal spacing, or a step that lands two instances on
// one another, is the instance model's coincidence refusal. Count 1 makes no
// copies whatever the angle.
export type CircularPatternDef = PatternSourceDef & {
  count?: NumberOrExpr
  centered?: boolean
  skip?: number[]
  angle?: NumberOrExpr
  equal_spacing?: boolean
  axis?: string
  axis_origin?: [number, number, number]
  axis_direction?: [number, number, number]
  invert_axis?: boolean
}

// A curve pattern repeats the subject along a path, sweep's path grammar: a
// chain of sketch edges, or a bare helix. There is no centered option (a path
// has a start, not a middle): how the copies are spaced comes from `spacing`.
// - equal: the path length is split evenly over the instances. An open path puts
//   the last instance on the path's end (step = length / (count - 1)); a closed
//   path splits by count, so no instance lands on the start twice.
// - distance: `distance` is the arc length between neighbours. An instance that
//   would run past an open path's end is dropped with one warning and the
//   feature is partial; a closed path wraps, and a wrap that lands on another
//   instance is the instance model's coincidence refusal.
// `reverse` walks the path from its far end. `orientation` decides how a copy
// turns: `tangent` follows a rotation-minimizing frame (so an inflection does
// not flip the copies), `normal_to` turns only about `normal_ref` (a plane,
// planar face or straight edge), `fixed` does not turn at all.
export type CurvePatternDef = PatternSourceDef & {
  path?: string | string[]
  count?: NumberOrExpr
  spacing?: 'equal' | 'distance'
  distance?: NumberOrExpr
  reverse?: boolean
  orientation?: 'tangent' | 'normal_to' | 'fixed'
  normal_ref?: string
  skip?: number[]
}

// An instance pattern repeats the subject onto a list of points. One
// `targets` list holds every target: a ref naming a sketch feature (`@sk1`) is
// a row that expands in place to that sketch's non-construction points (the
// same site rule a hole drills), and every other ref is one pick (a face, edge,
// vertex, sketch point or plane). Numbering is 1..N in list order with each
// sketch expanded where it stands, so `skip` is positional, but the naming key
// is the target's entity id or a short pick hash, so deleting an earlier target
// never renames a later copy. `reference` is the point the copies are measured
// from; absent, it falls back to the source sketch's only point or the seed's
// centroid. `orientation: normal` (the default) turns each copy onto its
// target's normal; `fixed` only translates. `reverse_normal` flips every target
// normal, not the source's.
export type InstancePatternDef = PatternSourceDef & {
  // The retired sketch-only form a pre-2026-11 document may still store. The
  // loader folds it into the leading `targets` entry, the applier rewrites it,
  // and the kernel reads a lingering one as that same leading target. Never
  // written by a new edit.
  sketch?: string
  targets?: string[]
  reference?: string
  orientation?: 'normal' | 'fixed'
  reverse_normal?: boolean
  skip?: number[]
}

// The retired single `pattern` kind, kept only so the drive's one-release
// `add_pattern` alias can name the payload it accepts and the loader migration
// can name the row it rewrites (utils/core/patternSplit.ts). Nothing authors it:
// the app writes `linear_pattern`, `circular_pattern` or `curve_pattern`.
export type LegacyPatternDef = PatternSourceDef & {
  mode?: 'linear' | 'rectangular' | 'circular'
  count?: NumberOrExpr
  centered?: boolean
  skip?: (number | [number, number])[]
  pitch?: NumberOrExpr
  direction?: [number, number, number]
  direction_query?: string
  invert?: boolean
  count_x?: NumberOrExpr
  count_y?: NumberOrExpr
  centered_x?: boolean
  centered_y?: boolean
  pitch_x?: NumberOrExpr
  pitch_y?: NumberOrExpr
  direction_x?: [number, number, number]
  direction_x_query?: string
  invert_x?: boolean
  direction_y?: [number, number, number]
  direction_y_query?: string
  invert_y?: boolean
  step_angle?: NumberOrExpr | null
  axis?: string
  axis_origin?: [number, number, number]
  axis_direction?: [number, number, number]
  invert_axis?: boolean
}

export type RevolveDirection = 'normal' | 'reverse' | 'symmetric'

export type RevolveFeatureDef = {
  sketch: string | string[]
  angle: NumberOrExpr
  direction?: RevolveDirection
  axis?: string  // required at solve time; there is no stored or default axis
  operation?: 'add' | 'cut' | 'new'
  merge_target?: string
}

// A planar sketch footprint bent onto a cylinder, cone, sphere or torus face,
// lengths kept at the reference parallel, and raised (add/new) or sunk (cut) by
// `height` along the face normal. The datum is the target's own axis or
// centre, so there is no origin or direction field (features/wrapMath.ts).
export type WrapFeatureDef = {
  sketch: string | string[]  // profile reference(s), one sketch plane
  target?: string  // the face to wrap onto; required at solve time, absent soft fails
  height: NumberOrExpr
  operation?: 'add' | 'cut' | 'new'
  merge_target?: string
}

export type SweepFeatureDef = {
  sketch: string | string[]  // profile reference(s)
  path: string | string[]  // spine reference(s): sketch edges that form the path
  transition?: 'mitre' | 'round'  // how the profile turns a sharp path corner; absent means mitre
  // Opt-in: every resolved outer loop is one section the path pierces, blended
  // between stations. Absent or false keeps the same-plane multi-profile sweep.
  multisection?: boolean
  operation?: 'add' | 'cut' | 'new'
  merge_target?: string
}

export type DeletePartFeatureDef = {
  bodies: string[]  // one ref per body to remove; picking is multi-select
}

export type HoleStyle = 'simple' | 'counterbore' | 'countersink'
export type HoleTip = 'flat' | 'drill_point'

export type HoleFeatureDef = {
  sketch: string
  diameter: NumberOrExpr
  depth_mode: 'blind' | 'through_all'
  // Required for a blind hole; a through_all hole is sized by the target body
  // and stores no depth.
  depth?: NumberOrExpr
  direction?: 'normal' | 'reverse'
  target?: string
  // How the mouth is widened: a plain bore, a counterbore (a wider flat-bottomed
  // step) or a countersink (a cone). Absent means `simple`, so a document saved
  // before the styles existed reads unchanged.
  style?: HoleStyle
  // The counterbore/countersink's wide diameter, at the mouth. For a countersink
  // it is the mouth diameter; `cs_angle` turns it into the cone.
  cb_diameter?: NumberOrExpr
  // The counterbore step's depth from the mouth. A countersink derives its
  // depth from `cb_diameter`, `diameter` and `cs_angle`, so it does not read it.
  cb_depth?: NumberOrExpr
  // The countersink's included angle in degrees; absent means 90.
  cs_angle?: NumberOrExpr
  // A blind hole's bottom: the flat floor, or the cone a twist drill leaves.
  // Absent means `flat`, so older documents read unchanged. `depth` stays the
  // full-diameter depth (to the shoulder); the point reaches past it.
  tip?: HoleTip
  // The drill point's included angle in degrees; absent means DRILL_POINT_ANGLE.
  tip_angle?: NumberOrExpr
  // A cosmetic thread: metadata plus the tapped bores the solve reports for the
  // viewport to shade. It changes no geometry, so the bore stays the authored
  // `diameter` (normally the table entry's tap drill).
  thread?: ThreadSpec
  // How deep the thread is tapped, from the same origin `depth` is measured
  // from (the sketch plane for a blind hole, the entry face for a through
  // hole). Drill 20, tap 15 is a common callout and a drawing reads it from
  // here. Absent means the whole bore. Read only with `thread`, and kept when
  // the thread is switched off so switching it back restores the depth.
  thread_depth?: NumberOrExpr
}

export interface ThreadSpec {
  // The thread table entry's designation, e.g. 'M6x1'.
  designation: string
  // The thread's own (major) diameter and its pitch, copied from the table at
  // pick time so a later table edit cannot silently re-describe an old doc.
  nominal: number
  pitch: number
}

/** One drilled bore's tapped run, in document length units. */
export interface ThreadSiteData {
  // Where the tapped run starts (below any widened mouth), on the bore axis,
  // and the drill direction it runs along.
  center: [number, number, number]
  axis: [number, number, number]
  // The bore's radius: the wall the shading rides on, not the thread's nominal.
  radius: number
  // The tapped length after the `thread_depth` clamp.
  length: number
  // The UUIDs this site's bore face carries on the drilled body: the one the
  // hole minted, or its split pieces where the bore crossed a gap. The
  // viewport shades the faces whose query carries one: identity, never a
  // geometry match. Empty when no piece of the bore survived.
  bore_uuids: string[]
}

/** What a hole solve reports for its cosmetic thread: the metadata plus one
 *  tapped run per drilled bore. `pitch` stays the table's millimetres. */
export interface ThreadDisplayData {
  designation: string
  nominal: number
  pitch: number
  sites: ThreadSiteData[]
}

export type MirrorFeatureDef = {
  // What is mirrored. Absent means body, so a document authored before the
  // feature subject existed keeps meaning the whole-body mirror it was.
  subject?: 'body' | 'feature'
  // Part subject: the whole body is reflected, merged or spawned.
  body?: string
  // Feature subject: earlier extrude/revolve/sweep/wrap rows whose own add or cut is
  // reapplied mirrored inside the body each shaped. Feature-log order decides
  // the union, never the chip order.
  source_features?: string[]
  // Feature subject: the body a source's mirrored copy lands in, when the
  // source shaped more than one.
  target_body?: string
  plane: string
  // Part subject only: a feature mirror reapplies the source's own operation
  // inside the same body, so the original always stays.
  keep_original?: boolean
  merge?: boolean
}

/** Which side of a split plane survives: the normal side, the other side, or both. */
export type SplitKeep = 'above' | 'below' | 'both'

export type SplitFeatureDef = {
  // One ref per body to cut; a feature ref means every body that feature made.
  bodies: string[]
  // @builtin_plane_*, Front/Top/Right, @<planeFeatureId>, or a ?...:flatface pick.
  plane: string
  // Default `above`, the side the plane's normal points to.
  keep?: SplitKeep
}

export type TransformFeatureDef = {
  // One ref per body to move; picking is multi-select and the SAME transform is
  // applied to every one of them. A doc written before this field was plural
  // carries the singular `body`; migrateLegacyBodyPicks rewrites it to a
  // one-element `bodies` list at every parse seam.
  bodies: string[]
  operation?: 'new' | 'replace'
  translation?: [number, number, number]
  translation_from?: string
  translation_to?: string
  rotation_angle?: NumberOrExpr
  // Extrinsic XYZ degrees: rotate about world X first, then world Y, then world
  // Z. Numbers only, unlike rotation_angle. The pivot is rotation_axis_origin
  // when present, otherwise the world origin. Refused together with any of the
  // axis spellings.
  rotation_euler?: [number, number, number]
  rotation_axis_origin?: [number, number, number]
  rotation_axis_direction?: [number, number, number]
  rotation_axis?: string
  scale?: NumberOrExpr
  scale_center?: [number, number, number]
  scale_center_from?: string
}

export type VariableFeatureDef = {
  expression: NumberOrExpr  // math formula, e.g. "width * 2 + 10" (or a plain number)
  value?: number            // cached evaluated result (written by the solver, read-only in UI)
  unit?: string             // optional display hint ("mm", "deg")
}

// A reference curve: a helix laid on a cylinder. It is NOT a body; it follows
// the datum-plane pattern (a repo element plus a solve-result field) and feeds
// sweeps. Every numeric field is expression-capable. All fields are stored even
// when the current `mode` ignores them, so switching mode never loses input.
export type HelixRadiusMode = 'derived' | 'entered'
export type HelixMode = 'pitch_turns' | 'pitch_height' | 'turns_height' | 'angle_turns' | 'angle_height'
export type HelixHand = 'right' | 'left'
export type HelixDirection = 'normal' | 'reverse'

export type HelixFeatureDef = {
  reference?: string  // cylinder face | circular edge | straight edge | sketch circle/line
  radius_mode?: HelixRadiusMode
  radius?: NumberOrExpr
  mode?: HelixMode
  pitch?: NumberOrExpr
  turns?: NumberOrExpr
  height?: NumberOrExpr
  helix_angle?: NumberOrExpr
  height_from_reference?: boolean
  offset?: NumberOrExpr
  start_angle?: NumberOrExpr
  hand?: HelixHand
  direction?: HelixDirection
}

export interface FaceData {
  centroid: [number, number, number]
  normal: [number, number, number]
  area?: number
  surface_type?: string  // eg 'flatface' / 'cylinderface' / 'coneface' / ...
  // Additive (multi-part-assembly-postfix Stage A): a curved face's analytic
  // rotation axis + a point on it, distinct from `normal` (radial on a
  // cylinder/cone). Absent for a plane and for anything read before this
  // field existed.
  surface_frame?: {
    axis: [number, number, number]
    origin: [number, number, number]
    radius?: number
    // Additive (measure-kernel-pairs): a cone's half angle from the axis, in
    // radians, and a torus's minor radius; `radius` stays the cone's reference
    // radius and the torus's major radius. Absent on a frame read before these
    // fields existed, where the single-pick readout states nothing.
    semi_angle?: number
    minor_radius?: number
  }
}

export interface Mesh3D {
  vertices: Float32Array | [number, number, number][]
  faces:    Uint32Array | [number, number, number][]
  face_data?: FaceData[]
  triangle_to_face?: number[]
  face_queries?: string[]
  // The construction UUID behind each `face_queries` entry, in render order
  // (the tessellation's flat-before-curved order), not the solid's canonical
  // order. The sheet predicate needs it to map a candidate index to the UUID
  // its role table is keyed by.
  face_uuids?: (string | null)[]
  // Per-face creating feature, aligned with `face_queries` / `face_data`. The
  // relation hint tints the faces a selected feature made and recovers this from
  // the query lineage when an older body predates the field.
  face_created_by?: string[]
  // Per-face boundary edge ancestry queries, aligned with `face_queries`.
  face_edge_queries?: string[][]
  // Per-face seam edge queries: an edge the face meets twice (a full cylinder's
  // lateral seam), aligned with `face_edge_queries`. Absent on a body decoded
  // before this field existed.
  face_seam_queries?: string[][]
}

/** The dihedral class BRepOffset_Analyse reports for an edge: a convex ridge,
 *  a concave valley, a tangent (smooth) join, or a class the analyse could not
 *  name. Shared by the solve's EdgeData and move-face's hole/boss rule. */
export type EdgeKind = 'convex' | 'concave' | 'tangent' | 'other'

export interface EdgeDataBase {
  // The analyser's class, published only by the final render solve
  // (`tessellateParts` with `computeConvexity`). Absent on the metadata pass,
  // on an older result, and on a body the analyse refused, where the
  // `convexity` selector matches no value rather than guessing `other`.
  convexity?: EdgeKind
}

export interface EdgeDataLine extends EdgeDataBase {
  kind: 'line'
  start: [number, number, number]
  end: [number, number, number]
}

export interface EdgeDataCircleArc extends EdgeDataBase {
  kind: 'circle' | 'arc'
  center: [number, number, number]
  radius: number
  axis: [number, number, number]
  x_axis: [number, number, number]
  angle_start: number
  angle_end: number
}

export interface EdgeDataSpline extends EdgeDataBase {
  kind: 'spline'
  points: [number, number, number][]
}

export interface EdgeDataEllipse extends EdgeDataBase {
  kind: 'ellipse'
  center: [number, number, number]
  a: number  // semi-major radius
  b: number  // semi-minor radius
  axis: [number, number, number]    // normal of the ellipse plane
  x_axis: [number, number, number]  // direction of the major axis
  angle_start: number  // parametric eccentric-angle range; a partial elliptical
  angle_end: number    // edge (cylinder cut, etc.) is an arc, not a full ellipse
}

export type EdgeData = EdgeDataLine | EdgeDataCircleArc | EdgeDataSpline | EdgeDataEllipse

export interface PartResult {
  id: string
  created_by: string
  modified_by: string[]
  mesh?: Mesh3D
  mesh_error?: string
  // The render token of `mesh` (`<worker nonce>:<counter>`, kernel/meshRev.ts):
  // equal exactly when the kernel reused the same mesh object across solves,
  // which is what lets the main thread keep the previous body object instead of
  // rebuilding its GPU buffers (hooks/carryPartObjects.ts). Absent from an older
  // reply or a fixture; such a body is never carried.
  mesh_rev?: string
  edges?: EdgeData[]
  edge_queries?: string[]
  // The construction UUID behind each `edge_queries` entry, in render order
  // (the edge sort), not the solid's canonical order. The sheet predicate maps
  // a candidate index through it.
  edge_uuids?: (string | null)[]
  // Per-edge creating feature, aligned with `edge_queries`; the wireframe hint
  // reads it and falls back to the query lineage when absent.
  edge_created_by?: string[]
  vertices?: [number, number, number][]
  vertex_queries?: string[]
  // Indices into `edges` the viewport neither draws nor picks: a periodic
  // face's own seam (`BRep_Tool::IsClosed(edge, face)`). Kernel bookkeeping,
  // not authored geometry; naming, queries, select, measure and export are
  // untouched. Absent means "hide nothing" (an older cached result).
  hidden_edges?: number[]
  // Indices into `vertices` likewise: a vertex that ends no visible open edge
  // (the one vertex of a full circle, the ends of a seam, a sphere pole).
  hidden_vertices?: number[]
  // Assembly only: the child handle path inside a rigid sub-assembly whose
  // solved body this is (`child` or `child/grandchild`). Absent for a direct
  // part instance. The tree's view-only eye and leaf highlight key on it.
  leaf_path?: string
  // The body colour a STEP import read from its file (`#rrggbb`, sRGB). The
  // write-back seeds a NEW part_style entry with it instead of the palette;
  // an existing entry is never changed (utils/core/partStyle.ts).
  import_color?: string
  // Assembly only: the colour the instance's part document gives this body
  // (its bundle's PartMesh.color). The part editor reads part_style instead.
  display_color?: string
}

export interface RebuildValidation {
  level: 1 | 2 | 3
  passed: boolean
  fp_only?: boolean
  diffs: Record<string, unknown>
}

export interface BuildResponse {
  solve_ms: number
  result: Record<string, unknown>
  bodies: Record<string, PartResult>
  pick_bodies?: Record<string, PartResult>
  // Per tracked body: its UUID-keyed sheet model, flat, role maps and notes,
  // built from the final store on every build (spine, K7). Never on the
  // tessellated body result and never in the mesh-reuse stamp: a K change
  // re-recognizes without re-seating, so a sheet riding the mesh would go
  // stale.
  sheets?: Record<string, import('@/kernel/sheet/sheetState').SheetResult>
  _build_state?: unknown
  validation?: RebuildValidation
  /** The solve generation the rendered bodies belong to (`<bootId>:<n>`); the
   *  token a kernel measurement names. Absent on an in-process build. */
  generation?: string
}

export interface FeaturePartsResult {
  status: 'ok' | 'exception' | 'partial'
  body_id?: string
  body_ids?: string[]
  exception?: string
  // Picked refs (query strings) that matched no current edge this solve (a
  // stale or deleted pick); the pick field strikes these through, re-picking is
  // the fix. Filled only on a partial result (a feature that threw cannot name
  // its failed picks).
  unresolved_edges?: string[]
  // Picked refs whose edge DID resolve but the modifier refused or skipped it
  // (e.g. a radius past what the geometry admits); the pick field marks these
  // red. Filled only on a partial result.
  failed_edges?: string[]
  // The face-pick pair (shell, move/delete face), same meaning as the edges.
  unresolved_faces?: string[]
  failed_faces?: string[]
  mesh_warning?: string
  solver_warning?: string
  // An informational note on an otherwise good solve (a blend that ran along a
  // tangent chain). Not a failure: featureFailure reads only solver_warning.
  solver_note?: string
  solve_ms?: number
}

export function isFeaturePartsResult(r: unknown): r is FeaturePartsResult {
  return typeof r === 'object' && r !== null && ('body_id' in r || 'body_ids' in r)
}

// ─── Document Types ───

// A query string referencing an entity or sub-element, e.g. "$line1" or "$arc1start".
// See docs/query.md for the full query syntax.
export type PartTarget = string

export interface PartConstraint {
  id: string
  kind: string
  value?: number
  // Generic refs (used by most constraints)
  target?: PartTarget
  a?: PartTarget
  b?: PartTarget
  // N-ary refs (used by sugar constructions such as `ngon`, which references an
  // arbitrary number of member entities). Lowered to primitive constraints
  // before the solver runs; the solver never sees a `refs` array directly.
  refs?: PartTarget[]
  // The `ngon`'s construction circumcircle (an entity ref). Kept out of `refs`
  // so the side count stays `refs.length`; the lowering pins polygon vertices
  // onto it. Absent on n-gons drawn before the circle existed.
  circle?: PartTarget
  // Semantic refs (used by tangent, normal, midpoint, etc.)
  line?: PartTarget
  arc?: PartTarget
  point?: PartTarget
  point_a?: PartTarget
  point_b?: PartTarget
  // Dock host: the id of another constraint in the same sketch whose implied
  // geometry (e.g. a tangent's contact foot) this constraint pins `point` to.
  // Used by the `dock` constraint kind (lazy inferred materialization). Stored as
  // a constraint id, NOT an entity ref, so the lowering looks it up among the
  // feature's constraints; a missing host lowers to nothing (the point floats).
  host?: string
  // Optional scalar overrides (used by fixed constraint)
  x?: number
  y?: number
  axis?: string
  // Orientation selector for directional dimensions (point_distance_x/y,
  // line_distance, angle): +1 or -1. Picks which side / handedness the signed
  // measure must match, keeping `value` non-negative. Absent = legacy
  // side-agnostic (absolute) behavior. Authored from the drawn geometry at
  // creation and swapped after the fact via the dimension dialog's Flip side button.
  sign?: number
  // Dimension label position, 2D offset in sketch space relative to the
  // constraint's anchor point (midpoint of measured points for linear dims,
  // center for radius/diameter, vertex for angle).  When absent the renderer
  // uses a default offset derived from sketch extent.
  pos?: [number, number]
  // `projection` constraint only: the source pick query string (absolute `@...`
  // or ancestry `?...`) the held entity is projected from.
  source?: string
  // `projection` constraint only, face sources (no `target`): the construction
  // token -> derived member id map. The ids are a pure function of this
  // constraint's id and the token, so a solve keeps them without a mint; the
  // solve write-back is the only writer.
  members?: Record<string, string>
  // `projection` constraint only, face sources: construction tokens the user
  // removed from the projected wire. A re-solve never re-adds one.
  excluded?: string[]
  // `projection` constraint only, face sources: the whole wire is construction
  // geometry, so it bounds no profile. One flag for the projection, mirroring
  // how freeze treats a member id as "the whole face"; absent = profile.
  construction?: boolean
  // A reference dimension: it measures solved geometry without constraining it.
  // Only dimension kinds declare this capability in the constraint registry.
  // The stored value is the last measurement, kept as a seed for un-driving;
  // readers display the measurement from the current solve instead.
  driven?: true
  // A geometric row kept on purpose even though the rank walk finds it locally
  // redundant and satisfied. Its job is to rule out another branch of the same
  // constraint set (a crossed quadrilateral, for instance), which a local rank
  // test cannot see. Unlike `driven` it carries no value and is still a driver.
  hold?: true
}

export interface PartEntityDef {
  id: string
  kind: string
  construction?: boolean
  // `fit_spline` only: which end handles the initial params carry.
  handles?: 'start' | 'end' | 'both'
}

export type PlaneDef = {
  mode?: 'offset' | 'three_point' | 'plane_point' | 'line_angle' | 'edge_point' | 'on_face' | 'on_face_edge_angle' | 'origin_rotation'
  plane?: string
  offset?: NumberOrExpr
  p1?: string
  p2?: string
  p3?: string
  point?: string
  line?: string
  edge?: string
  face?: string
  angle?: NumberOrExpr
  rotation?: NumberOrExpr
  // origin_rotation: the plane's own origin, a resolved point/vertex ref or world
  // coordinates. Unlike plane_point, the frame sits ON this point rather than
  // sliding the parent origin along the normal to reach it.
  origin?: string | [number, number, number]
  // origin_rotation: the axis the parent axes swing about: a world axis letter or
  // a direction vector, degrees right-hand. This is a direction, not the edge ref
  // that transform's rotation_axis names.
  rotation_axis?: 'x' | 'y' | 'z' | [number, number, number]
  rotation_angle?: NumberOrExpr
}

// A feature is a closed discriminated union: each variant pins its literal
// `kind` and the payload that kind requires, so a feature shape that cannot
// solve (an extrude without its def, a variable without an expression) is a
// type error rather than a runtime surprise. The YAML shape is identical to
// what the old optional-payload interface serialized, so no migration exists:
// a doc that carries `kind: extrude` plus `extrude: {...}` parses back into
// ExtrudeFeature byte for byte. The document loader (persistence/docSchema)
// is the boundary that turns unknown YAML into this union; everywhere
// downstream narrows by `kind` instead of probing payload fields.
export type FeatureBase = {
  id: string
  label?: string
  visible?: boolean  // absent means visible; false means hidden
  suppressed?: boolean  // absent or false = active; true = the solver skips this feature
}

export type OriginFeature = FeatureBase & {
  kind: 'origin'
}

export type SketchFeature = FeatureBase & {
  kind: 'sketch'
  plane?: string  // query string, e.g. "@builtin_plane_front"
  entities?: PartEntityDef[]
  initial?: Record<string, number[]>
  constraints?: PartConstraint[]
  auto_hidden?: boolean  // sketch only: the user showed it while consumed, so the one-shot consume auto-hide is spent; `visible` alone decides
  drag_anchor?: string  // transient solve-only hint: entity just dragged, anchored firmly by the solver
}

export type PlaneFeature = FeatureBase & {
  kind: 'plane'
  definition?: PlaneDef
}

export type ExtrudeFeature = FeatureBase & {
  kind: 'extrude'
  extrude: ExtrudeFeatureDef
}

export type RevolveFeature = FeatureBase & {
  kind: 'revolve'
  revolve: RevolveFeatureDef
}

export type SweepFeature = FeatureBase & {
  kind: 'sweep'
  sweep: SweepFeatureDef
}

export type WrapFeature = FeatureBase & {
  kind: 'wrap'
  wrap: WrapFeatureDef
}

export type FilletFeature = FeatureBase & {
  kind: 'fillet'
  fillet: FilletFeatureDef
}

export type ChamferFeature = FeatureBase & {
  kind: 'chamfer'
  chamfer: ChamferFeatureDef
}

export type ShellFeature = FeatureBase & {
  kind: 'shell'
  shell: ShellFeatureDef
}

export type MoveFaceFeature = FeatureBase & {
  kind: 'move_face'
  move_face: MoveFaceFeatureDef
}

export type DeleteFaceFeature = FeatureBase & {
  kind: 'delete_face'
  delete_face: DeleteFaceFeatureDef
}

export type BooleanFeature = FeatureBase & {
  kind: 'boolean'
  boolean: BooleanFeatureDef
}

export type LinearPatternFeature = FeatureBase & {
  kind: 'linear_pattern'
  linear_pattern: LinearPatternDef
}

export type CircularPatternFeature = FeatureBase & {
  kind: 'circular_pattern'
  circular_pattern: CircularPatternDef
}

export type CurvePatternFeature = FeatureBase & {
  kind: 'curve_pattern'
  curve_pattern: CurvePatternDef
}

export type InstancePatternFeature = FeatureBase & {
  kind: 'instance_pattern'
  instance_pattern: InstancePatternDef
}

export type DeletePartFeature = FeatureBase & {
  kind: 'delete_body'
  delete_body: DeletePartFeatureDef
}

export type HoleFeature = FeatureBase & {
  kind: 'hole'
  hole: HoleFeatureDef
}

export type TransformFeature = FeatureBase & {
  kind: 'transform'
  transform: TransformFeatureDef
}

export type MirrorFeature = FeatureBase & {
  kind: 'mirror'
  mirror: MirrorFeatureDef
}

export type SplitFeature = FeatureBase & {
  kind: 'split'
  split: SplitFeatureDef
}

export type VariableFeature = FeatureBase & {
  kind: 'variable'
  variable: VariableFeatureDef
}

export type HelixFeature = FeatureBase & {
  kind: 'helix'
  helix: HelixFeatureDef
  auto_hidden?: boolean  // sketch-class like a sketch: showing it while consumed spends the one-shot hide
}

export type ImportStepFeature = FeatureBase & {
  kind: 'import_step'
  file_id: string  // uuid of the file registry entry holding this import's STEP bytes
  // Optional uniform scale applied to the imported shape. Read flat off the
  // feature by the solver and evaluated as a math expression, so it stays
  // NumberOrExpr and lives here rather than in a sub-def (there is none).
  scale?: NumberOrExpr
}

/** The rip targets a Convert stores. A bend-face target is cut as the bend zone
 *  it names; an edge along a bend is refused until edge rips land. */
export type SheetMetalRipDef = {
  targets?: string[]
  gap?: NumberOrExpr
  relief?: 'round' | 'square'
}

export type SheetMetalStartFeatureDef = {
  // A face query; it names the body too. Its UUID enters the seed.
  fixed_face: string
  // Absent means "deduce from the solid" at recognition.
  thickness?: NumberOrExpr
  // Defaults to 0.44 when absent (decision 12).
  k_factor?: NumberOrExpr
  default_radius?: NumberOrExpr
  rips?: SheetMetalRipDef
}

export type SheetView = 'folded' | 'flat'

export type SheetMetalStartFeature = FeatureBase & {
  kind: 'sheet_metal_start'
  // Top-level and volatile: the kernel never reads it, and only the flat-view
  // feature gives it an effect. Stored from this phase so the schema is final.
  sheet_view?: SheetView
  sheet_metal_start: SheetMetalStartFeatureDef
}

/** How a flange length is measured: the outer or inner mold line up to 90
 *  degrees, or the tangent point at any angle. Above 90 degrees the virtual
 *  sharp lies behind the bend, so the mold-line refs measure to the tangent
 *  of the outer or inner skin instead (`length - (R + t)` and `length - R`). */
export type SheetLengthRef = 'outer' | 'inner' | 'tangent'

/** Where the bend sits relative to the picked edge. `bend_outside` keeps the
 *  panel outline and grows the bend beyond it; the material refs are reserved
 *  enum values that refuse until they land. */
export type SheetFlangePosition = 'bend_outside' | 'material_inside' | 'material_outside'

export type SheetEdgeFlangeFeatureDef = {
  // Straight outline edges of panels, A or B skin. An edge on a bend line or
  // any other non-outline edge is refused by name.
  edges: string[]
  length: NumberOrExpr
  length_ref?: SheetLengthRef
  // Deflection angle in degrees, never the included angle. Defaults to 90.
  angle?: NumberOrExpr
  // Relative to the A skin: up makes A the bend's inner surface.
  direction?: 'up' | 'down'
  // Defaults to the seed's default radius, else the recognized model's.
  radius?: NumberOrExpr
  // Per-bend K override, stored in the seed patch under the minted bend id.
  k?: NumberOrExpr
  position?: SheetFlangePosition
}

export type SheetEdgeFlangeFeature = FeatureBase & {
  kind: 'sheet_edge_flange'
  sheet_edge_flange: SheetEdgeFlangeFeatureDef
}

/** Ends tracking. `frozen` keeps the model and flat as of End (they may then
 *  name folded faces later features removed); `final` drops them and the
 *  recognizer runs on the final body when a flat is first requested. */
export type SheetMetalEndFlat = 'frozen' | 'final'

export type SheetMetalEndFeatureDef = {
  // The start feature whose tracked body this ends.
  start: string
  flat: SheetMetalEndFlat
}

export type SheetMetalEndFeature = FeatureBase & {
  kind: 'sheet_metal_end'
  sheet_metal_end: SheetMetalEndFeatureDef
}

export type PartFeature =
  | OriginFeature
  | SketchFeature
  | PlaneFeature
  | ExtrudeFeature
  | RevolveFeature
  | SweepFeature
  | WrapFeature
  | FilletFeature
  | ChamferFeature
  | ShellFeature
  | MoveFaceFeature
  | DeleteFaceFeature
  | BooleanFeature
  | LinearPatternFeature
  | CircularPatternFeature
  | CurvePatternFeature
  | InstancePatternFeature
  | DeletePartFeature
  | HoleFeature
  | TransformFeature
  | MirrorFeature
  | SplitFeature
  | VariableFeature
  | HelixFeature
  | ImportStepFeature
  | SheetMetalStartFeature
  | SheetEdgeFlangeFeature
  | SheetMetalEndFeature

export type FeatureKind = PartFeature['kind']

export type Feature = PartFeature

export interface PartStyleEntry {
  name?: string
  color?: string
  visible?: boolean
  transparency?: number  // 0-1 (0 = opaque, 1 = fully transparent)
  metalness?: number     // 0-1 (0 = non-metallic, 1 = fully metallic)
  roughness?: number     // 0-1 (0 = smooth, 1 = rough)
  transmission?: number  // 0-1 (0 = opaque, 1 = fully transmissive / glass-like)
  created_by?: string
}

/** The length unit a part document's numbers are written in. Stored numbers
 *  never change with it: the unit says what they mean, and the STEP/STL export
 *  scales an inch document into the millimetres those formats carry. */
export type LengthUnit = 'mm' | 'inch'

export interface PartDoc {
  oversolved?: number
  version?: number
  kind?: string
  // Feature-tree rollback bar position, as an index into `features`. Absent
  // means "end of stack"; a rolled-back doc reopens where the user left it.
  rollback?: number
  // Millimeters is the default and is written as the absence of the key, so a
  // document that never opted into inches is byte-identical to the old format.
  length_unit?: LengthUnit
  features?: PartFeature[]
  part_style?: Record<string, PartStyleEntry>
}

// ─── Assembly Types ───

export interface Transform3D {
  tx: number
  ty: number
  tz: number
  qx: number
  qy: number
  qz: number
  qw: number
}

/**
 * The geometric identity of a mate's element, captured when the reference is
 * first authored. `MateRef.anchor` is the id minted from this; this is the
 * descriptor that id was minted from, kept so resolution can re-find the
 * element after a geom_hash move without the disposable bundle cache.
 *
 * Optional: refs authored before C7, the drag objective's inline anchors and
 * the assembly built-ins carry none and resolve exactly as they do today.
 */
export interface MateAnchorDescriptor {
  // The element's construction token (@u|<uuid>), the strongest cross-edit
  // key. Bundles no longer emit positional descriptors, so a ref captured
  // with one never matches here and falls to the positional tier-2 match.
  geom_hash: string
  // AnchorKind as a string so this base type stays free of a kernel import;
  // the solve already refuses an unknown anchor kind by name.
  kind: string
  // The body's creating feature, the tier-2 scope. This is the body's, not the
  // owning face's, so tier 2 is a positional match for multi-face bodies.
  created_by: string
  // The anchor point in the part's LOCAL frame at capture: the tier-2 nearest
  // tiebreak, and the reason the descriptor cannot live only in world space.
  point: [number, number, number]
}

export interface MateRef {
  part: string
  anchor: string
  anchor_descriptor?: MateAnchorDescriptor
}

/** The two reference slots of a mate. Mirrors `MateResult.staleRefs`. */
export type MateRefField = 'ref_a' | 'ref_b'

export type MateKind = 'fixed' | 'sliding' | 'rotating' | 'sliding_rotating' | 'tangential' | 'copy_rotation' | 'spherical' | 'parallel' | 'parallel_plane_distance'

/**
 * A mate offset authored as a vector, in body A's LOCAL frame (it rotates with
 * A). Components are individually optional so a hand-written document can name
 * only the one it cares about; a missing component is 0.
 */
export interface MateOffsetVec {
  x?: NumberOrExpr
  y?: NumberOrExpr
  z?: NumberOrExpr
}

/**
 * A mate's offset in either authoring form. A bare number is the original
 * scalar: a signed distance along body A's anchor axis, which is the vector
 * `offset * axis_a` in that same local frame. Both forms are read. The sign
 * means B's anchor sits at A's anchor PLUS the offset; documents authored
 * against the old minus convention are flipped once by the loader's
 * `mate-offset-plus-convention` step (persistence/docSchema.ts). See
 * `mateOffsetVector` in utils/mateKinds.ts, the one place that normalizes it.
 */
export type MateOffset = NumberOrExpr | MateOffsetVec

export interface MateFeatureDef {
  kind: MateKind
  // User-facing name shown in the tree. Minted and stored when the mate is
  // appended (a kind + ordinal like 'Fixed 1'), so deleting another mate cannot
  // renumber it. Absent only on legacy docs authored before labels were stored;
  // those fall back to the bare kind label until first renamed.
  label?: string
  ref_a: MateRef
  ref_b: MateRef
  flip?: boolean
  // Plain number, unlike angle/radius: copy_rotation has no authoring UI, and a
  // hand-edited expression string is caught at runtime by the solve's
  // unresolved-parameter guard, so the document type stays narrow.
  ratio?: number
  offset?: MateOffset
  angle?: NumberOrExpr
  radius?: NumberOrExpr
  /**
   * One-sided joint ranges. `rotating` reads them as a roll range in degrees
   * about the same zero as `angle` (the canonical perp frames, normalized to
   * (-180, 180]); `sliding` reads them as the axial separation of B's anchor
   * from A's along A's world axis, in millimetres. Both bounds are inclusive:
   * inside the range the solver has no row for it. Absent means no bound, so a
   * mate authored before ranges existed keeps its free joint.
   */
  limit_min?: NumberOrExpr
  limit_max?: NumberOrExpr
}

/**
 * An `AssemblyFeature` narrowed to a mate. The feature id travels with the def
 * because the solver keys its per-mate marks by it: without the id a stale ref
 * could not be traced back to the row that must render red.
 */
export interface MateFeature {
  id: string
  mate: MateFeatureDef
}

export interface PartInstance {
  handle: string
  doc_id: string
  // The part entry's rev at placement, kept as placement provenance only. The
  // bundle cache keys on content hashes now (C5/A11), so this is no longer a
  // wire or cache key.
  doc_rev: number
  transform: Transform3D
  visible?: boolean
  fixed?: boolean
}

export interface AssemblyFeature {
  id: string
  kind: 'part_instance' | 'mate' | 'origin' | 'plane'
  instance?: PartInstance
  mate?: MateFeatureDef
  definition?: PlaneDef
  // Built-in planes only: hidden unless explicitly shown. The origin's stored
  // flag is ignored on load (it is always drawn), and a part instance carries
  // its own visibility on `instance.visible` instead.
  visible?: boolean
}

export interface AssemblyDoc {
  oversolved?: number
  version?: number
  kind: 'assembly'
  features?: AssemblyFeature[]
  part_style?: Record<string, PartStyleEntry>
}

// ─── UI / Rendering Types ───

export interface LineSegment {
  start: Point
  end: Point
  construction?: boolean
}

export interface Circle {
  center: Point
  radius: number
  construction?: boolean
}

export interface Arc {
  center: Point
  radius: number
  angle_start: number
  angle_end: number
  start: Point
  end: Point
  construction?: boolean
}

export interface PointEntity {
  x: number
  y: number
  construction?: boolean
  projected?: boolean
}

export interface Ellipse {
  center: Point
  a: number       // semi-major radius
  b: number       // semi-minor radius
  theta: number   // major-axis rotation in degrees (matches the arc-angle convention)
  construction?: boolean
}

export interface Spline {
  p1: Point   // start point (on-curve)
  p2: Point   // control point 1 (off-curve)
  p3: Point   // control point 2 (off-curve)
  p4: Point   // end point (on-curve)
  construction?: boolean
}

/**
 * An interpolating spline through N fit points. The handles are absolute points
 * (D2), not vectors: the start handle is the first Bezier piece's second
 * control point and the end handle is the last piece's third control point.
 * The curve itself is derived (`utils/geometry/fitSpline.ts`).
 */
export interface FitSpline {
  points: Point[]
  handleStart?: Point
  handleEnd?: Point
  construction?: boolean
}

export type Entity = LineSegment | Circle | Arc | PointEntity | Ellipse | Spline | FitSpline

export type EntityKind = 'line' | 'arc' | 'circle' | 'ellipse' | 'spline' | 'fit_spline' | 'point'

export function getEntityKind(entity: Entity): EntityKind {
  // The fit spline carries a point list, so it must be read before the shape
  // sniffing below (it has no start/end/center keys of its own).
  if ('points' in entity) return 'fit_spline'
  if ('start' in entity && 'end' in entity && 'radius' in entity) return 'arc'
  if ('start' in entity && 'end' in entity) return 'line'
  if ('center' in entity && 'radius' in entity) return 'circle'
  if ('center' in entity && 'a' in entity) return 'ellipse'
  if ('p1' in entity) return 'spline'
  return 'point'
}

export interface Sketch {
  [entityId: string]: Entity
}

export type ConstraintStatus = 'fully_constrained' | 'underconstrained' | 'overconstrained'

export interface SymbolRender {
  kind: string
  at: Point
  entity?: string
  entities?: string[]
  /** A group's point members as `entity:vertexKey` highlight ids. They are not
   *  whole entities, so they live beside `entities` rather than inside it. */
  points?: string[]
}

export interface DimLinearRender {
  kind: 'dim_linear'
  p1: Point
  p2: Point
  normal: Point
  value: number
  // Originating constraint kind. The renderer reads it to know whether the dim
  // has an orientation side (and which sign convention) for the "Flip side"
  // button, and the edit dialog reads it to pick its value rule: a zero axis
  // distance or radial gap is a legal constraint, a zero euclidean distance is
  // a coincident. Length leaves it unset (the positive default).
  dimKind?: string
  entity?: string
  // Label offset in sketch space relative to midpoint(p1, p2).
  pos?: Point
  // Entity segment bounding the extension line on each side
  // (x1, y1, x2, y2). When present the renderer can skip the
  // extension line if the dimension-line endpoint projects inside.
  ext1_line?: [number, number, number, number]
  ext2_line?: [number, number, number, number]
}

export interface DimRadiusRender {
  kind: 'dim_radius'
  p1: Point  // center
  p2: Point  // edge point
  value: number
  entity?: string
  // Label offset in sketch space relative to center (p1).
  pos?: Point
}

export interface DimDiameterRender {
  kind: 'dim_diameter'
  p1: Point
  p2: Point
  value: number
  entity?: string
  // Label offset in sketch space relative to midpoint(p1, p2).
  pos?: Point
}

export interface DimAngleRender {
  kind: 'dim_angle'
  // Line A start. Direction da = p2 − p1.
  p1: Point
  // Line A end.
  p2: Point
  // Line B start. Direction db = p4 − p3.
  p3: Point
  // Line B end.
  p4: Point
  value: number
  entity?: string
  // Label offset in sketch space relative to the shared vertex.
  pos?: Point
}

export interface UnknownRender {
  kind: 'unknown'
}

export type ConstraintRender = SymbolRender | DimLinearRender | DimRadiusRender | DimDiameterRender | DimAngleRender | UnknownRender

export interface Constraint {
  render: ConstraintRender
  residual: number
  /** The solve flagged this constraint as adding no rank beyond the others: a
   *  measurement, not a driver. Rendered dimmed with the non-driver outline. A
   *  held row is published as `held` instead, never as `superfluous`. */
  superfluous?: boolean
  /** The row is authored with `hold` and the solve confirmed it locally
   *  redundant and satisfied. It still drives: read as "holds configuration",
   *  with the normal tile colour and no cleanup invitation. */
  held?: boolean
  /** The solve blamed this constraint for a share of an unsatisfied sketch's
   *  miss. Rendered in the deeper error red, on top of the all-red sketch. */
  culprit?: boolean
  /** The solve found this constraint holds its direction only at an arc's
   *  extreme: its value equals the arc's solved radius, so its row only repeats
   *  the radius and cannot hold the angle. A satisfied sketch can still turn
   *  along that direction. Rendered with the at-extreme outline (over the
   *  superfluous look) and the warning sentence as its tooltip. Usually also
   *  `superfluous` (REDUNDANT rides with the flag); a row authored with `hold`
   *  publishes `held` instead and keeps this mark. */
  at_extreme?: boolean
  /** The authored row measures solved geometry instead of driving it. Its
   *  render value comes from the solve, and the label reads as a reference. */
  driven?: boolean
}

export interface Constraints {
  [constraintId: string]: Constraint
}

export interface TopologyLineEdge {
  kind: 'line'
  start: Point
  end: Point
  start_vertex: string
  end_vertex: string
}

export interface TopologyArcEdge {
  kind: 'arc'
  start: Point
  end: Point
  center: Point
  radius: number
  angle_start_deg: number
  angle_end_deg: number
  ccw: boolean
  start_vertex: string
  end_vertex: string
}

export interface TopologySplineEdge {
  kind: 'spline'
  start: Point
  end: Point
  c1: Point  // first cubic-Bezier control handle
  c2: Point  // second cubic-Bezier control handle
}

/**
 * One fused run of a fit spline: the C0 cubic Bezier chain poles (`3M + 1`) and
 * the `M + 1` chord knots. A distinct kind from `spline` on purpose: a legacy
 * reader of `c1`/`c2` would silently draw only the first piece.
 */
export interface TopologyFitSplineEdge {
  kind: 'fit_spline'
  start: Point
  end: Point
  poles: Point[]
  knots: number[]
}

export interface TopologyEllipseEdge {
  kind: 'ellipse'
  center: Point
  a: number  // semi-major radius
  b: number  // semi-minor radius
  theta: number  // major-axis rotation, degrees (sketch CCW)
  start_vertex: string | null
  end_vertex: string | null
  id?: string
}

// A partial elliptical arc -- the result of slicing a full ellipse. Carries the
// same carrier as TopologyEllipseEdge plus an eccentric-angle range (the
// Geom_Ellipse parameter, degrees), so the OCC writer trims the conic exactly.
export interface TopologyEllipseArcEdge {
  kind: 'ellipse_arc'
  center: Point
  a: number
  b: number
  theta: number
  angle_start_deg: number  // eccentric angle, degrees
  angle_end_deg: number
  ccw: boolean
  start: Point
  end: Point
  start_vertex: string
  end_vertex: string
  id?: string
}

export type TopologyEdge =
  | TopologyLineEdge
  | TopologyArcEdge
  | TopologySplineEdge
  | TopologyFitSplineEdge
  | TopologyEllipseEdge
  | TopologyEllipseArcEdge

export interface TopologySurface {
  boundary: TopologyEdge[]  // the outer loop
  holes?: TopologyEdge[][]  // inner loops, one per hole -- maps to OCC face holes (orientation fixed by the face builder)
  query: string
  // Cheap pre-OCC verdict stamped by topologyDecorate (kernel/profileDiagnostics
  // validateSketchArea): false when this area provably cannot become a profile.
  // Necessary, not sufficient -- true does not promise the kernel will accept it.
  buildable?: boolean
  reason?: string  // why `buildable` is false, phrased for the user
  // Stable token for the same fact. This dict is persisted inside
  // `_topo_<featureId>` in every checkpoint snapshot, so a reader needs
  // something the prose above is allowed to outgrow. See AreaReasonCode.
  reason_code?: string
}

export interface TopologyEdgeQuery {
  query: string
  entity_id: string
  edge_index: number
  start: Point
  end: Point
  kind: string
  center?: Point
  radius?: number
  angle_start_deg?: number
  angle_end_deg?: number
  c1?: Point
  c2?: Point
  a?: number
  b?: number
  theta?: number
  ccw?: boolean
}

export interface Topology {
  intersection_points: Record<string, { x: number; y: number }>
  vertices: Record<string, { x: number; y: number }>
  edges: TopologyEdgeQuery[]
  surfaces: TopologySurface[]
}

export interface PlaneTransform {
  rotation: number[]  // row-major 3×3 rotation matrix (9 elements)
  origin: number[]  // world-space origin [x, y, z]
}

// Draggable editing-handle descriptor emitted by the kernel per brep feature
// (extrude distance, revolve angle, fillet radius, chamfer distance). Dragging
// the grab point by d world units along `direction` changes `field` by
// d / unit_scale; `anchor` is the grab point at the current `value`.
export interface FeatureHandleData {
  kind: 'linear' | 'angular'
  field: string
  anchor: [number, number, number]
  direction: [number, number, number]
  value: number
  unit_scale: number
  min: number
  max?: number
}

/** One authored sketch constraint the solve could not use, with the reason the
 *  warning text and the red editor tile both state. */
export interface DroppedSketchConstraint {
  id: string
  kind: string
  reason: string
}

export interface ProjectionMemberEntityData {
  id: string
  kind: string
  params: number[]
}

/** Face-projection membership as the solve reports it. The ids and params are
 *  solve facts, never document rows; the write-back installs only `members`. */
export interface ProjectionMemberReportData {
  members: Record<string, string>
  entities: ProjectionMemberEntityData[]
  orphans: string[]
}

export interface SketchData {
  solved: Sketch
  constraints?: Constraints
  topology?: Topology
  status?: string
  features?: EntityStatus
  originLocal?: [number, number]
  plane_transform?: PlaneTransform
  // Projected entities the solve could not resolve. Kept in the solve result
  // (never written into the doc) so the cleanup command knows what to remove.
  projection_errors?: string[]
  // The subset of `projection_errors` whose held entity never had a position:
  // the rows the solve also leaves out of the geometry and the profile.
  projection_unpositioned?: string[]
  // Face projections: the derived members this solve. Kept here so the editor
  // renders them and the delete command can freeze them into entity rows.
  projection_members?: Record<string, ProjectionMemberReportData>
  // Authored constraints the solve could not use (a stale or foreign operand, an
  // unreadable one). Kept here so the editor can draw a removable tile for each
  // and the cleanup command can clear them; they never reach the solver.
  dropped_constraints?: DroppedSketchConstraint[]
  plane?: { origin: [number, number, number]; x_axis: [number, number, number]; y_axis: [number, number, number]; normal: [number, number, number] }
  body_id?: string
  body_ids?: string[]  // every body the feature made; body_id is only the first
  value?: number  // a variable's solved value, rendered inline in the tree
  exception?: string
  // A fallback or no-op the kernel took on an otherwise good solve, read by
  // featureFailure as a warning.
  solver_warning?: string
  // A sketch's remaining degrees of freedom; its underconstrained warning
  // states the same count.
  dof?: number
  // The entities still holding DOF, as the solve found them. The warning text
  // names them for a reader; this list is the machine's handle on the same rows
  // (the drive reply copies it to the feature row's `free`).
  free_entities?: string[]
  // Informational text about geometry the solve did build (a blend's tangent
  // chain); it is not a failure and the tree shows no mark for it.
  solver_note?: string
  // A sheet recognition note (a named workaround inside a valid sheet). The
  // tree marks it yellow; `solver_note` carries the same text to the drive.
  sheet_note?: string
  mesh_warning?: string
  // Per-pick verdicts of a partial result, marked on the pick chips.
  unresolved_edges?: string[]
  failed_edges?: string[]
  unresolved_faces?: string[]
  failed_faces?: string[]
  handle?: FeatureHandleData  // editing handle for brep features (extrude/revolve/fillet/chamfer)
  // A helix's derived quantities (the mode's computed pitch/turns/height/length
  // and the angle) plus the sampled curve the viewport draws.
  helix?: Record<string, number>
  curve?: EdgeDataSpline
  // A hole's cosmetic thread: metadata plus the tapped bores.
  thread?: ThreadDisplayData
}

export type EntityStatus = Record<string, ConstraintStatus>

// ─── Mutation Types ───

// A feature add appends to the flat log unless the user has parked the rollback
// bar mid-stack, in which case the feature belongs in the bar's slot. The
// absolute index rides on the mutation so undo entries and journal replays
// reproduce the insertion instead of re-deriving it from transient editor state.
type FeatureInsertion = { insertAt?: number }

/** One corner for `fillet_corners`: the two straight sides and the endpoint of
 *  each that meets at the corner. The pair is explicit because a hand-drawn
 *  sketch can have coordinate-equal endpoints with no coincident constraint. */
export type FilletCorner = {
  a: string
  aVertex: 'start' | 'end'
  b: string
  bVertex: 'start' | 'end'
  side?: 'convex' | 'concave'
}

/** One bound of a `trim_entity` piece: the sketch-plane point where another
 *  curve cuts the entity, and that cutter's bare entity id (null for the
 *  entity's own crossing, a figure-eight spline). The new end lands on the
 *  cutter, so the id is what the authored coincident names. */
export type TrimCut = {
  at: Point
  by: string | null
}

/** The instance generator of `pattern_entities`. One flat bag rather than a
 *  per-mode union because the mutation catalog pairs one row with each
 *  Mutation member; which fields a mode reads is SKETCH_PATTERN_MODE_FIELDS in
 *  utils/geometry/sketchPattern.ts, and the drive refuses a field outside it. */
export type SketchPatternMode = 'linear' | 'grid' | 'rotate' | 'copy'

/** One clipboard clip of copied sketch entities, the envelope the Copy command
 *  writes as readable JSON and `paste_sketch_entities` carries. The `kind`
 *  discriminant reserves the envelope for other document data (a feature, a
 *  variable) without a second format. `entities` and `initial` name the SOURCE
 *  sketch's ids, local to the clip; a paste mints fresh ones. The numbers are
 *  sketch-local 2D in `length_unit`, so a paste into another unit converts. */
export type SketchEntitiesClip = {
  oversolved: 1
  kind: 'sketch-entities'
  entities: PartEntityDef[]
  initial: Record<string, number[]>
  constraints: PartConstraint[]
  length_unit: LengthUnit
}

/** An authoring aid: a `select` selector naming the pick. The headless drive
 *  resolves it against the settled solve before the mutation applies and stores
 *  the query string it resolved to; a selector is never persisted. The inner
 *  shape stays `unknown` because the kernel's selector grammar validates it
 *  where it is resolved (the same contract as an assembly mate ref). */
export type SelectorRef = { selector: unknown }

/** A body pick an author may name with a selector. Only the Mutation union
 *  carries this form: the drive resolves it to the query string before the
 *  applier stores the row, so a feature def in the document stays a string. */
export type PickInput = string | SelectorRef
export type PickListInput = (string | SelectorRef)[]

/** The plane definition as an add carries it: every point and face field may
 *  name its element with a selector, while `origin` keeps the world-coordinate
 *  triple the stored definition allows. */
export type PlaneDefInput = Omit<PlaneDef, 'face' | 'edge' | 'line' | 'point' | 'p1' | 'p2' | 'p3' | 'origin'> & {
  face?: PickInput
  edge?: PickInput
  line?: PickInput
  point?: PickInput
  p1?: PickInput
  p2?: PickInput
  p3?: PickInput
  origin?: PickInput | [number, number, number]
}

export type Mutation =
  | { type: 'move_vertex'; featureId: string; entityId: string; vertexKey: string; to: Point; solvedGeometry?: Record<string, number[]> }
  | { type: 'move_vertex_with_constraint'; featureId: string; entityId: string; vertexKey: string; to: Point; constraintKind: string; snapVertexId?: string; snapEntityRef?: string; solvedGeometry?: Record<string, number[]> }
  | { type: 'move_entity'; featureId: string; entityId: string; delta: Point; solvedGeometry?: Record<string, number[]> }
  // A drag that started on a selected element moves the whole selection in one
  // step (one undo entry). `members` names whole entities (vertexKey 'edge') and
  // single points; `solvedGeometry` is the last preview frame, so the commit
  // lands where the drag showed.
  | { type: 'move_sketch_group'; featureId: string; members: DragMember[]; delta: Point; solvedGeometry?: Record<string, number[]> }
  | { type: 'resize_circle'; featureId: string; entityId: string; radius: number; solvedGeometry?: Record<string, number[]> }
  | { type: 'add_constraint'; featureId: string; kind: string; targets: string[]; value?: number; pos?: Point; sign?: number; id?: string; driven?: true; hold?: true }
  | { type: 'set_constraint_value'; featureId: string; constraintId: string; value: number }
  // Toggle a dimension between a driver and a reference measurement. The
  // optional value is the current measurement the toggle writes when it makes
  // the dimension driving again, so the sketch does not jump.
  | { type: 'set_constraint_driven'; featureId: string; constraintId: string; driven: boolean; value?: number }
  | { type: 'set_constraint_pos'; featureId: string; constraintId: string; pos: Point }
  | { type: 'set_constraint_sign'; featureId: string; constraintId: string; sign: number }
  | { type: 'delete'; targets: string[]; materialize?: ProjectionMemberEntityData[] }
  // Convert a projected entity, a projection constraint, or a face member to
  // ordinary geometry. `fixed` (the default) pins the baked position with one
  // whole-entity fixed row per frozen entity; `free` removes only the link.
  // A face projection carries its solved member rows in `materialize`, exactly
  // as a materialize delete does, so a replay never solves.
  | {
      type: 'freeze_projection'; featureId: string; target: string
      mode?: 'fixed' | 'free'; materialize?: ProjectionMemberEntityData[]
    }
  | { type: 'add_entity'; featureId: string; kind: string; params: number[]; entityId?: string; dimensions?: boolean; tangents?: [Point | null, Point | null]; tangentScale?: boolean }
  // The optional `layers` filter names the layers to import; absent imports
  // every layer. The filter runs first, so an entity on an unpicked layer
  // (even one that would refuse the file) is never classified. `group: false`
  // skips the Group constraint the import otherwise authors over its rows.
  | { type: 'import_dxf'; featureId: string; content?: string; file?: string; layers?: string[]; group?: boolean }
  // Lettering expanded once into authored line/spline outlines; no text kind
  // is stored. origin/size/angle/align place the run (utils/geometry/textExpand.ts).
  | { type: 'add_text'; featureId: string; text: string; origin?: Point; size?: number; angle?: number; align?: 'left' | 'center' | 'right' }
  | { type: 'add_entity_with_constraint'; featureId: string; kind: string; params: number[]; vertexKey: string; snapVertexId?: string; snapEntityRef?: string; constraintKind: string; entityId?: string; tangents?: [Point | null, Point | null]; tangentScale?: boolean }
  | { type: 'insert_fit_point'; featureId: string; entityId: string; index: number; point: Point }
  | { type: 'set_fit_spline_handle'; featureId: string; entityId: string; end: 'start' | 'end'; handle: Point | null }
  // `kind` may be omitted with a selector `source`: the drive infers it from the
  // element the selector matched (an edge's curve kind, or point for a vertex or
  // face) and fills it before the applier runs.
  | {
      type: 'add_projected_entity'; featureId: string; kind?: string; source: string | SelectorRef
      entityId?: string; constraintId?: string
      members?: Record<string, string>; excluded?: string[]
      // Creation-time construction flag: a face source folds it into the
      // constraint (whole wire), every other source onto the held row.
      construction?: boolean
    }
  // The optional refs name what a click snapped onto (a `vertex:` ref, or an
  // `entity:` ref for a point on that curve); the writer pins the matching corner
  // to it with a coincident. The n-gon's center ref pins the construction
  // circumcircle's center. `entityIds` authors the whole id block (rect: the
  // four lines; center rect: four lines then the centre point; n-gon: the n
  // lines then the circumcircle) so a step can name a line in its own script.
  | { type: 'add_rect'; featureId: string; p0: Point; p1: Point; p0Ref?: string | null; p1Ref?: string | null; entityIds?: string[]; dimensions?: boolean }
  | { type: 'add_center_rect'; featureId: string; center: Point; corner: Point; centerRef?: string | null; cornerRef?: string | null; entityIds?: string[]; dimensions?: boolean }
  | { type: 'add_ngon'; featureId: string; center: Point; corner: Point; sides: number; centerRef?: string | null; cornerRef?: string | null; entityIds?: string[]; dimensions?: boolean }
  // The app's arc tool emits this too. The argument order is CadQuery's
  // threePointArc(start, through, end); the tool's click order is start, end,
  // bulge, so its bulge click is `through`. The through point picks which side
  // of the chord the stored CCW arc takes.
  | { type: 'add_three_point_arc'; featureId: string; start: Point; through: Point; end: Point; startRef?: string | null; endRef?: string | null; entityId?: string }
  | { type: 'apply_offset'; featureId: string; sourceIds: string[]; distance: number }
  | { type: 'mirror_entities'; featureId: string; sourceIds: string[]; line: string }
  | { type: 'fillet_corners'; featureId: string; radius: number; corners: FilletCorner[] }
  // Cut one curve at sketch-plane points into entities meeting there; the
  // points are stored explicitly so replay never needs a pick or WASM.
  | { type: 'split_entity'; featureId: string; entityId: string; at: Point[] }
  // Remove the piece of one curve between two cuts. The cuts are baked at pick
  // time (the cut query runs in WASM), so replay needs neither: a null end is
  // the open curve's own end, and both null delete the whole entity.
  | { type: 'trim_entity'; featureId: string; entityId: string; from: TrimCut | null; to: TrimCut | null }
  // Grow one open end of a line or an arc along its carrier to a boundary. The
  // boundary is baked at pick time (the extension query runs in WASM), so
  // replay needs neither: the end moves to `to` and is tied to `by`.
  | { type: 'extend_entity'; featureId: string; entityId: string; end: 'start' | 'end'; to: Point; by: string }
  | {
      type: 'pattern_entities'; featureId: string; sourceIds: string[]; mode: SketchPatternMode
      count?: number; count2?: number; pitch?: number; pitch2?: number; direction?: Point; direction2?: Point
      angle_deg?: number; center?: Point; translate?: Point; targetFeatureId?: string
    }
  // One clipboard paste, self-contained: the text IS the data, because the
  // source may be another document or a deleted sketch. `offset` places the
  // clip's shape in the target sketch's frame.
  | { type: 'paste_sketch_entities'; featureId: string; clip: SketchEntitiesClip; offset?: Point }
  | { type: 'toggle_construction'; targets: string[] }
  | { type: 'set_feature_plane'; featureId: string; plane: string | SelectorRef }
  | ({ type: 'add_sketch'; featureId: string; label?: string; plane?: string | SelectorRef } & FeatureInsertion)
  | { type: 'delete_feature'; featureId: string }
  | { type: 'set_feature_visibility'; featureId: string; visible: boolean }
  | ({ type: 'add_plane'; featureId: string; label?: string; definition?: PlaneDefInput; before?: string } & FeatureInsertion)
  | { type: 'set_plane_definition_field'; featureId: string; field: string; value: string | number | SelectorRef }
  | { type: 'rename_feature'; featureId: string; label: string }
  | { type: 'toggle_sketch_plane_visibility' }
  | { type: 'toggle_plane_visibility' }
  | ({ type: 'add_extrude'; featureId: string; label?: string; sketchQuery: string; distance?: number; taper?: NumberOrExpr; twist?: NumberOrExpr; direction?: ExtrudeDirection; termination?: ExtrudeTermination | null; up_to?: PickInput | null; up_to_offset?: NumberOrExpr | null; up_to_start?: ExtrudeFeatureDef['up_to_start'] | null; operation?: ExtrudeOperation; merge_target?: string } & FeatureInsertion)
  | { type: 'set_extrude_field'; featureId: string; field: keyof ExtrudeFeatureDef; value: unknown }
  | { type: 'add_extrude_profile'; featureId: string; sketchQuery: string }
  | { type: 'remove_extrude_profile'; featureId: string; index: number }
  | ({ type: 'add_revolve'; featureId: string; label?: string; sketchQuery: string; angle: number; axis: PickInput; direction?: RevolveDirection; operation?: RevolveFeatureDef['operation']; merge_target?: string } & FeatureInsertion)
  | { type: 'set_revolve_field'; featureId: string; field: keyof RevolveFeatureDef; value: unknown }
  | { type: 'add_revolve_profile'; featureId: string; sketchQuery: string }
  | { type: 'remove_revolve_profile'; featureId: string; index: number }
  | ({ type: 'add_sweep'; featureId: string; label?: string; sketchQuery: string; pathQuery: string; transition?: SweepFeatureDef['transition']; multisection?: boolean; operation?: SweepFeatureDef['operation']; merge_target?: string } & FeatureInsertion)
  | { type: 'set_sweep_field'; featureId: string; field: keyof SweepFeatureDef; value: unknown }
  | ({ type: 'add_wrap'; featureId: string; label?: string; sketchQuery: string; target?: PickInput; height?: NumberOrExpr; operation?: WrapFeatureDef['operation']; merge_target?: string } & FeatureInsertion)
  | { type: 'set_wrap_field'; featureId: string; field: keyof WrapFeatureDef; value: unknown }
  | { type: 'add_sweep_profile'; featureId: string; sketchQuery: string }
  | { type: 'remove_sweep_profile'; featureId: string; index: number }
  | { type: 'add_sweep_path'; featureId: string; pathQuery: string }
  | { type: 'remove_sweep_path'; featureId: string; index: number }
  | ({ type: 'add_import_step'; featureId: string; fileId: string; scale?: NumberOrExpr; label?: string } & FeatureInsertion)
  | ({ type: 'add_fillet'; featureId: string; label?: string; edges?: (string | SelectorRef)[]; radius?: NumberOrExpr } & FeatureInsertion)
  | ({ type: 'add_chamfer'; featureId: string; label?: string; edges?: (string | SelectorRef)[]; distance?: NumberOrExpr; kind?: ChamferFeatureDef['kind']; distance2?: NumberOrExpr; angle?: NumberOrExpr; reverse?: boolean } & FeatureInsertion)
  | { type: 'set_fillet_field'; featureId: string; field: keyof FilletFeatureDef; value: unknown }
  | { type: 'set_chamfer_field'; featureId: string; field: keyof ChamferFeatureDef; value: unknown }
  | { type: 'add_fillet_edge'; featureId: string; edgeQuery: PickInput }
  | { type: 'remove_fillet_edge'; featureId: string; index: number }
  | { type: 'add_chamfer_edge'; featureId: string; edgeQuery: PickInput }
  | { type: 'remove_chamfer_edge'; featureId: string; index: number }
  | ({ type: 'add_shell'; featureId: string; label?: string; faces?: (string | SelectorRef)[]; thickness?: NumberOrExpr; direction?: ShellDirection; join?: ShellJoin } & FeatureInsertion)
  | { type: 'set_shell_field'; featureId: string; field: keyof ShellFeatureDef; value: unknown }
  | { type: 'add_shell_face'; featureId: string; faceQuery: PickInput }
  | { type: 'remove_shell_face'; featureId: string; index: number }
  | ({ type: 'add_move_face'; featureId: string; label?: string } & Omit<Partial<MoveFaceFeatureDef>, 'faces'> & { faces?: PickListInput } & FeatureInsertion)
  | { type: 'set_move_face_field'; featureId: string; field: keyof MoveFaceFeatureDef; value: unknown }
  | { type: 'add_move_face_ref'; featureId: string; faceQuery: PickInput }
  | { type: 'remove_move_face_ref'; featureId: string; index: number }
  | ({ type: 'add_delete_face'; featureId: string; label?: string; faces?: PickListInput } & FeatureInsertion)
  | { type: 'add_delete_face_ref'; featureId: string; faceQuery: PickInput }
  | { type: 'remove_delete_face_ref'; featureId: string; index: number }
  | ({ type: 'add_boolean'; featureId: string; label?: string } & Partial<BooleanFeatureDef> & FeatureInsertion)
  | { type: 'set_boolean_field'; featureId: string; field: keyof BooleanFeatureDef; value: unknown }
  | { type: 'add_boolean_tool'; featureId: string; tool: string }
  | { type: 'remove_boolean_tool'; featureId: string; tool: string }
  | ({ type: 'add_linear_pattern'; featureId: string; label?: string } & Omit<Partial<LinearPatternDef>, 'direction_query' | 'direction_2_query'> & { direction_query?: PickInput; direction_2_query?: PickInput } & FeatureInsertion)
  | { type: 'set_linear_pattern_field'; featureId: string; field: keyof LinearPatternDef; value: unknown }
  | ({ type: 'add_circular_pattern'; featureId: string; label?: string } & Omit<Partial<CircularPatternDef>, 'axis'> & { axis?: PickInput } & FeatureInsertion)
  | { type: 'set_circular_pattern_field'; featureId: string; field: keyof CircularPatternDef; value: unknown }
  // The path rides in the add the way the sweep's does; the two chip mutations
  // are the shared ref-list toggle, so a path is picked one curve at a time.
  | ({ type: 'add_curve_pattern'; featureId: string; label?: string; pathQuery: string } & Omit<Partial<CurvePatternDef>, 'path' | 'normal_ref'> & { normal_ref?: PickInput } & FeatureInsertion)
  | { type: 'set_curve_pattern_field'; featureId: string; field: keyof CurvePatternDef; value: unknown }
  | { type: 'add_curve_pattern_path'; featureId: string; pathQuery: string }
  | { type: 'remove_curve_pattern_path'; featureId: string; index: number }
  // The instance pattern's targets ride in the add like the curve path does:
  // one target per chip toggle. Its `sketch` / `targets` fields are inline.
  | ({ type: 'add_instance_pattern'; featureId: string; label?: string } & Omit<Partial<InstancePatternDef>, 'targets'> & { targets?: PickListInput } & FeatureInsertion)
  | { type: 'set_instance_pattern_field'; featureId: string; field: keyof InstancePatternDef; value: unknown }
  | { type: 'add_instance_pattern_target'; featureId: string; targetQuery: PickInput }
  | { type: 'remove_instance_pattern_target'; featureId: string; index: number }
  // One release only: the drive translates a legacy `add_pattern` payload
  // through the loader's own split (utils/core/patternSplit.ts) and replies with
  // a deprecation note. Nothing in the app emits it, and no catalog example
  // offers it.
  | ({ type: 'add_pattern'; featureId: string; label?: string } & Partial<LegacyPatternDef> & FeatureInsertion)
  | { type: 'add_pattern_source'; featureId: string; sourceFeature: string }
  | { type: 'remove_pattern_source'; featureId: string; index: number }
  | ({ type: 'add_delete_body'; featureId: string; bodies?: string[]; label?: string } & FeatureInsertion)
  | { type: 'add_delete_body_ref'; featureId: string; bodyQuery: string }
  | { type: 'remove_delete_body_ref'; featureId: string; index: number }
  | ({ type: 'add_hole'; featureId: string; label?: string } & Partial<HoleFeatureDef> & FeatureInsertion)
  | { type: 'set_hole_field'; featureId: string; field: keyof HoleFeatureDef; value: unknown }
  | ({ type: 'add_transform'; featureId: string; label?: string } & Omit<Partial<TransformFeatureDef>, 'rotation_axis' | 'translation_from' | 'translation_to' | 'scale_center_from'> & {
    rotation_axis?: PickInput
    translation_from?: PickInput
    translation_to?: PickInput
    scale_center_from?: PickInput
  } & FeatureInsertion)
  | { type: 'set_transform_field'; featureId: string; field: keyof TransformFeatureDef; value: unknown }
  | { type: 'add_transform_body'; featureId: string; bodyQuery: string }
  | { type: 'remove_transform_body'; featureId: string; index: number }
  | { type: 'rename_part'; bodyId: string; name: string }
  | { type: 'set_part_color'; bodyId: string; color: string }
  | { type: 'set_part_transparency'; bodyId: string; transparency: number }
  | { type: 'set_part_metalness'; bodyId: string; metalness: number }
  | { type: 'set_part_roughness'; bodyId: string; roughness: number }
  | { type: 'set_part_transmission'; bodyId: string; transmission: number }
  | ({ type: 'add_mirror'; featureId: string; label?: string } & Omit<Partial<MirrorFeatureDef>, 'plane'> & { plane?: PickInput } & FeatureInsertion)
  | { type: 'set_mirror_field'; featureId: string; field: keyof MirrorFeatureDef; value: unknown }
  | { type: 'add_mirror_source'; featureId: string; sourceFeature: string }
  | { type: 'remove_mirror_source'; featureId: string; index: number }
  | ({ type: 'add_split'; featureId: string; label?: string; bodies?: string[]; plane?: PickInput; keep?: SplitKeep } & FeatureInsertion)
  | { type: 'set_split_field'; featureId: string; field: keyof SplitFeatureDef; value: unknown }
  | { type: 'add_split_body'; featureId: string; bodyQuery: string }
  | { type: 'remove_split_body'; featureId: string; index: number }
  | ({ type: 'add_variable'; featureId: string; label?: string } & Partial<VariableFeatureDef> & FeatureInsertion)
  | { type: 'set_variable_field'; featureId: string; field: keyof VariableFeatureDef; value: unknown }
  // `auto_hidden` is the sketch-class show stamp, a feature-level key rather
  // than a helix parameter, so it rides beside Partial<HelixFeatureDef>.
  | ({ type: 'add_helix'; featureId: string; label?: string } & Omit<Partial<HelixFeatureDef>, 'reference'> & { reference?: PickInput } & { auto_hidden?: boolean } & FeatureInsertion)
  // Convert: the fixed face names the body; the rest is the seed. A bend-face
  // rip is cut by the start leaf; an edge along a bend is refused until edge
  // rips land.
  | ({
      type: 'add_sheet_metal_start'; featureId: string; label?: string
      fixed_face?: PickInput
    } & Omit<Partial<SheetMetalStartFeatureDef>, 'fixed_face'> & FeatureInsertion)
  | { type: 'set_sheet_metal_start_field'; featureId: string; field: string; value: unknown }
  // End sheet metal: the start it ends and whether the flat freezes at End or
  // is re-recognized on the final body when requested.
  | ({ type: 'add_sheet_metal_end'; featureId: string; label?: string; start?: string; flat?: SheetMetalEndFlat } & FeatureInsertion)
  | { type: 'set_sheet_metal_end_field'; featureId: string; field: string; value: unknown }
  // Edge flange: the picked outline edges carry selector aids too; the rest is
  // the flange spec. A later length or angle edit goes through the nested
  // setter, and the chip list has its own add/remove pair like fillet's.
  | ({
      type: 'add_sheet_edge_flange'; featureId: string; label?: string
      edges?: (string | SelectorRef)[]
    } & Omit<Partial<SheetEdgeFlangeFeatureDef>, 'edges'> & FeatureInsertion)
  | { type: 'set_sheet_edge_flange_field'; featureId: string; field: string; value: unknown }
  | { type: 'add_sheet_edge_flange_edge'; featureId: string; edgeQuery: string | SelectorRef }
  | { type: 'remove_sheet_edge_flange_edge'; featureId: string; index: number }
  // The view toggle is a top-level document field (never the kernel's), so it
  // has its own mutation rather than the nested setter.
  | { type: 'set_sheet_view'; featureId: string; view: SheetView }
  | { type: 'set_helix_field'; featureId: string; field: keyof HelixFeatureDef; value: unknown }
  // Exactly one of toIndex (an absolute log slot), before or after (a feature id
  // to land next to); the anchors spare a script from counting rows.
  | { type: 'reorder_features'; featureId: string; toIndex?: number; before?: string; after?: string }
  | { type: 'set_body_visibility'; bodyId: string; visible: boolean }
  | { type: 'reorder_pick_field'; featureId: string; field: string; fromIndex: number; toIndex: number }
  | { type: 'clear_pick_field'; featureId: string; field: string }
  | { type: 'set_feature_suppression'; featureId: string; suppressed: boolean }
  | { type: 'set_rollback'; position: number | null }
  // Reinterprets the stored numbers in the named unit; it does not convert them.
  | { type: 'set_length_unit'; unit: LengthUnit }
  | { type: 'edit_session'; featureId: string; description?: string }
  // Undo-only label carrier: the preview apply's entry doc is what undo
  // restores, and this type only names the composite change the label shows.
  | { type: 'preview_commit'; description: string }
  // User-invoked cleanup: removes dangling projected entities and superfluous
  // constraints flagged by the last solve. The payload is a per-feature plan
  // derived from solveResults at command time, so the handler stays pure.
  | { type: 'remove_dangling_content'; features: Record<string, { projections: string[]; constraints: string[] }> }
