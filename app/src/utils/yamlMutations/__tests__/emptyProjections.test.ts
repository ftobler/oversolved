// The write-back's own removal: what goes with a projection that never had
// geometry, what holds it back, and what the user is told.
import { describe, it, expect } from 'vitest'
import {
  mergeRemovals, planEmptyProjectionRemoval, pulledByRemoval, removedProjectionsNotice,
} from '../emptyProjections'
import { applyPortedMutation } from '@/session/partMutationBridge'
import type { SolveResultsByFeature } from '@/kernel/features/variable'
import type { PartDoc, SketchFeature } from '@/types/cad'

function doc(extra: { dimension?: Record<string, unknown>; features?: unknown[] } = {}): PartDoc {
  return {
    version: 1, kind: 'part',
    features: [
      {
        id: 'sk1', kind: 'sketch',
        entities: [{ id: 'l0', kind: 'line' }, { id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
        initial: { l0: [0, 0, 5, 0], l1: [0, 0, 0, 0] },
        constraints: [
          { id: 'c_h', kind: 'horizontal', target: '$l0' },
          { id: 'p_live', kind: 'projection', target: '$l2', source: '?live' },
          { id: 'p_gone', kind: 'projection', target: '$l1', source: '@sk_gone/l9' },
          { id: 'c_on', kind: 'coincident', a: '$l1start', b: '$l0end' },
          { id: 'd_len', kind: 'length', target: '$l1', value: 5, ...extra.dimension },
        ],
      },
      ...(extra.features ?? []),
    ],
  } as unknown as PartDoc
}

const sketchOf = (d: PartDoc) => d.features![0] as SketchFeature
const report = { sk1: { projection_empty: ['p_gone'] } }
const plan = (d: PartDoc, results: SolveResultsByFeature = report) => planEmptyProjectionRemoval(d, results, 'remove')

describe('planEmptyProjectionRemoval', () => {
  it('takes the element, its stored block and the constraints on it, and nothing else', () => {
    const before = doc()
    const after = structuredClone(before)
    const removal = plan(after)!
    expect(removal.removed.map(row => row.name)).toEqual(['Projection 2'])
    // Deciding changes nothing yet.
    expect(after).toEqual(before)
    applyPortedMutation(after, removal.mutation)
    const kept = sketchOf(before)
    expect(JSON.stringify(sketchOf(after))).toBe(JSON.stringify({
      ...kept,
      entities: kept.entities!.filter(e => e.id !== 'l1'),
      initial: { l0: [0, 0, 5, 0] },
      constraints: kept.constraints!.filter(c => ['c_h', 'p_live'].includes(c.id)),
    }))
  })

  it('finds none when the solve lists none, or a row the document does not hold', () => {
    expect(plan(doc(), {})).toBeNull()
    expect(plan(doc(), { sk1: { projection_empty: ['proj_l1'] } })).toBeNull()
    const failedOnly = { sk1: { status: 'ok', projection_errors: ['p_gone'] } }
    expect(plan(doc(), failedOnly)).toBeNull()
  })

  it('answers the same on hold as on remove, and nothing on leave', () => {
    const removal = plan(doc())
    expect(planEmptyProjectionRemoval(doc(), report, 'hold')).toEqual(removal)
    expect(planEmptyProjectionRemoval(doc(), report, 'leave')).toBeNull()
    expect(pulledByRemoval(removal, 'sk1')).toBe(true)
    expect(pulledByRemoval(removal, 'sk2')).toBe(false)
    expect(pulledByRemoval(null, 'sk1')).toBe(false)
  })

  it('keeps a projection whose source feature is still in the document', () => {
    const source = { id: 'sk_gone', kind: 'sketch', entities: [], constraints: [] }
    expect(plan(doc({ features: [source] }))).toBeNull()
  })

  it('keeps a projection whose dimension name another feature still reads', () => {
    const reader = { id: 'v1', kind: 'variable', label: 'twice', variable: { expression: 'width * 2' } }
    expect(plan(doc({ dimension: { name: 'width' }, features: [reader] }))).toBeNull()
    // The name alone does not hold it: nothing reads it here.
    expect(plan(doc({ dimension: { name: 'width' } }))?.removed).toHaveLength(1)
  })

  it('keeps a face while a dimension name on one of its members is still read', () => {
    const faceDoc = (...features: unknown[]) => {
      const made = doc({ features })
      sketchOf(made).constraints = [
        // No member map: this face was never solved.
        { id: 'p_gone', kind: 'projection', source: '@sk_gone/l9' },
        { id: 'd_m', kind: 'length', target: '$p_gone.aaaaaaaa', value: 5, name: 'width' },
      ] as SketchFeature['constraints']
      return made
    }
    const reader = { id: 'v1', kind: 'variable', label: 'twice', variable: { expression: 'width * 2' } }
    expect(plan(faceDoc(reader))).toBeNull()
    const free = faceDoc()
    applyPortedMutation(free, plan(free)!.mutation)
    expect(sketchOf(free).constraints).toEqual([])
  })
})

describe('the notice', () => {
  const row = (name: string, featureId = 'sk1', sketchName = 'sketch 1') => ({ name, featureId, sketchName })

  it('names one, several, and several sketches, without an id', () => {
    expect(removedProjectionsNotice([row('Projection 3')]))
      .toBe('Removed Projection 3: its source is gone and it had no geometry.')
    expect(removedProjectionsNotice([row('Projection 1'), row('Projection 2'), row('Projection 3')]))
      .toBe('Removed Projection 1, Projection 2 and Projection 3: their sources are gone and they had no geometry.')
    const both = removedProjectionsNotice([row('Projection 1'), row('Projection 1', 'sk2', 'sketch 2')])
    expect(both).toContain('Projection 1 in sketch 1 and Projection 1 in sketch 2')
    expect(both).not.toMatch(/sk1|sk2/)
  })

  it('merges two passes into one mutation', () => {
    const rows = (empty: string[]) => ({ projections: [], constraints: [], empty })
    const second = {
      mutation: { type: 'remove_dangling_content' as const, features: { sk1: rows(['x']), sk2: rows(['y']) } },
      removed: [row('Projection 9', 'sk2')],
    }
    const merged = mergeRemovals(plan(doc()), second)
    expect(merged?.mutation.features).toEqual({ sk1: rows(['p_gone', 'x']), sk2: rows(['y']) })
    expect(merged?.removed).toHaveLength(2)
    expect(mergeRemovals(null, second)).toBe(second)
  })
})
