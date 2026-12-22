import { describe, expect, it } from 'vitest'
import { isRepeatPress } from '../repeatPress'

describe('isRepeatPress', () => {
  const placed = { at: [100, 50] as const, time: 1000 }

  it('takes a quick press within the slop as the double-click it is', () => {
    expect(isRepeatPress(placed, [101, 50], 1200, 0.5)).toBe(true)
  })

  it('lets a distant, a late or a first press start the next placement', () => {
    expect(isRepeatPress(placed, [103, 50], 1200, 0.5)).toBe(false)
    expect(isRepeatPress(placed, [100, 50], 1600, 0.5)).toBe(false)
    expect(isRepeatPress(null, [100, 50], 1200, 0.5)).toBe(false)
  })
})
