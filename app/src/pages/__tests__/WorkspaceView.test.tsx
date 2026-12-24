import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { resetWorkspaceIdb } from '@/workspace/__tests__/idbHarness'
import { ToastProvider } from '@/contexts/ToastContext'

const storeMock = vi.hoisted(() => ({
  list: vi.fn(async () => [{
    workspace: 'ws', name: 'test', entryCount: 3, size: 2048, rev: 1,
    createdAt: 0, updatedAt: 0, coverEntry: 'p1',
  }]),
  addEntry: vi.fn(async (_w: string, _e: WorkspaceEntry) => 'new-id'),
  renameEntry: vi.fn(async () => {}),
  cloneEntry: vi.fn(async () => 'clone-id'),
  removeEntry: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  checkpoint: vi.fn(async () => {}),
  duplicate: vi.fn(async () => ({ workspace: 'ws2' })),
  trash: vi.fn(async () => {}),
  export: vi.fn(async () => []),
}))
vi.mock('@/workspace/store', () => ({ getWorkspaceStore: () => storeMock }))

const previewMock = vi.hoisted(() => ({ images: new Map<string, string>() }))
vi.mock('@/hooks/usePreview', () => ({
  usePreview: (workspace: string, entry: string) => previewMock.images.get(`${workspace}:${entry}`),
}))

import WorkspaceView from '@/pages/WorkspaceView'
import { EntryReferencedError } from '@/workspace/errors'
import { writeEntryOrderIds } from '@/workspace/entryOrder'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'

function meta(id: string, name: string, extra: Partial<EntryMeta>): EntryMeta {
  return { id, path: `documents/${name}.yaml`, kind: 'document', name, rev: 1, updatedAt: 0, ...extra }
}

const entries: EntryMeta[] = [
  meta('p1', 'Bracket', { docKind: 'part' }),
  meta('a1', 'Gearbox', { docKind: 'assembly' }),
  meta('f1', 'shaft.step', { kind: 'file', fileKind: 'step', size: 1024 }),
]

function installSession(all: EntryMeta[] = entries, edges: Record<string, string[]> = {}) {
  const session = {
    workspace: 'ws',
    listEntries: vi.fn(async () => all),
    savedRevs: vi.fn(async () => new Map<string, number>(all.map(e => [e.id, e.rev ?? 0]))),
    readEntry: vi.fn(),
    writeEntry: vi.fn(),
    resolveFile: vi.fn(),
    referencesOf: vi.fn(async () => []),
    referenceEdges: vi.fn(async () => edges),
  }
  useWorkspaceSessionStore.setState({ session: session as unknown as WorkspaceSession })
  return session
}

const navigateSpy = vi.fn()
function renderView() {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/workspaces/ws']}>
        <Routes>
          <Route path="/workspaces/:workspaceId" element={<WorkspaceView />} />
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<div>EDITOR</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  )
}

beforeEach(() => {
  resetWorkspaceIdb()
  localStorage.clear()
  useWorkspaceSessionStore.setState({ session: null })
  useUnsavedChangesStore.getState().setDirty(false)
  useUnsavedChangesStore.getState().dismissConfirm()
  previewMock.images.clear()
  navigateSpy.mockClear()
  Object.values(storeMock).forEach(fn => fn.mockClear())
  storeMock.list.mockResolvedValue([{
    workspace: 'ws', name: 'test', entryCount: 3, size: 2048, rev: 1,
    createdAt: 0, updatedAt: 0, coverEntry: 'p1',
  }])
})

describe('WorkspaceView', () => {
  // J1: this level is an identity card beside a LIST, never a grid.
  it('renders the workspace identity beside a list of entry rows', async () => {
    installSession()
    const { container } = renderView()
    await screen.findByText('Bracket')
    expect(container.querySelector('.workspace-identity-card')).toBeTruthy()
    expect(container.querySelectorAll('.workspace-entry-row')).toHaveLength(3)
    // The grid is the level above; this one must not borrow it.
    expect(container.querySelector('.doc-tiles')).toBeNull()
  })

  it('shows the workspace name, entry count and size on the card', async () => {
    installSession()
    renderView()
    // Scoped to the card: the header's trail can carry the name too.
    await screen.findByText('test', { selector: '.workspace-identity-name' })
    expect(screen.getByText('3 entries')).toBeTruthy()
    expect(screen.getByText('2.0 KB')).toBeTruthy()
  })

  it('groups the rows by kind and labels each group', async () => {
    installSession([...entries, meta('d1', 'Layout', { docKind: 'drawing' })])
    const { container } = renderView()
    await screen.findByText('Bracket')
    const labels = [...container.querySelectorAll('.workspace-entry-group-label')].map(el => el.textContent)
    // The whole list: no "Other documents" while every kind is known.
    expect(labels).toEqual(['Parts', 'Assemblies', 'Drawings', 'Files'])
  })

  it('lists a document of an unknown kind under Other documents, before the files', async () => {
    installSession([...entries, meta('u1', 'Harness', { docKind: 'wiring' })])
    const { container } = renderView()
    await screen.findByText('Harness')
    const labels = [...container.querySelectorAll('.workspace-entry-group-label')].map(el => el.textContent)
    expect(labels).toEqual(['Parts', 'Assemblies', 'Other documents', 'Files'])
  })

  // The order toggle belongs to the app's one titlebar, as it does on the
  // library, rather than to the column it sorts: the two levels are meant to
  // read the same, and the header is the place the library already keeps it.
  it('puts the Entry order toggle in the header, not over the entries', async () => {
    installSession()
    const { container } = renderView()
    await screen.findByText('Bracket')

    const banner = screen.getByRole('banner')
    const toggle = within(banner).getByRole('group', { name: 'Entry order' })
    // The trail is in the same landmark: one header, not a trail and a bar.
    expect(within(banner).getByLabelText('Breadcrumb')).toBeInTheDocument()
    expect(screen.getAllByRole('group', { name: 'Entry order' })).toHaveLength(1)
    expect(container.querySelector('.workspace-entries')).not.toContainElement(toggle)

    // Only the toggle moved: the add and upload verbs stay over the list.
    const entriesHeader = container.querySelector('.workspace-entries-header') as HTMLElement
    expect(within(entriesHeader).getByLabelText('New part')).toBeInTheDocument()
    expect(within(entriesHeader).getByLabelText('New assembly')).toBeInTheDocument()
    expect(within(entriesHeader).getByLabelText('New drawing')).toBeInTheDocument()
    expect(within(entriesHeader).getByLabelText('Upload file')).toBeInTheDocument()
    expect(within(entriesHeader).queryByRole('group', { name: 'Entry order' })).not.toBeInTheDocument()
  })

  // Custom order is browser state the toggle owns. Choosing it in the header
  // must repaint the stored order in the same rows: a remount would drop the
  // drag gesture and every row's focus, which is what the old same-page toggle
  // avoided too.
  it('applies the stored custom order from the header without remounting the rows', async () => {
    const parts = [
      meta('p1', 'Bracket', { docKind: 'part' }),
      meta('p2', 'Plate', { docKind: 'part' }),
      meta('a1', 'Gearbox', { docKind: 'assembly' }),
    ]
    await writeEntryOrderIds('ws', ['p2', 'p1', 'a1'])
    installSession(parts)
    const { container } = renderView()
    await screen.findByText('Bracket')

    const names = () => [...container.querySelectorAll('.workspace-entry-name')].map(el => el.textContent)
    // Date order puts Bracket first (equal timestamps fall back to the name).
    expect(names()).toEqual(['Bracket', 'Plate', 'Gearbox'])
    const bracketRow = screen.getByText('Bracket', { selector: '.workspace-entry-name' }).closest('.workspace-entry-row')

    const banner = screen.getByRole('banner')
    fireEvent.click(within(banner).getByRole('button', { name: 'Custom' }))

    await waitFor(() => expect(names()).toEqual(['Plate', 'Bracket', 'Gearbox']))
    expect(JSON.parse(localStorage.getItem('oversolved.preferences')!)).toMatchObject({ entry_sort: 'custom' })
    expect(within(banner).getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
    // The same DOM node, reordered among its siblings rather than replaced.
    expect(screen.getByText('Bracket', { selector: '.workspace-entry-name' }).closest('.workspace-entry-row')).toBe(bracketRow)
  })

  // J5: the row's whole reason to exist is that it has a thumb slot.
  it('paints an entry thumbnail where one exists and a placeholder where none does', async () => {
    previewMock.images.set('ws:p1', 'QUJD')
    installSession()
    const { container } = renderView()
    await screen.findByText('Bracket')
    const rows = [...container.querySelectorAll('.workspace-entry-row')]
    expect(rows[0].querySelector('img')?.getAttribute('src')).toContain('QUJD')
    // Gearbox has no preview, so its row falls back rather than breaking.
    expect(rows[1].querySelector('.doc-tile-placeholder')).toBeTruthy()
  })

  it('opens a document row on click', async () => {
    installSession()
    renderView()
    const open = (await screen.findByText('Bracket')).closest('button') as HTMLElement
    fireEvent.click(open)
    await screen.findByText('EDITOR')
  })

  // The row holds three controls as well, so the openable surface is a real
  // button inside it rather than a role on the row: a role on the row would
  // swallow the list item and announce the controls as part of its own name.
  it('keeps the row a list item with the controls outside its open button', async () => {
    installSession()
    const { container } = renderView()
    await screen.findByText('Bracket')
    const row = screen.getByText('Bracket').closest('.workspace-entry-row') as HTMLElement
    expect(row.tagName).toBe('LI')
    expect(row.getAttribute('role')).toBeNull()
    expect(row.querySelector('button.workspace-entry-open')?.querySelector('.btn')).toBeNull()
    expect(container.querySelectorAll('li.workspace-entry-row')).toHaveLength(3)
  })

  // J9: a file is not a document. The tree this replaces routed file clicks to
  // the entry route, which refused them and stranded the user on an error page.
  it('does not open a file row', async () => {
    installSession()
    const { container } = renderView()
    const row = (await screen.findByText('shaft.step')).closest('.workspace-entry-row') as HTMLElement
    // No open button at all, so there is nothing to click or tab to.
    expect(row.querySelector('button.workspace-entry-open')).toBeNull()
    fireEvent.click(row.querySelector('.workspace-entry-open') as HTMLElement)
    expect(screen.queryByText('EDITOR')).toBeNull()
    // It is still listed, with its kind and size: the archive is what you ship.
    expect(container.textContent).toContain('step')
    expect(container.textContent).toContain('1.0 KB')
  })

  it('holds an open back while the current document is dirty', async () => {
    useUnsavedChangesStore.getState().setDirty(true)
    installSession()
    renderView()
    const open = (await screen.findByText('Bracket')).closest('button') as HTMLElement
    fireEvent.click(open)
    expect(screen.queryByText('EDITOR')).toBeNull()
    expect(useUnsavedChangesStore.getState().pendingCallback).not.toBeNull()
  })

  it('renames an entry through the store', async () => {
    installSession()
    renderView()
    await screen.findByText('Bracket')
    fireEvent.click(screen.getByLabelText('Rename Bracket'))
    fireEvent.change(screen.getByLabelText('Entry name'), { target: { value: 'Plate' } })
    fireEvent.click(screen.getByText('Rename'))
    await waitFor(() => expect(storeMock.renameEntry).toHaveBeenCalledWith('ws', 'p1', 'Plate'))
    // The write is finished on this page, so it is checkpointed at once.
    await waitFor(() => expect(storeMock.checkpoint).toHaveBeenCalledWith('ws'))
  })

  it('duplicates an entry through the store', async () => {
    installSession()
    renderView()
    await screen.findByText('Bracket')
    fireEvent.click(screen.getByLabelText('Duplicate Bracket'))
    await waitFor(() => expect(storeMock.cloneEntry).toHaveBeenCalledWith('ws', 'p1'))
  })

  it('disables a row duplicate while it is in flight and re-enables it after', async () => {
    installSession()
    let resolveClone: (id: string) => void = () => {}
    storeMock.cloneEntry.mockReturnValueOnce(new Promise<string>(resolve => { resolveClone = resolve }))
    renderView()
    await screen.findByText('Bracket')

    const duplicate = screen.getByLabelText('Duplicate Bracket') as HTMLButtonElement
    fireEvent.click(duplicate)
    expect(duplicate).toBeDisabled()
    fireEvent.click(duplicate)
    expect(storeMock.cloneEntry).toHaveBeenCalledTimes(1)

    resolveClone('clone-id')
    await waitFor(() => expect(duplicate).toBeEnabled())
  })

  // The tree this replaces had six uncaught handlers and no error surface, so a
  // refused verb was an invisible no-op.
  it('surfaces a failed verb instead of swallowing it', async () => {
    installSession()
    storeMock.cloneEntry.mockRejectedValueOnce(new Error('disk full'))
    renderView()
    await screen.findByText('Bracket')
    fireEvent.click(screen.getByLabelText('Duplicate Bracket'))
    await screen.findByText(/disk full/)
  })

  it('names the referrers when a delete is refused', async () => {
    installSession()
    storeMock.removeEntry.mockRejectedValueOnce(
      new EntryReferencedError('p1', [{ id: 'a1', name: 'Gearbox' }]),
    )
    const { container } = renderView()
    await screen.findByText('Bracket')
    fireEvent.click(screen.getByLabelText('Delete Bracket'))
    await screen.findByText('Cannot Delete')
    // Scoped to the guard's own list: Gearbox is also an entry row behind it.
    const named = [...container.querySelectorAll('.where-used-open')].map(el => el.textContent)
    expect(named).toEqual(['Gearbox'])
  })

  it('marks a row changed since its last save', async () => {
    const session = installSession()
    session.savedRevs.mockResolvedValueOnce(new Map([['p1', 0], ['a1', 1], ['f1', 1]]))
    const { container } = renderView()
    await screen.findByText('Bracket')
    await waitFor(() => expect(container.querySelectorAll('.workspace-entry-dot')).toHaveLength(1))
  })

  it('shows an empty workspace as empty rather than blank', async () => {
    installSession([])
    renderView()
    await screen.findByText('This workspace is empty.')
  })

  // "Empty" is a claim about the workspace, so it must wait for an answer.
  // Asserting only the eventual message passes even if the load is deleted.
  it('does not claim the workspace is empty while it is still loading', async () => {
    const session = installSession()
    session.listEntries.mockReturnValueOnce(new Promise(() => {}))
    renderView()
    expect(screen.queryByText('This workspace is empty.')).toBeNull()
    // Nor a nameless zero-byte identity card standing in for the real one.
    expect(screen.queryByText('0 entries')).toBeNull()
  })

  // The wait is a claim too: while the load has not answered, the column says
  // so rather than reading as a finished empty workspace.
  it('shows a loading state while the workspace load is pending', async () => {
    const session = installSession()
    session.listEntries.mockReturnValueOnce(new Promise(() => {}))
    renderView()
    expect(screen.getByText('Loading workspace...')).toBeInTheDocument()
    expect(screen.queryByText('This workspace is empty.')).toBeNull()
  })

  // A failed load is not a wait: the error shows and the spinner must go, then
  // stay gone even after the sticky toast is closed, with a retry reachable.
  it('drops the loading state when the workspace load fails', async () => {
    const session = installSession()
    session.listEntries.mockRejectedValueOnce(new Error('index corrupt'))
    renderView()
    await screen.findByText(/index corrupt/)
    expect(screen.queryByText('Loading workspace...')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByText('Loading workspace...')).toBeNull()
    expect(screen.getByText('Retry')).toBeInTheDocument()
  })

  it('retries a failed workspace load', async () => {
    const session = installSession()
    session.listEntries.mockRejectedValueOnce(new Error('index corrupt'))
    renderView()
    await screen.findByText(/index corrupt/)

    fireEvent.click(screen.getByText('Retry'))

    expect(await screen.findByText('Bracket')).toBeInTheDocument()
  })

  // A delete is a slow round-trip, so a second click must not start a second
  // one: the row's own button goes disabled and shows the hourglass.
  it('disables a row delete while it is in flight and re-enables it after', async () => {
    installSession()
    let resolveDelete: () => void = () => {}
    storeMock.removeEntry.mockReturnValueOnce(new Promise<void>(resolve => { resolveDelete = resolve }))
    renderView()
    await screen.findByText('Bracket')

    const remove = screen.getByLabelText('Delete Bracket') as HTMLButtonElement
    fireEvent.click(remove)
    expect(remove).toBeDisabled()
    expect(remove.querySelector('.material-icons')?.textContent).toBe('hourglass_empty')

    fireEvent.click(remove)
    expect(storeMock.removeEntry).toHaveBeenCalledTimes(1)

    resolveDelete()
    await waitFor(() => expect(remove).toBeEnabled())
    expect(remove.querySelector('.material-icons')?.textContent).toBe('delete')
  })

  // The page above installs the session in an effect that runs AFTER this
  // component's, and a duplicate navigates workspaces without unmounting. Both
  // land a session and a route that disagree.
  it('renders nothing until the session answers for the route it is on', async () => {
    const session = {
      workspace: 'other',
      listEntries: vi.fn(async () => entries),
      savedRevs: vi.fn(async () => new Map<string, number>()),
      readEntry: vi.fn(), writeEntry: vi.fn(),
      resolveFile: vi.fn(), referencesOf: vi.fn(async () => []),
      referenceEdges: vi.fn(async () => ({})),
    }
    useWorkspaceSessionStore.setState({ session: session as unknown as WorkspaceSession })
    const { container } = renderView()
    await waitFor(() => expect(storeMock.list).not.toHaveBeenCalled())
    expect(session.listEntries).not.toHaveBeenCalled()
    expect(container.querySelectorAll('.workspace-entry-row')).toHaveLength(0)
    expect(screen.queryByText('This workspace is empty.')).toBeNull()
  })

  // The toast renders above the page, while an open modal covers the page's own copy.
  it('reports a failed dialog verb inside the dialog, not behind it', async () => {
    installSession()
    storeMock.renameEntry.mockRejectedValueOnce(new Error('name taken'))
    renderView()
    await screen.findByText('Bracket')
    fireEvent.click(screen.getByLabelText('Rename Bracket'))
    fireEvent.change(screen.getByLabelText('Entry name'), { target: { value: 'Plate' } })
    fireEvent.click(screen.getByText('Rename'))
    await screen.findByText(/name taken/)
    // The dialog is still open, so the typed name is not lost.
    expect(screen.getByLabelText('Entry name')).toBeTruthy()
  })
})
