// The shared document-tile picker: a workspace-scoped browser over one entry
// list with a kind filter and a per-candidate refusal guard. The assembly
// picker, the drawing source picker and the derive source picker all use this
// one dialog so their filtering, disabled tiles and read-error states cannot
// drift apart.

import { useEffect, useMemo, useRef } from 'react'
import TilePickerDialog, { type TilePickerGroup, type TilePickerItem } from '@/components/dialogs/TilePickerDialog'
import { DOCUMENT_KIND_ICONS } from '@/components/shared/documentKindIcons'
import type { WorkspaceSession } from '@/workspace/session'
import type { EntryMeta } from '@/workspace/types'
import { interpretEntry } from '@/workspace/kinds'

export type PickerDocumentKind = 'part' | 'assembly'

const INSERTABLE_GROUPS: readonly TilePickerGroup[] = [
  { key: 'part', label: 'Parts', icon: DOCUMENT_KIND_ICONS.part },
  { key: 'assembly', label: 'Assemblies', icon: DOCUMENT_KIND_ICONS.assembly },
]

function insertableKind(entry: EntryMeta): PickerDocumentKind | null {
  const interpreted = interpretEntry({ kind: entry.kind, name: entry.name, docKind: entry.docKind })
  if (!interpreted.ok) return null
  return interpreted.docKind === 'part' || interpreted.docKind === 'assembly' ? interpreted.docKind : null
}

export interface DocumentPickerProps {
  isOpen: boolean
  title?: string
  icon?: string
  confirmLabel?: string
  searchPlaceholder?: string
  emptyText?: string
  itemNoun?: string
  // The current document's id; hidden by default because a document cannot
  // pick itself as a source/container.
  selfUuid: string
  hideSelf?: boolean
  session: WorkspaceSession | null
  entries: readonly EntryMeta[] | null
  refreshing: boolean
  listError?: string | null
  onRefresh: () => void
  sourceKinds?: readonly PickerDocumentKind[]
  // Why a candidate tile cannot be picked. The tile stays listed, disabled,
  // with the reason as its title/description, like the assembly cycle tile.
  disabledReasonFor?: (docId: string, kind: PickerDocumentKind) => string | undefined
  // Alias for callers that only need a document-level reason (the assembly's
  // cycle guard).
  cycleReasonFor?: (docId: string) => string | undefined
  // Rebind opens with its current document selected.
  initialSelectedId?: string | null
  onClose: () => void
  onPick: (docId: string, docRev: number) => void
}

export default function DocumentPicker({
  isOpen,
  title = 'Insert part',
  icon = 'library_add',
  confirmLabel = 'Insert',
  searchPlaceholder = 'Search documents...',
  emptyText,
  itemNoun = 'documents',
  selfUuid,
  hideSelf = true,
  session,
  entries,
  refreshing,
  listError = null,
  onRefresh,
  sourceKinds,
  disabledReasonFor,
  cycleReasonFor,
  initialSelectedId = null,
  onClose,
  onPick,
}: DocumentPickerProps) {
  const allowed = useMemo<ReadonlySet<PickerDocumentKind>>(
    () => new Set(sourceKinds ?? ['part', 'assembly']),
    [sourceKinds],
  )
  const groups = useMemo(
    () => INSERTABLE_GROUPS.filter(group => allowed.has(group.key as PickerDocumentKind)),
    [allowed],
  )
  const emptyLabel = emptyText ?? (allowed.size === 1
    ? `No ${allowed.has('part') ? 'parts' : 'assemblies'} available.`
    : 'No parts or assemblies available.')
  const onRefreshRef = useRef(onRefresh)
  useEffect(() => {
    onRefreshRef.current = onRefresh
  })
  useEffect(() => {
    if (isOpen) onRefreshRef.current()
  }, [isOpen])

  const revs = useMemo(() => new Map((entries ?? []).map(entry => [entry.id, entry.rev ?? 0])), [entries])

  const items = useMemo((): TilePickerItem[] => (entries ?? [])
    .flatMap(entry => {
      if (hideSelf && entry.id === selfUuid) return []
      const kind = insertableKind(entry)
      if (kind === null || !allowed.has(kind)) return []
      const item: TilePickerItem = {
        id: entry.id,
        name: entry.name,
        group: kind,
        preview: { workspace: session?.workspace ?? selfUuid, entry: entry.id },
        updatedAt: entry.updatedAt,
      }
      const reason = disabledReasonFor?.(entry.id, kind) ?? cycleReasonFor?.(entry.id)
      if (reason !== undefined) item.disabledReason = reason
      return [item]
    })
    .sort((a, b) => a.name.localeCompare(b.name)), [
    entries, selfUuid, hideSelf, session, disabledReasonFor, cycleReasonFor, allowed,
  ])

  const loading = session !== null && (refreshing || (entries === null && !listError))

  return (
    <TilePickerDialog
      isOpen={isOpen}
      title={title}
      icon={icon}
      confirmLabel={confirmLabel}
      initialSelectedId={initialSelectedId}
      searchPlaceholder={searchPlaceholder}
      emptyText={emptyLabel}
      itemNoun={itemNoun}
      items={items}
      groups={groups}
      loading={loading}
      error={listError ?? null}
      onClose={onClose}
      onPick={item => {
        onPick(item.id, revs.get(item.id) ?? 0)
        onClose()
      }}
    />
  )
}
