import { TIP_EDGE, TIP_GAP } from './tooltipText'

export interface QuickDocTipPlacement {
  left: number
  top: number
  side: 'left' | 'below'
}

type Size = { width: number; height: number }

// The last word goes to the near edge: a tip larger than the window keeps its
// start (the title) readable and runs off the far side.
function clamp(start: number, size: number, extent: number): number {
  return Math.max(TIP_EDGE, Math.min(start, extent - TIP_EDGE - size))
}

/**
 * Where the quick-doc tip goes: beside its card, top on the icon's top, so it
 * never covers the form it explains. A window too narrow for that puts it under
 * the icon instead. Pure, so the rule is tested without a layout engine.
 */
export function quickDocTipPlacement(
  anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>,
  card: Pick<DOMRect, 'left'>,
  tip: Size,
  viewport: Size,
): QuickDocTipPlacement {
  const beside = card.left - TIP_GAP - tip.width
  if (beside >= TIP_EDGE) {
    return { left: beside, top: clamp(anchor.top, tip.height, viewport.height), side: 'left' }
  }
  return {
    left: clamp(anchor.left, tip.width, viewport.width),
    top: clamp(anchor.bottom + TIP_GAP, tip.height, viewport.height),
    side: 'below',
  }
}
