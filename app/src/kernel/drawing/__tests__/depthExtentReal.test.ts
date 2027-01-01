// @vitest-environment node
//
// The depth extent along a view normal, against real OCC: exact on round faces
// and across an assembly, so a local cut's typed depth starts at the true front.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { decodeDvp } from '../dvpCodec'
import { projectViews } from '../projectViews'
import { FRAMES, blocksAlongX, boxDoc, circleSketch, extrude, halfCircleProfile, axisSketch, installProjectionKernel, oc, revolve, solveBytes } from './projectTestUtils'
import { makeTransform } from '@/utils/transform3d'

const SPHERE = { features: [halfCircleProfile('skp', 5), axisSketch('skax'), revolve('skp', 'skax', 'rv1')] }
const CYLINDER_SIDE = {
  features: [circleSketch('skc', 0, 0, 10, '@builtin_plane_front'), extrude('skc', 'ex1', 20)],
}

async function extentOf(
  spec: Record<string, unknown>,
  frame = FRAMES.front,
  assembly?: Parameters<typeof projectViews>[5],
): Promise<{ near: number; far: number }> {
  const result = await projectViews(spec, undefined, [frame], [], 1, assembly)
  if (result === null) throw new Error('OCC unavailable')
  const view = decodeDvp(result.projections[0]!)
  return { near: view.depthNear, far: view.depthFar }
}


describeReal('the projection depth extent', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => installProjectionKernel())

  it('reads the near and far depth of a box on each axis', async () => {
    expect(await extentOf(boxDoc(10, 20, 30), FRAMES.front)).toEqual({ near: 30, far: 0 })
    expect(await extentOf(boxDoc(10, 20, 30), FRAMES.right)).toEqual({ near: 10, far: 0 })
    expect(await extentOf(boxDoc(10, 20, 30), FRAMES.top)).toEqual({ near: 20, far: 0 })
  }, 60_000)

  it('is exact on a sphere seen from any side', async () => {
    for (const frame of [FRAMES.front, FRAMES.right, FRAMES.top, FRAMES.iso]) {
      const { near, far } = await extentOf(SPHERE, frame)
      expect(near).toBeCloseTo(5, 6)
      expect(far).toBeCloseTo(-5, 6)
    }
  }, 60_000)

  it('is exact on a cylinder lying on its side', async () => {
    // The cylinder axis is +Z; seen from the front it shows its full length,
    // seen from the right the radius along X.
    expect(await extentOf(CYLINDER_SIDE, FRAMES.front)).toEqual({ near: 20, far: 0 })
    const side = await extentOf(CYLINDER_SIDE, FRAMES.right)
    expect(side.near).toBeCloseTo(5, 6)
    expect(side.far).toBeCloseTo(-5, 6)
    const top = await extentOf(CYLINDER_SIDE, FRAMES.top)
    expect(top.near).toBeCloseTo(5, 6)
    expect(top.far).toBeCloseTo(-5, 6)
  }, 60_000)

  it('measures only the bodies a part view filters to', async () => {
    const blocks = blocksAlongX(0, 20)
    expect(await extentOf(blocks, FRAMES.right)).toEqual({ near: 30, far: 0 })
    const filtered = await extentOf(blocks, { ...FRAMES.right, bodies: ['body_ex0'] })
    expect(filtered).toEqual({ near: 10, far: 0 })
  }, 60_000)

  it('spans every placed part of an assembly, or only the instances the view shows', async () => {
    const parts = [
      { path: 'near', spec: { ...boxDoc(10, 10, 10), id: 'part-a' }, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]) },
      { path: 'far', spec: { ...boxDoc(10, 10, 10), id: 'part-b' }, transform: makeTransform([0, 0, 10], [0, 0, 0, 1]) },
    ]
    const extent = await extentOf({}, FRAMES.front, { kind: 'assembly', parts })
    expect(extent).toEqual({ near: 20, far: 0 })
    const filtered = await extentOf(
      {},
      { ...FRAMES.front, instances: ['near'] },
      { kind: 'assembly', parts },
    )
    expect(filtered).toEqual({ near: 10, far: 0 })
  }, 60_000)
})
