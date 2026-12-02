// The flat view's line patterns, kept pure: the bend-zone dashes, the centre
// dash-dot and the cross on a form marker are geometry, so they are tested
// without a canvas.

import type { Vec3 } from '@/kernel/sheet/sheetTypes'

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

/** The two arms of the centre cross on a form marker, sized from its outline. */
export function crossSegments(centre: Vec3, half: number): Segment[] {
  return [
    [[centre[0] - half, centre[1], centre[2]], [centre[0] + half, centre[1], centre[2]]],
    [[centre[0], centre[1] - half, centre[2]], [centre[0], centre[1] + half, centre[2]]],
  ]
}
