// @vitest-environment jsdom
//
// The value dialog belongs to the edit that opened it. Every edit exit drops
// the dialog and its placement bookkeeping before the session commit or cancel
// runs, and never invokes the dialog's onCancel: a placement cancel issues its
// own mutation, which must not land after the session commit.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, renderHook, screen, act, cleanup, fireEvent } from '@testing-library/react'
import ContextMenuDialog from '@/components/dialogs/ContextMenuDialog'
import { useEditFeature } from '@/pages/useEditFeature'
import { openDimensionEditor } from '@/stores/dimensionEditor'
import { setSketchCallback, useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { useSectionStore, DEFAULT_SECTION_STATE } from '@/stores/sectionStore'
import type { PartDoc, PartFeature } from '@/types/cad'

const SKETCH: PartFeature = { id: 'sk1', kind: 'sketch', label: 'Sketch 1' }
const EXTRUDE: PartFeature = {
  id: 'ex1', kind: 'extrude', label: 'Extrude 1',
  extrude: { sketch: [], distance: 5 },
}

function setup(features: PartFeature[]) {
  const docRef = { current: { features } as PartDoc }
  const commitEditSession = vi.fn()
  const cancelEditSession = vi.fn()
  const { result } = renderHook(() => useEditFeature({
    features,
    builtInIds: new Set(),
    startEditSession: vi.fn(),
    commitEditSession,
    cancelEditSession,
    docRef,
    requestSolve: vi.fn(),
  }))
  render(<ContextMenuDialog />)
  return { result, commitEditSession, cancelEditSession }
}

beforeEach(() => {
  setSketchCallback('onMutation', null)
  useEditorState.setState({
    editingFeatureId: null,
    rollbackPosition: null,
    pickBoundary: null,
    activePickField: null,
    modeStack: [],
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    pendingBrepProjectionIds: [],
    pendingPlacementConstraintId: null,
  })
  useSketchUiStore.getState().resetTransientState()
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
})

afterEach(() => {
  cleanup()
  setSketchCallback('onMutation', null)
})

describe('useEditFeature closes the value dialog on exit', () => {
  it('exiting a sketch clears placement and closes the dialog before the session commit', () => {
    const { result, commitEditSession, cancelEditSession } = setup([SKETCH])
    const onMutation = vi.fn()
    const onCancel = vi.fn()
    const onCommit = vi.fn()
    setSketchCallback('onMutation', onMutation)
    act(() => { result.current.enterEditSketch('sk1') })
    expect(useEditorState.getState().editingFeatureId).toBe('sk1')

    act(() => {
      useSketchEditorStore.setState({
        pendingPlacementConstraintId: 'c_len_1',
        pendingBrepProjectionIds: ['proj_1'],
      })
      openDimensionEditor({
        featureId: 'sk1', cid: 'c_len_1', clientPos: [10, 10],
        value: 12, kind: 'length', label: 'Length', quantity: 'length',
        placement: { onCommit, onCancel },
      })
    })
    expect(useSketchUiStore.getState().pendingDialog?.ownerFeatureId).toBe('sk1')
    const input = screen.getByRole('textbox', { name: /Length/ })
    fireEvent.change(input, { target: { value: '25' } })
    expect(input).toHaveValue('25')
    // The draft wrote live into the placement gesture as it was typed; what
    // follows is about the exit, which must write nothing of its own.
    expect(onMutation).toHaveBeenCalledWith(expect.objectContaining({ type: 'set_constraint_value', value: 25 }))
    onMutation.mockClear()
    const ok = screen.getByRole('button', { name: 'OK' })

    let atCommit: {
      dialog: unknown
      placement: string | null
      projections: string[]
    } | null = null
    commitEditSession.mockImplementation(() => {
      atCommit = {
        dialog: useSketchUiStore.getState().pendingDialog,
        placement: useSketchEditorStore.getState().pendingPlacementConstraintId,
        projections: [...useSketchEditorStore.getState().pendingBrepProjectionIds],
      }
    })

    act(() => { result.current.exitEditSketch() })

    // Order matters: the placement bookkeeping and dialog are gone before the
    // commit runs, so the commit cannot carry a half-open placement.
    expect(atCommit).toEqual({ dialog: null, placement: null, projections: [] })
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBeNull()
    expect(useSketchEditorStore.getState().pendingBrepProjectionIds).toEqual([])
    expect(useEditorState.getState().editingFeatureId).toBeNull()
    expect(commitEditSession).toHaveBeenCalledOnce()
    expect(cancelEditSession).not.toHaveBeenCalled()
    // The dialog's cancel path would issue its own mutation; exit must not run
    // it, nor confirm the dialog, nor write any mutation.
    expect(onCancel).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()
    expect(onMutation).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(ok).not.toBeInTheDocument()
  })

  it('committing a feature edit closes its handle dialog without calling onCancel', () => {
    const { result, commitEditSession, cancelEditSession } = setup([EXTRUDE])
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    act(() => { result.current.enterEditFeature('ex1') })
    act(() => {
      useSketchUiStore.getState().openDialog({
        position: [30, 40],
        label: 'Extrude distance',
        defaultValue: '5',
        onConfirm,
        onCancel,
      })
    })
    expect(useSketchUiStore.getState().pendingDialog?.ownerFeatureId).toBe('ex1')
    expect(screen.getByRole('textbox')).toBeInTheDocument()

    act(() => { result.current.commitEditFeature() })

    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(commitEditSession).toHaveBeenCalledOnce()
    expect(cancelEditSession).not.toHaveBeenCalled()
    expect(useEditorState.getState().editingFeatureId).toBeNull()
  })

  it('cancelling a feature edit closes its handle dialog without calling onCancel', () => {
    const { result, commitEditSession, cancelEditSession } = setup([EXTRUDE])
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    act(() => { result.current.enterEditFeature('ex1') })
    act(() => {
      useSketchUiStore.getState().openDialog({
        position: [30, 40],
        label: 'Extrude distance',
        defaultValue: '5',
        onConfirm,
        onCancel,
      })
    })
    expect(useSketchUiStore.getState().pendingDialog?.ownerFeatureId).toBe('ex1')

    act(() => { result.current.cancelEditFeature() })

    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(commitEditSession).not.toHaveBeenCalled()
    expect(cancelEditSession).toHaveBeenCalledOnce()
    expect(useEditorState.getState().editingFeatureId).toBeNull()
  })

  it('switching edits drops the old dialog before committing the old session', () => {
    const { result, commitEditSession } = setup([EXTRUDE, SKETCH])
    act(() => { result.current.enterEditFeature('ex1') })
    act(() => {
      useSketchUiStore.getState().openDialog({
        position: [0, 0], label: 'Extrude distance', onConfirm: vi.fn(),
      })
    })
    let dialogAtCommit: unknown = 'unset'
    commitEditSession.mockImplementation(() => {
      dialogAtCommit = useSketchUiStore.getState().pendingDialog
    })

    act(() => { result.current.enterEditFeature('sk1') })

    expect(dialogAtCommit).toBeNull()
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    expect(useEditorState.getState().editingFeatureId).toBe('sk1')
  })
})
