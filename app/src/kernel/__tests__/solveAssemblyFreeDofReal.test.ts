/**
 * Per-part freedom against the REAL mate solver: the MTR6 `free_dof` bytes
 * decode onto `status.freeDof` per handle, a held part reads 0, a hinged one
 * 1, a part no mate touches 6, and the live entry point measures nothing.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { solveAssembly } from '../solveAssembly'
import { identity } from '@/__tests__/fixtures'
import { bundleCachePut, resetBundleDbConnection } from '../bundleCache'
import { loadPkgNodeExport, PKG_MATE } from '../../wasm-kernel/loadPkgNode'
import { BUNDLE_SCHEMA, type PartBundle } from '../partBundle'
import type { RelayService } from '../worker/solverProtocol'

type SolveMate = (input: Uint8Array) => Uint8Array
const solveMate = loadPkgNodeExport<SolveMate>('solve_mate_bytes', PKG_MATE)
const solveMateLive = loadPkgNodeExport<SolveMate>('solve_mate_bytes_live', PKG_MATE)
const describeReal = solveMate && solveMateLive ? describe : describe.skip

// One triangle with a top face and a Z axis through its origin.
function bundle(doc_id: string): PartBundle {
  return {
    doc_id,
    content_hash: '1',
    schema: BUNDLE_SCHEMA,
    bodies: [{
      mesh: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
        faceIdsPerTriangle: new Uint32Array([0]),
      },
      edges: [],
      entityAnchors: { faces: [], edges: [], vertices: [] },
    }],
    anchors: {
      face: {
        kind: 'plane', point: [0, 0, 5], axis: [0, 0, 1],
        geom_hash: '@gdf|0.000|0.000|5.000|0.000|0.000|1.000', created_by: 'feat1',
      },
      axis: {
        kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1],
        geom_hash: '@gdf|0.000|0.000|0.000|0.000|0.000|1.000', created_by: 'feat1',
      },
    },
  }
}

const relay: RelayService = {
  requestPartDoc: async () => ({ kind: 'part', features: [] }),
  requestBuildBundle: async () => { throw new Error('should not build: bundles are pre-cached') },
}
const revs = { 'doc-a': '1', 'doc-b': '1', 'doc-c': '1' }
const parts = [
  { handle: 'pa', doc_id: 'doc-a', transform: identity(), fixed: true },
  { handle: 'pb', doc_id: 'doc-b', transform: identity() },
  { handle: 'pc', doc_id: 'doc-c', transform: identity() },
]
const weld = {
  id: 'm1', kind: 'fixed' as const, flip: true,
  ref_a: { part: 'pa', anchor: 'face' }, ref_b: { part: 'pb', anchor: 'face' },
}
const hinge = {
  id: 'm1', kind: 'rotating' as const,
  ref_a: { part: 'pa', anchor: 'axis' }, ref_b: { part: 'pb', anchor: 'axis' },
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  resetBundleDbConnection()
  for (const id of ['doc-a', 'doc-b', 'doc-c']) await bundleCachePut(bundle(id))
})

describeReal('per-part freedom with the real mate solver', () => {
  it('reads a welded part as held and an unmated one as fully free', async () => {
    const result = await solveAssembly(parts, revs, [weld], relay, solveMate!)
    expect(result.status.freeDof).toEqual({ pa: 0, pb: 0, pc: 6 })
  })

  it('reads a hinged part as one degree of freedom', async () => {
    const result = await solveAssembly(parts, revs, [hinge], relay, solveMate!)
    expect(result.status.verdict).toBe('underconstrained')
    expect(result.status.freeDof).toEqual({ pa: 0, pb: 1, pc: 6 })
  })

  it('measures nothing on a live tick', async () => {
    const result = await solveAssembly(parts, revs, [hinge], relay, solveMateLive!)
    expect(result.status.freeDof).toEqual({})
  })
})
