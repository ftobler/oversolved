// A placement tool that stays armed sees the second press of a double-click as
// the start of its next placement. That press is the user's habit, not a new
// pick, so the tools drop one that follows a placement at once and in place.

const REPEAT_PRESS_MS = 500
const REPEAT_PRESS_PIXELS = 4

export interface PlacedPress {
  at: readonly [number, number]
  time: number
}

/** Whether a press at sheet point `at` repeats the press that just placed. */
export function isRepeatPress(
  placed: PlacedPress | null,
  at: readonly [number, number],
  time: number,
  mmPerPx = 0,
): boolean {
  if (placed === null || time - placed.time > REPEAT_PRESS_MS) return false
  return Math.hypot(at[0] - placed.at[0], at[1] - placed.at[1]) <= REPEAT_PRESS_PIXELS * mmPerPx + 1e-9
}
