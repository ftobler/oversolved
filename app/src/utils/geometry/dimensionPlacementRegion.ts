// PURE LOGIC -- no Three.js, no React, no R3F hooks.

import type { DimDiameterRender, LinearAxis, PartConstraint, Point, Sketch } from '@/types/cad'
import { dimensionTargets, type DimensionPick } from '@/registry'
import { canonicalLineDistanceTargets, isPointLikeEntityKind, parseTarget } from '@/utils/yamlMutations/helpers'
import { computeConstraintRender, constraintRimGap } from '@/utils/geometry/geometryMapping'
import { resolveDimPoints } from '@/utils/geometry/dimensionNaturalValue'

export type PointDistanceKind = 'point_distance' | 'point_distance_x' | 'point_distance_y'

/** An axis-aligned box in sketch-local coordinates. */
export interface Box2 { minX: number, maxX: number, minY: number, maxY: number }

/**
 * Where a placement cursor sits against a box: straight above or below it
 * (inside its x range only), straight left or right (inside its y range only),
 * or anywhere else (inside the box, or a diagonal corner). Box edges count as
 * the strip, so the boundary is not a dead line. A zero-width box has a strip
 * nobody hits on that side, so it reads `other` there with no special case.
 */
export function boxRegionAt(box: Box2, cursor: readonly [number, number]): 'above_below' | 'left_right' | 'other' {
  const inX = cursor[0] >= box.minX && cursor[0] <= box.maxX
  const inY = cursor[1] >= box.minY && cursor[1] <= box.maxY
  if (inX && !inY) return 'above_below'
  if (inY && !inX) return 'left_right'
  return 'other'
}

/**
 * Which point-to-point dimension a cursor asks for over the box the two points
 * span: above or below is a horizontal measurement, left or right a vertical
 * one, everywhere else the direct distance.
 */
export function pointDistanceKindAt(
  pa: readonly [number, number],
  pb: readonly [number, number],
  cursor: readonly [number, number],
): PointDistanceKind {
  const box = {
    minX: Math.min(pa[0], pb[0]), maxX: Math.max(pa[0], pb[0]),
    minY: Math.min(pa[1], pb[1]), maxY: Math.max(pa[1], pb[1]),
  }
  const region = boxRegionAt(box, cursor)
  if (region === 'above_below') return 'point_distance_x'
  if (region === 'left_right') return 'point_distance_y'
  return 'point_distance'
}

/**
 * The drawing style a circle's diameter takes over the circle's box: above or
 * below is a horizontal linear diameter, left or right a vertical one, and
 * over the circle or in a corner the radial diameter (no axis).
 */
export function circleDiameterAxisAt(
  center: readonly [number, number],
  radius: number,
  cursor: readonly [number, number],
): LinearAxis | undefined {
  const box = {
    minX: center[0] - radius, maxX: center[0] + radius,
    minY: center[1] - radius, maxY: center[1] + radius,
  }
  const region = boxRegionAt(box, cursor)
  if (region === 'above_below') return 'x'
  if (region === 'left_right') return 'y'
  return undefined
}

/**
 * The operand targets a dimension of `kind` takes from its picks, in the order
 * the document stores them: a `line_distance` is line first whichever pick came
 * first, every other kind keeps the pick order. The live preview and the
 * placement click both read their targets here, so the value, the side and the
 * label position of the ghost are those of the dimension the click inserts.
 */
export function placedDimensionTargets(kind: string, picks: readonly DimensionPick[]): string[] {
  const pickKinds = new Map(picks.map(p => [p.target, p.entityKind ?? undefined]))
  return canonicalLineDistanceTargets(kind, dimensionTargets(picks), t => {
    if (t.startsWith('vertex:') || t === '@builtin_origin') return 'point'
    const ek = pickKinds.get(t)
    return ek === 'line' ? 'line' : isPointLikeEntityKind(ek) ? 'point' : undefined
  })
}

/** A placed dimension's kind, and the linear axis a diameter takes. */
export interface PlacedDimensionStyle {
  kind: string
  linearAxis?: LinearAxis
  // Why the picks have no dimension on this geometry, as a sentence.
  problem?: string
}

export const NO_RIM_GAP =
  'These touch or cross, so there is no gap to dimension. Pick a center point to measure to the center instead.'
export const POINT_AT_CENTER = 'The point is at the center, so dimension the radius instead.'

/**
 * The kind and style a dimension takes once placed at `cursor`: a resolved
 * `point_distance` switches its kind by region of the points' box, a
 * `diameter` takes a linear axis by region of the circle's box, and every
 * other kind (or a missing cursor, or geometry that does not resolve) stays as
 * resolved. A whole circle or arc is measured the shortest way to its rim, so
 * the cursor picks no axis there; two that share a centre take the difference
 * of their radii, and where there is no gap the answer is a `problem`. The live
 * preview and the placement click both go through here, so the ghost never shows
 * a dimension the click would not insert.
 */
export function placedDimensionStyle(
  kind: string,
  targets: readonly string[],
  sketch: Sketch,
  featureId: string,
  cursor: Point | null | undefined,
  originLocal?: Point,
): PlacedDimensionStyle {
  if ((kind === 'point_distance' || kind === 'line_distance') && targets.length >= 2) {
    const c: PartConstraint = {
      id: '__placement__', kind, a: parseTarget(targets[0], featureId), b: parseTarget(targets[1], featureId),
    }
    const rims = constraintRimGap(c, sketch, { originLocal })
    if (rims?.concentric === 'rim') return { kind: 'radius_difference' }
    if (rims?.concentric === 'point') return { kind, problem: POINT_AT_CENTER }
    if (rims) return rims.open ? { kind } : { kind, problem: NO_RIM_GAP }
  }
  if (!cursor) return { kind }
  if (kind === 'point_distance' && targets.length >= 2) {
    const pts = resolveDimPoints(kind, targets, sketch, featureId, originLocal)
    return { kind: pts ? pointDistanceKindAt(pts[0], pts[1], cursor) : kind }
  }
  if (kind === 'diameter' && targets.length === 1) {
    const c: PartConstraint = { id: '__placement__', kind, target: parseTarget(targets[0], featureId) }
    const render = computeConstraintRender(c, sketch, { originLocal })
    if (render.kind !== 'dim_diameter') return { kind }
    // The radial render spans the circle's horizontal diameter.
    const { p1, p2 } = render as DimDiameterRender
    const center: [number, number] = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2]
    const linearAxis = circleDiameterAxisAt(center, Math.abs(p2[0] - p1[0]) / 2, cursor)
    return linearAxis ? { kind, linearAxis } : { kind }
  }
  return { kind }
}
