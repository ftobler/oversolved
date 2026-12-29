/**
 * How far a view's uncut bodies reach along its normal, from the uncut solids.
 *
 * A box around a round face is loose, so the extreme is measured against a
 * finite plane placed beyond the loose bound: BRepExtrema finds the nearest
 * point of each solid to that plane, whose distance is exact for the plane and
 * whose witness point gives the solid's nearest or farthest depth along the
 * normal. The face is far larger than the body's box so the orthogonal
 * projection always lands inside it.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import { noProgress } from '../occ/defaultArgs'
import { shapeBndBox, type Vec3 } from '../occ/primitives'
import { OCC_CONFUSION } from '../solverConstants'
import { normalToFrame } from '../types3d'

export interface DepthExtent {
  // Nearest depth toward the viewer (the front).
  near: number
  // Farthest depth away from the viewer.
  far: number
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function planeFace(
  oc: OccModule,
  scope: DisposeScope,
  normal: Vec3,
  at: Vec3,
  xAxis: Vec3,
  half: number,
): OccShape {
  const frame = scope.track(new oc.gp_Ax3_3(
    scope.track(new oc.gp_Pnt_3(at[0], at[1], at[2])),
    scope.track(new oc.gp_Dir_5(normal[0], normal[1], normal[2])),
    scope.track(new oc.gp_Dir_5(xAxis[0], xAxis[1], xAxis[2])),
  ))
  const plane = scope.track(new oc.gp_Pln_2(frame))
  const maker = scope.track(new oc.BRepBuilderAPI_MakeFace_9(plane, -half, half, -half, half))
  if (!maker.IsDone()) throw new Error('projection: cannot build the depth measuring plane')
  return scope.track(maker.Face())
}

function extreme(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  face: OccShape,
): Vec3 {
  const probe = scope.track(new oc.BRepExtrema_DistShapeShape_3(
    solid,
    face,
    OCC_CONFUSION,
    oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN,
    oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
    noProgress(oc),
  ))
  if (!probe.IsDone()) throw new Error('projection: cannot measure a body depth extent')
  const point = probe.PointOnShape1(1)
  try {
    return [point.X(), point.Y(), point.Z()]
  } finally {
    point.delete()
  }
}

/**
 * The nearest and farthest point of `solids` along `normal`, in model units
 * from the model origin. Zero extent when there are no solids.
 */
export function depthExtent(
  oc: OccModule,
  scope: DisposeScope,
  solids: readonly OccShape[],
  normal: Vec3,
): DepthExtent {
  if (solids.length === 0) return { near: 0, far: 0 }
  const low: Vec3 = [Infinity, Infinity, Infinity]
  const high: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const solid of solids) {
    const box = shapeBndBox(oc, scope, solid)
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], box.min[axis])
      high[axis] = Math.max(high[axis], box.max[axis])
    }
  }
  const centre: Vec3 = [0, 1, 2].map(axis => (low[axis] + high[axis]) / 2) as Vec3
  const diagonal = Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2])
  // Project the loose box corners on the normal for a safe plane coordinate.
  let looseLow = Infinity
  let looseHigh = -Infinity
  for (let corner = 0; corner < 8; corner++) {
    const point: Vec3 = [0, 1, 2].map(axis => ((corner >> axis) & 1) === 0 ? low[axis] : high[axis]) as Vec3
    const along = dot(point, normal)
    looseLow = Math.min(looseLow, along)
    looseHigh = Math.max(looseHigh, along)
  }
  const margin = Math.max(1, diagonal * 1e-3)
  const half = diagonal + 1
  const { x_axis: xAxis } = normalToFrame(normal)
  const planeAt = (coordinate: number): Vec3 => {
    const shift = coordinate - dot(centre, normal)
    return [centre[0] + normal[0] * shift, centre[1] + normal[1] * shift, centre[2] + normal[2] * shift]
  }
  const front = planeFace(oc, scope, normal, planeAt(looseHigh + margin), xAxis, half)
  const back = planeFace(oc, scope, normal, planeAt(looseLow - margin), xAxis, half)
  let near = -Infinity
  let far = Infinity
  for (const solid of solids) {
    const frontPoint = extreme(oc, scope, solid, front)
    const backPoint = extreme(oc, scope, solid, back)
    near = Math.max(near, dot(frontPoint, normal))
    far = Math.min(far, dot(backPoint, normal))
  }
  return { near, far }
}
