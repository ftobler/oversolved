import { describe, expect, it } from 'vitest'
import { isLostRelease } from '@/utils/pointerAbstraction'

describe('isLostRelease', () => {
  it.each([
    ['mouse', 0, true],
    ['mouse', 1, false],
    ['mouse', 2, true],  // the right button alone does not hold a drag
    ['mouse', 3, false],
    ['pen', 0, true],
    ['pen', 1, false],
    // A finger's move is its contact, whatever the buttons say.
    ['touch', 0, false],
    ['touch', 1, false],
  ] as const)('reads a %s move with buttons %i as %s', (pointerType, buttons, lost) => {
    expect(isLostRelease(pointerType, buttons)).toBe(lost)
  })
})
