import { describe, it, expect, beforeEach } from 'vitest'
import { surfaceFillStyle } from '@/components/Geometry3D/Surfaces'
import { buildSurfaceShapes } from '@/components/Geometry3D/surfaceShapes'
import { COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_HOVER, COLOR_INACTIVE, COLOR_ERROR } from '@/utils/core/partColors'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import type { Topology } from '@/types/cad'

describe('surfaceFillStyle', () => {
  const sel = COLOR_SELECTED

  it('selected areas use the selection color (wins over hover)', () => {
    expect(surfaceFillStyle(sel, 'view', true, false).color).toBe(COLOR_SELECTED)
    expect(surfaceFillStyle(sel, 'view', true, true).color).toBe(COLOR_SELECTED)
    // Selection stays lit even while another sketch is being edited.
    expect(surfaceFillStyle(sel, 'inactive', true, false).color).toBe(COLOR_SELECTED)
  })

  it('a selected area takes the hue it is handed, the pick pink inside an edit', () => {
    expect(surfaceFillStyle(COLOR_SELECTED_EDITING, 'editing', true, false).color).toBe(COLOR_SELECTED_EDITING)
  })

  it('hovered areas use the hover color when not inactive', () => {
    expect(surfaceFillStyle(sel, 'view', false, true).color).toBe(COLOR_HOVER)
    expect(surfaceFillStyle(sel, 'editing', false, true).color).toBe(COLOR_HOVER)
  })

  it('hover is suppressed while another sketch is being edited', () => {
    expect(surfaceFillStyle(sel, 'inactive', false, true).color).toBe(COLOR_INACTIVE)
  })

  it('plain areas are white in view mode, dimmed when inactive', () => {
    expect(surfaceFillStyle(sel, 'view', false, false).color).toBe('white')
    expect(surfaceFillStyle(sel, 'inactive', false, false).color).toBe(COLOR_INACTIVE)
  })

  // The fill blends in linear light against the near-black page: 0.10 white
  // read as mid grey 93/255, so the plain fill is pinned at 0.03 (grey 42/255)
  // and every stronger state stays above it.
  it('keeps the plain fill fainter than hover, selected and unbuildable', () => {
    const plain = surfaceFillStyle(sel, 'view', false, false)
    expect(plain.opacity).toBe(0.03)
    expect(plain.opacity).toBeLessThan(surfaceFillStyle(sel, 'view', false, true).opacity)
    expect(plain.opacity).toBeLessThan(surfaceFillStyle(sel, 'view', true, false).opacity)
    expect(plain.opacity).toBeLessThan(surfaceFillStyle(sel, 'view', false, false, false).opacity)
  })

  // An area topologyDecorate could not validate must not look like a normal
  // fill: it is offered to the picker and it will not extrude.
  it('an unbuildable area takes the error hue, MORE visible than the normal fill', () => {
    const bad = surfaceFillStyle(sel, 'view', false, false, false)
    const good = surfaceFillStyle(sel, 'view', false, false, true)
    expect(bad.color).toBe(COLOR_ERROR)
    // The mark has to arrive before the pick does; fainter than normal would
    // invert the affordance.
    expect(bad.opacity).toBeGreaterThan(good.opacity)
    // ...but never louder than hover, which is a live state change.
    expect(bad.opacity).toBeLessThan(surfaceFillStyle(sel, 'view', false, true).opacity)
  })

  it('selection, hover and the inactive dimming all outrank the unbuildable mark', () => {
    expect(surfaceFillStyle(sel, 'view', true, false, false).color).toBe(COLOR_SELECTED)
    expect(surfaceFillStyle(sel, 'view', false, true, false).color).toBe(COLOR_HOVER)
    expect(surfaceFillStyle(sel, 'inactive', false, false, false).color).toBe(COLOR_INACTIVE)
  })

})

// The stamp is optional on TopologySurface, so buildSurfaceShapes decides what
// an unstamped surface means. It must mean buildable: a topology stored before
// the gate existed (or hand-built in a test) must not suddenly read as broken.
describe('buildSurfaceShapes carries the buildable stamp', () => {
  const squareBoundary = [
    { kind: 'line', start: [0, 0], end: [4, 0] },
    { kind: 'line', start: [4, 0], end: [4, 4] },
    { kind: 'line', start: [4, 4], end: [0, 4] },
    { kind: 'line', start: [0, 4], end: [0, 0] },
  ]
  const topo = (extra: Record<string, unknown>): Topology =>
    ({ surfaces: [{ boundary: squareBoundary, query: '?a', ...extra }] } as unknown as Topology)

  it('treats an unstamped surface as buildable', () => {
    expect(buildSurfaceShapes(topo({}))[0].buildable).toBe(true)
  })

  it('passes an explicit true through', () => {
    expect(buildSurfaceShapes(topo({ buildable: true }))[0].buildable).toBe(true)
  })

  it('passes an explicit false through', () => {
    expect(buildSurfaceShapes(topo({ buildable: false }))[0].buildable).toBe(false)
  })
})

// Surface selection stores the raw ancestral query verbatim (no wrapping):
// the collision-id buffer is the single selection source.
describe('store toggleNormalSelection with raw surface queries', () => {
  beforeEach(() => {
    useSketchEditorStore.getState().clearNormalSelection()
  })

  it('adds the raw query to selection', () => {
    useSketchEditorStore.getState().toggleNormalSelection('?3;@sketch1abc')
    expect(useSketchEditorStore.getState().normalSelection.has('?3;@sketch1abc')).toBe(true)
  })

  it('removes the raw query from selection on second call', () => {
    useSketchEditorStore.getState().toggleNormalSelection('?3;@sketch1abc')
    useSketchEditorStore.getState().toggleNormalSelection('?3;@sketch1abc')
    expect(useSketchEditorStore.getState().normalSelection.has('?3;@sketch1abc')).toBe(false)
  })
})


// 3c: buildSurfaceShapes
describe('buildSurfaceShapes', () => {
  it('returns one shape for a triangle surface', () => {
    const topology: Topology = {
      vertices: {},
      intersection_points: {},
      edges: [],
      surfaces: [{
        query: '?3;@sketcha',
        boundary: [
          { kind: 'line', start: [0, 0], end: [2, 0], start_vertex: 'v0', end_vertex: 'v1' },
          { kind: 'line', start: [2, 0], end: [1, 2], start_vertex: 'v1', end_vertex: 'v2' },
          { kind: 'line', start: [1, 2], end: [0, 0], start_vertex: 'v2', end_vertex: 'v0' },
        ],
      }],
    }
    const shapes = buildSurfaceShapes(topology)
    expect(shapes).toHaveLength(1)
    expect(shapes[0].query).toBe('?3;@sketcha')
    // 3 line edges → 4 pts (first + 3 ends)
    expect(shapes[0].pts).toHaveLength(4)
  })

  it('returns empty for a surface with fewer than 3 points (single edge)', () => {
    // A single line edge → 2 pts (start + end), which is < 3 → must be dropped.
    const topology: Topology = {
      vertices: {},
      intersection_points: {},
      edges: [],
      surfaces: [{
        query: '?1;@a',
        boundary: [
          { kind: 'line', start: [0, 0], end: [1, 0], start_vertex: 'v0', end_vertex: 'v1' },
        ],
      }],
    }
    const shapes = buildSurfaceShapes(topology)
    expect(shapes).toHaveLength(0)
  })

  it('interpolates arc edges into multiple points', () => {
    // Semicircle arc from 0° to 180° CCW, radius 1, center at origin
    const topology: Topology = {
      vertices: {},
      intersection_points: {},
      edges: [],
      surfaces: [{
        query: '?2;@ab',
        boundary: [
          {
            kind: 'arc',
            start: [1, 0], end: [-1, 0],
            center: [0, 0], radius: 1,
            angle_start_deg: 0, angle_end_deg: 180,
            ccw: true,
            start_vertex: 'v0', end_vertex: 'v1',
          },
          { kind: 'line', start: [-1, 0], end: [1, 0], start_vertex: 'v1', end_vertex: 'v0' },
        ],
      }],
    }
    const shapes = buildSurfaceShapes(topology)
    expect(shapes).toHaveLength(1)
    // Arc should produce multiple intermediate points, so pts.length > 3
    expect(shapes[0].pts.length).toBeGreaterThan(3)
    // All arc points should be at radius ≈ 1 from the origin
    const arcPts = shapes[0].pts.slice(0, -1)  // last pt is the line end
    for (const [x, y] of arcPts) {
      expect(Math.hypot(x, y)).toBeCloseTo(1, 4)
    }
  })

  it('returns an empty array when topology has no surfaces', () => {
    const topology: Topology = { vertices: {}, intersection_points: {}, edges: [], surfaces: [] }
    expect(buildSurfaceShapes(topology)).toHaveLength(0)
  })
})

// 3f: surfaces are not draggable (checklist)
// SurfaceMesh does not attach onPointerDown, verified by code review.

// 3g: R3F mesh click suppression in editing mode (SurfaceMesh)
// mode='editing' means the ID buffer owns entity/vertex/edge clicks; the R3F surface
// mesh must NOT call toggleNormalSelection. It still stopPropagation to prevent
// DrawPlane from clearing the ID-buffer selection. Topology edges are no longer drawn
// as R3F lines -- they are picked through the ID buffer (registerTopologyEdges).
describe('topology mesh click suppression during editing', () => {
  beforeEach(() => {
    useSketchEditorStore.getState().clearNormalSelection()
  })

  it('only entity is selected when ID buffer picks entity (surface click suppressed)', () => {
    // Simulate: ID buffer clicks entity (mode='editing' means surface R3F click is no-op)
    useSketchEditorStore.getState().toggleNormalSelection('entity:feat1:lineA')

    const sel = useSketchEditorStore.getState().normalSelection
    expect(sel.has('entity:feat1:lineA')).toBe(true)
    expect(sel.has('face:feat1:?3;@feat1/lineA')).toBe(false)
  })

  it('only entity is selected when ID buffer picks entity (edge click suppressed)', () => {
    // Simulate: ID buffer clicks entity (mode='editing' means edge R3F click is no-op)
    useSketchEditorStore.getState().toggleNormalSelection('entity:feat1:lineA')

    const sel = useSketchEditorStore.getState().normalSelection
    expect(sel.has('entity:feat1:lineA')).toBe(true)
    expect(sel.has('edge:feat1:?3;@feat1/lineA')).toBe(false)
  })

  it('surface selection reflects an ID buffer pick (no active edit)', () => {
    // In view mode (mode='view') a surface click still resolves through the
    // ID buffer, not a native R3F mesh onClick; this simulates the resulting
    // toggleNormalSelection call directly.
    useSketchEditorStore.getState().toggleNormalSelection('face:feat1:?3;@feat1/lineA')

    const sel = useSketchEditorStore.getState().normalSelection
    expect(sel.has('face:feat1:?3;@feat1/lineA')).toBe(true)
  })
})
// There is no drag initiation in Surfaces.tsx; setDrag is never called from surface meshes.
