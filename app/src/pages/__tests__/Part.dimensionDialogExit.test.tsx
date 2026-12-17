/**
 * Exiting a sketch while a posted dimension's value dialog is open closes the
 * dialog and drops the placement bookkeeping before the edit session commits.
 * The placed dimension keeps the value it was created with, and the history
 * holds exactly the session's one commit: no cancel mutation and no confirmed
 * value write lands outside the edit.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { useSketchEditorStore, useSketchUiStore, getSketchCallback } from '@/stores/sketchEditorStore'
import { openDimensionEditor } from '@/stores/dimensionEditor'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { initializeTools } from '@/tools'
import { useEditorState } from '@/hooks/useEditorState'
import type { Mutation, SketchFeature } from '@/types/cad'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

const SKETCH_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
    entities:
      - id: l1
        kind: line
    initial:
      l1: [0, 0, 10, 0]
`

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

describe('Part - leaving a sketch closes its open dimension dialog', () => {
  beforeAll(() => { initializeTools() })

  beforeEach(() => {
    vi.clearAllMocks()
    useSketchEditorStore.getState().setActiveTool(null)
    useEditorState.setState({
      editingFeatureId: null,
      normalSelection: new Set(),
      activePickField: null,
      modeStack: [],
      drawPoints: [],
      dimensionPicks: [],
      pendingBrepProjectionIds: [],
      pendingPlacementConstraintId: null,
    })
    useSketchUiStore.setState({ pendingDialog: null })
  })

  it('drops the dialog and placement state and commits only the placed value', async () => {
    partDocStoreMock({ content: SKETCH_DOC })
    renderPart()
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))

    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())
    fireEvent.click(screen.getByTitle('Edit sketch'))
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe('sk1'))

    // A real placement transaction with the measured constraint already
    // inserted, then the dialog the placement opens.
    await act(async () => { getSketchCallback('beginPlacement')!() })
    await act(async () => {
      (getSketchCallback('onMutation') as (m: Mutation) => unknown)({
        type: 'add_constraint', id: 'c_len_1', featureId: 'sk1', kind: 'length',
        targets: ['entity:sk1:l1'], value: 12,
      })
    })
    const onCancel = vi.fn()
    const onCommit = vi.fn()
    act(() => {
      useSketchEditorStore.setState({
        pendingPlacementConstraintId: 'c_len_1',
        pendingBrepProjectionIds: ['proj_scratch'],
      })
      openDimensionEditor({
        featureId: 'sk1', cid: 'c_len_1', clientPos: [10, 10],
        value: 12, kind: 'length', label: 'Length', quantity: 'length',
        placement: { onCommit, onCancel },
      })
    })
    expect(useSketchUiStore.getState().pendingDialog).not.toBeNull()
    expect(useSketchUiStore.getState().pendingDialog?.ownerFeatureId).toBe('sk1')

    const undoBefore = usePartEditorStore.getState().undoStack.length

    await act(async () => {
      fireEvent.click(document.querySelector('.feature-item.editing .feature-ok-btn')!)
    })
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBeNull())

    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBeNull()
    expect(useSketchEditorStore.getState().pendingBrepProjectionIds).toEqual([])
    expect(onCancel).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()

    // The placed dimension keeps the value it was created with.
    const feature = usePartEditorStore.getState().doc?.features
      ?.find(f => f.id === 'sk1') as SketchFeature | undefined
    const constraint = feature?.constraints?.find(c => c.id === 'c_len_1')
    expect(constraint).toMatchObject({ kind: 'length', value: 12 })

    // The journal holds exactly the session commit: no extra undo entry from a
    // cancel mutation or a confirmed dialog write.
    const undo = usePartEditorStore.getState().undoStack
    expect(undo.length).toBe(undoBefore + 1)
  })
})
