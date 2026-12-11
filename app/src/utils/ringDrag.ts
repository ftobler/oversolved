// The rotation-ring drag law, shared by the assembly triad and the section
// plane's rings.
//
// Pure, framework-free and canvas-free: the caller supplies a world ray and the
// ring's pose, and gets the swing the pointer has made since the press. Both
// editors must turn their plane the same way, so there is one copy of the
// unwrap/snap/datum rules here rather than two that could drift apart.
//
// The swing is measured in SCREEN space: the cursor's bearing about the ring's
// projected centre, which is what the user is actually looking at and aiming by.
// The old law intersected the ray with the ring's own world plane, and a plane
// seen at a shallow angle turns a few pixels into many world units: at 10
// degrees off edge-on, 6 degrees of cursor became 31 degrees of part, and a
// cursor visibly inside the ring reported an arm outside it. The plane law stays
// as the fallback for a caller with no camera to project with, where it is
// well-conditioned by construction (a face-on ring).
//
// A drag is a change of bearing rather than an absolute angle: the bearing at
// the press is subtracted, so grabbing a ring anywhere reads zero.
import {
  dot, intersectRayPlane, signedAngleAbout, sub, unwrapAngle,
  type Ray,
} from '@/utils/gizmoMath'
import { datumAngle, snapArmedAtRadius, snapSwing } from '@/utils/gizmoAngleSnap'
import { GIZMO_PIXELS, RING_RADIUS } from '@/utils/gizmoPickGeometry'
import type { Vec3 } from '@/utils/transform3d'

/**
 * What the screen-space law needs from a camera, gathered per pointer sample.
 * The projection is handed in rather than a camera so this module stays
 * THREE-free and a test can use a hand-written orthographic projection.
 */
export interface RingScreenInput {
  // The pointer, in CSS pixels with y down (the canvas's own frame).
  cursor: [number, number]
  // Projects a world point into the same pixels. Null when the point cannot be
  // projected, in which case this sample cannot measure anything.
  project: (point: Vec3) => [number, number] | null
  // The camera's forward direction. It decides which way a screen sweep turns
  // the ring: seen from the back, the same sweep is the opposite rotation.
  viewForward: Vec3
}

export interface RingDragState {
  // The ring's rotation axis, which is also the normal of the drag plane.
  axis: Vec3
  // The ring's centre: the pivot every bearing is measured about.
  origin: Vec3
  // Where the pointer first met the ring, relative to the centre. The plane
  // fallback measures from this arm, so a drag is relative to the press and
  // never accumulates drift across a long one.
  startArm: Vec3
  // The raw unwrapped total since the press. The snap is applied on top of it,
  // never fed back into it: resolving the next reading from a tick instead of
  // from where the cursor is would let a snap capture the drag.
  swing: number
  // The bearing the dial reads from, fixed at the press.
  datum: number
  // The last published snap and arm state. Both feed their gate's hysteresis, so
  // an unchanged cursor cannot toggle either one.
  snapped: boolean
  armed: boolean
  // Fixed at the press when the caller could project the ring; null keeps the
  // world-plane fallback. One law per drag: mixing them mid-gesture would jump.
  screen: { startBearing: number; facing: number } | null
}

export interface RingDragMove {
  // The swing to apply: the snapped angle, or the raw one when free.
  swing: number
  datum: number
  snapped: boolean
  // Whether snapping is in play at all: false once the cursor is pulled
  // outside the ring. Distinct from `snapped`, which is this frame's outcome.
  snapArmed: boolean
}

// The drawn ring's radius in CSS pixels. The triad and the section rings are
// both scaled so one gizmo unit is GIZMO_PIXELS on screen, so this is the circle
// the user aims at at any zoom.
const RING_PIXELS = RING_RADIUS * GIZMO_PIXELS

// Inside this fraction of the ring's radius the bearing is held. The angle
// about a point is undefined at the point and numerically useless near it, and
// the whole hub is inside the snap gate, so a cursor drifting across the centre
// would otherwise spin the part by an arbitrary amount per sample.
const DEAD_ZONE_FRACTION = 0.25

/** The cursor's bearing about the pivot, y up, so a positive sweep is CCW. */
function bearingOf(pivot: [number, number], cursor: [number, number]): number {
  return Math.atan2(pivot[1] - cursor[1], cursor[0] - pivot[0])
}

/** +1 when the axis points at the camera, so a CCW screen sweep turns it forward. */
function facingOf(axis: Vec3, viewForward: Vec3): number {
  return dot(axis, viewForward) < 0 ? 1 : -1
}

function screenStateAt(
  screen: RingScreenInput,
  origin: Vec3,
  axis: Vec3,
): { startBearing: number; facing: number } | null {
  const pivot = screen.project(origin)
  if (!pivot) return null
  return {
    startBearing: bearingOf(pivot, screen.cursor),
    facing: facingOf(axis, screen.viewForward),
  }
}

/**
 * Start a ring drag. Null when there is no bearing to measure: neither a
 * screen projection nor a ray that meets the ring's plane.
 */
export function beginRingDrag(
  ray: Ray,
  origin: Vec3,
  axis: Vec3,
  reference: Vec3,
  screen?: RingScreenInput,
): RingDragState | null {
  const hit = intersectRayPlane(ray, origin, axis)
  const screenState = screen ? screenStateAt(screen, origin, axis) : null
  if (!hit && !screenState) return null
  // A grazing ring may have no plane hit at all; the screen law does not need
  // one, and the datum then falls back to a tick at zero.
  const startArm: Vec3 = hit ? sub(hit, origin) : [0, 0, 0]
  return {
    axis,
    origin,
    startArm,
    swing: 0,
    datum: datumAngle(signedAngleAbout(axis, reference, startArm)),
    // The press lands on the ring, and a swing of zero is on a tick.
    snapped: true,
    armed: true,
    screen: screenState,
  }
}

/** One screen-space sample: the bearing about the projected pivot. */
function moveScreenRingDrag(
  state: RingDragState,
  screen: RingScreenInput,
): RingDragMove | null {
  if (!state.screen) return null
  const pivot = screen.project(state.origin)
  if (!pivot) return null
  const distance = Math.hypot(screen.cursor[0] - pivot[0], screen.cursor[1] - pivot[1])
  if (distance >= RING_PIXELS * DEAD_ZONE_FRACTION) {
    const reading = state.screen.facing * (bearingOf(pivot, screen.cursor) - state.screen.startBearing)
    state.swing = unwrapAngle(reading, state.swing)
  }
  const armed = snapArmedAtRadius(distance, RING_PIXELS, state.armed)
  const snap = snapSwing(state.swing, armed, state.snapped)
  state.snapped = snap.snapped
  state.armed = armed
  return { swing: snap.angle, datum: state.datum, snapped: snap.snapped, snapArmed: armed }
}

/**
 * Advance a drag by one pointer sample. Mutates `state.swing` (the running raw
 * total, which is what the next sample unwraps against) and returns the angle
 * to apply. Null when this sample cannot be measured, in which case the gesture
 * must simply leave the plane where it is.
 *
 * `gizmoWorldScale` is the world size of one gizmo unit right now, which the
 * world-plane fallback needs to know where the drawn circle is. It is read per
 * move so a camera dolly mid-drag cannot leave the gate and the visible circle
 * disagreeing; omitting it leaves snapping armed there. The screen law does not
 * use it: the drawn ring is a fixed number of pixels across at any zoom.
 *
 * `screen` is required by a drag that opened with one and ignored by a drag that
 * did not, so a gesture always measures the same way from press to release.
 */
export function moveRingDrag(
  state: RingDragState,
  ray: Ray,
  gizmoWorldScale?: number,
  screen?: RingScreenInput,
): RingDragMove | null {
  if (state.screen) return screen ? moveScreenRingDrag(state, screen) : null

  const hit = intersectRayPlane(ray, state.origin, state.axis)
  if (!hit) return null
  const arm = sub(hit, state.origin)
  state.swing = unwrapAngle(signedAngleAbout(state.axis, state.startArm, arm), state.swing)
  const armed = gizmoWorldScale === undefined
    || snapArmedAtRadius(
      Math.hypot(arm[0], arm[1], arm[2]),
      RING_RADIUS * gizmoWorldScale,
      state.armed,
    )
  const snap = snapSwing(state.swing, armed, state.snapped)
  state.snapped = snap.snapped
  state.armed = armed
  return { swing: snap.angle, datum: state.datum, snapped: snap.snapped, snapArmed: armed }
}
