// The type-level tether between the app's public document names and the
// generated part types. `types/cad.ts` re-exports the generated definitions so
// every existing import path keeps working; these checks fail `tsc -b` if a
// re-export is replaced by a hand-written type, if a document key set drifts,
// or if a feature's `kind` stops being its own literal.

import type * as Cad from './cad'
import type * as Generated from './generated/part'

type Expect<T extends true> = T
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type OptionalKeys<T> = { [K in keyof T]-?: [Pick<T, K>] extends [Required<Pick<T, K>>] ? never : K }[keyof T]

// ─── the public names still point at the generated types ───

type ReExportPairs = {
  NumberOrExpr: [Cad.NumberOrExpr, Generated.NumberOrExpr]
  ExtrudeDirection: [Cad.ExtrudeDirection, Generated.ExtrudeDirection]
  ExtrudeOperation: [Cad.ExtrudeOperation, Generated.ExtrudeOperation]
  ExtrudeTermination: [Cad.ExtrudeTermination, Generated.ExtrudeTermination]
  ExtrudeFeatureDef: [Cad.ExtrudeFeatureDef, Generated.ExtrudeFeatureDef]
  FilletFeatureDef: [Cad.FilletFeatureDef, Generated.FilletFeatureDef]
  ChamferFeatureDef: [Cad.ChamferFeatureDef, Generated.ChamferFeatureDef]
  ShellDirection: [Cad.ShellDirection, Generated.ShellDirection]
  ShellJoin: [Cad.ShellJoin, Generated.ShellJoin]
  ShellFeatureDef: [Cad.ShellFeatureDef, Generated.ShellFeatureDef]
  MoveFaceFeatureDef: [Cad.MoveFaceFeatureDef, Generated.MoveFaceFeatureDef]
  DeleteFaceFeatureDef: [Cad.DeleteFaceFeatureDef, Generated.DeleteFaceFeatureDef]
  BooleanFeatureDef: [Cad.BooleanFeatureDef, Generated.BooleanFeatureDef]
  LinearDirectionMode: [Cad.LinearDirectionMode, Generated.LinearDirectionMode]
  LinearPatternDef: [Cad.LinearPatternDef, Generated.LinearPatternDef]
  CircularPatternDef: [Cad.CircularPatternDef, Generated.CircularPatternDef]
  CurvePatternDef: [Cad.CurvePatternDef, Generated.CurvePatternDef]
  DerivePartDef: [Cad.DerivePartDef, Generated.DerivePartDef]
  DerivePartFeature: [Cad.DerivePartFeature, Generated.DerivePartFeature]
  InstancePatternDef: [Cad.InstancePatternDef, Generated.InstancePatternDef]
  PatternSourceDef: [Cad.PatternSourceDef, Generated.PatternSourceDef]
  RevolveDirection: [Cad.RevolveDirection, Generated.RevolveDirection]
  RevolveFeatureDef: [Cad.RevolveFeatureDef, Generated.RevolveFeatureDef]
  WrapFeatureDef: [Cad.WrapFeatureDef, Generated.WrapFeatureDef]
  SweepFeatureDef: [Cad.SweepFeatureDef, Generated.SweepFeatureDef]
  DeletePartFeatureDef: [Cad.DeletePartFeatureDef, Generated.DeletePartFeatureDef]
  HoleStyle: [Cad.HoleStyle, Generated.HoleStyle]
  HoleTip: [Cad.HoleTip, Generated.HoleTip]
  HoleFeatureDef: [Cad.HoleFeatureDef, Generated.HoleFeatureDef]
  ThreadSpec: [Cad.ThreadSpec, Generated.ThreadSpec]
  KnurlPattern: [Cad.KnurlPattern, Generated.KnurlPattern]
  KnurlSpec: [Cad.KnurlSpec, Generated.KnurlSpec]
  MarkSpec: [Cad.MarkSpec, Generated.MarkSpec]
  SurfaceMarkFeatureDef: [Cad.SurfaceMarkFeatureDef, Generated.SurfaceMarkFeatureDef]
  SurfaceMarkFeatureKind: [Cad.SurfaceMarkFeatureKind, Generated.SurfaceMarkFeatureKind]
  SurfaceMarkFeature: [Cad.SurfaceMarkFeature, Generated.SurfaceMarkFeature]
  MirrorFeatureDef: [Cad.MirrorFeatureDef, Generated.MirrorFeatureDef]
  SplitKeep: [Cad.SplitKeep, Generated.SplitKeep]
  SplitFeatureDef: [Cad.SplitFeatureDef, Generated.SplitFeatureDef]
  TransformFeatureDef: [Cad.TransformFeatureDef, Generated.TransformFeatureDef]
  TransformTranslationKind: [Cad.TransformTranslationKind, Generated.TransformTranslationKind]
  VariableFeatureDef: [Cad.VariableFeatureDef, Generated.VariableFeatureDef]
  HelixRadiusMode: [Cad.HelixRadiusMode, Generated.HelixRadiusMode]
  HelixMode: [Cad.HelixMode, Generated.HelixMode]
  HelixHand: [Cad.HelixHand, Generated.HelixHand]
  HelixDirection: [Cad.HelixDirection, Generated.HelixDirection]
  HelixFeatureDef: [Cad.HelixFeatureDef, Generated.HelixFeatureDef]
  PlaneDef: [Cad.PlaneDef, Generated.PlaneDef]
  PartConstraint: [Cad.PartConstraint, Generated.PartConstraint]
  PartEntityDef: [Cad.PartEntityDef, Generated.PartEntityDef]
  FeatureBase: [Cad.FeatureBase, Generated.FeatureBase]
  OriginFeature: [Cad.OriginFeature, Generated.OriginFeature]
  SketchFeature: [Cad.SketchFeature, Generated.SketchFeature]
  PlaneFeature: [Cad.PlaneFeature, Generated.PlaneFeature]
  ExtrudeFeature: [Cad.ExtrudeFeature, Generated.ExtrudeFeature]
  RevolveFeature: [Cad.RevolveFeature, Generated.RevolveFeature]
  SweepFeature: [Cad.SweepFeature, Generated.SweepFeature]
  WrapFeature: [Cad.WrapFeature, Generated.WrapFeature]
  FilletFeature: [Cad.FilletFeature, Generated.FilletFeature]
  ChamferFeature: [Cad.ChamferFeature, Generated.ChamferFeature]
  ShellFeature: [Cad.ShellFeature, Generated.ShellFeature]
  MoveFaceFeature: [Cad.MoveFaceFeature, Generated.MoveFaceFeature]
  DeleteFaceFeature: [Cad.DeleteFaceFeature, Generated.DeleteFaceFeature]
  BooleanFeature: [Cad.BooleanFeature, Generated.BooleanFeature]
  LinearPatternFeature: [Cad.LinearPatternFeature, Generated.LinearPatternFeature]
  CircularPatternFeature: [Cad.CircularPatternFeature, Generated.CircularPatternFeature]
  CurvePatternFeature: [Cad.CurvePatternFeature, Generated.CurvePatternFeature]
  InstancePatternFeature: [Cad.InstancePatternFeature, Generated.InstancePatternFeature]
  DeletePartFeature: [Cad.DeletePartFeature, Generated.DeletePartFeature]
  HoleFeature: [Cad.HoleFeature, Generated.HoleFeature]
  TransformFeature: [Cad.TransformFeature, Generated.TransformFeature]
  MirrorFeature: [Cad.MirrorFeature, Generated.MirrorFeature]
  SplitFeature: [Cad.SplitFeature, Generated.SplitFeature]
  VariableFeature: [Cad.VariableFeature, Generated.VariableFeature]
  HelixFeature: [Cad.HelixFeature, Generated.HelixFeature]
  ImportStepFeature: [Cad.ImportStepFeature, Generated.ImportStepFeature]
  SheetMetalRipDef: [Cad.SheetMetalRipDef, Generated.SheetMetalRipDef]
  SheetMetalStartFeatureDef: [Cad.SheetMetalStartFeatureDef, Generated.SheetMetalStartFeatureDef]
  SheetView: [Cad.SheetView, Generated.SheetView]
  SheetMetalStartFeature: [Cad.SheetMetalStartFeature, Generated.SheetMetalStartFeature]
  SheetLengthRef: [Cad.SheetLengthRef, Generated.SheetLengthRef]
  SheetBendFixedSide: [Cad.SheetBendFixedSide, Generated.SheetBendFixedSide]
  SheetBendLinePosition: [Cad.SheetBendLinePosition, Generated.SheetBendLinePosition]
  SheetBendFeatureDef: [Cad.SheetBendFeatureDef, Generated.SheetBendFeatureDef]
  SheetBendFeature: [Cad.SheetBendFeature, Generated.SheetBendFeature]
  SheetEdgeFlangeFeatureDef: [Cad.SheetEdgeFlangeFeatureDef, Generated.SheetEdgeFlangeFeatureDef]
  SheetEdgeFlangeFeature: [Cad.SheetEdgeFlangeFeature, Generated.SheetEdgeFlangeFeature]
  SheetMetalEndResult: [Cad.SheetMetalEndResult, Generated.SheetMetalEndResult]
  SheetMetalEndFeatureDef: [Cad.SheetMetalEndFeatureDef, Generated.SheetMetalEndFeatureDef]
  SheetMetalEndFeature: [Cad.SheetMetalEndFeature, Generated.SheetMetalEndFeature]
  PartFeature: [Cad.PartFeature, Generated.PartFeature]
  PartStyleEntry: [Cad.PartStyleEntry, Generated.PartStyleEntry]
  PartFinish: [Cad.PartFinish, Generated.PartFinish]
  Axis3: [Cad.Axis3, Generated.Axis3]
  CurvatureKind: [Cad.CurvatureKind, Generated.CurvatureKind]
  ViewBlock: [Cad.ViewBlock, Generated.ViewBlock]
  LengthUnit: [Cad.LengthUnit, Generated.LengthUnit]
  PartDoc: [Cad.PartDoc, Generated.PartDoc]
  Transform3D: [Cad.Transform3D, Generated.Transform3D]
  MateAnchorDescriptor: [Cad.MateAnchorDescriptor, Generated.MateAnchorDescriptor]
  MateRef: [Cad.MateRef, Generated.MateRef]
  MateRefField: [Cad.MateRefField, Generated.MateRefField]
  MateKind: [Cad.MateKind, Generated.MateKind]
  MateOffsetVec: [Cad.MateOffsetVec, Generated.MateOffsetVec]
  MateOffset: [Cad.MateOffset, Generated.MateOffset]
  MateFeatureDef: [Cad.MateFeatureDef, Generated.MateFeatureDef]
  MateFeature: [Cad.MateFeature, Generated.MateFeature]
  PartInstance: [Cad.PartInstance, Generated.PartInstance]
  AssemblyFeature: [Cad.AssemblyFeature, Generated.AssemblyFeature]
  AssemblyDoc: [Cad.AssemblyDoc, Generated.AssemblyDoc]
}

type PairResults = { [K in keyof ReExportPairs]: Equal<ReExportPairs[K][0], ReExportPairs[K][1]> }
type ReExportsMatch = Expect<Equal<PairResults[keyof ReExportPairs], true>>

// ─── the document key sets ───

type PartDocKeys = Expect<Equal<
  keyof Generated.PartDoc,
  'oversolved' | 'version' | 'kind' | 'rollback' | 'length_unit' | 'features' | 'part_style' | 'view'
>>
type PartDocOptional = Expect<Equal<
  OptionalKeys<Generated.PartDoc>,
  'oversolved' | 'version' | 'kind' | 'rollback' | 'length_unit' | 'features' | 'part_style' | 'view'
>>
type AssemblyDocKeys = Expect<Equal<
  keyof Generated.AssemblyDoc,
  'oversolved' | 'version' | 'kind' | 'features' | 'part_style' | 'view'
>>
type AssemblyDocOptional = Expect<Equal<
  OptionalKeys<Generated.AssemblyDoc>,
  'oversolved' | 'version' | 'features' | 'part_style' | 'view'
>>
type FeatureBaseKeys = Expect<Equal<
  keyof Generated.FeatureBase,
  'id' | 'label' | 'visible' | 'suppressed'
>>
type FeatureBaseOptional = Expect<Equal<
  OptionalKeys<Generated.FeatureBase>,
  'label' | 'visible' | 'suppressed'
>>
type SketchFeatureKeys = Expect<Equal<
  keyof Generated.SketchFeature,
  | 'id' | 'label' | 'visible' | 'suppressed' | 'kind' | 'plane' | 'entities'
  | 'initial' | 'edit_frame' | 'frame_rule' | 'constraints' | 'auto_hidden' | 'drag_anchor'
>>
type ExtrudeFeatureDefKeys = Expect<Equal<
  keyof Generated.ExtrudeFeatureDef,
  | 'sketch' | 'distance' | 'depth' | 'taper' | 'twist' | 'direction'
  | 'termination' | 'up_to' | 'up_to_offset' | 'up_to_start' | 'operation' | 'merge_target'
>>
type PartEntityDefKeys = Expect<Equal<
  keyof Generated.PartEntityDef,
  'id' | 'kind' | 'construction' | 'handles'
>>
type RevolveFeatureDefKeys = Expect<Equal<
  keyof Generated.RevolveFeatureDef,
  'sketch' | 'angle' | 'direction' | 'axis' | 'operation' | 'merge_target'
>>
type SweepFeatureDefKeys = Expect<Equal<
  keyof Generated.SweepFeatureDef,
  'sketch' | 'path' | 'transition' | 'multisection' | 'operation' | 'merge_target'
>>
type BooleanFeatureDefKeys = Expect<Equal<
  keyof Generated.BooleanFeatureDef,
  'operation' | 'target' | 'tools' | 'keep_tools' | 'clearance'
>>
type MirrorFeatureDefKeys = Expect<Equal<
  keyof Generated.MirrorFeatureDef,
  | 'subject' | 'body' | 'source_features' | 'target_body' | 'plane'
  | 'keep_original' | 'merge'
>>
type PartConstraintKeys = Expect<Equal<
  keyof Generated.PartConstraint,
  | 'id' | 'kind' | 'value' | 'name' | 'target' | 'a' | 'b' | 'refs' | 'circle' | 'line' | 'arc'
  | 'point' | 'point_a' | 'point_b' | 'host' | 'x' | 'y' | 'axis' | 'linear_axis' | 'sign' | 'pos'
  | 'source' | 'members' | 'excluded' | 'construction' | 'driven' | 'supplement' | 'hold'
  | 'cast' | 'dormant'
>>
type ProjectionCastKeys = Expect<Equal<
  keyof Generated.ProjectionCast,
  'kind' | 'params'
>>
type PartConstraintOptional = Expect<Equal<
  OptionalKeys<Generated.PartConstraint>,
  | 'value' | 'name' | 'target' | 'a' | 'b' | 'refs' | 'circle' | 'line' | 'arc'
  | 'point' | 'point_a' | 'point_b' | 'host' | 'x' | 'y' | 'axis' | 'linear_axis' | 'sign' | 'pos'
  | 'source' | 'members' | 'excluded' | 'construction' | 'driven' | 'supplement' | 'hold'
  | 'cast' | 'dormant'
>>
type PlaneDefKeys = Expect<Equal<
  keyof Generated.PlaneDef,
  | 'mode' | 'plane' | 'plane2' | 'offset' | 'p1' | 'p2' | 'p3' | 'point' | 'line' | 'edge'
  | 'face' | 'angle' | 'rotation' | 'origin' | 'rotation_axis' | 'rotation_angle'
>>
type MateFeatureDefKeys = Expect<Equal<
  keyof Generated.MateFeatureDef,
  | 'kind' | 'label' | 'ref_a' | 'ref_b' | 'flip' | 'ratio' | 'offset'
  | 'angle' | 'radius' | 'limit_min' | 'limit_max'
>>
type AssemblyFeatureKeys = Expect<Equal<
  keyof Generated.AssemblyFeature,
  'id' | 'kind' | 'instance' | 'mate' | 'definition' | 'visible'
>>

// ─── every feature's kind stays its own literal ───

type FeatureKindsHold =
  | Expect<Equal<Generated.OriginFeature['kind'], 'origin'>>
  | Expect<Equal<Generated.SketchFeature['kind'], 'sketch'>>
  | Expect<Equal<Generated.PlaneFeature['kind'], 'plane'>>
  | Expect<Equal<Generated.ExtrudeFeature['kind'], 'extrude'>>
  | Expect<Equal<Generated.RevolveFeature['kind'], 'revolve'>>
  | Expect<Equal<Generated.SweepFeature['kind'], 'sweep'>>
  | Expect<Equal<Generated.WrapFeature['kind'], 'wrap'>>
  | Expect<Equal<Generated.FilletFeature['kind'], 'fillet'>>
  | Expect<Equal<Generated.ChamferFeature['kind'], 'chamfer'>>
  | Expect<Equal<Generated.ShellFeature['kind'], 'shell'>>
  | Expect<Equal<Generated.MoveFaceFeature['kind'], 'move_face'>>
  | Expect<Equal<Generated.DeleteFaceFeature['kind'], 'delete_face'>>
  | Expect<Equal<Generated.BooleanFeature['kind'], 'boolean'>>
  | Expect<Equal<Generated.LinearPatternFeature['kind'], 'linear_pattern'>>
  | Expect<Equal<Generated.CircularPatternFeature['kind'], 'circular_pattern'>>
  | Expect<Equal<Generated.CurvePatternFeature['kind'], 'curve_pattern'>>
  | Expect<Equal<Generated.InstancePatternFeature['kind'], 'instance_pattern'>>
  | Expect<Equal<Generated.DerivePartFeature['kind'], 'derive_part'>>
  | Expect<Equal<Generated.DeletePartFeature['kind'], 'delete_body'>>
  | Expect<Equal<Generated.HoleFeature['kind'], 'hole'>>
  | Expect<Equal<Generated.SurfaceMarkFeature['kind'], 'surface_mark'>>
  | Expect<Equal<Generated.TransformFeature['kind'], 'transform'>>
  | Expect<Equal<Generated.MirrorFeature['kind'], 'mirror'>>
  | Expect<Equal<Generated.SplitFeature['kind'], 'split'>>
  | Expect<Equal<Generated.VariableFeature['kind'], 'variable'>>
  | Expect<Equal<Generated.HelixFeature['kind'], 'helix'>>
  | Expect<Equal<Generated.ImportStepFeature['kind'], 'import_step'>>
  | Expect<Equal<Generated.SheetMetalStartFeature['kind'], 'sheet_metal_start'>>
  | Expect<Equal<Generated.SheetEdgeFlangeFeature['kind'], 'sheet_edge_flange'>>
  | Expect<Equal<Generated.SheetBendFeature['kind'], 'sheet_bend'>>
  | Expect<Equal<Generated.SheetMetalEndFeature['kind'], 'sheet_metal_end'>>

type FeatureKindHolds = Expect<Equal<Cad.FeatureKind, Generated.PartFeature['kind']>>
type FeatureAliasHolds = Expect<Equal<Cad.Feature, Generated.PartFeature>>

// The file exports one alias so an unused-local pass keeps the assertions.
export type PartDocTypecheck =
  | ReExportsMatch | PartDocKeys | PartDocOptional | AssemblyDocKeys | AssemblyDocOptional
  | FeatureBaseKeys | FeatureBaseOptional | SketchFeatureKeys | ExtrudeFeatureDefKeys
  | PartEntityDefKeys | RevolveFeatureDefKeys | SweepFeatureDefKeys | BooleanFeatureDefKeys
  | MirrorFeatureDefKeys | PartConstraintKeys | PlaneDefKeys | MateFeatureDefKeys
  | AssemblyFeatureKeys | FeatureKindsHold | FeatureKindHolds | FeatureAliasHolds
  | PartConstraintOptional | ProjectionCastKeys
