// The drive's mate problem list reads the same mark the tree and the edit card
// do, so a mate with an unpicked slot is reported as incomplete there too,
// instead of falling through to the residual branch for a solve it never
// reached.
import { describe, it, expect } from 'vitest'
import type { AssemblyDoc, AssemblyFeature } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { mateProblems } from '@/drive/assemblyOutcome'

function doc(feature: AssemblyFeature): AssemblyDoc {
  return { kind: 'assembly', features: [feature] }
}

function status(overrides: Partial<AssemblySolveStatus> = {}): AssemblySolveStatus {
  return {
    verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
    mates: {}, parts: {},
    ...overrides,
  }
}

describe('assembly reply: incomplete mates', () => {
  it('reports an unpicked mate as incomplete', () => {
    const empty = doc({
      id: 'm1', kind: 'mate', mate: {
        kind: 'fixed', ref_a: { part: '', anchor: '' }, ref_b: { part: '', anchor: '' },
      },
    })
    expect(mateProblems(empty, status())).toEqual([
      { id: 'm1', kind: 'fixed', status: 'incomplete', message: 'Pick both references.' },
    ])
  })

  it('names the empty slot of a half-picked mate rather than its stale ref', () => {
    const half = doc({
      id: 'm1', kind: 'mate', mate: {
        kind: 'fixed', ref_a: { part: 'h1', anchor: 'a' }, ref_b: { part: '', anchor: '' },
      },
    })
    const solved = status({ mates: { m1: { stale: true, staleRefs: ['ref_b'] } } })
    expect(mateProblems(half, solved)).toContainEqual(
      expect.objectContaining({ id: 'm1', kind: 'fixed', status: 'incomplete', message: 'Pick reference B.' }),
    )
  })
})
