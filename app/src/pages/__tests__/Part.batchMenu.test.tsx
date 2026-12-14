/**
 * Page-level proof of the batched row-menu verbs: the menu acts on the resolved
 * selection when the right-clicked row is part of it, every verb lands as ONE
 * undo entry for the whole set, and a clicked row outside the selection still
 * acts alone. The range itself is the tree's own Shift+click; the selection is
 * set directly here so the test names the batch, not the gesture.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { executeCommand } from '@/hooks/commandRegistry'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'
import type { PartFeature } from '@/types/cad'

const mockSolveViaWorker = vi.hoisted(() => vi.fn())

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

const DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
  - id: ex1
    kind: extrude
    label: Extrude 1
    extrude: { sketch: '$sk1', distance: 10, direction: 'normal' }
  - id: ex2
    kind: extrude
    label: Extrude 2
    extrude: { sketch: '$sk1', distance: 20, direction: 'normal' }
  - id: ex3
    kind: extrude
    label: Extrude 3
    extrude: { sketch: '$sk1', distance: 30, direction: 'normal' }
  - id: ex4
    kind: extrude
    label: Extrude 4
    extrude: { sketch: '$sk1', distance: 40, direction: 'normal' }
`

const PARTS = {
  body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] },
  body_ex2: { id: 'body_ex2', created_by: 'ex2', modified_by: [] },
  body_ex3: { id: 'body_ex3', created_by: 'ex3', modified_by: [] },
  body_ex4: { id: 'body_ex4', created_by: 'ex4', modified_by: [] },
}

function resetSelection() {
  useEditorState.setState({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    selectionDomain: 'sketch_2d',
    activeFeatureId: null,
    activeTool: null,
    activePickField: null,
    modeStack: [],
    rollbackPosition: null,
  })
}

function select(...ids: string[]) {
  act(() => {
    useSketchEditorStore.getState().setNormalSelection(new Set(ids))
  })
}

function treeRow(featureId: string): HTMLElement {
  const row = document.querySelector(`[data-oversolved-handle="tree:feature:${featureId}"]`)
  if (row === null) throw new Error(`no tree row for ${featureId}`)
  return row as HTMLElement
}

function rightClickTreeRow(featureId: string) {
  fireEvent.contextMenu(treeRow(featureId), { clientX: 30, clientY: 120 })
}

function openPartMenu(rowIndex: number) {
  const dots = document.querySelectorAll<HTMLElement>('.parts-list .part-context-btn')
  if (!dots[rowIndex]) throw new Error(`no parts row ${rowIndex}`)
  fireEvent.click(dots[rowIndex])
}

function features(): PartFeature[] {
  return usePartEditorStore.getState().doc?.features ?? []
}

function suppressed(featureId: string): boolean {
  return features().find(f => f.id === featureId)?.suppressed === true
}

function partStyle(): Record<string, { visible?: boolean; color?: string }> {
  return usePartEditorStore.getState().doc?.part_style ?? {}
}

function undoStack(): unknown[] {
  return usePartEditorStore.getState().undoStack
}

async function renderPart() {
  partDocStoreMock({ content: DOC })
  render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
  await waitFor(() => expect(usePartEditorStore.getState().parts?.body_ex3).toBeTruthy())
  fireEvent.click(screen.getByTitle('Feature mode'))
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSelection()
  mockSolveViaWorker.mockResolvedValue({ result: {}, bodies: PARTS, pick_bodies: {}, _build_state: null })
})

describe('batched context-menu verbs', () => {
  it('suppresses every selected feature in one undo step', async () => {
    await renderPart()
    select('@ex1', '@ex2', '@ex3')

    rightClickTreeRow('ex1')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Suppress 3 features' }))

    await waitFor(() => expect(suppressed('ex3')).toBe(true))
    expect(suppressed('ex1')).toBe(true)
    expect(suppressed('ex2')).toBe(true)
    expect(suppressed('ex4')).toBe(false)
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(suppressed('ex3')).toBe(false))
    expect(suppressed('ex1')).toBe(false)
    expect(suppressed('ex2')).toBe(false)
    expect(undoStack()).toHaveLength(0)
  })

  it('deletes every selected feature in one undo step', async () => {
    await renderPart()
    select('@ex2', '@ex3')

    rightClickTreeRow('ex2')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 2 features' }))

    await waitFor(() => expect(features().some(f => f.id === 'ex3')).toBe(false))
    expect(features().some(f => f.id === 'ex2')).toBe(false)
    expect(features().some(f => f.id === 'ex1')).toBe(true)
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(features().some(f => f.id === 'ex3')).toBe(true))
    expect(features().some(f => f.id === 'ex2')).toBe(true)
  })

  it('hides and then shows the same part range, two undo entries in total', async () => {
    await renderPart()
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide 2 items' }))
    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(false))
    expect(partStyle().body_ex1?.visible).toBe(false)
    expect(undoStack()).toHaveLength(1)

    select('@body_ex1', '@body_ex2')
    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show 2 items' }))
    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(true))
    expect(partStyle().body_ex1?.visible).toBe(true)
    expect(undoStack()).toHaveLength(2)
  })

  it('colors every selected part as one undo entry', async () => {
    await renderPart()
    // The solve seeds each body's default style, so the baseline is whatever
    // the page already shows; the batch must change exactly the two selected.
    const before = {
      ex1: partStyle().body_ex1?.color,
      ex2: partStyle().body_ex2?.color,
      ex3: partStyle().body_ex3?.color,
    }
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Color 2 parts' }))

    const input = await screen.findByPlaceholderText('#RRGGBB')
    fireEvent.change(input, { target: { value: '#FF0000' } })
    fireEvent.click(screen.getByText('Apply'))

    await waitFor(() => expect(partStyle().body_ex2?.color).toBe('#FF0000'))
    expect(partStyle().body_ex1?.color).toBe('#FF0000')
    expect(partStyle().body_ex3?.color).toBe(before.ex3)
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(partStyle().body_ex2?.color).toBe(before.ex2))
    expect(partStyle().body_ex1?.color).toBe(before.ex1)
  })

  it('acts on a clicked row outside the selection, that row alone', async () => {
    await renderPart()
    select('@ex1', '@ex2', '@ex3')

    rightClickTreeRow('ex4')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Suppress' }))

    await waitFor(() => expect(suppressed('ex4')).toBe(true))
    expect(suppressed('ex1')).toBe(false)
    expect(suppressed('ex2')).toBe(false)
    expect(suppressed('ex3')).toBe(false)
    expect(undoStack()).toHaveLength(1)
  })
})
