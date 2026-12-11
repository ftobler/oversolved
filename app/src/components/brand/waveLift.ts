// The loading mark's gauge, in the mark's viewBox units. The wave's teeth span
// y 150 to 170 unlifted and its grey body fills everything above. At
// WAVE_LIFT_EMPTY the teeth stand fully inside the letters' foot (y 120 to
// 140), so the wave reads as a wave from the first frame; by WAVE_LIFT_FULL the
// tooth roots clear the letters' top (y 60.5), so all the colour shows.
export const WAVE_LIFT_EMPTY = 30
export const WAVE_LIFT_FULL = 110

/** The wave's lift for a progress fraction, clamped to [0, 1]. */
export function waveLift(progress: number): number {
  const p = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
  return WAVE_LIFT_EMPTY + (WAVE_LIFT_FULL - WAVE_LIFT_EMPTY) * p
}
