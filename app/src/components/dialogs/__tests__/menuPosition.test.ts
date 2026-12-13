import { describe, it, expect } from 'vitest'
import { clampMenuPosition, MENU_MARGIN, POPOVER_GAP, placeAnchoredPopover } from '@/components/dialogs/menuPosition'

// The menu is drawn from the click point, so every edge case is a position
// question: keep the anchor while it fits, flip the axis that does not, and pin
// to the margin when the menu is larger than the room on either side.

const viewport = { width: 1000, height: 800 }
const size = { width: 200, height: 300 }

// A 100 x 30 control whose right edge sits at x = 700, so the right-aligned
// popover hangs from 700 + the gap.
const anchor = { top: 100, left: 600, right: 700, bottom: 130 }

describe('clampMenuPosition', () => {
  it('keeps the click point when the menu fits', () => {
    expect(clampMenuPosition([100, 120], size, viewport)).toEqual([100, 120])
  })

  it('flips above the click point when there is no room below', () => {
    // 700 + 300 overflows the 800px viewport, and 700 - 300 is inside.
    expect(clampMenuPosition([100, 700], size, viewport)).toEqual([100, 400])
  })

  it('flips left of the click point when there is no room right', () => {
    expect(clampMenuPosition([900, 100], size, viewport)).toEqual([700, 100])
  })

  it('flips both axes when both edges are close', () => {
    expect(clampMenuPosition([900, 700], size, viewport)).toEqual([700, 400])
  })

  it('clamps to the margin when the menu fits on neither side', () => {
    // A menu taller than the viewport cannot be shown whole; the leading edge
    // wins and the overflow falls off the far side.
    const tall = { width: 200, height: 900 }
    expect(clampMenuPosition([100, 500], tall, viewport)).toEqual([100, MENU_MARGIN])
  })

  it('honours a caller-supplied margin', () => {
    expect(clampMenuPosition([0, 0], size, viewport, 0)).toEqual([0, 0])
    expect(clampMenuPosition([990, 790], size, viewport, 0)).toEqual([790, 490])
  })
})

describe('placeAnchoredPopover', () => {
  it('hangs below the anchor with its right edge past the anchor when it fits', () => {
    // 800 - 8 - (130 + 8) = 654 px of room below, which holds the 300 px box.
    expect(placeAnchoredPopover(anchor, size, viewport)).toEqual({
      left: anchor.right + POPOVER_GAP - size.width,
      top: anchor.bottom + POPOVER_GAP,
      maxHeight: 654,
    })
  })

  it('flips above a button near the bottom of a short window', () => {
    const short = { width: 1000, height: 400 }
    const low = { top: 330, left: 600, right: 700, bottom: 360 }
    // 400 - 8 - 368 = 24 px below is not enough; above has 330 - 8 - 8 = 314.
    expect(placeAnchoredPopover(low, size, short)).toEqual({
      left: anchor.right + POPOVER_GAP - size.width,
      top: low.top - POPOVER_GAP - size.height,
      maxHeight: 314,
    })
  })

  it('pins the left edge to the margin when the anchor is near the left edge', () => {
    const leftEdge = { top: 100, left: 0, right: 50, bottom: 130 }
    const placed = placeAnchoredPopover(leftEdge, size, viewport)
    // The natural -142 would put the popover off screen.
    expect(placed.left).toBe(MENU_MARGIN)
  })

  it('pins the right edge to the margin too, for an anchor at the far right', () => {
    const rightEdge = { top: 100, left: 900, right: 998, bottom: 130 }
    expect(placeAnchoredPopover(rightEdge, size, viewport).left).toBe(viewport.width - MENU_MARGIN - size.width)
  })

  it('chooses the roomier side when neither holds the whole popover', () => {
    const short = { width: 1000, height: 400 }
    // Above has 184 px and below 154 px, so above wins; the box starts at the
    // margin and grows down to the anchor gap.
    expect(placeAnchoredPopover({ top: 200, left: 600, right: 700, bottom: 230 }, size, short)).toEqual({
      left: anchor.right + POPOVER_GAP - size.width,
      top: MENU_MARGIN,
      maxHeight: 184,
    })
  })

  it('keeps the popover below when that side has more room, even unwhole', () => {
    const short = { width: 1000, height: 400 }
    // Below has 254 px, above only 84, so the popover keeps the anchor gap and
    // is capped to the room below.
    const placed = placeAnchoredPopover({ top: 100, left: 600, right: 700, bottom: 130 }, size, short)
    expect(placed).toEqual({
      left: anchor.right + POPOVER_GAP - size.width,
      top: anchor.bottom + POPOVER_GAP,
      maxHeight: 254,
    })
    expect(placed.top).toBeGreaterThanOrEqual(MENU_MARGIN)
    expect(placed.top + placed.maxHeight).toBe(short.height - MENU_MARGIN)
  })

  it('lines its left edge up with the anchor when asked to', () => {
    // A select's menu opens flush under its trigger, not hanging off the
    // trigger's right edge the way a view popover does.
    const placed = placeAnchoredPopover(anchor, size, viewport, { align: 'left' })
    expect(placed.left).toBe(anchor.left)
    expect(placed.top).toBe(anchor.bottom + POPOVER_GAP)
  })

  it('keeps a left-aligned menu inside the right margin', () => {
    const rightEdge = { top: 100, left: 900, right: 998, bottom: 130 }
    expect(placeAnchoredPopover(rightEdge, size, viewport, { align: 'left' }).left)
      .toBe(viewport.width - MENU_MARGIN - size.width)
  })

  it('honours caller-supplied gap and margin', () => {
    const placed = placeAnchoredPopover(anchor, size, viewport, { gap: 0, margin: 0 })
    expect(placed.left).toBe(anchor.right - size.width)
    expect(placed.top).toBe(anchor.bottom)
    expect(placed.maxHeight).toBe(viewport.height - anchor.bottom)
  })
})
