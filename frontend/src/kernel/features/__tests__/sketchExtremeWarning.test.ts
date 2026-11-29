// @vitest-environment node
//
// A dimension at an arc's extreme, the user-facing half: the sentence, the tree
// mark, the drive row, and the arc name the tile/label uses. No kernel: the
// solve side is pinned in sketch-solver/src/solve/extreme.rs, and these read the
// result shape the solve publishes.

import { describe, it, expect } from 'vitest'
import {
  extremeDimensionArcName,
  extremeDimensionNoun,
  extremeDimensionWarning,
} from '@/utils/constraintProblems'
import { featureFailure } from '@/utils/core/featureFailure'
import {
  blocksExport,
  featureProblems,
  readSolveOutcomes,
} from '@/drive/featureOutcome'
import { precisionCeilingWarning } from '@/kernel/precision'
import type { PartConstraint, PartDoc } from '@/types/cad'

const X_DIM = 'c_point_distance_x_OJPy7uYJ'

/** The report's sentence: an x distance 2 at the inner arc's extreme, leaving
 *  the moving branch free. */
const sentence = extremeDimensionWarning(
  extremeDimensionNoun('point_distance_x', 2),
  'arc 2',
  ['line 3', 'arc 2', 'line 6'],
)

/** A part with one underconstrained sketch whose solve reported an at-extreme
 *  row. */
function extremeDoc(): PartDoc {
  return {
    version: 5,
    kind: 'part',
    features: [
      {
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 1, 0] },
        constraints: [],
      },
    ],
  } as unknown as PartDoc
}

function solveResult(): Record<string, unknown> {
  return {
    sk1: {
      status: 'underconstrained',
      dof: 1,
      solver_warning: sentence,
      angular_miss: 1.0548e-8,
      linear_miss: 7.4e-8,
      free_entities: ['l2', 'a2', 'l3'],
      extreme_constraints: [X_DIM],
    },
  }
}

describe('extremeDimensionWarning', () => {
  it('names the constraint, the arc and the free entities, never an id', () => {
    expect(sentence).toBe(
      'x distance 2 equals the radius of arc 2 (set by the other dimensions), so it only repeats '
      + 'the radius and cannot hold the angle; line 3, arc 2 and line 6 can still turn. '
      + 'Make the line vertical.',
    )
    // No id-looking token, and not the raw uuid the API carries.
    expect(sentence).not.toContain(X_DIM)
    expect(sentence).not.toMatch(/[A-Za-z0-9_-]{16,}/)
  })

  it('drops the free clause when the caller has no per-entity status', () => {
    expect(extremeDimensionWarning('x distance 2', 'arc 2')).toBe(
      'x distance 2 equals the radius of arc 2 (set by the other dimensions), so it only repeats '
      + 'the radius and cannot hold the angle. Make the line vertical.',
    )
  })

  it('names the y axis and other dimensions in their own words', () => {
    expect(extremeDimensionNoun('point_distance_y', 3.5)).toBe('y distance 3.5')
    expect(extremeDimensionNoun('length', 7)).toBe('length 7')
    expect(extremeDimensionNoun(undefined, undefined)).toBe('constraint')
  })
})

describe('extremeDimensionArcName', () => {
  const sketch = {
    id: 'sk1',
    entities: [
      { id: 'l1', kind: 'line' },
      { id: 'a2', kind: 'arc' },
      { id: 'weekend', kind: 'line' },
    ],
  }

  it('reads the arc an endpoint operand names', () => {
    const constraint = { id: 'c', kind: 'point_distance_x', a: '$a2start', b: '$l1center' } as unknown as PartConstraint
    expect(extremeDimensionArcName(constraint, sketch)).toBe('arc 1')
  })

  it('reads a vertex-qualified operand', () => {
    const constraint = { id: 'c', kind: 'point_distance_x', a: 'vertex:sk1:a2:end', b: '$l1' } as unknown as PartConstraint
    expect(extremeDimensionArcName(constraint, sketch)).toBe('arc 1')
  })

  it('returns null for a non-arc operand and for a whole id that ends in a key word', () => {
    const lineOnly = { id: 'c', kind: 'point_distance_x', a: '$l1start', b: '$a2center' } as unknown as PartConstraint
    expect(extremeDimensionArcName(lineOnly, sketch)).toBeNull()
    // `$weekend` is a whole line id, not `week` plus the `end` key: a suffix
    // split would invent an entity the sketch does not hold.
    const wholeId = { id: 'c', kind: 'point_distance_x', a: '$weekend', b: '$a2center' } as unknown as PartConstraint
    expect(extremeDimensionArcName(wholeId, sketch)).toBeNull()
  })
})

describe('an at-extreme sketch is a warning row, not a failure', () => {
  it('marks the tree row yellow with the sentence', () => {
    const mark = featureFailure('sk1', solveResult(), {})
    expect(mark.level).toBe('warning')
    expect(mark.message).toBe(sentence)
  })

  it('reaches the drive features list with the structured ids beside the message', () => {
    const outcomes = readSolveOutcomes(solveResult())
    const problems = featureProblems(extremeDoc(), outcomes)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({
      id: 'sk1',
      kind: 'sketch',
      status: 'underconstrained',
      message: sentence,
      extreme: [X_DIM],
      free: ['l2', 'a2', 'l3'],
    })
    // A built sketch warning never fails a run or an export.
    expect(blocksExport(problems[0])).toBe(false)
  })

  it('does not mark an at-extreme-free sketch', () => {
    const plain = { sk1: { status: 'fully_constrained', dof: 0 } }
    const mark = featureFailure('sk1', plain, {})
    expect(mark).toEqual({ failed: false, level: null, message: '' })
    expect(readSolveOutcomes(plain).sk1.extreme).toBeUndefined()
  })
})

describe('the merge-ceiling warning points at an at-extreme sketch', () => {
  it('appends the pointer clause only when the sketch reported the extreme', () => {
    const pointed = precisionCeilingWarning({
      angular: 3e-9,
      linear: 1e-7,
      sketch: 'sk1',
      sketch_name: 'sketch 1',
      extreme: true,
    })
    expect(pointed).toContain('near-coplanar faces may stay split')
    expect(pointed).toContain('see the warning on sketch 1')
    // Without the flag the text names the sketch and carries no pointer.
    const plain = precisionCeilingWarning({ angular: 3e-9, linear: 1e-7, sketch: 'sk1', sketch_name: 'sketch 1' })
    expect(plain).toBe(
      "sketch 1 solved to 3e-9 rad, above the kernel's 1e-9 merge ceiling; near-coplanar faces may stay split",
    )
    // A record without a display name falls back to the noun, never the id.
    const unnamed = precisionCeilingWarning({ angular: 3e-9, linear: 1e-7, sketch: 'sk1' })
    expect(unnamed).toBe(
      "the sketch solved to 3e-9 rad, above the kernel's 1e-9 merge ceiling; near-coplanar faces may stay split",
    )
  })
})
