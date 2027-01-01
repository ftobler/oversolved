// The inferred-contact ring keeps its resting radius on hover and reserves the
// thicker stroke for selection; hover changes only its colour.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import {
  COLOR_HOVER, COLOR_SNAP,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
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
  useEditorState.setState({
    normalSelection: new Set(),
    hoveredVertexId: null,
    editingFeatureId: null,
    activeSketchFeatureId: null,
  })
})

afterEach(() => {
  cleanup()
})

describe('InferredContactMarkers hover size', () => {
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

  it('lights a ring sharing its place with a selected or hovered real vertex', () => {
    const sketch = { P: { x: 1, y: 2 } } as unknown as Sketch
    const pointGroups = sketchPointGroups('sk1', sketch, [
      { id: CANDIDATE.id, position: [1, 2] },
    ])
    useEditorState.setState({
      normalSelection: new Set(['vertex:sk1:P:xy']),
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    render(<InferredContactMarkers candidates={[CANDIDATE]} pointGroups={pointGroups} />)
    expect(lineProps().lineWidth).toBe(2)
    cleanup()
    MockLine.mockClear()
    useEditorState.setState({
      normalSelection: new Set(),
      hoveredVertexId: 'vertex:sk1:P:xy',
    })
    render(<InferredContactMarkers candidates={[CANDIDATE]} pointGroups={pointGroups} />)
    expect(lineProps().color).toBe(COLOR_HOVER)
  })
})
