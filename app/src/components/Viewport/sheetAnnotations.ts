// The flat view's line patterns and palette, kept pure: the centre dash-dot,
// the form cross and the annotation colours are geometry and tokens, so they
// are tested without a canvas.

import type { Vec3 } from '@/kernel/sheet/sheetTypes'
import {
  COLOR_PART_EDGE,
  COLOR_PREVIEW,
  COLOR_PROJECTED,
} from '@/components/Geometry3D/constants'

/** Every colour the flat overlay paints with, keyed by the line family the
 *  component uses, so a test can guard the whole set against the selection
 *  and hover palette. */
export const FLAT_ANNOTATION_COLORS = {
  zone: COLOR_PART_EDGE,
  centre: COLOR_PREVIEW,
  form: COLOR_PROJECTED,
} as const

export type Segment = [Vec3, Vec3]

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k]
}

/**
 * Split a segment into a dash pattern, alternated dash/gap starting with a
 * dash, in world units. The last piece is clipped at `b`, so the pattern never
 * overshoots the line it decorates.
 */
export function patternedSegments(a: Vec3, b: Vec3, pattern: readonly number[]): Segment[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  if (length === 0 || pattern.length === 0 || pattern.every((value) => value <= 0)) return []
  const dir = scale([b[0] - a[0], b[1] - a[1], b[2] - a[2]], 1 / length)
  const out: Segment[] = []
  let at = 0
  let index = 0
  while (at < length) {
    const run = Math.max(0, pattern[index % pattern.length])
    const next = Math.min(length, at + run)
    // Even indices are dashes; odd ones are gaps.
    if (index % 2 === 0 && next > at) out.push([add(a, scale(dir, at)), add(a, scale(dir, next))])
    at = next
    index++
    if (run === 0) break
    // Guard a pattern whose lengths round to zero: one pass over `total` is all
    // the line can carry.
    if (at >= length) break
  }
  return out
}

/** A dash-dot line's pattern: a dash, a gap, a dot, a gap. */
export function dashDotPattern(dash: number, gap: number, dot: number): number[] {
  return [dash, gap, dot, gap]
}

/** The two arms of the centre cross on a form marker, sized from its outline
 *  and laid on the flat plane's own axes (the fixed frame need not be XY). */
export function crossSegments(
  centre: Vec3,
  half: number,
  xAxis: Vec3 = [1, 0, 0],
  yAxis: Vec3 = [0, 1, 0],
): Segment[] {
  return [
    [add(centre, scale(xAxis, -half)), add(centre, scale(xAxis, half))],
    [add(centre, scale(yAxis, -half)), add(centre, scale(yAxis, half))],
  ]
}
