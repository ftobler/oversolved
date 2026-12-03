// The entry row drag's geometry: a pointer drops below every other row whose
// midpoint it has passed, and the preview shows the dragged row at that slot
// among the group's others.
import { describe, it, expect } from 'vitest'
import { previewGroupOrder, rowSlotAt } from '@/pages/useEntryRowDrag'

describe('entry row drag', () => {
  it('counts the midpoints above the pointer', () => {
    const mids = [50, 150, 250]
    expect(rowSlotAt(mids, 0)).toBe(0)
    expect(rowSlotAt(mids, 100)).toBe(1)
    expect(rowSlotAt(mids, 249)).toBe(2)
    expect(rowSlotAt(mids, 999)).toBe(3)
  })

  it('previews the dragged row at its slot among the others', () => {
    const group = ['a', 'b', 'c', 'd']
    expect(previewGroupOrder(group, { id: 'a', slot: 2 })).toEqual(['b', 'c', 'a', 'd'])
    expect(previewGroupOrder(group, { id: 'd', slot: 0 })).toEqual(['d', 'a', 'b', 'c'])
    expect(previewGroupOrder(group, { id: 'b', slot: 99 })).toEqual(['a', 'c', 'd', 'b'])
  })

  it('leaves a group untouched by a drag in another group', () => {
    expect(previewGroupOrder(['a', 'b'], { id: 'x', slot: 0 })).toEqual(['a', 'b'])
    expect(previewGroupOrder(['a', 'b'], null)).toEqual(['a', 'b'])
  })
})
