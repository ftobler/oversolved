import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, fireEvent } from '@testing-library/react'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { COLOR_CONSTRAINT_AT_EXTREME, COLOR_ERROR, COLOR_ERROR_DEEP } from '@/components/Geometry3D/constants'
import { TILE_SHOW_DELAY_MS } from '@/components/Geometry3D/tileReveal'
import type { Sketch, Constraints } from '@/types/cad'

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
    getIconUrl: (kind: string) => {
      if (kind.startsWith('symbol_')) return '/icons/' + kind + '.svg'
      return undefined
    },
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

vi.mock('@/utils/geometry/drawGeometry', () => ({
  findEntitiesAtPoint: () => ['entity1'],
}))

import { ConstraintOverlays } from '@/components/Geometry3D/Constraints'
import { useEditorState } from '@/hooks/useEditorState'
import { computeConstraintRender } from '@/utils/geometry/geometryMapping'
import type { PartConstraint } from '@/types/cad'
import { LINE_DISTANCE_SHAPE_REASON } from '@/utils/constraintOperands'

beforeEach(() => {
  // Tiles now appear only on hover. Every test that is not about the clock
  // rests the pointer on the one entity the mocked findEntitiesAtPoint reports
  // and lets the 500 ms show delay elapse; the clock itself is covered by
  // Constraints.reveal.test.tsx and tileReveal.test.ts.
  vi.useFakeTimers()
  useEditorState.setState({
    drag: null,
    hoveredConstraintEntityIds: new Set(),
    hoveredSelectionId: 'entity:feat1:entity1',
    hoveredVertexId: null,
    hoveredVertexPosition: null,
  })
  useSketchUiStore.setState({
    showConstraintTiles: true,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

// Runs the reveal clock to the first show for the joints the default hover
// reveals.
function revealTiles(): void {
  act(() => { vi.advanceTimersByTime(TILE_SHOW_DELAY_MS) })
}

const mockSketch: Sketch = {
  line1: { start: [0, 0], end: [10, 0] } as Sketch[string],
}

const mockConstraints: Constraints = {
  c1: { render: { kind: 'symbol_horizontal', at: [5, 0] }, residual: 0 } as Constraints[string],
  c2: { render: { kind: 'symbol_vertical', at: [5, 0] }, residual: 0 } as Constraints[string],
}

function renderOverlays(
  constraints: Constraints = mockConstraints,
  geometryStale = false,
  authoredConstraints: PartConstraint[] = [],
) {
  const view = render(
    <ConstraintOverlays
      constraints={constraints}
      sketch={mockSketch}
      extent={10}
      featureId="feat1"
      planeTransform={{ rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] }}
      geometryStale={geometryStale}
      authoredConstraints={authoredConstraints}
    />
  )
  revealTiles()
  return view
}

describe('ConstraintTile user-select', () => {
  it('ConstraintOverlays renders symbol tiles when showConstraintTiles is true', () => {
    useSketchUiStore.setState({
      showConstraintTiles: true,
    })
    const { container } = renderOverlays()
    const imgs = container.querySelectorAll('.icon')
    expect(imgs.length).toBeGreaterThan(0)
  })

  it('ConstraintOverlays hides symbol tiles when showConstraintTiles is false', () => {
    useSketchUiStore.setState({
      showConstraintTiles: false,
    })
    const { container } = renderOverlays()
    const imgs = container.querySelectorAll('.icon')
    expect(imgs.length).toBe(0)
  })

  it('renders dimension overlays regardless of showConstraintTiles', () => {
    useSketchUiStore.setState({
      showConstraintTiles: false,
    })
    const dimConstraints: Constraints = {
      d1: { render: { kind: 'dim_linear', p1: [0, 0], p2: [10, 0], normal: [0, 1], value: 10 }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(dimConstraints)
    const dims = container.querySelectorAll('[data-testid="linear-dim"]')
    expect(dims.length).toBeGreaterThan(0)
  })

  it('renders icon tiles with correct style containing user-select none', () => {
    useSketchUiStore.setState({
      showConstraintTiles: true,
    })
    const { container } = renderOverlays()
    const imgs = container.querySelectorAll('.icon')
    expect(imgs.length).toBeGreaterThan(0)
    for (const img of Array.from(imgs)) {
      const parent = img.parentElement
      expect(parent).not.toBeNull()
      const style = parent!.getAttribute('style') ?? ''
      expect(style.toLowerCase()).toContain('user-select: none')
    }
  })
})

// An idle tile must not hide the geometry under it (the user aims at vertices
// behind tiles); only hover and selection paint a fill.
describe('ConstraintTile see-through background', () => {
  function tileStyle(container: HTMLElement): CSSStyleDeclaration {
    return container.querySelector('.icon')!.parentElement!.style
  }

  it('an idle tile has a transparent background', () => {
    useEditorState.setState({
      normalSelection: new Set(),
    })
    const { container } = renderOverlays()
    expect(tileStyle(container).background).toBe('transparent')
  })

  it('a superfluous tile is transparent and keeps its outline marker', () => {
    useEditorState.setState({
      normalSelection: new Set(),
    })
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_horizontal', at: [5, 0] }, residual: 0, superfluous: true } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    const style = tileStyle(container)
    expect(style.background).toBe('transparent')
    expect(style.outline).toContain('solid')
  })

  it('a culprit tile carries the deeper error red outline', () => {
    // On an unsatisfied solve every entity already paints red; the tile of a
    // constraint the solve blamed must stand out inside that, in the one
    // darker red the scene language reserves for culprits.
    useEditorState.setState({
      normalSelection: new Set(),
    })
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_horizontal', at: [5, 0] }, residual: 0.5, culprit: true } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    const style = tileStyle(container)
    expect(style.background).toBe('transparent')
    expect(style.outline).toContain(COLOR_ERROR_DEEP)
    expect(style.outline).not.toContain(COLOR_ERROR)
  })

  it('hovering a tile still paints a fill', () => {
    useEditorState.setState({
      normalSelection: new Set(),
    })
    const { container } = renderOverlays()
    fireEvent.mouseEnter(container.querySelector('.icon')!.parentElement!)
    expect(tileStyle(container).background).not.toBe('transparent')
  })

  it('paints the mutation token on hover, with its on-mutation glyph', () => {
    // The hover fill is the same --mutation pink the hovered constraint paints
    // its geometry, so the tile and the line it points at read as one colour.
    useEditorState.setState({ normalSelection: new Set() })
    const { container } = renderOverlays()
    const tile = container.querySelector('.icon')!.parentElement!
    fireEvent.mouseEnter(tile)
    expect(tile.style.background).toBe('var(--mutation)')
    expect(tile.querySelector('.icon')!.getAttribute('style')).toContain('var(--on-mutation)')
  })

  it('shows the selection fill, not the hover fill, when a hovered tile is selected', () => {
    useEditorState.setState({ normalSelection: new Set() })
    const { container } = renderOverlays()
    const tile = container.querySelector('.icon')!.parentElement!
    fireEvent.mouseEnter(tile)
    fireEvent.click(tile)
    expect(tile.style.background).not.toBe('var(--mutation)')
    expect(tile.style.background).not.toBe('transparent')
  })

  it('an at-extreme tile wins over the redundant look and carries the sentence', () => {
    // The symbol-tile branch is the badge for a constraint that rendered as a
    // glyph. Its hover text is the sentence, named the way the sketch warning
    // names it; the row is also redundant (REDUNDANT rides with AT_EXTREME), and
    // the at-extreme blue must take precedence over the dimmed amber.
    useEditorState.setState({
      normalSelection: new Set(),
    })
    const constraints: Constraints = {
      c1: {
        render: { kind: 'symbol_horizontal', at: [5, 0] },
        residual: 0, superfluous: true, at_extreme: true,
      } as Constraints[string],
    }
    const authored: PartConstraint[] = [
      { id: 'c1', kind: 'point_distance_x', a: '$line1start', b: '$line1end', value: 2 } as PartConstraint,
    ]
    const { container } = renderOverlays(constraints, false, authored)
    const style = tileStyle(container)
    expect(style.outline).toContain(COLOR_CONSTRAINT_AT_EXTREME)
    expect(style.outline).not.toContain('#b37400')
    const title = container.querySelector('.icon')!.parentElement!.getAttribute('title')
    expect(title).toContain('x distance 2 equals the radius of')
    expect(title).toContain('cannot hold the angle')
    expect(title).toContain('Make the line vertical')
  })
})

// A held row is flagged redundant by the same rank walk as an unheld one, but
// it is a choice that keeps a branch. It must not read as a non-driver: normal
// tile colour, a "holds configuration" name, no cleanup invitation.
describe('a held redundant tile', () => {
  const heldAuthored = [{ id: 'c1', kind: 'parallel', a: '$line1', b: '$line1', hold: true }] as PartConstraint[]

  it('reads (holds configuration) with no dimming outline', () => {
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_parallel', at: [5, 0] }, residual: 0, superfluous: true } as Constraints[string],
    }
    const { container } = renderOverlays(constraints, false, heldAuthored)
    const tile = container.querySelector('.icon')!.parentElement!
    expect(tile.title).toBe('Parallel (holds configuration)')
    expect(tile.style.outline).toBe('')
    // The redundant look tints the glyph warning amber; a held row keeps the grey.
    expect(tile.querySelector('.icon')!.getAttribute('style')).not.toContain('--warn')
  })

  it('keeps the redundant reading for an unheld row', () => {
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_parallel', at: [5, 0] }, residual: 0, superfluous: true } as Constraints[string],
    }
    const { container } = renderOverlays(constraints, false, [
      { id: 'c1', kind: 'parallel', a: '$line1', b: '$line1' } as PartConstraint,
    ])
    const tile = container.querySelector('.icon')!.parentElement!
    expect(tile.title).toBe('Parallel (redundant)')
    expect(tile.style.outline).toContain('solid')
  })

  it('understands a solve result that names the held row itself', () => {
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_parallel', at: [5, 0] }, residual: 0, held: true } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    expect(container.querySelector('.icon')!.parentElement!.title)
      .toBe('Parallel (holds configuration)')
  })
})

// Hovering a symbol tile highlights the geometry the constraint actually
// targets, which differs by constraint shape. These are the three branches the
// overlay derives before informing the store.
describe('ConstraintTile hover highlight targets', () => {
  function hoverFirstTile(container: HTMLElement) {
    const img = container.querySelector('.icon')!
    fireEvent.mouseEnter(img.parentElement!)
  }

  it('a vertex-targeted constraint highlights only that vertex', () => {
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_fixed', entity: 'line1', point: 'start' }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    hoverFirstTile(container)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set(['line1:start']))
  })

  it('a multi-entity constraint highlights every involved entity', () => {
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_parallel', entities: ['line1', 'line2'], at: [5, 0] }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    hoverFirstTile(container)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set(['line1', 'line2']))
  })

  it('a positional-only constraint falls back to entities at the anchor point', () => {
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_coincident', at: [5, 0] }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    hoverFirstTile(container)
    // findEntitiesAtPoint is mocked to return ['entity1'].
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set(['entity1']))
  })

  it('leaving the tile clears the constraint highlight', () => {
    const constraints: Constraints = {
      c1: { render: { kind: 'symbol_parallel', entities: ['line1', 'line2'], at: [5, 0] }, residual: 0 } as Constraints[string],
    }
    const { container } = renderOverlays(constraints)
    const tile = container.querySelector('.icon')!.parentElement!
    fireEvent.mouseEnter(tile)
    fireEvent.mouseLeave(tile)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set())
  })
})

// A constraint the solve could not use has no solved render, so it had no tile:
// the tree warned about an id the user could not find or delete from the canvas.
// It draws one red tile where its surviving local operand is, and Delete takes it
// through the ordinary constraint-selection path.
describe('a dropped constraint is a red, selectable tile', () => {
  const dropped = [{ id: 'c_dead', kind: 'coincident', reason: 'stale reference' }]
  const authored = [{
    id: 'c_dead', kind: 'coincident',
    a: '$line1start', b: '@sk1/otherSketchLine',
  }] as unknown as import('@/types/cad').PartConstraint[]

  it('renders at the local operand with the warning sentence and a red outline', () => {
    useSketchUiStore.setState({ showConstraintTiles: false })
    const { container } = render(
      <ConstraintOverlays
        constraints={{}}
        sketch={mockSketch}
        extent={10}
        featureId="feat1"
        droppedConstraints={dropped}
        authoredConstraints={authored}
      />
    )
    // One tile even though the user hid the ordinary symbols: this one is an
    // error marker, not decoration.
    const img = container.querySelector('.icon')
    expect(img).not.toBeNull()
    const tile = img!.parentElement!
    expect(tile.title).toBe(
      'coincident 1 names geometry it cannot use (stale reference) and was ignored.',
    )
    expect(tile.title).not.toContain('c_dead')
    expect(tile.style.outline).toContain(COLOR_ERROR_DEEP)
  })

  it('selects as the ordinary constraint id so Delete removes it', () => {
    useEditorState.setState({ normalSelection: new Set() })
    const { container } = render(
      <ConstraintOverlays
        constraints={{}}
        sketch={mockSketch}
        extent={10}
        featureId="feat1"
        droppedConstraints={dropped}
        authoredConstraints={authored}
      />
    )
    fireEvent.click(container.querySelector('.icon')!.parentElement!)
    expect(useSketchEditorStore.getState().normalSelection.has('constraint:feat1:c_dead')).toBe(true)
  })

  it('anchors at the sketch origin when no operand resolves any more', () => {
    useSketchUiStore.setState({ showConstraintTiles: true })
    const { container } = render(
      <ConstraintOverlays
        constraints={{}}
        sketch={{}}
        extent={10}
        featureId="feat1"
        droppedConstraints={dropped}
        authoredConstraints={[{
          id: 'c_dead', kind: 'coincident', a: '$gone1', b: '@sk1/other',
        }] as unknown as import('@/types/cad').PartConstraint[]}
      />
    )
    expect(container.querySelector('.icon')).not.toBeNull()
  })

  it('a dropped dimension tile lights every operand, as its label would', () => {
    const twoLines: Sketch = {
      l1: { start: [0, 0], end: [10, 0] } as Sketch[string],
      l2: { start: [0, 5], end: [10, 5] } as Sketch[string],
    }
    const { container } = render(
      <ConstraintOverlays
        constraints={{}}
        sketch={twoLines}
        extent={10}
        featureId="feat1"
        droppedConstraints={[{ id: 'd_dead', kind: 'line_distance', reason: 'stale reference' }]}
        authoredConstraints={[{ id: 'd_dead', kind: 'line_distance', a: '$l1', b: '$l2', value: 5 }]}
      />
    )
    fireEvent.mouseEnter(container.querySelector('.icon')!.parentElement!)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set(['l1', 'l2']))
  })

  it('a line distance without a whole line is one red tile at its point that Delete can take', () => {
    useEditorState.setState({ normalSelection: new Set() })
    const { container } = render(
      <ConstraintOverlays
        constraints={{}}
        sketch={{
          l1: { start: [0, 0], end: [10, 0] } as Sketch[string],
          c1: { center: [13, 4], radius: 2 } as Sketch[string],
        }}
        extent={10}
        featureId="feat1"
        droppedConstraints={[{ id: 'd_old', kind: 'line_distance', reason: LINE_DISTANCE_SHAPE_REASON }]}
        authoredConstraints={[{ id: 'd_old', kind: 'line_distance', a: '$l1end', b: '$c1', value: 5 }]}
      />
    )
    expect(container.querySelectorAll('.icon')).toHaveLength(1)
    const tile = container.querySelector('.icon')!.parentElement!
    expect(tile.style.outline).toContain(COLOR_ERROR_DEEP)
    expect(tile.title).toBe(
      'line distance 1 names geometry it cannot use '
      + '(line distance needs a whole line; use a point distance instead) and was ignored.',
    )
    fireEvent.click(tile)
    expect(useSketchEditorStore.getState().normalSelection.has('constraint:feat1:d_old')).toBe(true)
  })

  it('draws no tile for a dropped id the document no longer holds', () => {
    const { container } = render(
      <ConstraintOverlays
        constraints={{}}
        sketch={mockSketch}
        extent={10}
        featureId="feat1"
        droppedConstraints={dropped}
        authoredConstraints={[]}
      />
    )
    expect(container.querySelector('.icon')).toBeNull()
  })
})

describe('a projection whose source is gone', () => {
  const broken = [{
    constraint: { id: 'p_gone', kind: 'projection', source: '?face' } as import('@/types/cad').PartConstraint,
    entityIds: ['m_missing', 'm1'],
    message: 'Projection 3: source is gone. The geometry stays where it was.',
  }]
  const outline: Sketch = { m1: { start: [0, 0], end: [10, 0] } as Sketch[string] }

  it('has a red tile with the reason, even with the ordinary symbols hidden', () => {
    useSketchUiStore.setState({ showConstraintTiles: false })
    const onMenu = vi.fn()
    const { container } = render(
      <ConstraintOverlays
        constraints={{}} sketch={outline} extent={10} featureId="feat1"
        brokenProjections={broken} onSelectionContextMenu={onMenu}
      />
    )
    const tile = container.querySelector('.icon')!.parentElement!
    expect(tile.title).toBe(broken[0].message)
    expect(tile.style.outline).toContain(COLOR_ERROR_DEEP)
    // The right-click is where Break link and Convert to fixed are offered.
    fireEvent.contextMenu(tile)
    expect(onMenu).toHaveBeenCalledWith('constraint:feat1:p_gone', expect.anything())
    useSketchUiStore.setState({ showConstraintTiles: true })
  })

  it('sits beside an ordinary tile at the same place, not on top of it', () => {
    // The middle of the outline's line, where a horizontal's tile sits too.
    const constraints: Constraints = {
      c_h: { residual: 0, render: { kind: 'symbol_horizontal', entity: 'm1', at: [5, 0] } } as Constraints[string],
    }
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints} sketch={outline} extent={10} featureId="feat1" brokenProjections={broken}
      />
    )
    const tiles = [...container.querySelectorAll('.icon')].map(icon => icon.parentElement!)
    expect(tiles).toHaveLength(2)
    expect(tiles[0].parentElement).toBe(tiles[1].parentElement)
    expect(tiles[1].title).toBe(broken[0].message)
  })

  it('has none when nothing of it is drawn', () => {
    const { container } = render(
      <ConstraintOverlays constraints={{}} sketch={{}} extent={10} featureId="feat1" brokenProjections={broken} />
    )
    expect(container.querySelector('.icon')).toBeNull()
  })
})

describe('ConstraintTile group', () => {
  const twoLineSketch: Sketch = {
    l1: { start: [0, 0], end: [10, 0] } as Sketch[string],
    l2: { start: [0, 2], end: [10, 2] } as Sketch[string],
  }

  function groupRender() {
    const constraint: PartConstraint = { id: 'g1', kind: 'group', refs: ['$l1', '$l2'] }
    return computeConstraintRender(constraint, twoLineSketch)
  }

  it('renders one tile per group at the anchor and names the member count', () => {
    const constraints: Constraints = {
      g1: { render: groupRender(), residual: 0 } as Constraints[string],
    }
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={twoLineSketch}
        extent={10}
        featureId="feat1"
      />,
    )
    revealTiles()
    const imgs = container.querySelectorAll('.icon')
    expect(imgs).toHaveLength(1)
    // The anchor is the first member (l1), and the tile names the set size.
    expect(imgs[0].parentElement!.title).toBe('Group (2 entities)')
    expect((constraints.g1.render as { at: [number, number] }).at).toEqual([0, 0])
  })

  it('hovering the group tile highlights every member', () => {
    const constraints: Constraints = {
      g1: { render: groupRender(), residual: 0 } as Constraints[string],
    }
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={twoLineSketch}
        extent={10}
        featureId="feat1"
      />,
    )
    revealTiles()
    fireEvent.mouseEnter(container.querySelector('.icon')!.parentElement!)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set(['l1', 'l2']))
  })

  it('names both counts and highlights a point member marker', () => {
    const constraint: PartConstraint = { id: 'g1', kind: 'group', refs: ['$l1start', '$l2'] }
    const constraints: Constraints = {
      g1: { render: computeConstraintRender(constraint, twoLineSketch), residual: 0 } as Constraints[string],
    }
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={twoLineSketch}
        extent={10}
        featureId="feat1"
      />,
    )
    revealTiles()
    expect(container.querySelector('.icon')!.parentElement!.title).toBe('Group (1 entity, 1 point)')
    fireEvent.mouseEnter(container.querySelector('.icon')!.parentElement!)
    // The held endpoint is a vertex marker, not its whole line.
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set(['l1:start', 'l2']))
  })

  it('counts an entity id containing a colon as a whole member', () => {
    const sketch: Sketch = {
      'l:1': { start: [0, 0], end: [10, 0] } as Sketch[string],
      l2: { start: [0, 2], end: [10, 2] } as Sketch[string],
    }
    const constraint: PartConstraint = { id: 'g1', kind: 'group', refs: ['$l:1', '$l2start'] }
    const constraints: Constraints = {
      g1: { render: computeConstraintRender(constraint, sketch), residual: 0 } as Constraints[string],
    }
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={sketch}
        extent={10}
        featureId="feat1"
      />,
    )
    revealTiles()
    expect(container.querySelector('.icon')!.parentElement!.title).toBe('Group (1 entity, 1 point)')
  })
})

// Two constraints at one vertex used to land in two Html anchors at the same
// world position, because the anchors were grouped per render.entity. The upper
// tile hid the lower one, and the amber redundancy outline of the redundant
// row underneath showed through the see-through idle tile on top: the user read
// the needed constraint as the redundant one and picked the wrong id to delete.
describe('tiles sharing a position share one anchor', () => {
  const cornerSketch: Sketch = {
    L1: { kind: 'lineSegment', start: [0, 0], end: [10, 0] } as Sketch[string],
    L2: { kind: 'lineSegment', start: [10, 0], end: [10, 10] } as Sketch[string],
  }

  function anchors(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll('[data-testid="html-wrapper"]'))
  }

  function tilesIn(anchor: HTMLElement): HTMLElement[] {
    return Array.from(anchor.querySelectorAll('.icon')).map(img => img.parentElement!)
  }

  function gridOf(anchor: HTMLElement): HTMLElement {
    return anchor.firstElementChild as HTMLElement
  }

  function symbol(kind: string, entity: string, at: [number, number] = [10, 0], superfluous = false): Constraints[string] {
    return { render: { kind, entity, at }, residual: 0, ...(superfluous ? { superfluous: true } : {}) } as Constraints[string]
  }

  function renderAt(constraints: Constraints) {
    const view = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={cornerSketch}
        extent={10}
        featureId="feat1"
      />,
    )
    revealTiles()
    return view
  }

  it('pours two coincidents at one vertex into one anchor, outlining only the redundant one', () => {
    const constraints: Constraints = {
      c_driver: symbol('symbol_coincident', 'L1'),
      c_twin: symbol('symbol_coincident', 'L2', [10, 0], true),
    }
    const { container } = renderAt(constraints)
    const wraps = anchors(container)
    expect(wraps).toHaveLength(1)
    const tiles = tilesIn(wraps[0])
    expect(tiles).toHaveLength(2)
    expect(tiles.map(t => t.title)).toEqual(['Coincident', 'Coincident (redundant)'])
    expect(tiles[0].style.outline).toBe('')
    expect(tiles[1].style.outline).toContain('solid')
  })

  it('keeps each stacked tile reachable on its own', () => {
    useEditorState.setState({ normalSelection: new Set() })
    const constraints: Constraints = {
      c_driver: symbol('symbol_coincident', 'L1'),
      c_twin: symbol('symbol_coincident', 'L2', [10, 0], true),
    }
    const { container } = renderAt(constraints)
    const tiles = tilesIn(anchors(container)[0])
    fireEvent.click(tiles[0])
    expect(useSketchEditorStore.getState().normalSelection.has('constraint:feat1:c_driver')).toBe(true)
    fireEvent.click(tiles[1])
    expect(useSketchEditorStore.getState().normalSelection.has('constraint:feat1:c_twin')).toBe(true)
  })

  it('lays three constraints at one corner in one authored-order row', () => {
    const constraints: Constraints = {
      c_a: symbol('symbol_coincident', 'L1'),
      c_b: symbol('symbol_tangent', 'L2'),
      c_c: symbol('symbol_normal', 'L1'),
    }
    const { container } = renderAt(constraints)
    const wraps = anchors(container)
    expect(wraps).toHaveLength(1)
    const tiles = tilesIn(wraps[0])
    expect(tiles).toHaveLength(3)
    // Authored (map) order, so the later tile never hides the earlier one.
    expect(tiles.map(t => t.title)).toEqual(['Coincident', 'Tangent', 'Normal'])
    expect(gridOf(wraps[0]).style.gridTemplateColumns).toBe('repeat(3, 22px)')
  })

  it('wraps five constraints at one corner into a 3 + 2 grid', () => {
    const constraints: Constraints = {}
    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5']) {
      constraints[id] = symbol('symbol_coincident', 'L1')
    }
    const { container } = renderAt(constraints)
    const wraps = anchors(container)
    expect(wraps).toHaveLength(1)
    expect(tilesIn(wraps[0])).toHaveLength(5)
    // Three columns is the cap; the fourth and fifth tiles take a second row.
    expect(gridOf(wraps[0]).style.gridTemplateColumns).toBe('repeat(3, 22px)')
  })

  it('still gives distinct positions distinct anchors', () => {
    const constraints: Constraints = {
      c_corner: symbol('symbol_coincident', 'L2', [10, 0]),
      c_other: symbol('symbol_coincident', 'L1', [0, 0]),
    }
    const { container } = renderAt(constraints)
    const wraps = anchors(container)
    expect(wraps).toHaveLength(2)
    expect(wraps.map(w => tilesIn(w).length)).toEqual([1, 1])
  })
})

describe('ConstraintTile click selection and unmount cleanup', () => {
  it('clicking a tile selects its composite constraint id', () => {
    useEditorState.setState({
      normalSelection: new Set(),
    })
    const { container } = renderOverlays()
    fireEvent.click(container.querySelector('.icon')!.parentElement!)
    expect(useSketchEditorStore.getState().normalSelection.has('constraint:feat1:c1')).toBe(true)
  })

  it('unmounting a hovered tile clears the constraint highlight', () => {
    const { container, unmount } = renderOverlays()
    const tile = container.querySelector('.icon')!.parentElement!
    fireEvent.mouseEnter(tile)
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds.size).toBeGreaterThan(0)
    unmount()
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(new Set())
  })
})

// Every overlay here is derived from the last cold solve: a dimension's
// extension lines, arrows and arc are baked into its render block, and a tile's
// anchor is baked into its `at`. While the drag preview (or the held preview
// after release) shows geometry the solve has not caught up with, those blocks
// describe the pre-drag sketch, so the whole set hides with the area fill.
describe('solve-derived overlays hide while the geometry is stale', () => {
  const dimsAndSymbols: Constraints = {
    c1: { render: { kind: 'symbol_horizontal', at: [5, 0] }, residual: 0 } as Constraints[string],
    d1: { render: { kind: 'dim_linear', p1: [0, 0], p2: [10, 0], normal: [0, 1], value: 10 }, residual: 0 } as Constraints[string],
    d2: { render: { kind: 'dim_angle', p1: [0, 0], p2: [10, 0], p3: [0, 0], p4: [0, 10], value: 90 }, residual: 0 } as Constraints[string],
  }

  it('renders the dimensions and symbol tiles when the geometry is live', () => {
    const { container } = renderOverlays(dimsAndSymbols, false)
    expect(container.querySelectorAll('[data-testid="linear-dim"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-testid="angle-dim"]')).toHaveLength(1)
    expect(container.querySelectorAll('.icon')).toHaveLength(1)
  })

  it('hides the dimensions and symbol tiles while the geometry is stale', () => {
    const { container } = renderOverlays(dimsAndSymbols, true)
    expect(container.querySelectorAll('[data-testid="linear-dim"]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-testid="angle-dim"]')).toHaveLength(0)
    expect(container.querySelectorAll('.icon')).toHaveLength(0)
  })

  it('hides a dropped-constraint error tile while the geometry is stale', () => {
    // The red tile is anchored on an operand position read from the same stale
    // geometry, so it would float detached exactly like a dimension.
    const { container } = render(
      <ConstraintOverlays
        constraints={{}}
        sketch={mockSketch}
        extent={10}
        featureId="feat1"
        droppedConstraints={[{ id: 'c_dead', kind: 'coincident', reason: 'stale reference' }]}
        authoredConstraints={[{ id: 'c_dead', kind: 'coincident', a: '$line1start', b: '@sk1/other' }] as unknown as PartConstraint[]}
        geometryStale
      />,
    )
    expect(container.querySelector('.icon')).toBeNull()
  })
})
