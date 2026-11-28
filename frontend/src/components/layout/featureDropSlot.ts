// The one insertion rule the rows lists use. A pointer's vertical position maps
// to a slot from the rows' own rects rather than from the element under the
// cursor, so the gaps between rows, the rollback bar's band and the empty tail
// below the last row all resolve to a slot. The native HTML5 drop read
// `e.target`, which left those bands without a droppable element and the cue
// stuck on the row last hovered.

/** The insertion index for a pointer at `clientY` over the list: the first
 *  row whose vertical midpoint is below the pointer, or the end. Clamped past
 *  the built-ins. Gaps, the rollback bar and the empty tail all resolve: the
 *  rule reads row rects, not the element under the cursor. */
export function slotAt(
  rowRects: ReadonlyArray<{ top: number; height: number }>,
  clientY: number,
  minSlot: number,
): number {
  for (let i = 0; i < rowRects.length; i++) {
    const rect = rowRects[i]
    if (clientY < rect.top + rect.height / 2) return Math.max(i, minSlot)
  }
  return Math.max(rowRects.length, minSlot)
}

/** The order a list renders while `draggedId` is held over `slot`: lift the row
 *  out, then put it back where the slot falls among the rows that remain. The
 *  drop writes that same slot, so the preview and the commit are two readings
 *  of one value and the order the user lets go of is the order they get.
 *
 *  `slot` is the gesture's insertion index in the committed order (0..ids.length,
 *  "before ids[slot]"). The rollback bar needs no case of its own: it holds a
 *  fixed index, and a row dragged down into its slot lands at slot - 1 (above
 *  the bar) while one dragged up lands at slot (below it), which is exactly the
 *  side rule the old edge cue encoded. Ids are unique; an unknown id, or a slot
 *  that is the row's own place or the one just below it, returns the committed
 *  order unchanged. */
export function previewOrder(
  ids: readonly string[],
  draggedId: string,
  slot: number,
): readonly string[] {
  const fromIndex = ids.indexOf(draggedId)
  if (fromIndex < 0) return ids
  const target = Math.max(0, Math.min(slot, ids.length))
  if (target === fromIndex || target === fromIndex + 1) return ids
  const rest = ids.filter(id => id !== draggedId)
  // Removing the row shifts everything after it left by one, so a downward move
  // inserts one place earlier than the slot says.
  const insertAt = fromIndex < target ? target - 1 : target
  return [...rest.slice(0, insertAt), draggedId, ...rest.slice(insertAt)]
}
