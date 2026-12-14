// @vitest-environment node
// The drawing selection model without a canvas: replace, toggle, range, clear
// and prune, the pick-to-feature rule hover and click share, and the inclusive
// lasso rectangle rule.

import { describe, expect, it } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import {
  clear,
  lassoSelect,
  prune,
  range,
  replace,
  targetOfPick,
  toggle,
} from '@/drawing/selection'

const DOC: DrawingDoc = {
  oversolved: 1,
  kind: 'drawing',
  standard: 'iso',
  features: [
    { id: 's1', kind: 'sheet', sheet: { size: 'A3', orientation: 'landscape', scale: [1, 1], title_block: { title: '', number: '', revision: '', material: '', drawn_by: '', checked_by: '', date: '' } } },
    { id: 'v1', kind: 'base_view', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] } },
    { id: 'v2', kind: 'base_view', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'top' }, at: [200, 100] } },
    { id: 'n1', kind: 'note', note: { attach: { sheet: '@s1' }, at: [20, 20], text: 'NOTE' } },
    { id: 'd1', kind: 'dimension', dimension: { view: '@v1', kind: 'linear_h', a: { ref: 'a', role: 'mid' }, b: { ref: 'b', role: 'mid' }, text_at: [0, 0] } },
  ],
}

describe('drawing selection operations', () => {
  it('replaces with one id or a set and clears to empty', () => {
    expect(replace('v1')).toEqual(['v1'])
    expect(replace(['v1', 'v2'])).toEqual(['v1', 'v2'])
    expect(replace(null)).toEqual([])
    expect(clear()).toEqual([])
  })

  it('toggles one id in and out without duplicates', () => {
    expect(toggle([], 'v1')).toEqual(['v1'])
    expect(toggle(['v1'], 'v2')).toEqual(['v1', 'v2'])
    expect(toggle(['v1', 'v2'], 'v1')).toEqual(['v2'])
  })

  it('adds the tree range from the anchor to the target in drawn order', () => {
    const order = ['s1', 'v1', 'n1', 'd1', 'v2']
    expect(range(['v1'], order, 'v1', 'v2')).toEqual(['v1', 'n1', 'd1', 'v2'])
    expect(range(['v2'], order, 'v2', 'v1')).toEqual(['v1', 'n1', 'd1', 'v2'])
    expect(range(['n1'], order, 'n1', 'n1')).toEqual(['n1'])
    expect(range([], order, null, 'v2')).toEqual(['v2'])
    expect(range([], order, 'gone', 'v2')).toEqual(['v2'])
  })

  it('prunes ids after a delete and after an undo brings them back', () => {
    const deleted: DrawingDoc = {
      ...DOC,
      features: DOC.features.filter(feature => feature.id !== 'n1'),
    }
    expect(prune(deleted, ['v1', 'n1', 'v2'])).toEqual(['v1', 'v2'])
    expect(prune(DOC, ['v1', 'v2'])).toEqual(['v1', 'v2'])
    expect(prune(DOC, ['v1', 'gone'])).toEqual(['v1'])
    expect(prune(DOC, ['gone'])).toEqual([])
  })
})

describe('targetOfPick', () => {
  it('maps a view line, a note, a dimension and the title block to features', () => {
    expect(targetOfPick({ kind: 'edge', view: 'v1', minted: 'q' })).toBe('v1')
    expect(targetOfPick({ kind: 'outline', view: 'v2', face: 'f' })).toBe('v2')
    expect(targetOfPick({ kind: 'view', view: 'v1' })).toBe('v1')
    expect(targetOfPick({ kind: 'note', feature: 'n1' })).toBe('n1')
    expect(targetOfPick({ kind: 'dimension', feature: 'd1', view: 'v1' })).toBe('d1')
    expect(targetOfPick({ kind: 'title', feature: 's1', field: 'title' })).toBe('s1')
    expect(targetOfPick(null)).toBeNull()
  })
})

describe('lassoSelect', () => {
  const boxes = [
    { id: 'inside', minX: 10, minY: 10, maxX: 20, maxY: 20 },
    { id: 'touching', minX: 0, minY: 0, maxX: 10, maxY: 10 },
    { id: 'crossing', minX: 15, minY: 15, maxX: 30, maxY: 30 },
    { id: 'outside', minX: 40, minY: 40, maxX: 50, maxY: 50 },
  ]

  it('selects a box wholly inside, including one touching the edge', () => {
    expect(lassoSelect(boxes, { minX: 0, minY: 0, maxX: 25, maxY: 25 }))
      .toEqual(['inside', 'touching'])
  })

  it('skips a box crossing the edge and one outside', () => {
    const picked = lassoSelect(boxes, { minX: 0, minY: 0, maxX: 25, maxY: 25 })
    expect(picked).not.toContain('crossing')
    expect(picked).not.toContain('outside')
  })

  it('normalises a dragged region whose start is the bottom-right corner', () => {
    expect(lassoSelect(boxes, { minX: 25, minY: 25, maxX: 0, maxY: 0 }))
      .toEqual(['inside', 'touching'])
  })
})
