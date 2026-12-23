// The wire pieces both live drags are built from: the body grab
// (kernel/assemblyDrag.ts) and the triad (kernel/poseDrag.ts).

import { canonicalPerp } from '@/utils/mateOrientation'
import type { Vec3 } from '@/utils/transform3d'
import type { DecodedMateOutput, MateWireRecord } from './solveAssembly'

// Wire codes (mate.rs MateKind::to_u8, AnchorKind::to_u8) a request is built from.
export const KIND_SPHERICAL = 1
export const KIND_PARALLEL = 2
const ANCHOR_POINT = 6

// The wire codes (mate.rs MateKind::to_u8) of the mates a request carries along.
const KIND_FIXED = 0
const KIND_SLIDING = 3
const KIND_ROTATING = 4
const KIND_SLIDING_ROTATING = 5
const KIND_TANGENTIAL = 6
export const KIND_COPY_ROTATION = 7
const KIND_PLANE_DISTANCE = 8

/** Mates that weld two parts into one rigid body. */
export const WELDS: ReadonlySet<number> = new Set([KIND_FIXED])

/** Mates that hold one part ON another, so carrying one carries the other. A
 *  parallel neighbour is only aligned with it: carried, it would sweep across
 *  the scene for a turn it can answer in place. */
export const JOINTS: ReadonlySet<number> = new Set([
  KIND_FIXED, KIND_SPHERICAL, KIND_SLIDING, KIND_ROTATING, KIND_SLIDING_ROTATING, KIND_TANGENTIAL,
  KIND_PLANE_DISTANCE,
])

export const isPinned = (mask: Uint8Array, part: number): boolean => ((mask[part >> 3] >> (part & 7)) & 1) === 1

/** The movable parts reached from `part` through mates of `kinds`, itself included. */
export function companions(
  part: number, kinds: ReadonlySet<number>, records: readonly MateWireRecord[], mask: Uint8Array, count: number,
): Set<number> {
  const movable = (b: number) => b >= 0 && b < count && !isPinned(mask, b)
  const group = new Set([part])
  // A Set visits what is added to it while it is walked, so this is the closure.
  for (const at of group) {
    for (const m of records) {
      if (!kinds.has(m.kindCode)) continue
      const next = m.bodyA === at ? m.bodyB : m.bodyB === at ? m.bodyA : -1
      if (movable(next)) group.add(next)
    }
  }
  return group
}

/**
 * Row scale of a drag request.
 *
 * A soft quadratic objective trades error against the real mates: least squares
 * of both rows at weight `s` leaves the real row off by about `s^2` of the
 * unreachable distance (a constrained part stretches toward the cursor by that
 * much). So the weight is chosen small enough that the real mates hold (1e-3
 * against a weight-1 mate is a factor 1e6), while a direction the mates leave
 * free still tracks the pointer. What is left of the error grows with the
 * distance to the pointer, which has no bound, so a drag still ends on a solve
 * of the real mates alone (`settleOnMates`).
 *
 * 1e-3 rather than 1e-4: solver-core adds a Tikhonov seed anchor (`mu`, a pull
 * toward the seed) that is the same order as `s^2` at 1e-4, so a free part
 * settles halfway to the cursor (measured 52%). At 1e-3 the seed anchor no
 * longer competes.
 */
export const DRAG_WEIGHT = 1e-3

/** The encoded mate solve, from the start pose it is given. */
export type SolveFrom = (
  seeds: Float64Array, fixedMask: Uint8Array, records: readonly MateWireRecord[], start: Float64Array,
) => DecodedMateOutput

/** One soft row set from the assembly frame (pinned at identity, so its side is
 *  world space) to a part. */
export function softRecord(
  kindCode: number,
  frame: { part: number; point: Vec3; axis: Vec3 },
  part: { part: number; point: Vec3; axis: Vec3 },
): MateWireRecord {
  return {
    kindCode,
    bodyA: frame.part, bodyB: part.part,
    anchorKindA: ANCHOR_POINT, anchorKindB: ANCHOR_POINT,
    pointA: frame.point, axisA: frame.axis,
    pointB: part.point, axisB: part.axis,
    flip: false, offset: [0, 0, 0], ratio: 1, radius: 0, angle: 0,
    limitMin: 0, limitMax: 0, limitMinSet: false, limitMaxSet: false, angleSet: false,
    perpA: canonicalPerp(frame.axis), perpB: canonicalPerp(part.axis),
    weight: DRAG_WEIGHT,
  }
}

/**
 * The real mates alone, solved from where the request left the parts, so a drag
 * is drawn on its mates and a residual names a mate that is really broken.
 * The answer starts the descent; the seeds stay the document's, the reference
 * for `moved` and for a gear's turn. What the request moved along a free
 * direction is kept: the solver's anchor pulls toward the start.
 *
 * One known gap: a gear pair of a ratio other than 1 stalls where its driven
 * part has turned a full 360 degrees, and this solve cannot step off that cut.
 */
export function settleOnMates(
  answer: DecodedMateOutput,
  seeds: Float64Array,
  fixedMask: Uint8Array,
  mates: readonly MateWireRecord[],
  solve: SolveFrom,
): DecodedMateOutput {
  // Nothing to hold to: the request was met on its own.
  if (mates.length === 0) return { ...answer, mateResiduals: new Float64Array(0), limitFlags: new Uint8Array(0) }
  return solve(seeds, fixedMask, mates, answer.paramsSolved)
}
