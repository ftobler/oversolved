import { nonNegative, positive, type ValueRule } from './valueRules'
import { pointDistanceZeroProblem } from '@/utils/yamlMutations/helpers'
import type { ConstraintKindName } from '@/wasm-kernel/codec'

// The dimension kinds whose solver row stays a real constraint at 0: the axis
// distances and the radial gap have an analytic row at the kink, so a zero
// value removes its degree of freedom and is authorable.
const ZERO_IS_A_DIMENSION: ReadonlySet<ConstraintKindName> = new Set([
  'point_distance_x',
  'point_distance_y',
  'radius_difference',
])

/** The edit-dialog rule for one dimension kind. A euclidean point_distance of
 *  0 asks for two coincident points, so it is refused with that hint; the
 *  kinds whose row is legal at 0 accept it; every other dimension keeps the
 *  strictly positive bound it always had. `rims` is how many operands are
 *  measured at a rim, which decides what a gap of 0 really asks for. */
export function dimensionValueRule(kind: ConstraintKindName, rims = 0): ValueRule {
  if (kind === 'point_distance') {
    return (v) => (v === 0 ? pointDistanceZeroProblem(kind, v, rims) : positive(v))
  }
  if (kind === 'line_distance' && rims > 0) {
    return (v) => (v === 0
      ? 'a distance of 0 is a tangent; use the tangent constraint between the line and the circle or arc'
      : positive(v))
  }
  return ZERO_IS_A_DIMENSION.has(kind) ? nonNegative : positive
}
