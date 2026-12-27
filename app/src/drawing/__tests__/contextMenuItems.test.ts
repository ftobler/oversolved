import { describe, expect, it, vi } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import { drawingContextMenuItems, type DrawingMenuHandlers } from '@/drawing/contextMenuItems'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import assemblyIcon from '@/assets/icons/assembly.svg'

// The builder reads `kind`, `id`, `label`, `visible`, a base view's source and
// a derived view's parent; the fixture carries just those, cast at the
// boundary like the other drawing unit tests.
function docOf(features: object[]): DrawingDoc {
  return { features } as unknown as DrawingDoc
}

const DOC = docOf([
  { kind: 'sheet', id: 's1' },
  { kind: 'base_view', id: 'v1', label: 'Front', base_view: { source: { doc_id: 'part-1', kind: 'part' } } },
  { kind: 'base_view', id: 'v2', visible: false, base_view: { source: { doc_id: 'asm-1', kind: 'assembly' } } },
  { kind: 'projected_view', id: 'v3', projected_view: { parent: '@v2' } },
  { kind: 'section_view', id: 'v4', section_view: { parent: '@v3' } },
  { kind: 'detail_view', id: 'v5', detail_view: { parent: '@v1' } },
  { kind: 'local_cut', id: 'c1', local_cut: { view: '@v3' } },
  { kind: 'note', id: 'n1' },
  { kind: 'text', id: 't1' },
  { kind: 'dimension', id: 'd1' },
  { kind: 'centre_mark', id: 'm1' },
])

function handlers(): DrawingMenuHandlers & { [K in keyof DrawingMenuHandlers]: ReturnType<typeof vi.fn> } {
  return {
    onEdit: vi.fn(),
    onOpenSourceNewTab: vi.fn(),
    onReplaceSource: vi.fn(),
    onDuplicate: vi.fn(),
    onRename: vi.fn(),
    onToggleVisible: vi.fn(),
    onDelete: vi.fn(),
  }
}

const labels = (id: string, doc: DrawingDoc = DOC) =>
  drawingContextMenuItems(doc, id, handlers()).map(item => item.label)

describe('drawingContextMenuItems', () => {
  it('gives a base view the full menu', () => {
    expect(labels('v1')).toEqual(['Edit', 'Open in new tab', 'Replace part', 'Duplicate', 'Rename', 'Hide', 'Delete'])
  })

  it('offers Show for a hidden view', () => {
    expect(labels('v2')).toEqual(['Edit', 'Open in new tab', 'Replace assembly', 'Duplicate', 'Rename', 'Show', 'Delete'])
  })

  it('opens and replaces but does not duplicate a derived view or a local cut', () => {
    for (const [id, replace] of [
      ['v3', 'Replace assembly'], ['v4', 'Replace assembly'], ['v5', 'Replace part'], ['c1', 'Replace assembly'],
    ] as const) {
      expect(labels(id)).toEqual(['Edit', 'Open in new tab', replace, 'Rename', 'Hide', 'Delete'])
    }
  })

  it('replaces the document of the root base view, whichever view was clicked', () => {
    const h = handlers()
    for (const [id, base, source] of [
      ['v1', 'v1', 'part-1'], ['v3', 'v2', 'asm-1'], ['v4', 'v2', 'asm-1'], ['v5', 'v1', 'part-1'], ['c1', 'v2', 'asm-1'],
    ] as const) {
      drawingContextMenuItems(DOC, id, h).find(item => item.label.startsWith('Replace'))!.onClick()
      expect(h.onReplaceSource).toHaveBeenLastCalledWith(base, source)
    }
  })

  it('gives a sheet neither item nor a visibility entry', () => {
    expect(labels('s1')).toEqual(['Edit', 'Rename', 'Delete'])
  })

  it('duplicates but does not open a note or a text', () => {
    for (const id of ['n1', 't1']) {
      expect(labels(id)).toEqual(['Edit', 'Duplicate', 'Rename', 'Hide', 'Delete'])
    }
  })

  it('gives a dimension and a centre mark Edit and Delete only', () => {
    expect(labels('d1')).toEqual(['Edit', 'Delete'])
    expect(labels('m1')).toEqual(['Edit', 'Delete'])
  })

  it('builds nothing for a missing feature', () => {
    expect(labels('gone')).toEqual([])
  })

  it('drops Open and Replace for a view whose base is gone or cyclic', () => {
    const dangling = docOf([{ kind: 'projected_view', id: 'p1', projected_view: { parent: '@gone' } }])
    expect(labels('p1', dangling)).toEqual(['Edit', 'Rename', 'Hide', 'Delete'])
    const cycle = docOf([
      { kind: 'projected_view', id: 'p1', projected_view: { parent: '@p2' } },
      { kind: 'projected_view', id: 'p2', projected_view: { parent: '@p1' } },
    ])
    expect(labels('p1', cycle)).toEqual(['Edit', 'Rename', 'Hide', 'Delete'])
  })

  it('opens the root base view\'s source with its kind\'s icon', () => {
    const h = handlers()
    const open = (id: string) => drawingContextMenuItems(DOC, id, h).find(item => item.label === 'Open in new tab')!
    expect(open('v1').icon).toBe(featurePartIcon)
    expect(open('v4').icon).toBe(assemblyIcon)
    open('v4').onClick()
    expect(h.onOpenSourceNewTab).toHaveBeenCalledWith('asm-1')
    open('v5').onClick()
    expect(h.onOpenSourceNewTab).toHaveBeenLastCalledWith('part-1')
  })

  it('runs each entry through its handler with the feature id', () => {
    const h = handlers()
    const items = drawingContextMenuItems(DOC, '@v1', h)
    for (const item of items) item.onClick()
    expect(h.onEdit).toHaveBeenCalledWith('v1')
    expect(h.onOpenSourceNewTab).toHaveBeenCalledWith('part-1')
    expect(h.onReplaceSource).toHaveBeenCalledWith('v1', 'part-1')
    expect(h.onDuplicate).toHaveBeenCalledWith('v1')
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
