import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { TILE_HIDE_DELAY_MS, TILE_SHOW_DELAY_MS } from '@/components/Geometry3D/tileReveal'
import type { Constraints, PartConstraint, Sketch } from '@/types/cad'

// The reveal rule in the real component: an ordinary joint is not mounted until
// the pointer rests on its geometry for 500 ms, problem tiles are always there,
// and a selection holds its joints without a hover. The store's hover fields are
// driven directly, which is exactly what the ID-buffer dispatcher writes.

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({}),
}))

vi.mock('@react-three/drei', () => ({
  Html: ({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) => (
    <div data-testid="html-wrapper" style={style}>{children}</div>
  ),
}))

vi.mock('@/utils/geometry/sketchHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/geometry/sketchHelpers')>()
  return {
    ...actual,
    getIconUrl: (kind: string) => (kind.startsWith('symbol_') ? `/icons/${kind}.svg` : undefined),
  }
})

vi.mock('@/components/Geometry3D/dimensions/Linear', () => ({
  LinearDimension: () => <div data-testid="linear-dim" />,
}))
vi.mock('@/components/Geometry3D/dimensions/Radial', () => ({
  RadiusDimension: () => <div data-testid="radius-dim" />,
  DiameterDimension: () => <div data-testid="diameter-dim" />,
}))
vi.mock('@/components/Geometry3D/dimensions/Angle', () => ({
  AngleDimension: () => <div data-testid="angle-dim" />,
}))

// The explicit render `entities` are the sources; an anchor proximity fallback
// would make every joint reachable from every other in a two-line sketch.
vi.mock('@/utils/geometry/drawGeometry', () => ({
  findEntitiesAtPoint: () => [],
}))

import { ConstraintOverlays } from '@/components/Geometry3D/Constraints'

const sketch: Sketch = {
  l1: { kind: 'lineSegment', start: [0, 0], end: [10, 0] } as Sketch[string],
  l2: { kind: 'lineSegment', start: [10, 0], end: [10, 10] } as Sketch[string],
}

const twoJoints: Constraints = {
  c_a: { render: { kind: 'symbol_coincident', at: [10, 0], entities: ['l1'] }, residual: 0 } as Constraints[string],
  c_b: { render: { kind: 'symbol_parallel', at: [30, 30], entities: ['l2'] }, residual: 0 } as Constraints[string],
}

function renderOverlays(
  constraints: Constraints,
  props: {
    geometryStale?: boolean
    dropped?: { id: string; kind: string; reason: string }[]
    authored?: PartConstraint[]
  } = {},
) {
  return render(
    <ConstraintOverlays
      constraints={constraints}
      sketch={sketch}
      extent={10}
      featureId="S1"
      planeTransform={{ rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] }}
      geometryStale={props.geometryStale}
      droppedConstraints={props.dropped}
      authoredConstraints={props.authored}
    />,
  )
}

function advance(ms: number): void {
  act(() => { vi.advanceTimersByTime(ms) })
}

function handles(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[data-oversolved-handle]')]
    .map(el => el.getAttribute('data-oversolved-handle') ?? '')
}

function hand(container: HTMLElement, handle: string): HTMLElement {
  const el = container.querySelector(`[data-oversolved-handle="${handle}"]`)
  if (el === null) throw new Error(`no tile ${handle}`)
  return el as HTMLElement
}

function hoverEntity(entityId: string): void {
  act(() => { useEditorState.setState({ hoveredSelectionId: `entity:S1:${entityId}`, hoveredVertexId: null }) })
}

beforeEach(() => {
  vi.useFakeTimers()
  useEditorState.setState({
    normalSelection: new Set(),
    hoveredSelectionId: null,
    hoveredVertexId: null,
    hoveredVertexPosition: null,
    hoveredConstraintEntityIds: new Set(),
    drag: null,
  })
  useSketchUiStore.setState({ showConstraintTiles: true })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ordinary tiles wait for a hover', () => {
  it('mounts no ordinary tile with nothing hovered', () => {
    const { container } = renderOverlays(twoJoints)
    expect(handles(container)).toEqual([])
  })

  it('reveals only the hovered entity joint, 500 ms after the hover starts', () => {
    const { container } = renderOverlays(twoJoints)
    hoverEntity('l1')

    advance(TILE_SHOW_DELAY_MS - 1)
    expect(handles(container)).toEqual([])

    advance(1)
    expect(handles(container)).toEqual(['constraint:S1:c_a'])
    // The unrelated joint is on its own clock and stays hidden.
    expect(handles(container)).not.toContain('constraint:S1:c_b')
  })

  it('keeps the joint while the hover rests and hides it 3000 ms after it lets go', () => {
    const { container } = renderOverlays(twoJoints)
    hoverEntity('l1')
    advance(TILE_SHOW_DELAY_MS)
    advance(60_000)
    expect(handles(container)).toEqual(['constraint:S1:c_a'])

    act(() => { useEditorState.setState({ hoveredSelectionId: null }) })
    advance(TILE_HIDE_DELAY_MS - 1)
    expect(handles(container)).toEqual(['constraint:S1:c_a'])
    advance(1)
    expect(handles(container)).toEqual([])
  })

  it('reveals the joint of a hovered vertex as well', () => {
    const constraints: Constraints = {
      c_fixed: { render: { kind: 'symbol_fixed', entity: 'l1', point: 'start' }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    act(() => {
      useEditorState.setState({
        hoveredSelectionId: null,
        hoveredVertexId: 'vertex:S1:l1:start',
        hoveredVertexPosition: [0, 0],
      })
    })
    advance(TILE_SHOW_DELAY_MS)
    expect(handles(container)).toEqual(['constraint:S1:c_fixed'])
  })

  it('holds the joint while the pointer rests on a tile, even after the canvas hover lets go', () => {
    const { container } = renderOverlays(twoJoints)
    hoverEntity('l1')
    advance(TILE_SHOW_DELAY_MS)

    const tile = hand(container, 'constraint:S1:c_a')
    act(() => { fireEvent.mouseEnter(tile) })
    // Moving from the line onto the grid clears the canvas hover; the tile must
    // not start a countdown under the pointer.
    act(() => { useEditorState.setState({ hoveredSelectionId: null }) })
    advance(60_000)
    expect(handles(container)).toEqual(['constraint:S1:c_a'])

    act(() => { fireEvent.mouseLeave(tile) })
    advance(TILE_HIDE_DELAY_MS - 1)
    expect(handles(container)).toEqual(['constraint:S1:c_a'])
    advance(1)
    expect(handles(container)).toEqual([])
  })
})

describe('problem tiles are always visible', () => {
  const problems: Constraints = {
    c_culprit: { render: { kind: 'symbol_horizontal', at: [10, 0], entities: ['l1'] }, residual: 1, culprit: true } as Constraints[string],
    c_extreme: { render: { kind: 'symbol_radius', at: [20, 0], entities: ['l1'] }, residual: 0, at_extreme: true } as Constraints[string],
    c_redundant: { render: { kind: 'symbol_vertical', at: [30, 0], entities: ['l1'] }, residual: 0, superfluous: true } as Constraints[string],
  }

  it('shows culprit, at-extreme and superfluous tiles with nothing hovered', () => {
    const { container } = renderOverlays(problems)
    expect(handles(container).sort()).toEqual([
      'constraint:S1:c_culprit', 'constraint:S1:c_extreme', 'constraint:S1:c_redundant',
    ])
  })

  it('shows the whole joint beside an exempt tile, including its ordinary driver', () => {
    const constraints: Constraints = {
      ...problems,
      c_driver: { render: { kind: 'symbol_coincident', at: [30, 0], entities: ['l1'] }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    // The redundant twin and its driver share one anchor, so the driver is
    // mounted with it even though nothing is hovered.
    expect(handles(container)).toContain('constraint:S1:c_driver')
  })

  it('shows a dropped constraint tile with nothing hovered and nothing selected', () => {
    const { container } = renderOverlays({}, {
      dropped: [{ id: 'c_dead', kind: 'coincident', reason: 'stale reference' }],
      authored: [{ id: 'c_dead', kind: 'coincident', a: '$l1start', b: '@sk2/x' }] as unknown as PartConstraint[],
    })
    expect(handles(container)).toEqual(['constraint:S1:c_dead'])
  })
})

describe('a selection holds its joints', () => {
  it('keeps a selected constraint joint past 3000 ms and follows the clock once deselected', () => {
    const { container } = renderOverlays(twoJoints)
    act(() => { useEditorState.setState({ normalSelection: new Set(['constraint:S1:c_a']) }) })
    expect(handles(container)).toEqual(['constraint:S1:c_a'])

    advance(TILE_HIDE_DELAY_MS + 1000)
    expect(handles(container)).toEqual(['constraint:S1:c_a'])

    act(() => { useEditorState.setState({ normalSelection: new Set() }) })
    advance(TILE_HIDE_DELAY_MS - 1)
    expect(handles(container)).toEqual(['constraint:S1:c_a'])
    advance(1)
    expect(handles(container)).toEqual([])
  })

  it('shows the joints of selected sketch entities with nothing hovered (the touch path)', () => {
    const { container } = renderOverlays(twoJoints)
    act(() => { useEditorState.setState({ normalSelection: new Set(['entity:S1:l2']) }) })
    expect(handles(container)).toEqual(['constraint:S1:c_b'])
  })

  it('shows the joint of a selected vertex', () => {
    const constraints: Constraints = {
      c_fixed: { render: { kind: 'symbol_fixed', entity: 'l1', point: 'start' }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    act(() => { useEditorState.setState({ normalSelection: new Set(['vertex:S1:l1:start']) }) })
    expect(handles(container)).toEqual(['constraint:S1:c_fixed'])
  })
})

describe('the toggle and stale geometry', () => {
  it('hides ordinary tiles even while hovered, and keeps the exempt ones', () => {
    useSketchUiStore.setState({ showConstraintTiles: false })
    const constraints: Constraints = {
      ...twoJoints,
      c_culprit: { render: { kind: 'symbol_horizontal', at: [50, 50], entities: ['l1'] }, residual: 1, culprit: true } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    hoverEntity('l1')
    advance(TILE_SHOW_DELAY_MS)
    expect(handles(container)).toEqual(['constraint:S1:c_culprit'])
  })

  it('hides everything while the geometry is stale and leaves no clock pending', () => {
    const live = renderOverlays(twoJoints)
    hoverEntity('l1')
    advance(TILE_SHOW_DELAY_MS)
    expect(handles(live.container)).toEqual(['constraint:S1:c_a'])

    // A drag makes the overlay stale: every tile goes, and the show clock is
    // reset rather than left pending behind the hidden overlay.
    live.rerender(
      <ConstraintOverlays
        constraints={twoJoints}
        sketch={sketch}
        extent={10}
        featureId="S1"
        geometryStale
      />,
    )
    expect(handles(live.container)).toEqual([])

    act(() => { useEditorState.setState({ hoveredSelectionId: null }) })
    live.rerender(
      <ConstraintOverlays
        constraints={twoJoints}
        sketch={sketch}
        extent={10}
        featureId="S1"
      />,
    )
    advance(10_000)
    expect(handles(live.container)).toEqual([])
  })
})

describe('tile accessibility and handle', () => {
  it('names each revealed tile by role, aria-label and a stable constraint handle', () => {
    const { container } = renderOverlays(twoJoints)
    hoverEntity('l1')
    advance(TILE_SHOW_DELAY_MS)

    const tile = container.querySelector('[data-oversolved-handle="constraint:S1:c_a"]') as HTMLElement
    expect(tile).not.toBeNull()
    expect(tile.getAttribute('role')).toBe('button')
    expect(tile.getAttribute('aria-label')).toBe(tile.getAttribute('title'))
    expect(tile.getAttribute('aria-label')).toBe('Coincident')
  })
})
