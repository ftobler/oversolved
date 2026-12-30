import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'

import type { Entity, Sketch, Arc, LineSegment, PointEntity, Ellipse, Spline, FitSpline, Circle } from '@/types/cad'

/**
 * EntityItem is the single dispatch point from a sketch entity's shape to what
 * is drawn: a sampled polyline plus the handles that belong to that shape, or
 * nothing at all for degenerate geometry. These tests pin the dispatch and the
 * degenerate bail-outs, which are the only places a malformed entity is stopped
 * before it produces NaN geometry in the scene.
 */

const MockLine = vi.fn((_props: Record<string, unknown>) => null)
const MockDashedLine = vi.fn((_props: Record<string, unknown>) => null)
const MockVertexDot = vi.fn((_props: Record<string, unknown>) => null)
const MockOriginPoint = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { MockLine(props); return null },
}))
vi.mock('@/components/Geometry3D/dimensions', () => ({
  DashedLine: (props: Record<string, unknown>) => { MockDashedLine(props); return null },
}))
vi.mock('@/components/Geometry3D/VertexDots', () => ({
  VertexDot: (props: Record<string, unknown>) => { MockVertexDot(props); return null },
  ProjectedOriginPoint: (props: Record<string, unknown>) => { MockOriginPoint(props); return null },
}))
vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

import { EntityItem, EntityLines } from '@/components/Geometry3D/EntityLines'
import { COLOR_HOVER, CONSTRUCTION_DASH_PX } from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'

const ARC: Arc = { start: [1, 0], end: [0, 1], center: [0, 0], radius: 1, angle_start: 0, angle_end: 90 }
const LINE: LineSegment = { start: [0, 0], end: [1, 1] }
const POINT: PointEntity = { x: 2, y: 3 }
const ELLIPSE: Ellipse = { center: [0, 0], a: 3, b: 2, theta: 0 }
const FIT: FitSpline = {
  points: [[0, 0], [1, 2], [3, 1], [4, 0]],
  handleStart: [0.5, 1],
  handleEnd: [3.5, 1],
}
const SPLINE: Spline = { p1: [0, 0], p2: [1, 1], p3: [2, 1], p4: [3, 0] }
const CIRCLE: Circle = { center: [0, 0], radius: 2 }

function renderItem(entity: Entity, extra: Record<string, unknown> = {}) {
  return render(
    <EntityItem
      entity={entity}
      entityId="e1"
      featureId="S1"
      baseColor="#abc"
      {...extra}
    />,
  )
}

beforeEach(() => {
  MockLine.mockClear()
  MockDashedLine.mockClear()
  MockVertexDot.mockClear()
  MockOriginPoint.mockClear()
  useEditorState.setState({
    normalSelection: new Set(),
    hoveredSelectionId: null,
    hoveredConstraintEntityIds: new Set(),
  })
})

describe('EntityItem shape dispatch', () => {
  it('draws an arc as a sampled polyline and its three handles', () => {
    renderItem(ARC as unknown as Entity)

    expect(MockLine).toHaveBeenCalledTimes(1)
    const pts = MockLine.mock.calls[0][0].points as unknown[]
    expect(pts.length).toBeGreaterThan(2)
    expect(MockVertexDot.mock.calls.map(c => c[0].vertexKey)).toEqual(['start', 'end', 'center'])
  })

  it('draws a construction arc dashed instead of solid', () => {
    renderItem({ ...ARC, construction: true } as unknown as Entity)

    expect(MockDashedLine).toHaveBeenCalledTimes(1)
    expect(MockLine).not.toHaveBeenCalled()
  })

  it('draws a construction line dashed instead of solid', () => {
    // The dash is read off the entity, so the live drag preview must carry the
    // authored flag or the line turns solid for the duration of the drag.
    renderItem({ ...LINE, construction: true } as Entity)

    expect(MockDashedLine).toHaveBeenCalledTimes(1)
    expect(MockLine).not.toHaveBeenCalled()
  })

  it('uses 1.5x the shared dash default for construction geometry', () => {
    expect(CONSTRUCTION_DASH_PX).toBe(11.25)
  })

  it.each([
    ['arc', ARC, 1],
    ['line', LINE, 1],
    ['ellipse', ELLIPSE, 1],
    ['fit spline', FIT, 3],
    ['spline', SPLINE, 1],
    ['circle', CIRCLE, 1],
  ] as [string, Entity, number][])('draws a construction %s dashed with the longer construction dash', (_kind, entity, dashedCalls) => {
    renderItem({ ...entity, construction: true } as Entity)

    expect(MockLine).not.toHaveBeenCalled()
    expect(MockDashedLine).toHaveBeenCalledTimes(dashedCalls)
    for (const call of MockDashedLine.mock.calls) {
      expect(call[0].dashPx).toBe(CONSTRUCTION_DASH_PX)
    }
  })

  it('draws a non-construction entity solid without a dashPx override', () => {
    renderItem(LINE as Entity)

    expect(MockDashedLine).not.toHaveBeenCalled()
    expect(MockLine).toHaveBeenCalledTimes(1)
    expect(MockLine.mock.calls[0][0]).not.toHaveProperty('dashPx')
  })

  it('draws a line as two handles and a segment', () => {
    renderItem(LINE as Entity)

    expect(MockLine.mock.calls[0][0].points).toEqual([[0, 0, 0], [1, 1, 0]])
    expect(MockVertexDot.mock.calls.map(c => c[0].vertexKey)).toEqual(['start', 'end'])
  })

  it('draws a point entity as a larger single handle', () => {
    renderItem(POINT as Entity)

    expect(MockLine).not.toHaveBeenCalled()
    expect(MockVertexDot.mock.calls[0][0]).toMatchObject({ x: 2, y: 3, px: 5, vertexKey: 'xy' })
  })

  it('draws an ellipse as a polyline with center and four axis handles', () => {
    renderItem(ELLIPSE as Entity)

    expect(MockLine).toHaveBeenCalledTimes(1)
    expect(MockVertexDot.mock.calls.map(c => c[0].vertexKey)).toEqual(
      ['center', 'major1', 'major2', 'minor1', 'minor2'],
    )
  })

  it('draws a spline as a polyline through its four control handles', () => {
    renderItem(SPLINE as Entity)

    expect(MockLine).toHaveBeenCalledTimes(1)
    expect(MockVertexDot.mock.calls.map(c => c[0].vertexKey)).toEqual(['start', 'c1', 'c2', 'end'])
  })

  it('draws a fit_spline as a polyline plus its handle lines and every fit point', () => {
    renderItem(FIT as Entity)

    // The curve and the two handle lines are three Line primitives.
    expect(MockLine).toHaveBeenCalledTimes(3)
    expect(MockVertexDot.mock.calls.map(c => c[0].vertexKey)).toEqual([
      'start', 'fit1', 'fit2', 'end', 'c1', 'c2',
    ])
  })

  it('draws a circle as a closed polyline plus its center', () => {
    renderItem(CIRCLE as Entity)

    expect(MockLine).toHaveBeenCalledTimes(1)
    expect(MockVertexDot.mock.calls.map(c => c[0].vertexKey)).toEqual(['center'])
  })
})

describe('EntityItem degenerate geometry', () => {
  it('renders nothing for an arc with a non-finite radius', () => {
    renderItem({ ...ARC, radius: NaN } as unknown as Entity)
    expect(MockLine).not.toHaveBeenCalled()
    expect(MockVertexDot).not.toHaveBeenCalled()
  })

  it('renders nothing for a line with a non-finite endpoint', () => {
    renderItem({ start: [NaN, 0], end: [1, 1] } as unknown as Entity)
    expect(MockLine).not.toHaveBeenCalled()
    expect(MockVertexDot).not.toHaveBeenCalled()
  })

  it('renders nothing for a point with a non-finite coordinate', () => {
    renderItem({ x: Infinity, y: 0 } as unknown as Entity)
    expect(MockVertexDot).not.toHaveBeenCalled()
  })

  it('renders nothing for an ellipse with a non-finite axis', () => {
    renderItem({ ...ELLIPSE, a: NaN } as unknown as Entity)
    expect(MockLine).not.toHaveBeenCalled()
    expect(MockVertexDot).not.toHaveBeenCalled()
  })

  it('renders nothing for a spline with a non-finite control point', () => {
    renderItem({ ...SPLINE, p3: [NaN, 1] } as unknown as Entity)
    expect(MockLine).not.toHaveBeenCalled()
    expect(MockVertexDot).not.toHaveBeenCalled()
  })

  it('renders nothing for a circle with a non-finite radius', () => {
    renderItem({ ...CIRCLE, radius: NaN } as unknown as Entity)
    expect(MockLine).not.toHaveBeenCalled()
    expect(MockVertexDot).not.toHaveBeenCalled()
  })
})

describe('EntityItem hover highlight', () => {
  it('highlights a hovered line of an inactive sketch', () => {
    // Hover is keyed by the composite id alone, not by isEditing: once an
    // inactive sketch's ids are registered (the project tool) its line has to
    // read as the next pick target exactly like an active sketch's.
    useEditorState.setState({ hoveredSelectionId: 'entity:S1:e1' })
    renderItem(LINE as unknown as Entity)

    expect(MockLine).toHaveBeenCalledTimes(1)
    const props = MockLine.mock.calls[0][0]
    expect(props.color).toBe(COLOR_HOVER)
    expect(props.lineWidth).toBe(2)  // default 1 + the hover widening
    expect(props.depthTest).toBe(false)
  })
})

describe('EntityLines container', () => {
  const SKETCH = {
    a: LINE,
    b: { ...LINE, projected: true },
    'p1': POINT,
  } as unknown as Sketch

  it('renders projected entities through EntityItem', () => {
    render(
      <EntityLines
        sketch={SKETCH}
        featureId="S1"
        color="#fff"
        lineWidth={1}
        isEditing={true}
      />,
    )
    // Both the plain line and the projected line render here now.
    expect(MockLine).toHaveBeenCalledTimes(2)
  })

  it('resolves per-entity color through the function form', () => {
    render(
      <EntityLines
        sketch={{ a: LINE } as unknown as Sketch}
        featureId="S1"
        color={(id) => (id === 'a' ? '#hot' : '#cold')}
        isEditing={true}
      />,
    )
    expect(MockLine.mock.calls[0][0].color).toBe('#hot')
  })
})
