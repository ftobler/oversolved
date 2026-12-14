// @vitest-environment node
//
// The bodies a body-pattern ref expands to, pinned without a kernel: which body
// holds instance 0 (the source, or the merge target once the source has been
// consumed), that the order is target first, and that a suppressed or never-run
// pattern never drags its stored target into a later boolean.

import { describe, it, expect } from 'vitest'
import { patternMemberIds } from '@/kernel/features/boolean'
import type { PartSolid } from '@/kernel/types3d'

type Dict = Record<string, unknown>

function part(id: string, createdBy: string, splitFrom?: { feature: string; body: string }): PartSolid {
  return {
    id,
    created_by: createdBy,
    modified_by: [],
    shape: null,
    sketch_id: '',
    brep_diff: null,
    profile_queries: [],
    ...(splitFrom ? { split_from: splitFrom } : {}),
  }
}

const DEF: Dict = {
  id: 'pt1',
  kind: 'circular_pattern',
  circular_pattern: {
    subject: 'body', source_body: '@body_ex_boss', operation: 'add', target_body: '@body_plate',
  },
}

const SUPPLIED: Record<string, PartSolid> = {
  body_plate: part('body_plate', 'ex_plate'),
  body_ex_boss: part('body_ex_boss', 'ex_boss'),
}

/** The solved shape: the source row is gone, the target holds the fused array,
 *  and the disjoint copies are the target's own split siblings. */
const SOLVED: Record<string, PartSolid> = {
  body_plate: part('body_plate', 'ex_plate'),
  body_plate_1: part('body_plate_1', 'ex_plate', { feature: 'pt1', body: 'body_plate' }),
  body_plate_2: part('body_plate_2', 'ex_plate', { feature: 'pt1', body: 'body_plate' }),
}

describe('patternMemberIds', () => {
  it('names the merge target first once the source is consumed, then the siblings', () => {
    expect(patternMemberIds('pt1', DEF, SOLVED)).toEqual(['body_plate', 'body_plate_1', 'body_plate_2'])
  })

  it('names the source alone while the pattern has not consumed it', () => {
    // Not solved yet: the target was never touched, so it is not a member.
    expect(patternMemberIds('pt1', DEF, SUPPLIED)).toEqual(['body_ex_boss'])
  })

  it('names the source alone for a suppressed pattern', () => {
    const suppressed = { ...DEF, suppressed: true }
    expect(patternMemberIds('pt1', suppressed, SUPPLIED)).toEqual(['body_ex_boss'])
  })

  it('ignores a stored target on operation new', () => {
    const newPattern: Dict = {
      id: 'pt1',
      kind: 'circular_pattern',
      circular_pattern: { ...(DEF.circular_pattern as Dict), operation: 'new' },
    }
    expect(patternMemberIds('pt1', newPattern, SUPPLIED)).toEqual(['body_ex_boss'])
  })

  it('drops a target naming the source itself to the source alone', () => {
    const selfTarget: Dict = {
      id: 'pt1',
      kind: 'circular_pattern',
      circular_pattern: { ...(DEF.circular_pattern as Dict), target_body: '@body_ex_boss' },
    }
    expect(patternMemberIds('pt1', selfTarget, SUPPLIED)).toEqual(['body_ex_boss'])
  })
})
