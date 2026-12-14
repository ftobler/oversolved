import { useCallback, useRef } from 'react'
import { rangeBetween } from '@/components/layout/rowRange'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'

export interface RowRangeSelect {
  // A click without Shift: the row this click names becomes the anchor and the
  // span chain ends. Call before the ordinary toggle, which owns the selection
  // write itself.
  plainClick: (id: string) => void
  // A Shift+click: adds the anchor-to-row range and returns true. False means
  // there was nothing to span from (no anchor and an empty selection), so the
  // caller treats the press as a plain click, which is also what sets the
  // anchor.
  extendTo: (id: string) => boolean
}

// The anchor, the span chain's baseline and its last range are one list's own
// interaction state: a range never crosses from the feature tree into the parts
// list, and neither belongs in the document or the store that both read.
interface SpanState {
  anchor: string | null
  // The selection the first range of this chain was added to. Re-spanning keeps
  // it and replaces only what the chain added.
  base: Set<string> | null
  // The rows the last span added, so the next span can take them back.
  range: string[]
}

/**
 * Shift+click range selection for one left-hand list. `order` is the list's
 * display order of selection ids, which is what a range spans; the caller
 * passes it fresh each render so a reordered or reloaded list spans what the
 * user sees.
 *
 * The span chain survives a re-span because the anchor does not move on
 * Shift+click: a second Shift+click from the same anchor replaces the rows the
 * previous span added instead of growing the selection. A plain click ends the
 * chain, so the next Shift+click starts from whatever that click left.
 */
export function useRowRangeSelect(order: readonly string[]): RowRangeSelect {
  const span = useRef<SpanState>({ anchor: null, base: null, range: [] })

  const plainClick = useCallback((id: string) => {
    span.current = { anchor: id, base: null, range: [] }
  }, [])

  const extendTo = useCallback((id: string): boolean => {
    const store = useSketchEditorStore.getState()
    const current = store.normalSelection
    const { anchor, base, range } = span.current
    // A deleted anchor row cannot span a stale range: the first selected row
    // becomes the anchor, which is the "from first to current" a fresh list
    // gives. With nothing selected either, this press is a plain click.
    const start = anchor !== null && order.includes(anchor)
      ? anchor
      : order.find(row => current.has(row)) ?? null
    if (start === null) return false
    const ids = rangeBetween(order, start, id)
    if (ids.length === 0) return false
    // The baseline is the selection the chain started from: only rows this
    // chain added leave on a re-span, so a pick made elsewhere in between
    // survives too.
    const baseline = base ?? new Set(current)
    const replaced = range.filter(row => !baseline.has(row) && !ids.includes(row))
    store.selectRange(ids, replaced)
    span.current = { anchor: start, base: baseline, range: ids }
    return true
  }, [order])

  return { plainClick, extendTo }
}
