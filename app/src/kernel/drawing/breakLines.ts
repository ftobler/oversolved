/**
 * The border of a local cut drawn once. Where a cut goes through a part, or
 * down into a hollow of it, one stretch of the border has several edges behind
 * each other: the front rim, the back foot, the next wall's rim. The viewer
 * looks along the walls, so all of them are the same line on paper.
 *
 * The HLR samples each edge for itself and may show only pieces of one, so the
 * lines are compared by their course and what is drawn already is cut out.
 * Plain data in, no OCC.
 */

import type { DvpSegment } from './dvpCodec'

type Point = readonly [number, number]
type Span = [number, number]
type Leg = readonly [Point, Point]

// Steps of a conic. Borders are lines and Bezier curves, so this is a rare one.
const CONIC_STEPS = 256
// Two legs further apart in direction than this cross, whatever their distance.
const ALONG = 0.3

function pointsOf({ curve, params: p }: Pick<DvpSegment, 'curve' | 'params'>): Point[] {
  if (curve === 0) return [[p[0], p[1]], [p[2], p[3]]]
  if (curve === 3) return Array.from({ length: p[0] }, (_, i): Point => [p[1 + i * 2], p[2 + i * 2]])
  const [cx, cy, a, b, turn, t0, t1] = curve === 1 ? [p[0], p[1], p[2], p[2], 0, p[3], p[4]] : p
  return Array.from({ length: CONIC_STEPS + 1 }, (_, i): Point => {
    const t = t0 + ((t1 - t0) * i) / CONIC_STEPS
    const [x, y] = [a * Math.cos(t), b * Math.sin(t)]
    return [cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn)]
  })
}

function legsOf(points: readonly Point[]): Leg[] {
  return points.slice(1).map((to, i): Leg => [points[i], to])
}

function boxOf(points: readonly Point[]): [number, number, number, number] {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x)
    box[1] = Math.min(box[1], y)
    box[2] = Math.max(box[2], x)
    box[3] = Math.max(box[3], y)
  }
  return box
}

function on([from, to]: Leg, t: number): Point {
  return [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1])]
}

/** Where a point falls along a leg, 0 at its start and 1 at its end. */
function along([from, to]: Leg, point: Point): number {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  return ((point[0] - from[0]) * dx + (point[1] - from[1]) * dy) / (dx * dx + dy * dy)
}

/** The stretch of `leg` that `other` runs over, or null. */
function covered(leg: Leg, other: Leg, tolerance: number): Span | null {
  const u = [leg[1][0] - leg[0][0], leg[1][1] - leg[0][1]]
  const v = [other[1][0] - other[0][0], other[1][1] - other[0][1]]
  const lengths = Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1])
  if (lengths === 0 || Math.abs(u[0] * v[1] - u[1] * v[0]) > ALONG * lengths) return null
  const ends = [along(leg, other[0]), along(leg, other[1])]
  const span: Span = [Math.max(0, Math.min(...ends)), Math.min(1, Math.max(...ends))]
  if (span[1] <= span[0]) return null
  const close = span.every((t) => {
    const point = on(leg, t)
    const [x, y] = on(other, Math.min(1, Math.max(0, along(other, point))))
    return Math.hypot(point[0] - x, point[1] - y) <= tolerance
  })
  return close ? span : null
}

/** What is left of a leg between the covered stretches. A gap no longer than
 *  `slack` is where two of them meet. */
function openSpans(spans: Span[], slack: number): Span[] {
  const open: Span[] = []
  let at = 0
  for (const [from, to] of [...spans.sort((a, b) => a[0] - b[0]), [1, 1] as Span]) {
    if (from - at > slack) open.push([at, from])
    at = Math.max(at, to)
  }
  return open
}

/** Each stretch of the border once. `tolerance` is how far the samples of a
 *  curve may be off it. */
export function drawnOnce(lines: readonly DvpSegment[], tolerance: number): DvpSegment[] {
  const reach = 4 * tolerance
  const drawn: { legs: Leg[]; box: [number, number, number, number] }[] = []
  const out: DvpSegment[] = []
  for (const line of lines) {
    const points = pointsOf(line)
    const box = boxOf(points)
    const near = drawn.filter(({ box: other }) => (
      other[0] <= box[2] + reach && other[2] >= box[0] - reach && other[1] <= box[3] + reach && other[3] >= box[1] - reach
    )).flatMap(({ legs }) => legs)
    let whole = true
    const runs: Point[][] = []
    for (const leg of legsOf(points)) {
      const length = Math.hypot(leg[1][0] - leg[0][0], leg[1][1] - leg[0][1])
      if (length === 0) continue
      const spans = near.map(other => covered(leg, other, reach)).filter((span): span is Span => span !== null)
      const open = openSpans(spans, reach / length)
      if (open.length !== 1 || open[0][0] > 0 || open[0][1] < 1) whole = false
      for (const [from, to] of open) {
        const run = runs[runs.length - 1]
        const start = on(leg, from)
        const last = run?.[run.length - 1]
        if (last !== undefined && Math.hypot(last[0] - start[0], last[1] - start[1]) <= reach) run.push(on(leg, to))
        else runs.push([start, on(leg, to)])
      }
    }
    const kept: DvpSegment[] = whole
      ? [line]
      : runs.map(run => (run.length === 2
        ? { ...line, curve: 0, params: run.flat() }
        : { ...line, curve: 3, params: [run.length, ...run.flat()] }))
    for (const one of kept) {
      const course = pointsOf(one)
      drawn.push({ legs: legsOf(course), box: boxOf(course) })
    }
    out.push(...kept)
  }
  return out
}
