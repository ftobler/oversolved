// A held row is an authored choice, so the applier must persist the flag and
// refuse it on a kind that cannot be held. Never inferred: only the caller that
// ran the probe decides to hold a locally redundant satisfied geometric row.
import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { applyAddConstraint } from '@/utils/yamlMutations/sketch'

function doc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'L0', kind: 'line' }, { id: 'L2', kind: 'line' },
      ],
      initial: { L0: [0, 0, 10, 0], L2: [0, 5, 10, 5] },
      constraints: [],
    }],
  } as unknown as PartDoc
}

function row(d: PartDoc) {
  const feature = d.features?.[0]
  if (feature?.kind !== 'sketch') throw new Error('no sketch')
  return feature.constraints?.[0]
}

describe('applyAddConstraint hold', () => {
  it('stores hold on a geometric row', () => {
    const d = doc()
    const outcome = applyAddConstraint(
      d, 'sk', 'parallel', ['$L2', '$L0'],
      undefined, undefined, undefined, undefined, undefined, true,
    )
    expect(outcome).toBe('added')
    expect(row(d)).toMatchObject({ kind: 'parallel', hold: true })
    // A plain add never invents the flag.
    const plain = doc()
    applyAddConstraint(plain, 'sk', 'parallel', ['$L2', '$L0'])
    expect(row(plain)?.hold).toBeUndefined()
  })

  it('refuses hold on a dimension and on a structural geometric row', () => {
    expect(() => applyAddConstraint(
      doc(), 'sk', 'length', ['$L0'], 10,
      undefined, undefined, undefined, undefined, true,
    )).toThrow(/hold/i)
    for (const kind of ['group', 'projection']) {
      expect(() => applyAddConstraint(
        doc(), 'sk', kind, ['$L0'],
        undefined, undefined, undefined, undefined, undefined, true,
      )).toThrow(/hold/i)
    }
  })
})
