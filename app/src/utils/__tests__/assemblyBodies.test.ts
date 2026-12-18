import { describe, it, expect } from 'vitest'
import type { EdgeCurve, EntityAnchorIndex } from '@/kernel/partBundle'
import type { MateAnchorDescriptor } from '@/types/cad'
import {
  toPartResults, toEdgeCurves, toEntityFacts, toThreadFaces, assemblyPartId,
  buildEntityMateRefs, buildEntityRevealRefs,
} from '@/utils/assemblyBodies'
import { assemblyBuiltinEntityKey, assemblyEntityKey } from '@/utils/anchorCandidates'
import { ASSEMBLY_HANDLE, ASSEMBLY_ORIGIN_ID, ASSEMBLY_TOP_ID } from '@/utils/assemblyBuiltins'
import { getPartsToRender } from '@/components/Viewport/partUtils'

const edge = (x: number): EdgeCurve => ({
  id: `e${x}`,
  kind: 'line',
  point: [x + 0.5, 0, 0],
  axis: [1, 0, 0],
  endpoints: [[x, 0, 0], [x + 1, 0, 0]],
})

const mesh = (x: number) => ({
  vertices: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  faceIdsPerTriangle: new Uint32Array([0]),
  edges: [edge(x)],
})

describe('toBodyResults', () => {
  it('keys each part instance body by handle so two instances never collide', () => {
    const out = toPartResults({ h1: [mesh(0)], h2: [mesh(10)] })
    expect(Object.keys(out).sort()).toEqual([assemblyPartId('h1', 0), assemblyPartId('h2', 0)].sort())
    expect(out[assemblyPartId('h1', 0)].created_by).toBe('h1')
  })

  it('carries the solved vertices through untouched (transforms are baked worker-side)', () => {
    const out = toPartResults({ h1: [mesh(5)] })
    const part = out[assemblyPartId('h1', 0)]
    expect(part.mesh!.vertices).toEqual(mesh(5).vertices)
    expect(part.mesh!.faces).toEqual(mesh(5).indices)
  })

  it('carries each body\'s part colour to the render item, and none when the bundle has none', () => {
    const out = toPartResults({ h1: [{ ...mesh(0), color: '#808080' }, mesh(3)] })
    expect(out[assemblyPartId('h1', 0)].display_color).toBe('#808080')
    expect(out[assemblyPartId('h1', 1)]).not.toHaveProperty('display_color')
    const items = getPartsToRender(out, undefined, undefined, undefined)
    expect(items.find(i => i.partId === assemblyPartId('h1', 0))?.color).toBe('#808080')
    expect(items.find(i => i.partId === assemblyPartId('h1', 1))?.color).toBeUndefined()
  })

  it('carries each body\'s finish to the render item, and none when the bundle has none', () => {
    const out = toPartResults({ h1: [{ ...mesh(0), finish: { kind: 'fdm' as const, up: 'z' as const } }, mesh(3)] })
    expect(out[assemblyPartId('h1', 0)].display_finish).toEqual({ kind: 'fdm', up: 'z' })
    expect(out[assemblyPartId('h1', 1)]).not.toHaveProperty('display_finish')
    const items = getPartsToRender(out, undefined, undefined, undefined)
    expect(items.find(i => i.partId === assemblyPartId('h1', 0))?.finish).toEqual({ kind: 'fdm', up: 'z' })
    expect(items.find(i => i.partId === assemblyPartId('h1', 1))?.finish).toBeUndefined()
  })

  it('numbers multiple bodies of one part instance distinctly', () => {
    const out = toPartResults({ h1: [mesh(0), mesh(3)] })
    expect(Object.keys(out)).toHaveLength(2)
  })

  it('feeds the viewport body-render path unchanged', () => {
    const parts = toPartResults({ h1: [mesh(0)], h2: [mesh(10)] })
    const items = getPartsToRender(parts, undefined, undefined, undefined)
    expect(items).toHaveLength(2)
    expect(items.map(i => i.partId).sort()).toEqual(Object.keys(parts).sort())
  })
})

describe('toThreadFaces', () => {
  const threads = [{ face: 1, center: [0, 0, 1] as [number, number, number], axis: [0, 0, -1] as [number, number, number], length: 4, pitch: 1 }]

  it('keys the tapped bodies by the body id toPartResults mints and omits the plain ones', () => {
    const payload = { h1: [{ ...mesh(0), threads }, mesh(3)], h2: [mesh(10)] }
    const out = toThreadFaces(payload)
    expect(Object.keys(out)).toEqual([assemblyPartId('h1', 0)])
    expect(out[assemblyPartId('h1', 0)].threads).toBe(threads)
    // The face indices name the payload's own triangle map.
    expect(out[assemblyPartId('h1', 0)].faceIds).toBe(payload.h1[0].faceIdsPerTriangle)
    for (const id of Object.keys(out)) expect(toPartResults(payload)[id]).toBeDefined()
  })

  it('treats an empty list as no threads', () => {
    expect(toThreadFaces({ h1: [{ ...mesh(0), threads: [] }] })).toEqual({})
  })
})

describe('toEdgeCurves', () => {
  it('keys curves by the same body id toBodyResults mints, so the viewport can join them', () => {
    const payload = { h1: [mesh(0)], h2: [mesh(10)] }
    const curves = toEdgeCurves(payload)
    const parts = toPartResults(payload)
    expect(Object.keys(curves).sort()).toEqual(Object.keys(parts).sort())
    for (const item of getPartsToRender(parts, undefined, undefined, undefined)) {
      expect(curves[item.partId]).toBeDefined()
    }
  })

  it('carries the solved curves through untouched (transforms are baked worker-side)', () => {
    const curves = toEdgeCurves({ h1: [mesh(5)] })
    expect(curves[assemblyPartId('h1', 0)]).toEqual([edge(5)])
  })

  it('drops a hidden seam from the drawn curves only, keeping the pick payload whole', () => {
    const part = { ...mesh(0), edges: [edge(0), edge(1)], hiddenEdges: [0] }
    const drawn = toEdgeCurves({ h1: [part] })[assemblyPartId('h1', 0)]
    expect(drawn).toEqual([edge(1)])
  })

  it('separates the curves of two bodies of one part instance', () => {
    const curves = toEdgeCurves({ h1: [mesh(0), mesh(3)] })
    expect(curves[assemblyPartId('h1', 0)]).toEqual([edge(0)])
    expect(curves[assemblyPartId('h1', 1)]).toEqual([edge(3)])
  })

  it('yields an empty list for a body the bundle gave no edges', () => {
    const curves = toEdgeCurves({ h1: [{ ...mesh(0), edges: [] }] })
    expect(curves[assemblyPartId('h1', 0)]).toEqual([])
  })
})

describe('toEntityFacts', () => {
  it('keys the measurement facts by the same body id and keeps the raw edge list', () => {
    const part = { ...mesh(0), edges: [edge(0), edge(1)], hiddenEdges: [0] }
    const facts = toEntityFacts({ h1: [part], h2: [mesh(10)] })
    expect(Object.keys(facts).sort()).toEqual([assemblyPartId('h1', 0), assemblyPartId('h2', 0)].sort())
    // The beauty-pass list drops the hidden seam; the measurement list must not,
    // or every edge index after it would name its neighbour.
    expect(facts[assemblyPartId('h1', 0)].edges).toEqual([edge(0), edge(1)])
  })

  it('carries the face facts through under the same body key', () => {
    const faces = [{ surface_type: 'flatface', centroid: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] }]
    const facts = toEntityFacts({ h1: [{ ...mesh(0), faces }] })
    expect(facts[assemblyPartId('h1', 0)].faces).toEqual(faces)
    expect(toEntityFacts({ h1: [mesh(0)] })[assemblyPartId('h1', 0)].faces).toBeUndefined()
  })
})

describe('buildEntityMateRefs', () => {
  const withAnchors = (x: number, entityAnchors: EntityAnchorIndex) => ({ ...mesh(x), entityAnchors })

  it('maps each entity to the mate refs it offers, scoped by part handle', () => {
    const refs = buildEntityMateRefs({
      h1: [withAnchors(0, { faces: [['f0'], ['f1']], edges: [['e0']], vertices: [['v0']] })],
    })
    expect(refs[assemblyEntityKey('h1', 0, 'face', 1)]).toEqual([{ part: 'h1', anchor: 'f1' }])
    expect(refs[assemblyEntityKey('h1', 0, 'edge', 0)]).toEqual([{ part: 'h1', anchor: 'e0' }])
    expect(refs[assemblyEntityKey('h1', 0, 'vertex', 0)]).toEqual([{ part: 'h1', anchor: 'v0' }])
  })

  it('omits an anchor-less entity, so a freeform face offers no pick at all', () => {
    const refs = buildEntityMateRefs({
      h1: [withAnchors(0, { faces: [['f0'], []], edges: [], vertices: [] })],
    })
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)]).toEqual([{ part: 'h1', anchor: 'f0' }])
    expect(refs[assemblyEntityKey('h1', 0, 'face', 1)]).toBeUndefined()
  })

  it('keeps two instances of one part apart even though they share anchor ids', () => {
    const index: EntityAnchorIndex = { faces: [['f0']], edges: [], vertices: [] }
    const refs = buildEntityMateRefs({ h1: [withAnchors(0, index)], h2: [withAnchors(10, index)] })
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)]).toEqual([{ part: 'h1', anchor: 'f0' }])
    expect(refs[assemblyEntityKey('h2', 0, 'face', 0)]).toEqual([{ part: 'h2', anchor: 'f0' }])
  })

  it('offers the assembly built-ins as ground under the reserved handle', () => {
    const refs = buildEntityMateRefs({})
    expect(refs[assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID)]).toEqual([
      { part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID },
    ])
    expect(refs[assemblyBuiltinEntityKey(ASSEMBLY_ORIGIN_ID)]).toEqual([
      { part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_ORIGIN_ID },
    ])
  })

  it('a bundle cached before Stage 7 offers no part picks, only the built-ins', () => {
    const refs = buildEntityMateRefs({ h1: [mesh(0)] })  // no entityAnchors
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)]).toBeUndefined()
    expect(refs[assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID)]).toBeDefined()
  })

  it('indexes several bodies of one part separately', () => {
    const refs = buildEntityMateRefs({
      h1: [
        withAnchors(0, { faces: [['f0']], edges: [], vertices: [] }),
        withAnchors(3, { faces: [['f9']], edges: [], vertices: [] }),
      ],
    })
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)]).toEqual([{ part: 'h1', anchor: 'f0' }])
    expect(refs[assemblyEntityKey('h1', 1, 'face', 0)]).toEqual([{ part: 'h1', anchor: 'f9' }])
  })

  it('a composite leaf offers its path-prefixed anchor under the top handle', () => {
    // The worker returns one handle per top-level instance; a sub-assembly's
    // bodies carry the child path in their ids. A pick must name the top handle
    // (what moves) and the path-prefixed anchor (what was picked).
    const refs = buildEntityMateRefs({
      sub: [withAnchors(0, { faces: [['child/a0']], edges: [], vertices: [] })],
    })
    expect(refs[assemblyEntityKey('sub', 0, 'face', 0)]).toEqual([
      { part: 'sub', anchor: 'child/a0' },
    ])
  })

  it('stamps the authoring descriptor table onto each part ref, and none on a built-in', () => {
    const descriptor: MateAnchorDescriptor = {
      geom_hash: '@gdf|0,0,0', kind: 'plane', created_by: 'feat1', point: [0, 0, 0],
    }
    const refs = buildEntityMateRefs(
      { h1: [withAnchors(0, { faces: [['f0']], edges: [], vertices: [] })] },
      { h1: { f0: descriptor } },
    )
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)]).toEqual([
      { part: 'h1', anchor: 'f0', anchor_descriptor: descriptor },
    ])
    expect(refs[assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID)]).toEqual([
      { part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID },
    ])
  })

  it('omits the descriptor when the table names nothing for that anchor', () => {
    const refs = buildEntityMateRefs(
      { h1: [withAnchors(0, { faces: [['f0']], edges: [], vertices: [] })] },
      { h1: {} },
    )
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)]).toEqual([{ part: 'h1', anchor: 'f0' }])
  })
})

describe('buildEntityRevealRefs', () => {
  // One box face owning f0, boundary edges 0..3 in walk order, and four
  // corner vertices 0..3 reached through each edge's two ends.
  const boxFace = () => ({
    ...mesh(0),
    entityAnchors: {
      faces: [['f0']],
      edges: [['e0'], ['e1'], ['e2'], ['e3']],
      vertices: [['v0'], ['v1'], ['v2'], ['v3']],
    },
    faces: [{ centroid: [0, 0, 0] as [number, number, number], face_edges: [0, 1, 2, 3] }],
    edgeVertices: [[0, 1], [1, 2], [2, 3], [3, 0]] as [number, number][],
  })

  it('a box face reveals its own ref, then 4 edge refs, then 4 corner refs with no duplicates', () => {
    const refs = buildEntityRevealRefs({ h1: [boxFace()] })
    const faceRefs = refs[assemblyEntityKey('h1', 0, 'face', 0)]
    expect(faceRefs.map(r => r.anchor)).toEqual([
      'f0', 'e0', 'e1', 'e2', 'e3', 'v0', 'v1', 'v2', 'v3',
    ])
    expect(new Set(faceRefs.map(r => r.anchor)).size).toBe(faceRefs.length)
  })

  it('appears once when the walk visits an edge twice and two edges share a vertex', () => {
    const part = boxFace()
    part.faces[0].face_edges = [0, 0, 1]
    const refs = buildEntityRevealRefs({ h1: [part] })
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)].map(r => r.anchor)).toEqual([
      'f0', 'e0', 'e1', 'v0', 'v1', 'v2',
    ])
  })

  it('an edge reveals its own refs then its two vertices, and a vertex reveals 1', () => {
    const refs = buildEntityRevealRefs({ h1: [boxFace()] })
    expect(refs[assemblyEntityKey('h1', 0, 'edge', 1)].map(r => r.anchor)).toEqual(['e1', 'v1', 'v2'])
    expect(refs[assemblyEntityKey('h1', 0, 'vertex', 2)].map(r => r.anchor)).toEqual(['v2'])
  })

  it('reveals an arc edge centre then midpoint before its ends', () => {
    const part = boxFace()
    part.entityAnchors.edges[0] = ['e0c', 'e0m']
    const refs = buildEntityRevealRefs({ h1: [part] })
    expect(refs[assemblyEntityKey('h1', 0, 'edge', 0)].map(r => r.anchor)).toEqual([
      'e0c', 'e0m', 'v0', 'v1',
    ])
  })

  it('skips a hidden seam edge and its vertices, and an anchor-less spline edge', () => {
    const part = { ...boxFace(), hiddenEdges: [4], hiddenVertices: [4] }
    part.entityAnchors.edges.push(['e4'], [])
    part.entityAnchors.vertices.push(['v4'], ['v5'], [], [])
    part.faces[0].face_edges.push(4, 5)
    part.edgeVertices.push([4, 5], [6, 7])
    const refs = buildEntityRevealRefs({ h1: [part] })
    expect(refs[assemblyEntityKey('h1', 0, 'edge', 4)]).toBeUndefined()
    expect(refs[assemblyEntityKey('h1', 0, 'edge', 5)]).toBeUndefined()
    expect(refs[assemblyEntityKey('h1', 0, 'vertex', 4)]).toBeUndefined()
    const faceAnchors = refs[assemblyEntityKey('h1', 0, 'face', 0)].map(r => r.anchor)
    expect(faceAnchors).not.toContain('e4')
    expect(faceAnchors).not.toContain('v4')
    expect(faceAnchors).not.toContain('v5')
  })

  it('a bundle without edgeVertices reveals the face and its edges only', () => {
    const part = { ...boxFace(), edgeVertices: undefined }
    const refs = buildEntityRevealRefs({ h1: [part] })
    expect(refs[assemblyEntityKey('h1', 0, 'face', 0)].map(r => r.anchor)).toEqual([
      'f0', 'e0', 'e1', 'e2', 'e3',
    ])
    expect(refs[assemblyEntityKey('h1', 0, 'edge', 1)].map(r => r.anchor)).toEqual(['e1'])
  })

  it('stamps descriptors onto reveal refs, and leaves entityMateRefs to own refs only', () => {
    const descriptor: MateAnchorDescriptor = {
      geom_hash: '@u|e1', kind: 'line', created_by: 'f1', point: [0, 0, 0],
    }
    const parts = { h1: [boxFace()] }
    const reveal = buildEntityRevealRefs(parts, { h1: { e1: descriptor } })
    expect(reveal[assemblyEntityKey('h1', 0, 'face', 0)]
      .find(r => r.anchor === 'e1')?.anchor_descriptor).toBe(descriptor)

    const mate = buildEntityMateRefs(parts)
    expect(mate[assemblyEntityKey('h1', 0, 'face', 0)]).toEqual([{ part: 'h1', anchor: 'f0' }])
    expect(mate[assemblyEntityKey('h1', 0, 'edge', 1)]).toEqual([{ part: 'h1', anchor: 'e1' }])
  })
})
