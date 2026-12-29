// @vitest-environment node
//
// The session fuzz's fillet invariant on the real kernel: rounding a corner of
// a centred, dimensioned rectangle must not move any endpoint the step did not
// trim. The start document is the same centred rectangle the bug report used,
// with the fillet_corners example's corner at the bottom left.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PartConstraint, PartDoc } from '@/types/cad'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { setSolveLocalsForTest } from '@/kernel/solveLocally'
import { resetSketchSolver, setSketchSolver } from '@/kernel/features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import { runFuzzSequence } from './fuzzHarness'
import { createRealSolveScheduler } from './realSolveScheduler'

const oc = await loadOcc()
const solveBytes = loadSolver()

function centredRectDoc(): PartDoc {
  const constraints: PartConstraint[] = [
    { id: 'j1', kind: 'coincident', a: '$l1end', b: '$l2start' },
    { id: 'j2', kind: 'coincident', a: '$l2end', b: '$l3start' },
    { id: 'j3', kind: 'coincident', a: '$l3end', b: '$l4start' },
    { id: 'j4', kind: 'coincident', a: '$l4end', b: '$l1start' },
    { id: 'h', kind: 'horizontal', target: '$l1' },
    { id: 'v', kind: 'vertical', target: '$l2' },
    { id: 'eq1', kind: 'equal_length', a: '$l1', b: '$l3' },
    { id: 'eq2', kind: 'equal_length', a: '$l2', b: '$l4' },
    { id: 'mid', kind: 'midpoint', point_a: '$l1end', point_b: '$l3end', point: '$pxy' },
    { id: 'pin', kind: 'coincident', a: '$pxy', b: '@builtin_origin' },
    { id: 'len1', kind: 'length', target: '$l1', value: 10 },
    { id: 'len2', kind: 'length', target: '$l2', value: 10 },
  ]
  return makeDoc(makeSketch('sk1', {
    entities: [
      { id: 'l1', kind: 'line' },
      { id: 'l2', kind: 'line' },
      { id: 'l3', kind: 'line' },
      { id: 'l4', kind: 'line' },
      { id: 'p', kind: 'point' },
    ],
    initial: {
      l1: [5, -5, -5, -5],
      l2: [-5, -5, -5, 5],
      l3: [-5, 5, 5, 5],
      l4: [5, 5, 5, -5],
      p: [0, 0],
    },
    constraints,
  }))
}

describe.skipIf(!oc || !solveBytes)('the session fuzz fillet invariant (real kernel)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    setSolveLocalsForTest(loadOcc)
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('a single fillet on the centred rectangle moves no untrimmed endpoint', async () => {
    const result = await runFuzzSequence(
      [{ kind: 'mutation', type: 'fillet_corners' }],
      {
        scheduler: createRealSolveScheduler(),
        settle: yieldToEventLoop,
      },
      { startDoc: centredRectDoc() },
    )
    expect(result.violations).toEqual([])
    expect(result.landedSteps).toBeGreaterThan(0)
  })
})
