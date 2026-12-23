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
import { invertTransform, rotateVector, type Vec3 } from '../utils/transform3d'
import { KIND_COPY_ROTATION, KIND_SPHERICAL, settleOnMates, softRecord, type SolveFrom } from './dragRows'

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
  // Where every part stands now, keyed by handle: the last solved poses.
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

/**
 * The model-space point a world grab lands on, given the part's world pose at
 * drag start. Captured once so the objective stays fixed to the part: a grab on
 * the rim keeps pulling the rim however the part later turns, which is what makes
 * dragging a wheel's edge a crank turn rather than a shove at the hub.
 */
export function captureGrabPoint(worldGrab: Vec3, partWorld: Transform3D): Vec3 {
  return applyToPoint(invertTransform(partWorld), worldGrab)
}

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
 * It starts from where the parts stand, not from the document. From the drag's
 * first pose a crank pulled half a turn round has no slope to follow and stays
 * put for a tick, and a linkage can fold the other way between two ticks. The
 * seeds stay the document's, the reference for `moved` and for a gear's turn.
 *
 * Except beside a gear pair of a ratio other than 1: standing past a full turn
 * of its driven part it cannot step back over the cut (see settleOnMates) and
 * would stay stuck for half a turn, where the document's poses lose two ticks.
 */
export function solveGrabDrag(
  seeds: Float64Array,
  fixedMask: Uint8Array,
  records: readonly MateWireRecord[],
  drag: GrabDragPart,
  solve: SolveFrom,
): DecodedMateOutput {
  const uneven = records.some(m => m.kindCode === KIND_COPY_ROTATION && Math.abs(m.ratio) !== 1)
  const start = uneven ? seeds : drag.current
  const pulled = solve(seeds, fixedMask, [...records, grabRecord(drag)], start)
  return settleOnMates(pulled, seeds, fixedMask, records, solve)
}
