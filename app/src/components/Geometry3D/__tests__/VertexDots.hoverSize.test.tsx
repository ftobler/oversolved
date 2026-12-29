// A sketch vertex dot keeps its resting pixel size in every state; hover and
// selection change only its colour.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import {
  COLOR_CONSTRAINT_HOVER, COLOR_HOVER, COLOR_SELECTED_SKETCH,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { markColor } from '@/components/Viewport/markColor'

const MockDot = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@/components/Geometry3D/DotMesh', () => ({
  Dot: (props: Record<string, unknown>) => { MockDot(props); return null },
}))

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: {} }),
  useFrame: vi.fn(),
}))

import { VertexDot } from '@/components/Geometry3D/VertexDots'

function dotProps(): Record<string, unknown> {
  return MockDot.mock.calls[MockDot.mock.calls.length - 1]?.[0] as Record<string, unknown>
}

function renderStartDot() {
  return render(
    <VertexDot x={0} y={0} px={4} baseColor="#aaaaaa" featureId="sk1" entityId="l1" vertexKey="start" />,
  )
}

beforeEach(() => {
  MockDot.mockClear()
  useViewOptionsStore.setState({ brightness: 1 })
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

describe('VertexDot hover size', () => {
  it('keeps the caller px while idle', () => {
    renderStartDot()
    expect(dotProps().px).toBe(4)
  })

  it('keeps the caller px while hovered and paints the hover colour', () => {
    useEditorState.setState({ hoveredVertexId: 'vertex:sk1:l1:start' })
    renderStartDot()
    expect(dotProps().px).toBe(4)
    expect(dotProps().color).toBe(COLOR_HOVER)
  })

  it('keeps the caller px while selected and paints the selection colour', () => {
    useEditorState.setState({
      normalSelection: new Set(['vertex:sk1:l1:start']),
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    renderStartDot()
    expect(dotProps().px).toBe(4)
    expect(dotProps().color).toEqual(markColor(COLOR_SELECTED_SKETCH))
  })

  it('keeps the caller px under a constraint hover', () => {
    useEditorState.setState({ hoveredConstraintEntityIds: new Set(['l1:start']) })
    renderStartDot()
    expect(dotProps().px).toBe(4)
    expect(dotProps().color).toEqual(markColor(COLOR_CONSTRAINT_HOVER))
  })
})
