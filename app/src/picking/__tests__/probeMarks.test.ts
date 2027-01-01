// @vitest-environment node

import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import type { Sketch } from '@/types/cad'
import { buildSketchSegments, buildSketchVertices } from '../sketchIdBuilders'
import {
  polylinePickables, pointPickables, pointPickable, polylinePickable, polygonPickables,
  facePickables,
} from '../probeMarks'
import { FACE_LAYER_NAME, ORIGIN_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME } from '../layerNames'

/**
 * Mark extraction must run off the same builder output the ID layers consume,
 * so the probe's polylines and points are the geometry the resolver's pixels
 * were drawn from, not a second tessellation that can drift.
 */

const identity = new THREE.Matrix4()

describe('probeMarks: sketch builders to pickables', () => {
  it('turns one line entity into one two-point polyline keyed by its query', () => {
    const sketch = { e1: { kind: 'line', start: [0, 0], end: [10, 0] } } as unknown as Sketch
    const seg = buildSketchSegments('F1', sketch, identity)
    const pickables = polylinePickables(SKETCH_ENTITY_LAYER_NAME, seg.edgeQueries, seg.segmentPositions, seg.segmentToEdge)

    expect(pickables).toHaveLength(1)
    expect(pickables[0].layer).toBe(SKETCH_ENTITY_LAYER_NAME)
    expect(pickables[0].kind).toBe('polyline')
    expect(pickables[0].pickKey).toBe('entity:F1:e1')
    expect(pickables[0].entityKey).toBe('entity:F1:e1')
    expect(pickables[0].points).toEqual([[0, 0, 0], [10, 0, 0]])
  })

  it('joins the sampled segments of a circle into one closed polyline', () => {
    const sketch = { c1: { kind: 'circle', center: [0, 0], radius: 5 } } as unknown as Sketch
    const seg = buildSketchSegments('F1', sketch, identity)
    const pickables = polylinePickables(SKETCH_ENTITY_LAYER_NAME, seg.edgeQueries, seg.segmentPositions, seg.segmentToEdge)

    expect(pickables).toHaveLength(1)
    expect(pickables[0].points).toHaveLength(65)  // 64 samples plus the repeated closing point
    expect(pickables[0].points[0][0]).toBeCloseTo(5, 12)
    expect(pickables[0].points[64][0]).toBeCloseTo(5, 12)
    expect(pickables[0].points[64][1]).toBeCloseTo(0, 12)
  })

  it('keeps entity order and skips a point entity that owns no segments', () => {
    const sketch = {
      e1: { kind: 'line', start: [0, 0], end: [1, 0] },
      p1: { kind: 'point', x: 2, y: 2 },
      e2: { kind: 'line', start: [3, 0], end: [4, 0] },
    } as unknown as Sketch
    const seg = buildSketchSegments('F1', sketch, identity)
    const pickables = polylinePickables(SKETCH_ENTITY_LAYER_NAME, seg.edgeQueries, seg.segmentPositions, seg.segmentToEdge)
    expect(pickables.map(p => p.pickKey)).toEqual(['entity:F1:e1', 'entity:F1:e2'])
  })

  it('turns sketch vertices (and inferred contacts appended to them) into point pickables', () => {
    const sketch = { e1: { kind: 'line', start: [0, 0], end: [10, 0] } } as unknown as Sketch
    const vtx = buildSketchVertices('F1', sketch, identity)
    const pickables = pointPickables(SKETCH_VERTEX_LAYER_NAME, vtx.vertices, vtx.vertexQueries)

    expect(pickables.map(p => p.pickKey)).toEqual([
      'vertex:F1:e1:start', 'vertex:F1:e1:end',
    ])
    expect(pickables[0].points).toEqual([[0, 0, 0]])
    expect(pickables[0].kind).toBe('point')
  })

  it('keeps every co-located point group member as its own pickable', () => {
    const sketch = {
      L1: { kind: 'line', start: [0, 0], end: [5, 0] },
      L2: { kind: 'line', start: [5, 0], end: [5, 5] },
    } as unknown as Sketch
    const vtx = buildSketchVertices('F1', sketch, identity)
    const pickables = pointPickables(SKETCH_VERTEX_LAYER_NAME, vtx.vertices, vtx.vertexQueries)
    expect(pickables.map(p => p.entityKey)).toEqual([
      'vertex:F1:L1:start', 'vertex:F1:L1:end',
      'vertex:F1:L2:start', 'vertex:F1:L2:end',
    ])
  })

  it('applies the plane transform to vertex world positions', () => {
    const sketch = { e1: { kind: 'line', start: [0, 0], end: [10, 0] } } as unknown as Sketch
    const m = new THREE.Matrix4().makeTranslation(100, 200, 300)
    const vtx = buildSketchVertices('F1', sketch, m)
    const pickables = pointPickables(SKETCH_VERTEX_LAYER_NAME, vtx.vertices, vtx.vertexQueries)
    expect(pickables[0].points).toEqual([[100, 200, 300]])
  })

  it('builds single point and segment pickables for the origin and feature handles', () => {
    expect(pointPickable(ORIGIN_LAYER_NAME, '@builtin_origin', [0, 0, 0])).toEqual({
      pickKey: '@builtin_origin',
      entityKey: '@builtin_origin',
      layer: ORIGIN_LAYER_NAME,
      kind: 'point',
      points: [[0, 0, 0]],
    })
    expect(polylinePickable('featureHandle', 'fhandle:F1:depth', [[0, 0, 0], [0, 10, 0]]).kind)
      .toBe('polyline')
  })

  it('builds a closed-shape polygon per surface in the sketch plane frame', () => {
    const pickables = polygonPickables(
      'sketchSurface',
      [{ query: '?1;@a', outline: [[0, 0], [4, 0], [4, 4], [0, 4]] }],
      { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [10, 20, 30] },
    )
    expect(pickables).toEqual([{
      pickKey: '?1;@a',
      entityKey: '?1;@a',
      layer: 'sketchSurface',
      kind: 'polygon',
      points: [[10, 20, 30], [14, 20, 30], [14, 24, 30], [10, 24, 30]],
    }])
  })
})

/** Point-in-triangle in the XY plane, the plane these fixtures lie in. */
function inTriangleXY(
  p: readonly [number, number, number],
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
): boolean {
  const sign = (
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
  ) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
  const d1 = sign(p, a, b)
  const d2 = sign(p, b, c)
  const d3 = sign(p, c, a)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

describe('probeMarks: face aim points', () => {
  const pickKeyFor = (index: number) => `b1/f1#face#${index}`

  it('aims each face at the centroid of its largest triangle', () => {
    // Face 0's two triangles: 40 and 20 in double area, so the first wins.
    const positions = new Float32Array([
      0, 0, 0, 10, 0, 0, 10, 10, 0,
      0, 0, 0, 10, 10, 0, 0, 10, 0,
      0, 0, 5, 4, 0, 5, 4, 4, 5,
      0, 0, 5, 4, 4, 5, 0, 4, 5,
    ])
    const pickables = facePickables(
      FACE_LAYER_NAME, positions, new Uint32Array([0, 0, 1, 1]),
      ['face@bottom', 'face@top'], { pickKeyFor })
    expect(pickables.map(p => p.pickKey)).toEqual(['b1/f1#face#0', 'b1/f1#face#1'])
    expect(pickables.map(p => p.entityKey)).toEqual(['face@bottom', 'face@top'])
    expect(pickables[0].points).toHaveLength(1)
    expect(pickables[0].points[0][0]).toBeCloseTo(6.6667, 4)
    expect(pickables[0].points[0][1]).toBeCloseTo(3.3333, 4)
    expect(pickables[0].points[0][2]).toBe(0)
    expect(pickables[1].points[0][2]).toBe(5)
  })

  it('aims a face with a hole at its material, not at the hole', () => {
    // The ring between a 20x20 and a 4x4 square, tessellated as four trapezoids.
    const ringVertices: [number, number, number][] = [
      [-10, -10, 0], [10, -10, 0], [10, 10, 0], [-10, 10, 0],
      [-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0],
    ]
    const ringTriangles: [number, number, number][] = [
      [0, 1, 5], [0, 5, 4],
      [1, 2, 6], [1, 6, 5],
      [2, 3, 7], [2, 7, 6],
      [3, 0, 4], [3, 4, 7],
    ]
    const positions = new Float32Array(ringTriangles.flatMap(tri => tri.flatMap(i => ringVertices[i])))
    const [mark] = facePickables(
      FACE_LAYER_NAME, positions, new Uint32Array(8).fill(0), ['face@ring'])
    const aim = mark.points[0]

    // The whole-face vertex mean IS the hole's centre: the naive aim a
    // face centroid would give, and the reason for the largest-triangle rule.
    const mean: [number, number] = [
      ringVertices.reduce((s, v) => s + v[0], 0) / ringVertices.length,
      ringVertices.reduce((s, v) => s + v[1], 0) / ringVertices.length,
    ]
    expect(mean).toEqual([0, 0])
    // The published aim is inside one of the face's own triangles.
    expect(ringTriangles.some(([a, b, c]) =>
      inTriangleXY(aim, ringVertices[a], ringVertices[b], ringVertices[c]))).toBe(true)
    // And outside the hole.
    expect(Math.max(Math.abs(aim[0]), Math.abs(aim[1]))).toBeGreaterThan(2)
  })

  it('skips a face with no query and a triangle with a non-finite position', () => {
    const positions = new Float32Array([
      0, 0, 0, 10, 0, 0, 10, 10, 0,
      0, 0, 5, Number.NaN, 0, 5, 4, 4, 5,
    ])
    // Face 1 has no query (the layer would not draw it) and its only triangle
    // has a NaN, so neither is a mark.
    const pickables = facePickables(
      FACE_LAYER_NAME, positions, new Uint32Array([0, 1]), ['face@a'])
    expect(pickables.map(p => p.entityKey)).toEqual(['face@a'])
  })
})

