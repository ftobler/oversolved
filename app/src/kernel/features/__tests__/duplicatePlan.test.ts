// Which of two equal elements the cleanup keeps.
import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { makeAncestryQuery } from '../../queryWire'
import { planDuplicates } from '../duplicatePlan'
import type { DuplicateEntity } from '../duplicateEntities'

type Row = Record<string, unknown>

const member = (id: string): Row => ({ id: `f_${id}`, kind: 'projection', source: '?face', members: { t: id } })
const held = (id: string): Row => ({ id: `p_${id}`, kind: 'projection', source: '?edge', target: `$${id}` })
const picked = (id: string): Row => ({
  id: 'sk2', kind: 'sketch', plane: makeAncestryQuery(['@sk1', `@sk1/${id}`, 'surface:0'], 'flatface', null),
})
const direct = (id: string): Row => ({ id: 'pl', kind: 'plane', definition: { p1: `@sk1/${id}/start` } })

/** The one of `a` and `b` that goes, both ways round. */
function removed(constraints: Row[], later: Row[] = [], group: DuplicateEntity[] = [{ id: 'a', turn: 0 }, { id: 'b', turn: 0 }]) {
  const sketch = {
    id: 'sk1', kind: 'sketch', constraints, entities: [{ id: 'a', kind: 'line' }, { id: 'b', kind: 'line' }],
  }
  const doc = { version: 12, kind: 'part', features: [sketch, ...later] } as unknown as PartDoc
  return planDuplicates(doc, sketch as unknown as SketchFeature, [group])
}

describe('planDuplicates', () => {
  it('keeps the earlier one when nothing else decides', () => {
    expect(removed([])).toEqual([[{ remove: 'b', keep: 'a', turn: 0 }]])
  })

  it.each([
    ['a face member', [member('b')], []],
    ['a projected element', [held('b')], []],
    ['a picked element', [], [picked('b')]],
    ['a referenced element', [], [direct('b')]],
    ['a curve picked as a whole', [], [{ id: 'ex', kind: 'extrude', extrude: { sketch: 'entity:sk1:b' } }]],
    ['a curve whose point was picked', [], [{ id: 'ho', kind: 'hole', hole: { sketch: ['vertex:sk1:b:start'] } }]],
    ['a face member over a projected one', [held('a'), member('b')], []],
    ['a projected element over a picked one', [held('b')], [picked('a')]],
    ['a picked element over a referenced one', [], [direct('a'), picked('b')]],
  ])('keeps %s', (_, constraints, later) => {
    expect(removed(constraints, later)).toEqual([[{ remove: 'a', keep: 'b', turn: 0 }]])
  })

  it('keeps the earlier of two projections', () => {
    expect(removed([held('b'), held('a')])[0][0].keep).toBe('a')
  })

  it('does not count the sketch itself, a longer id or free text', () => {
    expect(removed(
      [{ id: 'c', kind: 'horizontal', target: '$b' }, { id: 'n', kind: 'note', at: '@sk1/b' }],
      [direct('bb'), { id: 'v', kind: 'variable', label: '?b;@sk1/b' }],
    )[0][0].keep).toBe('a')
  })

  it('turns the others against the one that stays', () => {
    const group: DuplicateEntity[] = [{ id: 'a', turn: 0 }, { id: 'b', turn: 3 }, { id: 'c', turn: 2 }]
    expect(removed([held('b')], [], group)).toEqual([[
      { remove: 'a', keep: 'b', turn: 1 }, { remove: 'c', keep: 'b', turn: 3 },
    ]])
  })
})
