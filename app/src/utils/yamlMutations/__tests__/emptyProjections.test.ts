// The write-back's own removal: what goes with a projection that never had
// geometry, what holds it back, and what the user is told.
import { describe, it, expect } from 'vitest'
import { mergeRemovals, removedProjectionsNotice, removeEmptyProjections } from '../emptyProjections'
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
          { id: 'p_gone', kind: 'projection', target: '$l1', source: '?gone' },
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

describe('removeEmptyProjections', () => {
  it('takes the element, its stored block and the constraints on it, and nothing else', () => {
    const before = doc()
    const after = structuredClone(before)
    const removal = removeEmptyProjections(after, report)
    expect(removal?.removed.map(row => row.name)).toEqual(['Projection 2'])
    const kept = sketchOf(before)
    expect(JSON.stringify(sketchOf(after))).toBe(JSON.stringify({
      ...kept,
      entities: kept.entities!.filter(e => e.id !== 'l1'),
      initial: { l0: [0, 0, 5, 0] },
      constraints: kept.constraints!.filter(c => ['c_h', 'p_live'].includes(c.id)),
    }))
  })

  it('changes nothing when the solve lists nothing, or a row the document does not hold', () => {
    const d = doc()
    const bytes = JSON.stringify(d)
    expect(removeEmptyProjections(d, {})).toBeNull()
    expect(removeEmptyProjections(d, { sk1: { projection_empty: ['proj_l1'] } })).toBeNull()
    expect(removeEmptyProjections(d, { sk1: { projection_errors: ['p_gone'] } })).toBeNull()
    expect(JSON.stringify(d)).toBe(bytes)
  })

  it('keeps a projection whose dimension name another feature still reads', () => {
    const reader = { id: 'v1', kind: 'variable', label: 'twice', variable: { expression: 'width * 2' } }
    const d = doc({ dimension: { name: 'width' }, features: [reader] })
    const bytes = JSON.stringify(d)
    expect(removeEmptyProjections(d, report)).toBeNull()
    expect(JSON.stringify(d)).toBe(bytes)

    // The name alone does not hold it: nothing reads it here.
    const unread = doc({ dimension: { name: 'width' } })
    expect(removeEmptyProjections(unread, report)?.removed).toHaveLength(1)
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
    const first = removeEmptyProjections(doc(), report)
    const plan = (empty: string[]) => ({ projections: [], constraints: [], empty })
    const second = {
      mutation: { type: 'remove_dangling_content' as const, features: { sk1: plan(['x']), sk2: plan(['y']) } },
      removed: [row('Projection 9', 'sk2')],
    }
    const merged = mergeRemovals(first, second)
    // The plan names the constraints that went along, not the projection alone.
    expect(merged?.mutation.features).toEqual({ sk1: plan(['p_gone', 'c_on', 'd_len', 'x']), sk2: plan(['y']) })
    expect(merged?.removed).toHaveLength(2)
    expect(mergeRemovals(null, second)).toBe(second)
  })
})
