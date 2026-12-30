import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { DrawPreview } from '@/components/Geometry3D/Drawing'
import { initializeTools } from '@/tools'
import { useEditorState } from '@/hooks/useEditorState'
import { entityRenderLayer, RENDER_ORDER_EDITING } from '@/components/Geometry3D/constants'

const captured = vi.hoisted(() => ({
  lines: [] as Array<Record<string, unknown>>,
  dashed: [] as Array<Record<string, unknown>>,
  dots: [] as Array<Record<string, unknown>>,
}))

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { captured.lines.push(props); return null },
}))
vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))
vi.mock('@/components/Geometry3D/dimensions', () => ({
  DashedLine: (props: Record<string, unknown>) => { captured.dashed.push(props); return null },
}))
vi.mock('@/components/Geometry3D/VertexDots', () => ({
  Dot: (props: Record<string, unknown>) => { captured.dots.push(props); return null },
}))
vi.mock('@/components/Geometry3D/DotMesh', () => ({
  Dot: (props: Record<string, unknown>) => { captured.dots.push(props); return null },
}))

const EDITING_LAYER = entityRenderLayer({ isEditing: true })

function expectEditingLayer(props: Record<string, unknown>) {
  expect(props).toMatchObject(EDITING_LAYER)
  expect(props.depthTest).toBe(false)
  expect(props.renderOrder).toBe(RENDER_ORDER_EDITING)
  expect(props.transparent).toBe(true)
  expect(props.depthTest).not.toBe(true)
  expect(props.renderOrder).not.toBe(0)
}

function expectEveryPrimitiveOnEditingLayer() {
  expect(captured.lines.length + captured.dashed.length + captured.dots.length).toBeGreaterThan(0)
  for (const line of captured.lines) expectEditingLayer(line)
  for (const dashed of captured.dashed) expectEditingLayer(dashed)
  for (const dot of captured.dots) expectEditingLayer(dot)
}

function setDrawState(partial: Record<string, unknown>) {
  useEditorState.setState({
    activeTool: 'line',
    drawPoints: [[0, 0]],
    drawSnapRefs: [null],
    drawHover: [5, 5],
    drawConstruction: false,
    hoveredVertexId: null,
    hoveredVertexPosition: null,
    hoveredSnapKind: null,
    hoveredSelectionId: null,
    alignmentSnapPoint: null,
    alignmentSnapKind: null,
    ...partial,
  } as never)
}

beforeEach(() => {
  captured.lines.length = 0
  captured.dashed.length = 0
  captured.dots.length = 0
  initializeTools()
  setDrawState({})
})

describe('DrawPreview editing layer', () => {
  it('puts a two-point line preview on the editing layer', () => {
    setDrawState({ drawPoints: [[0, 0], [10, 0]], drawSnapRefs: [null, null] })
    render(<DrawPreview featureId="sk1" activeFeatureId="sk1" />)

    expect(captured.lines).toHaveLength(1)
    expectEditingLayer(captured.lines[0])
    expect(captured.lines[0]).toEqual(expect.objectContaining(EDITING_LAYER))
    expect(captured.dots).toHaveLength(2)
    for (const dot of captured.dots) expectEditingLayer(dot)
  })

  it('puts held draw-point dots and the point tool cursor dot on the editing layer', () => {
    setDrawState({ activeTool: 'point', drawPoints: [[0, 0], [3, 3]], drawSnapRefs: [null, null] })
    render(<DrawPreview featureId="sk1" activeFeatureId="sk1" />)

    // Two held points plus the live cursor dot.
    expect(captured.dots).toHaveLength(3)
    for (const dot of captured.dots) expectEditingLayer(dot)
  })

  it('puts the construction-mode dashed preview on the editing layer', () => {
    setDrawState({ drawConstruction: true })
    render(<DrawPreview featureId="sk1" activeFeatureId="sk1" />)

    expect(captured.lines).toHaveLength(0)
    expect(captured.dashed).toHaveLength(1)
    expectEditingLayer(captured.dashed[0])
    expectEveryPrimitiveOnEditingLayer()
  })

  it('puts a live alignment snap guide on the editing layer', () => {
    setDrawState({ alignmentSnapPoint: [0, 5], alignmentSnapKind: 'kinda_horizontal' })
    render(<DrawPreview featureId="sk1" activeFeatureId="sk1" />)

    expect(captured.lines).toHaveLength(1)
    expect(captured.dashed).toHaveLength(1)
    expectEditingLayer(captured.lines[0])
    expectEditingLayer(captured.dashed[0])
    expectEveryPrimitiveOnEditingLayer()
  })

  it.each([
    ['line', { drawPoints: [[0, 0]] }],
    ['rect', { drawPoints: [[0, 0]] }],
    ['center_rect', { drawPoints: [[0, 0]] }],
    ['ngon', { drawPoints: [[0, 0]] }],
    ['circle', { drawPoints: [[0, 0]] }],
    ['arc', { drawPoints: [[0, 0], [10, 0]] }],
    ['ellipse', { drawPoints: [[0, 0]] }],
    ['spline', { drawPoints: [[0, 0]] }],
    ['fit_spline', { drawPoints: [[0, 0], [3, 1]] }],
    ['point', { drawPoints: [[0, 0]] }],
  ] as const)('%s preview emits only editing-layer primitives', (tool, precondition) => {
    setDrawState({ activeTool: tool, ...precondition })
    const view = render(<DrawPreview featureId="sk1" activeFeatureId="sk1" />)
    try {
      if (tool === 'point') {
        expect(captured.dots.length).toBeGreaterThan(0)
      } else {
        expect(captured.lines.length + captured.dashed.length).toBeGreaterThan(0)
      }
      expectEveryPrimitiveOnEditingLayer()
    } finally {
      view.unmount()
    }
  })
})
