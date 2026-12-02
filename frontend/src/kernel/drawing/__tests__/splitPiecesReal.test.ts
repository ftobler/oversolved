// @vitest-environment node
//
// The outliner splits an original edge into pieces wherever a silhouette meets
// it: the cylinder's cap circles are split at the silhouette ends, so one edge
// becomes several HLR pieces. Identity is the ORIGINAL edge's minted query, and
// every piece must resolve to that one row. This is the common case for a
// revolved body, not an edge case (oversolved-occt-hlr.md).

import { beforeAll, describe, expect, it } from 'vitest'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

describe.skipIf(!oc || !solveBytes)('split HLR pieces keep the original edge (real OCC)', () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('every piece of a split cap circle maps to the cap circle query', async () => {
    const { spec } = (await fixtureSpecs()).cylinder
    const result = await projectViews(spec, undefined, [FRAMES.front], [], 1)
    expect(result).not.toBeNull()
    const dvp = decodeDvp(result!.projections[0])

    const capRows = dvp.edges
      .map((edge, index) => ({ edge, index }))
      .filter(({ edge }) => edge.geom.kind === 'circle' || edge.geom.kind === 'arc')
    expect(capRows.length, 'a Y-axis cylinder exposes its two cap circles').toBeGreaterThanOrEqual(2)

    let splitTotal = 0
    for (const { edge, index } of capRows) {
      const pieces = dvp.segments.filter((segment) => segment.sourceKind === 0 && segment.source === index)
      expect(pieces.length, `cap circle ${index} must have pieces`).toBeGreaterThan(0)
      // Every piece carries the original edge's query through its table row.
      for (const piece of pieces) {
        expect(dvp.edges[piece.source].query).toBe(edge.query)
      }
      splitTotal += pieces.length
    }
    // A split really happened: the cap circles contribute several pieces, not
    // one each. (Two caps at two silhouette ends give at least four.)
    expect(splitTotal).toBeGreaterThan(capRows.length)
  })
})
