import { useEffect, useMemo } from 'react'
import TilePickerDialog, { type TilePickerGroup, type TilePickerItem } from '@/components/dialogs/TilePickerDialog'
import type { WorkspaceSession } from '@/workspace/session'
import type { EntryMeta } from '@/workspace/types'
import { interpretEntry } from '@/workspace/kinds'

export type AssemblyPartPickerMode =
  | { kind: 'insert' }
  | { kind: 'rebind'; handle: string; currentDocId: string }

const INSERT_MODE: AssemblyPartPickerMode = { kind: 'insert' }

interface AssemblyPartPickerProps {
  isOpen: boolean
  // One dialog, two modes. Rebind names the instance whose doc is replaced and
  // starts from its current document; insert writes add_part. Both draw from
  // the same `entries`, so the two paths cannot disagree about what is legal.
  mode?: AssemblyPartPickerMode
  // The current assembly's own uuid, filtered out of the pick list.
  selfUuid: string
  // The open workspace session. It names the workspace for the tile previews
  // and marks "no workspace bound" as a terminal empty state; the pick source
  // itself is `entries`, never a fetch of its own.
  session: WorkspaceSession | null
  // The editor's one workspace entry list, the same rows the add_part guard
  // checks. Null means it has not landed yet (the dialog shows its spinner).
  // Sharing this list is what keeps a listed tile from being refused as an
  // unknown document: the picker and the guard cannot disagree.
  entries: readonly EntryMeta[] | null
  // A read is in flight. The dialog shows its spinner and cannot confirm while
  // true, so the previous rows are never offered against a list that may have
  // dropped one of them.
  refreshing: boolean
  // Why the shared list could not be read. A failed read is shown here rather
  // than left as a spinner, because an insert that cannot even list its parts
  // must not look like a button that does nothing.
  listError?: string | null
  // Ask the editor for a fresh list. Called on open, so a part added since the
  // editor mounted is both shown and accepted.
  onRefresh: () => void
  // Why an assembly cannot be placed here (a cycle), by doc id. A refused
  // assembly stays listed, disabled, so the user sees the reason instead of
  // wondering why it vanished.
  cycleReasonFor?: (docId: string) => string | undefined
  // Which document kinds the caller accepts. The assembly editor takes both; a
  // drawing base view takes parts only (assembly sources are step 10), and a
  // kind outside this list is left out rather than shown disabled.
  sourceKinds?: readonly InsertableKind[]
  onClose: () => void
  // Confirm with the picked document's id and its current rev, which becomes the
  // placement's provenance (the bundle cache keys on content hashes now, C5).
  onPick: (docId: string, docRev: number) => void
}

type InsertableKind = 'part' | 'assembly'

const GROUPS: readonly TilePickerGroup[] = [
  { key: 'part', label: 'Parts' },
  { key: 'assembly', label: 'Assemblies', icon: 'account_tree' },
]

// The pick source is parts and assemblies, through the same interpretation gate
// the editor uses. A document whose kind is missing or unknown is refused
// rather than coerced to a part.
function insertableKind(entry: EntryMeta): InsertableKind | null {
  const interpreted = interpretEntry({ kind: entry.kind, name: entry.name, docKind: entry.docKind })
  if (!interpreted.ok) return null
  return interpreted.docKind === 'part' || interpreted.docKind === 'assembly' ? interpreted.docKind : null
}

// Picks a PartDoc or an AssemblyDoc to place into or rebind onto an instance,
// presented as a document browser (search + preview tiles) on the shared tile
// picker. It browses the open workspace's documents, minus the assembly itself,
// and carries no tile verbs (duplicate/export/delete): this dialog only browses
// and picks.
//
// The rows arrive from the editor instead of being fetched here. The editor's
// list is also where the add_part guard's live set comes from, so a tile the
// user can click is exactly a document the operation will accept; a second
// fetch could list a part the guard had not learned about and turn Insert into
// a silent refusal.
export default function AssemblyPartPicker({
  isOpen, mode = INSERT_MODE, selfUuid, session, entries, refreshing, listError, onRefresh, cycleReasonFor, sourceKinds, onClose, onPick,
}: AssemblyPartPickerProps) {
  const allowed = useMemo(() => new Set<InsertableKind>(sourceKinds ?? ['part', 'assembly']), [sourceKinds])
  const rebind = mode.kind === 'rebind' ? mode : null
  // The one fetch on this path is the editor's, freshened when the dialog
  // opens so the tiles and the guard both learn about a part added since mount.
  useEffect(() => {
    if (isOpen) onRefresh()
  }, [isOpen, onRefresh])

  const revs = useMemo(() => new Map((entries ?? []).map(entry => [entry.id, entry.rev ?? 0])), [entries])

  // Every tile id comes from the editor's shared list, which is also the live
  // set set_part_doc's link guard checks, so its "not a live entry" refusal is
  // unreachable from here and a picked id can never fail silently. A tile with
  // an empty id cannot come from a workspace entry either. That leaves the
  // cycle rule as the only refusal a tile can carry, in both modes; an assembly
  // is a legal rebind target because setInstancePartDoc changes only doc_id.
  const items = useMemo((): TilePickerItem[] => (entries ?? [])
    .flatMap(entry => {
      const kind = entry.id === selfUuid ? null : insertableKind(entry)
      if (kind === null || !allowed.has(kind)) return []
      const item: TilePickerItem = {
        id: entry.id,
        name: entry.name,
        group: kind,
        preview: { workspace: session?.workspace ?? selfUuid, entry: entry.id },
        updatedAt: entry.updatedAt,
      }
      const reason = kind === 'assembly' ? cycleReasonFor?.(entry.id) : undefined
      if (reason !== undefined) item.disabledReason = reason
      return [item]
    })
    .sort((a, b) => a.name.localeCompare(b.name)), [entries, selfUuid, session, cycleReasonFor, allowed])

  // A read in flight is a pending answer, so the grid is held back rather than
  // painted from the previous read. Null covers "no workspace bound" as well:
  // with nothing to list, the dialog settles into its empty state instead of
  // holding the spinner up.
  const loading = session !== null && (refreshing || (entries === null && !listError))

  return (
    <TilePickerDialog
      isOpen={isOpen}
      title={rebind ? 'Replace part' : 'Insert part'}
      icon="library_add"
      confirmLabel={rebind ? 'Replace' : 'Insert'}
      // The current doc is a legal pick (an instance may keep its doc), so it
      // is highlighted rather than disabled; another tile replaces the choice.
      initialSelectedId={rebind?.currentDocId}
      searchPlaceholder="Search documents..."
      emptyText="No parts or assemblies available."
      itemNoun="documents"
      items={items}
      groups={GROUPS}
      loading={loading}
      error={listError ?? null}
      onClose={onClose}
      onPick={item => {
        // `rev` is recorded on the instance as placement provenance. The bundle
        // cache no longer keys on it (C5), so this is informational.
        onPick(item.id, revs.get(item.id) ?? 0)
        onClose()
      }}
    />
  )
}
