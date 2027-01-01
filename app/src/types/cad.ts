// ─── Base Types ───

import type { DragMember } from './drag'
import type {
  BooleanFeatureDef,
  ChamferFeatureDef,
  CircularPatternDef,
  CurvePatternDef,
  ExtrudeDirection,
  ExtrudeFeatureDef,
  ExtrudeOperation,
  ExtrudeTermination,
  FilletFeatureDef,
  HelixFeatureDef,
  HoleFeatureDef,
  InstancePatternDef,
  LengthUnit,
  LinearAxis,
  LinearPatternDef,
  MirrorFeatureDef,
  MarkSpec,
  MoveFaceFeatureDef,
  NumberOrExpr,
  PartConstraint,
  PartEntityDef,
  PartFeature,
  PartFinish,
  PartStyleEntry,
  PatternSourceDef,
  PlaneDef,
  RevolveDirection,
  RevolveFeatureDef,
  SheetBendFeatureDef,
  SheetEdgeFlangeFeatureDef,
  SheetMetalEndResult,
  SheetMetalStartFeatureDef,
  SheetView,
  ShellDirection,
  ShellFeatureDef,
  ShellJoin,
  SplitFeatureDef,
  SplitKeep,
  SurfaceMarkFeatureDef,
  SweepFeatureDef,
  TransformFeatureDef,
  VariableFeatureDef,
  WrapFeatureDef,
  ThreadSpec,
} from './generated/part'

export type Point = [number, number]

// The store's activatable tool union. Select is NOT here: idle select is
// activeTool === null (the dispatchSketchClick fallback), so the union is
// exactly the registry key type minus null (see toolRegistry.ts ToolId).
// mirror/offset are forward-compat placeholders with no registered tool.
export type ActiveTool = 'dimension' | 'line' | 'rect' | 'center_rect' | 'circle' | 'arc' | 'ellipse' | 'spline' | 'fit_spline' | 'point' | 'ngon' | 'project' | 'drag' | 'split' | 'trim' | 'extend' | 'mirror' | 'offset' | null

// Which geometric space the current selection lives in.
export type SelectionDomain = 'sketch_2d' | 'body_3d' | 'plane_3d' | 'mixed'

// ─── Document Types ───
//
// The document surface is generated from the Rust `part-core` mirror. Every
// name the app already imports stays here, so the import path never moved; the
// generated file is the one definition. `types/partDocTypecheck.ts` holds the
// names and key sets to the generated types, and the schema/resource tests hold
// the wire shapes.

export type {
  AssemblyDoc,
  AssemblyFeature,
  Axis3,
  BooleanFeature,
  BooleanFeatureDef,
  ChamferFeature,
  ChamferFeatureDef,
  CircularPatternDef,
  CircularPatternFeature,
  CurvePatternDef,
  CurvePatternFeature,
  CurvatureKind,
  DeleteFaceFeature,
  DeleteFaceFeatureDef,
  DeletePartFeature,
  DeletePartFeatureDef,
  DerivePartDef,
  DerivePartFeature,
  ExtrudeDirection,
  ExtrudeFeature,
  ExtrudeFeatureDef,
  ExtrudeOperation,
  ExtrudeTermination,
  FeatureBase,
  FilletFeature,
  FilletFeatureDef,
  HelixDirection,
  HelixFeature,
  HelixFeatureDef,
  HelixHand,
  HelixMode,
  HelixRadiusMode,
  HoleFeature,
  HoleFeatureDef,
  HoleStyle,
  HoleTip,
  ImportStepFeature,
  InstancePatternDef,
  InstancePatternFeature,
  LengthUnit,
  LinearAxis,
  LinearDirectionMode,
  LinearPatternDef,
  LinearPatternFeature,
  MarkSpec,
  MateAnchorDescriptor,
  MateFeature,
  MateFeatureDef,
  MateKind,
  MateOffset,
  MateOffsetVec,
  MateRef,
  MateRefField,
  MirrorFeature,
  MirrorFeatureDef,
  MoveFaceFeature,
  MoveFaceFeatureDef,
  NumberOrExpr,
  OriginFeature,
  PartConstraint,
  PartDoc,
  PartEntityDef,
  PartFeature,
  PartFinish,
  PartInstance,
  PartStyleEntry,
  PatternSourceDef,
  PlaneDef,
  PlaneFeature,
  RevolveDirection,
  RevolveFeature,
  RevolveFeatureDef,
  SheetBendFeature,
  SheetBendFeatureDef,
  SheetBendFixedSide,
  SheetBendLinePosition,
  SheetEdgeFlangeFeature,
  SheetEdgeFlangeFeatureDef,
  SheetLengthRef,
  SheetMetalEndFeature,
  SheetMetalEndFeatureDef,
  SheetMetalEndResult,
  SheetMetalRipDef,
  SheetMetalStartFeature,
  SheetMetalStartFeatureDef,
  SheetView,
  ShellDirection,
  ShellFeature,
  ShellFeatureDef,
  ShellJoin,
  SketchFeature,
  SplitFeature,
  SplitFeatureDef,
  SplitKeep,
  SurfaceMarkFeature,
  SurfaceMarkFeatureDef,
  SurfaceMarkFeatureKind,
  SweepFeature,
  SweepFeatureDef,
  ThreadSpec,
  KnurlPattern,
  KnurlSpec,
  Transform3D,
  TransformFeature,
  TransformFeatureDef,
  TransformTranslationKind,
  VariableFeature,
  VariableFeatureDef,
  ViewBlock,
  WrapFeature,
  WrapFeatureDef,
} from './generated/part'

export type FeatureKind = PartFeature['kind']
export type Feature = PartFeature

// A query string referencing an entity or sub-element, e.g. "$line1" or "$arc1start".
// See docs/query.md for the full query syntax.
export type PartTarget = string

// The feature kinds that repeat a subject. Later kinds (a curve pattern, an
// instance pattern) join this list; every runtime check that used to spell the
// retired `pattern` kind reads it, so adding a kind is one line rather than a
// hunt through the kernel, the drive and the tree.
export const PATTERN_KINDS = ['linear_pattern', 'circular_pattern', 'curve_pattern', 'instance_pattern'] as const
export type PatternKind = (typeof PATTERN_KINDS)[number]

export function isPatternKind(kind: string | undefined): kind is PatternKind {
  return kind !== undefined && (PATTERN_KINDS as readonly string[]).includes(kind)
}

/** The payload bag a pattern feature stores its own fields in. The bag stays
 *  opaque here; the Rust reducers and the kernel leaves give its keys meaning. */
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

// The retired single `pattern` kind, kept only so the drive's one-release
// `add_pattern` alias can name the payload it accepts and the loader migration
// can name the row it rewrites (part-core/src/load/rungs.rs). Nothing authors it:
// the app writes `linear_pattern`, `circular_pattern`, `curve_pattern` or
// `instance_pattern`. It is not a document type any more, so it stays here.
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

/** One marked wall's run, in document length units: the shared part of every
 *  surface mark plus the mark itself (a thread or a knurl). A part can hold
 *  several sizes, and a copy keeps each face's own. */
export interface MarkSiteData {
  // Where the run starts, on the wall axis, and the direction it runs along.
  center: [number, number, number]
  axis: [number, number, number]
  // The wall's radius: the bore wall or the shaft's outside, the radius the
  // shading and the drawing's wall match ride on, not the thread's nominal.
  radius: number
  // The run length after any clamp or face extent.
  length: number
  // True on a shaft (material inside the cylinder), false in a bore.
  external: boolean
  // The UUIDs this site's wall face carries on its body: the one the feature
  // (or a copy of it) minted, or its split pieces where the wall crossed a gap.
  // The viewport shades the faces whose query carries one: identity, never a
  // geometry match. Empty when no piece of the wall survived.
  wall_uuids: string[]
  // The declared mark.
  mark: MarkSpec
  // A full-length mark reads its face's extent again after later features trim
  // it, so a chamfer added after the mark shortens the run.
  full_length?: boolean
}

/** One marked belly's shared site; kept as the name older callers import. */
export type ThreadSiteData = MarkSiteData

/** What a solve reports about surface marks: the walls this feature marked,
 *  copied, moved or split. A site replaces whatever an earlier feature said
 *  about the same wall face (`foldMarkSites`). */
export interface ThreadDisplayData {
  sites: MarkSiteData[]
  // Wall faces that keep their UUID but carry no mark any more: a part scaled
  // in place, whose bore fits no standard thread any more.
  dropped?: string[]
}

/** One picked face's detected side and proposed size, for the surface mark
 *  card. The diameter is millimetres; the proposal is the table entry nearest
 *  the face's diameter (by tap drill or nominal for a bore, by nominal for a
 *  shaft). */
export interface SurfaceMarkFaceReport {
  external: boolean
  diameter: number
  // The nearest thread size; absent for a knurl, which takes the face as its
  // finished diameter and proposes no second size.
  proposed?: ThreadSpec
}

/** What a surface mark's solve reports besides its thread sites. */
export interface SurfaceMarkReportData {
  faces: SurfaceMarkFaceReport[]
}


export interface FaceData {
  centroid: [number, number, number]
  normal: [number, number, number]
  // Exact B-rep face area from BRepGProp, present only on the render pass's
  // face_data (solidToMesh); absent on the mesh-free metadata pass and on
  // meshes built without area (STL, flat pattern). Consumers must treat
  // absence as unknown, never as zero.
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
  // Axial extent of a cylinder/cone/torus face along `surface_frame.axis`,
  // relative to `surface_frame.origin`, read from the B-rep face's own V range.
  // Absent on planes, spheres, freeform faces and on the metadata pass; an
  // axial anchor needs these and does not fall back to the frame origin.
  axial_lo?: number
  axial_hi?: number
  // Exact world bounds from the B-rep: the union of every boundary wire edge
  // plus the analytic sphere/torus interior extremes. Absent on the metadata
  // pass, on unmodelled surfaces and on a face whose bounds could not be
  // proven; select's `within` predicate refuses rather than falling back to
  // the render mesh.
  bounds?: { min: [number, number, number]; max: [number, number, number] }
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
  // The exact B-rep parameter-midpoint point. Published alongside `points`
  // because the render mesh replaces the display polyline but must not move
  // the representative point; absent on older results, where the middle sample
  // is the legacy fallback.
  midpoint?: [number, number, number]
  // The exact B-rep mid-curve tangent, a unit vector in the edge's
  // start-to-end direction. Published on both the render and metadata passes;
  // absent when the curve span or central difference degenerates.
  midTangent?: [number, number, number]
  // Exact world bounds of the edge from the B-rep curve evaluation, padded by
  // the spline tolerance. Absent when the adaptive subdivision hit its depth
  // cap; select's `bboxOf` then refuses rather than reading the polyline.
  bounds?: { min: [number, number, number]; max: [number, number, number] }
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
  // Indices into `vertices` of each edge's first and last vertex, aligned with
  // `edges` (solidToEdges's edge_vertices). Optional for results produced
  // before the index existed.
  edge_vertices?: [number, number][]
  // The construction UUID behind each `edge_queries` entry, in render order
  // (the edge sort), not the solid's canonical order. The sheet predicate maps
  // a candidate index through it.
  edge_uuids?: (string | null)[]
  // Per-edge creating feature, aligned with `edge_queries`; the wireframe hint
  // reads it and falls back to the query lineage when absent.
  edge_created_by?: string[]
  // Per-edge end tokens (kernel/occ/edgeEnds.ts), aligned with `edges`, for the
  // registrar. Absent when no edge has any.
  edge_ends?: string[][]
  vertices?: [number, number, number][]
  vertex_queries?: string[]
  // Indices into `edges` the viewport neither draws nor picks: a periodic
  // face's own seam (`BRep_Tool::IsClosed(edge, face)`). Kernel bookkeeping,
  // not authored geometry; naming, queries, select, measure and export are
  // untouched. Absent means "hide nothing" (an older cached result).
  hidden_edges?: number[]
  // Indices into `vertices` likewise: a vertex that ends no visible open edge
  // (the one vertex of a full circle, the ends of a seam, a sphere pole). A
  // cone's tip is excepted and stays visible, though only its seam ends there.
  hidden_vertices?: number[]
  // Assembly only: the child handle path inside a rigid sub-assembly whose
  // solved body this is (`child` or `child/grandchild`). Absent for a direct
  // part instance. A kernel measure finds the leaf part to rebuild by it.
  leaf_path?: string
  // Assembly only: the body's index in its leaf part's own body order (the
  // worker measure rebuild's partIndex), carried beside leaf_path; innermost
  // for a nested composite.
  leaf_body?: number
  // Assembly only: the part (body id) inside the leaf part document this body
  // came from.
  leaf_part_id?: string
  // The body colour a STEP import read from its file (`#rrggbb`, sRGB). The
  // write-back seeds a NEW part_style entry with it instead of the palette;
  // an existing entry is never changed (utils/core/partStyle.ts).
  import_color?: string
  // Assembly only: the look the instance's part document gives this body (its
  // bundle's PartMesh.look). The part editor reads part_style instead.
  display_look?: PartLook
}

/**
 * How one body looks: its part_style entry without the fields that only name,
 * hide or trace it. It travels from the part's bundle to the assembly viewport
 * as one object, so a new style property arrives there with no change on the
 * way.
 */
export type PartLook = Omit<PartStyleEntry, 'name' | 'visible' | 'created_by'>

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
  // The subset of `projection_errors` with no geometry to show: a held entity
  // that never had a position, or a face projection with no usable cast row.
  // The solve leaves them out of the geometry and the profile.
  projection_unpositioned?: string[]
  // The subset of `projection_unpositioned` the document shows never had
  // geometry: what a full solve's write-back removes once its source is gone.
  projection_empty?: string[]
  // The projection constraints whose source did not resolve this solve: the
  // write-back marks them `dormant`, so their geometry is free. Narrower than
  // `projection_errors`, which also carries non-resolution failures.
  projection_dormant?: string[]
  // Face projections: the derived members this solve. Kept here so the editor
  // renders them and the delete command can freeze them into entity rows.
  projection_members?: Record<string, ProjectionMemberReportData>
  // Authored constraints the solve could not use (a stale or foreign operand, an
  // unreadable one). Kept here so the editor can draw a removable tile for each
  // and the cleanup command can clear those the solve used no part of.
  dropped_constraints?: DroppedSketchConstraint[]
  // The elements lying on an equal one, in groups, for the cleanup command.
  duplicate_entities?: import('@/kernel/features/duplicateEntities').DuplicateEntity[][]
  plane?: { origin: [number, number, number]; x_axis: [number, number, number]; y_axis: [number, number, number]; normal: [number, number, number] }
  body_id?: string
  body_ids?: string[]  // every body the feature made; body_id is only the first
  value?: number  // a variable's solved value, rendered inline in the tree
  // The sheet deductions a solve reports for the form: Convert's recognized
  // thickness, and the bend radius a sheet feature actually used (Convert's
  // default or the flange's own). Copied at the worker seam in useSolver.
  thickness?: number
  bend_radius?: number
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
  // The solved curves the size rule rejects. The warning text names each one;
  // this list lets the status card count them without parsing the prose. Ids
  // and reasons stay for the machine surfaces (MCP, the tile marks).
  degenerate_entities?: { id: string; reason: string }[]
  // Informational text about geometry the solve did build (a blend's tangent
  // chain); it is not a failure and the tree shows no mark for it.
  solver_note?: string
  // A sheet recognition note (a named workaround inside a valid sheet). The
  // tree marks it yellow; `solver_note` carries the same note to the drive.
  sheet_note?: string
  mesh_warning?: string
  // Per-pick verdicts of a partial result, marked on the pick chips.
  unresolved_edges?: string[]
  failed_edges?: string[]
  unresolved_faces?: string[]
  failed_faces?: string[]
  handle?: FeatureHandleData  // editing handle for brep features (extrude/revolve/fillet/chamfer/move_face)
  handles?: FeatureHandleData[]  // multi-handle solve result (e.g. a linear pattern grid); single-handle leaves use handle
  // The resolved revolve axis the solve swept about. Derived from the axis
  // pick, never authored or written back to the document; the viewport guide
  // reads it while the editor is open.
  resolved_axis_origin?: number[]
  resolved_axis_direction?: number[]
  // A helix's derived quantities (the mode's computed pitch/turns/height/length
  // and the angle) plus the sampled curve the viewport draws.
  helix?: Record<string, number>
  curve?: EdgeDataSpline
  // The cosmetic threads this feature tapped, copied or moved.
  thread?: ThreadDisplayData
  // A surface mark's detected face side and proposal per picked face.
  surface_mark?: SurfaceMarkReportData
  // An edge flange's picked-edge start vertices under the panel outline rule,
  // drawn by the editor preview and dropped when the editor closes.
  edge_starts?: [number, number, number][]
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

/** Every operand a dimension constrains, in the forms hover lights: a whole
 *  entity as its id, a point operand as `entity:vertexKey`. `entity` stays the
 *  single pick and drag owner. */
export interface DimOperands {
  entities?: string[]
  points?: string[]
}

export interface DimLinearRender extends DimOperands {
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

export interface DimRadiusRender extends DimOperands {
  kind: 'dim_radius'
  p1: Point  // center
  p2: Point  // edge point
  value: number
  entity?: string
  // Label offset in sketch space relative to center (p1).
  pos?: Point
}

export interface DimDiameterRender extends DimOperands {
  kind: 'dim_diameter'
  p1: Point
  p2: Point
  value: number
  entity?: string
  // Label offset in sketch space relative to midpoint(p1, p2).
  pos?: Point
}

export interface DimAngleRender extends DimOperands {
  kind: 'dim_angle'
  // Line A start. Direction da = p2 − p1.
  p1: Point
  // Line A end.
  p2: Point
  // Line B start. Direction db = p4 − p3.
  p3: Point
  // Line B end.
  p4: Point
  // Theta, the angle the two direction vectors pin (the stored value with the
  // supplement conversion applied).
  value: number
  entity?: string
  // Label offset in sketch space relative to the shared vertex.
  pos?: Point
  // The authored wedge pair: set when the dimension was placed in a supplement
  // wedge and shows 180 - theta. Neither geometry nor `pos` re-derives it.
  supplement?: true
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
// (extrude distance, revolve angle, fillet radius, chamfer distance, pattern
// pitch or angle). Dragging the grab point by d world units along `direction`
// changes `field` by d / unit_scale; `anchor` is the grab point at the current
// `value`. A feature with more than one arrow publishes a `handles` list.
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
  /** The solve used some of the constraint's solver rows and ignored the
   *  others. It still holds geometry, so the cleanup does not offer it. A guard:
   *  no real solve is known to produce it, because the lowering drops a whole
   *  group for one member it cannot resolve. */
  partial?: true
}

export interface ProjectionMemberEntityData {
  id: string
  kind: string
  params: number[]
}

/** Face-projection membership as the solve reports it. The ids and params are
 *  solve facts, never document rows; the write-back installs the `members` map
 *  and the face's last good `cast` geometry. */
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
  // The subset of `projection_errors` with no geometry to show: a held entity
  // that never had a position, or a face projection with no usable cast row.
  // The solve leaves them out of the geometry and the profile.
  projection_unpositioned?: string[]
  // The subset of `projection_unpositioned` the document shows never had
  // geometry: what a full solve's write-back removes once its source is gone.
  projection_empty?: string[]
  // The projection constraints whose source did not resolve this solve: the
  // write-back marks them `dormant`, so their geometry is free. Narrower than
  // `projection_errors`, which also carries non-resolution failures.
  projection_dormant?: string[]
  // Face projections: the derived members this solve. Kept here so the editor
  // renders them and the delete command can freeze them into entity rows.
  projection_members?: Record<string, ProjectionMemberReportData>
  // Authored constraints the solve could not use (a stale or foreign operand, an
  // unreadable one). Kept here so the editor can draw a removable tile for each
  // and the cleanup command can clear those the solve used no part of.
  dropped_constraints?: DroppedSketchConstraint[]
  // The elements lying on an equal one, in groups, for the cleanup command.
  duplicate_entities?: import('@/kernel/features/duplicateEntities').DuplicateEntity[][]
  plane?: { origin: [number, number, number]; x_axis: [number, number, number]; y_axis: [number, number, number]; normal: [number, number, number] }
  body_id?: string
  body_ids?: string[]  // every body the feature made; body_id is only the first
  value?: number  // a variable's solved value, rendered inline in the tree
  // The sheet deductions a solve reports for the form: Convert's recognized
  // thickness, and the bend radius a sheet feature actually used (Convert's
  // default or the flange's own). Copied at the worker seam in useSolver.
  thickness?: number
  bend_radius?: number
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
  // The solved curves the size rule rejects. The warning text names each one;
  // this list lets the status card count them without parsing the prose. Ids
  // and reasons stay for the machine surfaces (MCP, the tile marks).
  degenerate_entities?: { id: string; reason: string }[]
  // Informational text about geometry the solve did build (a blend's tangent
  // chain); it is not a failure and the tree shows no mark for it.
  solver_note?: string
  // A sheet recognition note (a named workaround inside a valid sheet). The
  // tree marks it yellow; `solver_note` carries the same note to the drive.
  sheet_note?: string
  mesh_warning?: string
  // Per-pick verdicts of a partial result, marked on the pick chips.
  unresolved_edges?: string[]
  failed_edges?: string[]
  unresolved_faces?: string[]
  failed_faces?: string[]
  handle?: FeatureHandleData  // editing handle for brep features (extrude/revolve/fillet/chamfer/move_face)
  handles?: FeatureHandleData[]  // multi-handle solve result (e.g. a linear pattern grid); single-handle leaves use handle
  // The resolved revolve axis the solve swept about. Derived from the axis
  // pick, never authored or written back to the document; the viewport guide
  // reads it while the editor is open.
  resolved_axis_origin?: number[]
  resolved_axis_direction?: number[]
  // A helix's derived quantities (the mode's computed pitch/turns/height/length
  // and the angle) plus the sampled curve the viewport draws.
  helix?: Record<string, number>
  curve?: EdgeDataSpline
  // The cosmetic threads this feature tapped, copied or moved.
  thread?: ThreadDisplayData
  // A surface mark's detected face side and proposal per picked face.
  surface_mark?: SurfaceMarkReportData
  // An edge flange's picked-edge start vertices under the panel outline rule,
  // drawn by the editor preview and dropped when the editor closes.
  edge_starts?: [number, number, number][]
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

/** An element of a sketch that lies on an equal one: it goes and `keep` takes
 *  over its constraints. `turn` is how far it is turned against the kept one, in
 *  quarter turns (2 for the opposite direction). */
export interface DuplicateElement {
  remove: string
  keep: string
  turn: import('@/kernel/features/duplicateEntities').QuarterTurns
}

/** What one sketch loses to a cleanup. `empty` names the projections the solver
 *  write-back found to be gone and without geometry; the reducer removes those
 *  without asking the document again. */
export interface DanglingContentPlan {
  projections: string[]
  constraints: string[]
  empty?: string[]
  duplicates?: DuplicateElement[]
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
  | { type: 'add_constraint'; featureId: string; kind: string; targets: string[]; value?: number | string; pos?: Point; sign?: number; linear_axis?: LinearAxis; id?: string; driven?: true; hold?: true; name?: string }
  | { type: 'set_constraint_value'; featureId: string; constraintId: string; value: number | string; rescale_about?: [number, number] }
  // Toggle a dimension between a driver and a reference measurement. The
  // optional value is the current measurement the toggle writes when it makes
  // the dimension driving again, so the sketch does not jump.
  | { type: 'set_constraint_driven'; featureId: string; constraintId: string; driven: boolean; value?: number }
  // Set a dimension's expression name, or clear it with null; a rename rewrites
  // referencing expressions in the same mutation.
  | { type: 'set_constraint_name'; featureId: string; constraintId: string; name: string | null }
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
  | { type: 'add_entity'; featureId: string; kind: string; params: number[]; entityId?: string; dimensions?: boolean; construction?: boolean; tangents?: [Point | null, Point | null]; tangentScale?: boolean }
  // The optional `layers` filter names the layers to import; absent imports
  // every layer. The filter runs first, so an entity on an unpicked layer
  // (even one that would refuse the file) is never classified. `group: false`
  // skips the Group constraint the import otherwise authors over its rows.
  | { type: 'import_dxf'; featureId: string; content?: string; file?: string; layers?: string[]; group?: boolean }
  // Lettering expanded once into authored line/spline outlines; no text kind
  // is stored. origin/size/angle/align place the run (utils/geometry/textExpand.ts).
  | { type: 'add_text'; featureId: string; text: string; origin?: Point; size?: number; angle?: number; align?: 'left' | 'center' | 'right' }
  | { type: 'add_entity_with_constraint'; featureId: string; kind: string; params: number[]; vertexKey: string; snapVertexId?: string; snapEntityRef?: string; constraintKind: string; entityId?: string; construction?: boolean; tangents?: [Point | null, Point | null]; tangentScale?: boolean }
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
  | { type: 'add_rect'; featureId: string; p0: Point; p1: Point; p0Ref?: string | null; p1Ref?: string | null; entityIds?: string[]; dimensions?: boolean; construction?: boolean }
  | { type: 'add_center_rect'; featureId: string; center: Point; corner: Point; centerRef?: string | null; cornerRef?: string | null; entityIds?: string[]; dimensions?: boolean; construction?: boolean }
  | { type: 'add_ngon'; featureId: string; center: Point; corner: Point; sides: number; centerRef?: string | null; cornerRef?: string | null; entityIds?: string[]; dimensions?: boolean; construction?: boolean }
  // The app's arc tool emits this too. The argument order is CadQuery's
  // threePointArc(start, through, end); the tool's click order is start, end,
  // bulge, so its bulge click is `through`. The through point picks which side
  // of the chord the stored CCW arc takes.
  | { type: 'add_three_point_arc'; featureId: string; start: Point; through: Point; end: Point; startRef?: string | null; endRef?: string | null; entityId?: string; construction?: boolean }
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
  // Derive a workspace part: the source is a document id, copied once at the
  // host origin. `set_derive_source` relinks one feature.
  | ({ type: 'add_derive_part'; featureId: string; label?: string; source: string } & FeatureInsertion)
  | { type: 'set_derive_source'; featureId: string; source: string }
  // One release only: the drive translates a legacy `add_pattern` payload
  // through the loader's own split (part-core/src/load/rungs.rs) and replies with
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
  | { type: 'add_hole_location'; featureId: string; locationQuery: string }
  | { type: 'remove_hole_location'; featureId: string; index: number }
  | ({
      type: 'add_surface_mark'; featureId: string; label?: string
    } & Omit<Partial<SurfaceMarkFeatureDef>, 'faces'> & { faces?: (string | SelectorRef)[] } & FeatureInsertion)
  | { type: 'set_surface_mark_field'; featureId: string; field: keyof SurfaceMarkFeatureDef; value: unknown }
  | { type: 'add_surface_mark_face'; featureId: string; faceQuery: string | SelectorRef }
  | { type: 'remove_surface_mark_face'; featureId: string; index: number }
  | ({ type: 'add_transform'; featureId: string; label?: string } & Omit<Partial<TransformFeatureDef>, 'rotation_axis' | 'translation_from' | 'translation_to' | 'direction_query' | 'scale_center_from'> & {
    rotation_axis?: PickInput
    translation_from?: PickInput
    translation_to?: PickInput
    direction_query?: PickInput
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
  | { type: 'set_part_finish'; bodyId: string; finish: PartFinish | null }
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
  // End sheet metal: the start it ends and the B-rep the part continues with
  // (bent keeps the folded body; flat installs the flat solid).
  | ({ type: 'add_sheet_metal_end'; featureId: string; label?: string; start?: string; result?: SheetMetalEndResult } & FeatureInsertion)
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
  // Sheet bend: one straight sketch line across a panel, bent by a deflection
  // angle with the chosen side fixed.
  | ({
      type: 'add_sheet_bend'; featureId: string; label?: string
      line?: PickInput
    } & Omit<Partial<SheetBendFeatureDef>, 'line'> & FeatureInsertion)
  | { type: 'set_sheet_bend_field'; featureId: string; field: string; value: unknown }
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
  // One viewer option stored in the document's `view` block. The reducer owns
  // the key and value vocabulary; `utils/viewOptions.ts` types the UI side.
  | { type: 'set_view_option'; key: string; value: unknown }
  | { type: 'edit_session'; featureId: string; description?: string }
  // Undo-only label carrier: the preview apply's entry doc is what undo
  // restores, and this type only names the composite change the label shows.
  | { type: 'preview_commit'; description: string }
  // User-invoked cleanup: removes dangling projected entities and superfluous
  // constraints flagged by the last solve, and merges the elements lying on
  // each other. The payload is a per-feature plan
  // derived from solveResults at command time, so the handler stays pure.
  | { type: 'remove_dangling_content'; features: Record<string, DanglingContentPlan> }
