// @vitest-environment node
//
// R7: a periodic face's seam is display-only. The viewport drops it, so the
// projection must drop it by the same rule, never by a second one. The seam is
// still in the raw HLR output (as a sewn piece); this checks it was there to
// drop, that no DVP edge row or segment names it, and that silhouettes survive.

import { beforeAll, describe, expect, it } from 'vitest'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { SharedHarness } from '../../occ/sharedHarness'
import { projectShapes, segmentParams } from '../../occ/hlr'
import type { OccShape } from '../../occ/occTypes'
import type { PartResult } from '../../../types/cad'
import { HLR_SEWN } from '../types'
import { sourceTableForBody } from '../sourceTables'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import type { DvpProjection } from '../dvpCodec'
import { FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

interface Built {
  response: ReturnType<SharedHarness['run']>
  part: PartResult
  solid: OccShape
}

describe.skipIf(!oc || !solveBytes)('display-only seam drop (real OCC)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  function build(spec: Record<string, unknown>, bodyId = 'body_ex1'): Built {
    const response = h.run(spec)
    const state = response._build_state
    const last = state.feature_order[state.feature_order.length - 1]
    const store = state.checkpoints[last].body_store_snapshot as Record<string, { shape: unknown }>
    const shape = store[bodyId].shape
    if (shape == null) throw new Error(`${bodyId} has no shape`)
    return { response, part: (response.bodies as Record<string, PartResult>)[bodyId], solid: h.table.get<OccShape>(shape as never) }
  }

  function hiddenQueries(built: Built): Set<string> {
    const out = new Set<string>()
    for (const index of built.part.hidden_edges ?? []) {
      const query = built.part.edge_queries?.[index]
      if (query !== undefined && query !== '') out.add(query)
    }
    return out
  }

  async function decodeFirst(spec: Record<string, unknown>, views = [FRAMES.front]): Promise<DvpProjection> {
    const result = await projectViews(spec, undefined, views, [], 1)
    expect(result).not.toBeNull()
    return decodeDvp(result!.projections[0])
  }

  it('drops the cylinder seam the viewport hides, and keeps its outlines', async () => {
    const { spec } = (await fixtureSpecs()).cylinder
    const built = build(spec)
    const hidden = hiddenQueries(built)
    expect(hidden.size, 'the cylinder must expose a hidden seam edge').toBeGreaterThan(0)

    const scope = new DisposeScope()
    try {
      const raw = projectShapes(oc!, scope, [built.solid], FRAMES.front, {
        algo: 'exact', hidden: true, smooth: true, sewn: true, outline: true,
      })
      const table = sourceTableForBody(oc!, scope, built.solid, { ...built.part, id: 'body_ex1' }, 0)
      // The raw run really did emit the seam: a sewn piece whose edge is hidden.
      let seamPieces = 0
      for (let i = 0; i < raw.segClass.length; i++) {
        if ((raw.segClass[i] & HLR_SEWN) === 0 || raw.segSourceKind[i] !== 0) continue
        const edge = table.edgeByCanon[raw.segSource[i]]
        const query = edge >= 0 ? table.edgeQueries[edge] : undefined
        if (query !== undefined && hidden.has(query)) seamPieces++
        segmentParams(raw, i)  // a malformed piece still refuses here
      }
      expect(seamPieces, 'the raw projection carries the seam').toBeGreaterThan(0)
    } finally {
      scope.dispose()
    }

    const dvp = await decodeFirst(spec)
    for (const edge of dvp.edges) {
      expect(hidden.has(edge.query), `DVP edge row names a hidden seam: ${edge.query}`).toBe(false)
    }
    for (const segment of dvp.segments) {
      if (segment.sourceKind !== 0) continue
      const row = dvp.edges[segment.source]
      expect(hidden.has(row.query), 'a segment references the hidden seam').toBe(false)
    }
    expect(dvp.segments.some((s) => s.sourceKind === 1), 'the silhouettes survive').toBe(true)
  })

  it('drops the hole seam of box-hole without emptying any view', async () => {
    const { spec } = (await fixtureSpecs())['box-hole']
    const built = build(spec)
    const hidden = hiddenQueries(built)
    expect(hidden.size, 'the bore must expose a hidden seam edge').toBeGreaterThan(0)

    for (const view of [FRAMES.top, FRAMES.right, FRAMES.iso]) {
      const dvp = await decodeFirst(spec, [view])
      expect(dvp.segments.length, 'a view must never be silently empty').toBeGreaterThan(0)
      for (const edge of dvp.edges) expect(hidden.has(edge.query)).toBe(false)
      for (const segment of dvp.segments) {
        if (segment.sourceKind !== 0) continue
        expect(hidden.has(dvp.edges[segment.source].query)).toBe(false)
      }
    }
  })
})
