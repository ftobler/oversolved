// A reference's borrowed axis (`axis_anchor`) at the solve boundary: an
// axis-reading mate on a point takes the source's axis, a source that no
// longer resolves stales the ref, and tangential/spherical ignore it.
import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { solveAssembly, type MateSpec } from '../solveAssembly'
import { bundleCachePut } from '../bundleCache'
import { mateSolveKey } from '@/utils/mateSolveKey'
import {
  makeRelay, makeAxialBundle, identityTransform, translationTransform, makeEchoSolver, freshDb,
} from '../solveAssemblyTestUtils'

beforeEach(() => { freshDb() })

// a1 is a plane, a2 a vertex point, in both parts.
async function solve(mates: MateSpec[]) {
  const { relay, partDocs } = makeRelay()
  partDocs.set('doc-a', { kind: 'part', features: [] })
  partDocs.set('doc-b', { kind: 'part', features: [] })
  await bundleCachePut(makeAxialBundle('doc-a', '1'))
  await bundleCachePut(makeAxialBundle('doc-b', '1'))
  const parts = [
    { handle: 'p1', doc_id: 'doc-a', transform: identityTransform(), fixed: true },
    { handle: 'p2', doc_id: 'doc-b', transform: translationTransform(5, 0, 0) },
  ]
  return solveAssembly(parts, { 'doc-a': '1', 'doc-b': '1' }, mates, relay, makeEchoSolver())
}

function mate(kind: string, refB: MateSpec['ref_b']): MateSpec {
  return { id: 'm1', kind, ref_a: { part: 'p1', anchor: 'a1' }, ref_b: refB }
}

describe('solveAssembly axis_anchor', () => {
  it('refuses a bare vertex on a fixed mate with advice to pick it from a face or edge', async () => {
    const result = await solve([mate('fixed', { part: 'p2', anchor: 'a2' })])
    expect(result.status.mates.m1).toMatchObject({
      stale: true,
      error: 'a fixed mate needs an axis: pick this point from a face or edge so it takes that axis',
    })
  })

  it('solves the same fixed mate when the vertex borrows a face axis', async () => {
    const result = await solve([mate('fixed', { part: 'p2', anchor: 'a2', axis_anchor: 'a1' })])
    expect(result.status.mates.m1).toMatchObject({ stale: false })
    expect(result.status.mates.m1.error).toBeUndefined()
  })

  it('re-finds a re-minted axis source by its descriptor', async () => {
    const result = await solve([mate('fixed', {
      part: 'p2', anchor: 'a2', axis_anchor: 'a_old',
      axis_descriptor: { geom_hash: '@gdf|a1', kind: 'plane', created_by: 'feat1', point: [0, 0, 0] },
    })])
    expect(result.status.mates.m1).toMatchObject({ stale: false })
  })

  it('stales the ref whose axis source no longer resolves', async () => {
    const result = await solve([mate('fixed', { part: 'p2', anchor: 'a2', axis_anchor: 'gone' })])
    expect(result.status.mates.m1).toMatchObject({ stale: true, staleRefs: ['ref_b'] })
  })

  it('refuses a source that itself has no axis', async () => {
    const result = await solve([mate('fixed', { part: 'p2', anchor: 'a2', axis_anchor: 'a2' })])
    expect(result.status.mates.m1.error).toMatch(/needs an axis/)
  })

  it('tangential and spherical ignore axis_anchor, even a dead one', async () => {
    for (const kind of ['tangential', 'spherical']) {
      const bare = await solve([mate(kind, { part: 'p2', anchor: 'a1' })])
      const stamped = await solve([mate(kind, { part: 'p2', anchor: 'a1', axis_anchor: 'gone' })])
      expect(stamped.status.mates.m1.stale).toBe(bare.status.mates.m1.stale)
      expect(stamped.status.mates.m1.staleRefs).toBeUndefined()
      expect(stamped.status.mates.m1.error).toBe(bare.status.mates.m1.error)
    }
  })

  it('mateSolveKey changes when only axis_anchor changes', () => {
    const bare = mate('fixed', { part: 'p2', anchor: 'a2' })
    const fromFace = mate('fixed', { part: 'p2', anchor: 'a2', axis_anchor: 'a1' })
    const fromOther = mate('fixed', { part: 'p2', anchor: 'a2', axis_anchor: 'a3' })
    expect(mateSolveKey(fromFace)).not.toBe(mateSolveKey(bare))
    expect(mateSolveKey(fromFace)).not.toBe(mateSolveKey(fromOther))
  })
})
