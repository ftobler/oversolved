// @vitest-environment node
//
// An inch part beside a millimetre part: the assembly frame is millimetres, so
// the inch B-rep is scaled at placement and both project at the same physical
// size.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { boxDoc, FRAMES, installProjectionKernel, oc, solveBytes } from './projectTestUtils'
import { makeTransform } from '@/utils/transform3d'
import type { AssemblyProjectionPart } from '../types'


describeReal('an assembly of mixed units (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('projects an inch part at the millimetre part scale', async () => {
    const inch = { ...boxDoc(4, 3, 0.5), length_unit: 'inch', id: 'inch' }
    const metric = { ...boxDoc(101.6, 76.2, 12.7), id: 'metric' }
    const parts: AssemblyProjectionPart[] = [
      { path: 'metric', spec: metric, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]) },
      { path: 'inch', spec: inch, transform: makeTransform([120, 0, 0], [0, 0, 0, 1]) },
    ]
    const result = await projectViews({}, undefined, [FRAMES.front], [], 1, { kind: 'assembly', parts })
    expect(result).not.toBeNull()
    const projection = decodeDvp(result!.projections[0]!)
    expect(projection.unitToMm).toBe(1)
    const inchIndexes = projection.bodies
      .map((body, index) => ({ body, index }))
      .filter(entry => entry.body.instancePath === 'inch')
      .map(entry => entry.index)
    expect(inchIndexes).not.toHaveLength(0)
    const xs: number[] = []
    for (const segment of projection.segments) {
      const body = segment.sourceKind === 0
        ? projection.edges[segment.source]?.body
        : projection.faces[segment.source]?.body
      if (body === undefined || !inchIndexes.includes(body)) continue
      if (segment.curve !== 0) continue
      const [x0, , x1] = segment.params
      xs.push(x0, x1)
    }
    expect(xs.length).toBeGreaterThan(0)
    // Four inches is 101.6 mm, not 4 mm.
    expect(Math.min(...xs)).toBeGreaterThan(120 - 1e-6)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(101.6, 4)
  }, 180_000)
})
