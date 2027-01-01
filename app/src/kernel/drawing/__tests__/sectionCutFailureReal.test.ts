// @vitest-environment node
/**
 * A body the kernel cannot cut stays in the section view whole, and the view
 * says so by the body's name. The boolean is made to fail here, since no part
 * is known that breaks it reliably.
 */

import { beforeAll, expect, it, vi } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { makeTransform } from '@/utils/transform3d'
import { decodeDvp } from '../dvpCodec'
import { projectViews } from '../projectViews'
import type { ViewFrame } from '../types'
import { FRAMES, blocksAlongX, boxDoc, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

vi.mock('../../occ/booleans', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../occ/booleans')>()
  return {
    ...real,
    booleanWithDiff: (...args: Parameters<typeof real.booleanWithDiff>) => {
      if (args[4] === 'cut') throw new Error('forced failure')
      return real.booleanWithDiff(...args)
    },
  }
})

const CUT_AT_X_25: ViewFrame = { ...FRAMES.right, section: { origin: [25, 0, 0], normal: [1, 0, 0] } }

describeReal('section cut failure (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('keeps the body whole and names it on the view', async () => {
    const spec = { ...blocksAlongX(0, 20, 40), part_style: { body_ex1: { name: 'Bracket' } } }
    const result = await projectViews(spec, undefined, [CUT_AT_X_25], [], 1)
    const decoded = decodeDvp(result!.projections[0]!)
    expect(result!.notes).toEqual([{ frame: 0, code: 'body-not-cut', message: 'Bracket could not be cut' }])
    expect(decoded.regions ?? []).toEqual([])
    expect(decoded.edges.filter(edge => edge.body === 1)).toHaveLength(12)
    expect(decoded.edges.filter(edge => edge.body === 2)).toEqual([])
  }, 300_000)

  it('names an assembly body by its instance', async () => {
    const parts = [{
      path: 'h1', label: 'Block (2)',
      spec: { ...boxDoc(10, 10, 10), id: 'part-box' }, transform: makeTransform([20, 0, 0], [0, 0, 0, 1]),
    }]
    const result = await projectViews({}, undefined, [CUT_AT_X_25], [], 1, { kind: 'assembly', parts })
    expect(result!.notes).toEqual([{ frame: 0, code: 'body-not-cut', message: 'Block (2) could not be cut' }])
  }, 300_000)
})
