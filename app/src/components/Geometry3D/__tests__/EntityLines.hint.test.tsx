// The relation viewport set holds only feature creators: the consumed-sketch
// relation is tree-only, so selecting a consumer leaves the sketch's lines in
// the ordinary look. Selection and hover still paint over it.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import type { LineSegment, PartFeature, Sketch } from '@/types/cad'
import {
  COLOR_CONSTRAINT_HOVER,
  COLOR_SELECTED,
  COLOR_SELECTED_EDITING,
  COLOR_SELECTED_SKETCH,
  RENDER_ORDER_DEFAULT,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { markColor } from '@/components/Viewport/markColor'

const MockLine = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { MockLine(props); return null },
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

vi.mock('@/components/Geometry3D/VertexDots', () => ({
  VertexDot: () => null,
  ProjectedOriginPoint: () => null,
}))

const line: LineSegment = { start: [0, 0], end: [1, 0] }
const sketch: Sketch = { l1: line }

const sk1: PartFeature = { id: 'sk1', kind: 'sketch' }
const ex1: PartFeature = {
  id: 'ex1',
  kind: 'extrude',
  extrude: { sketch: '@sk1', distance: 10, direction: 'normal' },
}

beforeEach(() => {
  MockLine.mockClear()
  usePartEditorStore.setState({ features: [sk1, ex1], parts: {} })
  useEditorState.setState({
    normalSelection: new Set(),
    rollbackPosition: null,
    editingFeatureId: null,
    hoveredSelectionId: null,
    hoveredPickKey: null,
  })
})

async function renderLines() {
  const { EntityLines } = await import('@/components/Geometry3D/EntityLines')
  return render(
    <EntityLines sketch={sketch} featureId="sk1" color="#aaaaaa" isEditing={false} />,
  )
}

function lastLineProps(): Record<string, unknown> {
  return MockLine.mock.calls[MockLine.mock.calls.length - 1]?.[0] as Record<string, unknown>
}

describe('EntityLines relation hint', () => {
  it('leaves a consumed sketch in the ordinary look while its consumer is selected', async () => {
    useEditorState.setState({ normalSelection: new Set(['@ex1']) })
    await renderLines()

    expect(lastLineProps().color).toBe('#aaaaaa')
    expect(lastLineProps().renderOrder).toBe(RENDER_ORDER_DEFAULT)
  })

  it('restores the ordinary look when the selection clears', async () => {
    useEditorState.setState({ normalSelection: new Set(['@ex1']) })
    const { rerender } = await renderLines()
    expect(lastLineProps().color).toBe('#aaaaaa')

    useEditorState.setState({ normalSelection: new Set() })
    const { EntityLines } = await import('@/components/Geometry3D/EntityLines')
    rerender(<EntityLines sketch={sketch} featureId="sk1" color="#aaaaaa" isEditing={false} />)

    expect(lastLineProps().color).toBe('#aaaaaa')
  })

  it('a selected entity paints the selection colour even with its consumer selected', async () => {
    useEditorState.setState({
      normalSelection: new Set(['@ex1', 'entity:sk1:l1']),
    })
    await renderLines()
    expect(lastLineProps().color).toEqual(markColor(COLOR_SELECTED))
  })

  it('a constraint hover paints its own colour', async () => {
    useEditorState.setState({
      normalSelection: new Set(['@ex1']),
      hoveredConstraintEntityIds: new Set(['l1']),
    })
    await renderLines()
    expect(lastLineProps().color).toEqual(markColor(COLOR_CONSTRAINT_HOVER))
  })

  it('a selected line under a hovered constraint stays the selection colour', async () => {
    useEditorState.setState({
      normalSelection: new Set(['entity:sk1:l1']),
      hoveredConstraintEntityIds: new Set(['l1']),
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    await renderLines()
    expect(lastLineProps().color).toEqual(markColor(COLOR_SELECTED_SKETCH))
    expect(lastLineProps().color).not.toEqual(markColor(COLOR_CONSTRAINT_HOVER))
  })

  it('highlights an open feature\'s stored absolute sketch ref with no chip armed', async () => {
    const hole: PartFeature = {
      id: 'h1', kind: 'hole',
      hole: { sketch: ['@sk1/l1'], diameter: 10, depth_mode: 'blind', depth: 20, direction: 'reverse', style: 'simple' },
    }
    usePartEditorStore.setState({ features: [sk1, hole], parts: {} })
    useEditorState.setState({
      normalSelection: new Set(),
      activePickField: null,
      editingFeatureId: 'h1',
      activeSketchFeatureId: null,
    })
    await renderLines()
    expect(lastLineProps().color).toEqual(markColor(COLOR_SELECTED_EDITING))
  })
})
