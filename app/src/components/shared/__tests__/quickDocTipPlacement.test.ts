import { describe, it, expect } from 'vitest'
import { quickDocTipPlacement } from '../quickDocTipPlacement'

// A card in the right overlay stack and the icon at its header's left end.
const CARD = { left: 900, top: 100 }
const ICON = { left: 912, top: 110, bottom: 130 }
const TIP = { width: 320, height: 200 }
const WINDOW = { width: 1200, height: 800 }

describe('quickDocTipPlacement', () => {
  it('sits a gap left of the card with its top on the icon top', () => {
    expect(quickDocTipPlacement(ICON, CARD, TIP, WINDOW)).toEqual({ left: 574, top: 110, side: 'left' })
  })

  it('takes the left side down to the exact edge margin', () => {
    // 334 - 6 - 320 = 8, the margin itself; one pixel less no longer fits.
    expect(quickDocTipPlacement({ ...ICON, left: 346 }, { ...CARD, left: 334 }, TIP, WINDOW).side).toBe('left')
    expect(quickDocTipPlacement({ ...ICON, left: 345 }, { ...CARD, left: 333 }, TIP, WINDOW).side).toBe('below')
  })

  it('falls back to below the icon when the left has no room', () => {
    const phone = { width: 600, height: 800 }
    expect(quickDocTipPlacement({ ...ICON, left: 32 }, { ...CARD, left: 20 }, TIP, phone))
      .toEqual({ left: 32, top: 136, side: 'below' })
  })

  it('pulls the fallback back inside the right edge', () => {
    const phone = { width: 400, height: 800 }
    expect(quickDocTipPlacement({ ...ICON, left: 212 }, { ...CARD, left: 200 }, TIP, phone))
      .toEqual({ left: 72, top: 136, side: 'below' })
  })

  it('stays inside the bottom edge on either side', () => {
    const low = { left: 912, top: 700, bottom: 720 }
    expect(quickDocTipPlacement(low, CARD, TIP, WINDOW).top).toBe(592)
    expect(quickDocTipPlacement({ ...low, left: 32 }, { ...CARD, left: 20 }, TIP, WINDOW).top).toBe(592)
  })

  it('keeps the start of a tip taller than the window visible', () => {
    expect(quickDocTipPlacement(ICON, CARD, { width: 320, height: 900 }, WINDOW).top).toBe(8)
  })
})
