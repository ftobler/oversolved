// @vitest-environment jsdom

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import type { EdgeData, Mesh3D } from '@/types/cad'
import { IdPipeline } from '../IdPipeline'
import { setLivePipeline } from '../IdPipelineContext'
import { useFaceIdRegistration } from '../useFaceIdRegistration'
import { useEdgeIdRegistration } from '../useEdgeIdRegistration'
import { useVertexIdRegistration } from '../useVertexIdRegistration'
import { usePlaneIdRegistration } from '../usePlaneIdRegistration'
import {
  getSceneProbe, getSceneHandles, publishProbeCamera, publishProbeCanvas, resetSceneProbeStore,
} from '../sceneProbeStore'
import {
  EDGE_LAYER_NAME, FACE_LAYER_NAME, PLANE_LAYER_NAME, VERTEX_LAYER_NAME,
} from '../layerNames'
import { partKeyFor, parsePickKeyIndex, primitivePickKey } from '../pickKey'
import { computeHighlight } from '../selectionHighlight'
import type { ProbeCamera } from '../sceneProbe'

/**
 * The B-rep and plane marks a construction run picks. Two things must hold for
 * each: the mark must be published from the same geometry the ID layer
 * registered, and its entityKey must be the id the editor stores in
 * normalSelection for that pick (the resolver's own entityKey), so
 * `editor_state` can confirm a click by equality. The pickKey half is pinned
 * against a real IdRegistry, which is where the resolver's per-primitive key is
 * minted. The world-space aim-point geometry is pinned on `facePickables` in
 * probeMarks.test.ts; here the marks are read as a probe read sees them.
 */

// Maps world (x, y) onto the 800x600 canvas at (400 + x, 300 - y).
const CAMERA: ProbeCamera = {
  position: [0, 0, 0],
  orientation: [0, 0, 0, 1],
  zoom: 1,
  projectionMatrix: [
    1 / 400, 0, 0, 0,
    0, 1 / 300, 0, 0,
    0, 0, -1 / 500, 0,
    0, 0, 0, 1,
  ],
}

// Two quads in the z=0 and z=5 planes, one B-rep face each.
const BOX_MESH: Mesh3D = {
  vertices: [
    [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
    [0, 0, 5], [10, 0, 5], [10, 10, 5], [0, 10, 5],
  ],
  faces: [[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]],
  triangle_to_face: [0, 0, 1, 1],
  face_queries: ['face@bottom', 'face@top'],
}

const EDGES: EdgeData[] = [
  { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
  { kind: 'spline', points: [[0, 0, 0], [0, 5, 0], [0, 10, 0]] },
]
const EDGE_QUERIES = ['edge@a', 'edge@b']

const VERTICES: [number, number, number][] = [[0, 0, 0], [5, 0, 0], [10, 0, 0]]
const VERTEX_QUERIES = ['vertex@a', 'vertex@seam', 'vertex@b']

let pipeline: IdPipeline

beforeEach(() => {
  resetSceneProbeStore()
  publishProbeCamera(CAMERA)
  publishProbeCanvas(800, 600)
  pipeline = new IdPipeline({ width: 64, height: 64 })
  setLivePipeline(pipeline)
})

afterEach(() => {
  cleanup()
  setLivePipeline(null)
  pipeline.dispose()
})

/** The registry record a resolver hit for this pick key would decode. */
function registeredEntityKey(layer: string, pickKey: string): string | undefined {
  const id = pipeline.registry.lookupKey(layer, pickKey)
  return id === undefined ? undefined : pipeline.registry.lookup(id)?.entityKey
}

/** Screen points, compared at float projection precision. */
function expectScreenPoints(actual: [number, number][], expected: [number, number][]): void {
  expect(actual).toHaveLength(expected.length)
  expected.forEach(([ex, ey], i) => {
    expect(actual[i][0]).toBeCloseTo(ex, 6)
    expect(actual[i][1]).toBeCloseTo(ey, 6)
  })
}

describe('B-rep probe marks', () => {
  it('publishes one face mark per drawable face, keyed as the resolver keys it', () => {
    const { unmount } = renderHook(() => useFaceIdRegistration({
      featureId: 'f1', partId: 'b1', mesh: BOX_MESH,
    }))
    const partKey = partKeyFor('f1', 'b1')
    const marks = getSceneProbe().pickables
    expect(marks.map(m => m.entityKey)).toEqual(['face@bottom', 'face@top'])
    expect(marks.map(m => m.pickKey)).toEqual([
      primitivePickKey(partKey, 0, FACE_LAYER_NAME),
      primitivePickKey(partKey, 1, FACE_LAYER_NAME),
    ])
    for (const mark of marks) {
      expect(mark.kind).toBe('point')
      expect(mark.layer).toBe(FACE_LAYER_NAME)
      // One aim point, projected: the largest triangle's centroid.
      expect(mark.screenPoints).toHaveLength(1)
      expect(registeredEntityKey(mark.layer, mark.pickKey)).toBe(mark.entityKey)
      // The selection chain the editor runs: a click records the decoded
      // pickKey under its query, and this highlight function turns that into
      // the one face it belongs to.
      const flags = computeHighlight(partKey, FACE_LAYER_NAME, BOX_MESH.face_queries as string[], {
        pickKeys: new Map([[mark.entityKey, new Set([mark.pickKey])]]),
        queries: new Set([mark.entityKey]),
      })
      const face = parsePickKeyIndex(mark.pickKey, `${partKey}#${FACE_LAYER_NAME}#`)
      expect(flags).toEqual([face === 0, face === 1])
    }
    // Face 0's largest triangle is (0,0)-(10,0)-(10,10), centroid (6.67, 3.33).
    expect(marks[0].screenPoints[0][0]).toBeCloseTo(406.6667, 3)
    expect(marks[0].screenPoints[0][1]).toBeCloseTo(296.6667, 3)
    unmount()
    expect(getSceneProbe().pickables).toEqual([])
  })

  it('publishes one polyline per edge, and an aim at its arc-length midpoint', () => {
    const { unmount } = renderHook(() => useEdgeIdRegistration({
      featureId: 'f1', partId: 'b1', edges: EDGES, edgeQueries: EDGE_QUERIES,
    }))
    const partKey = partKeyFor('f1', 'b1')
    const marks = getSceneProbe().pickables
    expect(marks.map(m => m.entityKey)).toEqual(EDGE_QUERIES)
    expect(marks.map(m => m.pickKey)).toEqual([
      primitivePickKey(partKey, 0, EDGE_LAYER_NAME),
      primitivePickKey(partKey, 1, EDGE_LAYER_NAME),
    ])
    expect(marks[0].kind).toBe('polyline')
    expectScreenPoints(marks[0].screenPoints, [[400, 300], [410, 300]])
    expectScreenPoints(marks[1].screenPoints, [[400, 300], [400, 295], [400, 290]])
    for (const mark of marks) {
      expect(registeredEntityKey(mark.layer, mark.pickKey)).toBe(mark.entityKey)
    }
    // The handle's aim is the pressable point: the midpoint of each polyline.
    const aims = getSceneHandles(partKey).map(h => h.aim!)
    expect(aims[0][0]).toBeCloseTo(405, 6)
    expect(aims[0][1]).toBeCloseTo(300, 6)
    expect(aims[1][0]).toBeCloseTo(400, 6)
    expect(aims[1][1]).toBeCloseTo(295, 6)
    unmount()
    expect(getSceneProbe().pickables).toEqual([])
  })

  it('publishes one point per vertex and skips a hidden seam vertex', () => {
    const { unmount } = renderHook(() => useVertexIdRegistration({
      featureId: 'f1', partId: 'b1',
      vertices: VERTICES, vertexQueries: VERTEX_QUERIES,
      hiddenVertices: new Set([1]),
    }))
    const partKey = partKeyFor('f1', 'b1')
    const marks = getSceneProbe().pickables
    expect(marks.map(m => m.entityKey)).toEqual(['vertex@a', 'vertex@b'])
    // The hidden index keeps its place in the key: the next vertex's key is
    // still keyed on its own position, the perPrimitivePickKeys contract.
    expect(marks.map(m => m.pickKey)).toEqual([
      primitivePickKey(partKey, 0, VERTEX_LAYER_NAME),
      primitivePickKey(partKey, 2, VERTEX_LAYER_NAME),
    ])
    expectScreenPoints(marks[0].screenPoints, [[400, 300]])
    expectScreenPoints(marks[1].screenPoints, [[410, 300]])
    for (const mark of marks) {
      expect(registeredEntityKey(mark.layer, mark.pickKey)).toBe(mark.entityKey)
    }
    unmount()
    expect(getSceneProbe().pickables).toEqual([])
  })

  it('publishes a construction plane as its outline polygon, aimed at its centre', () => {
    const { unmount } = renderHook(() => usePlaneIdRegistration({
      selectionId: '@builtin_plane_top', size: 20, origin: [100, 0, 0],
    }))
    const [mark] = getSceneProbe().pickables
    expect(mark).toMatchObject({
      pickKey: '@builtin_plane_top',
      entityKey: '@builtin_plane_top',
      layer: PLANE_LAYER_NAME,
      kind: 'polygon',
    })
    expectScreenPoints(mark.screenPoints, [[490, 310], [510, 310], [510, 290], [490, 290]])
    const [handle] = getSceneHandles('@builtin_plane_top')
    expect(handle.aim![0]).toBeCloseTo(500, 6)
    expect(handle.aim![1]).toBeCloseTo(300, 6)
    // The selection id is the resolver's entityKey here too.
    expect(registeredEntityKey(PLANE_LAYER_NAME, '@builtin_plane_top')).toBe('@builtin_plane_top')
    unmount()
    expect(getSceneProbe().pickables).toEqual([])
  })

  it('publishes the reference-edge layer for a helix, not the body edge layer', () => {
    const { unmount } = renderHook(() => useEdgeIdRegistration({
      featureId: 'hx1', partId: 'hx1', edges: [EDGES[0]], edgeQueries: ['@hx1'],
      layer: 'reference',
    }))
    const partKey = partKeyFor('hx1', 'hx1')
    const [mark] = getSceneProbe().pickables
    expect(mark.layer).toBe('referenceEdge')
    expect(mark.pickKey).toBe(primitivePickKey(partKey, 0, 'referenceEdge'))
    expect(registeredEntityKey('referenceEdge', mark.pickKey)).toBe('@hx1')
    unmount()
    // The body-edge slot never saw it.
    expect(getSceneProbe().pickables).toEqual([])
  })
})
