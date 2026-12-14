/**
 * The rows a Shift+click adds to a list's selection: every row from the anchor
 * to the clicked row, inclusive, in the list's display order. Display order is
 * what the user sees, so a range follows the tree as drawn (built-ins first,
 * rolled-back rows included) rather than any document key order.
 *
 * An anchor the list no longer draws (its row was deleted since the last click)
 * cannot span a stale range: the clicked row alone is added, which is the same
 * answer as a Shift+click without an anchor.
 */
export function rangeBetween(
  order: readonly string[],
  anchor: string,
  target: string,
): string[] {
  const targetIndex = order.indexOf(target)
  if (targetIndex < 0) return []
  const anchorIndex = order.indexOf(anchor)
  if (anchorIndex < 0) return [target]
  const from = Math.min(anchorIndex, targetIndex)
  const to = Math.max(anchorIndex, targetIndex)
  return order.slice(from, to + 1)
}
