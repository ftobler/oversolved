/**
 * Type-level contract of the solver dispatch table.
 *
 * "Illegal features are unrepresentable" has two halves: the document union is
 * closed with literal kinds, and every dispatch entry's signature is keyed to
 * exactly its variant. Both are compile-level facts; `expectTypeOf` pins them
 * so a later widening (a `kind: string`, a dropped table key) fails here with a
 * focused message instead of surfacing as a runtime read of an absent payload.
 * The registered function itself is only typed as far as its own parameter is;
 * a same-shape swap stays invisible until the leaf solvers narrow.
 *
 * The assertions are erased at runtime, so this suite is pure build-time
 * checking.
 */
import { describe, it, expectTypeOf } from 'vitest'
import type {
  BooleanFeature,
  ChamferFeature,
  DeletePartFeature,
  DeleteFaceFeature,
  DerivePartFeature,
  ExtrudeFeature,
  FilletFeature,
  HelixFeature,
  HoleFeature,
  MirrorFeature,
  MoveFaceFeature,
  PartFeature,
  PlaneFeature,
  RevolveFeature,
  ShellFeature,
  SketchFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  InstancePatternFeature,
  SplitFeature,
  SheetMetalStartFeature,
  SheetEdgeFlangeFeature,
  SheetBendFeature,
  SheetMetalEndFeature,
  SurfaceMarkFeature,
  SweepFeature,
  TransformFeature,
  WrapFeature,
  VariableFeature,
} from '@/types/cad'
import type { SolverTable } from '../solverRegistry'

/** The feature parameter of a dispatch entry (argument 3 of 7). */
type FeatureParam<K extends keyof SolverTable> = Parameters<SolverTable[K]>[3]

describe('the part feature union is closed', () => {
  it('spells every kind as a literal', () => {
    expectTypeOf<PartFeature['kind']>().toEqualTypeOf<
      | 'origin'
      | 'sketch'
      | 'plane'
      | 'extrude'
      | 'revolve'
      | 'sweep'
      | 'wrap'
      | 'fillet'
      | 'chamfer'
      | 'shell'
      | 'move_face'
      | 'delete_face'
      | 'boolean'
      | 'linear_pattern'
      | 'circular_pattern'
      | 'curve_pattern'
      | 'instance_pattern'
      | 'derive_part'
      | 'delete_body'
      | 'hole'
      | 'surface_mark'
      | 'transform'
      | 'mirror'
      | 'split'
      | 'variable'
      | 'helix'
      | 'import_step'
      | 'sheet_metal_start'
      | 'sheet_edge_flange'
      | 'sheet_bend'
      | 'sheet_metal_end'
    >()
  })
})

describe('solver dispatch maps each kind to its variant', () => {
  it('pins the feature parameter per entry', () => {
    expectTypeOf<FeatureParam<'sketch'>>().toEqualTypeOf<SketchFeature>()
    expectTypeOf<FeatureParam<'plane'>>().toEqualTypeOf<PlaneFeature>()
    expectTypeOf<FeatureParam<'extrude'>>().toEqualTypeOf<ExtrudeFeature>()
    expectTypeOf<FeatureParam<'revolve'>>().toEqualTypeOf<RevolveFeature>()
    expectTypeOf<FeatureParam<'sweep'>>().toEqualTypeOf<SweepFeature>()
    expectTypeOf<FeatureParam<'wrap'>>().toEqualTypeOf<WrapFeature>()
    expectTypeOf<FeatureParam<'fillet'>>().toEqualTypeOf<FilletFeature>()
    expectTypeOf<FeatureParam<'chamfer'>>().toEqualTypeOf<ChamferFeature>()
    expectTypeOf<FeatureParam<'shell'>>().toEqualTypeOf<ShellFeature>()
    expectTypeOf<FeatureParam<'move_face'>>().toEqualTypeOf<MoveFaceFeature>()
    expectTypeOf<FeatureParam<'delete_face'>>().toEqualTypeOf<DeleteFaceFeature>()
    expectTypeOf<FeatureParam<'boolean'>>().toEqualTypeOf<BooleanFeature>()
    expectTypeOf<FeatureParam<'linear_pattern'>>().toEqualTypeOf<LinearPatternFeature>()
    expectTypeOf<FeatureParam<'circular_pattern'>>().toEqualTypeOf<CircularPatternFeature>()
    expectTypeOf<FeatureParam<'instance_pattern'>>().toEqualTypeOf<InstancePatternFeature>()
    expectTypeOf<FeatureParam<'derive_part'>>().toEqualTypeOf<DerivePartFeature>()
    expectTypeOf<FeatureParam<'delete_body'>>().toEqualTypeOf<DeletePartFeature>()
    expectTypeOf<FeatureParam<'hole'>>().toEqualTypeOf<HoleFeature>()
    expectTypeOf<FeatureParam<'surface_mark'>>().toEqualTypeOf<SurfaceMarkFeature>()
    expectTypeOf<FeatureParam<'transform'>>().toEqualTypeOf<TransformFeature>()
    expectTypeOf<FeatureParam<'mirror'>>().toEqualTypeOf<MirrorFeature>()
    expectTypeOf<FeatureParam<'split'>>().toEqualTypeOf<SplitFeature>()
    expectTypeOf<FeatureParam<'variable'>>().toEqualTypeOf<VariableFeature>()
    expectTypeOf<FeatureParam<'helix'>>().toEqualTypeOf<HelixFeature>()
    expectTypeOf<FeatureParam<'sheet_metal_start'>>().toEqualTypeOf<SheetMetalStartFeature>()
    expectTypeOf<FeatureParam<'sheet_edge_flange'>>().toEqualTypeOf<SheetEdgeFlangeFeature>()
    expectTypeOf<FeatureParam<'sheet_bend'>>().toEqualTypeOf<SheetBendFeature>()
    expectTypeOf<FeatureParam<'sheet_metal_end'>>().toEqualTypeOf<SheetMetalEndFeature>()
  })

  it('rejects a feature of the wrong kind', () => {
    expectTypeOf<FeatureParam<'extrude'>>().not.toEqualTypeOf<RevolveFeature>()
    expectTypeOf<FeatureParam<'fillet'>>().not.toEqualTypeOf<ChamferFeature>()
  })

  it('covers every dispatchable kind and only those', () => {
    // origin has no solver (builtin repo result); import_step needs the file
    // map and is wired directly by createFeatureSolver.
    expectTypeOf<keyof SolverTable>().toEqualTypeOf<
      Exclude<PartFeature['kind'], 'origin' | 'import_step'>
    >()
  })
})
