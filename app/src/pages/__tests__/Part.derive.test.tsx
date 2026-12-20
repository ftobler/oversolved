// The derive part flow on the real page: toolbar gate, parts-only picker with
// the cycle guard, insert into the open edit session, the source chip and its
// new-tab action.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import type { WorkspaceSession } from '@/workspace/session'
import type { EntryMeta } from '@/workspace/types'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn(async () => ({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null })),
  cancelSolver: vi.fn(),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

const DERIVE_DOC = `version: 10
kind: part
features:
  - id: dv1
    kind: derive_part
    label: Copy
    derive_part:
      source: part-src
      targets: ['@sk1']
      operation: subtract
      target_body: '@body_ex1'
`

const entries: EntryMeta[] = [
  { id: 'doc-1', path: 'documents/Host.yaml', kind: 'document', name: 'Host', docKind: 'part', rev: 1, updatedAt: 0 },
  { id: 'part-src', path: 'documents/Bracket.yaml', kind: 'document', name: 'Bracket', docKind: 'part', rev: 4, updatedAt: 0 },
  { id: 'part-other', path: 'documents/Other.yaml', kind: 'document', name: 'Other', docKind: 'part', rev: 1, updatedAt: 0 },
  { id: 'part-cycle', path: 'documents/Loop.yaml', kind: 'document', name: 'Loop', docKind: 'part', rev: 1, updatedAt: 0 },
  { id: 'asm-1', path: 'assemblies/Gripper.yaml', kind: 'document', name: 'Gripper', docKind: 'assembly', rev: 1, updatedAt: 0 },
]

function installSession() {
  const session = {
    workspace: 'ws-1',
    listEntries: vi.fn(async () => entries),
    referenceEdges: vi.fn(async () => ({ 'part-cycle': ['doc-1'] })),
    readEntry: vi.fn(async (id: string) => ({
      kind: 'document', id, name: entries.find(entry => entry.id === id)?.name ?? id,
      path: `documents/${id}.yaml`, text: '', rev: 1, updatedAt: 0,
    })),
    writeEntry: vi.fn(), resolveFile: vi.fn(), referencesOf: vi.fn(),
  } as unknown as WorkspaceSession
  useWorkspaceSessionStore.setState({ session })
  return session
}

function renderPart() {
  return render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

describe('Part derive flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    partDocStoreMock()
    installSession()
    useEditorState.setState({
      normalSelection: new Set(),
      selectedPicks: new Map(),
      activePickField: null,
      modeStack: [],
      editingFeatureId: null,
      activeFeatureId: null,
      pickBoundary: null,
      rollbackPosition: null,
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    useWorkspaceSessionStore.setState({ session: null })
  })

  it('opens the picker, filters to parts, disables refused candidates and inserts a derive', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    renderPart()
    await screen.findByTitle('Derive Part')
    await waitFor(() => expect(usePartEditorStore.getState().doc).not.toBeNull())
    await act(async () => { fireEvent.click(screen.getByTitle('Derive Part')) })
    expect(await screen.findByText('Bracket')).toBeInTheDocument()
    expect(screen.queryByText('Gripper')).toBeNull()
    const loop = screen.getByText('Loop').closest('button') as HTMLButtonElement
    expect(loop).toBeDisabled()
    expect(loop.title).toBe('Loop derives this part; deriving Loop would be circular')
    const host = screen.getByText('Host').closest('button') as HTMLButtonElement
    expect(host).toBeDisabled()
    expect(host.title).toBe('Host cannot derive itself')

    fireEvent.click(screen.getByText('Bracket'))
    fireEvent.click(screen.getByRole('button', { name: 'Derive' }))
    await waitFor(() => {
      expect(usePartEditorStore.getState().features.some(f => f.kind === 'derive_part')).toBe(true)
    })
    const feature = usePartEditorStore.getState().features.find(f => f.kind === 'derive_part')!
    expect(feature).toMatchObject({ kind: 'derive_part', derive_part: { source: 'part-src' } })
    await waitFor(() => expect(document.querySelector('.feature-edit-panel')).not.toBeNull())
    expect(await screen.findByText('Bracket', { selector: '.derive-source-name' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open in new tab' }))
    expect(openSpy).toHaveBeenCalled()
    expect(String(openSpy.mock.calls.at(-1)?.[0])).toContain('/workspaces/doc-1/entries/part-src')

    // OK commits the add as one undo entry.
    fireEvent.click(document.querySelector('.feature-edit-panel .feature-ok-btn')!)
    await waitFor(() => expect(usePartEditorStore.getState().undoStack).toHaveLength(1))
  }, 20_000)

  it('relinks an existing derive from its card and keeps its locations as one undo entry', async () => {
    partDocStoreMock({ content: DERIVE_DOC })
    renderPart()
    await screen.findByText("derive part 'Copy'", { selector: '.feature-name' })
    await waitFor(() => expect(usePartEditorStore.getState().doc).not.toBeNull())
    fireEvent.click(screen.getByTitle('Feature mode'))
    fireEvent.click(screen.getByTitle('Edit derive part'))
    await waitFor(() => expect(document.querySelector('.feature-edit-panel')).not.toBeNull())
    expect(await screen.findByText('Bracket', { selector: '.derive-source-name' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Relink' }))
    expect(await screen.findByText('Other')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Other'))
    const dialog = document.querySelector('.dialog-component') as HTMLElement
    fireEvent.click(within(dialog).getByRole('button', { name: 'Relink' }))

    await waitFor(() => {
      const feature = usePartEditorStore.getState().features.find(f => f.id === 'dv1')
      expect(feature?.kind === 'derive_part' && feature.derive_part.source).toBe('part-other')
    })
    expect(await screen.findByText('Other', { selector: '.derive-source-name' })).toBeInTheDocument()
    const feature = usePartEditorStore.getState().features.find(f => f.id === 'dv1')!
    expect(feature.kind === 'derive_part' && feature.derive_part.targets).toEqual(['@sk1'])
    expect(feature.kind === 'derive_part' && feature.derive_part.operation).toBe('subtract')

    const undoBefore = usePartEditorStore.getState().undoStack.length
    fireEvent.click(document.querySelector('.feature-edit-panel .feature-ok-btn')!)
    await waitFor(() => expect(document.querySelector('.feature-edit-panel')).toBeNull())
    expect(usePartEditorStore.getState().undoStack.length).toBe(undoBefore + 1)
  }, 20_000)

  it('opens the derive source in a new tab from the tree row menu', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    partDocStoreMock({ content: DERIVE_DOC })
    renderPart()
    const name = await screen.findByText("derive part 'Copy'", { selector: '.feature-name' })
    const row = name.closest('.feature-item') as HTMLElement
    fireEvent.click(row.querySelector('.feature-context-btn')!)
    const item = await screen.findByRole('menuitem', { name: 'Open source in new tab' })
    fireEvent.click(item)
    expect(openSpy).toHaveBeenCalled()
    expect(String(openSpy.mock.calls.at(-1)?.[0])).toContain('/workspaces/doc-1/entries/part-src')
  }, 20_000)
})
