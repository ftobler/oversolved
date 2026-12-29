// The feature-definition family's TypeScript adapters.
//
// Every feature-definition reducer (the adds, the field setters and the pick
// list toggles of extrude, revolve, sweep, wrap, fillet, chamfer, shell, move
// and delete face, boolean, the patterns, delete part, hole, transform, mirror,
// split, variable, helix, import and sheet metal) is the Rust reducer in
// `part-core/src/mutations/defs.rs` now. This file keeps the positional
// signatures the UI and the existing reducer suites call, each one building
// the mutation and forwarding it to `applyPortedMutation`; no mutation logic
// lives here.

import type {
  PartDoc, Mutation, NumberOrExpr, ExtrudeFeatureDef, RevolveFeatureDef, SweepFeatureDef,
  WrapFeatureDef, FilletFeatureDef, ChamferFeatureDef, ShellFeatureDef, ShellDirection, ShellJoin,
  MoveFaceFeatureDef, BooleanFeatureDef, LinearPatternDef, CircularPatternDef, CurvePatternDef,
  InstancePatternDef, LegacyPatternDef, HoleFeatureDef, SurfaceMarkFeatureDef, TransformFeatureDef, MirrorFeatureDef,
  SplitFeatureDef, SplitKeep, VariableFeatureDef, HelixFeatureDef, SheetMetalStartFeatureDef,
  SheetEdgeFlangeFeatureDef, SheetBendFeatureDef, SheetMetalEndFeatureDef, SheetView,
} from '@/types/cad'
import { applyPortedMutation } from '@/session/partMutationBridge'

/** The distance a fresh blind extrude starts with. Shared with the editor
 *  schema so leaving through_all cannot show one number and store another; the
 *  Rust reducer seeds the same value. */
export const DEFAULT_EXTRUDE_DISTANCE = 10

/** The height a wrap starts with when the add does not name one. */
export const DEFAULT_WRAP_HEIGHT = 1

// The adapters take the loose shapes the old appliers took (a partial
// definition, a field name and an unknown value), so the mutation literal is
// widened once here rather than at every call.
function apply(doc: PartDoc, mutation: Record<string, unknown>): void {
  applyPortedMutation(doc, mutation as unknown as Mutation)
}

// ─── extrude ───

export function applyAddExtrude(
  doc: PartDoc,
  featureId: string,
  label: string | undefined,
  sketchQuery: string,
  distance: number | undefined,
  inline: Pick<ExtrudeFeatureDef, 'direction' | 'operation' | 'merge_target' | 'taper' | 'twist'> & {
    termination?: ExtrudeFeatureDef['termination'] | null | ''
    up_to?: string | null
    up_to_offset?: ExtrudeFeatureDef['up_to_offset'] | null
    up_to_start?: ExtrudeFeatureDef['up_to_start'] | null
  } = {},
): void {
  apply(doc, { type: 'add_extrude', featureId, label, sketchQuery, distance, ...inline })
}

export function applySetExtrudeField(doc: PartDoc, featureId: string, field: keyof ExtrudeFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_extrude_field', featureId, field, value })
}

export function applyAddExtrudeProfile(doc: PartDoc, featureId: string, sketchQuery: string): void {
  apply(doc, { type: 'add_extrude_profile', featureId, sketchQuery })
}

export function applyRemoveExtrudeProfile(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_extrude_profile', featureId, index })
}

// ─── revolve, wrap, sweep ───

export function applyAddRevolve(
  doc: PartDoc,
  featureId: string,
  label: string | undefined,
  sketchQuery: string,
  angle: number,
  axis?: string,
  inline: Partial<RevolveFeatureDef> = {},
): void {
  apply(doc, { type: 'add_revolve', featureId, label, sketchQuery, angle, axis, ...inline })
}

export function applySetRevolveField(doc: PartDoc, featureId: string, field: keyof RevolveFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_revolve_field', featureId, field, value })
}

export function applyAddRevolveProfile(doc: PartDoc, featureId: string, sketchQuery: string): void {
  apply(doc, { type: 'add_revolve_profile', featureId, sketchQuery })
}

export function applyRemoveRevolveProfile(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_revolve_profile', featureId, index })
}

export function applyAddWrap(
  doc: PartDoc,
  featureId: string,
  label: string | undefined,
  sketchQuery: string,
  inline: Partial<WrapFeatureDef> = {},
): void {
  apply(doc, { type: 'add_wrap', featureId, label, sketchQuery, ...inline })
}

export function applySetWrapField(doc: PartDoc, featureId: string, field: keyof WrapFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_wrap_field', featureId, field, value })
}

export function applyAddSweep(
  doc: PartDoc,
  featureId: string,
  label: string | undefined,
  sketchQuery: string,
  pathQuery: string,
  inline: Partial<SweepFeatureDef> = {},
): void {
  apply(doc, { type: 'add_sweep', featureId, label, sketchQuery, pathQuery, ...inline })
}

export function applySetSweepField(doc: PartDoc, featureId: string, field: keyof SweepFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_sweep_field', featureId, field, value })
}

export function applyAddSweepProfile(doc: PartDoc, featureId: string, sketchQuery: string): void {
  apply(doc, { type: 'add_sweep_profile', featureId, sketchQuery })
}

export function applyRemoveSweepProfile(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_sweep_profile', featureId, index })
}

export function applyAddSweepPath(doc: PartDoc, featureId: string, pathQuery: string): void {
  apply(doc, { type: 'add_sweep_path', featureId, pathQuery })
}

export function applyRemoveSweepPath(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_sweep_path', featureId, index })
}

// ─── import ───

export function applyAddImportStep(
  doc: PartDoc,
  featureId: string,
  fileId: string,
  label?: string,
  scale?: NumberOrExpr,
): void {
  apply(doc, { type: 'add_import_step', featureId, fileId, label, scale })
}

// ─── fillet, chamfer ───

export function applyAddFillet(
  doc: PartDoc,
  featureId: string,
  label?: string,
  edges?: string[],
  radius?: NumberOrExpr,
): void {
  apply(doc, { type: 'add_fillet', featureId, label, edges, radius })
}

export function applyAddChamfer(
  doc: PartDoc,
  featureId: string,
  label?: string,
  edges?: string[],
  distance?: NumberOrExpr,
  kind?: ChamferFeatureDef['kind'],
  distance2?: NumberOrExpr,
  angle?: NumberOrExpr,
  reverse?: boolean,
): void {
  apply(doc, { type: 'add_chamfer', featureId, label, edges, distance, kind, distance2, angle, reverse })
}

export function applySetFilletField(doc: PartDoc, featureId: string, field: keyof FilletFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_fillet_field', featureId, field, value })
}

export function applySetChamferField(doc: PartDoc, featureId: string, field: keyof ChamferFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_chamfer_field', featureId, field, value })
}

export function applyAddFilletEdge(doc: PartDoc, featureId: string, edgeQuery: string): void {
  apply(doc, { type: 'add_fillet_edge', featureId, edgeQuery })
}

export function applyRemoveFilletEdge(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_fillet_edge', featureId, index })
}

export function applyAddChamferEdge(doc: PartDoc, featureId: string, edgeQuery: string): void {
  apply(doc, { type: 'add_chamfer_edge', featureId, edgeQuery })
}

export function applyRemoveChamferEdge(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_chamfer_edge', featureId, index })
}

// ─── shell, move face, delete face ───

export function applyAddShell(
  doc: PartDoc,
  featureId: string,
  label?: string,
  faces?: string[],
  thickness?: NumberOrExpr,
  direction?: ShellDirection,
  join?: ShellJoin,
): void {
  apply(doc, { type: 'add_shell', featureId, label, faces, thickness, direction, join })
}

export function applySetShellField(doc: PartDoc, featureId: string, field: keyof ShellFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_shell_field', featureId, field, value })
}

export function applyAddShellFace(doc: PartDoc, featureId: string, faceQuery: string): void {
  apply(doc, { type: 'add_shell_face', featureId, faceQuery })
}

export function applyRemoveShellFace(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_shell_face', featureId, index })
}

export function applyAddMoveFace(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<MoveFaceFeatureDef> = {},
): void {
  apply(doc, { type: 'add_move_face', featureId, label, ...inline })
}

export function applySetMoveFaceField(doc: PartDoc, featureId: string, field: keyof MoveFaceFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_move_face_field', featureId, field, value })
}

export function applyAddMoveFaceRef(doc: PartDoc, featureId: string, faceQuery: string): void {
  apply(doc, { type: 'add_move_face_ref', featureId, faceQuery })
}

export function applyRemoveMoveFaceRef(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_move_face_ref', featureId, index })
}

export function applyAddDeleteFace(doc: PartDoc, featureId: string, label?: string, faces: string[] = []): void {
  apply(doc, { type: 'add_delete_face', featureId, label, faces })
}

export function applyAddDeleteFaceRef(doc: PartDoc, featureId: string, faceQuery: string): void {
  apply(doc, { type: 'add_delete_face_ref', featureId, faceQuery })
}

export function applyRemoveDeleteFaceRef(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_delete_face_ref', featureId, index })
}

// ─── boolean ───

export function applyAddBoolean(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<BooleanFeatureDef> = {},
): void {
  apply(doc, { type: 'add_boolean', featureId, label, ...inline })
}

export function applySetBooleanField(doc: PartDoc, featureId: string, field: keyof BooleanFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_boolean_field', featureId, field, value })
}

export function applyAddBooleanTool(doc: PartDoc, featureId: string, tool: string): void {
  apply(doc, { type: 'add_boolean_tool', featureId, tool })
}

export function applyRemoveBooleanTool(doc: PartDoc, featureId: string, tool: string): void {
  apply(doc, { type: 'remove_boolean_tool', featureId, tool })
}

// ─── patterns ───

export function applyAddLinearPattern(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<LinearPatternDef> = {},
): void {
  apply(doc, { type: 'add_linear_pattern', featureId, label, ...inline })
}

export function applySetLinearPatternField(doc: PartDoc, featureId: string, field: keyof LinearPatternDef, value: unknown): void {
  apply(doc, { type: 'set_linear_pattern_field', featureId, field, value })
}

export function applyAddCircularPattern(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<CircularPatternDef> = {},
): void {
  apply(doc, { type: 'add_circular_pattern', featureId, label, ...inline })
}

export function applySetCircularPatternField(doc: PartDoc, featureId: string, field: keyof CircularPatternDef, value: unknown): void {
  apply(doc, { type: 'set_circular_pattern_field', featureId, field, value })
}

export function applyAddCurvePattern(
  doc: PartDoc,
  featureId: string,
  label?: string,
  pathQuery = '',
  inline: Partial<CurvePatternDef> = {},
): void {
  apply(doc, { type: 'add_curve_pattern', featureId, label, pathQuery, ...inline })
}

export function applySetCurvePatternField(doc: PartDoc, featureId: string, field: keyof CurvePatternDef, value: unknown): void {
  apply(doc, { type: 'set_curve_pattern_field', featureId, field, value })
}

export function applyAddCurvePatternPath(doc: PartDoc, featureId: string, pathQuery: string): void {
  apply(doc, { type: 'add_curve_pattern_path', featureId, pathQuery })
}

export function applyRemoveCurvePatternPath(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_curve_pattern_path', featureId, index })
}

export function applyAddInstancePattern(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<InstancePatternDef> = {},
): void {
  apply(doc, { type: 'add_instance_pattern', featureId, label, ...inline })
}

export function applySetInstancePatternField(doc: PartDoc, featureId: string, field: keyof InstancePatternDef, value: unknown): void {
  apply(doc, { type: 'set_instance_pattern_field', featureId, field, value })
}

export function applyAddInstancePatternTarget(doc: PartDoc, featureId: string, targetQuery: string): void {
  apply(doc, { type: 'add_instance_pattern_target', featureId, targetQuery })
}

export function applyRemoveInstancePatternTarget(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_instance_pattern_target', featureId, index })
}

/** The one-release `add_pattern` alias; the reducer runs the loader's own
 *  split, so the aliased row is the one a migrated file loads as. */
export function applyAddPattern(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<LegacyPatternDef> = {},
): void {
  apply(doc, { type: 'add_pattern', featureId, label, ...inline })
}

export function applyAddPatternSource(doc: PartDoc, featureId: string, sourceFeature: string): void {
  apply(doc, { type: 'add_pattern_source', featureId, sourceFeature })
}

export function applyRemovePatternSource(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_pattern_source', featureId, index })
}

// ─── delete part, hole, transform ───

export function applyAddDeletePart(doc: PartDoc, featureId: string, parts: string[] = [], label?: string): void {
  apply(doc, { type: 'add_delete_body', featureId, label, bodies: parts })
}

export function applyAddDeletePartRef(doc: PartDoc, featureId: string, partQuery: string): void {
  apply(doc, { type: 'add_delete_body_ref', featureId, bodyQuery: partQuery })
}

export function applyRemoveDeletePartRef(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_delete_body_ref', featureId, index })
}

export function applyAddHole(
  doc: PartDoc,
  featureId: string,
  label?: string,
  fields: Partial<HoleFeatureDef> = {},
): void {
  apply(doc, { type: 'add_hole', featureId, label, ...fields })
}

export function applySetHoleField(doc: PartDoc, featureId: string, field: keyof HoleFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_hole_field', featureId, field, value })
}

export function applySetHoleSketch(doc: PartDoc, featureId: string, sketch: string): void {
  apply(doc, { type: 'set_hole_field', featureId, field: 'sketch', value: sketch })
}

export function applyAddHoleLocation(doc: PartDoc, featureId: string, locationQuery: string): void {
  apply(doc, { type: 'add_hole_location', featureId, locationQuery })
}

export function applyRemoveHoleLocation(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_hole_location', featureId, index })
}

export function applyAddSurfaceMark(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<SurfaceMarkFeatureDef> = {},
): void {
  apply(doc, { type: 'add_surface_mark', featureId, label, ...inline })
}

export function applySetSurfaceMarkField(
  doc: PartDoc,
  featureId: string,
  field: keyof SurfaceMarkFeatureDef,
  value: unknown,
): void {
  apply(doc, { type: 'set_surface_mark_field', featureId, field, value })
}

export function applyAddSurfaceMarkFace(doc: PartDoc, featureId: string, faceQuery: string): void {
  apply(doc, { type: 'add_surface_mark_face', featureId, faceQuery })
}

export function applyRemoveSurfaceMarkFace(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_surface_mark_face', featureId, index })
}

export function applyAddTransform(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<TransformFeatureDef> = {},
): void {
  apply(doc, { type: 'add_transform', featureId, label, ...inline })
}

export function applyAddTransformPart(doc: PartDoc, featureId: string, partQuery: string): void {
  apply(doc, { type: 'add_transform_body', featureId, bodyQuery: partQuery })
}

export function applyRemoveTransformPart(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_transform_body', featureId, index })
}

export function applySetTransformField(doc: PartDoc, featureId: string, field: keyof TransformFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_transform_field', featureId, field, value })
}

// ─── mirror, split ───

export function applyAddMirror(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<MirrorFeatureDef> = {},
): void {
  apply(doc, { type: 'add_mirror', featureId, label, ...inline })
}

export function applySetMirrorField(doc: PartDoc, featureId: string, field: keyof MirrorFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_mirror_field', featureId, field, value })
}

export function applyAddMirrorSource(doc: PartDoc, featureId: string, sourceFeature: string): void {
  apply(doc, { type: 'add_mirror_source', featureId, sourceFeature })
}

export function applyRemoveMirrorSource(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_mirror_source', featureId, index })
}

export function applyAddSplit(
  doc: PartDoc,
  featureId: string,
  label?: string,
  parts?: string[],
  plane?: string,
  keep?: SplitKeep,
): void {
  apply(doc, { type: 'add_split', featureId, label, bodies: parts, plane, keep })
}

export function applySetSplitField(doc: PartDoc, featureId: string, field: keyof SplitFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_split_field', featureId, field, value })
}

export function applyAddSplitPart(doc: PartDoc, featureId: string, partQuery: string): void {
  apply(doc, { type: 'add_split_body', featureId, bodyQuery: partQuery })
}

export function applyRemoveSplitPart(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_split_body', featureId, index })
}

// ─── variable, helix ───

export function applyAddVariable(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<VariableFeatureDef> = {},
): void {
  apply(doc, { type: 'add_variable', featureId, label, ...inline })
}

export function applySetVariableField(doc: PartDoc, featureId: string, field: keyof VariableFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_variable_field', featureId, field, value })
}

export function applyAddHelix(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<HelixFeatureDef> & { auto_hidden?: boolean } = {},
): void {
  apply(doc, { type: 'add_helix', featureId, label, ...inline })
}

export function applySetHelixField(doc: PartDoc, featureId: string, field: keyof HelixFeatureDef, value: unknown): void {
  apply(doc, { type: 'set_helix_field', featureId, field, value })
}

// ─── sheet metal ───

export function applyAddSheetMetalStart(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<SheetMetalStartFeatureDef> = {},
): void {
  apply(doc, { type: 'add_sheet_metal_start', featureId, label, ...inline })
}

export function applySetSheetMetalStartField(
  doc: PartDoc, featureId: string, field: keyof SheetMetalStartFeatureDef, value: unknown,
): void {
  apply(doc, { type: 'set_sheet_metal_start_field', featureId, field, value })
}

export function applyAddSheetEdgeFlange(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<SheetEdgeFlangeFeatureDef> = {},
): void {
  apply(doc, { type: 'add_sheet_edge_flange', featureId, label, ...inline })
}

export function applySetSheetEdgeFlangeField(
  doc: PartDoc, featureId: string, field: keyof SheetEdgeFlangeFeatureDef, value: unknown,
): void {
  apply(doc, { type: 'set_sheet_edge_flange_field', featureId, field, value })
}

export function applyAddSheetEdgeFlangeEdge(doc: PartDoc, featureId: string, edgeQuery: string): void {
  apply(doc, { type: 'add_sheet_edge_flange_edge', featureId, edgeQuery })
}

export function applyRemoveSheetEdgeFlangeEdge(doc: PartDoc, featureId: string, index: number): void {
  apply(doc, { type: 'remove_sheet_edge_flange_edge', featureId, index })
}

export function applyAddSheetBend(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<SheetBendFeatureDef> = {},
): void {
  apply(doc, { type: 'add_sheet_bend', featureId, label, ...inline })
}

export function applySetSheetBendField(
  doc: PartDoc, featureId: string, field: keyof SheetBendFeatureDef, value: unknown,
): void {
  apply(doc, { type: 'set_sheet_bend_field', featureId, field, value })
}

export function applySetSheetView(doc: PartDoc, featureId: string, view: SheetView): void {
  apply(doc, { type: 'set_sheet_view', featureId, view })
}

export function applyAddSheetMetalEnd(
  doc: PartDoc,
  featureId: string,
  label?: string,
  inline: Partial<SheetMetalEndFeatureDef> = {},
): void {
  apply(doc, { type: 'add_sheet_metal_end', featureId, label, ...inline })
}

export function applySetSheetMetalEndField(
  doc: PartDoc, featureId: string, field: keyof SheetMetalEndFeatureDef, value: unknown,
): void {
  apply(doc, { type: 'set_sheet_metal_end_field', featureId, field, value })
}
