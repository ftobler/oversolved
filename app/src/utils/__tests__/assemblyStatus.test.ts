import { describe, it, expect } from 'vitest'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { MateFeatureDef } from '@/types/cad'
import {
  assemblyVerdict, currentMateResult, mateFailure, partFailure, partFreeDof, partRowMark,
} from '@/utils/core/assemblyStatus'
import { mateSolveKey } from '@/utils/mateSolveKey'

function stub(overrides: Partial<AssemblySolveStatus> = {}): AssemblySolveStatus {
  return {
    verdict: 'fully_constrained',
    residualNorm: 0,
    rank: 0,
    dof: 0,
    iters: 0,
    mates: {},
    parts: {},
    ...overrides,
  }
}

describe('assemblyVerdict', () => {
  it('is no mark for a trivial, fully constrained or absent solve', () => {
    for (const status of [null, stub({ verdict: 'none' }), stub({ verdict: 'fully_constrained' })]) {
      const mark = assemblyVerdict(status)
      expect(mark.failed).toBe(false)
      expect(mark.level).toBeNull()
    }
  })

  it('is a hard error for overconstrained and names the unsatisfiable mates', () => {
    const mark = assemblyVerdict(stub({
      verdict: 'overconstrained',
      residualNorm: 0.5,
      mates: { m1: { stale: false }, m2: { stale: false } },
    }))
    expect(mark.failed).toBe(true)
    expect(mark.level).toBe('error')
    expect(mark.message).toContain('m1')
    expect(mark.message).toContain('m2')
  })

  it('marks not_converged as an amber reseed hint, not a conflict', () => {
    const mark = assemblyVerdict(stub({ verdict: 'not_converged', mates: { m1: { stale: false } } }))
    expect(mark).toMatchObject({ failed: true, level: 'warning', verdict: 'not_converged' })
    expect(mark.message).not.toContain('cannot all be satisfied')
    expect(mark.message).toContain('reseed')
  })

  it('words a residual mate under a not_converged solve as a seed problem', () => {
    const status = stub({ verdict: 'not_converged', mates: { m1: { stale: false, residual: 1.2 } } })
    expect(mateFailure('m1', status)).toMatchObject({ failed: true, level: 'warning' })
    expect(mateFailure('m1', status).message).toContain('did not reach this mate')
  })

  it('carries the transport error for failed and unavailable', () => {
    expect(assemblyVerdict(stub({ verdict: 'failed', error: 'bad magic' }))).toMatchObject({
      failed: true, level: 'error', message: 'bad magic',
    })
    expect(assemblyVerdict(stub({ verdict: 'unavailable', error: 'Mate solver not available.' }))).toMatchObject({
      failed: true, level: 'error', message: 'Mate solver not available.',
    })
  })

  it('is informational, not a failure or a mark, for underconstrained', () => {
    const mark = assemblyVerdict(stub({ verdict: 'underconstrained', dof: 3 }))
    expect(mark.failed).toBe(false)
    expect(mark.level).toBeNull()
    expect(mark.verdict).toBe('underconstrained')
    expect(mark.message).toContain('3')
  })

  it('names only the mates that are not stale in the overconstrained conflict', () => {
    // A stale mate is not part of the conflict the user resolves; naming it
    // would send them to re-pick geometry that is not the problem.
    const mark = assemblyVerdict(stub({
      verdict: 'overconstrained',
      mates: { m1: { stale: true }, m2: { stale: false }, m3: { stale: false } },
    }))
    expect(mark.message).toContain('m2')
    expect(mark.message).toContain('m3')
    expect(mark.message).not.toContain('m1')
  })

  it('omits the name list when every mate is stale', () => {
    const mark = assemblyVerdict(stub({ verdict: 'overconstrained', mates: { m1: { stale: true } } }))
    expect(mark.message).toBe('The mates cannot all be satisfied.')
  })

  it('renders the bare overconstrained message when no mates map is present', () => {
    const mark = assemblyVerdict(stub({ verdict: 'overconstrained', mates: undefined }))
    expect(mark.message).toBe('The mates cannot all be satisfied.')
  })

  it('uses the display name when a nameFor is given', () => {
    const mark = assemblyVerdict(stub({ verdict: 'overconstrained', mates: { m1: { stale: false } } }), id => `Mate ${id}`)
    expect(mark.message).toContain('Mate m1')
  })

  it('excludes a mate whose stored verdict is pending for its current content', () => {
    const before: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: '', anchor: '' },
    }
    const after: MateFeatureDef = { ...before, ref_b: { part: 'h2', anchor: 'b' } }
    const other: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h3', anchor: 'c' },
      ref_b: { part: 'h4', anchor: 'd' },
    }
    const status = stub({
      verdict: 'overconstrained',
      mates: {
        m1: { solvedKey: mateSolveKey(before), stale: false },
        m2: { stale: false },
      },
    })
    const mark = assemblyVerdict(status, undefined, id => (
      id === 'm1' ? { id: 'm1', ...after } : id === 'm2' ? { id: 'm2', ...other } : undefined
    ))
    expect(mark.message).not.toContain('m1')
    expect(mark.message).toContain('m2')
  })

  it('excludes a deleted mate from the conflict when the caller supplies current mates', () => {
    const mark = assemblyVerdict(
      stub({ verdict: 'overconstrained', mates: { gone: { stale: false } } }),
      undefined,
      () => undefined,
    )
    expect(mark.message).toBe('The mates cannot all be satisfied.')
  })

  it('pluralizes the remaining degrees of freedom', () => {
    expect(assemblyVerdict(stub({ verdict: 'underconstrained', dof: 1 })).message)
      .toBe('Underconstrained: 1 degree of freedom.')
    expect(assemblyVerdict(stub({ verdict: 'underconstrained', dof: 2 })).message)
      .toBe('Underconstrained: 2 degrees of freedom.')
    // An absent count is zero, which is plural.
    expect(assemblyVerdict(stub({ verdict: 'underconstrained', dof: undefined })).message)
      .toBe('Underconstrained: 0 degrees of freedom.')
  })

  it('falls back to generic copy when the transport carries no error message', () => {
    expect(assemblyVerdict(stub({ verdict: 'failed' })).message).toBe('The mate solver failed.')
    expect(assemblyVerdict(stub({ verdict: 'unavailable' })).message).toBe('The mate solver is not available.')
  })
})

describe('mateFailure', () => {
  it('marks an error even when stale is unset (the solver-trap shape)', () => {
    const status = stub({ mates: { m1: { error: 'bad mate output magic' } } })
    expect(mateFailure('m1', status)).toMatchObject({
      failed: true, level: 'error', message: 'bad mate output magic',
    })
  })

  it('renders the unsupported-kind cause rather than the re-pick text', () => {
    const status = stub({ mates: { m1: { stale: true, error: "unsupported mate kind 'worm_gear'" } } })
    expect(mateFailure('m1', status)).toMatchObject({
      failed: true, level: 'error', message: "unsupported mate kind 'worm_gear'",
    })
  })

  it('tells a bare unresolved reference to re-pick', () => {
    const status = stub({ mates: { m1: { stale: true, staleRefs: ['ref_b'] } } })
    expect(mateFailure('m1', status).failed).toBe(true)
    expect(mateFailure('m1', status).message).toContain('re-pick')
  })

  it('names a failed referenced part instead of the generic stale-ref text', () => {
    const status = stub({
      mates: { m1: { stale: true, staleRefs: ['ref_a'] } },
      parts: { hBad: { failed: true, error: 'part doc not found: hBad' } },
    })
    const refs: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'hBad', anchor: 'a' },
      ref_b: { part: 'hGood', anchor: 'b' },
    }
    expect(mateFailure('m1', status, refs)).toMatchObject({
      failed: true, level: 'error', message: 'The referenced part failed to load.',
    })
  })

  // A freshly added mate never reaches the solve (assemblySolveInput filters
  // it), so the document itself has to say the mate is not finished yet.
  it('marks a mate with no picks as incomplete before reading the solve', () => {
    const refs: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: '', anchor: '' },
      ref_b: { part: '', anchor: '' },
    }
    expect(mateFailure('m1', stub(), refs)).toEqual({
      failed: true, level: 'error', cause: 'incomplete', message: 'Pick both references.',
    })
  })

  it('names the empty slot of a half-picked mate instead of telling the user to re-pick', () => {
    const status = stub({ mates: { m1: { stale: true, staleRefs: ['ref_b'] } } })
    const pickB: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: '', anchor: '' },
    }
    expect(mateFailure('m1', status, pickB)).toMatchObject({
      failed: true, level: 'error', cause: 'incomplete', message: 'Pick reference B.',
    })
    const pickA: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: '', anchor: '' },
      ref_b: { part: 'h2', anchor: 'b' },
    }
    expect(mateFailure('m1', status, pickA)).toMatchObject({
      failed: true, level: 'error', cause: 'incomplete', message: 'Pick reference A.',
    })
  })

  it('keeps the re-pick wording once both references are picked', () => {
    const status = stub({ mates: { m1: { stale: true, staleRefs: ['ref_b'] } } })
    const refs: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: 'h2', anchor: 'b' },
    }
    expect(mateFailure('m1', status, refs).message).toContain('re-pick')
    expect(mateFailure('m1', stub(), refs).failed).toBe(false)
  })

  // The editor defers the solve while a chip is armed, so a result stamped for
  // the previous content must not judge the new pick.
  it('ignores a stale verdict whose solvedKey predates the picked reference', () => {
    const before: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: '', anchor: '' },
    }
    const after: MateFeatureDef = {
      ...before,
      ref_b: { part: 'h2', anchor: 'b' },
    }
    const status = stub({
      mates: {
        m1: {
          solvedKey: mateSolveKey(before),
          stale: true,
          staleRefs: ['ref_b'],
        },
      },
    })
    expect(currentMateResult(status, { id: 'm1', ...after })).toBeUndefined()
    expect(mateFailure('m1', status, after)).toEqual({ failed: false, level: null, message: '' })
    // The unchanged mate still matches, and its incomplete slot still says so.
    expect(currentMateResult(status, { id: 'm1', ...before })).toEqual(status.mates.m1)
    expect(mateFailure('m1', status, before)).toMatchObject({
      failed: true, level: 'error', cause: 'incomplete', message: 'Pick reference B.',
    })
  })

  it('still reports the stale error for a result stamped for the unchanged mate', () => {
    const mate: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: 'h2', anchor: 'b' },
    }
    const status = stub({
      mates: { m1: { solvedKey: mateSolveKey(mate), stale: true, staleRefs: ['ref_b'] } },
    })
    expect(mateFailure('m1', status, mate).message).toContain('re-pick')
  })

  it('treats a residual over tolerance from before a flip change as pending', () => {
    const before: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: 'h2', anchor: 'b' },
    }
    const status = stub({
      mates: { m1: { solvedKey: mateSolveKey(before), stale: false, residual: 1e-3 } },
    })
    expect(mateFailure('m1', status, before)).toMatchObject({
      failed: true, level: 'error', message: 'The mate is not holding to tolerance.',
    })
    expect(mateFailure('m1', status, { ...before, flip: true })).toEqual({
      failed: false, level: null, message: '',
    })
  })

  it('keeps today\'s behaviour for a result without solvedKey', () => {
    const mate: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a' },
      ref_b: { part: 'h2', anchor: 'b' },
    }
    const status = stub({ mates: { m1: { stale: true, staleRefs: ['ref_b'] } } })
    expect(mateFailure('m1', status, mate).message).toContain('re-pick')
  })

  it('does not blame an empty part for a mate that solved against its frame', () => {
    const status = stub({
      mates: { m1: { stale: false, residual: 1e-9 } },
      parts: { hEmpty: { failed: false, empty: true, error: 'The part has no solid body.' } },
    })
    const refs: MateFeatureDef = {
      kind: 'fixed',
      ref_a: { part: 'hEmpty', anchor: 'origin' },
      ref_b: { part: 'hGood', anchor: 'b' },
    }
    expect(mateFailure('m1', status, refs)).toEqual({ failed: false, level: null, message: '' })
  })

  it('marks a mate whose solved residual exceeds the acceptance tolerance', () => {
    const status = stub({ mates: { m1: { stale: false, residual: 1e-3 } } })
    expect(mateFailure('m1', status)).toMatchObject({
      failed: true, level: 'error', message: 'The mate is not holding to tolerance.',
    })
  })

  it('marks every mate named by an overconstrained verdict even at a small residual', () => {
    const status = stub({
      verdict: 'overconstrained',
      mates: {
        m1: { stale: false, residual: 1e-9 },
        m2: { stale: false, residual: 0 },
        stale: { stale: true, residual: 1e-9 },
      },
    })
    expect(mateFailure('m1', status, undefined, {
      nameFor: id => (id === 'm2' ? 'Fixed 2' : undefined),
    })).toEqual({
      failed: true,
      level: 'error',
      cause: 'error',
      message: 'This mate conflicts with: Fixed 2.',
    })
    expect(mateFailure('m2', status, undefined, { nameFor: () => 'Fixed 1' })).toMatchObject({
      failed: true, level: 'error', cause: 'error',
      message: 'This mate conflicts with: Fixed 1.',
    })
    // A stale mate is not named by the verdict, so it stays out of the conflict
    // mark and keeps its own re-pick cause.
    expect(mateFailure('stale', status).message).toContain('re-pick')
  })

  it('marks every mate assemblyVerdict names, including one at a bound', () => {
    const status = stub({
      verdict: 'overconstrained',
      mates: {
        m1: { stale: false, residual: 1e-9 },
        m2: { stale: false, limit: 'max' },
        m3: { stale: false, residual: 1e-3 },
      },
    })
    for (const id of ['m1', 'm2', 'm3']) {
      expect(mateFailure(id, status)).toMatchObject({ failed: true, level: 'error', cause: 'error' })
    }
    const message = assemblyVerdict(status).message
    expect(message).toContain('m1')
    expect(message).toContain('m2')
    expect(message).toContain('m3')
  })

  it('is no mark for a healthy or absent mate', () => {
    expect(mateFailure('m1', stub({ mates: { m1: { stale: false } } })).failed).toBe(false)
    expect(mateFailure('m1', stub()).failed).toBe(false)
    expect(mateFailure('m1', null).failed).toBe(false)
  })

  it('leaves a converged or dropped-sentinel residual unmarked', () => {
    // Converged inside tolerance.
    expect(mateFailure('m1', stub({ mates: { m1: { stale: false, residual: 1e-6 } } })).failed).toBe(false)
    // The solver's NaN sentinel for a dropped mate is not a constraint failure.
    expect(mateFailure('m1', stub({ mates: { m1: { stale: false, residual: NaN } } })).failed).toBe(false)
  })

  it('names the bound a joint rests at, as a warning that has not failed', () => {
    // A reached stop is a valid solve with a zero residual, so it must still
    // name the bound rather than reading as healthy or as a conflict.
    expect(mateFailure('m1', stub({ mates: { m1: { stale: false, limit: 'min' } } }))).toMatchObject({
      failed: false, level: 'warning', message: 'The joint is at the minimum of its range.',
    })
    expect(mateFailure('m1', stub({ mates: { m1: { stale: false, limit: 'max' } } })).message)
      .toContain('maximum')
    expect(mateFailure('m1', stub({ mates: { m1: { stale: false, limit: 'both' } } })).message)
      .toContain('both ends')
  })

  it('lets a model cause, a stale reference and a missed residual outrank the limit mark', () => {
    const error = stub({ mates: { m1: { stale: false, limit: 'max', error: 'bad wire' } } })
    expect(mateFailure('m1', error).message).toBe('bad wire')
    const stale = stub({ mates: { m1: { stale: true, limit: 'max' } } })
    expect(mateFailure('m1', stale).message).toContain('re-pick')
    // A joint past its stop that did not hold is a conflict, not a resting
    // stop: the bound must not mask the residual failure from the problem list.
    const missed = stub({
      verdict: 'overconstrained',
      mates: { m1: { stale: false, limit: 'max', residual: 1e-2 } },
    })
    expect(mateFailure('m1', missed)).toMatchObject({
      failed: true, level: 'error', message: 'The mate is not holding to tolerance.',
    })
  })
})

describe('partFailure', () => {
  it('marks a failed part and leaves healthy or absent ones alone', () => {
    const status = stub({ parts: { hBad: { failed: true, error: 'part doc not found: hBad' } } })
    expect(partFailure('hBad', status)).toMatchObject({
      failed: true, level: 'error', message: 'part doc not found: hBad',
    })
    expect(partFailure('hGood', status).failed).toBe(false)
    expect(partFailure('hBad', null).failed).toBe(false)
  })

  it('supplies generic copy when a failed part records no error', () => {
    const status = stub({ parts: { hBad: { failed: true } } })
    expect(partFailure('hBad', status).message).toBe('The part failed to load.')
  })

  it('marks a sub-assembly child verdict as a warning, not a failure', () => {
    const status = stub({
      parts: { sub: { failed: false, warning: 'child assembly overconstrained: residual above tolerance' } },
    })
    expect(partFailure('sub', status)).toMatchObject({
      failed: false,
      level: 'warning',
      message: 'child assembly overconstrained: residual above tolerance',
    })
  })

  it('marks a part that loaded with no solid body red, with its own cause', () => {
    const status = stub({
      parts: { hEmpty: { failed: false, empty: true, error: 'The part has no solid body.' } },
    })
    expect(partFailure('hEmpty', status)).toMatchObject({
      failed: true,
      level: 'error',
      message: 'The part has no solid body.',
      cause: 'empty',
    })
  })

  it('falls back to the empty wording when the entry carries no message', () => {
    const status = stub({ parts: { hEmpty: { failed: false, empty: true } } })
    expect(partFailure('hEmpty', status).message).toBe('The part has no solid body.')
  })
})

describe('partRowMark', () => {
  it('gives a healthy part that can still move the free dot with its count', () => {
    const status = stub({ freeDof: { p: 3, one: 1 } })
    expect(partRowMark('p', status)).toEqual({
      failed: false,
      level: 'free',
      message: 'Free to move: 3 degrees of freedom.',
      cause: 'free',
    })
    expect(partRowMark('one', status).message).toBe('Free to move: 1 degree of freedom.')
  })

  it('lets an error and a warning keep their own dot over freedom', () => {
    const status = stub({
      freeDof: { bad: 6, warn: 2 },
      parts: { bad: { failed: true, error: 'gone' }, warn: { failed: false, warning: 'child stalled' } },
    })
    expect(partRowMark('bad', status).level).toBe('error')
    expect(partRowMark('warn', status).level).toBe('warning')
  })

  it('marks nothing on a held, an unmeasured or an unsolved part', () => {
    const status = stub({ freeDof: { held: 0 } })
    expect(partRowMark('held', status).level).toBeNull()
    expect(partRowMark('absent', status).level).toBeNull()
    expect(partRowMark('held', null).level).toBeNull()
    // partFailure itself never produces the free level.
    expect(partFailure('held', stub({ freeDof: { held: 4 } })).level).toBeNull()
  })

  it('reads the freedom through partFreeDof, undefined when not measured', () => {
    expect(partFreeDof('p', stub({ freeDof: { p: 0 } }))).toBe(0)
    expect(partFreeDof('p', stub())).toBeUndefined()
    expect(partFreeDof('p', null)).toBeUndefined()
  })
})
