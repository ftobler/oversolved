import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'

import type { Sketch } from '@/types/cad'

/**
 * DimensionPreview synthesises a ghost dimension from the dimension tool's
 * current picks plus the cursor. Its useful behaviour is the branch selection:
 * which gate bails (inactive tool, no picks, unresolved, inactive feature), and
 * which sub-renderer a resolved kind dispatches to. The helper modules are
 * stubbed so the assertions pin the component's own decisions and the exact
 * constraint shape it builds, not the geometry math (already tested).
 */

const spies = vi.hoisted(() => ({
  resolveDimension: vi.fn(),
  dimensionTargets: vi.fn(),
  computeConstraintRender: vi.fn(),
  computeNaturalDimensionValue: vi.fn(),
  computeAnchorRelativePos: vi.fn(),
  resolveDimPoints: vi.fn(),
  linear: vi.fn(),
  radius: vi.fn(),
  diameter: vi.fn(),
  angle: vi.fn(),
}))

vi.mock('@/registry', () => ({
  resolveDimension: (...a: unknown[]) => spies.resolveDimension(...a),
  dimensionTargets: (...a: unknown[]) => spies.dimensionTargets(...a),
  centreDistanceTargets: (_kind: string, targets: string[]) => targets,  // no test here picks a curve
}))
vi.mock('@/utils/geometry/geometryMapping', () => ({
  computeConstraintRender: (...a: unknown[]) => spies.computeConstraintRender(...a),
}))
vi.mock('@/utils/geometry/dimensionNaturalValue', () => ({
  computeNaturalDimensionValue: (...a: unknown[]) => spies.computeNaturalDimensionValue(...a),
  computeAnchorRelativePos: (...a: unknown[]) => spies.computeAnchorRelativePos(...a),
  resolveDimPoints: (...a: unknown[]) => spies.resolveDimPoints(...a),
}))
vi.mock('../Linear', () => ({
  LinearDimension: (p: Record<string, unknown>) => { spies.linear(p); return <div data-testid="linear" /> },
}))
vi.mock('../Radial', () => ({
  RadiusDimension: (p: Record<string, unknown>) => { spies.radius(p); return <div data-testid="radius" /> },
  DiameterDimension: (p: Record<string, unknown>) => { spies.diameter(p); return <div data-testid="diameter" /> },
}))
vi.mock('../Angle', () => ({
  AngleDimension: (p: Record<string, unknown>) => { spies.angle(p); return <div data-testid="angle" /> },
}))

import { DimensionPreview } from '../Preview'
import { pointDistanceKindAt } from '@/utils/geometry/dimensionPlacementRegion'
import { useEditorState } from '@/hooks/useEditorState'

const SKETCH = {} as Sketch
const PICKS = [
  { isVertex: false, target: 'entity:S1:L1', entityKind: 'line' },
  { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' },
]

function renderPreview(overrides: Partial<React.ComponentProps<typeof DimensionPreview>> = {}) {
  return render(
    <DimensionPreview featureId="S1" activeFeatureId="S1" sketch={SKETCH} {...overrides} />,
  )
}

beforeEach(() => {
  for (const s of Object.values(spies)) s.mockClear()
  spies.resolveDimension.mockReturnValue({ constraintKind: 'length' })
  spies.dimensionTargets.mockReturnValue(['entity:S1:L1'])
  spies.computeNaturalDimensionValue.mockReturnValue(42)
  spies.computeAnchorRelativePos.mockReturnValue(null)
  spies.computeConstraintRender.mockReturnValue({ kind: 'dim_radius', p1: [0, 0], p2: [5, 0], value: 5 })
  useEditorState.setState({
    activeTool: 'dimension',
    dimensionPicks: PICKS,
    dimensionCursorWorld: null,
    activeOriginLocal: [0, 0],
  })
})

describe('DimensionPreview gates', () => {
  it('renders nothing when the dimension tool is not active', () => {
    useEditorState.setState({
    activeTool: 'line',
  })
    const { container } = renderPreview()

    expect(container.firstChild).toBeNull()
  })

  it('renders nothing without any picks', () => {
    useEditorState.setState({
    dimensionPicks: [],
  })
    const { container } = renderPreview()

    expect(container.firstChild).toBeNull()
  })

  it('renders nothing when the pick set does not resolve to a dimension', () => {
    spies.resolveDimension.mockReturnValue(null)
    const { container } = renderPreview()

    expect(container.firstChild).toBeNull()
  })

  it('renders nothing when the preview is not for the active feature', () => {
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_radius', p1: [0, 0], p2: [5, 0], value: 5 })
    const { container } = renderPreview({ featureId: 'S2', activeFeatureId: 'S1' })

    expect(container.firstChild).toBeNull()
  })
})

describe('DimensionPreview kind dispatch', () => {
  it('dispatches dim_linear with the fixed offset and no interaction (non-pickable)', () => {
    spies.resolveDimension.mockReturnValue({ constraintKind: 'length' })
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_linear', p1: [0, 0], p2: [10, 0], normal: [0, 1], value: 10 })
    renderPreview()

    expect(spies.linear).toHaveBeenCalledTimes(1)
    const props = spies.linear.mock.calls[0][0]
    expect(props.cid).toBe('__dim-preview__')
    expect(props.dimOffset).toBe(10)
    expect(props.dim.kind).toBe('dim_linear')
    expect(props.interaction).toBeUndefined()
  })

  it('dispatches dim_radius to the radius renderer', () => {
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_radius', p1: [0, 0], p2: [5, 0], value: 5 })
    renderPreview()

    expect(spies.radius).toHaveBeenCalledTimes(1)
    expect(spies.radius.mock.calls[0][0].cid).toBe('__dim-preview__')
  })

  it('dispatches dim_diameter to the diameter renderer', () => {
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_diameter', p1: [0, 0], p2: [5, 0], value: 5 })
    renderPreview()

    expect(spies.diameter).toHaveBeenCalledTimes(1)
  })

  it('dispatches dim_angle to the angle renderer', () => {
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_angle', p1: [0, 0], p2: [1, 0], p3: [0, 0], p4: [0, 1], value: 90 })
    renderPreview()

    expect(spies.angle).toHaveBeenCalledTimes(1)
  })

  it('renders nothing for a resolved kind with no dimension renderer', () => {
    spies.computeConstraintRender.mockReturnValue({ kind: 'other' })
    const { container } = renderPreview()

    expect(container.firstChild).toBeNull()
  })

  it('defaults the synthesised value to 0 when the natural value cannot resolve', () => {
    spies.computeNaturalDimensionValue.mockReturnValue(null)
    renderPreview()

    const constraint = spies.computeConstraintRender.mock.calls[0][0] as { value: number }
    expect(constraint.value).toBe(0)
  })

  it('tracks the cursor by attaching the anchor-relative pos to the constraint', () => {
    spies.resolveDimension.mockReturnValue({ constraintKind: 'point_distance' })
    spies.dimensionTargets.mockReturnValue(['entity:S1:L1', 'entity:S1:L2'])
    spies.resolveDimPoints.mockReturnValue([[0, 0], [10, 0]])
    spies.computeAnchorRelativePos.mockReturnValue([3, 4])
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_linear', p1: [0, 0], p2: [10, 0], normal: [0, 1], value: 10 })
    useEditorState.setState({
    dimensionCursorWorld: [5, 5],
  })
    renderPreview()

    const constraint = spies.computeConstraintRender.mock.calls[0][0] as { pos?: [number, number] }
    expect(constraint.pos).toEqual([3, 4])
  })
})

describe('DimensionPreview point_distance mode switching', () => {
  // A top left, B bottom right: the box spans x 0..15, y 0..10.
  const A: [number, number] = [0, 10]
  const B: [number, number] = [15, 0]

  function renderPointDistance(cursor: [number, number]) {
    spies.resolveDimension.mockReturnValue({ constraintKind: 'point_distance' })
    spies.dimensionTargets.mockReturnValue(['entity:S1:L1', 'entity:S1:L2'])
    spies.resolveDimPoints.mockReturnValue([A, B])
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_linear', p1: [0, 0], p2: [10, 0], normal: [0, 1], value: 10 })
    useEditorState.setState({
    dimensionCursorWorld: cursor,
  })
    // Unmounted at once: a loop's next store write must not update this one.
    renderPreview().unmount()
    const call = spies.computeConstraintRender.mock.calls.at(-1)![0] as { kind: string }
    return call
  }

  it('straight above or below the box shows the horizontal (X) measurement', () => {
    expect(renderPointDistance([7, 20]).kind).toBe('point_distance_x')
    expect(renderPointDistance([7, -5]).kind).toBe('point_distance_x')
  })

  it('straight left or right of the box shows the vertical (Y) measurement', () => {
    expect(renderPointDistance([-5, 5]).kind).toBe('point_distance_y')
    expect(renderPointDistance([20, 5]).kind).toBe('point_distance_y')
  })

  it('inside the box and in a diagonal corner shows the direct distance', () => {
    expect(renderPointDistance([7, 5]).kind).toBe('point_distance')
    expect(renderPointDistance([20, 20]).kind).toBe('point_distance')
    expect(renderPointDistance([-5, -5]).kind).toBe('point_distance')
  })

  it('decides through the region helper in every region', () => {
    // Pins the preview to pointDistanceKindAt; the store test pins the
    // placement click to the same helper, so the two cannot drift apart.
    for (const c of [[7, 20], [-5, 5], [7, 5], [20, -5]] as [number, number][]) {
      expect(renderPointDistance(c).kind).toBe(pointDistanceKindAt(A, B, c))
    }
  })
})

describe('DimensionPreview circle diameter style', () => {
  // Centre (0, 0), radius 5: the radial render spans (-5, 0)..(5, 0); an axis
  // diameter renders linearly, as geometryMapping does.
  function renderCircle(cursor: [number, number]) {
    spies.resolveDimension.mockReturnValue({ constraintKind: 'diameter' })
    spies.dimensionTargets.mockReturnValue(['entity:S1:C1'])
    spies.computeConstraintRender.mockImplementation((c: { linear_axis?: string }) => (c.linear_axis
      ? { kind: 'dim_linear', dimKind: 'diameter', p1: [-5, 0], p2: [5, 0], normal: [0, 1], value: 10 }
      : { kind: 'dim_diameter', p1: [-5, 0], p2: [5, 0], value: 10 }))
    useEditorState.setState({
      dimensionCursorWorld: cursor,
    })
    renderPreview().unmount()
    return spies.computeConstraintRender.mock.calls.at(-1)![0] as { kind: string, linear_axis?: string }
  }

  it('above the box previews a horizontal linear diameter', () => {
    expect(renderCircle([0, 9])).toMatchObject({ kind: 'diameter', linear_axis: 'x' })
    expect(spies.linear).toHaveBeenCalled()
  })

  it('beside the box previews a vertical linear diameter', () => {
    expect(renderCircle([9, 0])).toMatchObject({ kind: 'diameter', linear_axis: 'y' })
  })

  it('a corner previews the radial diameter', () => {
    expect(renderCircle([9, 9]).linear_axis).toBeUndefined()
    expect(spies.diameter).toHaveBeenCalled()
  })
})

describe('DimensionPreview operand order', () => {
  it('measures a point-first line distance with the line first, as the click stores it', () => {
    const line = 'entity:S1:L1', corner = 'vertex:S1:L2:start'
    useEditorState.setState({
      dimensionPicks: [
        { isVertex: true, target: corner },
        { isVertex: false, target: line, entityKind: 'line' },
      ],
    })
    spies.resolveDimension.mockReturnValue({ constraintKind: 'line_distance' })
    spies.dimensionTargets.mockReturnValue([corner, line])
    renderPreview()

    expect(spies.computeNaturalDimensionValue.mock.calls.at(-1)![1]).toEqual([line, corner])
  })
})

describe('DimensionPreview origin threading', () => {
  it('reads the active sketch origin from the store for the ghost dimension', () => {
    // Geometry3D publishes the solve result's originLocal here while editing.
    // Both the measured value and the ghost render must see the same point the
    // commit path (finalizeDimensionPlacement) reads.
    useEditorState.setState({
    activeOriginLocal: [5, -2],
    dimensionPicks: [
        { isVertex: true, target: '@builtin_origin' },
        { isVertex: true, target: 'vertex:S1:PT:xy' },
      ],
    dimensionCursorWorld: null,
  })
    spies.resolveDimension.mockReturnValue({ constraintKind: 'point_distance' })
    spies.dimensionTargets.mockReturnValue(['@builtin_origin', 'vertex:S1:PT:xy'])
    spies.computeConstraintRender.mockReturnValue({ kind: 'dim_linear', p1: [5, -2], p2: [7, 1], normal: [0, 1], value: 3 })
    renderPreview()

    expect(spies.computeNaturalDimensionValue.mock.calls.at(-1)![4]).toEqual([5, -2])
    expect(spies.computeConstraintRender.mock.calls.at(-1)![2]).toEqual({ originLocal: [5, -2] })
  })
})
