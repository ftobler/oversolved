// @vitest-environment node
//
// A part's inherited sketch precision reaches both cut paths, in the part and
// assembly branches, and does not change the resulting projection.

import { beforeAll, expect, it, vi } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { makeTransform } from '@/utils/transform3d'
import { decodeDvp, type DvpProjection } from '../dvpCodec'
import { projectViews } from '../projectViews'
import type { KernelPrecision } from '../../precision'
import type { ViewFrame } from '../types'
import { OCC_ANGULAR, OCC_CONFUSION } from '../../solverConstants'
import { FRAMES, boxDoc, installProjectionKernel, oc, solveBytes } from './projectTestUtils'
import { openAt, rect } from './localCutTestUtils'

const harness = vi.hoisted(() => ({
  cutPrecisions: [] as (KernelPrecision | null)[],
}))

vi.mock('../../precision', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../precision')>()
  return { ...actual, sketchPrecision: vi.fn(actual.sketchPrecision) }
})

vi.mock('../../occ/booleans', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../occ/booleans')>()
  return {
    ...real,
    booleanWithDiff: (...args: Parameters<typeof real.booleanWithDiff>) => {
      if (args[4] === 'cut') harness.cutPrecisions.push(args[5]?.precision ?? null)
      return real.booleanWithDiff(...args)
    },
  }
})

import { sketchPrecision } from '../../precision'

const HIGH: KernelPrecision = {
  angular: OCC_ANGULAR * 10,
  linear: OCC_CONFUSION * 10,
  sketch: 'sk1',
}

function normalised(bytes: Uint8Array): DvpProjection {
  return { ...decodeDvp(bytes), hlrMs: 0 }
}

const SECTION: ViewFrame = {
  ...FRAMES.right,
  section: { origin: [10, 0, 0], normal: [1, 0, 0] },
}

const LOCAL: ViewFrame = {
  ...FRAMES.front,
  cuts: [openAt(10, rect([5, 5], [15, 15]))],
}

const assembly = {
  kind: 'assembly' as const,
  parts: [{
    path: 'block',
    label: 'Block',
    spec: { ...boxDoc(20, 20, 20), id: 'part-box' },
    transform: makeTransform([0, 0, 0], [0, 0, 0, 1]),
  }],
}

async function project(
  frame: ViewFrame,
  options: { precision: KernelPrecision | null; assembly?: boolean },
): Promise<{ view: DvpProjection; precisions: (KernelPrecision | null)[] }> {
  const actual = await vi.importActual<typeof import('../../precision')>('../../precision')
  const mock = vi.mocked(sketchPrecision)
  if (options.precision === null) mock.mockImplementation(actual.sketchPrecision)
  else mock.mockReturnValue(options.precision)
  harness.cutPrecisions.length = 0
  const result = options.assembly
    ? await projectViews({}, undefined, [frame], [], 1, assembly)
    : await projectViews(boxDoc(20, 20, 20), undefined, [frame], [], 1)
  expect(result).not.toBeNull()
  expect(result!.errors).toEqual([])
  const bytes = result!.projections[0]
  expect(bytes).toBeInstanceOf(Uint8Array)
  return { view: normalised(bytes!), precisions: [...harness.cutPrecisions] }
}

describeReal('projection cut precision (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  for (const [name, assemblyBranch] of [['part', false], ['assembly', true]] as const) {
    for (const [cutName, frame] of [['section', SECTION], ['local', LOCAL]] as const) {
      it(`${name} ${cutName} cut threads the sketch precision and matches the default run`, async () => {
        const high = await project(frame, { precision: HIGH, assembly: assemblyBranch })
        expect(high.precisions.length).toBeGreaterThan(0)
        for (const precision of high.precisions) {
          expect(precision).toMatchObject({
            angular: HIGH.angular,
            linear: HIGH.linear,
            sketch: 'sk1',
          })
        }
        const fallback = await project(frame, { precision: null, assembly: assemblyBranch })
        expect(fallback.precisions.length).toBeGreaterThan(0)
        for (const precision of fallback.precisions) {
          expect(precision).toMatchObject({
            angular: OCC_ANGULAR,
            linear: OCC_CONFUSION,
            sketch: 'sk1',
          })
        }
        expect(high.view).toEqual(fallback.view)
      }, 120_000)
    }
  }
})
