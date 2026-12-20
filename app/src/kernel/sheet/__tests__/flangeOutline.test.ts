import { describe, expect, it } from 'vitest'
import { outlineStartEnd, type OutlinePanel } from '../flangeOutline'

const panel: OutlinePanel = {
  to_flat: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
  loops: [[
    { kind: 'line', a: [0, 0], b: [46, 0], source_edge: 'bottom' },
    { kind: 'line', a: [46, 0], b: [46, 40], source_edge: 'right' },
    { kind: 'line', a: [46, 40], b: [0, 40], source_edge: 'top' },
    { kind: 'line', a: [0, 40], b: [0, 0], source_edge: 'left' },
  ]],
}

describe('outlineStartEnd', () => {
  it('orients an edge along the counter-clockwise panel outline', () => {
    const out = outlineStartEnd(panel, [46, 0, 0], [46, 40, 0])
    expect(out).toEqual({ start: [46, 0, 0], end: [46, 40, 0] })
  })

  it('does not depend on the edge endpoint order', () => {
    const forward = outlineStartEnd(panel, [46, 0, 0], [46, 40, 0])
    const reversed = outlineStartEnd(panel, [46, 40, 0], [46, 0, 0])
    expect(reversed).toEqual(forward)
  })

  it('maps the edge through the panel flat frame before matching', () => {
    // A quarter turn about Z puts the world edge on the flat loop's bottom
    // segment: (0, y) maps to flat (y, 0), so the loop direction still decides
    // the start end.
    const rotated: OutlinePanel = {
      to_flat: { rot: [0, 1, 0, -1, 0, 0, 0, 0, 1], trans: [0, 0, 0] },
      loops: [[
        { kind: 'line', a: [0, 0], b: [40, 0], source_edge: 'edge' },
        { kind: 'line', a: [40, 0], b: [40, 46], source_edge: 'other' },
        { kind: 'line', a: [40, 46], b: [0, 46], source_edge: 'other2' },
        { kind: 'line', a: [0, 46], b: [0, 0], source_edge: 'other3' },
      ]],
    }
    const out = outlineStartEnd(rotated, [0, 40, 0], [0, 0, 0])
    expect(out?.start).toEqual([0, 0, 0])
    expect(out?.end).toEqual([0, 40, 0])
  })

  it('returns null when no outline line matches the projected edge', () => {
    expect(outlineStartEnd(panel, [0, 10, 0], [10, 10, 0])).toBeNull()
  })
})
