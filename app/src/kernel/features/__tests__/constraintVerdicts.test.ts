// One verdict per constraint from all of its solver rows. The flags are written
// by hand here, so every mix is reachable without finding a sketch for it; the
// same rules on real solves are in sketchCleanup.test.ts.

import { describe, it, expect } from 'vitest'
import { constraintVerdicts } from '../constraintVerdicts'
import { droppedConstraintRecords } from '../sketch'
import { danglingCleanupPlan } from '@/utils/yamlMutations/solveResult'
import { CONSTRAINT_FLAG } from '@/wasm-kernel/codec'
import { lowerSketch } from '@/wasm-kernel/lowerSketch'

const { redundant, dropped, atExtreme } = CONSTRAINT_FLAG

/** A group of three lines, then a horizontal: four rows and the origin pin. */
function verdictsFor(flags: number[], miss = [0, 0, 0, 0, 0], culprits: number[] = [], anchorPoint?: string) {
  const { input, layout, constraintIds } = lowerSketch({
    id: 'sk',
    entities: ['l1', 'l2', 'l3'].map(id => ({ id, kind: 'line' })),
    initial: { l1: [0, 0, 5, 0], l2: [0, 1, 5, 2], l3: [0, 3, 5, 9] },
    constraints: [
      {
        id: 'g', kind: 'group',
        refs: [{ entity: 'l1', ...(anchorPoint ? { point: anchorPoint } : {}) }, { entity: 'l2' }, { entity: 'l3' }],
      },
      { id: 'c', kind: 'horizontal', target: { entity: 'l1' } },
    ],
  })
  expect(constraintIds).toEqual(['g', 'g', 'g', 'c', null])
  const verdicts = constraintVerdicts(
    { constraintFlags: [...flags, 0], constraintMiss: miss }, input, layout, constraintIds,
    culprits.length === 0, new Set(culprits),
  )
  return { verdicts, records: droppedConstraintRecords(verdicts, input, layout, new Map([['g', { kind: 'group' }]])) }
}

describe('constraintVerdicts', () => {
  it.each([
    ['last', [0, 0, redundant, 0]],
    ['middle', [0, redundant, 0, 0]],
    ['first', [redundant, 0, 0, 0]],
  ])('does not call a constraint redundant for its %s row alone', (_which, flags) => {
    expect(verdictsFor(flags).verdicts.get('g')?.redundant).toBe(false)
  })

  it('calls it redundant when every row that states something is', () => {
    expect(verdictsFor([redundant, redundant, redundant, 0]).verdicts.get('g')?.redundant).toBe(true)
    // An anchor point states nothing, and the solver leaves its row unflagged.
    expect(verdictsFor([0, redundant, redundant, 0], undefined, [], 'start').verdicts.get('g')?.redundant).toBe(true)
  })

  it('takes the largest miss and any culprit row, and no redundancy, from a failed solve', () => {
    const verdict = verdictsFor([redundant, redundant, redundant, 0], [0.1, 0.7, 0.2, 0, 0], [1]).verdicts.get('g')
    expect(verdict).toMatchObject({ redundant: false, residual: 0.7, culprit: true })
  })

  it('marks a constraint at an extreme when any row is', () => {
    const { verdicts } = verdictsFor([0, 0, 0, redundant | atExtreme])
    expect(verdicts.get('c')?.atExtreme).toBe(true)
    expect(verdicts.get('g')?.atExtreme).toBe(false)
  })

  it('reports a group with one unusable member once, and the cleanup leaves it', () => {
    const { records } = verdictsFor([0, dropped, 0, 0])
    expect(records).toEqual([{ id: 'g', kind: 'group', reason: 'operand kind', partial: true }])
    expect(danglingCleanupPlan({ dropped_constraints: records }).constraints).toEqual([])
  })

  it('offers a group none of whose members the solver could use', () => {
    const { records } = verdictsFor([dropped, dropped, dropped, 0])
    expect(records).toEqual([{ id: 'g', kind: 'group', reason: 'operand kind' }])
    expect(danglingCleanupPlan({ dropped_constraints: records }).constraints).toEqual(['g'])
  })
})
