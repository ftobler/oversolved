import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { freshLocalDb, seedStore } from './workspacesHarness'
import { ToastProvider } from '@/contexts/ToastContext'
import { createWorkspaceSession } from '@/workspace/session'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { resetModalEscape } from '@/utils/core/modalEscape'

vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

import WorkspaceView from '@/pages/WorkspaceView'

// A drop on the workspace view joins THIS workspace through the same paths
// Upload and the STEP mode dialog use, and never navigates away from it.

function droppedFile(name: string, bytes: number[] | string, type = ''): File {
  const payload = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes)
  return {
    name,
    size: payload.byteLength,
    type,
    async arrayBuffer() {
      return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
    },
  } as unknown as File
}

function transferOf(files: File[], items?: unknown[]): DataTransfer {
  return (items === undefined
    ? { files, types: ['Files'] }
    : { files, types: ['Files'], items }) as unknown as DataTransfer
}

function drop(transfer: DataTransfer) {
  fireEvent.dragEnter(window, { dataTransfer: transfer })
  fireEvent.dragOver(window, { dataTransfer: transfer })
  fireEvent.drop(window, { dataTransfer: transfer })
}

function folderItem(name: string) {
  return {
    kind: 'file',
    getAsFile: () => null,
    webkitGetAsEntry: () => ({ isDirectory: true, name }),
  }
}

// Adoption does several trailing IDB writes, and the store event re-runs the
// view's load; drain both before reading or asserting.
async function settle() {
  await act(async () => {
    for (let i = 0; i < 50; i++) await new Promise(resolve => setTimeout(resolve, 0))
  })
}

async function openWorkspace(): Promise<{ workspace: string; store: ReturnType<typeof seedStore> }> {
  const store = seedStore()
  const { workspace } = await store.create('Shop', { docKind: 'part' })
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
  await screen.findByText('Entries')
  return { workspace, store }
}

const STEP_BYTES = 'ISO-10303-21;\nHEADER;\nENDSEC;\nEND-STEP;\n'

beforeEach(() => {
  freshLocalDb()
  useWorkspaceSessionStore.setState({ session: null })
  resetModalEscape()
})

describe('WorkspaceView drop import', () => {
  it('adds one dropped document to this workspace', async () => {
    const { workspace, store } = await openWorkspace()

    drop(transferOf([droppedFile('widget.yaml', 'kind: part\n')]))
    await settle()

    const entries = await store.listEntries(workspace)
    expect(entries).toHaveLength(2)  // the seed document and the drop
    expect(entries.some(entry => entry.name === 'widget')).toBe(true)
    await screen.findByText('widget', { selector: '.workspace-entry-name' })
    expect(screen.queryByText('EDITOR')).toBeNull()
  })

  it('adds both rows of a two-file drop', async () => {
    const { workspace, store } = await openWorkspace()

    drop(transferOf([
      droppedFile('widget.yaml', 'kind: part\n'),
      droppedFile('notes.txt', 'hello', 'text/plain'),
    ]))
    await settle()

    const entries = await store.listEntries(workspace)
    expect(entries).toHaveLength(3)
    expect(entries.some(entry => entry.name === 'widget')).toBe(true)
    expect(entries.some(entry => entry.kind === 'file' && entry.name === 'notes.txt')).toBe(true)
    await screen.findByText('notes.txt', { selector: '.workspace-entry-name' })
  })

  it('asks a dropped STEP for its mode, then lands the part', async () => {
    const { workspace, store } = await openWorkspace()

    drop(transferOf([droppedFile('bracket.step', STEP_BYTES)]))
    expect(await screen.findByRole('heading', { name: 'Import bracket.step' })).toBeInTheDocument()
    expect(await store.listEntries(workspace)).toHaveLength(1)

    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('.dialog-component-buttons button'))
      .find(candidate => candidate.textContent === 'Import')
    if (confirm === undefined) throw new Error('no Import button')
    await act(async () => { fireEvent.click(confirm) })
    await settle()

    const entries = await store.listEntries(workspace)
    expect(entries.some(entry => entry.kind === 'file' && entry.name === 'bracket.step')).toBe(true)
    expect(entries.some(entry => entry.docKind === 'part' && entry.name === 'bracket')).toBe(true)
    await waitFor(() => expect(screen.getAllByLabelText('bracket').length).toBeGreaterThan(0))
    expect(screen.queryByText('EDITOR')).toBeNull()
  })

  it('says drop files not folders, and changes nothing', async () => {
    const { workspace, store } = await openWorkspace()

    drop(transferOf([], [folderItem('cad')]))

    expect(await screen.findByText('Drop files, not folders.')).toBeInTheDocument()
    expect(await store.listEntries(workspace)).toHaveLength(1)
  })

  it('shows the workspace drop cue while a file drag is over the page', async () => {
    await openWorkspace()
    const transfer = transferOf([])

    fireEvent.dragEnter(window, { dataTransfer: transfer })
    expect(screen.getByText('Drop files to add to this workspace')).toBeInTheDocument()

    fireEvent.dragLeave(window, { dataTransfer: transfer })
    expect(screen.queryByText('Drop files to add to this workspace')).not.toBeInTheDocument()
  })

  it('blocks a drop while a dialog is open and says to finish it', async () => {
    const { workspace, store } = await openWorkspace()

    fireEvent.click(await screen.findByLabelText('Rename Shop'))
    expect(await screen.findByText('Rename Entry')).toBeInTheDocument()

    drop(transferOf([droppedFile('widget.yaml', 'kind: part\n')]))

    expect(await screen.findByText('Finish the open dialog before dropping files.')).toBeInTheDocument()
    expect(await store.listEntries(workspace)).toHaveLength(1)
  })
})
