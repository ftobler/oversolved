// @vitest-environment node
//
// R9: model geometry enters the drawing at the projection boundary scaled to
// millimetres. The DVP carries the scale (25.4 for an inch part, 1 otherwise)
// and every 3D parameter stays in document units, so Rust applies one scale to
// one frame and no encoder has to know a part's unit.

import { beforeAll, describe, expect, it } from 'vitest'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

describe.skipIf(!oc || !solveBytes)('unit scale at the projection boundary (real OCC)', () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('an inch part carries 25.4 and keeps its params in inches', async () => {
    const { spec } = (await fixtureSpecs())['inch-plate']
    const result = await projectViews(spec, undefined, [FRAMES.front], [], 25.4)
    expect(result).not.toBeNull()
    const dvp = decodeDvp(result!.projections[0])
    expect(dvp.unitToMm).toBe(25.4)

    // The plate is 4 x 3 x 0.5 inch in the document. A boundary that scaled the
    // geometry would read ~101.6 / 76.2 / 12.7 here; document units stay small.
    let maxAbs = 0
    for (const edge of dvp.edges) {
      const geom = edge.geom
      let values: number[]
      switch (geom.kind) {
        case 'line': values = [...geom.start, ...geom.end]; break
        case 'circle':
        case 'arc': values = geom.center; break
        case 'ellipse': values = geom.center; break
        case 'spline': values = geom.points.flat(); break
      }
      for (const value of values) maxAbs = Math.max(maxAbs, Math.abs(value))
    }
    expect(maxAbs).toBeGreaterThan(0)
    expect(maxAbs).toBeLessThan(10)
    expect(dvp.frame.origin).toEqual([0, 0, 0])
  })

  it('a millimetre part carries 1', async () => {
    const { spec } = (await fixtureSpecs()).box
    const result = await projectViews(spec, undefined, [FRAMES.front], [], 1)
    expect(result).not.toBeNull()
    expect(decodeDvp(result!.projections[0]).unitToMm).toBe(1)
  })
})
