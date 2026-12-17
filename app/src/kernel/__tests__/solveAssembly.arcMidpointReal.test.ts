// @vitest-environment node
//
// Real solver + real bundle extraction: an arc's midpoint anchor (the second,
// point-kind anchor on the edge) resolves through the bundle and a spherical
// mate places the other part's vertex on it. A fixed mate on that same part
// point anchor is refused by the axis guard (point anchors carry only a
// placeholder axis, as assemblyFrameAnchors.test.ts pins) rather than reaching
// the solver.

import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { solveAssembly } from '../solveAssembly'
import { bundleCachePut } from '../bundleCache'
import { toPartBundle, type PartBundle } from '../partBundle'
import { loadPkgNodeExport, PKG_MATE } from '../../wasm-kernel/loadPkgNode'
import {
  makeRelay, identityTransform, translationTransform, freshDb,
} from '../solveAssemblyTestUtils'
import type { PartResult } from '../../types/cad'

const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
const describeReal = solveMate ? describe : describe.skip

function makeQuery(ids: string[], typeRestriction: string): string {
  const hexLengths = ids.map(id => id.length.toString(16)).join(',')
  return `?${hexLengths};${ids.join('')}:${typeRestriction}`
}

const ARC_QUERY = makeQuery(['@u|e:arc'], 'edge')
const VERTEX_QUERY = makeQuery(['@u|v:0'], 'vertex')

function arcPart(): PartResult {
  return {
    id: 'body1', created_by: 'sk1', modified_by: [],
    edges: [{
      kind: 'arc', center: [0, 0, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0],
      angle_start: 0, angle_end: Math.PI / 2,
    }],
    edge_queries: [ARC_QUERY],
    edge_vertices: [[0, 0]],
  }
}

function vertexPart(): PartResult {
  return {
    id: 'body1', created_by: 'sk1', modified_by: [],
    vertices: [[0, 0, 0]],
    vertex_queries: [VERTEX_QUERY],
  }
}

function anchorIdsOf(bundle: PartBundle, kind: 'circle' | 'point'): string[] {
  return Object.entries(bundle.anchors)
    .filter(([, anchor]) => anchor.kind === kind && anchor.geom_hash.startsWith('@u|'))
    .map(([id]) => id)
}

const parts = [
  { handle: 'p1', doc_id: 'doc-a', transform: identityTransform(), fixed: true },
  { handle: 'p2', doc_id: 'doc-b', transform: translationTransform(10, 10, 0) },
]

beforeEach(() => { freshDb() })

describeReal('arc midpoint anchor solve (real mate solver)', () => {
  async function seed(): Promise<{ arcMidId: string; vertexId: string }> {
    const bundleA = toPartBundle('doc-a', '1', { body1: arcPart() })
    const bundleB = toPartBundle('doc-b', '1', { body1: vertexPart() })
    await bundleCachePut(bundleA)
    await bundleCachePut(bundleB)
    const arcMidId = anchorIdsOf(bundleA, 'point')[0]
    const vertexId = anchorIdsOf(bundleB, 'point')[0]
    expect(arcMidId).toBeDefined()
    expect(vertexId).toBeDefined()
    return { arcMidId, vertexId }
  }

  it('a spherical mate places the part on the arc midpoint', async () => {
    const { arcMidId, vertexId } = await seed()
    const { relay, partDocs } = makeRelay()
    partDocs.set('doc-a', { kind: 'part', features: [] })
    partDocs.set('doc-b', { kind: 'part', features: [] })
    const mates = [{
      id: 'm1', kind: 'spherical' as const,
      ref_a: { part: 'p1', anchor: arcMidId },
      ref_b: { part: 'p2', anchor: vertexId },
    }]

    const result = await solveAssembly(parts, { 'doc-a': '1', 'doc-b': '1' }, mates, relay, solveMate!)

    expect(result.status.mates['m1'].stale).toBe(false)
    expect(result.status.mates['m1'].error).toBeUndefined()
    expect(result.status.mates['m1'].residual!).toBeLessThan(1e-4)
    const p2 = result.transforms['p2']
    const mid = 5 * Math.SQRT1_2
    expect(p2.tx).toBeCloseTo(mid, 3)
    expect(p2.ty).toBeCloseTo(mid, 3)
    expect(p2.tz).toBeCloseTo(0, 3)
  })

  it('a fixed mate on the real arc midpoint point anchor is refused by the axis guard', async () => {
    const { arcMidId, vertexId } = await seed()
    const { relay, partDocs } = makeRelay()
    partDocs.set('doc-a', { kind: 'part', features: [] })
    partDocs.set('doc-b', { kind: 'part', features: [] })
    // The arc midpoint is a point anchor with a placeholder axis, so a fixed
    // mate (which reads the axis) must refuse it instead of welding about the
    // invented direction. The wider guard is pinned in assemblyFrameAnchors.
    const mates = [{
      id: 'm1', kind: 'fixed' as const,
      ref_a: { part: 'p1', anchor: arcMidId },
      ref_b: { part: 'p2', anchor: vertexId },
    }]

    const result = await solveAssembly(parts, { 'doc-a': '1', 'doc-b': '1' }, mates, relay, solveMate!)

    expect(result.status.mates['m1'].stale).toBe(true)
    expect(result.status.mates['m1'].error).toContain('axis')
  })
})
