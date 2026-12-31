import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { freshLocalDb, seedStore } from './workspacesHarness'
import { createWorkspaceSession } from '@/workspace/session'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { useRecoveryStore } from '@/stores/recoveryStore'

vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

import WorkspaceView from '@/pages/WorkspaceView'

// A verb on the workspace view is a finished write, not a document session:
// there is nothing to come back to, so it is checkpointed on the spot. Left
// ahead of the checkpoint, the workspace reads as unsaved, the next "New part"
// is held by the discard guard, and Discard on the recovery prompt resets the
// working copy to before the write (deleting the entry the add just made).
//
// Real IndexedDB and the shipped store, so `open().ahead` is the same answer the
// recovery prompt reads.

function pickedFile(name: string, bytes: Uint8Array): File {
  return {
    name,
    size: bytes.byteLength,
    type: '',
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    },
  } as unknown as File
}

async function openWorkspace(): Promise<{ store: ReturnType<typeof seedStore>; workspace: string }> {
  const store = seedStore()
  const { workspace } = await store.create('Shop', { docKind: 'part' })
  useWorkspaceSessionStore.setState({ session: createWorkspaceSession(workspace, store) })
  // WorkspacePage registers the workspace, which is what makes the header's
  // dirty flag follow `ahead`; the view alone does not.
  useUnsavedChangesStore.getState().setWorkspace(workspace)
  render(
    <MemoryRouter initialEntries={[`/workspaces/${workspace}`]}>
      <Routes>
        <Route path="/workspaces/:workspaceId" element={<WorkspaceView />} />
        <Route path="/workspaces/:workspaceId/entries/:entryId" element={<div>EDITOR</div>} />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findByText('Entries')
  return { store, workspace }
}

async function addPart(): Promise<void> {
  fireEvent.click(screen.getByLabelText('New part'))
  fireEvent.change(screen.getByPlaceholderText('Part name'), { target: { value: 'Plate' } })
  fireEvent.click(screen.getByText('Create'))
  await screen.findByText('EDITOR')
}

// The dirty flag is derived asynchronously; reading it once after the write has
// landed is the same read the header makes, so a stale `true` cannot hide.
async function expectSaved(store: ReturnType<typeof seedStore>, workspace: string): Promise<void> {
  await waitFor(async () => expect((await store.open(workspace)).ahead).toBe(false))
  await act(async () => { await useUnsavedChangesStore.getState().refreshWorkspaceDirty() })
  expect(useUnsavedChangesStore.getState().dirty).toBe(false)
}

beforeEach(() => {
  freshLocalDb()
  useWorkspaceSessionStore.setState({ session: null })
  useUnsavedChangesStore.getState().dismissConfirm()
  useUnsavedChangesStore.getState().setWorkspace(null)
  useRecoveryStore.getState().reset()
})

describe('WorkspaceView writes are saved at once', () => {
  it('saves an entry rename, so the next New part opens the editor', async () => {
    const { store, workspace } = await openWorkspace()

    fireEvent.click(await screen.findByLabelText('Rename Shop'))
    fireEvent.change(screen.getByLabelText('Entry name'), { target: { value: 'Plate' } })
    fireEvent.click(screen.getByText('Rename'))
    await screen.findByLabelText('Rename Plate')
    await expectSaved(store, workspace)

    await addPart()
    expect(useUnsavedChangesStore.getState().pendingCallback).toBeNull()
    // The recovery prompt's only trigger is `ahead`, and begin() answers
    // whether it armed the ask.
    expect(await useRecoveryStore.getState().begin(workspace)).toBe(false)
    // The rename survives the add, rather than being rolled back to "Shop".
    expect((await store.listEntries(workspace)).find(entry => entry.id === workspace)?.name).toBe('Plate')
    expect((await store.open(workspace)).ahead).toBe(false)
  })

  it('saves a workspace rename, so the next New part opens the editor', async () => {
    const { store, workspace } = await openWorkspace()

    fireEvent.click(screen.getByLabelText('Rename workspace'))
    fireEvent.change(screen.getByLabelText('Workspace name'), { target: { value: 'Shop Floor' } })
    fireEvent.click(screen.getByText('Rename'))
    await waitFor(() =>
      expect(document.querySelector('.workspace-identity-name')?.textContent).toBe('Shop Floor'))
    await expectSaved(store, workspace)

    await addPart()
    expect(useUnsavedChangesStore.getState().pendingCallback).toBeNull()
    expect(await useRecoveryStore.getState().begin(workspace)).toBe(false)
    expect((await store.listEntries(workspace)).filter(entry => entry.kind === 'document')).toHaveLength(2)
    expect((await store.open(workspace)).ahead).toBe(false)
  })

  it('saves a file byte replace, so the next New part opens the editor', async () => {
    const { store, workspace } = await openWorkspace()
    await store.addEntry(workspace, {
      id: 'shaft', kind: 'file', name: 'shaft.step', mime: 'application/step', bytes: new Uint8Array([1, 2, 3]),
    })

    const input = await screen.findByLabelText('Replace shaft.step')
    fireEvent.change(input, { target: { files: [pickedFile('shaft.step', new Uint8Array([4, 5, 6]))] } })
    await waitFor(async () => {
      const row = (await store.listEntries(workspace)).find(entry => entry.id === 'shaft')
      expect(row?.rev).toBe(2)
    })
    await expectSaved(store, workspace)

    await addPart()
    expect(useUnsavedChangesStore.getState().pendingCallback).toBeNull()
    expect(await useRecoveryStore.getState().begin(workspace)).toBe(false)
    expect((await store.listEntries(workspace)).some(entry => entry.name === 'Plate')).toBe(true)
    expect((await store.open(workspace)).ahead).toBe(false)
  })
})
