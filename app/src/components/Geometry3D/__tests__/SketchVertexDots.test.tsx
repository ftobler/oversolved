// One drawn point mark per coordinate group: selecting, hovering or a
// constraint hover on any member lights the one visible dot, never a hidden
// alias underneath another member.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { LineSegment, PointEntity, Sketch } from '@/types/cad'
import {
  COLOR_CONSTRAINT_HOVER, COLOR_HOVER, COLOR_SELECTED_EDITING, COLOR_SELECTED_SKETCH,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { markColor } from '@/components/Viewport/markColor'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'

const MockDot = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@/components/Geometry3D/DotMesh', () => ({
  Dot: (props: Record<string, unknown>) => { MockDot(props); return null },
}))

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: {} }),
  useFrame: vi.fn(),
}))

import { SketchVertexDots } from '@/components/Geometry3D/SketchVertexDots'

const sketch: Sketch = {
  L1: { start: [0, 0], end: [2, 0] } as LineSegment,
  P: { x: 2, y: 0 } as PointEntity,
  L2: { start: [5, 0], end: [6, 0] } as LineSegment,
}

function dots(): Array<Record<string, unknown>> {
  return MockDot.mock.calls.map(c => c[0])
}

function dotAt(x: number, y: number): Record<string, unknown> {
  const found = dots().filter(d => d.x === x && d.y === y)
  expect(found).toHaveLength(1)
  return found[0]
}

function renderDots(isEditing = true) {
  return render(
    <SketchVertexDots
      pointGroups={sketchPointGroups('sk1', sketch)}
      color="#aaaaaa"
      isEditing={isEditing}
    />,
  )
}

beforeEach(() => {
  MockDot.mockClear()
  useViewOptionsStore.setState({ brightness: 1 })
  usePartEditorStore.setState({ features: [], parts: {} })
  useEditorState.setState({
    normalSelection: new Set(),
    hoveredVertexId: null,
    hoveredConstraintEntityIds: new Set(),
    editingFeatureId: null,
    activeSketchFeatureId: null,
    activePickField: null,
  })
})

afterEach(() => {
  cleanup()
})

describe('SketchVertexDots: one dot per point group', () => {
  it('draws exactly one dot per group at its position and dot size', () => {
    renderDots()
    const groups = sketchPointGroups('sk1', sketch).groups
    expect(MockDot).toHaveBeenCalledTimes(groups.length)
    // Point entity 5 px shares the corner with a 4 px endpoint: one dot, larger size.
    expect(dotAt(2, 0).px).toBe(5)
    expect(dotAt(0, 0).px).toBe(4)
    expect(dotAt(5, 0).px).toBe(4)
    expect(dotAt(6, 0).px).toBe(4)
  })

  it('colours the one drawn dot when any member, including a hidden alias, is selected', () => {
    useEditorState.setState({
      normalSelection: new Set(['vertex:sk1:P:xy']),
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    renderDots()
    expect(dotAt(2, 0).color).toEqual(markColor(COLOR_SELECTED_SKETCH))
    expect(dotAt(0, 0).color).toBe('#aaaaaa')
    cleanup()
    MockDot.mockClear()
    useEditorState.setState({ normalSelection: new Set(['vertex:sk1:L1:end']) })
    renderDots()
    expect(dotAt(2, 0).color).toEqual(markColor(COLOR_SELECTED_SKETCH))
  })

  it('deselecting returns the dot to its base colour', () => {
    useEditorState.setState({ normalSelection: new Set(['vertex:sk1:L1:end']) })
    renderDots()
    const base = dotAt(2, 0).color
    cleanup()
    MockDot.mockClear()
    useEditorState.setState({ normalSelection: new Set() })
    renderDots()
    expect(dotAt(2, 0).color).not.toEqual(base)
    expect(dotAt(2, 0).color).toBe('#aaaaaa')
  })

  it('lights the group when the hover id is any member alias', () => {
    useEditorState.setState({ hoveredVertexId: 'vertex:sk1:P:xy' })
    renderDots()
    expect(dotAt(2, 0).color).toBe(COLOR_HOVER)
  })

  it('lights the group dot when a hovered constraint names a partner', () => {
    useEditorState.setState({ hoveredConstraintEntityIds: new Set(['P:xy']) })
    renderDots()
    expect(dotAt(2, 0).color).toEqual(markColor(COLOR_CONSTRAINT_HOVER))
    cleanup()
    MockDot.mockClear()
    useEditorState.setState({ hoveredConstraintEntityIds: new Set(['P']) })
    renderDots()
    expect(dotAt(2, 0).color).toEqual(markColor(COLOR_CONSTRAINT_HOVER))
  })

  it('lights a selected dot of an inactive sketch and keeps the edit-selection hue', () => {
    useEditorState.setState({
      normalSelection: new Set(['vertex:sk1:L1:end']),
      editingFeatureId: 'hole1',
      activeSketchFeatureId: null,
    })
    renderDots(false)
    expect(dotAt(2, 0).color).toEqual(markColor(COLOR_SELECTED_EDITING))
  })

  it('lights the group dot when an open feature edit references any member', () => {
    usePartEditorStore.setState({
      features: [
        { id: 'sk1', kind: 'sketch' },
        { id: 'h1', kind: 'hole', hole: { sketch: ['@sk1/L1/end'], diameter: 10, depth_mode: 'blind', depth: 20, direction: 'reverse', style: 'simple' } },
      ] as never,
      parts: {},
    })
    useEditorState.setState({
      normalSelection: new Set(),
      editingFeatureId: 'h1',
      activeSketchFeatureId: null,
    })
    renderDots(false)
    expect(dotAt(2, 0).color).toEqual(markColor(COLOR_SELECTED_EDITING))
    expect(dotAt(0, 0).color).toBe('#aaaaaa')
  })
})
