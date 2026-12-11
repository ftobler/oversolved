// The TS mirror of the sheet-core model. The wire types are decoded, never
// hand-built; the UUID-keyed model is what the kernel and the MCP surface read.
//
// `SheetModel` carries UUIDs, not canonical indices, so it survives the body and
// every face query keeps working. `recognizeBody` converts a decoded wire model
// by looking each index up in the body's `face_uuids`.

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]

export interface Rigid3 {
  // Row major world-to-flat rotation.
  rot: number[]
  trans: Vec3
}

export type Surface =
  | { kind: 'plane'; origin: Vec3; normal: Vec3; xdir: Vec3 }
  | { kind: 'cylinder'; origin: Vec3; axis: Vec3; radius: number; fitted: boolean }
  | { kind: 'cone'; origin: Vec3; axis: Vec3; radius: number; semi_angle: number }
  | { kind: 'sphere'; origin: Vec3; radius: number }
  | { kind: 'torus'; origin: Vec3; axis: Vec3; radius: number; minor_radius: number }
  | { kind: 'other'; geom_type: number }

export type WireCurve =
  | { kind: 'line'; p0: Vec3; p1: Vec3 }
  | { kind: 'circle'; centre: Vec3; axis: Vec3; radius: number; p0: Vec3; p1: Vec3; sweep: number }
  | { kind: 'sampled'; points: Vec3[]; closed: boolean }

export interface LoopEdge {
  edge: number
  reversed: boolean
}

export interface FaceFacts {
  surface: Surface
  // +1 when the outward normal is the surface's natural normal, -1 when
  // flipped (TopAbs_REVERSED). On a cylinder +1 is the convex outer skin.
  outward_sign: number
  area: number
  loops: LoopEdge[][]
}

export interface EdgeFacts {
  curve: WireCurve
  faces: number[]
}

export type Relief =
  | { kind: 'none' }
  | { kind: 'round'; d: number }
  | { kind: 'square'; w: number }

export interface RipSeed {
  wall_faces: string[]
  gap: number
  relief: Relief
}

export interface BendKSeed {
  bend_id: string
  k: number
}

export interface PreviousElement {
  id: string
  faces: string[]
}

export interface PreviousIdMap {
  panels: PreviousElement[]
  bends: PreviousElement[]
}

export interface SheetSeed {
  fixed_face: string | null
  k: number
  thickness: number | null
  default_radius: number | null
  rips: RipSeed[]
  bend_k: BendKSeed[]
  previous: PreviousIdMap
}

export interface SheetFacts {
  faces: FaceFacts[]
  edges: EdgeFacts[]
  uuids: (string | null)[]
  edge_uuids: (string | null)[]
  parent_uuid: (string | null)[]
  shape_tol: number
  imported: boolean
  seed: SheetSeed
}

export type WireFlatCurve =
  | { kind: 'line'; a: Vec2; b: Vec2; source_edge: number | null }
  | {
      kind: 'arc'
      centre: Vec2
      radius: number
      start_angle: number
      end_angle: number
      ccw: boolean
      source_edge: number | null
    }
  | { kind: 'spline'; poles: Vec2[]; knots: number[]; source_edge: number | null }

export type WireFlatLoop = WireFlatCurve[]

/** The UUID-keyed flat curve the TS model carries: K5 names every edge. */
export type FlatCurve =
  | { kind: 'line'; a: Vec2; b: Vec2; source_edge: string | null }
  | {
      kind: 'arc'
      centre: Vec2
      radius: number
      start_angle: number
      end_angle: number
      ccw: boolean
      source_edge: string | null
    }
  | { kind: 'spline'; poles: Vec2[]; knots: number[]; source_edge: string | null }

export type FlatLoop = FlatCurve[]

export type BendKind = 'cylindrical' | 'conical' | 'sharp'
export type HemKind = 'open' | 'closed' | 'teardrop'
export type FormKind = 'closed' | 'lanced'
export type BendDirection = 'up' | 'down'
export type Node = { kind: 'panel'; index: number } | { kind: 'bend'; index: number }

export interface Line3 {
  origin: Vec3
  dir: Vec3
}

export interface Line2 {
  a: Vec2
  b: Vec2
}

export interface Panel {
  id: string | null
  a_faces: number[]
  b_faces: number[]
  origin: Vec3
  normal: Vec3
  loops: FlatLoop[]
  to_flat: Rigid3
}

export interface Bend {
  id: string | null
  kind: BendKind
  from: Node
  to: Node
  axis: Line3
  inner_radius: number
  bend_angle: number
  direction: BendDirection
  k: number
  allowance: number
  inner_faces: number[]
  outer_faces: number[]
  zone: [Line2, Line2]
  centre: Line2
  reliefs: [Relief, Relief]
}

export interface Rip {
  id: string
  // The cut's surviving wall faces: the rip's identity once its target edge is
  // gone (the seed names the rip the same way).
  wall_faces: number[]
  edges: number[]
  gap: number
  owner: Node
  corner: Relief
}

export interface Form {
  id: string | null
  kind: FormKind
  panel: number
  faces: number[]
  footprint: FlatLoop
  centre: Vec2
}

export interface SheetModel {
  thickness: number
  k_factor: number
  default_radius: number
  fixed_panel: number
  panels: Panel[]
  bends: Bend[]
  rips: Rip[]
  forms: Form[]
  tolerance: number
}

export type BendLineKind = 'zone_start' | 'zone_end' | 'centre'

export interface FlatBendLine {
  bend: number
  kind: BendLineKind
  a: Vec2
  b: Vec2
}

export interface FlatForm {
  form: number
  footprint: FlatLoop
  centre: Vec2
}

export interface BendTableRow {
  bend: number
  angle_deg: number
  inner_radius: number
  direction: BendDirection
  k: number
  ba: number
  bend_deduction: number | null
  outer_setback: number | null
}

export interface FlatPattern {
  outer: FlatLoop
  holes: FlatLoop[]
  bend_lines: FlatBendLine[]
  forms: FlatForm[]
  bend_table: BendTableRow[]
  fixed_frame: Rigid3
  area: number
  bbox: [Vec2, Vec2]
  min_web: number
}

export type FaceRole = 'a_skin' | 'b_skin' | 'side' | 'hole_wall' | 'form'
export type EdgeRole = 'outline_a' | 'outline_b' | 'tangent' | 'thickness' | 'hole_a' | 'hole_b'

export interface FaceRoleRow {
  face: number
  role: FaceRole
  panel: number | null
  bend: number | null
}

export interface EdgeRoleRow {
  edge: number
  role: EdgeRole
  panel: number | null
  bend: number | null
}

export interface RoleTables {
  face_roles: FaceRoleRow[]
  edge_roles: EdgeRoleRow[]
}

export type NoteCode =
  | 'cylinder_fit'
  | 'post_form_hole'
  | 'countersink'
  | 'form_inside_panel'
  | 'unnamed_element'
  | 'min_web'
  | 'pre_existing_gap'
  | 'hole_straddles_bend'

export type RefusalCode =
  | 'thickness_mismatch'
  | 'not_constant_thickness'
  | 'radius_mismatch'
  | 'skin_edge_break'
  | 'non_normal_side'
  | 'form_touches_bend'
  | 'lanced_form'
  | 'rolled_surface'
  | 'closed_loop'
  | 'unsupported_corner_patch'
  | 'flat_overlap'
  | 'unsupported_surface'
  | 'kinked_bend'
  | 'insert_bends'
  | 'freeform_bend_with_holes'
  | 'unsupported_bend_kind'
  | 'closed_hem'
  | 'fixed_face_not_found'
  | 'unnamed_fixed_face'
  | 'disconnected_sheet'
  | 'no_panel'
  | 'chain_break'

export const REFUSAL_CODES: readonly RefusalCode[] = [
  'thickness_mismatch',
  'not_constant_thickness',
  'radius_mismatch',
  'skin_edge_break',
  'non_normal_side',
  'form_touches_bend',
  'lanced_form',
  'rolled_surface',
  'closed_loop',
  'unsupported_corner_patch',
  'flat_overlap',
  'unsupported_surface',
  'kinked_bend',
  'insert_bends',
  'freeform_bend_with_holes',
  'unsupported_bend_kind',
  'closed_hem',
  'fixed_face_not_found',
  'unnamed_fixed_face',
  'disconnected_sheet',
  'no_panel',
  'chain_break',
] as const

export const NOTE_CODES: readonly NoteCode[] = [
  'cylinder_fit',
  'post_form_hole',
  'countersink',
  'form_inside_panel',
  'unnamed_element',
  'min_web',
  'pre_existing_gap',
  'hole_straddles_bend',
] as const

export interface SheetNote {
  code: NoteCode
  faces: number[]
  edges: number[]
}

export interface SheetRefusal {
  code: RefusalCode
  faces: number[]
  edges: number[]
  measured: number | null
  expected: number | null
  hints: Vec3[]
}

export type WirePanel = Omit<Panel, 'loops'> & { loops: WireFlatLoop[] }

export type WireForm = Omit<Form, 'faces' | 'footprint'> & { faces: number[]; footprint: WireFlatLoop }

export interface WireModel extends Omit<SheetModel, 'panels' | 'forms'> {
  panels: WirePanel[]
  forms: WireForm[]
}

export interface WireFlatPattern extends Omit<FlatPattern, 'outer' | 'holes' | 'forms'> {
  outer: WireFlatLoop
  holes: WireFlatLoop[]
  forms: { form: number; footprint: WireFlatLoop; centre: Vec2 }[]
}

/** A decoded Ok reply, still in canonical index space. */
export interface SheetWireResult {
  ok: true
  model: WireModel
  flat: WireFlatPattern
  notes: SheetNote[]
  roles: RoleTables
}

export interface SheetWireRefusal {
  ok: false
  refusal: SheetRefusal
}

export type SheetWireReply = SheetWireResult | SheetWireRefusal

/**
 * The UUID-keyed model the kernel and MCP read. Ids are optional because a
 * face set can be unnamed; indices are replaced by face and edge UUIDs.
 */
export interface SheetModelByUuid extends Omit<SheetModel, 'panels' | 'bends' | 'forms' | 'rips'> {
  panels: (Omit<Panel, 'a_faces' | 'b_faces'> & { a_faces: (string | null)[]; b_faces: (string | null)[] })[]
  bends: (Omit<Bend, 'inner_faces' | 'outer_faces'> & {
    inner_faces: (string | null)[]
    outer_faces: (string | null)[]
  })[]
  rips: (Omit<Rip, 'edges' | 'wall_faces'> & {
    edges: (string | null)[]
    wall_faces: (string | null)[]
  })[]
  forms: (Omit<Form, 'faces'> & { faces: (string | null)[] })[]
}

export interface SheetRecognition {
  ok: true
  model: SheetModelByUuid
  flat: FlatPattern
  notes: SheetNote[]
  roles: { face_roles: (Omit<FaceRoleRow, 'face'> & { face: string | null })[]; edge_roles: (Omit<EdgeRoleRow, 'edge'> & { edge: string | null })[] }
  // Canonical index -> UUID, for a caller that already holds one.
  face_uuids: (string | null)[]
  edge_uuids: (string | null)[]
}

export interface SheetRecognitionRefusal {
  ok: false
  refusal: SheetRefusal
  // The body's canonical index -> UUID lists, so the MCP can turn the
  // refusal's element indices into query strings (K6).
  face_uuids?: (string | null)[]
  edge_uuids?: (string | null)[]
}
