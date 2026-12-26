// @vitest-environment jsdom
//
// Drawing tree rows carry the part tree's pencil: pencil, then the eye (or the
// sheet's placeholder), then the tridot. The pencil opens the row's card and
// neither selects nor arms the sheet reorder; while the row is edited the
// pencil's slot holds OK and Cancel. The row menu leads with Edit.

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { DrawingDoc, DrawingFeature } from '@/types/generated/drawing'
import { DrawingTree, type DrawingTreeProps } from '@/components/drawing/DrawingTree'

const SHEET: DrawingFeature = {
  kind: 'sheet',
  id: 's1',
  sheet: {
    size: 'A4',
    orientation: 'landscape',
    scale: [1, 1],
    title_block: { title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '', surface_finish: '', drawn_by: '', checked_by: '', approved_by: '' },
  },
}

const BASE_VIEW: DrawingFeature = {
  kind: 'base_view',
  id: 'v1',
  base_view: {
    sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' },
    scale: [1, 1],
    at: [160, 180],
  },
}

const PROJECTED_VIEW: DrawingFeature = {
  kind: 'projected_view',
  id: 'v2',
  projected_view: { parent: '@v1', from: 'above', offset: 60 },
}

const NOTE: DrawingFeature = {
  kind: 'note',
  id: 'n1',
  note: { attach: { sheet: '@s1' }, at: [20, 20], text: 'NOTE', leader: { at: [0, 0] } },
}

const DOC: DrawingDoc = {
  oversolved: 1,
  kind: 'drawing',
  features: [SHEET, BASE_VIEW, PROJECTED_VIEW, NOTE],
}

function renderTree(overrides: Partial<DrawingTreeProps> = {}) {
  const props: DrawingTreeProps = {
    doc: DOC,
    statuses: [],
    selection: [],
    editingId: null,
    onSelect: vi.fn(),
    onSelectRange: vi.fn(),
    onEdit: vi.fn(),
    onOpenSourceNewTab: vi.fn(),
    onReplaceSource: vi.fn(),
    onDuplicate: vi.fn(),
    onRename: vi.fn(),
    onToggleVisible: vi.fn(),
    onDelete: vi.fn(),
    onReorderSheet: vi.fn(),
    onCommitEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    ...overrides,
  }
  return { ...render(<DrawingTree {...props} />), props }
}

function rowOf(name: string): HTMLElement {
  return screen.getByText(name).closest('li') as HTMLElement
}

function actionClasses(row: HTMLElement): string[] {
  const actions = row.querySelector('.feature-item-actions')!
  return [...actions.children].map(child => child.className)
}

describe('DrawingTree edit button', () => {
  it('puts a named pencil on every row kind', () => {
    renderTree()
    expect(within(rowOf('Sheet 1')).getByRole('button', { name: 'Edit Sheet' })).toBeInTheDocument()
    expect(within(rowOf('Base view 1')).getByRole('button', { name: 'Edit Base view' })).toBeInTheDocument()
    expect(within(rowOf('Projected view 1')).getByRole('button', { name: 'Edit Projected view' })).toBeInTheDocument()
    expect(within(rowOf('Note 1')).getByRole('button', { name: 'Edit Note' })).toBeInTheDocument()
  })

  it('orders pencil, eye or placeholder, tridot so the tridots align', () => {
    renderTree()
    expect(actionClasses(rowOf('Sheet 1'))).toEqual([
      'feature-edit-btn', 'feature-visibility-placeholder', 'feature-context-btn',
    ])
    expect(actionClasses(rowOf('Base view 1'))).toEqual([
      'feature-edit-btn', 'feature-visibility-btn', 'feature-context-btn',
    ])
  })

  it('opens the card once without selecting or arming a reorder', () => {
    const { props } = renderTree()
    const sheetRow = rowOf('Sheet 1')
    const pencil = within(sheetRow).getByRole('button', { name: 'Edit Sheet' })
    fireEvent.pointerDown(pencil, { button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 80, buttons: 1 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 80 })
    fireEvent.click(pencil)
    expect(props.onEdit).toHaveBeenCalledTimes(1)
    expect(props.onEdit).toHaveBeenCalledWith('s1')
    expect(props.onSelect).not.toHaveBeenCalled()
    expect(props.onReorderSheet).not.toHaveBeenCalled()
    expect(sheetRow).not.toHaveClass('dragging')
  })

  it('swaps the pencil for OK and Cancel while the row is edited', () => {
    renderTree({ editingId: 'v1', selection: ['v1'] })
    const row = rowOf('Base view 1')
    expect(within(row).queryByRole('button', { name: 'Edit Base view' })).toBeNull()
    expect(actionClasses(row)).toEqual(['feature-ok-btn', 'feature-cancel-btn'])
    expect(within(rowOf('Sheet 1')).getByRole('button', { name: 'Edit Sheet' })).toBeInTheDocument()
  })

  it('leads the row menu with Edit, which opens the card', () => {
    const { props } = renderTree()
    fireEvent.click(within(rowOf('Base view 1')).getByRole('button', { name: 'Base view 1 options' }))
    const menu = screen.getByRole('menu')
    const items = within(menu).getAllByRole('menuitem')
    expect(items[0]).toHaveAccessibleName('Edit')
    fireEvent.click(items[0]!)
    expect(props.onEdit).toHaveBeenCalledWith('v1')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens a projected view row\'s root source and closes the menu', () => {
    const { props } = renderTree()
    fireEvent.click(within(rowOf('Projected view 1')).getByRole('button', { name: 'Projected view 1 options' }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Open in new tab' }))
    expect(props.onOpenSourceNewTab).toHaveBeenCalledWith('part-1')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('replaces the root source from a projected view row and closes the menu', () => {
    const { props } = renderTree()
    fireEvent.click(within(rowOf('Projected view 1')).getByRole('button', { name: 'Projected view 1 options' }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Replace part' }))
    expect(props.onReplaceSource).toHaveBeenCalledWith('v1', 'part-1')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('duplicates a base view row from its menu', () => {
    const { props } = renderTree()
    fireEvent.click(within(rowOf('Base view 1')).getByRole('button', { name: 'Base view 1 options' }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Duplicate' }))
    expect(props.onDuplicate).toHaveBeenCalledWith('v1')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
