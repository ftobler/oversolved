// The dimension kind a placement text point names, independent of the editor
// and the drawing session.

import type { DimKind } from '@/types/generated/drawing'

/** The kind a text point names: a perpendicular drag reads linear, a diagonal
 *  drag reads aligned, the same rule the sketch dimension tool uses. */
export function kindForPlacement(
  a: [number, number] | undefined,
  b: [number, number] | undefined,
  text: [number, number],
): DimKind {
  if (a === undefined || b === undefined) return 'aligned'
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const midpoint: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const ox = text[0] - midpoint[0]
  const oy = text[1] - midpoint[1]
  if (Math.abs(dx) >= Math.abs(dy)) {
    return Math.abs(oy) >= Math.abs(ox) ? 'linear_h' : 'aligned'
  }
  return Math.abs(ox) >= Math.abs(oy) ? 'linear_v' : 'aligned'
}
