// The flat mesh request without OCC: the worker's cache contract (a repeat is a
// hit, a K change and a cut are misses, both through the key) and the request
// handler's reply/refusal arms.

import { describe, expect, it, vi } from 'vitest'
import { FlatMeshCache, flatMeshKey } from '@/kernel/sheet/flatMeshCache'
import type { FlatMeshPayload } from '@/kernel/sheet/flatMesh'
import { handleFlatMeshRequest } from '@/kernel/worker/solverWorker'

function mesh(tag = 0): FlatMeshPayload {
  return {
    positions: new Float32Array([tag, 0, 0]),
    normals: new Float32Array(3),
    indices: new Uint32Array([0, 0, 0]),
    triangle_to_face: Int32Array.from([tag]),
    edges: [],
    edge_to_index: Int32Array.from([]),
    bendLines: [],
    formMarkers: [],
    thickness: 2,
    normal: [0, 0, 1],
  }
}

const base = { meshRev: 'rev1', seed: 'k:0.44', model: 'model-a' }

describe('flatMeshKey', () => {
  it('is stable for the same parts', () => {
    expect(flatMeshKey(base)).toBe(flatMeshKey({ ...base }))
  })

  it('moves with the mesh revision (a cut)', () => {
    expect(flatMeshKey({ ...base, meshRev: 'rev2' })).not.toBe(flatMeshKey(base))
  })

  it('moves with the seed (a K change)', () => {
    expect(flatMeshKey({ ...base, seed: 'k:0.5' })).not.toBe(flatMeshKey(base))
  })

  it('moves with the model (a re-recognition the mesh cannot see)', () => {
    expect(flatMeshKey({ ...base, model: 'model-b' })).not.toBe(flatMeshKey(base))
  })
})

describe('FlatMeshCache', () => {
  it('builds once and serves a repeat request from the cache', () => {
    const cache = new FlatMeshCache()
    const build = vi.fn(() => mesh(1))
    const key = flatMeshKey(base)
    expect(cache.resolve('body1', key, build)).toBe(cache.resolve('body1', key, build))
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('misses after a K change', () => {
    const cache = new FlatMeshCache()
    const build = vi.fn(() => mesh(1))
    cache.resolve('body1', flatMeshKey(base), build)
    cache.resolve('body1', flatMeshKey({ ...base, seed: 'k:0.5' }), build)
    expect(build).toHaveBeenCalledTimes(2)
  })

  it('misses after a cut (a new mesh revision)', () => {
    const cache = new FlatMeshCache()
    const build = vi.fn(() => mesh(1))
    cache.resolve('body1', flatMeshKey(base), build)
    cache.resolve('body1', flatMeshKey({ ...base, meshRev: 'rev2' }), build)
    expect(build).toHaveBeenCalledTimes(2)
  })

  it('is empty after clear', () => {
    const cache = new FlatMeshCache()
    cache.resolve('body1', flatMeshKey(base), () => mesh(1))
    cache.clear()
    expect(cache.has('body1')).toBe(false)
  })

  it('does not cache a throw', () => {
    const cache = new FlatMeshCache()
    expect(() => cache.resolve('body1', 'k', () => { throw new Error('no sheet') })).toThrow('no sheet')
    expect(cache.has('body1')).toBe(false)
  })
})

describe('handleFlatMeshRequest', () => {
  it('answers the body id with the flat mesh', async () => {
    const engine = vi.fn(async () => mesh(2))
    const response = await handleFlatMeshRequest({ id: 9, kind: 'flat_mesh', bodyId: 'body1' }, engine)
    expect(engine).toHaveBeenCalledWith('body1')
    expect(response).toEqual({ id: 9, ok: true, mesh: mesh(2) })
  })

  it('turns a refusal into the worker error arm, keeping the sentence', async () => {
    const response = await handleFlatMeshRequest(
      { id: 10, kind: 'flat_mesh', bodyId: 'gone' },
      async () => { throw new Error('the flat view names no body of the last solve') },
    )
    expect(response).toEqual({ id: 10, ok: false, error: 'the flat view names no body of the last solve' })
  })
})
