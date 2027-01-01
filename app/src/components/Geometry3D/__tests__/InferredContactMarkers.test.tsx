// The inferred-contact ring keeps its resting radius on hover and reserves the
// thicker stroke for selection; hover changes only its colour.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import {
  COLOR_CONSTRAINT_HOVER, COLOR_HOVER, COLOR_SELECTED_EDITING, COLOR_SELECTED_SKETCH, COLOR_SNAP,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { markColor } from '@/components/Viewport/markColor'
import type { SnapCandidate } from '@/utils/geometry/snapDetection'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'
import type { Sketch } from '@/types/cad'

const MockLine = vi.fn((_props: Record<string, unknown>) => null)
const MockUseScreenScale = vi.fn((_px: number) => ({ current: null }))

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { MockLine(props); return null },
}))

vi.mock('@/components/Geometry3D/useScreenScale', () => ({
  useScreenScale: (px: number) => MockUseScreenScale(px),
}))

import { InferredContactMarkers } from '@/components/Geometry3D/InferredContactMarkers'

const CANDIDATE: SnapCandidate = {
  id: 'dock:S1:tan',
  position: [1, 2],
  kind: 'vertex',
  domain: 'active_sketch',
}

function renderedPx(): unknown {
  return MockUseScreenScale.mock.calls[MockUseScreenScale.mock.calls.length - 1]?.[0]
}

function lineProps(): Record<string, unknown> {
  return MockLine.mock.calls[MockLine.mock.calls.length - 1]?.[0] as Record<string, unknown>
}

function renderContact() {
  return render(<InferredContactMarkers candidates={[CANDIDATE]} />)
}

beforeEach(() => {
  MockLine.mockClear()
  MockUseScreenScale.mockClear()
  useViewOptionsStore.setState({ brightness: 1 })
  usePartEditorStore.setState({ features: [], parts: {} })
  useEditorState.setState({
    normalSelection: new Set(),
    hoveredVertexId: null,
    hoveredConstraintEntityIds: new Set(),
    editingFeatureId: null,
    activeSketchFeatureId: null,
  })
})

afterEach(() => {
  cleanup()
})

describe('InferredContactMarkers hover size', () => {
  it('renders nothing when there are no inferred contacts', () => {
    const { container } = render(<InferredContactMarkers candidates={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('draws the idle ring at 4 px with the resting stroke', () => {
    renderContact()
    expect(renderedPx()).toBe(4)
    expect(lineProps().lineWidth).toBe(1.5)
    expect(lineProps().color).toBe(COLOR_SNAP)
  })

  it('keeps the 4 px radius and resting stroke on hover, changing only colour', () => {
    useEditorState.setState({ hoveredVertexId: CANDIDATE.id })
    renderContact()
    expect(renderedPx()).toBe(4)
    expect(lineProps().lineWidth).toBe(1.5)
    expect(lineProps().color).toBe(COLOR_HOVER)
  })

  it('keeps the 4 px radius and thickens the stroke to 2 on selection', () => {
    useEditorState.setState({
      normalSelection: new Set([CANDIDATE.id]),
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    renderContact()
    expect(renderedPx()).toBe(4)
    expect(lineProps().lineWidth).toBe(2)
  })

  it('shares selection, hover, constraint hover and edit-reference state with a co-located real vertex', () => {
    const sketch = { P: { x: 1, y: 2 } } as unknown as Sketch
    const pointGroups = sketchPointGroups('sk1', sketch, [
      { id: CANDIDATE.id, position: [1, 2] },
    ])
    const ring = () => render(
      <InferredContactMarkers candidates={[CANDIDATE]} pointGroups={pointGroups} />,
    )

    // Selection of the real member selects the one shared point group.
    useEditorState.setState({
      normalSelection: new Set(['vertex:sk1:P:xy']),
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    ring()
    expect(lineProps().lineWidth).toBe(2)
    expect((lineProps().color as THREE.Color).equals(markColor(COLOR_SELECTED_SKETCH))).toBe(true)
    cleanup()
    MockLine.mockClear()

    // Hover on the real member lights the same group.
    useEditorState.setState({
      normalSelection: new Set(),
      hoveredVertexId: 'vertex:sk1:P:xy',
    })
    ring()
    expect(lineProps().color).toBe(COLOR_HOVER)
    expect(lineProps().lineWidth).toBe(1.5)
    cleanup()
    MockLine.mockClear()

    // A hovered constraint naming the real member lights the same group.
    useEditorState.setState({
      hoveredVertexId: null,
      hoveredConstraintEntityIds: new Set(['P:xy']),
    })
    ring()
    expect((lineProps().color as THREE.Color).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(true)
    cleanup()
    MockLine.mockClear()

    // An open feature edit referencing the real vertex lights the same group.
    usePartEditorStore.setState({
      features: [
        { id: 'sk1', kind: 'sketch' },
        { id: 'h1', kind: 'hole', hole: { sketch: ['@sk1/P/xy'], diameter: 10, depth_mode: 'blind', depth: 20, direction: 'reverse', style: 'simple' } },
      ] as never,
      parts: {},
    })
    useEditorState.setState({
      hoveredConstraintEntityIds: new Set(),
      editingFeatureId: 'h1',
      activeSketchFeatureId: null,
    })
    ring()
    expect(lineProps().lineWidth).toBe(2)
    expect((lineProps().color as THREE.Color).equals(markColor(COLOR_SELECTED_EDITING))).toBe(true)
  })
})
