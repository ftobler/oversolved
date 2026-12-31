import { describe, it, expect } from 'vitest'
import { anchoredChipPlacement } from '../anchoredChipPlacement'
import { TIP_EDGE, TIP_GAP } from '../tooltipText'

const VIEWPORT = { width: 800, height: 600 }
const ANCHOR = { left: 100, top: 100, bottom: 124, width: 24 }
const CHIP = { width: 80, height: 28 }

describe('anchoredChipPlacement', () => {
  it('centres the chip under the anchor with the gap', () => {
    expect(anchoredChipPlacement(ANCHOR, CHIP, VIEWPORT)).toEqual({
      left: 112,
      top: ANCHOR.bottom + TIP_GAP,
      above: false,
    })
  })

  it('clamps against both window edges', () => {
    const left = anchoredChipPlacement({ left: 0, top: 100, bottom: 124, width: 24 }, CHIP, VIEWPORT)
    expect(left.left).toBe(CHIP.width / 2 + TIP_EDGE)
    const right = anchoredChipPlacement({ left: 790, top: 100, bottom: 124, width: 20 }, CHIP, VIEWPORT)
    expect(right.left).toBe(VIEWPORT.width - CHIP.width / 2 - TIP_EDGE)
  })

  it('flips above the anchor when there is no room below', () => {
    const anchor = { left: 100, top: 570, bottom: 594, width: 24 }
    expect(anchoredChipPlacement(anchor, CHIP, VIEWPORT)).toEqual({
      left: 112,
      top: anchor.top - TIP_GAP - CHIP.height,
      above: true,
    })
  })

  it('stays below when both sides fit', () => {
    const anchor = { left: 100, top: 200, bottom: 224, width: 24 }
    expect(anchoredChipPlacement(anchor, CHIP, VIEWPORT).above).toBe(false)
  })

  it('keeps the gap and edge margins', () => {
    const below = anchoredChipPlacement(ANCHOR, CHIP, VIEWPORT)
    expect(below.top - ANCHOR.bottom).toBe(TIP_GAP)
    // A chip taller than the room above it pins to the edge rather than off
    // the top of the window.
    expect(anchoredChipPlacement(ANCHOR, { width: 80, height: 700 }, VIEWPORT).top).toBe(TIP_EDGE)
    expect(anchoredChipPlacement(ANCHOR, { width: 80, height: 700 }, VIEWPORT).above).toBe(true)
  })
})
