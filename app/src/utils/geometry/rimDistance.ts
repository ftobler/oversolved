// PURE LOGIC -- no Three.js, no React, no sketch map.
//
// Where a distance to a whole circle or arc is measured: at the rim, an arc
// counting as its full circle. The solver's row (`Rim` in the Rust residuals)
// holds the same gap; the ghost, the placed dimension and the stored side all
// read it from here.
import type { Point } from '@/types/cad'

/** A round operand by its centre and radius; a point is a rim of radius 0. */
export interface Rim { at: Point, radius: number }

/** Two places closer than this are one: no gap, or a shared centre. */
const TOUCH = 1e-6

export interface RimGap {
  // The two ends of the gap, on the first and the second operand. They fall
  // together where the operands touch or cross: the shortest distance is 0.
  p1: Point
  p2: Point
  // Unit direction the gap is measured along.
  along: Point
  // The solver's stored side: +1 beside each other, -1 one inside the other;
  // for a line, its left or right.
  side: 1 | -1
  // False where the operands touch or cross.
  open: boolean
  // What sits at the other rim's own centre, where no direction is the
  // shortest: a second rim, or a point. Null everywhere else.
  concentric: 'rim' | 'point' | null
}

const along = (from: Point, dir: Point, t: number): Point => [from[0] + dir[0] * t, from[1] + dir[1] * t]

/** The gap between two rims, on the line through their centres. */
export function rimGap(a: Rim, b: Rim): RimGap {
  const dx = b.at[0] - a.at[0]
  const dy = b.at[1] - a.at[1]
  const d = Math.hypot(dx, dy)
  const dir: Point = d > 0 ? [dx / d, dy / d] : [1, 0]
  const side = d >= Math.max(a.radius, b.radius) ? 1 : -1
  const gap = side > 0 ? d - a.radius - b.radius : Math.abs(a.radius - b.radius) - d
  // Beside, the rims face each other; inside, both are read on the side where
  // the inner one is nearest the outer.
  const outward = side > 0 || a.radius >= b.radius ? 1 : -1
  const p1 = along(a.at, dir, outward * a.radius)
  const open = gap > TOUCH
  return {
    p1,
    p2: open ? along(b.at, dir, (side > 0 ? -1 : outward) * b.radius) : [...p1],
    along: dir,
    side,
    open,
    concentric: d > TOUCH ? null : a.radius > 0 && b.radius > 0 ? 'rim' : 'point',
  }
}

/** The gap from a line, extended, to a rim, at a right angle to the line. */
export function lineRimGap(start: Point, end: Point, rim: Rim): RimGap {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const n = Math.hypot(dx, dy)
  const left: Point = n > 0 ? [-dy / n, dx / n] : [1, 0]
  const offset = (rim.at[0] - start[0]) * left[0] + (rim.at[1] - start[1]) * left[1]
  const side = offset < 0 ? -1 : 1
  const gap = Math.abs(offset) - rim.radius
  const p1 = along(rim.at, left, -offset)
  const open = gap > TOUCH
  return { p1, p2: open ? along(p1, left, side * gap) : [...p1], along: left, side, open, concentric: null }
}
