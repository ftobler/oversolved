// Pure axis-aligned bounds helpers shared by the B-rep face-bounds walk and
// the select predicates: a conic's exact sweep-aware extents and an adaptive
// exact-curve bound for fallback curves. No OCC runtime import, so the select
// engine can import this leaf without pulling the kernel in.

import type { Vec3 } from '@/utils/vec3'
import { DEFAULT_MEASURE_TOLERANCE } from './measureTolerance'

/** An axis-aligned world box, the representation published on FaceData and
 *  EdgeDataSpline and read by select's `within` predicate. */
export interface Bounds3 {
  min: Vec3
  max: Vec3
}

const TWO_PI = 2 * Math.PI
const FULL_TURN_TOL = 1e-9
/** The tolerance `edgeToGeom` uses to classify a circle edge as full when its
 *  parameter span is near zero or near a full turn. */
export const CIRCLE_SPAN_TOL = 1e-4

/** The sweep to hand a conic bounds reader for a circle edge. A full circle
 *  edge can arrive with a near-zero parameter span (edgeToGeom still calls it
 *  `kind: 'circle'`); map that span to a full turn while passing real partial
 *  synthetic sweeps through unchanged. */
export function circleSweep(angleStart: number, angleEnd: number): {
  angle_start: number
  angle_end: number
} {
  if (Math.abs(angleEnd - angleStart) < CIRCLE_SPAN_TOL) {
    return { angle_start: 0, angle_end: TWO_PI }
  }
  return { angle_start: angleStart, angle_end: angleEnd }
}

/** The adaptive spline bounds tolerance is the `within` predicate's absolute
 *  floor (1e-6): the resulting box is padded by it on every side, so a point
 *  on a borderline stays consistent with a `within` comparison that already
 *  allows the same floor. */
export const SPLINE_BOUNDS_TOL = DEFAULT_MEASURE_TOLERANCE.abs
/** 16 levels caps a uniform circle/helix of roughly 2000 mm radius at this
 *  tolerance; a 2-turn radius-10 helix converges well inside it. The depth is
 *  a subdivision count, so the leaf ceiling is 2^16 intervals. */
export const SPLINE_BOUNDS_MAX_DEPTH = 16

export interface SplineBoundsLimits {
  tolerance?: number
  maxDepth?: number
}

/** A curve adaptor's evaluation slice, satisfied by BRepAdaptor_Curve. */
export interface CurveValueReader {
  Value(u: number): { X(): number; Y(): number; Z(): number; delete(): void }
}

function normalize(v: readonly number[]): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  if (len < 1e-15) return [0, 0, 0]
  return [v[0] / len, v[1] / len, v[2] / len]
}

function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** The union of two boxes, or `b` when `a` is absent. */
export function unionBounds(a: Bounds3 | null, b: Bounds3): Bounds3 {
  if (a === null) return { min: [...b.min] as Vec3, max: [...b.max] as Vec3 }
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  }
}

/** The box around a finite point list, or null when the list is empty. */
export function boundsOfPoints(points: readonly (readonly number[])[]): Bounds3 | null {
  if (points.length === 0) return null
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const p of points) {
    for (let i = 0; i < 3; i++) {
      if (p[i] < min[i]) min[i] = p[i]
      if (p[i] > max[i]) max[i] = p[i]
    }
  }
  return { min, max }
}

/** Whether the stationary angle `target` lifted by a multiple of 2pi lands
 *  inside the closed sweep [lo, hi]. The lift must not be shorter than `lo`. */
function stationaryInSweep(target: number, lo: number, hi: number): boolean {
  let k = Math.ceil((lo - target) / TWO_PI)
  let u = target + k * TWO_PI
  if (u < lo - 1e-12) {
    k += 1
    u = target + k * TWO_PI
  }
  return u <= hi + 1e-12
}

/**
 * Exact world-axis bounds of a conic sweep. The point is
 * `C + a cos(u) X + b sin(u) Y`, with `Y = normalize(axis x X)`, so coordinate
 * i is `C_i + A_i cos u + B_i sin u` where `A_i = a X_i`, `B_i = b Y_i`.
 * Its maximum sits at `u = atan2(B_i, A_i)`, its minimum one pi later; each
 * is used only when a 2pi lift falls inside [min(start, end), max(start, end)].
 * Otherwise that side's extreme is the larger/smaller endpoint. A sweep at
 * least a full turn minus 1e-9 contains both stationary angles. A coordinate
 * with A_i = B_i = 0 is constant and takes its endpoint value.
 */
export function conicBounds(c: {
  center: readonly number[]
  axis: readonly number[]
  x_axis: readonly number[]
  a: number
  b: number
  angle_start: number
  angle_end: number
}): Bounds3 {
  const x = normalize(c.x_axis)
  const y = normalize(cross(c.axis, c.x_axis))
  const lo = Math.min(c.angle_start, c.angle_end)
  const hi = Math.max(c.angle_start, c.angle_end)
  const full = hi - lo >= TWO_PI - FULL_TURN_TOL
  const min: Vec3 = [0, 0, 0]
  const max: Vec3 = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const A = c.a * x[i]
    const B = c.b * y[i]
    const C = c.center[i]
    if (full) {
      const amp = Math.hypot(A, B)
      min[i] = C - amp
      max[i] = C + amp
      continue
    }
    const at = (u: number): number => C + A * Math.cos(u) + B * Math.sin(u)
    const f0 = at(c.angle_start)
    const f1 = at(c.angle_end)
    let loValue = Math.min(f0, f1)
    let hiValue = Math.max(f0, f1)
    if (A !== 0 || B !== 0) {
      const amp = Math.hypot(A, B)
      const uMax = Math.atan2(B, A)
      if (stationaryInSweep(uMax, lo, hi)) hiValue = C + amp
      if (stationaryInSweep(uMax + Math.PI, lo, hi)) loValue = C - amp
    }
    min[i] = loValue
    max[i] = hiValue
  }
  return { min, max }
}

function pointSegmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]
  const denom = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]
  const t = denom > 0 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / denom)) : 0
  const q: Vec3 = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

/**
 * Adaptive exact-curve bounds over [u0, u1] for the fallback curve types
 * (B-spline, Bezier, parabola, hyperbola): evaluate endpoints and the midpoint
 * of each subinterval, subdividing while the midpoint (or a quarter probe that
 * guards a symmetric interval whose midpoint returns to the chord) deviates
 * from the chord's segment by more than `tolerance`. Every evaluated point,
 * leaf midpoints included, enters the union. The deviation is checked BEFORE
 * the depth cap: a span already within tolerance at the cap is converged,
 * while one still wider returns null (no bounds) rather than underestimating.
 *
 * The guarantee is over sampled points within `tolerance` of the curve, not a
 * proof over unsampled points. The returned box is padded by `tolerance` on
 * each side so a `within` query at the absolute floor stays consistent.
 */
export function adaptiveCurveBounds(
  curve: CurveValueReader,
  u0: number,
  u1: number,
  limits: SplineBoundsLimits = {},
): Bounds3 | null {
  const tol = limits.tolerance ?? SPLINE_BOUNDS_TOL
  const maxDepth = limits.maxDepth ?? SPLINE_BOUNDS_MAX_DEPTH
  const valueAt = (u: number): Vec3 => {
    const p = curve.Value(u)
    const out: Vec3 = [p.X(), p.Y(), p.Z()]
    p.delete()
    return out
  }
  const p0 = valueAt(u0)
  const p1 = valueAt(u1)
  const points: Vec3[] = [p0, p1]
  let failed = false
  const walk = (a: number, b: number, pa: Vec3, pb: Vec3, depth: number): void => {
    if (failed) return
    const mid = (a + b) / 2
    const pm = valueAt(mid)
    points.push(pm)
    let split = pointSegmentDistance(pm, pa, pb) > tol
    if (!split) {
      // A symmetric multi-turn helix returns the interval midpoint onto the
      // chord even though the curve bulges far away. Probe the quarters before
      // accepting convergence; they become the child midpoints on a split.
      const q1 = valueAt((a + mid) / 2)
      const q3 = valueAt((mid + b) / 2)
      points.push(q1, q3)
      split = pointSegmentDistance(q1, pa, pb) > tol || pointSegmentDistance(q3, pa, pb) > tol
    }
    if (!split) return
    if (depth >= maxDepth) {
      failed = true
      return
    }
    walk(a, mid, pa, pm, depth + 1)
    walk(mid, b, pm, pb, depth + 1)
  }
  walk(u0, u1, p0, p1, 0)
  if (failed) return null
  const raw = boundsOfPoints(points)
  if (raw === null) return null
  return {
    min: [raw.min[0] - tol, raw.min[1] - tol, raw.min[2] - tol],
    max: [raw.max[0] + tol, raw.max[1] + tol, raw.max[2] + tol],
  }
}
