import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useSketchEditorStore, setSketchCallback, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useDimInteraction, useDimLabelPointerDown, type DimInteraction } from '../useDimInteraction'
import { dimensionEditorIcon } from '@/stores/dimensionEditor'
import { COLOR_CONSTRAINT, COLOR_CONSTRAINT_DIM } from '@/utils/geometry/sketchHelpers'
import { COLOR_ERROR_DEEP, COLOR_CONSTRAINT_AT_EXTREME } from '@/components/Geometry3D/constants'
import type { DragState } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'

const INTERACTION: DimInteraction = {
  featureId: 'S1',
  entityId: 'L1',
  constraintId: 'c1',
  promptLabel: 'Length',
}

function dimDrag(constraintId: string, startWorld: [number, number], currentWorld: [number, number]): DragState {
  return {
    type: 'dim_label',
    constraintId,
    featureId: 'S1',
    anchorWorld: [0, 0],
    startWorld,
    currentWorld,
  }
}

beforeEach(() => {
  useEditorState.setState({
    drag: null,
    dragPending: null,
    dragStartClient: null,
    isPointerDown: false,
    normalSelection: new Set(),
    hoveredConstraintEntityIds: new Set(),
  })
  useSketchUiStore.setState({
    pendingDialog: null,
  })
  setSketchCallback('onMutation', null)
})

describe('useDimInteraction click / double-click', () => {
  it('a clean click toggles this constraint into the selection and keeps the rest', () => {
    useEditorState.setState({
    normalSelection: new Set(['entity:S1:L1']),
  })
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))

    act(() => result.current.onClick({ stopPropagation: vi.fn() }))

    // Additive, not a replacement: clicking a label joins a multi-selection
    // exactly as clicking the primitive through the id buffer does.
    expect(useSketchEditorStore.getState().normalSelection)
      .toEqual(new Set(['entity:S1:L1', 'constraint:S1:c1']))
    expect(result.current.selected).toBe(true)
  })

  it('a second clean click toggles the constraint back out', () => {
    useEditorState.setState({
    normalSelection: new Set(['entity:S1:L1', 'constraint:S1:c1']),
  })
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))

    act(() => result.current.onClick({ stopPropagation: vi.fn() }))

    expect(useSketchEditorStore.getState().normalSelection).toEqual(new Set(['entity:S1:L1']))
    expect(result.current.selected).toBe(false)
  })

  it('suppresses the single click that follows a moved dim_label drag', () => {
    useEditorState.setState({
    normalSelection: new Set(['entity:S1:L1']),
  })
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))

    act(() => {
      useSketchEditorStore.getState().setDrag(dimDrag('c1', [1, 1], [3, 2]))
    })
    act(() => result.current.onClick({ stopPropagation: vi.fn() }))

    // Suppression means the old selection survives untouched: an unsuppressed
    // click would have added `constraint:S1:c1` to it.
    expect(useSketchEditorStore.getState().normalSelection).toEqual(new Set(['entity:S1:L1']))
  })

  it('suppresses the double-click dialog that follows a moved dim_label drag', () => {
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))

    act(() => {
      useSketchEditorStore.getState().setDrag(dimDrag('c1', [1, 1], [3, 2]))
    })
    act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 5, clientY: 6 }))

    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
  })

  it('does not suppress a drag that ended where it started', () => {
    useEditorState.setState({
    normalSelection: new Set(['entity:S1:L1']),
  })
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))

    act(() => {
      useSketchEditorStore.getState().setDrag(dimDrag('c1', [1, 1], [1, 1]))
    })
    act(() => result.current.onClick({ stopPropagation: vi.fn() }))

    expect(useSketchEditorStore.getState().normalSelection)
      .toEqual(new Set(['entity:S1:L1', 'constraint:S1:c1']))
  })

  it('a clean double-click opens the dialog with the label and displayed value', () => {
    const { result } = renderHook(() => useDimInteraction('c1', 42, INTERACTION))

    act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 5, clientY: 6 }))

    const dialog = useSketchUiStore.getState().pendingDialog
    expect(dialog).not.toBeNull()
    expect(dialog?.label).toBe('Length')
    expect(dialog?.defaultValue).toBe('42')
    expect(dialog?.position).toEqual([5, 6])
  })

  it('a dimension the probe says must stay driven opens with a locked toggle', () => {
    // The edit dialog asks the same probe as the context menu. A true answer
    // presets the switch on, locks it and makes the measured box read-only;
    // confirming banks the switch as one set_constraint_driven mutation.
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    setSketchCallback('checkConstraintDriven', () => true)
    try {
      const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))
      act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
      const dialog = useSketchUiStore.getState().pendingDialog!
      expect(dialog.toggle).toMatchObject({
        label: 'Driven', value: true, locked: true,
        hint: 'Already set by the existing constraints; this dimension can only measure.',
      })
      expect(dialog.defaultValue).toBe('10')
      onMutation.mockClear()
      act(() => dialog.onConfirm('10'))
      expect(onMutation).toHaveBeenCalledTimes(1)
      expect(onMutation).toHaveBeenCalledWith({
        type: 'set_constraint_driven', featureId: 'S1', constraintId: 'c1', driven: true, value: 10,
      })
    } finally {
      setSketchCallback('checkConstraintDriven', null)
      setSketchCallback('onMutation', null)
    }
  })

  it('validate rejects non-numeric input and non-positive values when validatePositive', () => {
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION, true))
    act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
    const validate = useSketchUiStore.getState().pendingDialog!.validate!

    // The shared value rules' words, the same as a schema field's.
    expect(validate('abc')).toBe('Value refused: cannot evaluate "abc"')
    expect(validate('0')).toBe('Value refused: must be greater than 0')
    expect(validate('-5')).toBe('Value refused: must be greater than 0')
    expect(validate('12')).toBeNull()
  })

  it('validate accepts zero and negatives when validatePositive is false', () => {
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION, false))
    act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
    const validate = useSketchUiStore.getState().pendingDialog!.validate!

    expect(validate('0')).toBeNull()
    expect(validate('-5')).toBeNull()
  })

  it('validate accepts zero for the zero-legal dimension kinds only', () => {
    // The axis distances and the radial gap keep a real solver row at zero, so
    // the label editor must let the user type it; other dimensions keep the
    // strictly positive bound.
    for (const kind of ['point_distance_x', 'point_distance_y', 'radius_difference'] as const) {
      const { result } = renderHook(() =>
        useDimInteraction('c1', 10, INTERACTION, true, undefined, kind))
      act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
      const validate = useSketchUiStore.getState().pendingDialog!.validate!
      expect(validate('0'), kind).toBeNull()
      expect(validate('-1'), kind).toBe('Value refused: must be 0 or more')
      useSketchUiStore.setState({ pendingDialog: null })
    }
  })

  it('validate refuses a zero euclidean point_distance with the coincident hint', () => {
    const { result } = renderHook(() =>
      useDimInteraction('c1', 10, INTERACTION, true, undefined, 'point_distance'))
    act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
    const validate = useSketchUiStore.getState().pendingDialog!.validate!

    expect(validate('0')).toContain('coincident')
    expect(validate('-1')).toBe('Value refused: must be greater than 0')
    expect(validate('10')).toBeNull()
  })

  it('dispatches the evaluated edited value with set_constraint_value', () => {
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))
    act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))

    act(() => useSketchUiStore.getState().pendingDialog!.onConfirm('30'))

    // A label edit is a plain value write: it never carries the placement's
    // scale centre, so an existing dimension cannot resize the sketch.
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_constraint_value',
      featureId: 'S1',
      constraintId: 'c1',
      value: 30,
    })
    expect(onMutation.mock.calls[0][0]).not.toHaveProperty('rescale_about')
  })

  it('resolves an open placement before a label edit takes the dialog', () => {
    const commitPlacement = vi.fn()
    const beginPlacement = vi.fn()
    setSketchCallback('commitPlacement', commitPlacement)
    setSketchCallback('beginPlacement', beginPlacement)
    useEditorState.setState({ pendingPlacementConstraintId: 'c_placed' })
    try {
      const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))
      act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 5, clientY: 6 }))

      // The finished placement banks its entry first; the edit then opens its
      // own gesture over the label's row and owns the slot.
      expect(commitPlacement).toHaveBeenCalledTimes(1)
      expect(beginPlacement).toHaveBeenCalledWith({ adopt: ['c1'] })
      expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBe('c1')
      expect(useSketchEditorStore.getState().pendingPlacementAdopted).toBe(true)
      const dialog = useSketchUiStore.getState().pendingDialog
      expect(dialog).not.toBeNull()
      expect(dialog!.defaultValue).toBe('10')
    } finally {
      useEditorState.setState({ pendingPlacementConstraintId: null, pendingPlacementAdopted: false })
      setSketchCallback('commitPlacement', null)
      setSketchCallback('beginPlacement', null)
    }
  })

  it('Flip side on a label edit writes the sign, then commits the gesture', () => {
    const order: string[] = []
    setSketchCallback('beginPlacement', () => { order.push('begin') })
    setSketchCallback('commitPlacement', () => { order.push('commit') })
    const onFlip = vi.fn(() => { order.push('flip') })
    try {
      const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION, true, onFlip))
      act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
      act(() => useSketchUiStore.getState().pendingDialog!.extraAction!.onClick())
      expect(order).toEqual(['begin', 'flip', 'commit'])
      expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBeNull()
    } finally {
      setSketchCallback('beginPlacement', null)
      setSketchCallback('commitPlacement', null)
      useEditorState.setState({ pendingPlacementConstraintId: null, pendingPlacementAdopted: false })
    }
  })

  it('pre-fills the five-decimal form and an unchanged confirm dispatches nothing', () => {    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    const { result } = renderHook(() => useDimInteraction('c1', 2.459687246427, INTERACTION))
    act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))

    const dialog = useSketchUiStore.getState().pendingDialog!
    // The box never shows the full double; the five decimals are what it can
    // show with room to spare.
    expect(dialog.defaultValue).toBe('2.45969')

    act(() => dialog.onConfirm('2.45969'))

    // Accepting the shown number keeps the exact stored value: no nudge by
    // rounding.
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('opens with the kind icon: the tool glyph for a linear size, dimension-angle for an angle', () => {
    const linear = renderHook(() => useDimInteraction('c1', 10, INTERACTION, true, undefined, 'length'))
    act(() => linear.result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
    expect(useSketchUiStore.getState().pendingDialog!.icon).toBe(dimensionEditorIcon('length'))
    act(() => { useSketchUiStore.setState({ pendingDialog: null }) })

    const angular = renderHook(() => useDimInteraction('c1', 45, INTERACTION, false, undefined, 'angle', 'angle'))
    act(() => angular.result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 0, clientY: 0 }))
    expect(useSketchUiStore.getState().pendingDialog!.icon).toBe(dimensionEditorIcon('angle'))
  })
})

describe('useDimInteraction hover / isDragged', () => {
  it('hover highlights the interaction entity and clears it on out', () => {
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))
    const over = { stopPropagation: vi.fn() }

    act(() => result.current.onOver(over))
    expect(result.current.hovered).toBe(true)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set(['L1']))
    expect(over.stopPropagation).toHaveBeenCalled()

    act(() => result.current.onOut())
    expect(result.current.hovered).toBe(false)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set())
  })

  it('a culprit dimension paints the deeper error red, a redundant one dims', () => {
    const { result: culprit } = renderHook(() => useDimInteraction('c1', 10, { ...INTERACTION, culprit: true }))
    expect(culprit.current.color).toBe(COLOR_ERROR_DEEP)
    const { result: redundant } = renderHook(() => useDimInteraction('c1', 10, { ...INTERACTION, redundant: true }))
    expect(redundant.current.color).toBe(COLOR_CONSTRAINT_DIM)
    // Idle and clean: the normal constraint amber.
    const { result: clean } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))
    expect(clean.current.color).toBe(COLOR_CONSTRAINT)
  })

  it('an at-extreme dimension paints the blue and exports its sentence for the label tooltip', () => {
    const sentence = 'x distance 2 equals the radius of arc 2, so it only repeats the radius and cannot hold the angle; line 3 can still turn. Make the line vertical.'
    const { result } = renderHook(() =>
      useDimInteraction('c1', 2, { ...INTERACTION, redundant: true, atExtreme: true, atExtremeTitle: sentence }))
    expect(result.current.color).toBe(COLOR_CONSTRAINT_AT_EXTREME)
    expect(result.current.title).toBe(sentence)
    // Hover still outranks the verdict tint, and the sentence stays available.
    act(() => result.current.onOver({ stopPropagation: vi.fn() }))
    expect(result.current.color).toBe('#ffffff')
    expect(result.current.title).toBe(sentence)
  })

  it('selection and hover still outrank the verdict tint', () => {
    const { result } = renderHook(() => useDimInteraction('c1', 10, { ...INTERACTION, culprit: true }))
    act(() => useSketchEditorStore.getState().setDrag(dimDrag('c1', [0, 0], [1, 1])))
    // hover is not touched by the drag; select via the hook's own click path.
    act(() => result.current.onOver({ stopPropagation: vi.fn() }))
    expect(result.current.color).toBe('#ffffff')
  })

  it('isDragged is true only for this constraint dim_label drag', () => {
    const { result } = renderHook(() => useDimInteraction('c1', 10, INTERACTION))
    expect(result.current.isDragged).toBe(false)

    act(() => useSketchEditorStore.getState().setDrag(dimDrag('c1', [0, 0], [1, 1])))
    expect(result.current.isDragged).toBe(true)

    act(() => useSketchEditorStore.getState().setDrag(dimDrag('c2', [0, 0], [1, 1])))
    expect(result.current.isDragged).toBe(false)

    act(() => useSketchEditorStore.getState().setDrag({
      type: 'vertex',
      vertexId: 'entity:S1:L1',
      featureId: 'S1',
      entityId: 'L1',
      vertexKey: 'start',
      startWorld: [0, 0],
      currentWorld: [1, 1],
      startClient: [0, 0],
    }))
    expect(result.current.isDragged).toBe(false)
  })
})

describe('useDimLabelPointerDown', () => {
  it('seeds a dim_label dragPending with the anchor and start world and resets click suppression', () => {
    const resetDragMoved = vi.fn()
    const { result } = renderHook(() =>
      useDimLabelPointerDown('c1', INTERACTION, resetDragMoved, 3, 4, 7, 8))
    const stopPropagation = vi.fn()

    act(() => result.current({ stopPropagation, clientX: 100, clientY: 200 }))

    const state = useSketchEditorStore.getState()
    expect(resetDragMoved).toHaveBeenCalledTimes(1)
    expect(stopPropagation).toHaveBeenCalled()
    expect(state.isPointerDown).toBe(true)
    expect(state.dragStartClient).toEqual([100, 200])
    expect(state.dragPending).toEqual({
      type: 'dim_label',
      constraintId: 'c1',
      featureId: 'S1',
      anchorWorld: [3, 4],
      startWorld: [7, 8],
    })
  })

  it('is inert without an interaction', () => {
    const resetDragMoved = vi.fn()
    const { result } = renderHook(() =>
      useDimLabelPointerDown('c1', undefined, resetDragMoved, 0, 0, 0, 0))
    const stopPropagation = vi.fn()

    act(() => result.current({ stopPropagation, clientX: 1, clientY: 2 }))

    expect(resetDragMoved).not.toHaveBeenCalled()
    expect(stopPropagation).not.toHaveBeenCalled()
    expect(useSketchEditorStore.getState().dragPending).toBeNull()
  })
})
