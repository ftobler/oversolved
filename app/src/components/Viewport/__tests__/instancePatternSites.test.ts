import { describe, it, expect } from 'vitest'
import { instancePatternSites } from '@/components/Viewport/instancePatternSites'
import type { PartRenderItem } from '@/utils/partRender'
import type { EdgeData, FaceData } from '@/types/cad'

function item(overrides: Partial<PartRenderItem> = {}): PartRenderItem {
  const quad = (z: number): FaceData => ({
    centroid: [1, 1, z], normal: [0, 0, 1], surface_type: 'flatface',
  })
  const faces = [quad(0), quad(2)]
  const edges: EdgeData[] = [
    { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
    { kind: 'line', start: [2, 0, 0], end: [2, 2, 0] },
    { kind: 'line', start: [2, 2, 0], end: [0, 2, 0] },
    { kind: 'line', start: [0, 2, 0], end: [0, 0, 0] },
  ]
  const edgeQueries = edges.map((_, i) => `?1;@body_b@u|e${i}:straightedge`)
  return {
    key: 'body_b',
    featureId: 'ex1',
    partId: 'body_b',
    mesh: {
      vertices: [[0, 0, 0]],
      faces: [],
      face_data: faces,
      face_queries: ['?1;@body_b@u|f0:flatface', '?1;@body_b@u|f1:flatface'],
      face_edge_queries: [edgeQueries, edgeQueries],
    },
    edges,
    edgeQueries,
    vertices: [[0, 0, 0]],
    vertexQueries: ['?1;@body_b@u|v0:vertex'],
    visible: true,
    ...overrides,
  }
}

describe('instancePatternSites', () => {
  it('lists body point sites plus the origin, at their resolved points', () => {
    const sites = instancePatternSites([item()], { showFaces: true, showEdges: true })
    expect(sites.map(site => site.ref)).toContain('?1;@body_b@u|v0:vertex')
    expect(sites.map(site => site.kind)).toEqual(expect.arrayContaining(['vertex', 'edge', 'face', 'origin']))
    const vertex = sites.find(site => site.ref.includes(':vertex'))!
    expect(vertex.point).toEqual([0, 0, 0])
    const edge = sites.find(site => site.ref.includes('e0'))!
    expect(edge.point).toEqual([1, 0, 0])
    const face = sites.find(site => site.ref.includes('f0'))!
    expect(face.point).toEqual([1, 1, 0])
    const origin = sites.find(site => site.ref === '@builtin_origin')!
    expect(origin.point).toEqual([0, 0, 0])
  })

  it('honours body visibility, hidden elements and the face/edge layers', () => {
    const hiddenPart = instancePatternSites([item({ visible: false })], { showFaces: true, showEdges: true })
    expect(hiddenPart.map(site => site.ref)).toEqual(['@builtin_origin'])

    const noFaces = instancePatternSites([item()], { showFaces: false, showEdges: true })
    expect(noFaces.some(site => site.kind === 'face')).toBe(false)
    expect(noFaces.some(site => site.kind === 'edge')).toBe(true)
    expect(noFaces.some(site => site.kind === 'vertex')).toBe(true)

    const noEdges = instancePatternSites([item()], { showFaces: true, showEdges: false })
    expect(noEdges.some(site => site.kind === 'edge')).toBe(false)
    expect(noEdges.some(site => site.kind === 'face')).toBe(true)
  })

  it('skips hidden vertices and edges', () => {
    const sites = instancePatternSites([item({ hiddenVertices: [0], hiddenEdges: [0] })], {
      showFaces: true, showEdges: true,
    })
    expect(sites.some(site => site.ref.includes(':vertex'))).toBe(false)
    expect(sites.some(site => site.ref.includes('e0'))).toBe(false)
    expect(sites.some(site => site.ref.includes('e1'))).toBe(true)
  })
})
