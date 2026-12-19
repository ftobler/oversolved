/**
 * The geometric silhouette proof the projection's relabels share: whether a
 * face meets the viewer edge-on all along an edge, so the edge projects onto
 * the face's outline instead of across it. HLR's class bits do not always say
 * so (R7: a seam silhouette can arrive classed sharp; an outline that falls on
 * a tangent edge arrives classed smooth), so the verdict is read from the face's
 * analytic facts, never from the bits. Plain data in, no OCC.
 */

import type { EdgeData } from '../../types/cad'
import type { FaceFact } from '../occ/faceFacts'
import type { Vec3, ViewFrame } from './types'

/** How close a face normal must be to the view plane for the face to count as
 *  edge-on. OCC's analytic normals are exact to far below this. */
const EDGE_ON_TOL = 1e-6

function vecSub(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function vecDot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function vecCross(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function vecScale(a: readonly number[], k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k]
}

function vecLength(a: readonly number[]): number {
  return Math.hypot(a[0], a[1], a[2])
}

function vecUnit(a: readonly number[]): Vec3 | null {
  const length = vecLength(a)
  return length <= 0 ? null : vecScale(a, 1 / length)
}

/** The viewer's up axis, matching the helper's `toViewer x xDir`. */
function viewY(frame: ViewFrame): Vec3 {
  return vecCross(vecScale(frame.dir, -1), frame.x_dir)
}

function projectPoint(point: readonly number[], frame: ViewFrame): [number, number] {
  const d = vecSub(point, frame.origin)
  return [vecDot(d, frame.x_dir), vecDot(d, viewY(frame))]
}

/** Up to nine points along a real edge, in model space. */
function edgeSamples(edge: EdgeData): Vec3[] {
  switch (edge.kind) {
    case 'line':
      return [
        edge.start,
        [(edge.start[0] + edge.end[0]) / 2, (edge.start[1] + edge.end[1]) / 2, (edge.start[2] + edge.end[2]) / 2],
        edge.end,
      ]
    case 'circle':
    case 'arc': {
      const axis = vecUnit(edge.axis)
      const x = vecUnit(edge.x_axis)
      if (axis === null || x === null) return []
      const y = vecCross(axis, x)
      let sweep = edge.angle_end - edge.angle_start
      if (sweep <= 0) sweep += Math.PI * 2
      const out: Vec3[] = []
      for (let i = 0; i <= 8; i++) {
        const angle = edge.angle_start + (sweep * i) / 8
        const radial = vecScale(x, Math.cos(angle) * edge.radius)
        const along = vecScale(y, Math.sin(angle) * edge.radius)
        out.push([
          edge.center[0] + radial[0] + along[0],
          edge.center[1] + radial[1] + along[1],
          edge.center[2] + radial[2] + along[2],
        ])
      }
      return out
    }
    case 'ellipse': {
      const axis = vecUnit(edge.axis)
      const x = vecUnit(edge.x_axis)
      if (axis === null || x === null) return []
      const y = vecCross(axis, x)
      let sweep = edge.angle_end - edge.angle_start
      if (sweep <= 0) sweep += Math.PI * 2
      const out: Vec3[] = []
      for (let i = 0; i <= 8; i++) {
        const angle = edge.angle_start + (sweep * i) / 8
        const radial = vecScale(x, Math.cos(angle) * edge.a)
        const along = vecScale(y, Math.sin(angle) * edge.b)
        out.push([
          edge.center[0] + radial[0] + along[0],
          edge.center[1] + radial[1] + along[1],
          edge.center[2] + radial[2] + along[2],
        ])
      }
      return out
    }
    case 'spline':
      return edge.points
  }
}

/**
 * The surface normal at `point`, from the face's analytic facts, or null when
 * the point is on a degenerate offset (a cone apex, a torus axis). A cone's
 * signed slope is read off the sampled points because the stored semi angle is
 * a magnitude: the radius change per unit axial travel recovers the sign.
 */
function surfaceNormalAt(
  fact: FaceFact,
  point: Vec3,
  coneSlope: number,
): Vec3 | null {
  const surface = fact.surfaceFrame
  if (surface === null) return null
  if (fact.surfaceType === 'sphereface') return vecSub(point, surface.origin)
  const axis = vecUnit(surface.axis)
  if (axis === null) return null
  const offset = vecSub(point, surface.origin)
  const axial = vecDot(offset, axis)
  const radial = vecSub(offset, vecScale(axis, axial))
  if (fact.surfaceType === 'cylinderface') {
    return vecLength(radial) <= EDGE_ON_TOL ? null : radial
  }
  if (fact.surfaceType === 'coneface') {
    const radialUnit = vecUnit(radial)
    if (radialUnit === null) return null
    return vecSub(radialUnit, vecScale(axis, coneSlope))
  }
  if (fact.surfaceType === 'torusface') {
    const radialUnit = vecUnit(radial)
    if (radialUnit === null || surface.radius === undefined) return null
    const tubeCentre = [
      surface.origin[0] + radialUnit[0] * surface.radius,
      surface.origin[1] + radialUnit[1] * surface.radius,
      surface.origin[2] + radialUnit[2] * surface.radius,
    ]
    return vecSub(point, tubeCentre)
  }
  return null
}

function coneSlopeOf(fact: FaceFact, samples: readonly Vec3[]): number {
  const surface = fact.surfaceFrame
  if (surface === null || surface.radius === undefined) return 0
  const axis = vecUnit(surface.axis)
  if (axis === null) return 0
  for (const sample of samples) {
    const offset = vecSub(sample, surface.origin)
    const axial = vecDot(offset, axis)
    if (Math.abs(axial) <= EDGE_ON_TOL) continue
    const radial = vecSub(offset, vecScale(axis, axial))
    return (vecLength(radial) - surface.radius) / axial
  }
  return 0
}

/**
 * Whether `fact`'s face meets the viewer edge-on all along `edge` in this view,
 * so the edge projects onto the face's outline instead of across the face. Two
 * callers: a sewn seam (R7) and a tangent edge HLR left without the outline bit.
 * An edge seen face-on (a sphere's meridian diameter in an axial view, a fillet
 * blend from the front) or one that projects to a point (a cylinder seam down
 * the view axis) is not a silhouette. A plane counts when its normal is
 * perpendicular to the view direction; the curved kinds are read pointwise
 * from their analytic frames. A freeform face never proves an outline.
 */
export function edgeOnSilhouette(edge: EdgeData, fact: FaceFact, frame: ViewFrame): boolean {
  const planar = fact.surfaceType === 'flatface'
  if (planar ? fact.normal === null : fact.surfaceFrame === null) return false
  if (!planar && fact.surfaceType !== 'sphereface' && fact.surfaceType !== 'cylinderface'
    && fact.surfaceType !== 'coneface' && fact.surfaceType !== 'torusface') {
    return false
  }
  const samples = edgeSamples(edge)
  if (samples.length === 0) return false
  // An edge that projects to a point or a hair has no outline to restore.
  const projected = samples.map(sample => projectPoint(sample, frame))
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity
  for (const [x, y] of projected) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
  }
  if (maxX - minX <= EDGE_ON_TOL && maxY - minY <= EDGE_ON_TOL) return false
  if (planar) {
    const normal = fact.normal
    if (normal === null) return false
    const scale = vecLength(normal)
    return scale > 0 && Math.abs(vecDot(normal, frame.dir)) <= EDGE_ON_TOL * scale
  }
  const coneSlope = fact.surfaceType === 'coneface' ? coneSlopeOf(fact, samples) : 0
  for (const sample of samples) {
    const normal = surfaceNormalAt(fact, sample, coneSlope)
    if (normal === null) return false
    const scale = vecLength(normal)
    if (scale <= 0) return false
    if (Math.abs(vecDot(normal, frame.dir)) > EDGE_ON_TOL * scale) return false
  }
  return true
}
