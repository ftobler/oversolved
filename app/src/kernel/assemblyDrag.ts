// The drag objective for interactive part manipulation, viewport-free.
//
// Dragging a part in real CAD is rigid, not a ragdoll: the grabbed part follows
// the constraints, never stretching toward a cursor its mates cannot reach. So a
// drag is not "pin the part where the pointer is" -- it is "ask the solver to
// bring the grabbed POINT under the cursor, subject to every mate", and then draw
// whatever pose the solver returns.
//
// That is the body grab. The triad asks for a pose rather than a point and is
// solved by kernel/poseDrag.ts.
//
// This module builds that objective and runs the solve. It owns three pieces the
// viewport only feeds pointer data into:
//   - capture:   the model-space point under the cursor at drag start
//                (captureGrabPoint), so the objective is stable as the part moves
//   - objective: a soft point coincidence that pulls the grab point to the cursor
//                (grabRecord), whose rotation price (the solver's seed anchor
//                weighs a spin by the lever the grab point swings) makes a FREE
//                body translate to reach the target and only a
//                rotation-constrained one turn (the crank/piston split)
//   - solve:     solveGrabDrag, the pull beside the real mates, then the real
//                mates alone
//
// Nothing three.js or React reaches here; everything is plain vectors and records.

import type { Transform3D } from '../types/cad'
import type { DecodedMateOutput, MateWireRecord } from './solveAssembly'
import { invertTransform, makeTransform, rotateTransformAboutPoint, rotateVector, type Vec3 } from '../utils/transform3d'
import { companions, JOINTS, KIND_SPHERICAL, settleOnMates, softRecord, type SolveFrom } from './dragRows'

/** The gesture half of a body grab: a point of the part, and where the pointer
 *  is dragging it. */
export interface DragObjective {
  handle: string
  // Tells a grab from the triad's `turn` and `slide` in a LiveDrag.
  kind: 'grab'
  // The grabbed point in the part's local frame (captureGrabPoint output), so
  // it rides the part through the solve.
  localGrab: Vec3
  // The world point the grab point is being pulled to (the live cursor).
  target: Vec3
}

/** What a body grab asks of the live solve. */
export interface GrabDrag extends DragObjective {
  // Where this drag has brought the parts, keyed by handle; empty before its
  // first solve lands, and a part left out stands at its seed.
  current: Record<string, Transform3D>
}

/** `GrabDrag` over part indices, the form the wire works in. */
export interface GrabDragPart extends Pick<DragObjective, 'localGrab' | 'target'> {
  part: number
  // The assembly frame's part: pinned at identity, so it carries world points.
  frame: number
  current: Float64Array
}

/** Apply a rigid transform to a point: rotate, then translate. */
function applyToPoint(t: Transform3D, p: Vec3): Vec3 {
  const r = rotateVector([t.qx, t.qy, t.qz, t.qw], p)
  return [r[0] + t.tx, r[1] + t.ty, r[2] + t.tz]
}

// Position then quaternion per part, the wire's layout.
const BPB = 7

const positionAt = (p: Float64Array, part: number): Vec3 => [p[part * BPB], p[part * BPB + 1], p[part * BPB + 2]]

const poseAt = (p: Float64Array, part: number): Transform3D => {
  const o = part * BPB
  return makeTransform(positionAt(p, part), [p[o + 3], p[o + 4], p[o + 5], p[o + 6]])
}

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/**
 * The model-space point a world grab lands on, given the part's world pose at
 * drag start. Captured once so the objective stays fixed to the part: a grab on
 * the rim keeps pulling the rim however the part later turns, which is what makes
 * dragging a wheel's edge a crank turn rather than a shove at the hub.
 */
export function captureGrabPoint(worldGrab: Vec3, partWorld: Transform3D): Vec3 {
  return applyToPoint(invertTransform(partWorld), worldGrab)
}

/** A pull ending this close to the pointer, as a share of the way it had to
 *  come, has reached it: the seed anchor always leaves a little of the way. */
const REACHED = 1e-2

/** How much closer to the pointer another start must end to be preferred. Near 1:
 *  a pointer out of reach leaves a miss that hides most of what a start gains. */
const CLOSER = 0.99

/** The turn, in radians, that takes a stretched linkage off its dead centre: too
 *  small to see on a part that is free to keep it. */
const NUDGE = 2e-3

/** A part turned this far in one tick, in radians, reads as a jump. */
const JUMP = 0.35

/** How much further from the pointer an answer may end to spare a jump. */
const SPARED = 1.25

// A point coincidence never reads an axis; the wire carries a unit one.
const UNREAD_AXIS: Vec3 = [0, 0, 1]

/**
 * The soft objective that drives a drag: a point coincidence between the grabbed
 * part's grab point and the world point at the cursor.
 *
 * A single point is deliberate over a positional pin on the whole part:
 * translation-priority falls out of the solver's seed anchor. A free body
 * reaches the target by sliding (the anchor prices a spin by the lever the grab
 * point swings, so a large lever no longer turns the part), while a body whose
 * translation is spent (revolute/pinned) can only turn to close the gap, which
 * reads as the drag applying a moment.
 */
export function grabRecord(drag: Omit<GrabDragPart, 'current'>): MateWireRecord {
  return softRecord(
    KIND_SPHERICAL,
    { part: drag.frame, point: drag.target, axis: UNREAD_AXIS },
    { part: drag.part, point: drag.localGrab, axis: UNREAD_AXIS },
  )
}

/**
 * Solve one body grab tick. The grabbed part is NOT pinned: it solves like any
 * other body, so its pose is the constraint-respecting one, never the raw
 * cursor. The pull bends the mates a little on the way, in proportion to how far
 * out of reach the cursor is, so the reply is the solve of the real mates alone
 * from there: exact on its mates, one residual per mate.
 *
 * It starts from the document's poses, so a drag taken back ends where it began.
 * Where that misses the pointer, the descent may have run into a pose with no
 * slope on the way (a crank half a turn round, a linkage at dead centre), and
 * where it meets it, a linkage may have folded the other way since the last tick.
 * Both are tried again from where this drag has brought the parts. That pose can
 * be a dead centre itself, which nothing leaves without a nudge.
 */
export function solveGrabDrag(
  seeds: Float64Array,
  fixedMask: Uint8Array,
  records: readonly MateWireRecord[],
  drag: GrabDragPart,
  solve: SolveFrom,
): DecodedMateOutput {
  const rows = [...records, grabRecord(drag)]
  const grabbedAt = (params: Float64Array): Vec3 => applyToPoint(poseAt(params, drag.part), drag.localGrab)
  const missOf = (params: Float64Array): number => distance(grabbedAt(params), drag.target)
  const pullFrom = (start: Float64Array): DecodedMateOutput =>
    settleOnMates(solve(seeds, fixedMask, rows, start), seeds, fixedMask, records, solve)

  const reached = REACHED * missOf(seeds)
  const answer = pullFrom(seeds)
  const miss = missOf(answer.paramsSolved)
  const jumps = largestTurn(drag.current, answer.paramsSolved) > JUMP
  // Nothing but the mates can hold a part back from the pointer.
  if (records.length === 0 || (miss <= reached && !jumps)) return answer

  const onward = pullFrom(drag.current)
  const onwardMiss = missOf(onward.paramsSolved)
  const goOn = onwardMiss < CLOSER * miss || (jumps && onwardMiss <= Math.max(reached, SPARED * miss))
  const [best, bestMiss] = goOn ? [onward, onwardMiss] : [answer, miss]
  const stood = distance(grabbedAt(drag.current), grabbedAt(onward.paramsSolved)) <= REACHED * missOf(drag.current)
  if (bestMiss <= reached || !stood) return best

  const linkage = companions(drag.part, JOINTS, records, fixedMask, seeds.length / BPB)
  // Which way it is nudged decides the fold it comes back in: the document's.
  const freed = [NUDGE, -NUDGE]
    .map(by => pullFrom(nudged(drag.current, linkage, by)))
    .filter(out => missOf(out.paramsSolved) < CLOSER * bestMiss)
    .sort((a, b) => largestTurn(answer.paramsSolved, a.paramsSolved) - largestTurn(answer.paramsSolved, b.paramsSolved))
  return freed[0] ?? best
}

/** The largest turn, in radians, any part makes between two poses. */
function largestTurn(from: Float64Array, to: Float64Array): number {
  let most = 0
  for (let o = 3; o < from.length; o += BPB) {
    const dot = Math.abs(from[o] * to[o] + from[o + 1] * to[o + 1] + from[o + 2] * to[o + 2] + from[o + 3] * to[o + 3])
    most = Math.max(most, 2 * Math.acos(Math.min(1, dot)))
  }
  return most
}

/** The parts of `linkage` turned a little, one after the other opposite ways: it
 *  unfolds only if its links turn apart. The axis is none a sketch would use, so
 *  a hinge along any of them feels it. */
function nudged(params: Float64Array, linkage: ReadonlySet<number>, first: number): Float64Array {
  const out = Float64Array.from(params)
  const k = 1 / Math.sqrt(3)
  let by = first
  for (const part of linkage) {
    const t = rotateTransformAboutPoint(poseAt(params, part), [k, k, k], by, positionAt(params, part))
    out.set([t.tx, t.ty, t.tz, t.qx, t.qy, t.qz, t.qw], part * BPB)
    by = -by
  }
  return out
}
