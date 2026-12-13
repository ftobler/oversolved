import { describe, it, expect, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { freshLocalDb, renderWorkspaces, seedStore } from './workspacesHarness'
import { resetModalEscape } from '@/utils/core/modalEscape'

// A drop on the library is one import through the same classifier the toolbar's
// gestures use: one new workspace for a file or a bag, the STEP mode dialog
// first for a STEP, and a warning for a folder it cannot read.

function droppedFile(name: string, bytes: number[] | string): File {
  const payload = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes)
  return {
    name,
    size: payload.byteLength,
    type: '',
    async arrayBuffer() {
      return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
    },
  } as unknown as File
}

function transferOf(files: File[], items?: unknown[]): DataTransfer {
  // jsdom has no DataTransfer, so the drop carries the three fields the hook and
  // its readers touch; `items` is the folder-identifying form.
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

function clickDialogButton(label: string) {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.dialog-component-buttons button'))
    .find(candidate => candidate.textContent === label)
  if (button === undefined) throw new Error(`no dialog button "${label}"`)
  fireEvent.click(button)
}

const STEP_BYTES = 'ISO-10303-21;\nHEADER;\nENDSEC;\nEND-STEP;\n'

beforeEach(() => {
  freshLocalDb()
  resetModalEscape()
})

describe('Workspaces drop import', () => {
  it('imports one dropped document as a new workspace and states the copy', async () => {
    renderWorkspaces()
    await waitFor(() => expect(screen.getByText('No workspaces yet.')).toBeInTheDocument())

    drop(transferOf([droppedFile('widget.yaml', 'kind: part\n')]))

    expect(await screen.findByText(/Copied 1 entries into this workspace/)).toBeInTheDocument()
    const summaries = await seedStore().list()
    expect(summaries).toHaveLength(1)
    expect(summaries[0]!.name).toBe('widget')
  })

  it('imports two dropped files into exactly one workspace', async () => {
    renderWorkspaces()
    await waitFor(() => expect(screen.getByText('No workspaces yet.')).toBeInTheDocument())

    drop(transferOf([
      droppedFile('widget.yaml', 'kind: part\n'),
      droppedFile('notes.txt', 'hello'),
    ]))

    expect(await screen.findByText(/Copied 2 entries into this workspace/)).toBeInTheDocument()
    const summaries = await seedStore().list()
    expect(summaries).toHaveLength(1)
    const entries = await seedStore().listEntries(summaries[0]!.workspace)
    expect(entries.map(entry => entry.name).sort()).toEqual(['notes.txt', 'widget'])
  })

  it('asks a dropped STEP for its mode before writing anything', async () => {
    renderWorkspaces()
    await waitFor(() => expect(screen.getByText('No workspaces yet.')).toBeInTheDocument())

    drop(transferOf([droppedFile('bracket.step', STEP_BYTES)]))

    expect(await screen.findByRole('heading', { name: 'Import bracket.step' })).toBeInTheDocument()
    expect(await seedStore().list()).toHaveLength(0)

    clickDialogButton('Import')
    expect(await screen.findByText(/Copied 2 entries into this workspace/)).toBeInTheDocument()
    const summaries = await seedStore().list()
    expect(summaries).toHaveLength(1)
    const entries = await seedStore().listEntries(summaries[0]!.workspace)
    expect(entries.some(entry => entry.kind === 'file' && entry.name === 'bracket.step')).toBe(true)
    expect(entries.some(entry => entry.docKind === 'part' && entry.name === 'bracket')).toBe(true)
  })

  it('names a dropped folder and points at Import folder', async () => {
    renderWorkspaces()
    await waitFor(() => expect(screen.getByText('No workspaces yet.')).toBeInTheDocument())

    drop(transferOf([], [folderItem('cad')]))

    expect(await screen.findByText(/Folders cannot be dropped: cad\./)).toBeInTheDocument()
    expect(screen.getByText(/Use Import folder instead\./)).toBeInTheDocument()
    expect(await seedStore().list()).toHaveLength(0)
    expect(screen.getByText('No workspaces yet.')).toBeInTheDocument()
  })

  it('shows the drop cue while a file drag is over the page', async () => {
    renderWorkspaces()
    await waitFor(() => expect(screen.getByText('No workspaces yet.')).toBeInTheDocument())
    const transfer = transferOf([])

    fireEvent.dragEnter(window, { dataTransfer: transfer })
    expect(screen.getByText('Drop files to import')).toBeInTheDocument()

    fireEvent.dragLeave(window, { dataTransfer: transfer })
    expect(screen.queryByText('Drop files to import')).not.toBeInTheDocument()

    fireEvent.dragEnter(window, { dataTransfer: transfer })
    fireEvent.drop(window, { dataTransfer: transfer })
    expect(screen.queryByText('Drop files to import')).not.toBeInTheDocument()
  })

  it('blocks a drop while a dialog is open and says to finish it', async () => {
    renderWorkspaces()
    await waitFor(() => expect(screen.getByText('No workspaces yet.')).toBeInTheDocument())

    await userEvent.click(screen.getByTitle('New part workspace'))
    expect(await screen.findByText('Create New Part Workspace')).toBeInTheDocument()

    drop(transferOf([droppedFile('widget.yaml', 'kind: part\n')]))

    expect(await screen.findByText('Finish the open dialog before dropping files.')).toBeInTheDocument()
    expect(await seedStore().list()).toHaveLength(0)
    expect(screen.queryByText(/Copied 1 entries/)).not.toBeInTheDocument()
  })
})
