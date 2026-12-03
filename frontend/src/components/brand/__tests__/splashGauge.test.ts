// The splash gauge's motion: while loading, a fake floor keeps the wave moving
// while the real load reports nothing, and neither it nor real progress passes
// FINISH_FROM; easing turns report steps into motion. The last stretch belongs
// to the timed finish, which runs from wherever the fill is to full.
import { describe, it, expect } from 'vitest'
import {
  EASE_TAU_MS,
  FINISH_FROM,
  SPLASH_FINISH_MS,
  easeToward,
  fakeFloor,
  finishFill,
  loadingTarget,
} from '@/components/brand/splashGauge'

describe('splash gauge loading', () => {
  it('creeps from 0 toward the finish line and never reaches it', () => {
    expect(fakeFloor(0)).toBe(0)
    expect(fakeFloor(1000)).toBeGreaterThan(0.2)
    expect(fakeFloor(1000)).toBeLessThan(fakeFloor(3000))
    expect(fakeFloor(60_000)).toBeLessThanOrEqual(FINISH_FROM)
  })

  it('heads for the further of scaled real progress and the fake floor', () => {
    expect(loadingTarget(0, 1000)).toBe(fakeFloor(1000))
    expect(loadingTarget(0.95, 1000)).toBeCloseTo(0.95 * FINISH_FROM)
    // Even a complete load leaves the last stretch to the finish.
    expect(loadingTarget(1, 0)).toBe(FINISH_FROM)
    expect(loadingTarget(5, 0)).toBe(FINISH_FROM)
  })

  it('eases a jump over a few tenths of a second and snaps onto the target', () => {
    const afterOneTau = easeToward(0, FINISH_FROM, EASE_TAU_MS)
    expect(afterOneTau).toBeGreaterThan(0.5 * FINISH_FROM)
    expect(afterOneTau).toBeLessThan(FINISH_FROM)
    let value = 0
    for (let t = 16; t <= 1000; t += 16) value = easeToward(value, FINISH_FROM, 16)
    expect(value).toBe(FINISH_FROM)
  })

  it('stands still for no elapsed time', () => {
    expect(easeToward(0.3, 1, 0)).toBe(0.3)
  })
})

describe('splash gauge finish', () => {
  it('runs from the fill at ready to full over SPLASH_FINISH_MS', () => {
    expect(finishFill(FINISH_FROM, 0)).toBe(FINISH_FROM)
    expect(finishFill(FINISH_FROM, SPLASH_FINISH_MS / 2)).toBeCloseTo((FINISH_FROM + 1) / 2)
    expect(finishFill(FINISH_FROM, SPLASH_FINISH_MS)).toBe(1)
    expect(finishFill(FINISH_FROM, SPLASH_FINISH_MS * 3)).toBe(1)
  })

  it('takes the whole time whatever the fill at ready, rising throughout', () => {
    for (const from of [0, 0.3, FINISH_FROM]) {
      let previous = from
      for (let t = 50; t < SPLASH_FINISH_MS; t += 50) {
        const value = finishFill(from, t)
        expect(value).toBeGreaterThan(previous)
        expect(value).toBeLessThan(1)
        previous = value
      }
    }
  })
})
