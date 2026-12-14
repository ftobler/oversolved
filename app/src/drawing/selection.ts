// The drawing editor's selection model and pick-to-feature rule. Pure and
// React free so the click, hover, lasso and tree paths share one rule and can
// be tested without the canvas or the browser DOM.

import type { DrawingDoc } from '@/types/generated/drawing'
import type { DrawingPickInfo } from './engine'
import { rangeBetween } from '@/utils/core/rowRange'

export type DrawingSelection = readonly string[]

/** One selectable feature's sheet-space bounding box (x right, y up, mm). */
export interface SelectBox {
  id: string
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** A sheet-space region: the drawn selection rectangle, edges included. */
export interface SelectRegion {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function replace(target: string | readonly string[] | null): DrawingSelection {
  if (target === null) return []
  const ids = typeof target === 'string' ? [target] : target
  return [...new Set(ids)]
}

export function toggle(selection: DrawingSelection, id: string): DrawingSelection {
  return selection.includes(id)
    ? selection.filter(candidate => candidate !== id)
    : [...selection, id]
}

/**
 * Shift-click range: every feature from the anchor to the target in the tree's
 * drawn order, unioned with the current selection. The span itself is the
 * assembly editor's one range rule.
 */
export function range(
  selection: DrawingSelection,
  order: readonly string[],
  anchor: string | null,
  target: string,
): DrawingSelection {
  const span = rangeBetween(order, anchor ?? target, target)
  if (span.length === 0) return selection
  const chosen = new Set<string>(selection)
  for (const id of span) chosen.add(id)
  const ordered = order.filter(id => chosen.has(id))
  for (const id of selection) {
    if (!ordered.includes(id)) ordered.push(id)
  }
  return ordered
}

export function clear(): DrawingSelection {
  return []
}

/** Drop ids a delete or undo removed from the document. */
export function prune(doc: DrawingDoc, selection: DrawingSelection): DrawingSelection {
  const live = new Set(doc.features.map(feature => feature.id))
  const kept = selection.filter(id => live.has(id))
  return kept.length === selection.length ? selection : kept
}

/**
 * The feature a pick stands for: a view primitive names its view, a note or
 * dimension names itself, and the title block names its sheet. Hover and click
 * both resolve through this, so they can never disagree about the target.
 */
export function targetOfPick(info: DrawingPickInfo | null | undefined): string | null {
  if (!info) return null
  if (info.kind === 'note' || info.kind === 'dimension' || info.kind === 'title') {
    return info.feature ?? null
  }
  return info.view ?? info.feature ?? null
}

/**
 * Inclusive window select: a feature is selected only when its whole box lies
 * inside the region, boundary touching included. A box crossing the edge or
 * sitting outside is skipped.
 */
export function lassoSelect(
  boxes: readonly SelectBox[],
  region: SelectRegion,
): string[] {
  const minX = Math.min(region.minX, region.maxX)
  const maxX = Math.max(region.minX, region.maxX)
  const minY = Math.min(region.minY, region.maxY)
  const maxY = Math.max(region.minY, region.maxY)
  const picked: string[] = []
  for (const box of boxes) {
    if (
      box.minX >= minX
      && box.maxX <= maxX
      && box.minY >= minY
      && box.maxY <= maxY
    ) {
      picked.push(box.id)
    }
  }
  return picked
}
