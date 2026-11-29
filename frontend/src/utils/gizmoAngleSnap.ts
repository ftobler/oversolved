// PURE LOGIC -- no Three.js, no React refs, no R3F hooks.
// This file must be importable in a plain vitest test without a DOM.
//
// Angular snapping for the assembly triad's rotation rings. What snaps is the
// swing, the rotation delta accumulated since pointer-down, not the cursor's
// absolute bearing: the delta is what the user is authoring and what the part
// receives. The swing arrives already unwrapped (see `unwrapAngle` in
// gizmoMath.ts) and so grows past a full turn without bound, so nothing here may
// reduce it modulo a turn. A 725 degree swing belongs near 720, not near 0.

export const SNAP_STEP_DEG = 15
export const SNAP_TOLERANCE_DEG = 4
/**
 * How far a swing may leave a tick once it is on one. Wider than the entry band
 * on purpose: a cursor resting on the band edge otherwise flips snapped/free on
 * every sample, and the part jumps a whole step back and forth.
 */
export const SNAP_RELEASE_DEG = 6
/**
 * The arm gate's dead band, as fractions of the drawn ring's radius. The grab
 * lands ON the rim, so without it a pixel of drift flips the gate; the gate
 * opens inside `ARM_ENTER_FRACTION` and closes past `ARM_RELEASE_FRACTION`.
 */
export const ARM_ENTER_FRACTION = 0.95
export const ARM_RELEASE_FRACTION = 1.05

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const QUARTER_TURN = Math.PI / 2

export interface SwingSnap {
  // The swing to apply, in radians: the snapped step, or the input untouched.
  angle: number
  snapped: boolean
  // Which multiple of SNAP_STEP_DEG was chosen. Meaningful only when snapped.
  step: number
}

/**
 * Whether snapping is armed for a sample point `sampleRadius` from the ring's
 * centre.
 *
 * "Pull away for precision": drag near the ring and it clicks onto the ticks,
 * pull the cursor out past the ring and it goes free, however close to a tick
 * the angle happens to be. The ring the user can see IS the boundary, which is
 * why the threshold carries the ring's own radius and nothing is drawn for it.
 *
 * `ringRadius` is the drawn ring's radius in the SAME units as `sampleRadius`.
 * The caller owns that conversion: a world-space sample passes the world radius
 * (`RING_RADIUS * gizmoWorldScale`), a screen-space one passes the pixel radius.
 *
 * `wasArmed` is last sample's outcome, so the gate holds a dead band instead of
 * flipping: the press lands on the rim by construction, and the gate must not
 * chatter there. A caller with no previous sample passes false.
 */
export function snapArmedAtRadius(
  sampleRadius: number,
  ringRadius: number,
  wasArmed = false,
): boolean {
  const limit = ringRadius * (wasArmed ? ARM_RELEASE_FRACTION : ARM_ENTER_FRACTION)
  return sampleRadius <= limit
}

/**
 * The swing pulled onto the nearest multiple of SNAP_STEP_DEG when it is within
 * the tolerance band of one, otherwise handed back verbatim.
 *
 * The tolerance band is what makes this read as "it clicks when you drag across
 * the line" rather than a hard quantise; motion between bands stays free, and
 * the returned angle is then the caller's own value so free motion picks up no
 * rounding on the way through.
 *
 * `armed` is a master switch layered OVER that band, not a replacement for it:
 * disarmed, every angle is free; armed, the band decides as it always did. The
 * caller derives it from snapArmedAtRadius.
 *
 * `wasSnapped` is last sample's outcome and widens the band from SNAP_TOLERANCE
 * to SNAP_RELEASE. Entering a snap stays tight so it still reads as clicking
 * onto the line; leaving it takes deliberate motion, so a cursor held on the
 * band edge cannot toggle. The caller passes the state's previous result.
 */
export function snapSwing(swingRad: number, armed = true, wasSnapped = false): SwingSnap {
  const swingDeg = swingRad * RAD_TO_DEG
  const step = Math.round(swingDeg / SNAP_STEP_DEG)
  const targetDeg = step * SNAP_STEP_DEG
  const band = wasSnapped ? SNAP_RELEASE_DEG : SNAP_TOLERANCE_DEG
  if (armed && Math.abs(swingDeg - targetDeg) <= band) {
    return { angle: targetDeg * DEG_TO_RAD, snapped: true, step }
  }
  return { angle: swingRad, snapped: false, step }
}

/**
 * The grab bearing rounded to the nearest quarter turn.
 *
 * The user grabs the ring wherever they happen to click, which is arbitrary;
 * the dial reads its sweep from a quarter turn instead so the datum sits on a
 * clean bearing. A quarter turn is a whole number of steps, so the datum always
 * coincides with a tick.
 */
export function datumAngle(grabArmRad: number): number {
  return Math.round(grabArmRad / QUARTER_TURN) * QUARTER_TURN
}

/** The tick bearings the dial draws, one turn's worth starting at zero. */
export function snapTickAngles(): number[] {
  const count = 360 / SNAP_STEP_DEG
  const ticks: number[] = []
  for (let i = 0; i < count; i++) ticks.push(i * SNAP_STEP_DEG * DEG_TO_RAD)
  return ticks
}
