// Shared loop shapes for the profile-loop unit and golden suites.

import type { LoopEdge } from '../profileLoops'

const line = (start: number[], end: number[]): LoopEdge => ({ kind: 'line', start, end })

/** A C: back bar on x = 0, arms reaching to x = w, arm thickness t. Its area
 *  centroid falls in the mouth, outside the loop, which is the probe case. */
export function cShape(w: number, h: number, t: number, back: number): LoopEdge[] {
  const pts = [
    [0, 0], [0, h], [w, h], [w, h - t], [back, h - t], [back, t], [w, t], [w, 0],
  ]
  return pts.map((p, i) => line(p, pts[(i + 1) % pts.length]))
}
