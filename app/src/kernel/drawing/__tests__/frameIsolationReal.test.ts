// @vitest-environment node
//
// One bad frame does not fail its siblings: the good frame still draws, the
// failed frame carries a named error, and the shared resolutions survive.

import { beforeAll, expect, it, vi } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { decodeDvp } from '../dvpCodec'
import { projectViews } from '../projectViews'
import { FRAMES, boxDoc, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

vi.mock('../../occ/hlr', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../occ/hlr')>()
  return {
    ...real,
    projectShapes: (...args: Parameters<typeof real.projectShapes>) => {
      if (args[3].dir[1] !== 0) throw new Error('forced frame failure')
      return real.projectShapes(...args)
    },
  }
})

describeReal('per-frame projection isolation (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('keeps the good frame and reports only the failed frame', async () => {
    const spec = boxDoc(20, 20, 20)
    const result = await projectViews(spec, undefined, [FRAMES.front, FRAMES.top], [], 1)
    expect(result).not.toBeNull()
    expect(result!.projections).toHaveLength(2)
    expect(result!.projections[1]!).toBeNull()
    expect(result!.errors).toEqual([{
      frame: 1,
      code: 'projection-failed',
      message: expect.stringContaining('forced frame failure'),
    }])
    const bytes = result!.projections[0]!
    expect(bytes).toBeInstanceOf(Uint8Array)
    const decoded = decodeDvp(bytes!)
    expect(decoded.bodies).toHaveLength(1)
    expect(decoded.segments.length).toBeGreaterThan(0)
    expect(result!.notes.filter(note => note.frame === 1)).toEqual([])
  }, 120_000)
})
