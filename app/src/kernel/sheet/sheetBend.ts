// The sheet bend's 2D flat-frame checks: clip the sketch line to the panel
// outline, place the bend strip, and test the strip against the panel's holes,
// forms, rips and existing bends. Everything here works in the panel's flat
// frame (the same coordinates the recognizer's panel loops and bend zones use).

import type { FlatCurve, FlatLoop, Rigid3, Vec2, Vec3 } from './sheetTypes'

export type { Vec2 }

export const add2 = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]]
export const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
export const scale2 = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s]
export const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1]
export const cross2 = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0]
export const len2 = (a: Vec2): number => Math.hypot(a[0], a[1])
export const unit2 = (a: Vec2): Vec2 => {
  const l = len2(a)
  if (l < 1e-12) throw new Error('Sheet bend: a direction collapsed to zero')
  return [a[0] / l, a[1] / l]
}
export const dist2 = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])
export const lerp2 = (a: Vec2, b: Vec2, t: number): Vec2 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
]

/** Apply the model's rigid world-to-flat transform and keep the 2D part. */
export function toFlatPoint(toFlat: Rigid3, p: Vec3): Vec2 {
  const r = toFlat.rot
  const t = toFlat.trans
  return [
    r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + t[0],
    r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + t[1],
  ]
}

function curvePoints(curve: FlatCurve): Vec2[] {
  if (curve.kind === 'line') return [curve.a, curve.b]
  if (curve.kind === 'arc') {
    const sweep = curve.end_angle - curve.start_angle
    const steps = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 18)))
    const out: Vec2[] = []
    for (let i = 0; i <= steps; i++) {
      const a = curve.start_angle + (sweep * i) / steps
      out.push([curve.centre[0] + curve.radius * Math.cos(a), curve.centre[1] + curve.radius * Math.sin(a)])
    }
    return out
  }
  return curve.poles.map((p) => [p[0], p[1]] as Vec2)
}

/** A flat loop as a closed polygon, without a duplicated closing point. */
export function sampleFlatLoop(loop: FlatLoop): Vec2[] {
  const out: Vec2[] = []
  for (const curve of loop) {
    for (const p of curvePoints(curve)) {
      const last = out[out.length - 1]
      if (last === undefined || dist2(last, p) > 1e-9) out.push(p)
    }
  }
  if (out.length > 1 && dist2(out[0], out[out.length - 1]) <= 1e-9) out.pop()
  return out
}

export function polygonArea(poly: readonly Vec2[]): number {
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum / 2
}

export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    const crosses = (a[1] > p[1]) !== (b[1] > p[1])
    if (crosses && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside
    }
  }
  return inside
}

function pointSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub2(b, a)
  const ap = sub2(p, a)
  const denom = dot2(ab, ab)
  const t = denom > 0 ? Math.max(0, Math.min(1, dot2(ap, ab) / denom)) : 0
  return dist2(p, add2(a, scale2(ab, t)))
}

export function pointOnPolygonBoundary(p: Vec2, poly: readonly Vec2[], tol: number): boolean {
  for (let i = 0; i < poly.length; i++) {
    if (pointSegmentDistance(p, poly[i], poly[(i + 1) % poly.length]) <= tol) return true
  }
  return false
}

function orientation(a: Vec2, b: Vec2, c: Vec2): number {
  return cross2(sub2(b, a), sub2(c, a))
}

function onSegment(a: Vec2, b: Vec2, p: Vec2, tol: number): boolean {
  return pointSegmentDistance(p, a, b) <= tol
}

export function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2, tol = 1e-9): boolean {
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)
  const eps = tol * Math.max(1, dist2(a, b), dist2(c, d))
  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps))
    && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) return true
  if (Math.abs(o1) <= eps && onSegment(a, b, c, tol)) return true
  if (Math.abs(o2) <= eps && onSegment(a, b, d, tol)) return true
  if (Math.abs(o3) <= eps && onSegment(c, d, a, tol)) return true
  if (Math.abs(o4) <= eps && onSegment(c, d, b, tol)) return true
  return false
}

/** Whether two closed polygons overlap or touch. */
export function polygonsOverlap(a: readonly Vec2[], b: readonly Vec2[], tol = 1e-7): boolean {
  if (a.length < 3 || b.length < 3) return false
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i]
    const a1 = a[(i + 1) % a.length]
    for (let j = 0; j < b.length; j++) {
      const b0 = b[j]
      const b1 = b[(j + 1) % b.length]
      if (segmentsIntersect(a0, a1, b0, b1, tol)) return true
    }
  }
  if (pointInPolygon(a[0], b) || pointOnPolygonBoundary(a[0], b, tol)) return true
  if (pointInPolygon(b[0], a) || pointOnPolygonBoundary(b[0], a, tol)) return true
  return false
}

/** The chord of the finite segment p0 -> p1 inside a simple polygon, as
 *  parameters along the segment, or null when the segment does not cross the
 *  panel from edge to edge. */
export function clipLineToPolygon(
  p0: Vec2,
  p1: Vec2,
  poly: readonly Vec2[],
  tol: number,
): { t0: number; t1: number } | null {
  const d = sub2(p1, p0)
  if (len2(d) <= tol) return null
  const strictlyInside = (p: Vec2): boolean =>
    pointInPolygon(p, poly) && !pointOnPolygonBoundary(p, poly, tol)
  if (strictlyInside(p0) || strictlyInside(p1)) return null
  const ts: number[] = [0, 1]
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const e = sub2(b, a)
    const denom = cross2(d, e)
    if (Math.abs(denom) <= 1e-12) continue
    const t = cross2(sub2(a, p0), e) / denom
    const u = cross2(sub2(a, p0), d) / denom
    if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
      ts.push(Math.max(0, Math.min(1, t)))
    }
  }
  ts.sort((a, b) => a - b)
  const uniq: number[] = []
  for (const t of ts) {
    if (uniq.length === 0 || t - uniq[uniq.length - 1] > 1e-7) uniq.push(t)
  }
  const intervals: [number, number][] = []
  for (let i = 0; i + 1 < uniq.length; i++) {
    const t0 = uniq[i]
    const t1 = uniq[i + 1]
    if (t1 - t0 <= 1e-9) continue
    const mid = lerp2(p0, p1, (t0 + t1) / 2)
    if (pointInPolygon(mid, poly) && !pointOnPolygonBoundary(mid, poly, tol)) {
      intervals.push([t0, t1])
    }
  }
  if (intervals.length !== 1) return null
  return { t0: intervals[0][0], t1: intervals[0][1] }
}

function clipHalfPlane(
  poly: readonly Vec2[],
  origin: Vec2,
  normal: Vec2,
  keepPositive: boolean,
  tol: number,
): Vec2[] {
  if (poly.length === 0) return []
  const signed = (p: Vec2): number => dot2(sub2(p, origin), normal)
  const inside = (s: number): boolean => keepPositive ? s >= -tol : s <= tol
  const out: Vec2[] = []
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i]
    const nxt = poly[(i + 1) % poly.length]
    const sc = signed(cur)
    const sn = signed(nxt)
    const inCur = inside(sc)
    const inNxt = inside(sn)
    if (inCur) out.push(cur)
    if (inCur !== inNxt) {
      const t = sc / (sc - sn)
      out.push(lerp2(cur, nxt, t))
    }
  }
  return out
}

/** The panel outline clipped to the bend strip between dMin and dMax along
 *  `movingDir` from `lineStart`. */
export function stripPolygon(
  outer: readonly Vec2[],
  lineStart: Vec2,
  movingDir: Vec2,
  dMin: number,
  dMax: number,
  tol: number,
): Vec2[] {
  const atMin = add2(lineStart, scale2(movingDir, dMin))
  const atMax = add2(lineStart, scale2(movingDir, dMax))
  const lower = clipHalfPlane(outer, atMin, movingDir, true, tol)
  return clipHalfPlane(lower, atMax, movingDir, false, tol)
}
