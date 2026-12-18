// The drive's mate problem list reads the same mark the tree and the edit card
// do, so a mate with an unpicked slot is reported as incomplete there too,
// instead of falling through to the residual branch for a solve it never
// reached.
import { describe, it, expect } from 'vitest'
import type { AssemblyDoc, AssemblyFeature, MateFeatureDef } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { mateProblems } from '@/drive/assemblyOutcome'
import { mateSolveKey } from '@/utils/mateSolveKey'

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

describe('assembly reply: overconstrained conflict naming', () => {
  it('names only current mates and leaves pending and deleted ids out of the conflict', () => {
    const m2Current: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: 'h2', anchor: 'b' },
    }
    const m2Old: MateFeatureDef = { ...m2Current, ref_b: { part: 'h2', anchor: 'b-old' } }
    const featureDoc: AssemblyDoc = {
      kind: 'assembly',
      features: [
        { id: 'm1', kind: 'mate', mate: { kind: 'fixed', ref_a: { part: 'h1', anchor: 'a' }, ref_b: { part: 'h2', anchor: 'b' } } },
        { id: 'm2', kind: 'mate', mate: m2Current },
        { id: 'm3', kind: 'mate', mate: { kind: 'sliding', ref_a: { part: 'h1', anchor: 'a' }, ref_b: { part: 'h2', anchor: 'b' } } },
      ],
    }
    const solved = status({
      verdict: 'overconstrained',
      mates: {
        m1: { stale: false },
        m2: { solvedKey: mateSolveKey(m2Old), stale: false },
        m3: { stale: false },
        gone: { stale: false },
      },
    })

    const problems = mateProblems(featureDoc, solved)
    expect(problems.find(p => p.id === 'm1')?.message).toBe('This mate conflicts with: m3.')
    expect(problems.find(p => p.id === 'm3')?.message).toBe('This mate conflicts with: m1.')
    expect(problems.find(p => p.id === 'm2')).toBeUndefined()
    expect(problems.find(p => p.id === 'gone')).toBeUndefined()
    const verdict = problems.find(p => p.id === '*')?.message ?? ''
    expect(verdict).toBe('The mates cannot all be satisfied: m1, m3.')
  })
})
