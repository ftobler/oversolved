/**
 * PlaneEditor as a pick-field consumer. It routes every mode's chip through one
 * `usePickField` observer, so it owes the same re-click-to-remove behaviour the
 * generic PickFieldWidget has: a chip-owned id that drops out of normalSelection
 * is a toggle-off and must dispatch the matching clear mutation.
 *
 * See feature/chip-selection-consistency.md.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { PlaneEditor } from '@/components/editors/PlaneEditor'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { ToastProvider } from '@/contexts/ToastContext'
import type { PartFeature, PlaneFeature, PlaneDef, Mutation } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'

const sketch: PartFeature = { id: 'sk1', kind: 'sketch', label: 'sketch 1' }
const plane: PlaneFeature = { id: 'pl1', kind: 'plane', label: 'plane 1' }

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    selectionDomain: 'sketch_2d',
    activePickField: null,
    activeTool: null,
    modeStack: [],
  })
})

function renderEditor(onMutation: (m: Mutation) => void, definition: PlaneDef) {
  return render(
    <ToastProvider>
      <PlaneEditor
        feature={plane}
        featureDef={{ ...plane, definition }}
        onMutation={onMutation}
        features={[sketch, plane]}
        partLabels={{}}
      />
    </ToastProvider>,
  )
}

describe('PlaneEditor expression scope', () => {
  it('accepts a variable defined above the plane in the offset', () => {
    const onMutation = vi.fn()
    render(
      <PlaneEditor
        feature={plane}
        featureDef={{ ...plane, definition: { mode: 'offset' } }}
        onMutation={onMutation}
        features={[sketch, plane]}
        partLabels={{}}
        variables={{ width: 40 }}
      />,
    )
    const offset = screen.getByRole('textbox', { name: 'Offset, millimetres' })
    fireEvent.focus(offset)
    fireEvent.change(offset, { target: { value: 'width' } })
    expect(screen.getByText('= 40')).toBeInTheDocument()
    fireEvent.blur(offset)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field', featureId: 'pl1', field: 'offset', value: 'width',
    })
  })

  it('refuses an unknown variable by name in the offset', () => {
    const onMutation = vi.fn()
    render(
      <PlaneEditor
        feature={plane}
        featureDef={{ ...plane, definition: { mode: 'offset' } }}
        onMutation={onMutation}
        features={[sketch, plane]}
        partLabels={{}}
        variables={{}}
      />,
    )
    const offset = screen.getByRole('textbox', { name: 'Offset, millimetres' })
    fireEvent.focus(offset)
    fireEvent.change(offset, { target: { value: 'nope' } })
    expect(offset.title).toContain(
      'unknown variable "nope"; no variables are defined above this feature',
    )
    expect(offset).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.blur(offset)
    expect(onMutation).not.toHaveBeenCalled()
  })
})

describe('PlaneEditor pick chips', () => {
  it('mirrors the plane query (not its label) into the selection', () => {
    renderEditor(vi.fn(), { mode: 'offset', plane: '@builtin_plane_top' })

    act(() => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'pl1', field: 'plane' })
    })

    const s = useSketchEditorStore.getState()
    expect(s.chipOwnedSelection.has('@builtin_plane_top')).toBe(true)
    expect(s.normalSelection.has('@builtin_plane_top')).toBe(true)
    expect(s.selectionDomain).toBe('plane_3d')
  })

  it('renders the query through the shared label resolver', () => {
    renderEditor(vi.fn(), { mode: 'plane_point', plane: '@builtin_plane_top', point: '@builtin_origin' })
    const items = [...document.querySelectorAll('.feature-pick-chip-item-text')]
    expect(items.map(i => i.textContent)).toEqual(['Top', 'Origin'])
  })

  it('picking a plane dispatches set_plane_definition_field', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'offset' })

    act(() => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'pl1', field: 'plane' })
    })
    act(() => {
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_plane_front')
    })

    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field',
      featureId: 'pl1',
      field: 'plane',
      value: '@builtin_plane_front',
    })
  })

  it('re-clicking the picked plane dispatches the field clear once', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'offset', plane: '@builtin_plane_top' })

    act(() => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'pl1', field: 'plane' })
    })
    act(() => {
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_plane_top')
    })

    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field',
      featureId: 'pl1',
      field: 'plane',
      value: '',
    })
  })

  // Pins a known gap rather than a desired behaviour. `emitAbsoluteSelectionQuery`
  // rewrites a sketch vertex id ('vertex:sk1:l1:start') into '@sk1/l1/start' before
  // it is stored, but the viewport toggles the unrewritten id, so the mirrored
  // value can never match a click. The re-click therefore lands as a fresh pick
  // that re-dispatches the value already held instead of clearing the field. See
  // the KNOWN GAP note in usePickField. Change this test only together with the
  // normalization that closes it.
  it('re-clicking a sketch vertex re-picks it instead of clearing (known gap)', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'plane_point', plane: '@builtin_plane_top', point: '@sk1/l1/start' })

    act(() => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'pl1', field: 'point' })
    })
    act(() => {
      useSketchEditorStore.getState().toggleNormalSelection('vertex:sk1:l1:start')
    })

    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field',
      featureId: 'pl1',
      field: 'point',
      value: '@sk1/l1/start',  // re-set to the value it already had, not ''
    })
    expect(onMutation).not.toHaveBeenCalledWith(
      expect.objectContaining({ field: 'point', value: '' }),
    )
  })

  it('clears the field the user is actually picking, not the first one', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'plane_point', plane: '@builtin_plane_top', point: '@builtin_origin' })

    act(() => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'pl1', field: 'point' })
    })
    act(() => {
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')
    })

    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field',
      featureId: 'pl1',
      field: 'point',
      value: '',
    })
  })
})

// origin_rotation edits through the same chip and setter machinery: the origin
// is a pick (the vertex-query spelling), the axis a scalar letter (the setter
// is scalar-only), and the angle a plain expression field.
describe('PlaneEditor origin_rotation', () => {
  it('offers the mode and its axis select, and dispatches the axis letter', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'origin_rotation', origin: '@builtin_origin', rotation_axis: 'x', rotation_angle: 30 })
    const mode = screen.getByRole('combobox', { name: 'Type' })
    const axis = screen.getByRole('combobox', { name: 'Axis' })
    expect(mode).toHaveTextContent('Origin and rotation')
    // The list opens with the current mode marked, so the field is not a blind
    // label over a hidden value.
    fireEvent.click(mode)
    expect(screen.getByRole('option', { name: 'Origin and rotation' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(mode, { key: 'Escape' })

    expect(axis).toHaveTextContent('X')
    fireEvent.click(axis)
    fireEvent.click(screen.getByRole('option', { name: 'Y' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field', featureId: 'pl1', field: 'rotation_axis', value: 'y',
    })
  })

  it('an unset axis shows the placeholder, so choosing Z writes it', () => {
    // The select used to show Z for an unset axis: choosing Z fired no change,
    // and the plane failed with "rotation_angle needs rotation_axis".
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'origin_rotation', origin: '@builtin_origin', rotation_angle: 30 })
    const axis = screen.getByRole('combobox', { name: 'Axis' })
    expect(axis).toHaveTextContent('axis')
    expect(axis.querySelector('.select-menu-value')).toHaveClass('is-empty')
    fireEvent.click(axis)
    fireEvent.click(screen.getByRole('option', { name: 'Z' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field', featureId: 'pl1', field: 'rotation_axis', value: 'z',
    })
  })

  it('picking the origin chip dispatches the origin field', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'origin_rotation' })
    act(() => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'pl1', field: 'origin' })
    })
    act(() => {
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')
    })
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field', featureId: 'pl1', field: 'origin', value: '@builtin_origin',
    })
  })
})

// mid_plane edits through two chips on one pick hook: the menu entry sends the
// mode, and the second chip writes `plane2` under the same setter.
describe('PlaneEditor mid_plane', () => {
  it('lists Mid plane second and sends the mode', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'offset', plane: '@builtin_plane_front' })
    const mode = screen.getByRole('combobox', { name: 'Type' })
    fireEvent.click(mode)
    const options = screen.getAllByRole('option').map(option => option.textContent)
    expect(options.slice(0, 3)).toEqual(['Offset from plane', 'Mid plane', 'Plane through point'])
    fireEvent.click(screen.getByRole('option', { name: 'Mid plane' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field', featureId: 'pl1', field: 'mode', value: 'mid_plane',
    })
  })

  it('renders both refs in the mode and writes plane2 from the second chip', () => {
    const onMutation = vi.fn()
    renderEditor(onMutation, { mode: 'mid_plane', plane: '@builtin_plane_top' })
    expect(screen.getByText('Plane')).toBeInTheDocument()
    expect(screen.getByText('Second plane')).toBeInTheDocument()
    const chips = document.querySelectorAll('.feature-pick-chip')
    expect(chips).toHaveLength(2)

    // The row's own activation, not the store, arms the field: clicking the
    // second chip is what makes a viewport pick land in plane2.
    fireEvent.click(chips[1])
    expect(useSketchEditorStore.getState().activePickField).toMatchObject({
      featureId: 'pl1', field: 'plane2',
    })
    act(() => {
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_plane_front')
    })
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_plane_definition_field',
      featureId: 'pl1',
      field: 'plane2',
      value: '@builtin_plane_front',
    })
  })

  it('shows the stored second ref in its own chip', () => {
    renderEditor(vi.fn(), { mode: 'mid_plane', plane: '@builtin_plane_top', plane2: '@builtin_plane_front' })
    const items = [...document.querySelectorAll('.feature-pick-chip-item-text')]
    expect(items.map(i => i.textContent)).toEqual(['Top', 'Front'])
  })
})

describe('PlaneEditor pick refusal', () => {
  const arm = (field: string) => act(() => {
    useSketchEditorStore.getState().setActivePickField({ featureId: 'pl1', field })
  })

  it('reports the refusal as a toast and renders no status line in the editor', () => {
    renderEditor(vi.fn(), { mode: 'plane_point', plane: '', point: '' })
    arm('plane')
    act(() => { useSketchEditorStore.getState().toggleNormalSelection('@pl1') })

    expect(screen.getByRole('alert').textContent).toBe('Pick refused: can only reference earlier features')
    expect(document.querySelectorAll('.status-message')).toHaveLength(0)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('renders no refusal line when the user switches or returns to a field', () => {
    // One hook serves every plane field; switching fields never leaves a stale
    // refusal line inside the dialog, and the toast stays transient.
    renderEditor(vi.fn(), { mode: 'plane_point', plane: '', point: '' })
    arm('plane')
    act(() => { useSketchEditorStore.getState().toggleNormalSelection('@pl1') })
    expect(screen.getByRole('alert')).toBeInTheDocument()

    arm('point')
    expect(document.querySelector('.status-message')).toBeNull()
    arm('plane')
    expect(document.querySelector('.status-message')).toBeNull()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })
})
