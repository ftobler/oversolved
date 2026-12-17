// PURE LOGIC -- no Three.js, no React, no R3F hooks.

import type { Point, Sketch } from '@/types/cad'
import { resolveDimPoints } from '@/utils/geometry/dimensionNaturalValue'

export type PointDistanceKind = 'point_distance' | 'point_distance_x' | 'point_distance_y'

/**
 * Which point-to-point dimension a placement cursor asks for, by region of the
 * box the two points span (sketch-local x/y, the axes the axis kinds measure):
 * straight above or below the box is a horizontal measurement, straight left or
 * right a vertical one, and inside the box or in a diagonal corner the direct
 * distance. Box edges count as the strip, so the boundary is not a dead line.
 * A degenerate box (both points on one axis line) needs no special case: its
 * zero-width strip is never hit, so that side reads direct, the same number.
 */
export function pointDistanceKindAt(
  pa: readonly [number, number],
  pb: readonly [number, number],
  cursor: readonly [number, number],
): PointDistanceKind {
  const inX = cursor[0] >= Math.min(pa[0], pb[0]) && cursor[0] <= Math.max(pa[0], pb[0])
  const inY = cursor[1] >= Math.min(pa[1], pb[1]) && cursor[1] <= Math.max(pa[1], pb[1])
  if (inX && !inY) return 'point_distance_x'
  if (inY && !inX) return 'point_distance_y'
  return 'point_distance'
}

/**
 * The kind a dimension takes once placed at `cursor`: a resolved
 * `point_distance` switches by `pointDistanceKindAt`, every other kind (and a
 * missing cursor or unresolvable points) stays as resolved. The live preview
 * and the placement click both go through here, so the ghost never shows a
 * kind the click would not insert.
 */
export function placedDimensionKind(
  kind: string,
  targets: readonly string[],
  sketch: Sketch,
  featureId: string,
  cursor: Point | null | undefined,
  originLocal?: Point,
): string {
  if (kind !== 'point_distance' || !cursor || targets.length < 2) return kind
  const pts = resolveDimPoints(kind, targets, sketch, featureId, originLocal)
  return pts ? pointDistanceKindAt(pts[0], pts[1], cursor) : kind
}
