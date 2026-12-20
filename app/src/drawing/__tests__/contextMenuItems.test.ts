import { describe, expect, it, vi } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import { drawingContextMenuItems, type DrawingMenuHandlers } from '@/drawing/contextMenuItems'

// The builder reads only `kind`, `id`, `label` and `visible`; the fixture
// carries just those, cast at the boundary like the other drawing unit tests.
function docOf(features: object[]): DrawingDoc {
  return { features } as unknown as DrawingDoc
}

const DOC = docOf([
  { kind: 'sheet', id: 's1' },
  { kind: 'base_view', id: 'v1', label: 'Front' },
  { kind: 'base_view', id: 'v2', visible: false },
  { kind: 'note', id: 'n1' },
  { kind: 'dimension', id: 'd1' },
  { kind: 'centre_mark', id: 'm1' },
])

function handlers(): DrawingMenuHandlers & { [K in keyof DrawingMenuHandlers]: ReturnType<typeof vi.fn> } {
  return {
    onEdit: vi.fn(),
    onRename: vi.fn(),
    onToggleVisible: vi.fn(),
    onDelete: vi.fn(),
  }
}

const labels = (id: string) => drawingContextMenuItems(DOC, id, handlers()).map(item => item.label)

describe('drawingContextMenuItems', () => {
  it('gives a view Edit, Rename, Hide and Delete', () => {
    expect(labels('v1')).toEqual(['Edit', 'Rename', 'Hide', 'Delete'])
  })

  it('offers Show for a hidden view', () => {
    expect(labels('v2')).toEqual(['Edit', 'Rename', 'Show', 'Delete'])
  })

  it('gives a sheet no visibility entry', () => {
    expect(labels('s1')).toEqual(['Edit', 'Rename', 'Delete'])
  })

  it('gives a note the view entries', () => {
    expect(labels('n1')).toEqual(['Edit', 'Rename', 'Hide', 'Delete'])
  })

  it('gives a dimension and a centre mark Edit and Delete only', () => {
    expect(labels('d1')).toEqual(['Edit', 'Delete'])
    expect(labels('m1')).toEqual(['Edit', 'Delete'])
  })

  it('builds nothing for a missing feature', () => {
    expect(labels('gone')).toEqual([])
  })

  it('runs each entry through its handler with the feature id', () => {
    const h = handlers()
    const items = drawingContextMenuItems(DOC, '@v1', h)
    for (const item of items) item.onClick()
    expect(h.onEdit).toHaveBeenCalledWith('v1')
    expect(h.onRename).toHaveBeenCalledWith('v1', 'Front')
    expect(h.onToggleVisible).toHaveBeenCalledWith('v1', false)
    expect(h.onDelete).toHaveBeenCalledWith('v1')
    const hidden = handlers()
    drawingContextMenuItems(DOC, 'v2', hidden).find(item => item.label === 'Show')!.onClick()
    expect(hidden.onToggleVisible).toHaveBeenCalledWith('v2', true)
  })

  it('marks Delete as the danger entry', () => {
    const items = drawingContextMenuItems(DOC, 'v1', handlers())
    expect(items.filter(item => item.danger).map(item => item.label)).toEqual(['Delete'])
  })
})
