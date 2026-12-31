import { TIP_EDGE, TIP_GAP } from './tooltipText'

export interface AnchoredChipPlacement {
  left: number
  top: number
  above: boolean
}

export interface ChipAnchor {
  left: number
  top: number
  bottom: number
  width: number
}

export interface ChipSize {
  width: number
  height: number
}

export interface ChipViewport {
  width: number
  height: number
}

/**
 * Where a chip centred under its anchor goes: below it with `TIP_GAP`, flipped
 * above when the box has no room below, and clamped inside the window's
 * `TIP_EDGE` margin so an edge control's tip never leaves the screen. Shared
 * by the hover label and the n-gon popover so the two surfaces cannot drift.
 */
export function anchoredChipPlacement(
  anchor: ChipAnchor,
  chip: ChipSize,
  viewport: ChipViewport,
): AnchoredChipPlacement {
  const centre = anchor.left + anchor.width / 2
  const half = chip.width / 2
  const left = Math.min(Math.max(centre, half + TIP_EDGE), viewport.width - half - TIP_EDGE)
  const below = anchor.bottom + TIP_GAP
  const above = anchor.top - TIP_GAP - chip.height
  const fitsBelow = below + chip.height <= viewport.height - TIP_EDGE
  return { left, top: fitsBelow ? below : Math.max(TIP_EDGE, above), above: !fitsBelow }
}
