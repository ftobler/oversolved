import { describe, it, expect } from 'vitest'
import {
  projectWorldToSketch,
  projectSketchToWorld,
  builtinPlaneTransform,
  planeTransformNormal,
  buildPartSnapSketch,
  PART_SNAP_FEAT_PREFIX,
} from '@/utils/geometry/partSnapProjection'
import type { PlaneTransform } from '@/types/cad'

const FRONT_PT = builtinPlaneTransform('@builtin_plane_front')!
const TOP_PT   = builtinPlaneTransform('@builtin_plane_top')!
const RIGHT_PT = builtinPlaneTransform('@builtin_plane_right')!

describe('BODY_SNAP_FEAT_PREFIX', () => {
  it('is a non-empty string sentinel', () => {
    expect(typeof PART_SNAP_FEAT_PREFIX).toBe('string')
    expect(PART_SNAP_FEAT_PREFIX.length).toBeGreaterThan(0)
  })
})

describe('builtinPlaneTransform', () => {
  it('returns front plane transform with @ prefix', () => {
    expect(FRONT_PT).not.toBeNull()
  })

  it('returns front plane transform without @ prefix', () => {
    expect(builtinPlaneTransform('builtin_plane_front')).not.toBeNull()
  })

  it('returns null for unknown plane', () => {
    expect(builtinPlaneTransform('unknown_plane')).toBeNull()
  })

  it('pins the three canonical matrices bit-identically', () => {
    expect(builtinPlaneTransform('@builtin_plane_front')).toEqual({
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      origin: [0, 0, 0],
    })
    expect(builtinPlaneTransform('@builtin_plane_top')).toEqual({
      rotation: [1, 0, 0, 0, 0, -1, 0, 1, 0],
      origin: [0, 0, 0],
    })
    expect(builtinPlaneTransform('@builtin_plane_right')).toEqual({
      rotation: [0, 0, -1, 0, 1, 0, 1, 0, 0],
      origin: [0, 0, 0],
    })
  })
})

describe('planeTransformNormal', () => {
  it('reads the builtin plane normals as the third rotation row', () => {
    expect(planeTransformNormal(FRONT_PT)).toEqual([0, 0, 1])
    expect(planeTransformNormal(TOP_PT)).toEqual([0, 1, 0])
    expect(planeTransformNormal(RIGHT_PT)).toEqual([1, 0, 0])
  })

  it('reads the normal of an arbitrary rotation', () => {
    const t: PlaneTransform = { rotation: [1, 0, 0,  0, 0, 1,  0, -1, 0], origin: [4, 5, 6] }
    expect(planeTransformNormal(t)).toEqual([0, -1, 0])
  })
})

describe('projectSketchToWorld', () => {
  it('round-trips a point on each builtin plane and its offset origin', () => {
    const offset: PlaneTransform = { ...TOP_PT, origin: [3, -4, 5] }
    for (const plane of [FRONT_PT, TOP_PT, RIGHT_PT, offset]) {
      for (const local of [[0, 0], [2.5, -7], [-31.7, 18.3]] as [number, number][]) {
        const world = projectSketchToWorld(local, plane)
        const back = projectWorldToSketch(world, plane)
        expect(back[0]).toBeCloseTo(local[0], 9)
        expect(back[1]).toBeCloseTo(local[1], 9)
      }
    }
  })
})

describe('projectWorldToSketch -- front plane (identity)', () => {
  it('maps world XY to sketch XY', () => {
    const [x, y] = projectWorldToSketch([3, 4, 0], FRONT_PT)
    expect(x).toBeCloseTo(3)
    expect(y).toBeCloseTo(4)
  })

  it('ignores world Z on the front plane', () => {
    const [x, y] = projectWorldToSketch([3, 4, 99], FRONT_PT)
    expect(x).toBeCloseTo(3)
    expect(y).toBeCloseTo(4)
  })

  it('applies origin offset', () => {
    const t: PlaneTransform = { rotation: [1, 0, 0,  0, 1, 0,  0, 0, 1], origin: [5, 10, 0] }
    const [x, y] = projectWorldToSketch([8, 15, 0], t)
    expect(x).toBeCloseTo(3)
    expect(y).toBeCloseTo(5)
  })
})

describe('projectWorldToSketch -- top plane', () => {
  it('maps world X to sketch X', () => {
    const [x] = projectWorldToSketch([7, 0, 0], TOP_PT)
    expect(x).toBeCloseTo(7)
  })

  it('maps world -Z to sketch Y', () => {
    const [, y] = projectWorldToSketch([0, 0, -5], TOP_PT)
    expect(y).toBeCloseTo(5)
  })

  it('ignores world Y on the top plane', () => {
    const [x, y] = projectWorldToSketch([3, 99, -4], TOP_PT)
    expect(x).toBeCloseTo(3)
    expect(y).toBeCloseTo(4)
  })
})

describe('projectWorldToSketch -- right plane', () => {
  it('maps world -Z to sketch X', () => {
    const [x] = projectWorldToSketch([0, 0, -6], RIGHT_PT)
    expect(x).toBeCloseTo(6)
  })

  it('maps world Y to sketch Y', () => {
    const [, y] = projectWorldToSketch([0, 8, 0], RIGHT_PT)
    expect(y).toBeCloseTo(8)
  })

  it('ignores world X on the right plane', () => {
    const [x, y] = projectWorldToSketch([99, 8, -6], RIGHT_PT)
    expect(x).toBeCloseTo(6)
    expect(y).toBeCloseTo(8)
  })
})

describe('buildBodySnapSketch', () => {
  const partSourceOf = (entry: unknown) =>
    (entry as { partSource?: { query: string; role: string; kind: string } }).partSource

  it('returns empty sketch when no vertices or edges', () => {
    const s = buildPartSnapSketch({}, FRONT_PT)
    expect(Object.keys(s)).toHaveLength(0)
  })

  it('creates a point entry per vertex, carrying its query and role', () => {
    const s = buildPartSnapSketch({
      vertices: [[1, 2, 0], [3, 4, 0]],
      vertexQueries: ['?v1', '?v2'],
    }, FRONT_PT)
    const entries = Object.values(s)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ x: 1, y: 2 })
    expect(entries[1]).toMatchObject({ x: 3, y: 4 })
    expect(partSourceOf(entries[0])).toEqual({ query: '?v1', role: 'point', kind: 'point' })
    expect(partSourceOf(entries[1])).toEqual({ query: '?v2', role: 'point', kind: 'point' })
  })

  it('skips a hidden vertex index', () => {
    const s = buildPartSnapSketch({
      vertices: [[1, 2, 0], [3, 4, 0]],
      vertexQueries: ['?v1', '?v2'],
      hiddenVertices: [0],
    }, FRONT_PT)
    const entries = Object.values(s)
    expect(entries).toHaveLength(1)
    expect(partSourceOf(entries[0])).toEqual({ query: '?v2', role: 'point', kind: 'point' })
  })

  it('creates a line segment per line edge, carrying its query', () => {
    const s = buildPartSnapSketch({
      edges: [{ kind: 'line', start: [0, 0, 0], end: [10, 0, 0] }],
      edgeQueries: ['?e1'],
    }, FRONT_PT)
    const entries = Object.values(s)
    expect(entries).toHaveLength(1)
    const line = entries[0] as { start: [number, number]; end: [number, number] }
    expect(line.start).toEqual([0, 0])
    expect(line.end).toEqual([10, 0])
    expect(partSourceOf(entries[0])).toEqual({ query: '?e1', role: 'line', kind: 'line' })
  })

  it('skips a hidden edge index', () => {
    const s = buildPartSnapSketch({
      edges: [{ kind: 'line', start: [0, 0, 0], end: [10, 0, 0] }],
      edgeQueries: ['?e1'],
      hiddenEdges: [0],
    }, FRONT_PT)
    expect(Object.keys(s)).toHaveLength(0)
  })

  it('keeps a circle parallel to the plane as a centre and a path candidate', () => {
    const s = buildPartSnapSketch({
      edges: [{
        kind: 'circle', center: [5, 3, 0], radius: 2, axis: [0, 0, 1], x_axis: [1, 0, 0],
        angle_start: 0, angle_end: Math.PI * 2,
      }],
      edgeQueries: ['?c1'],
    }, FRONT_PT)
    const entries = Object.values(s)
    const centre = entries.find(entry => (entry as { x?: number }).x === 5)
    const path = entries.find(entry => (entry as { radius?: number }).radius === 2)
    expect(centre).toMatchObject({ x: 5, y: 3 })
    expect(path).toMatchObject({ center: [5, 3], radius: 2 })
    expect(partSourceOf(centre)).toEqual({ query: '?c1', role: 'center', kind: 'circle' })
    expect(partSourceOf(path)).toEqual({ query: '?c1', role: 'line', kind: 'circle' })
  })

  it('a tilted circle contributes only its centre (not a path)', () => {
    const s = Math.SQRT1_2
    const s2 = buildPartSnapSketch({
      edges: [{
        kind: 'circle', center: [5, 3, 0], radius: 2, axis: [0, s, s], x_axis: [1, 0, 0],
        angle_start: 0, angle_end: Math.PI * 2,
      }],
      edgeQueries: ['?c1'],
    }, FRONT_PT)
    const entries = Object.values(s2)
    expect(entries).toHaveLength(1)
    expect(partSourceOf(entries[0])).toEqual({ query: '?c1', role: 'center', kind: 'ellipse' })
  })

  it('keeps an in-plane arc as a path candidate with its sweep', () => {
    const s = buildPartSnapSketch({
      edges: [{
        kind: 'arc', center: [5, 3, 0], radius: 2, axis: [0, 0, 1], x_axis: [1, 0, 0],
        angle_start: 0, angle_end: Math.PI,
      }],
      edgeQueries: ['?a1'],
    }, FRONT_PT)
    const path = Object.values(s).find(entry => (entry as { radius?: number }).radius === 2) as
      { center: [number, number]; angle_start: number; angle_end: number }
    expect(path.center).toEqual([5, 3])
    expect(path.angle_start).toBeCloseTo(0)
    expect(path.angle_end).toBeCloseTo(180)
  })

  it('creates only the centre for an ellipse edge', () => {
    const s = buildPartSnapSketch({
      edges: [{
        kind: 'ellipse', center: [4, 6, 0], a: 3, b: 2, axis: [0, 0, 1],
        x_axis: [1, 0, 0], angle_start: 0, angle_end: Math.PI * 2,
      }],
      edgeQueries: ['?el1'],
    }, FRONT_PT)
    const entries = Object.values(s)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ x: 4, y: 6 })
  })

  it('drops spline ends: an edge end is already a body vertex', () => {
    const s = buildPartSnapSketch({
      edges: [{ kind: 'spline', points: [[0, 0, 0], [5, 2, 0], [10, 0, 0]] }],
      edgeQueries: ['?s1'],
    }, FRONT_PT)
    expect(Object.keys(s)).toHaveLength(0)
  })

  it('projects vertices using top plane transform', () => {
    // On the top plane: world (1,0,-2) → sketch (1, 2)
    const s = buildPartSnapSketch({ vertices: [[1, 0, -2]] }, TOP_PT)
    const entries = Object.values(s)
    expect(entries[0]).toMatchObject({ x: 1, y: 2 })
  })

  it('mixes vertices and edges with unique entity IDs', () => {
    const s = buildPartSnapSketch({
      vertices: [[0, 0, 0]],
      edges: [{ kind: 'line', start: [1, 0, 0], end: [2, 0, 0] }],
    }, FRONT_PT)
    const keys = Object.keys(s)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)  // all IDs are unique
  })
})
