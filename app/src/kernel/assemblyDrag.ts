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
import { invertTransform, makeTransform, rotateVector, type Vec3 } from '../utils/transform3d'
import { KIND_SPHERICAL, settleOnMates, softRecord, type SolveFrom } from './dragRows'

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

/** A pull that leaves the grab point this close to its seed, as a share of how
 *  far the drag had already brought it, went nowhere. */
const STALLED = 1e-3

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
 * It starts from the document's poses, so a drag taken back ends where it began
 * and a linkage pulled past its stroke comes back with the pointer; started from
 * where it stands, at full stretch, it would have no slope to leave by. The one
 * pose that start cannot answer is a part pulled exactly half a turn round: no
 * slope there either, and the part would fall back to the document's pose for a
 * tick. Only then is the pull tried from where this drag has brought the parts.
 */
export function solveGrabDrag(
  seeds: Float64Array,
  fixedMask: Uint8Array,
  records: readonly MateWireRecord[],
  drag: GrabDragPart,
  solve: SolveFrom,
): DecodedMateOutput {
  const rows = [...records, grabRecord(drag)]
  const grabbedAt = (params: Float64Array): Vec3 => {
    const o = drag.part * 7
    return applyToPoint(
      makeTransform([params[o], params[o + 1], params[o + 2]], [params[o + 3], params[o + 4], params[o + 5], params[o + 6]]),
      drag.localGrab,
    )
  }
  const pullFrom = (start: Float64Array): DecodedMateOutput =>
    settleOnMates(solve(seeds, fixedMask, rows, start), seeds, fixedMask, records, solve)

  const answer = pullFrom(seeds)
  const left = distance(grabbedAt(seeds), grabbedAt(answer.paramsSolved))
  const came = distance(grabbedAt(seeds), grabbedAt(drag.current))
  if (left > STALLED * came) return answer
  const onward = pullFrom(drag.current)
  const miss = (out: DecodedMateOutput) => distance(grabbedAt(out.paramsSolved), drag.target)
  return miss(onward) < miss(answer) ? onward : answer
}
