import { useCallback, useEffect, useRef, useState } from 'react'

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
 */
export function useRovingFocus(order: readonly string[], selectedIds: ReadonlySet<string>): RovingFocus {
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const rowRefs = useRef(new Map<string, HTMLElement>())
  const pendingFocusRef = useRef<string | null>(null)
  const prevOrderRef = useRef<readonly string[]>(order)

  const tabStopId = focusedId !== null && order.includes(focusedId)
    ? focusedId
    : order.find(id => selectedIds.has(id)) ?? order[0] ?? null

  const focusRow = useCallback((id: string) => {
    // The target row is already rendered when a key names it, so focus moves
    // now; the pending request only covers a state change the effect below
    // acts on. Setting it when the id is already focused would leave a stale
    // request that a later focus change would wrongly act on, so it is set
    // only when the focused row actually changes.
    rowRefs.current.get(id)?.focus()
    setFocusedId(current => {
      if (current !== id) pendingFocusRef.current = id
      return current === id ? current : id
    })
  }, [])

  const handleRowFocus = useCallback((id: string) => {
    // The row itself was focused, so any pending request for another row is
    // superseded: acting on it would move focus away from the row the user
    // just tabbed or clicked onto.
    pendingFocusRef.current = null
    setFocusedId(current => current === id ? current : id)
  }, [])

  const rowRef = useCallback((id: string) => (element: HTMLElement | null) => {
    if (element === null) rowRefs.current.delete(id)
    else rowRefs.current.set(id, element)
  }, [])

  // A focused row that left the order (deleted) hands focus to the row in its
  // place, then to the previous row. A reorder alone keeps the element, so
  // nothing moves. The previous order is read from the ref, because the state
  // update above must not run before the fallback index is known.
  useEffect(() => {
    const previous = prevOrderRef.current
    prevOrderRef.current = order
    if (focusedId === null || order.includes(focusedId) || order.length === 0) return
    const previousIndex = previous.indexOf(focusedId)
    const fallback = previousIndex >= 0
      ? order[previousIndex] ?? order[previousIndex - 1] ?? order[0]
      : order[0]
    if (fallback !== undefined) {
      pendingFocusRef.current = fallback
      setFocusedId(fallback)
    }
  }, [order, focusedId])

  // Focus lands after the render that restored the row, so the ref map holds
  // the live element. A pending request is consumed once, so a later
  // unrelated render does not steal focus back.
  useEffect(() => {
    const id = pendingFocusRef.current
    if (id === null) return
    pendingFocusRef.current = null
    rowRefs.current.get(id)?.focus()
  }, [focusedId])

  return { focusedId, tabStopId, focusRow, handleRowFocus, rowRef }
}
