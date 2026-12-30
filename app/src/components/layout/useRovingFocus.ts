import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export interface RovingFocus {
  // The row DOM focus sits on, kept apart from the selection: arrowing through
  // the list moves focus and selection together, but a range selection leaves
  // focus on the row the key last named while the selection spans from the anchor.
  focusedId: string | null
  // The one row that takes the tab: the focused row once the user has arrowed
  // or tabbed into the list, else the first selected row, else the first row.
  tabStopId: string | null
  // Move DOM focus to a row and record it as the focused row.
  focusRow: (id: string) => void
  // The row reports its own focus (a tab or a click landed on it).
  handleRowFocus: (id: string) => void
  // Attach to a row element so focus moves can find it after a render.
  rowRef: (id: string) => (element: HTMLElement | null) => void
}

/**
 * Roving DOM focus for a list of `role="option"` rows: one tab stop, real
 * focus on the row (never `aria-activedescendant`, because rows carry their
 * own buttons that need the pointer focus to land on the row itself), and
 * focus that survives a reorder or a deletion. A deleted focused row falls
 * back to the row that took its place, then to the previous row, so focus
 * never drops to the body while rows remain. The consumer owns the key
 * handling; this hook only owns which row is focused and which is the tab stop.
 *
 * The focused row is stored with the index it held when focus landed, so the
 * effective focused row can be derived during render: a row still in the
 * order keeps focus through a reorder, and a row that left the order hands
 * focus to the row at its old index, then to the previous row. Only the DOM
 * focus itself moves in an effect, never the state.
 */
export function useRovingFocus(order: readonly string[], selectedIds: ReadonlySet<string>): RovingFocus {
  const [focus, setFocus] = useState<{ id: string; index: number } | null>(null)
  const [prevOrder, setPrevOrder] = useState<readonly string[]>(order)
  const rowRefs = useRef(new Map<string, HTMLElement>())

  // The stored index is the position the focused row held when focus landed,
  // which is what a deletion falls back from. A reorder that keeps the row
  // must refresh it, or the fallback would measure from the old position;
  // adjusting state during render keeps the previous order available for the
  // render that first sees the change, and a row that left the order keeps
  // its last index so the fallback reads the previous order's place.
  if (prevOrder !== order) {
    if (focus !== null && order.includes(focus.id) && order.indexOf(focus.id) !== focus.index) {
      setFocus({ id: focus.id, index: order.indexOf(focus.id) })
    }
    setPrevOrder(order)
  }

  const effectiveFocusedId = focus === null
    ? null
    : order.includes(focus.id)
      ? focus.id
      : order.length === 0
        ? null
        : order[focus.index] ?? order[focus.index - 1] ?? order[0] ?? null

  const tabStopId = effectiveFocusedId ?? order.find(id => selectedIds.has(id)) ?? order[0] ?? null

  const focusRow = useCallback((id: string) => {
    const index = order.indexOf(id)
    if (index === -1) return
    // The target row is already rendered when a key names it, so focus moves
    // now; the layout effect below covers a state change that re-renders.
    rowRefs.current.get(id)?.focus()
    setFocus(current => current?.id === id && current.index === index ? current : { id, index })
  }, [order])

  const handleRowFocus = useCallback((id: string) => {
    const index = order.indexOf(id)
    if (index === -1) return
    setFocus(current => current?.id === id && current.index === index ? current : { id, index })
  }, [order])

  const rowRef = useCallback((id: string) => (element: HTMLElement | null) => {
    if (element === null) rowRefs.current.delete(id)
    else rowRefs.current.set(id, element)
  }, [])

  // Focus lands after the render that restored the row, so the ref map holds
  // the live element. A row that takes focus by itself is already focused, so
  // this only moves focus when the effective row changed under it.
  useLayoutEffect(() => {
    if (effectiveFocusedId !== null) rowRefs.current.get(effectiveFocusedId)?.focus()
  }, [effectiveFocusedId])

  return { focusedId: effectiveFocusedId, tabStopId, focusRow, handleRowFocus, rowRef }
}
