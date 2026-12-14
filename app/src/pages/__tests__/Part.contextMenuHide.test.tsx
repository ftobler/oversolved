/**
 * Page-level proof of the context menu's Hide/Show rule: with several parts
 * selected, right-clicking one of them hides or shows all of them in ONE undo
 * step. The selection stays, so Show right after Hide brings the same set back,
 * and Show all parts names only the parts the parts list holds hidden.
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

const mockSolveViaWorker = vi.hoisted(() => vi.fn())

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))

vi.mock('../../components/Viewport', async () => {
  const React = await import('react')
  return {
    __esModule: true,
    default: React.forwardRef(function MockViewport(
      props: { onRightClick?: (pos: [number, number]) => void },
      ref: React.Ref<unknown>,
    ) {
      React.useImperativeHandle(ref, () => ({
        autoZoomToFit: (_force?: boolean, onSettled?: () => void) => { onSettled?.() },
        cancelPendingFit: vi.fn(),
        captureScreenshotForSaving: vi.fn(),
        alignCameraToFrame: vi.fn(),
        alignCameraToFace: vi.fn(),
      }))
      return (
        <div data-testid="viewport">
          <button data-testid="viewport-ctx" onClick={() => props.onRightClick?.([0, 0])} />
        </div>
      )
    }),
  }
})

// ex4 is suppressed: its part is absent from the solve, so Show all must leave
// it absent instead of inventing a body the parts list never showed.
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
    suppressed: true
    extrude: { sketch: '$sk1', distance: 40, direction: 'normal' }
`

const PARTS = {
  body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] },
  body_ex2: { id: 'body_ex2', created_by: 'ex2', modified_by: [] },
  body_ex3: { id: 'body_ex3', created_by: 'ex3', modified_by: [] },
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

// The row's own dots open the same board its right-click does, at a known point.
// Rows are listed in the store's body order, which is the fixture's order. The
// tree rows carry the same button title, so the query is scoped to the card.
function openPartMenu(rowIndex: number) {
  const dots = document.querySelectorAll<HTMLElement>('.parts-list .part-context-btn')
  if (!dots[rowIndex]) throw new Error(`no parts row ${rowIndex}`)
  fireEvent.click(dots[rowIndex])
}

function partStyle(): Record<string, { visible?: boolean }> {
  return usePartEditorStore.getState().doc?.part_style ?? {}
}

describe('Part context menu Hide acts on the selection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSelection()
    mockSolveViaWorker.mockResolvedValue({ result: {}, bodies: PARTS, pick_bodies: {}, _build_state: null })
  })

  it('hides every selected part in one undo step, and Show all brings them back', async () => {
    await renderPart()
    act(() => {
      useSketchEditorStore.getState().addToNormalSelection('@body_ex1')
      useSketchEditorStore.getState().addToNormalSelection('@body_ex2')
    })

    openPartMenu(0)
    // The right-clicked row is in the selection, so the item names both parts.
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide 2 items' }))

    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(false))
    expect(partStyle().body_ex1?.visible).toBe(false)
    expect(partStyle().body_ex3?.visible).toBeUndefined()
    expect(usePartEditorStore.getState().undoStack).toHaveLength(1)
    // Hiding does not clear the selection: Show right after brings it back.
    expect(useSketchEditorStore.getState().normalSelection.has('@body_ex1')).toBe(true)
    expect(useSketchEditorStore.getState().normalSelection.has('@body_ex2')).toBe(true)

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show all parts' }))

    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(true))
    expect(partStyle().body_ex1?.visible).toBe(true)
    // body_ex3 was never hidden, so Show all leaves its flag absent (visible).
    expect(partStyle().body_ex3?.visible).toBeUndefined()
    expect(usePartEditorStore.getState().undoStack).toHaveLength(2)

    // One undo puts the two hidden parts back, and the suppressed part never
    // gained a part_style entry on the way through.
    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(false))
    expect(partStyle().body_ex1?.visible).toBe(false)
    expect(partStyle().body_ex3?.visible).toBeUndefined()
    expect(partStyle().body_ex4).toBeUndefined()
  })

  it('acts on the clicked part alone when it is outside the selection', async () => {
    await renderPart()
    act(() => { useSketchEditorStore.getState().addToNormalSelection('@body_ex1') })

    openPartMenu(1)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide' }))

    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(false))
    expect(partStyle().body_ex1?.visible).toBeUndefined()
    expect(usePartEditorStore.getState().undoStack).toHaveLength(1)
  })

  it('hides the whole selection from a viewport right-click on a selected part', async () => {
    await renderPart()
    act(() => {
      useSketchEditorStore.getState().addToNormalSelection('@body_ex1')
      useSketchEditorStore.getState().addToNormalSelection('@body_ex2')
      useEditorState.setState({ hoveredSelectionId: '@body_ex1' })
    })

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide 2 items' }))

    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(false))
    expect(partStyle().body_ex1?.visible).toBe(false)
    expect(usePartEditorStore.getState().undoStack).toHaveLength(1)
  })
})
