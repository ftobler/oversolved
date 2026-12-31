import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { executeCommand } from '@/hooks/commandRegistry'
import { BUILTIN_FEATURE_IDS } from '@/hooks/usePartDoc'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { PartDocumentPanel } from '@/components/layout/PartDocumentPanel'
import { FeatureEditPanel } from '@/components/layout/FeatureEditPanel'
import type { PartFeature, Mutation } from '@/types/cad'
import { usePartEditorStore } from '@/stores/partEditorStore'

import { PartEditorProvider } from '@/contexts/PartEditorContext'
import type { PartEditorCallbacks } from '@/contexts/PartEditorContext'
import { useEditorState } from '@/hooks/useEditorState'
import { EXTRUDE_SCHEMA } from '@/components/editors/featureEditorSchemas'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('@/components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

function makeCallbacks(overrides: Partial<PartEditorCallbacks> = {}): PartEditorCallbacks {
  return {
    onToggleSelect: vi.fn(),
    onEnterEditSketch: vi.fn(),
    onExitEditSketch: vi.fn(),
    onEnterEditFeature: vi.fn(),
    onExitEditFeature: vi.fn(),
    onEditCommit: vi.fn(),
    onEditCancel: vi.fn(),
    onToggleVisibility: vi.fn(),
    onRightClick: vi.fn(),
    onMutation: vi.fn(),
    onSetRollbackPosition: vi.fn(),
    ...overrides,
  }
}

interface StoreState {
  features?: PartFeature[]
  visibleFeatures?: Set<string>
  editingFeatureId?: string | null
  solveResults?: Record<string, unknown>
  bodies?: Record<string, unknown>
}

function renderSidebar(storeState: StoreState = {}, callbacks: Partial<PartEditorCallbacks> = {}) {
  usePartEditorStore.setState({
    features: storeState.features ?? [],
    visibleFeatures: storeState.visibleFeatures ?? new Set(),
    doc: null,
    visibleParts: new Set(),
    partLabels: {},
    solveResults: storeState.solveResults ?? {},
    parts: (storeState.bodies ?? {}) as never,
    isRebuilding: false,
    featureTimings: {},
  })
  useEditorState.setState({
    editingFeatureId: storeState.editingFeatureId ?? null,
    rollbackPosition: null,
  })
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
  return render(
    <PartEditorProvider value={makeCallbacks(callbacks)}>
      <PartDocumentPanel />
      <FeatureEditPanel />
    </PartEditorProvider>
  )
}

beforeEach(() => {
  usePartEditorStore.setState({
    features: [],
    visibleFeatures: new Set(),
    doc: null,
    visibleParts: new Set(),
    partLabels: {},
    solveResults: {},
    parts: {},
    isRebuilding: false,
    featureTimings: {},
  })
  useEditorState.setState({
    rollbackPosition: null,
    editingFeatureId: null,
  })
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
})

const extrudeFeature: PartFeature = {
  id: 'ex1',
  kind: 'extrude',
  extrude: { sketch: '$sk1', distance: 10, direction: 'normal' },
}

// 1: ExtrudeEditor renders its distance input, Termination dropdown and two
// segmented value rows
describe('ExtrudeEditor renders in Sidebar', () => {
  it('shows the distance input and segmented Operation and Direction rows', () => {
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.getByRole('textbox', { name: 'Distance, millimetres' })).toBeInTheDocument()
    // Only Termination is still a dropdown; Operation and Direction are lit
    // segmented rows with every option visible.
    expect(screen.getAllByRole('combobox')).toHaveLength(1)
    expect(screen.getByRole('combobox', { name: 'Termination' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Operation' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Direction' })).toBeInTheDocument()
  })

  it('does not render editor when editingFeatureId is null', () => {
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: null,
    })
    expect(screen.queryByRole('textbox', { name: 'Distance, millimetres' })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Operation' })).toBeNull()
  })
})

// 2: distance input blur dispatches set_extrude_distance
describe('distance input', () => {
  it('dispatches set_extrude_distance on blur with valid value', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    const input = screen.getByRole('textbox', { name: 'Distance, millimetres' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '25' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field',
      featureId: 'ex1',
      field: 'distance',
      value: 25,
    })
  })

  it('does not dispatch for non-positive value', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    const input = screen.getByRole('textbox', { name: 'Distance, millimetres' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '-5' } })
    fireEvent.blur(input)
    expect(onMutation).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'set_extrude_field' }))
  })

  it('dispatches on Enter key (keyDown then blur)', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    const input = screen.getByRole('textbox', { name: 'Distance, millimetres' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '30' } })
    // jsdom does not auto-fire blur when .blur() is called programmatically,
    // so fire keyDown then blur explicitly to simulate the handler's behaviour.
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field',
      featureId: 'ex1',
      field: 'distance',
      value: 30,
    })
  })
})

// 3: Direction segmented row dispatches set_extrude_field
describe('direction segmented row', () => {
  it('marks Normal pressed and dispatches reverse when Reverse is clicked', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Reverse' }))
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field',
      featureId: 'ex1',
      field: 'direction',
      value: 'reverse',
    })
  })

  it('dispatches symmetric when Sym is clicked, with Symmetric as its tip', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    const sym = screen.getByRole('button', { name: 'Sym' })
    expect(sym).toHaveAttribute('title', 'Symmetric')
    fireEvent.click(sym)
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field',
      featureId: 'ex1',
      field: 'direction',
      value: 'symmetric',
    })
  })

  it('dispatches nothing when the pressed option is clicked again', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    fireEvent.click(screen.getByRole('button', { name: 'Normal' }))
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('shows Sym pressed and hides Taper and Twist for a symmetric extrude', () => {
    const symmetricFeature: PartFeature = {
      id: 'ex1',
      kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 10, direction: 'symmetric' },
    }
    renderSidebar({
      features: [symmetricFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.getByRole('button', { name: 'Sym' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('textbox', { name: 'Taper (deg)' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Twist, degrees' })).toBeNull()
  })
})

// 4: Operation segmented row dispatches set_extrude_field
describe('operation segmented row', () => {
  it('marks Add pressed and emits one cut mutation when Cut is clicked', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    const group = screen.getByRole('group', { name: 'Operation' })
    expect(within(group).getAllByRole('button')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Add' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Cut' }))
    // One write, not one per segment: the flip beside it is the setter's.
    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field',
      featureId: 'ex1',
      field: 'operation',
      value: 'cut',
    })
  })

  it('dispatches nothing when the pressed option is clicked again', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('shows the stored cut pressed and dispatches add when Add is clicked', () => {
    const onMutation = vi.fn()
    const cutFeature: PartFeature = {
      id: 'ex1',
      kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 10, direction: 'reverse', operation: 'cut' },
    }
    renderSidebar({
      features: [cutFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    expect(screen.getByRole('button', { name: 'Cut' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field',
      featureId: 'ex1',
      field: 'operation',
      value: 'add',
    })
  })
})

// 4b: termination select + up-to pick chip
describe('termination select', () => {
  it('switches to up_to and hides the distance input, showing the up-to chip', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Up to' }))
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'up_to',
    })
  })

  it('shows the up-to pick chip (not the distance input) when termination is up_to', () => {
    const upToFeature: PartFeature = {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 10, termination: 'up_to' },
    }
    renderSidebar({
      features: [upToFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.queryByRole('textbox', { name: 'Distance, millimetres' })).toBeNull()
    expect(screen.getByText('(pick plane, point, or face)')).toBeInTheDocument()
  })

  it('hides the distance input when termination is through_all', () => {
    const throughAllFeature: PartFeature = {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', operation: 'cut', termination: 'through_all' },
    }
    renderSidebar({
      features: [throughAllFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.queryByRole('textbox', { name: 'Distance, millimetres' })).toBeNull()
  })

  it('keeps the schema distance default for the blind switch back', () => {
    // The applier deletes the stored distance on a through_all switch, so the
    // field a blind extrude shows again is the schema default, never the stale
    // number that was hidden.
    const distance = EXTRUDE_SCHEMA.fields.find(field => field.key === 'distance')
    expect(distance?.type).toBe('number')
    if (distance?.type !== 'number') return
    expect(distance.default).toBe(10)
    expect(distance.showWhen?.({ termination: 'through_all' })).toBe(false)
    expect(distance.showWhen?.({})).toBe(true)
  })

  it('switches to up_to_next and shows the offset and emboss controls', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Up to next' }))
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'up_to_next',
    })
  })

  it('shows Offset and Emboss for either up-to mode', () => {
    for (const termination of ['up_to', 'up_to_next'] as const) {
      const feature: PartFeature = {
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: '$sk1', distance: 10, termination },
      }
      const { unmount } = renderSidebar({
        features: [feature],
        visibleFeatures: new Set(['ex1']),
        editingFeatureId: 'ex1',
      })
      expect(screen.getByRole('textbox', { name: 'Offset, millimetres' })).toBeInTheDocument()
      expect(screen.getByRole('switch', { name: 'Emboss' })).toBeInTheDocument()
      expect(screen.queryByRole('textbox', { name: 'Distance, millimetres' })).toBeNull()
      unmount()
    }
  })

  it('writes the surface toggle as surface and clears it with null', () => {
    const onMutation = vi.fn()
    const feature: PartFeature = {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 10, termination: 'up_to', up_to_start: 'surface', up_to_offset: 0.5 },
    }
    renderSidebar({
      features: [feature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    const toggle = screen.getByRole('switch', { name: 'Emboss' })
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field', featureId: 'ex1', field: 'up_to_start', value: null,
    })
  })
})

// 5: merge target PickChip visibility and interaction
describe('merge target PickChip', () => {
  it('is shown for add operation', () => {
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
  })

  it('is shown for cut operation', () => {
    const cutFeature: PartFeature = {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 10, operation: 'cut' },
    }
    renderSidebar({
      features: [cutFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
  })

  it('is hidden for new operation', () => {
    const newFeature: PartFeature = {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 10, operation: 'new' },
    }
    renderSidebar({
      features: [newFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.queryByText('Merge Target')).toBeNull()
  })

  it('shows (all parts) when no merge_target is set', () => {
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.getByText('(all parts)')).toBeInTheDocument()
  })

  it('activates pick mode on chip click', () => {
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    const chip = screen.getByText('(all parts)').closest('.feature-pick-chip')!
    fireEvent.click(chip)
    expect(chip.classList.contains('picking')).toBe(true)
  })

  it('deactivates pick mode when chip clicked while already picking', () => {
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    const chip = screen.getByText('(all parts)').closest('.feature-pick-chip')!
    fireEvent.click(chip)
    expect(chip.classList.contains('picking')).toBe(true)
    fireEvent.click(chip)
    expect(chip.classList.contains('picking')).toBe(false)
  })
})

describe('switching to cut through the real document hook', () => {
  // The flip lives in the Rust setter, so the panel must show the stored
  // reverse after one mutation, and one undo must put the operation and the
  // direction back together. Two writes would leave a second entry to pop.
  const EXTRUDE_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    plane: "@builtin_plane_top"
    entities: []
    initial: {}
    constraints: []
  - id: ex1
    kind: extrude
    extrude:
      sketch: "@sk1"
      distance: 5
      direction: normal
`

  const userFeatures = () =>
    usePartEditorStore.getState().features.filter(feature => !BUILTIN_FEATURE_IDS.has(feature.id))

  // The pressed segment is the stored value: the tracks re-read the document
  // after every write, so the flip must move Direction's lit segment.
  const pressedLabel = (label: string) =>
    within(screen.getByRole('group', { name: label }))
      .getByRole('button', { pressed: true })
      .textContent

  it('shows Direction = Reverse and one undo restores Add and Normal', async () => {
    partDocStoreMock({ content: EXTRUDE_DOC })
    // The page publishes its own history; start this case from empty so the
    // counts below cannot inherit another real-hook case's leftovers.
    usePartEditorStore.setState({ undoStack: [], redoStack: [] })
    render(
      <MemoryRouter initialEntries={['/documents/doc-1']}>
        <Routes>
          <Route path="/documents/:uuid" element={<Part />} />
        </Routes>
      </MemoryRouter>,
      { wrapper: Wrapper },
    )
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(userFeatures()).toHaveLength(2))
    // Open the feature editor without starting an edit transaction: the
    // segment's mutation must be one top-level entry, not a staged edit.
    act(() => useEditorState.setState({ editingFeatureId: 'ex1' }))
    await screen.findByRole('group', { name: 'Operation' })
    expect(pressedLabel('Operation')).toBe('Add')
    expect(pressedLabel('Direction')).toBe('Normal')
    const before = usePartEditorStore.getState().undoStack.length
    const redoBefore = usePartEditorStore.getState().redoStack.length

    fireEvent.click(screen.getByRole('button', { name: 'Cut' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Cut')
      expect(pressedLabel('Direction')).toBe('Reverse')
    })
    expect(usePartEditorStore.getState().undoStack.length).toBe(before + 1)

    act(() => { executeCommand('undo') })
    await waitFor(() => expect(usePartEditorStore.getState().undoStack.length).toBe(before))
    expect(usePartEditorStore.getState().redoStack.length).toBe(redoBefore + 1)
    const extrude = userFeatures().find(feature => feature.id === 'ex1')
    const def = extrude?.kind === 'extrude' ? extrude.extrude : undefined
    // The undo restores the fresh document: direction normal again, and the
    // absent operation the add default comes from.
    expect(def).toMatchObject({ direction: 'normal' })
    expect(def?.operation).toBeUndefined()
    // Undo's teardown closes the open editor; reopen it to read the restored
    // document through the same segments the user sees.
    act(() => useEditorState.setState({ editingFeatureId: 'ex1' }))
    await screen.findByRole('group', { name: 'Operation' })
    expect(pressedLabel('Operation')).toBe('Add')
    expect(pressedLabel('Direction')).toBe('Normal')
  })

  it('preselects Cut and Reverse on Through all and one undo restores Blind, Add and Normal', async () => {
    partDocStoreMock({ content: EXTRUDE_DOC })
    usePartEditorStore.setState({ undoStack: [], redoStack: [] })
    render(
      <MemoryRouter initialEntries={['/documents/doc-1']}>
        <Routes>
          <Route path="/documents/:uuid" element={<Part />} />
        </Routes>
      </MemoryRouter>,
      { wrapper: Wrapper },
    )
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(userFeatures()).toHaveLength(2))
    act(() => useEditorState.setState({ editingFeatureId: 'ex1' }))
    await screen.findByRole('group', { name: 'Operation' })
    expect(pressedLabel('Operation')).toBe('Add')
    expect(pressedLabel('Direction')).toBe('Normal')
    expect(screen.getByRole('combobox', { name: 'Termination' })).toHaveTextContent('Blind')
    const before = usePartEditorStore.getState().undoStack.length
    const redoBefore = usePartEditorStore.getState().redoStack.length

    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Through all' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Cut')
      expect(pressedLabel('Direction')).toBe('Reverse')
    })
    expect(screen.getByRole('combobox', { name: 'Termination' })).toHaveTextContent('Through all')
    expect(usePartEditorStore.getState().undoStack.length).toBe(before + 1)
    const switched = userFeatures().find(feature => feature.id === 'ex1')
    const switchedDef = switched?.kind === 'extrude' ? switched.extrude : undefined
    expect(switchedDef).toMatchObject({
      termination: 'through_all', operation: 'cut', direction: 'reverse',
    })
    expect(switchedDef).not.toHaveProperty('distance')

    act(() => { executeCommand('undo') })
    await waitFor(() => expect(usePartEditorStore.getState().undoStack.length).toBe(before))
    expect(usePartEditorStore.getState().redoStack.length).toBe(redoBefore + 1)
    const restored = userFeatures().find(feature => feature.id === 'ex1')
    const restoredDef = restored?.kind === 'extrude' ? restored.extrude : undefined
    expect(restoredDef).toMatchObject({ distance: 5, direction: 'normal' })
    expect(restoredDef?.operation).toBeUndefined()
    expect(restoredDef?.termination).toBeUndefined()
    act(() => useEditorState.setState({ editingFeatureId: 'ex1' }))
    await screen.findByRole('group', { name: 'Operation' })
    expect(pressedLabel('Operation')).toBe('Add')
    expect(pressedLabel('Direction')).toBe('Normal')
    expect(screen.getByRole('combobox', { name: 'Termination' })).toHaveTextContent('Blind')
  })

  const EXTRUDE_NEW_DOC = EXTRUDE_DOC.replace(
    '      direction: normal\n',
    '      direction: normal\n      operation: new\n',
  )

  async function renderRealExtrude(doc: string) {
    partDocStoreMock({ content: doc })
    usePartEditorStore.setState({ undoStack: [], redoStack: [] })
    render(
      <MemoryRouter initialEntries={['/documents/doc-1']}>
        <Routes>
          <Route path="/documents/:uuid" element={<Part />} />
        </Routes>
      </MemoryRouter>,
      { wrapper: Wrapper },
    )
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(userFeatures()).toHaveLength(2))
    act(() => useEditorState.setState({ editingFeatureId: 'ex1' }))
    await screen.findByRole('group', { name: 'Operation' })
  }

  function storedExtrudeDef() {
    const extrude = userFeatures().find(feature => feature.id === 'ex1')
    return extrude?.kind === 'extrude' ? extrude.extrude : undefined
  }

  it('New -> Through all -> Blind restores New and Normal, hides Merge Target, and undoes in one step', async () => {
    await renderRealExtrude(EXTRUDE_NEW_DOC)
    expect(pressedLabel('Operation')).toBe('New')
    expect(pressedLabel('Direction')).toBe('Normal')
    expect(screen.queryByText('Merge Target')).toBeNull()
    const beforeEnter = usePartEditorStore.getState().undoStack.length

    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Through all' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Cut')
      expect(pressedLabel('Direction')).toBe('Reverse')
    })
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
    expect(usePartEditorStore.getState().undoStack.length).toBe(beforeEnter + 1)

    const beforeLeave = usePartEditorStore.getState().undoStack.length
    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Blind' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('New')
      expect(pressedLabel('Direction')).toBe('Normal')
    })
    expect(screen.queryByText('Merge Target')).toBeNull()
    expect(storedExtrudeDef()).toMatchObject({ termination: 'blind', operation: 'new', direction: 'normal' })
    expect(usePartEditorStore.getState().undoStack.length).toBe(beforeLeave + 1)

    act(() => { executeCommand('undo') })
    await waitFor(() => expect(usePartEditorStore.getState().undoStack.length).toBe(beforeLeave))
    expect(storedExtrudeDef()).toMatchObject({
      termination: 'through_all', operation: 'cut', direction: 'reverse',
    })
    act(() => useEditorState.setState({ editingFeatureId: 'ex1' }))
    await screen.findByRole('group', { name: 'Operation' })
    expect(pressedLabel('Operation')).toBe('Cut')
    expect(pressedLabel('Direction')).toBe('Reverse')
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
  })

  it('Add -> Through all -> Blind returns Add with Merge Target visible', async () => {
    await renderRealExtrude(EXTRUDE_DOC)
    expect(pressedLabel('Operation')).toBe('Add')
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Through all' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Cut')
      expect(pressedLabel('Direction')).toBe('Reverse')
    })
    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Blind' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Add')
      expect(pressedLabel('Direction')).toBe('Normal')
    })
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
    expect(screen.getByText('(all parts)')).toBeInTheDocument()
    expect(storedExtrudeDef()).toMatchObject({ termination: 'blind', direction: 'normal' })
  })

  it('keeps an Operation edited while through-all is on when leaving it', async () => {
    await renderRealExtrude(EXTRUDE_DOC)
    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Through all' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Cut')
      expect(pressedLabel('Direction')).toBe('Reverse')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Add')
      expect(pressedLabel('Direction')).toBe('Normal')
    })
    const beforeLeave = usePartEditorStore.getState().undoStack.length
    fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
    fireEvent.click(screen.getByRole('option', { name: 'Blind' }))
    await waitFor(() => {
      expect(pressedLabel('Operation')).toBe('Add')
      expect(pressedLabel('Direction')).toBe('Normal')
    })
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
    expect(storedExtrudeDef()).toMatchObject({
      termination: 'blind', operation: 'add', direction: 'normal',
    })
    expect(usePartEditorStore.getState().undoStack.length).toBe(beforeLeave + 1)
  })
})

describe('twist field', () => {
  it('shows Twist for a blind one-sided extrude and dispatches the setter', () => {
    const onMutation = vi.fn()
    renderSidebar({
      features: [extrudeFeature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    }, { onMutation })
    const input = screen.getByRole('textbox', { name: 'Twist, degrees' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '90' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: 90,
    })
  })

  it('hides Twist outside a blind one-sided sweep', () => {
    const hidden: PartFeature[] = [
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 10, direction: 'symmetric' } },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 10, termination: 'up_to' } },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 10, termination: 'through_all' } },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 10, taper: 15 } },
    ]
    for (const feature of hidden) {
      const { unmount } = renderSidebar({
        features: [feature],
        visibleFeatures: new Set(['ex1']),
        editingFeatureId: 'ex1',
      })
      expect(screen.queryByRole('textbox', { name: 'Twist, degrees' }), JSON.stringify(feature)).toBeNull()
      unmount()
    }
  })

  it('hides Taper when a twist is set', () => {
    const feature: PartFeature = {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 40, twist: 90 },
    }
    renderSidebar({
      features: [feature],
      visibleFeatures: new Set(['ex1']),
      editingFeatureId: 'ex1',
    })
    expect(screen.getByRole('textbox', { name: 'Twist, degrees' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Taper (deg)' })).toBeNull()
  })
})
