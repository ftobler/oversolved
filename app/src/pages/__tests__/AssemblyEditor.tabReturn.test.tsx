// An assembly is open, one of its parts is edited and saved in another tab, the
// user comes back. The whole route is mounted over real IndexedDB; the other tab
// is an IdbCarrier, which writes the same rows without this tab hearing of it.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle } from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const h = vi.hoisted(() => ({ solveAssemblyViaWorker: vi.fn() }))

vi.mock('@/components/Viewport/AssemblyViewport', () => ({
  default: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({ captureScreenshotForSaving: vi.fn(), whenFramed: vi.fn() }))
    return <div data-testid="assembly-viewport" />
  }),
}))
vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: h.solveAssemblyViaWorker,
  cancelAssemblySolver: vi.fn(),
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
}))
vi.mock('@/kernel/worker/solverClient', () => ({
  buildBundleViaWorker: vi.fn(),
  exportAssemblyViaWorker: vi.fn(),
}))

import WorkspacePage from '@/pages/WorkspacePage'
import { ToastProvider } from '@/contexts/ToastContext'
import { executeCommand } from '@/hooks/commandRegistry'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { useRecoveryStore } from '@/stores/recoveryStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { resetWorkspaceIdb } from '@/workspace/__tests__/idbHarness'
import { IdbCarrier } from '@/workspace/idbCarrier'
import { getWorkspaceStore } from '@/workspace/store'

const PART_TEXT = 'kind: part\nfeatures: []\n'

function assemblyText(...docIds: string[]): string {
  return [
    'kind: assembly',
    'features:',
    ...docIds.flatMap((docId, i) => [
      `  - id: inst_${i}`,
      '    kind: part_instance',
      '    instance:',
      `      handle: p${i}`,
      `      doc_id: ${docId}`,
      '      doc_rev: 1',
      '      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
    ]),
    '',
  ].join('\n')
}

// Long enough for the list, the comparison and a solve it asks for: a test that
// expects no solve would otherwise only prove that it looked too early. React
// commits a solve request when `act` ends, so the solve itself needs a second one.
const settle = async () => {
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)) })
}

let workspace: string
let otherTab: IdbCarrier

// The solves of the open assembly; a sub-assembly's own solve is not counted.
const solves = () => h.solveAssemblyViaWorker.mock.calls.filter(call => call[0] === workspace)
const lastHashes = () => solves().at(-1)![2] as Record<string, string>
const dirty = () => useUnsavedChangesStore.getState().dirty

async function saveElsewhere(id: string, text: string, docKind = 'part'): Promise<void> {
  await otherTab.write({ id, kind: 'document', docKind, name: id, text })
  await otherTab.checkpoint()
}

async function returnToTab(): Promise<void> {
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await settle()
}

async function openAssembly(...docIds: string[]): Promise<void> {
  const store = getWorkspaceStore()
  workspace = (await store.create('Machine', { docKind: 'assembly', text: assemblyText(...docIds) })).workspace
  for (const id of ['plate', 'bolt', 'spare']) {
    await store.addEntry(workspace, { id, kind: 'document', docKind: 'part', name: id, text: PART_TEXT })
  }
  await store.addEntry(workspace, { id: 'sub', kind: 'document', docKind: 'assembly', name: 'sub', text: assemblyText('bolt') })
  await store.checkpoint(workspace)
  otherTab = new IdbCarrier(workspace)
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[`/workspaces/${workspace}/entries/${workspace}`]}>
        <Routes>
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<WorkspacePage />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  )
  await waitFor(() => expect(solves()).toHaveLength(1), { timeout: 8000 })
  await settle()
  expect(solves()).toHaveLength(1)
}

beforeEach(() => {
  resetWorkspaceIdb()
  localStorage.clear()
  h.solveAssemblyViaWorker.mockReset()
  h.solveAssemblyViaWorker.mockImplementation(async () => ({
    id: 1, kind: 'solveAssembly', ok: true, payload: { transforms: {}, bodies: {}, localAnchors: {} },
  }))
  useRecoveryStore.getState().reset()
  useUnsavedChangesStore.getState().setWorkspace(null)
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.getState().clearAssemblyHistory()
})

describe('AssemblyEditor on a return to its tab', () => {
  it('solves once for a part edited elsewhere, which is not an edit of the assembly', async () => {
    await openAssembly('plate')
    const before = lastHashes().plate
    const doc = useAssemblyStore.getState().doc

    await saveElsewhere('plate', `${PART_TEXT}# edit\n`)
    await returnToTab()

    expect(solves()).toHaveLength(2)
    expect(lastHashes().plate).not.toBe(before)
    expect(useAssemblyStore.getState().doc).toBe(doc)
    expect(useAssemblyStore.getState().undoStack).toHaveLength(0)
    expect(dirty()).toBe(false)

    await returnToTab()
    expect(solves()).toHaveLength(2)
  }, 15000)

  it('solves once for a part inside a sub-assembly', async () => {
    await openAssembly('sub')
    await saveElsewhere('bolt', `${PART_TEXT}# edit\n`)
    await returnToTab()
    expect(solves()).toHaveLength(2)
    expect(dirty()).toBe(false)
  }, 15000)

  it('solves for a part trashed elsewhere, and again when it is restored', async () => {
    await openAssembly('plate')
    await otherTab.remove('plate')
    await returnToTab()
    expect(solves()).toHaveLength(2)
    expect(lastHashes()).toEqual({})

    await otherTab.restore('plate')
    await returnToTab()
    expect(solves()).toHaveLength(3)
  }, 15000)

  it('does not solve for a document it does not use, but lists its new name', async () => {
    await openAssembly('plate')
    await otherTab.write({ id: 'spare', kind: 'document', docKind: 'part', name: 'Spare 2', text: `${PART_TEXT}# edit\n` })
    await otherTab.checkpoint()
    await otherTab.write({ id: 'plate', kind: 'document', docKind: 'part', name: 'Cover plate', text: PART_TEXT })
    await otherTab.checkpoint()
    await returnToTab()

    expect(solves()).toHaveLength(1)
    expect(document.body.textContent).toContain('Cover plate')
  }, 15000)

  it('does not solve for its own save', async () => {
    await openAssembly('plate')
    act(() => { executeCommand('set_part_fixed_oneshot', { handle: 'p0', fixed: true }) })
    await settle()
    const count = solves().length
    expect(dirty()).toBe(true)

    await act(async () => { await useUnsavedChangesStore.getState().saveHandler!() })
    await settle()
    await returnToTab()

    expect(dirty()).toBe(false)
    expect(solves()).toHaveLength(count)
  }, 15000)

  it('does not solve for its own save after a rebuild, whose solve carried no hashes', async () => {
    await openAssembly('plate')
    act(() => { document.querySelector<HTMLElement>('[aria-label^="Rebuild geometry"]')!.click() })
    await settle()
    expect(solves()).toHaveLength(2)
    await act(async () => { await useUnsavedChangesStore.getState().saveHandler!() })
    await settle()
    expect(solves()).toHaveLength(2)

    await saveElsewhere('plate', `${PART_TEXT}# edit\n`)
    await returnToTab()
    expect(solves()).toHaveLength(3)
  }, 15000)

  it('stays marked unsaved after a save from outside', async () => {
    await openAssembly('plate')
    act(() => { executeCommand('set_part_fixed_oneshot', { handle: 'p0', fixed: true }) })
    await settle()
    expect(dirty()).toBe(true)

    await saveElsewhere('plate', `${PART_TEXT}# edit\n`)
    await returnToTab()

    expect(dirty()).toBe(true)
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)
  }, 15000)

  it('waits with the solve until an armed mate field closes', async () => {
    await openAssembly('plate', 'bolt')
    act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' }) })
    await saveElsewhere('plate', `${PART_TEXT}# edit\n`)
    await returnToTab()
    expect(solves()).toHaveLength(1)

    act(() => { useAssemblyStore.getState().setActiveMateField(null) })
    await settle()
    expect(solves()).toHaveLength(2)
  }, 15000)
})
