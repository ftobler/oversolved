// @vitest-environment node
//
// The outliner splits an original edge into pieces wherever a silhouette meets
// it: the cylinder's cap circles are split at the silhouette ends, so one edge
// becomes several HLR pieces. Identity is the ORIGINAL edge's minted query, and
// every piece must resolve to that one row. This is the common case for a
// revolved body, not an edge case (oversolved-occt-hlr.md).

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

describeReal('split HLR pieces keep the original edge (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('every piece of a split cap circle maps to the cap circle query', async () => {
    const { spec } = (await fixtureSpecs()).cylinder
    const result = await projectViews(spec, undefined, [FRAMES.front], [], 1)
    expect(result).not.toBeNull()
    const dvp = decodeDvp(result!.projections[0]!)

    const capRows = dvp.edges
      .map((edge, index) => ({ edge, index }))
      .filter(({ edge }) => edge.geom.kind === 'circle' || edge.geom.kind === 'arc')
    expect(capRows.length, 'a Y-axis cylinder exposes its two cap circles').toBeGreaterThanOrEqual(2)

    // The front frame maps model (x, y, z) to view (x, y): toViewer is +Z and
    // x_dir is +X, so the view y axis is +Y. A cap circle in the XZ plane is
    // seen edge-on and projects onto the line y = cy, spanning |x - cx| <= r.
    const toViewer = [-dvp.frame.dir[0], -dvp.frame.dir[1], -dvp.frame.dir[2]]
    const yDir = [
      toViewer[1] * dvp.frame.x_dir[2] - toViewer[2] * dvp.frame.x_dir[1],
      toViewer[2] * dvp.frame.x_dir[0] - toViewer[0] * dvp.frame.x_dir[2],
      toViewer[0] * dvp.frame.x_dir[1] - toViewer[1] * dvp.frame.x_dir[0],
    ]
    const project = (point: readonly number[]): [number, number] => [
      point[0] * dvp.frame.x_dir[0] + point[1] * dvp.frame.x_dir[1] + point[2] * dvp.frame.x_dir[2],
      point[0] * yDir[0] + point[1] * yDir[1] + point[2] * yDir[2],
    ]

    let splitTotal = 0
    for (const { edge, index } of capRows) {
      if (edge.geom.kind !== 'circle' && edge.geom.kind !== 'arc') continue
      const pieces = dvp.segments.filter((segment) => segment.sourceKind === 0 && segment.source === index)
      expect(pieces.length, `cap circle ${index} must have pieces`).toBeGreaterThan(0)
      if (pieces.length === 1) continue
      const [cx, cy] = project(edge.geom.center)
      const radius = edge.geom.radius
      for (const piece of pieces) {
        // Every piece carries the original edge's query through its table row.
        expect(dvp.edges[piece.source].query).toBe(edge.query)
        expect(piece.curve).toBe(0)
        const [x0, y0, x1, y1] = piece.params
        for (const [x, y] of [[x0, y0], [x1, y1]] as const) {
          // The piece lies on the cap circle's projected diameter line...
          expect(Math.abs(y - cy), 'piece leaves the cap circle plane').toBeLessThan(1e-6)
          const span = Math.hypot(x - cx, y - cy)
          // ...and every endpoint is a split point on the rim or the projected
          // centre where the two silhouette halves meet.
          expect(Math.abs(span) < 1e-6 || Math.abs(span - radius) < 1e-6, 'endpoint is not on the circle projection').toBe(true)
        }
      }
      splitTotal += pieces.length
    }
    // A split really happened: the cap circles contribute several pieces, not
    // one each. (Two caps at two silhouette ends give at least four.)
    expect(splitTotal).toBeGreaterThan(capRows.length)
  })
})
