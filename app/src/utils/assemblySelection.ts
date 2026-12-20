// The assembly tree's selection subject and the accessors every reader uses.
//
// The part editor's tree subject and the B-rep entity selection used to live in
// three independent store fields, and "a part and a mate are both selected" was
// representable (the delete path then silently preferred the mate). A tagged
// union makes that state unrepresentable: there is one `subject` slot, and at
// most one of a part handle or a mate id occupies it.
//
// The tree draws two layers beside each other. The SUBJECT stays the single
// manipulation target (the gizmo, the open editor, the viewport context menu and
// Delete all name exactly one), and the ROW SELECTION is the set of rows drawn
// as selected plus the bulk-visibility target list. A plain click sets both to
// the clicked row; a Shift+click widens only the row selection. Widening the
// subject itself would make "the gizmo turns four parts" representable, which is
// what the union exists to prevent.
//
// Pure and React free, so the store can hold both and every consumer reads them
// through the accessors without re-deriving "which selection" by hand.

/** Where a part subject was picked. A viewport pick arms the triad and its
 *  tree row without tinting the whole body; a tree row click or a menu pick
 *  keeps the body tint. Defaults to the tree for every non-viewport path. */
export type AssemblySubjectOrigin = 'tree' | 'viewport'

/** The tree subject. At most one is set; the union is the invariant. */
export type AssemblySubject =
  // `leafPath` is the child handle path inside a rigid sub-assembly, relative to
  // the top-level instance. The subject is always the top handle (that is what
  // moves); the path only narrows the highlight to the child leaf.
  | { kind: 'part'; handle: string; leafPath?: string; from: AssemblySubjectOrigin }
  | { kind: 'mate'; id: string }

/**
 * The tree's row selection: the rows drawn as selected and the targets a bulk
 * visibility command writes. Tagged by the list it belongs to, so a range of
 * mate rows can never be read as part handles: the two lists have their own
 * anchor and never range across each other.
 */
export type AssemblyRowSelection =
  | { kind: 'part'; ids: ReadonlySet<string> }
  | { kind: 'mate'; ids: ReadonlySet<string> }

export interface AssemblySelectionView {
  // Zero or one handle today, a set so widening to multi-part subject selection
  // is local to the accessor.
  parts: ReadonlySet<string>
  mate: string | null
  // The selected child leaf inside the subject handle, or null for the whole
  // instance.
  leafPath: string | null
  // B-rep entities selected for measurement; orthogonal to the subject.
  entities: ReadonlySet<string>
}

// A shared empty set keeps the row accessor allocation-free for the list that
// is not selected.
const NO_ROWS: ReadonlySet<string> = new Set()

/**
 * The one accessor the primary subject's readers use. Pure, no store: the union
 * guarantees a part and a mate can never both be present, so `parts` and `mate`
 * are never simultaneously populated.
 */
export function readSelection(
  subject: AssemblySubject | null,
  entities: ReadonlySet<string>,
): AssemblySelectionView {
  const parts = new Set<string>()
  let mate: string | null = null
  let leafPath: string | null = null
  if (subject !== null) {
    if (subject.kind === 'part') {
      parts.add(subject.handle)
      leafPath = subject.leafPath ?? null
    } else {
      mate = subject.id
    }
  }
  return { parts, mate, leafPath, entities }
}

/**
 * The selected rows of one list. A range in the other list reads as empty,
 * which is what keeps a part span from selecting mate rows (and the reverse),
 * and a null selection (nothing clicked yet) reads as empty for both.
 */
export function readRowSelection(
  selection: AssemblyRowSelection | null | undefined,
  kind: 'part' | 'mate',
): ReadonlySet<string> {
  return selection != null && selection.kind === kind ? selection.ids : NO_ROWS
}

/**
 * The row selection a plain click implies: the one row the primary subject
 * names. Callers that only know the subject (a presentational tree handed no
 * range set, a plain select) read the rows through this rather than rebuilding
 * the tagged shape by hand.
 */
export function primaryRowSelection(subject: AssemblySubject | null): AssemblyRowSelection | null {
  if (subject === null) return null
  return subject.kind === 'part'
    ? { kind: 'part', ids: new Set([subject.handle]) }
    : { kind: 'mate', ids: new Set([subject.id]) }
}

/**
 * The row set a Shift+click lands on: every row of `ids` is added and the rows
 * the chain's previous span added (`replaceRange`) are taken back, so a re-span
 * from the same anchor replaces instead of growing. `current` is the list's own
 * rows; a set of the other list (or none) starts from empty, because a range
 * never carries across lists.
 *
 * Returns null when nothing changes, which lets the store skip the notification
 * exactly as the part editor's `selectRange` does.
 */
export function applyRowRange(
  current: ReadonlySet<string> | null,
  ids: readonly string[],
  replaceRange: readonly string[],
): Set<string> | null {
  const next = new Set<string>(current ?? [])
  let changed = current === null
  for (const id of replaceRange) {
    if (ids.includes(id)) continue
    if (next.delete(id)) changed = true
  }
  for (const id of ids) {
    if (next.has(id)) continue
    next.add(id)
    changed = true
  }
  return changed ? next : null
}

/**
 * Drop the rows a document change retired (a delete, an undo, a reload). A row
 * the live document no longer draws must not stay highlighted, or the next bulk
 * verb would name an instance that is gone. Returns the value it was handed
 * when nothing was pruned, so the store can skip the write, and null when no
 * row survives.
 */
export function pruneRowSelection(
  selection: AssemblyRowSelection | null,
  isLive: (kind: 'part' | 'mate', id: string) => boolean,
): AssemblyRowSelection | null {
  if (selection === null) return null
  const kept = [...selection.ids].filter(id => isLive(selection.kind, id))
  if (kept.length === selection.ids.size) return selection
  if (kept.length === 0) return null
  return { kind: selection.kind, ids: new Set(kept) }
}

/**
 * The row selection after one row is deleted: the deleted row leaves, the rest
 * of the set survives (a delete names one subject, so the other selected rows
 * are still there and still selected). Null when it was the only row.
 */
export function withoutRow(
  selection: AssemblyRowSelection | null,
  kind: 'part' | 'mate',
  id: string,
): AssemblyRowSelection | null {
  if (selection === null || selection.kind !== kind || !selection.ids.has(id)) return selection
  const next = new Set(selection.ids)
  next.delete(id)
  return next.size === 0 ? null : { kind, ids: next }
}
