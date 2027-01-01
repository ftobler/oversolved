// @vitest-environment node
//
// R9: model geometry enters the drawing at the projection boundary scaled to
// millimetres. The DVP carries the scale (25.4 for an inch part, 1 otherwise)
// and every 3D parameter stays in document units, so Rust applies one scale to
// one frame and no encoder has to know a part's unit.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

describeReal('unit scale at the projection boundary (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('an inch part carries 25.4 and keeps its params in inches', async () => {
    const { spec } = (await fixtureSpecs())['inch-plate']
    const result = await projectViews(spec, undefined, [FRAMES.front], [], 25.4)
    expect(result).not.toBeNull()
    const dvp = decodeDvp(result!.projections[0]!)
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
    // The frame is the model frame (inch units), not a scaled one.
    expect(dvp.frame).toEqual({ origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] })

    // Segment 2D params are model units too. Coordinates stay within the 4 x 3
    // inch face; angles (arc/ellipse params) are the only large values.
    for (const segment of dvp.segments) {
      const values = segment.curve === 0
        ? segment.params
        : segment.curve === 1 || segment.curve === 2
          ? segment.params.slice(0, 3)
          : segment.params.slice(1).filter((_, index) => index % 2 === 0)
      for (const value of values) expect(Math.abs(value), `segment ${segment.curve} param ${value}`).toBeLessThan(10)
    }
    const xs = dvp.segments
      .filter((segment) => segment.curve === 0)
      .flatMap((segment) => [segment.params[0], segment.params[2]])
    expect(Math.max(...xs) - Math.min(...xs), 'the 4 inch width is not scaled').toBeCloseTo(4, 9)
  })

  it('a millimetre part carries 1', async () => {
    const { spec } = (await fixtureSpecs()).box
    const result = await projectViews(spec, undefined, [FRAMES.front], [], 1)
    expect(result).not.toBeNull()
    expect(decodeDvp(result!.projections[0]!).unitToMm).toBe(1)
  })
})
