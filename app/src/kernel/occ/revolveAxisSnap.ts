// Snap a revolve axis onto the profile it sweeps.
//
// OCCT's MakeRevol builds an analytic torus when a circular profile edge sweeps
// around an axis in its plane. If that arc misses the axis by a tiny positive
// gap (measured 1.3e-13 on the report's filleted cap), the torus has a
// near-zero inner radius and comes back BRepCheck-invalid with zero GProp area;
// exact tangency (R == r) makes OCC fall back to a valid surface of revolution.
// Snapping the axis onto a collinear profile line and then moving it along the
// radial direction by the measured tangency slack keeps the profile and the
// axis within OCC_CONFUSION while removing the degenerate torus band.

import type { DisposeScope } from './disposeScope'
import type { OccModule, OccShape, OccSubShape, OccCircle } from './occTypes'
import type { LoopEdge } from '../profileLoops'
import type { PlaneLike } from '../features/shared/planes'
import type { Vec3 } from './primitives'
import { SubShapeDedup } from './primitives'
import { OCC_ANGULAR, OCC_CONFUSION } from '../solverConstants'

const TWO_PI = 2 * Math.PI
const IN_PLANE_TOL = 1e-9
// An axis already collinear to within solver noise keeps its exact numbers so
// existing golden geometry does not drift in the last bits.
const LINE_SNAP_EPS = 1e-11

export type RevolveAxisProfile =
  | { kind: 'face'; face: OccShape }
  | { kind: 'loops'; loops: LoopEdge[][]; plane: PlaneLike }

interface ProfileLine {
  start: Vec3
  end: Vec3
}

interface ProfileArc {
  center: Vec3
  radius: number
  normal: Vec3
  xAxis: Vec3
  yAxis: Vec3
  // True when the closest-point direction from the circle centre toward the
  // axis lies on the trimmed arc, not just on the full circle.
  containsDirection(direction: Vec3): boolean
}

function sub(a: Vec3 | number[], b: Vec3 | number[]): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a: Vec3 | number[], b: Vec3 | number[]): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(a: Vec3 | number[], k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k]
}

function dot(a: Vec3 | number[], b: Vec3 | number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a: Vec3 | number[], b: Vec3 | number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function length(a: Vec3 | number[]): number {
  return Math.hypot(a[0], a[1], a[2])
}

function unit(a: Vec3 | number[]): Vec3 {
  const l = length(a)
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]
}

function distToLine(p: Vec3 | number[], origin: Vec3 | number[], direction: Vec3 | number[]): number {
  const w = sub(p, origin)
  const t = dot(w, direction)
  return length(sub(w, scale(direction, t)))
}

function toWorld(xy: number[], plane: PlaneLike): Vec3 {
  return [
    plane.origin[0] + xy[0] * plane.x_axis[0] + xy[1] * plane.y_axis[0],
    plane.origin[1] + xy[0] * plane.x_axis[1] + xy[1] * plane.y_axis[1],
    plane.origin[2] + xy[0] * plane.x_axis[2] + xy[1] * plane.y_axis[2],
  ]
}

function circleFrame(scope: DisposeScope, circle: OccCircle): {
  center: Vec3
  radius: number
  normal: Vec3
  xAxis: Vec3
  yAxis: Vec3
} {
  const loc = scope.track(circle.Location())
  const center: Vec3 = [loc.X(), loc.Y(), loc.Z()]
  const axis = scope.track(circle.Axis())
  const axisDir = scope.track(axis.Direction())
  const normal: Vec3 = [axisDir.X(), axisDir.Y(), axisDir.Z()]
  const xa = scope.track(circle.XAxis())
  const xd = scope.track(xa.Direction())
  const xAxis: Vec3 = [xd.X(), xd.Y(), xd.Z()]
  const yAxis = unit(cross(normal, xAxis))
  return { center, radius: circle.Radius(), normal, xAxis, yAxis }
}

/** Whether an angle (relative to xAxis around normal) falls in a parameter span. */
function angleInSpan(theta: number, first: number, last: number, tolerance: number): boolean {
  const lo = Math.min(first, last) - tolerance
  const hi = Math.max(first, last) + tolerance
  if (hi - lo >= TWO_PI - 2 * tolerance) return true
  const wrapped = ((theta - lo) % TWO_PI + TWO_PI) % TWO_PI
  return wrapped <= hi - lo
}

function directionTheta(direction: Vec3, arc: { xAxis: Vec3; yAxis: Vec3 }): number {
  return Math.atan2(dot(direction, arc.yAxis), dot(direction, arc.xAxis))
}

function collectFaceProfile(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
): { lines: ProfileLine[]; arcs: ProfileArc[] } {
  const lines: ProfileLine[] = []
  const arcs: ProfileArc[] = []
  const E = oc.TopAbs_ShapeEnum
  const edgeKind = oc.GeomAbs_CurveType.GeomAbs_Line.value
  const circleKind = oc.GeomAbs_CurveType.GeomAbs_Circle.value
  const seen = new SubShapeDedup()
  const exp = scope.track(new oc.TopExp_Explorer_2(face, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  for (; exp.More(); exp.Next()) {
    const raw = scope.track(exp.Current())
    const edge = scope.track(oc.TopoDS.Edge_1(raw))
    if (oc.BRep_Tool.Degenerated(edge)) continue
    // The same edge is seen again when a face carries it on two wires; the
    // topological dedup keeps the snap math deterministic.
    if (!seen.add(edge as OccSubShape)) continue
    const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge))
    const type = ad.GetType().value
    if (type === edgeKind) {
      const p0 = scope.track(ad.Value(ad.FirstParameter()))
      const p1 = scope.track(ad.Value(ad.LastParameter()))
      lines.push({
        start: [p0.X(), p0.Y(), p0.Z()],
        end: [p1.X(), p1.Y(), p1.Z()],
      })
    } else if (type === circleKind) {
      const circle = scope.track(ad.Circle())
      const frame = circleFrame(scope, circle)
      const first = ad.FirstParameter()
      const last = ad.LastParameter()
      const angleTol = Math.max(OCC_ANGULAR, OCC_CONFUSION / Math.max(frame.radius, OCC_CONFUSION))
      arcs.push({
        ...frame,
        containsDirection: (direction) => {
          const theta = directionTheta(direction, frame)
          return angleInSpan(theta, first, last, angleTol)
        },
      })
    }
  }
  return { lines, arcs }
}

function loopArcRange(edge: LoopEdge): { first: number; last: number } | null {
  const center = edge['center']
  const radius = edge['radius']
  if (!Array.isArray(center) || typeof radius !== 'number' || !(radius > 0)) return null
  const a0Deg = (edge['angle_start_deg'] as number | undefined) ?? 0
  const a1Deg = (edge['angle_end_deg'] as number | undefined) ?? 360
  if (Math.abs(a1Deg - a0Deg) >= 360 - 1e-6) {
    return { first: 0, last: TWO_PI }
  }
  let u0 = (a0Deg * Math.PI) / 180
  let u1 = (a1Deg * Math.PI) / 180
  const ccw = (edge['ccw'] as boolean | undefined) ?? true
  if (ccw) {
    if (u1 <= u0) u1 += TWO_PI
  } else {
    if (u0 <= u1) u0 += TWO_PI
    const tmp = u0
    u0 = u1
    u1 = tmp
  }
  return { first: Math.min(u0, u1), last: Math.max(u0, u1) }
}

function collectLoopProfile(
  loops: LoopEdge[][],
  plane: PlaneLike,
): { lines: ProfileLine[]; arcs: ProfileArc[] } {
  const lines: ProfileLine[] = []
  const arcs: ProfileArc[] = []
  const normal = unit(plane.normal)
  const xAxis = unit(plane.x_axis)
  const yAxis = unit(plane.y_axis)
  for (const loop of loops) {
    for (const edge of loop) {
      const kind = String(edge['kind'] ?? '')
      if (kind === 'line') {
        const start = edge['start']
        const end = edge['end']
        if (!Array.isArray(start) || !Array.isArray(end)) continue
        lines.push({
          start: toWorld(start as number[], plane),
          end: toWorld(end as number[], plane),
        })
      } else if (kind === 'arc' || kind === 'circle') {
        const center2d = edge['center']
        const radius = edge['radius']
        if (!Array.isArray(center2d) || typeof radius !== 'number' || !(radius > 0)) continue
        const range = kind === 'circle' ? { first: 0, last: TWO_PI } : loopArcRange(edge)
        if (range === null) continue
        const frame = {
          center: toWorld(center2d as number[], plane),
          radius,
          normal,
          xAxis,
          yAxis,
        }
        const angleTol = Math.max(OCC_ANGULAR, OCC_CONFUSION / Math.max(radius, OCC_CONFUSION))
        arcs.push({
          ...frame,
          containsDirection: (direction) => {
            const theta = directionTheta(direction, frame)
            return angleInSpan(theta, range.first, range.last, angleTol)
          },
        })
      }
    }
  }
  return { lines, arcs }
}

function collectProfile(
  oc: OccModule,
  scope: DisposeScope,
  profile: RevolveAxisProfile,
): { lines: ProfileLine[]; arcs: ProfileArc[] } {
  return profile.kind === 'face'
    ? collectFaceProfile(oc, scope, profile.face)
    : collectLoopProfile(profile.loops, profile.plane)
}

function isCollinearLine(line: ProfileLine, origin: Vec3 | number[], direction: Vec3 | number[]): boolean {
  const segment = sub(line.end, line.start)
  const len = length(segment)
  if (len <= OCC_CONFUSION) return false
  const segDir = scale(segment, 1 / len)
  if (length(cross(segDir, direction)) > OCC_ANGULAR) return false
  return distToLine(line.start, origin, direction) <= OCC_CONFUSION
    && distToLine(line.end, origin, direction) <= OCC_CONFUSION
}

function nearestCircleDirection(
  arc: ProfileArc,
  origin: Vec3 | number[],
  direction: Vec3 | number[],
): { unitDirection: Vec3; centerDistance: number } | null {
  // Only an axis lying in the circle's plane has the R - r nearest distance a
  // sweep of that circle produces.
  if (Math.abs(dot(arc.normal, direction)) > IN_PLANE_TOL) return null
  if (Math.abs(dot(sub(origin, arc.center), arc.normal)) > OCC_CONFUSION) return null
  const w = sub(arc.center, origin)
  const t = dot(w, direction)
  const onAxis = add(origin, scale(direction, t))
  const v = sub(onAxis, arc.center)
  const centerDistance = length(v)
  if (!(centerDistance > 0)) return null
  return { unitDirection: scale(v, 1 / centerDistance), centerDistance }
}

/**
 * Snap a revolve axis onto its profile before the BRepPrimAPI_MakeRevol call.
 *
 * First a profile line edge collinear with the axis (within OCC_CONFUSION and
 * the angular tolerance) becomes the axis; then any circular profile edge the
 * axis is within OCC_CONFUSION of touching is snapped to exact tangency by
 * moving the axis along the circle centre's radial vector. A circle that misses
 * the axis by a tiny positive gap (or crosses it by a tiny sliver) would
 * otherwise make an invalid analytic torus. Anything not within the kernel
 * tolerances is left untouched for the Pappus guard to judge.
 */
export function snapRevolveAxisToProfile(
  oc: OccModule,
  scope: DisposeScope,
  profile: RevolveAxisProfile,
  axisOrigin: Vec3 | number[],
  axisDirection: Vec3 | number[],
): [Vec3, Vec3] {
  let origin: Vec3 = [axisOrigin[0], axisOrigin[1], axisOrigin[2]]
  if (!(length(axisDirection) > 0)) return [origin, unit(axisDirection)]
  let dir = unit(axisDirection)
  const { lines, arcs } = collectProfile(oc, scope, profile)

  let bestLine: ProfileLine | null = null
  let bestLength = 0
  for (const line of lines) {
    if (!isCollinearLine(line, origin, dir)) continue
    const len = length(sub(line.end, line.start))
    if (len > bestLength) {
      bestLength = len
      bestLine = line
    }
  }
  if (bestLine !== null) {
    const seg = sub(bestLine.end, bestLine.start)
    const lineDir = unit(seg)
    const along = dot(lineDir, dir) >= 0 ? lineDir : scale(lineDir, -1)
    // Keep the resolved origin's position along the line (perpendicular foot
    // onto the edge's line) so an already-collinear pick keeps its exact axis
    // numbers and golden geometry stays put; only the perpendicular offset is
    // snapped onto the profile edge.
    const t = dot(sub(origin, bestLine.start), lineDir)
    const snappedOrigin = add(bestLine.start, scale(lineDir, t))
    if (length(sub(snappedOrigin, origin)) > LINE_SNAP_EPS
      || length(sub(along, dir)) > LINE_SNAP_EPS) {
      origin = snappedOrigin
      dir = along
    }
  }

  const shifts: Vec3[] = []
  for (const arc of arcs) {
    const nearest = nearestCircleDirection(arc, origin, dir)
    if (nearest === null) continue
    const slack = nearest.centerDistance - arc.radius
    if (Math.abs(slack) > OCC_CONFUSION || slack === 0) continue
    if (!arc.containsDirection(nearest.unitDirection)) continue
    shifts.push(scale(nearest.unitDirection, arc.radius - nearest.centerDistance))
  }
  if (shifts.length === 0) return [origin, dir]
  for (const shift of shifts) {
    if (length(sub(shift, shifts[0])) > OCC_CONFUSION * 0.01) return [origin, dir]
  }
  return [add(origin, shifts[0]), dir]
}

/** Whether a profile boundary edge touches the revolve axis (a line along it or
 *  a circular arc tangent to it). The Pappus guard uses this to pick the
 *  degenerate-surface sentence over the general mismatch sentence. */
export function profileTouchesRevolveAxis(
  oc: OccModule,
  scope: DisposeScope,
  profile: RevolveAxisProfile,
  axisOrigin: Vec3 | number[],
  axisDirection: Vec3 | number[],
): boolean {
  const dir = unit(axisDirection)
  const origin: Vec3 = [axisOrigin[0], axisOrigin[1], axisOrigin[2]]
  const { lines, arcs } = collectProfile(oc, scope, profile)
  if (lines.some((line) => isCollinearLine(line, origin, dir))) return true
  for (const arc of arcs) {
    const nearest = nearestCircleDirection(arc, origin, dir)
    if (nearest === null) continue
    if (Math.abs(nearest.centerDistance - arc.radius) > OCC_CONFUSION) continue
    if (arc.containsDirection(nearest.unitDirection)) return true
  }
  return false
}
