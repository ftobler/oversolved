import { describe, it, expect, beforeEach, vi } from 'vitest'
import { IdRegistry } from '../IdRegistry'
import { VertexIdLayer, VERTEX_LAYER_NAME } from '../VertexIdLayer'
import { rgbToId } from '../idEncoding'

function makeReg() {
  const vertices: [number, number, number][] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ]
  const vertexQueries = ['vtx@A', 'vtx@B', 'vtx@C']
  return { partKey: 'b', vertices, vertexQueries }
}

describe('VertexIdLayer', () => {
  let reg: IdRegistry
  let layer: VertexIdLayer
  beforeEach(() => {
    reg = new IdRegistry()
    layer = new VertexIdLayer(reg)
  })

  it('registers one Points per body', () => {
    layer.registerPart(makeReg())
    expect(layer.partCount()).toBe(1)
    expect(layer.scene.children.length).toBe(1)
    const pts = layer.scene.children[0] as import('three').Points
    expect(pts.geometry.getAttribute('position').count).toBe(3)
  })

  it('allocates one id per vertex query', () => {
    layer.registerPart(makeReg())
    expect(reg.size()).toBe(3)
    for (const q of ['vtx@A', 'vtx@B', 'vtx@C']) {
      expect(reg.lookupKey(VERTEX_LAYER_NAME, q)).toBeDefined()
    }
  })

  it('aColor per vertex decodes to the vertex id', () => {
    layer.registerPart(makeReg())
    const pts = layer.scene.children[0] as import('three').Points
    const aColor = pts.geometry.getAttribute('aColor')
    for (let i = 0; i < 3; i++) {
      const r = Math.round(aColor.getX(i) * 255)
      const g = Math.round(aColor.getY(i) * 255)
      const b = Math.round(aColor.getZ(i) * 255)
      const id = rgbToId(r, g, b)
      const rec = reg.lookup(id)
      expect(rec).toBeDefined()
      expect(rec!.layer).toBe(VERTEX_LAYER_NAME)
    }
  })

  it('position attribute holds the world-space vertex positions', () => {
    layer.registerPart(makeReg())
    const pts = layer.scene.children[0] as import('three').Points
    const pos = pts.geometry.getAttribute('position')
    const expected = [[0, 0, 0], [1, 0, 0], [0, 1, 0]]
    for (let i = 0; i < 3; i++) {
      expect([pos.getX(i), pos.getY(i), pos.getZ(i)]).toEqual(expected[i])
    }
  })

  it('material runs with depthTest=false (vertices always win where drawn)', () => {
    layer.registerPart(makeReg())
    const pts = layer.scene.children[0] as import('three').Points
    const mat = pts.material as import('three').ShaderMaterial
    expect(mat.depthTest).toBe(false)
  })

  it('the B-rep cube form runs with depthTest=true so a face still culls it', () => {
    // The pipeline's vertex layer is this form. It must rank through the depth
    // buffer (face culls a vertex behind it) instead of the point form's
    // always-win escape hatch.
    const cubes = new VertexIdLayer(reg, { cubePixels: 3 })
    cubes.registerPart(makeReg())
    const mesh = cubes.scene.children[0] as import('three').Mesh
    expect((mesh.material as import('three').ShaderMaterial).depthTest).toBe(true)
    cubes.dispose()
  })

  it('skips vertices whose query is missing', () => {
    layer.registerPart({
      partKey: 'partial',
      vertices: [[0, 0, 0], [1, 0, 0]],
      vertexQueries: ['vtx@only'],  // length 1, vertex[1] has no query
    })
    expect(reg.size()).toBe(1)
    const pts = layer.scene.children[0] as import('three').Points
    expect(pts.geometry.getAttribute('position').count).toBe(1)
  })

  it('writes no id for a hidden index and keeps the next vertex on its own pick key', () => {
    // The middle vertex is a closed edge's own vertex (a hole rim dot): no id,
    // no mark, and the third vertex must still resolve to its own query.
    layer.registerPart({
      ...makeReg(),
      perPrimitivePickKeys: true,
      hiddenIndices: new Set([1]),
    })
    expect(reg.size()).toBe(2)
    expect(reg.lookupKey(VERTEX_LAYER_NAME, 'b#vertex#1')).toBeUndefined()
    const third = reg.lookupKey(VERTEX_LAYER_NAME, 'b#vertex#2')!
    expect(reg.lookup(third)!.entityKey).toBe('vtx@C')
    const pts = layer.scene.children[0] as import('three').Points
    expect(pts.geometry.getAttribute('position').count).toBe(2)
  })

  it('excludes vertices with non-finite positions so they cannot mark the origin (g4-H2)', () => {
    // markPosition: axisCell(NaN) buckets at the origin and axisCoincides reads
    // a NaN pair as coincident, so an un-filtered NaN vertex would be offered as
    // a candidate for every click near 0,0,0. Skip it like the face/edge layers.
    layer.registerPart({
      partKey: 'nan',
      vertices: [[0, 0, 0], [NaN, 0, 0], [1, 0, 0]],
      vertexQueries: ['vtx@A', 'vtx@B', 'vtx@C'],
    })
    const pts = layer.scene.children[0] as import('three').Points
    expect(pts.geometry.getAttribute('position').count).toBe(2)  // B dropped
    expect(reg.size()).toBe(2)  // no id allocated for the NaN vertex
    // The origin vertex A is alone at its position, not co-located with B.
    const aId = reg.lookupKey(VERTEX_LAYER_NAME, 'vtx@A')!
    expect(reg.coincidentMarkIds(aId)).toEqual([aId])
  })

  it('frees ids allocated before a mid-loop allocation failure (g4-M1)', () => {
    const realAllocate = reg.allocate.bind(reg)
    let calls = 0
    const spy = vi.spyOn(reg, 'allocate').mockImplementation((layerName, entityKey, pickKey) => {
      if (++calls > 1) throw new Error('IdRegistry: exhausted 24-bit ID space')
      return realAllocate(layerName, entityKey, pickKey)
    })
    expect(() => layer.registerPart(makeReg())).toThrow(/exhausted/)
    spy.mockRestore()
    // Nothing leaked: the first id (and its published mark position) freed back,
    // nothing registered.
    expect(reg.size()).toBe(0)
    expect(layer.scene.children.length).toBe(0)
    // The freed id's mark position is gone too, so a recycled id is not
    // co-located with the orphan.
    reg.bumpCycle()
    const recycled = reg.allocate('sketchVertex', 'elsewhere')
    expect(reg.coincidentMarkIds(recycled)).toEqual([])
  })

  it('unregister removes Points and frees ids', () => {
    layer.registerPart(makeReg())
    layer.unregisterPart('b')
    expect(layer.partCount()).toBe(0)
    expect(reg.size()).toBe(0)
  })

  it('registers no body for an empty vertex list', () => {
    layer.registerPart({ partKey: 'empty', vertices: [], vertexQueries: [] })
    expect(layer.partCount()).toBe(0)
    expect(layer.scene.children.length).toBe(0)
    expect(reg.size()).toBe(0)
  })

  it('registers no body when every vertex is filtered as non-finite', () => {
    // An all-NaN body would otherwise add an empty Points and hand the pipeline
    // a pickable layer with no pixels.
    layer.registerPart({
      partKey: 'all-nan',
      vertices: [[NaN, 0, 0], [0, NaN, 0]],
      vertexQueries: ['vtx@A', 'vtx@B'],
    })
    expect(layer.partCount()).toBe(0)
    expect(layer.scene.children.length).toBe(0)
    expect(reg.size()).toBe(0)
  })

  it('dispose clears every body and the material', () => {
    layer.registerPart(makeReg())
    layer.dispose()
    expect(layer.partCount()).toBe(0)
  })
})
