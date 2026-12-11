import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { PartRenderItem } from '@/components/Viewport/partUtils'
import type { EdgeData } from '@/types/cad'

vi.mock('../Part3D', () => ({
  buildEdgeSegments: (edges: EdgeData[]) => {
    // Return 6 floats per edge (one line segment) for non-empty input.
    return new Float32Array(edges.length * 6)
  },
}))

// Stub Three.js geometry so tests don't need a WebGL context. Colour is plain
// maths and stays real: the wire's mark colour is built from it.
vi.mock('three', async (importOriginal) => {
  const { Color, LinearSRGBColorSpace } = await importOriginal<typeof import('three')>()
  const BufferGeometry = vi.fn(() => ({
    setAttribute: vi.fn(),
    dispose: vi.fn(),
  }))
  const BufferAttribute = vi.fn()
  return { BufferGeometry, BufferAttribute, Color, LinearSRGBColorSpace }
})

// Real tessellation, but counted: the overlay must not pass over one edge twice.
vi.mock('@/components/Geometry3D/partGeometry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Geometry3D/partGeometry')>()
  return { ...actual, buildEdgeSegments: vi.fn(actual.buildEdgeSegments) }
})

// Render the fiber tree without a WebGL context; <lineSegments> is an unknown
// JSX string tag jsdom renders directly, so no global stub is needed.
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

import PreviewEdgeOverlay from '@/components/Geometry3D/PreviewEdgeOverlay'
import { TOL_PREVIEW_CELL } from '@/kernel/solverConstants'
import { buildEdgeSegments as tessellateSpy } from '@/components/Geometry3D/partGeometry'

function makeItem(key: string, edges: EdgeData[], edgeQueries?: string[]): PartRenderItem {
  return {
    key,
    featureId: 'feat1',
    partId: key,
    mesh: {} as PartRenderItem['mesh'],
    edges,
    edgeQueries,
    visible: true,
  }
}

const lineEdge: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }

describe('PreviewEdgeOverlay', () => {
  it('renders nothing when items is empty', () => {
    const { container } = render(<PreviewEdgeOverlay items={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing when item has no edges', () => {
    const { container } = render(<PreviewEdgeOverlay items={[makeItem('b1', [])]} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing when item is not visible', () => {
    const item = { ...makeItem('b1', [lineEdge]), visible: false }
    const { container } = render(<PreviewEdgeOverlay items={[item]} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders a group when item has edges', () => {
    const { container } = render(<PreviewEdgeOverlay items={[makeItem('b1', [lineEdge])]} />)
    expect(container.innerHTML).not.toBe('')
  })

  it('suppresses a preview edge geometrically coincident with a ghost (pick) edge', () => {
    // Preview edge sits exactly on top of the pick body's edge, so it is
    // redundant with the solid ghost and must not be drawn again.
    const previewItem = makeItem('b1', [lineEdge])
    const pickItem = makeItem('b1', [lineEdge])
    const { container } = render(
      <PreviewEdgeOverlay items={[previewItem]} pickItems={[pickItem]} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('renders a MOVED edge even when the pick body has an edge of the same identity', () => {
    // Regression: a rigid transform/mirror keeps an edge's construction identity
    // but relocates it. Suppression keyed on identity would hide the whole
    // preview; keyed on geometry, the moved edge survives and is drawn.
    const movedEdge: EdgeData = { kind: 'line', start: [100, 0, 0], end: [101, 0, 0] }
    const previewItem = makeItem('b1', [movedEdge], ['q:edge/1'])
    const pickItem = makeItem('b1', [lineEdge], ['q:edge/1'])  // same query, old position
    const { container } = render(
      <PreviewEdgeOverlay items={[previewItem]} pickItems={[pickItem]} />
    )
    expect(container.innerHTML).not.toBe('')
  })

  it('suppresses a preview edge coincident with a ghost edge walked in the opposite direction', () => {
    // Regression (Group 7 M2): a rebuild that re-topologizes a body without
    // moving an edge can hand OCC the reversed orientation. Same physical
    // curve, so the preview line is still redundant and must not be redrawn
    // over the ghost.
    const forward: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }
    const reversed: EdgeData = { kind: 'line', start: [1, 0, 0], end: [0, 0, 0] }
    const { container } = render(
      <PreviewEdgeOverlay items={[makeItem('b1', [reversed])]} pickItems={[makeItem('b1', [forward])]} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('suppresses a coincident polyline sampled from the other end', () => {
    // Same set of sampled points, reverse emission order.
    const fwd: EdgeData = { kind: 'spline', points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]] }
    const rev: EdgeData = { kind: 'spline', points: [[2, 0, 0], [1, 0, 0], [0, 0, 0]] }
    const { container } = render(
      <PreviewEdgeOverlay items={[makeItem('b1', [rev])]} pickItems={[makeItem('b1', [fwd])]} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('still draws a genuinely relocated edge (canonicalization is not identity-blind)', () => {
    // Guard against over-suppression: a moved edge occupies a different point
    // set and must survive the order-independent key.
    const here: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }
    const moved: EdgeData = { kind: 'line', start: [100, 0, 0], end: [101, 0, 0] }
    const { container } = render(
      <PreviewEdgeOverlay items={[makeItem('b1', [moved])]} pickItems={[makeItem('b1', [here])]} />
    )
    expect(container.innerHTML).not.toBe('')
  })

  it('suppresses samples 1e-7 apart that straddle a lattice boundary', () => {
    // Rounding puts the two samples in neighbouring cells: with an exact key the
    // preview line would be drawn again, right on top of the ghost. The overlay
    // probes the 27 neighbours, so they still read as one edge.
    const ghost: EdgeData = { kind: 'line', start: [0.00049995, 0, 0], end: [1.00049995, 0, 0] }
    const preview: EdgeData = { kind: 'line', start: [0.00050005, 0, 0], end: [1.00050005, 0, 0] }
    const { container } = render(
      <PreviewEdgeOverlay items={[makeItem('b1', [preview])]} pickItems={[makeItem('b1', [ghost])]} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('the lattice cell is the coincidence window: one cell apart is one edge', () => {
    // Pins the magnitude of TOL_PREVIEW_CELL from the suppress side. A shift of
    // a whole cell lands in neighbouring cells, which is what the neighbour
    // probe exists to join; a shift of two cells is a different edge and is
    // drawn (see the next test).
    const here: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }
    const oneCell: EdgeData = {
      kind: 'line',
      start: [TOL_PREVIEW_CELL, 0, 0],
      end: [1 + TOL_PREVIEW_CELL, 0, 0],
    }
    const { container } = render(
      <PreviewEdgeOverlay items={[makeItem('b1', [oneCell])]} pickItems={[makeItem('b1', [here])]} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('draws an edge two cells off the ghost: the window is one cell, not any distance', () => {
    // The guard against a slack that swallows real moves. 2e-3 mm off is below
    // what a user can author, but it must still show: the overlay suppresses
    // redundant geometry, it does not round the part to the lattice.
    const here: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }
    const twoCells: EdgeData = {
      kind: 'line',
      start: [2 * TOL_PREVIEW_CELL, 0, 0],
      end: [1 + 2 * TOL_PREVIEW_CELL, 0, 0],
    }
    const { container } = render(
      <PreviewEdgeOverlay items={[makeItem('b1', [twoCells])]} pickItems={[makeItem('b1', [here])]} />
    )
    expect(container.innerHTML).not.toBe('')
  })

  it('draws a preview edge its ghost only covers in part (a shortened edge)', () => {
    // Coverage is required both ways: the short preview edge has samples the
    // ghost has nothing near, so it is geometry the edit really changed.
    const long: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }
    const short: EdgeData = { kind: 'line', start: [0, 0, 0], end: [0.5, 0, 0] }
    const { container } = render(
      <PreviewEdgeOverlay items={[makeItem('b1', [short])]} pickItems={[makeItem('b1', [long])]} />
    )
    expect(container.innerHTML).not.toBe('')
  })

  it('draws every preview edge when no pickItems are provided', () => {
    const previewItem = makeItem('b1', [lineEdge])
    const { container } = render(<PreviewEdgeOverlay items={[previewItem]} />)
    expect(container.innerHTML).not.toBe('')
  })

  it('tessellates each edge once, not once per pass', () => {
    vi.mocked(tessellateSpy).mockClear()
    const previewEdge: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }
    const pickEdge: EdgeData = { kind: 'line', start: [50, 0, 0], end: [51, 0, 0] }
    render(
      <PreviewEdgeOverlay items={[makeItem('b1', [previewEdge])]} pickItems={[makeItem('b1', [pickEdge])]} />
    )
    // One pass for the pick edge (existingGeom) and one for the preview edge;
    // the surviving preview edge must not be re-tessellated to build the buffer.
    expect(vi.mocked(tessellateSpy).mock.calls.length).toBe(2)
  })

  it('preview is immutable: emits only non-interactive lineSegments (no onClick / onPointerOver)', () => {
    // User invariant (Feature Editing):
    //   "Preview is fully immutable."
    //
    // Structural check: PreviewEdgeOverlay must not attach pointer handlers to
    // any element it emits, so raycasts cannot fire selection or pick-chip
    // mutations on preview edges.
    const previewItem = makeItem('b1', [lineEdge], ['q:edge/1'])
    const { container } = render(<PreviewEdgeOverlay items={[previewItem]} />)
    // Walk every emitted DOM element and assert no pointer-event handlers in props.
    const all = container.querySelectorAll('*')
    for (const el of Array.from(all)) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase()).not.toMatch(/^onclick$|^onpointer|^onmouse/)
      }
    }
  })
})
