// Where a floating panel is drawn. Kept apart from the components so the
// flip/clamp rules are unit tested without a layout: a menu anchored at the raw
// click runs off the window at the bottom and right edges, where its last items
// become unreachable, and a popover hanging from a control does the same at the
// window's edges and when its list is longer than the room beneath the control.

export interface MenuSize {
  width: number
  height: number
}

export interface ViewportSize {
  width: number
  height: number
}

// The edges of the control a popover hangs from (a DOMRect satisfies this).
export interface AnchorRect {
  top: number
  bottom: number
  left: number
  right: number
}

export interface PopoverPlacement {
  left: number
  top: number
  maxHeight: number
}

// The gap kept between the menu and the window edge, in pixels.
export const MENU_MARGIN = 8

// The gap kept between an anchored popover and its anchor, in pixels.
export const POPOVER_GAP = 8

// One axis: `start` is the click coordinate, `extent` the menu's size on that
// axis and `limit` the viewport's. The menu hangs from the pointer while it
// fits, flips to the other side when it does not, and finally pins to the margin
// when neither side fits (a menu larger than the window cannot be shown whole,
// so the leading edge wins and the overflow falls off the far side).
function placeAxis(start: number, extent: number, limit: number, margin: number): number {
  if (start + extent <= limit - margin) return start
  const flipped = start - extent
  if (flipped >= margin) return flipped
  return margin
}

export function clampMenuPosition(
  click: [number, number],
  size: MenuSize,
  viewport: ViewportSize,
  margin: number = MENU_MARGIN,
): [number, number] {
  return [
    placeAxis(click[0], size.width, viewport.width, margin),
    placeAxis(click[1], size.height, viewport.height, margin),
  ]
}

/**
 * Where a popover anchored to a control is drawn, and how tall it may grow.
 *
 * Horizontally its right edge lines up with the anchor's (or, with
 * `align: 'left'`, its left edge does), offset by `gap` and clamped inside the
 * window margins. Vertically it hangs below the anchor when the whole box fits
 * there, otherwise on the side with more room. `maxHeight` is that side's room,
 * so a long list scrolls instead of leaving the window.
 */
export function placeAnchoredPopover(
  anchor: AnchorRect,
  size: MenuSize,
  viewport: ViewportSize,
  opts: { gap?: number; margin?: number; align?: 'left' | 'right' } = {},
): PopoverPlacement {
  const gap = opts.gap ?? POPOVER_GAP
  const margin = opts.margin ?? MENU_MARGIN

  const wanted = opts.align === 'left' ? anchor.left : anchor.right + gap - size.width
  const left = Math.max(margin, Math.min(wanted, viewport.width - margin - size.width))

  const belowRoom = viewport.height - margin - (anchor.bottom + gap)
  const aboveRoom = anchor.top - gap - margin
  // Below is the default: the popover opens downward and only moves up when
  // the room under the anchor is the smaller of the two.
  const placeBelow = size.height <= belowRoom || belowRoom >= aboveRoom
  const maxHeight = Math.max(0, placeBelow ? belowRoom : aboveRoom)
  // A side that cannot show the whole box spills away from the anchor: below
  // keeps the gap and pins its bottom to the margin, above pins its top.
  const top = placeBelow
    ? Math.max(margin, Math.min(anchor.bottom + gap, viewport.height - margin - maxHeight))
    : Math.max(margin, anchor.top - gap - size.height)

  return { left, top, maxHeight }
}
