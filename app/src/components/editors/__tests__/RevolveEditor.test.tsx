import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { PartDocumentPanel } from '@/components/layout/PartDocumentPanel'
import { FeatureEditPanel } from '@/components/layout/FeatureEditPanel'
import type { PartFeature, Mutation } from '@/types/cad'
import { usePartEditorStore } from '@/stores/partEditorStore'

import { PartEditorProvider } from '@/contexts/PartEditorContext'
import type { PartEditorCallbacks } from '@/contexts/PartEditorContext'
import { useEditorState } from '@/hooks/useEditorState'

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

function renderSidebar(storeFeatures: PartFeature[], editingFeatureId: string | null, callbacks: Partial<PartEditorCallbacks> = {}) {
  useEditorState.setState({ editingFeatureId })
  usePartEditorStore.setState({
    features: storeFeatures,
    visibleFeatures: new Set(storeFeatures.map(f => f.id)),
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

const revolveFeature: PartFeature = {
  id: 'rev1',
  kind: 'revolve',
  revolve: { sketch: '$sk1', angle: 360 },
}

describe('RevolveEditor segmented value rows', () => {
  it('renders Operation and Direction as groups, not dropdowns', () => {
    renderSidebar([revolveFeature], 'rev1')
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByRole('group', { name: 'Operation' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Direction' })).toBeInTheDocument()
  })

  it('marks Add and Normal pressed by default', () => {
    renderSidebar([revolveFeature], 'rev1')
    expect(screen.getByRole('button', { name: 'Add' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('dispatches set_revolve_field operation cut when Cut is clicked', () => {
    const onMutation = vi.fn()
    renderSidebar([revolveFeature], 'rev1', { onMutation })
    fireEvent.click(screen.getByRole('button', { name: 'Cut' }))
    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_revolve_field',
      featureId: 'rev1',
      field: 'operation',
      value: 'cut',
    })
  })

  it('dispatches set_revolve_field direction reverse when Reverse is clicked', () => {
    const onMutation = vi.fn()
    renderSidebar([revolveFeature], 'rev1', { onMutation })
    fireEvent.click(screen.getByRole('button', { name: 'Reverse' }))
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_revolve_field',
      featureId: 'rev1',
      field: 'direction',
      value: 'reverse',
    })
  })

  it('dispatches nothing when the pressed option is clicked again', () => {
    const onMutation = vi.fn()
    renderSidebar([revolveFeature], 'rev1', { onMutation })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Normal' }))
    expect(onMutation).not.toHaveBeenCalled()
  })
})

describe('merge target PickChip in RevolveEditor', () => {
  it('is shown for add operation (default)', () => {
    renderSidebar([revolveFeature], 'rev1')
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
  })

  it('is shown for cut operation', () => {
    const cutFeature: PartFeature = {
      id: 'rev1', kind: 'revolve',
      revolve: { sketch: '$sk1', angle: 360, operation: 'cut' },
    }
    renderSidebar([cutFeature], 'rev1')
    expect(screen.getByText('Merge Target')).toBeInTheDocument()
  })

  it('is hidden for new operation', () => {
    const newFeature: PartFeature = {
      id: 'rev1', kind: 'revolve',
      revolve: { sketch: '$sk1', angle: 360, operation: 'new' },
    }
    renderSidebar([newFeature], 'rev1')
    expect(screen.queryByText('Merge Target')).toBeNull()
  })

  it('shows (all parts) when no merge_target set', () => {
    renderSidebar([revolveFeature], 'rev1')
    expect(screen.getByText('(all parts)')).toBeInTheDocument()
  })

  it('activates pick mode on chip click', () => {
    renderSidebar([revolveFeature], 'rev1')
    const chip = screen.getByText('(all parts)').closest('.feature-pick-chip')!
    fireEvent.click(chip)
    expect(chip.classList.contains('picking')).toBe(true)
  })

  it('deactivates pick mode when chip clicked while already picking', () => {
    renderSidebar([revolveFeature], 'rev1')
    const chip = screen.getByText('(all parts)').closest('.feature-pick-chip')!
    fireEvent.click(chip)
    expect(chip.classList.contains('picking')).toBe(true)
    fireEvent.click(chip)
    expect(chip.classList.contains('picking')).toBe(false)
  })
})
