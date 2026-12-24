import { useState } from 'react'
import Dialog from '@/components/dialogs/Dialog'
import MessageDialog from '@/components/dialogs/MessageDialog'
import { Icon } from '@/components/shared/Icon'
import { fileSizeOf } from '@/components/layout/filesModel'
import { useToastSafe } from '@/contexts/ToastContext'
import { errorMessage } from '@/utils/core/errorMessage'
import { DOCUMENT_KIND_ICONS, type DocumentKind } from '@/utils/documentKindIcons'
import { formatBytes } from '@/utils/formatBytes'
import { filesWentAlong, joinNames } from '@/workspace/entryMove'
import { EntryNotInTrashError, EntryReferencedError, type EntryReferrer } from '@/workspace/errors'
import type { WorkspaceStore } from '@/workspace/store'
import type { EntryMeta } from '@/workspace/types'

interface WorkspaceTrashProps {
  store: WorkspaceStore
  workspace: string
  // Every row of the workspace, live and trashed, in any order.
  rows: EntryMeta[]
  // Target id -> the ids that reference it, as useWhereUsed read it.
  inverse: ReadonlyMap<string, string[]>
  // A verb failed, so the rows may be behind the store: read them again.
  onStale: () => void
}

interface PurgeAsk {
  entries: EntryMeta[]
  // Other trashed entries that would miss one of these after a restore.
  users: EntryReferrer[]
}

function purgeQuestion({ entries, users }: PurgeAsk): string {
  const what = entries.length === 1 ? `"${entries[0].name}"` : `${entries.length} items`
  const question = `Permanently delete ${what}? This cannot be undone.`
  if (users.length === 0) return question
  const one = users.length === 1
  return `${question}\n\n${joinNames(users.map(user => user.name))} in the trash ${one ? 'uses' : 'use'} it`
    + ` and would miss it after a restore.`
}

// What a restore did beyond the row the user clicked, or null when that was all.
// Documents by name and files by count, as the move notice says it.
function restoreNote(name: string, along: EntryMeta[], missesOne: boolean): string | null {
  if (along.length === 0 && !missesOne) return null
  const docs = along.filter(entry => entry.kind === 'document').map(entry => entry.name)
  const files = along.length - docs.length
  const parts = [`Restored ${name}${docs.length > 0 ? ` with ${joinNames(docs)}` : ''}.`]
  if (files > 0) parts.push(filesWentAlong(files))
  if (missesOne) parts.push('Something it used was deleted.')
  return parts.join(' ')
}

function TrashIcon({ entry }: { entry: EntryMeta }) {
  const src = entry.kind === 'document' ? DOCUMENT_KIND_ICONS[entry.docKind as DocumentKind] : undefined
  if (src !== undefined) return <Icon className="workspace-trash-icon" src={src} />
  // A file, or a document of a kind this version does not name.
  return <span className="material-icons workspace-trash-icon" aria-hidden="true">insert_drive_file</span>
}

// The workspace's own trash, folded at the bottom of its entries. A row here
// has two ways out and no other verb: it cannot be opened, renamed or moved
// until it is restored. The rows go by name, since the stored list has no
// delete date to sort on.
export default function WorkspaceTrash({ store, workspace, rows, inverse, onStale }: WorkspaceTrashProps) {
  const toast = useToastSafe()
  const [open, setOpen] = useState(false)
  // One verb at a time: a restore can take several rows with it, so a second
  // click on any of them would act on a list that is about to change.
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<PurgeAsk | null>(null)
  const [refused, setRefused] = useState<{ name: string; referrers: EntryReferrer[] } | null>(null)

  const run = async (what: string, action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      if (e instanceof EntryNotInTrashError) toast.reject(`${nameOf(e.entry) ?? 'That item'} is no longer in the trash`)
      else toast.reject(what, { detail: errorMessage(e, 'Unknown error') })
      // Another tab may have changed the trash, and its writes raise no event here.
      onStale()
    } finally {
      setBusy(false)
    }
  }

  const entries = rows.filter(entry => entry.trashed)
  const nameOf = (id: string) => entries.find(entry => entry.id === id)?.name

  const handleRestore = (entry: EntryMeta) => run(`Failed to restore ${entry.name}`, async () => {
    const restored = new Set(await store.restoreEntry(workspace, entry.id))
    if (restored.size === 0) throw new EntryNotInTrashError(entry.id, `${entry.name} is live already`)
    const along = entries.filter(row => restored.has(row.id) && row.id !== entry.id)
    const known = new Set(rows.map(row => row.id))
    const missesOne = [...inverse].some(([to, users]) => !known.has(to) && users.some(id => restored.has(id)))
    const note = restoreNote(entry.name, along, missesOne)
    if (note !== null) toast.succeed(note)
  })

  const handleAsk = (targets: EntryMeta[]) => run('Failed to read the trash', async () => {
    setAsk({ entries: targets, users: await store.trashedUsersOf(workspace, targets.map(entry => entry.id)) })
  })

  const handlePurge = () => {
    if (ask === null) return
    const targets = ask.entries
    setAsk(null)
    const what = targets.length === 1 ? targets[0].name : `${targets.length} items`
    void run(`Failed to delete ${what} permanently`, async () => {
      try {
        await store.purgeEntries(workspace, targets.map(entry => entry.id))
      } catch (e) {
        if (!(e instanceof EntryReferencedError)) throw e
        setRefused({ name: nameOf(e.entry) ?? 'An item', referrers: e.referrers })
        onStale()
      }
    })
  }

  if (entries.length === 0) return null
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name))

  return (
    <section className="workspace-entry-group">
      <div className="workspace-trash-head">
        <h3 className="workspace-entry-group-label">
          <button
            type="button"
            className="workspace-trash-toggle"
            aria-expanded={open}
            onClick={() => setOpen(prev => !prev)}
          >
            <span className="material-icons" aria-hidden="true">{open ? 'expand_more' : 'chevron_right'}</span>
            Trash ({entries.length})
          </button>
        </h3>
        <button
          className="btn btn-delete-tile"
          title="Empty trash"
          aria-label="Empty trash"
          disabled={busy}
          onClick={() => { void handleAsk(sorted) }}
        >
          <span className="material-icons">delete_forever</span>
        </button>
      </div>

      {open && (
        <ul className="workspace-trash-list" role="list">
          {sorted.map(entry => (
            <li className="workspace-trash-row" key={entry.id}>
              <TrashIcon entry={entry} />
              <span className="workspace-entry-name" title={entry.name}>{entry.name}</span>
              <span className="workspace-trash-size">{formatBytes(fileSizeOf(entry))}</span>
              <div className="workspace-entry-actions">
                <button
                  className="btn btn-tile-action"
                  aria-label={`Restore ${entry.name}`}
                  title="Restore"
                  disabled={busy}
                  onClick={() => { void handleRestore(entry) }}
                >
                  <span className="material-icons">restore</span>
                </button>
                <button
                  className="btn btn-delete-tile"
                  aria-label={`Delete ${entry.name} permanently`}
                  title="Delete permanently"
                  disabled={busy}
                  onClick={() => { void handleAsk([entry]) }}
                >
                  <span className="material-icons">delete_forever</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <MessageDialog
        isOpen={ask !== null}
        title="Permanently Delete"
        message={ask === null ? '' : purgeQuestion(ask)}
        variant="error"
        onClose={() => setAsk(null)}
        onConfirm={handlePurge}
        confirmLabel="Delete"
        cancelLabel="Cancel"
      />

      <Dialog isOpen={refused !== null} title="Cannot Delete" onClose={() => setRefused(null)}>
        <p>
          {refused?.name} is still used outside the trash, now or at the last save. Remove the
          reference and save first. Nothing was deleted.
        </p>
        <ul className="where-used-list">
          {refused?.referrers.map(referrer => (
            <li className="where-used-name" key={referrer.id}>{referrer.name}</li>
          ))}
        </ul>
      </Dialog>
    </section>
  )
}
