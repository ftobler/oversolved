import { describe, it, expect } from 'vitest'
import { gridSlotAt, liftedTileOffset, type GridTileRect } from '../workspaceGridSlot'

// Three columns of 100x80 tiles with a 20px gutter. Index i is the tile that
// would hold a workspace in reading order; slots are insertion indices between
// those tiles (the dragged tile is not among the rects).
function grid(count = 8): GridTileRect[] {
  return Array.from({ length: count }, (_, i) => ({
    left: (i % 3) * 120,
    top: Math.floor(i / 3) * 100,
    width: 100,
    height: 80,
  }))
}

describe('gridSlotAt', () => {
  it('inserts at the start before the first tile', () => {
    expect(gridSlotAt(grid(), { x: 10, y: 10 })).toBe(0)
  })

  it('inserts between tiles in a row', () => {
    expect(gridSlotAt(grid(), { x: 110, y: 40 })).toBe(1)
    expect(gridSlotAt(grid(), { x: 230, y: 40 })).toBe(2)
  })

  it('inserts at the end of a row', () => {
    expect(gridSlotAt(grid(), { x: 350, y: 40 })).toBe(3)
    expect(gridSlotAt(grid(), { x: 350, y: 140 })).toBe(6)
  })

  it('inserts across a row boundary in the second row', () => {
    expect(gridSlotAt(grid(), { x: 110, y: 140 })).toBe(4)
  })

  it('inserts after the last tile when the pointer is past the grid', () => {
    expect(gridSlotAt(grid(), { x: 240, y: 240 })).toBe(8)
  })

  it('has exactly one slot for an empty grid', () => {
    expect(gridSlotAt([], { x: 40, y: 40 })).toBe(0)
  })
})

describe('liftedTileOffset', () => {
  // The tile's own cell origins in the same reading order, the dragged one
  // included. These are the tiles the page renders before the drop slot moves.
  const cells = () => grid().map(rect => ({ x: rect.left, y: rect.top }))

  it("keeps the raw pointer delta while the drop slot is the tile's own", () => {
    expect(liftedTileOffset({ x: 12, y: -7 }, cells(), 4, 4)).toEqual({ x: 12, y: -7 })
  })

  it('cancels the cell displacement when the slot is in another column', () => {
    // Cell 0 sits 120px left of cell 1, so the rendered tile must come back.
    expect(liftedTileOffset({ x: 10, y: 40 }, cells(), 0, 1)).toEqual({ x: -110, y: 40 })
    expect(liftedTileOffset({ x: 10, y: 40 }, cells(), 2, 0)).toEqual({ x: 250, y: 40 })
  })

  it('cancels the cell displacement when the slot is in another row', () => {
    // Cell 1 sits 100px above cell 4.
    expect(liftedTileOffset({ x: 15, y: 30 }, cells(), 1, 4)).toEqual({ x: 15, y: -70 })
  })

  it('falls back to the raw pointer delta when no cell was measured', () => {
    expect(liftedTileOffset({ x: 1, y: 2 }, [], 0, 0)).toEqual({ x: 1, y: 2 })
  })
})
