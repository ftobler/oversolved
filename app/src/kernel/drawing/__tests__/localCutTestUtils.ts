// Borders, cuts and picture readers shared by the real-OCC local cut suites.

import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection, type DvpSegment } from '../dvpCodec'
import { HLR_BREAK, type LocalCutFrame, type ProjectionNote, type Vec3, type ViewFrame } from '../types'
import { FRAMES } from './projectTestUtils'

export type P = [number, number]

/** A smooth closed line through the points, one Bezier piece between two. */
export function loop(points: P[]): LocalCutFrame['boundary'] {
  const n = points.length
  const at = (i: number) => points[(i + n) % n]
  const third = (i: number): P => [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]
  return points.map((a, i) => {
    const b = at(i + 1)
    const [ta, tb] = [third(i), third(i + 1)]
    return [a, [a[0] + ta[0], a[1] + ta[1]], [b[0] - tb[0], b[1] - tb[1]], b]
  })
}

/** The point of a border piece at `t`, from 0 at its start to 1 at its end. */
export function pieceAt(piece: LocalCutFrame['boundary'][number], t: number): P {
  let poles = piece.map(([x, y]): P => [x, y])
  while (poles.length > 1) {
    poles = poles.slice(1).map(([x, y], i): P => [
      poles[i][0] + t * (x - poles[i][0]),
      poles[i][1] + t * (y - poles[i][1]),
    ])
  }
  return poles[0]
}

/** `count` points of a wavy line around a centre, the way a hand draws one. */
export function wavy([x, y]: P, radius: number, count: number): P[] {
  return Array.from({ length: count }, (_, i): P => {
    const angle = (2 * Math.PI * i) / count
    const r = radius * (i % 2 === 0 ? 1 : 0.85)
    return [x + r * Math.cos(angle), y + r * Math.sin(angle)]
  })
}

export function rect([x0, y0]: P, [x1, y1]: P): LocalCutFrame['boundary'] {
  const corners: P[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
  return corners.map((corner, i) => [corner, corners[(i + 1) % 4]])
}

/** A cut towards the viewer of `frame`, down to `depth` along the way to him. */
export function cutIn(
  frame: ViewFrame,
  depth: number,
  boundary: LocalCutFrame['boundary'],
  uncut?: string[],
): LocalCutFrame {
  const normal = frame.dir.map(value => -value) as Vec3
  return { origin: normal.map(value => value * depth) as Vec3, normal, boundary, ...(uncut ? { uncut } : {}) }
}

/** The same in the front view. */
export function openAt(z: number, boundary: LocalCutFrame['boundary'], uncut?: string[]): LocalCutFrame {
  return cutIn(FRAMES.front, z, boundary, uncut)
}

export interface Picture {
  view: DvpProjection
  notes: ProjectionNote[]
}

export async function project(
  spec: Record<string, unknown>,
  base: ViewFrame,
  cuts: LocalCutFrame[],
  unitScale = 1,
): Promise<Picture> {
  const frame: ViewFrame = { ...base, ...(cuts.length > 0 ? { cuts } : {}) }
  const result = await projectViews(spec, undefined, [frame], [], unitScale)
  if (result === null) throw new Error('OCC unavailable')
  return { view: decodeDvp(result.projections[0]), notes: result.notes }
}

export function front(spec: Record<string, unknown>, ...cuts: LocalCutFrame[]): Promise<Picture> {
  return project(spec, FRAMES.front, cuts)
}

export const isBreak = (segment: DvpSegment) => (segment.cls & HLR_BREAK) !== 0

/** Points along a drawn curve, ends included. */
export function pointsOf(curve: number, p: readonly number[], steps = 8): P[] {
  if (curve === 0) return [[p[0], p[1]], [p[2], p[3]]]
  if (curve === 3) return Array.from({ length: p[0] }, (_, i): P => [p[1 + i * 2], p[2 + i * 2]])
  const [a, b, turn, from, to] = curve === 1 ? [p[2], p[2], 0, p[3], p[4]] : [p[2], p[3], p[4], p[5], p[6]]
  return Array.from({ length: steps + 1 }, (_, i): P => {
    const t = from + ((to - from) * i) / steps
    const [x, y] = [a * Math.cos(t), b * Math.sin(t)]
    return [p[0] + x * Math.cos(turn) - y * Math.sin(turn), p[1] + x * Math.sin(turn) + y * Math.cos(turn)]
  })
}

/** The hatched area, holes taken off. */
export function regionArea(view: DvpProjection, body?: number): number {
  let area = 0
  for (const region of view.regions ?? []) {
    if (body !== undefined && region.body !== body) continue
    for (const { outer, curves } of region.loops) {
      const ring = curves.flatMap(curve => pointsOf(curve.curve, curve.params).slice(0, -1))
      const signed = ring.reduce((sum, [x, y], i) => {
        const [nx, ny] = ring[(i + 1) % ring.length]
        return sum + (x * ny - nx * y) / 2
      }, 0)
      area += outer ? Math.abs(signed) : -Math.abs(signed)
    }
  }
  return area
}

export function lengthOf(segments: readonly DvpSegment[]): number {
  return segments.reduce((sum, { curve, params }) => {
    const points = pointsOf(curve, params, 200)
    return sum + points.slice(1).reduce((all, [x, y], i) => all + Math.hypot(x - points[i][0], y - points[i][1]), 0)
  }, 0)
}

/** How far a point is from the nearest drawn piece. */
export function distanceTo(segments: readonly DvpSegment[], [x, y]: P): number {
  let best = Infinity
  for (const { curve, params } of segments) {
    const points = pointsOf(curve, params, 400)
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]]
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
      const length2 = dx * dx + dy * dy
      const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / length2))
      best = Math.min(best, Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y))
    }
  }
  return best
}
