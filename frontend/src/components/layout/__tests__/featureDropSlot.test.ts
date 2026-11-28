import { describe, it, expect } from 'vitest'
import { previewOrder, slotAt } from '@/components/layout/featureDropSlot'

// The list rows laid out with a gap between them, like `.feature-item` with its
// 2px block margins. The gap is the dead band the native drop used to leave; the
// slot rule must read the row rects, never the gap.
function rows(count: number, gap = 4, height = 40) {
  return Array.from({ length: count }, (_, i) => ({ top: i * (height + gap), height }))
}

describe('slotAt', () => {
  const fiveRows = rows(5)

  it('maps each row half to the slot above or below it', () => {
    for (let i = 0; i < fiveRows.length; i++) {
      const { top, height } = fiveRows[i]
      expect(slotAt(fiveRows, top + height / 4, 0)).toBe(i)
      expect(slotAt(fiveRows, top + (height * 3) / 4, 0)).toBe(i + 1)
    }
  })

  it('maps a gap between two rows to the next row index', () => {
    for (let i = 0; i < fiveRows.length - 1; i++) {
      const gapY = fiveRows[i].top + fiveRows[i].height + 2
      expect(slotAt(fiveRows, gapY, 0)).toBe(i + 1)
    }
  })

  it('maps the band a rollback bar occupies to the slot between its rows', () => {
    // The bar is drawn in the gap between rows, so the band is the same gap the
    // bar sits in. It must resolve to the slot between the two rows.
    const upper = fiveRows[2]
    const barY = upper.top + upper.height + 2
    expect(slotAt(fiveRows, barY, 0)).toBe(3)
  })

  it('maps below the last row to the end and above the first to minSlot', () => {
    expect(slotAt(fiveRows, 10_000, 0)).toBe(fiveRows.length)
    expect(slotAt(fiveRows, -10, 0)).toBe(0)
  })

  it('clamps a pointer over a built-in row to the first user slot', () => {
    for (let i = 0; i < 4; i++) {
      expect(slotAt(fiveRows, fiveRows[i].top + 10, 4)).toBe(4)
    }
    // The first user row's own upper half is the first user slot too.
    expect(slotAt(fiveRows, fiveRows[4].top + 10, 4)).toBe(4)
    expect(slotAt(fiveRows, fiveRows[4].top + 30, 4)).toBe(5)
  })
})

describe('previewOrder', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']

  it('moves a row down to the slot it was released over', () => {
    expect(previewOrder(ids, 'a', 3)).toEqual(['b', 'c', 'a', 'd', 'e'])
  })

  it('moves a row up to the slot it was released over', () => {
    expect(previewOrder(ids, 'e', 1)).toEqual(['a', 'e', 'b', 'c', 'd'])
  })

  it('moves to either end', () => {
    expect(previewOrder(ids, 'c', 0)).toEqual(['c', 'a', 'b', 'd', 'e'])
    expect(previewOrder(ids, 'c', 5)).toEqual(['a', 'b', 'd', 'e', 'c'])
  })

  it('keeps the committed order for the row\'s own slot and the one below it', () => {
    // These are the two slots a release in place resolves to; both are no-ops
    // and the applier treats them the same way.
    expect(previewOrder(ids, 'c', 2)).toBe(ids)
    expect(previewOrder(ids, 'c', 3)).toBe(ids)
  })

  it('clamps a slot past the end and ignores an unknown row', () => {
    expect(previewOrder(ids, 'a', 99)).toEqual(['b', 'c', 'd', 'e', 'a'])
    expect(previewOrder(ids, 'zz', 2)).toBe(ids)
  })

  it('lands a row dragged down into the bar slot above the bar', () => {
    // The bar holds slot 3, between c and d. The row's final index is one below
    // the bar, so a committed reorder leaves it unshaded and the bar after it.
    expect(previewOrder(ids, 'a', 3)).toEqual(['b', 'c', 'a', 'd', 'e'])
  })

  it('lands a row dragged up into the bar slot below the bar', () => {
    // The row's final index is the bar's own slot, so the bar is drawn above it.
    expect(previewOrder(ids, 'e', 3)).toEqual(['a', 'b', 'c', 'e', 'd'])
  })
})
