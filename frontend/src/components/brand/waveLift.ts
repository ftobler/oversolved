// The loading mark's gauge, in the mark's viewBox units. The wave's teeth span
// y 150 to 170 unlifted and its grey body fills everything above, so it covers
// the letters (y 60.5 to 140.5) entirely. Lifting it uncovers the colour from
// the bottom: by WAVE_LIFT_EMPTY the tooth tips sit on the letters' foot, and
// by WAVE_LIFT_FULL the tooth roots clear their top.
export const WAVE_LIFT_EMPTY = 10
export const WAVE_LIFT_FULL = 110

/** The wave's lift for a progress fraction, clamped to [0, 1]. */
export function waveLift(progress: number): number {
  const p = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
  return WAVE_LIFT_EMPTY + (WAVE_LIFT_FULL - WAVE_LIFT_EMPTY) * p
}
