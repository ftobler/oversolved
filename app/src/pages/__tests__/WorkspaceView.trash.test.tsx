import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { freshLocalDb, seedStore } from './workspacesHarness'
import { ToastProvider } from '@/contexts/ToastContext'
import { IdbCarrier } from '@/workspace/idbCarrier'
import { createWorkspaceSession } from '@/workspace/session'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'

vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

import WorkspaceView from '@/pages/WorkspaceView'

// The workspace's own trash, over real IndexedDB and the shipped store: a row
// leaves its section, is found again under Trash, and comes back or goes for
// good from there.

const partText = 'kind: part\nfeatures:\n  - id: imp1\n    kind: import_step\n    file_id: f1\n'
const assemblyText =
  'kind: assembly\nfeatures:\n  - kind: part_instance\n    instance:\n      handle: h0\n      doc_id: p1\n      doc_rev: 1\n'

async function openWorkspace(...trashed: string[]) {
  const store = seedStore()
  const { workspace } = await store.create('Shop', { docKind: 'part', text: 'kind: part\nfeatures: []\n' })
  await store.addEntry(workspace, { id: 'f1', kind: 'file', name: 'shaft.step', fileKind: 'step', bytes: new Uint8Array(1024) })
  await store.addEntry(workspace, { id: 'p1', kind: 'document', name: 'Bracket', docKind: 'part', text: partText })
  await store.addEntry(workspace, { id: 'a1', kind: 'document', name: 'Gearbox', docKind: 'assembly', text: assemblyText })
  await store.checkpoint(workspace)
  for (const id of trashed) await store.removeEntry(workspace, id)
  useWorkspaceSessionStore.setState({ session: createWorkspaceSession(workspace, store) })
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[`/workspaces/${workspace}`]}>
        <Routes>
          <Route path="/workspaces/:workspaceId" element={<WorkspaceView />} />
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<div>EDITOR</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  )
  await screen.findByLabelText('Rename Shop')
  return { store, workspace }
}

const section = (label: string) =>
  screen.getByRole('heading', { name: label }).closest('section') as HTMLElement
const trashToggle = () => screen.findByRole('button', { name: /^Trash/ })
const trashSection = () => screen.getByRole('button', { name: /^Trash/ }).closest('section') as HTMLElement
const dialog = () => document.querySelector('.dialog-component') as HTMLElement
const allIds = async (store: ReturnType<typeof seedStore>, workspace: string) =>
  (await store.listEntries(workspace, { includeTrashed: true })).map(entry => entry.id)

beforeEach(() => {
  freshLocalDb()
  useWorkspaceSessionStore.setState({ session: null })
  useUnsavedChangesStore.getState().dismissConfirm()
  useUnsavedChangesStore.getState().setWorkspace(null)
})

describe('WorkspaceView trash section', () => {
  it('is absent while the trash is empty', async () => {
    await openWorkspace()
    expect(screen.queryByRole('button', { name: /^Trash/ })).toBeNull()
    expect(screen.queryByLabelText('Empty trash')).toBeNull()
  })

  it('takes a deleted row without a question, folded and counted, and gives it back', async () => {
    await openWorkspace()
    const remove = screen.getByLabelText('Delete Gearbox')
    expect(remove.title).toBe('Move to trash')
    fireEvent.click(remove)

    const toggle = await trashToggle()
    expect(dialog()).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('1')
    expect(screen.queryByText('Gearbox')).toBeNull()

    fireEvent.click(toggle)
    expect(within(trashSection()).getByText('Gearbox')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('Restore Gearbox'))
    await screen.findByLabelText('Rename Gearbox')
    expect(within(section('Assemblies')).getByText('Gearbox')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Trash/ })).toBeNull()
  })

  it('names what a restored assembly brought along', async () => {
    await openWorkspace('a1', 'p1', 'f1')
    fireEvent.click(await trashToggle())
    fireEvent.click(screen.getByLabelText('Restore Gearbox'))

    // Documents by name, files by count: they belong to the documents.
    await screen.findByText('Restored Gearbox with Bracket. 1 file went along.')
    await screen.findByLabelText('Rename Bracket')
  })

  it('says so when something the restored item used was deleted for good', async () => {
    const { store, workspace } = await openWorkspace('a1', 'p1')
    await store.purgeEntries(workspace, ['p1'])
    fireEvent.click(await trashToggle())
    // The page knows what is missing from its where-used scan. With the part gone
    // its file is an orphan, so this button means the scan after the purge landed.
    await screen.findByLabelText('Prune orphans')
    fireEvent.click(screen.getByLabelText('Restore Gearbox'))

    await screen.findByText('Restored Gearbox. Something it used was deleted.')
  })

  // A second tab purges behind this page's back: no event reaches it, so its
  // list still shows the row.
  describe('with a list another tab made stale', () => {
    const purgeElsewhere = (workspace: string, id: string) => new IdbCarrier(workspace).purge([id])

    it('names the item on a late restore and drops its row', async () => {
      const { workspace } = await openWorkspace('a1', 'p1')
      fireEvent.click(await trashToggle())
      await purgeElsewhere(workspace, 'a1')
      fireEvent.click(screen.getByLabelText('Restore Gearbox'))

      await screen.findByText('Gearbox is no longer in the trash')
      await waitFor(() => expect(screen.queryByLabelText('Restore Gearbox')).toBeNull())
      expect(screen.getByLabelText('Restore Bracket')).toBeTruthy()
    })

    it('names the item on Empty trash, which then works on the fresh list', async () => {
      const { store, workspace } = await openWorkspace('a1', 'p1')
      fireEvent.click(await trashToggle())
      await purgeElsewhere(workspace, 'a1')
      fireEvent.click(screen.getByLabelText('Empty trash'))
      await screen.findByText(/This cannot be undone/)
      fireEvent.click(within(dialog()).getByText('Delete'))

      await screen.findByText('Gearbox is no longer in the trash')
      await waitFor(() => expect(screen.queryByLabelText('Restore Gearbox')).toBeNull())
      expect(await allIds(store, workspace)).toContain('p1')

      fireEvent.click(screen.getByLabelText('Empty trash'))
      await screen.findByText('Permanently delete "Bracket"? This cannot be undone.')
      fireEvent.click(within(dialog()).getByText('Delete'))
      await waitFor(() => expect(screen.queryByRole('button', { name: /Trash \(/ })).toBeNull())
      expect(await allIds(store, workspace)).not.toContain('p1')
    })
  })

  it('lists rows by name with their size, without a way into the editor or the live verbs', async () => {
    await openWorkspace('a1', 'p1', 'f1')
    fireEvent.click(await trashToggle())

    const rows = within(trashSection()).getAllByRole('listitem')
    expect(rows.map(row => row.querySelector('.workspace-entry-name')?.textContent)).toEqual(['Bracket', 'Gearbox', 'shaft.step'])
    expect(rows[2].textContent).toContain('1.0 KB')
    for (const row of rows) {
      expect(within(row).getAllByRole('button')).toHaveLength(2)
      expect(within(row).queryByRole('link')).toBeNull()
    }
  })

  it('asks before deleting permanently, and Cancel keeps the item', async () => {
    const { store, workspace } = await openWorkspace('a1')
    fireEvent.click(await trashToggle())
    fireEvent.click(screen.getByLabelText('Delete Gearbox permanently'))

    await screen.findByText('Permanently delete "Gearbox"? This cannot be undone.')
    fireEvent.click(within(dialog()).getByText('Cancel'))
    await waitFor(() => expect(dialog()).toBeNull())
    expect(await allIds(store, workspace)).toContain('a1')

    fireEvent.click(screen.getByLabelText('Delete Gearbox permanently'))
    await screen.findByText(/This cannot be undone/)
    fireEvent.click(within(dialog()).getByText('Delete'))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Trash/ })).toBeNull())
    const left = await allIds(store, workspace)
    expect(left).not.toContain('a1')
    expect(left).toEqual(expect.arrayContaining(['p1', 'f1']))
  })

  it('names the trashed item that uses the one about to go', async () => {
    await openWorkspace('a1', 'p1')
    fireEvent.click(await trashToggle())
    fireEvent.click(screen.getByLabelText('Delete Bracket permanently'))

    await screen.findByText(/Gearbox in the trash uses it/)
    expect(dialog().textContent).toContain('This cannot be undone.')
  })

  it('empties the whole trash after asking, and only the trash', async () => {
    const { store, workspace } = await openWorkspace('a1', 'p1')
    fireEvent.click(await screen.findByLabelText('Empty trash'))
    await screen.findByText('Permanently delete 2 items? This cannot be undone.')
    fireEvent.click(within(dialog()).getByText('Delete'))

    await waitFor(() => expect(screen.queryByRole('button', { name: /^Trash/ })).toBeNull())
    expect((await allIds(store, workspace)).sort()).toEqual(['f1', workspace].sort())
  })

  it('names the live entry that keeps an item from being deleted', async () => {
    const { store, workspace } = await openWorkspace()
    await store.removeEntry(workspace, 'p1', { force: true })
    fireEvent.click(await trashToggle())
    fireEvent.click(screen.getByLabelText('Delete Bracket permanently'))
    await screen.findByText(/This cannot be undone/)
    fireEvent.click(within(dialog()).getByText('Delete'))

    await screen.findByText('Cannot Delete')
    expect(dialog().textContent).toContain('Gearbox')
    expect(await allIds(store, workspace)).toContain('p1')
  })
})
