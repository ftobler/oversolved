// The splash gauge's motion, kept pure so it is testable without frames.
//
// The real load reports in coarse steps: nothing while the solvers start, the
// OCC download by bytes (instant from a warm cache), then one jump to
// compiling. Shown as is, the wave sat still and then leapt, and its teeth
// were rarely inside the letters long enough to be seen. So the gauge has two
// parts. While loading, the fill heads for the larger of the real fraction and
// a fake floor that creeps up on its own, both kept below FINISH_FROM, and it
// eases toward that target instead of stepping. Once ready, the last stretch
// from wherever the fill is up to full is a timed move of SPLASH_FINISH_MS, so
// the end of the load is always seen to complete at the same pace.

// Where loading hands over to the finish: the last fifth of the wave's travel
// belongs to the finish alone.
export const FINISH_FROM = 0.8

// The fake floor approaches FINISH_FROM and never passes it. FAKE_TAU_MS is
// its time constant, so it is about two thirds of the way there after that long.
export const FAKE_TAU_MS = 2500

// The easing toward the loading target: a jump is mostly made up in a few
// tenths of a second, quick enough to follow, slow enough to read as motion.
export const EASE_TAU_MS = 100
// Closer than this the fill snaps onto its target: under half a viewBox unit
// of wave travel, which no one can see.
const SNAP = 0.005

// The finish: the timed move from the fill at ready up to full.
export const SPLASH_FINISH_MS = 600
// The splash stays up this much longer at full, so the filled mark is seen
// before the app replaces it.
export const SPLASH_FULL_LINGER_MS = 120

/** The fake floor after `elapsedMs` of loading. */
export function fakeFloor(elapsedMs: number): number {
  return FINISH_FROM * (1 - Math.exp(-Math.max(0, elapsedMs) / FAKE_TAU_MS))
}

/**
 * What the loading fill heads for: the real fraction scaled into the loading
 * stretch, or the fake floor, whichever is further.
 */
export function loadingTarget(real: number, elapsedMs: number): number {
  const scaled = Math.min(1, Math.max(0, real)) * FINISH_FROM
  return Math.max(scaled, fakeFloor(elapsedMs))
}

/**
 * One easing step from `current` toward `target` over `dtMs`. Snaps when close,
 * so a fill that has caught up stops creeping by fractions.
 */
export function easeToward(current: number, target: number, dtMs: number): number {
  if (dtMs <= 0) return current
  const next = target + (current - target) * Math.exp(-dtMs / EASE_TAU_MS)
  return Math.abs(target - next) < SNAP ? target : next
}

/**
 * The finish: from the fill at ready (`from`) up to full over
 * SPLASH_FINISH_MS, eased in and out so it starts from the loading motion and
 * settles on full.
 */
export function finishFill(from: number, elapsedMs: number): number {
  const t = Math.min(1, Math.max(0, elapsedMs / SPLASH_FINISH_MS))
  // Quadratic ease-in-out: 2t^2 up to the midpoint, its mirror after.
  const eased = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2
  return from + (1 - from) * eased
}
