// @vitest-environment jsdom
//
// Drawing tree rows take the keyboard like the other trees: one tab stop,
// arrow/Home/End moves, Shift+Arrow extends the range. Focus roves on the
// rows themselves, separate from the selection, and survives a deletion.

import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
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
  visible: false,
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

const SHEET2: DrawingFeature = { ...SHEET, id: 's2' }
const BASE_VIEW2: DrawingFeature = {
  ...BASE_VIEW,
  id: 'v3',
  base_view: { ...BASE_VIEW.base_view, sheet: '@s2' },
}

function makeProps(overrides: Partial<DrawingTreeProps> = {}): DrawingTreeProps {
  return {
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
}

function rowOf(name: string): HTMLElement {
  return screen.getByText(name).closest('li') as HTMLElement
}

function focusRow(row: HTMLElement) {
  act(() => row.focus())
}

function tabStops(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="option"][tabindex="0"]')]
}

describe('DrawingTree keyboard navigation', () => {
  it('gives the first row the single tab stop when nothing is selected', () => {
    const { container } = render(<DrawingTree {...makeProps()} />)
    expect(tabStops(container)).toEqual([rowOf('Sheet 1')])
    for (const row of container.querySelectorAll('[role="option"]')) {
      if (row !== rowOf('Sheet 1')) expect(row.getAttribute('tabindex')).toBe('-1')
    }
  })

  it('gives the selected row the single tab stop', () => {
    const { container } = render(<DrawingTree {...makeProps({ selection: ['v1'] })} />)
    expect(tabStops(container)).toEqual([rowOf('Base view 1')])
  })

  it('moves focus and selection down and up with arrows, including a hidden row', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    const sheet = rowOf('Sheet 1')
    focusRow(sheet)
    fireEvent.keyDown(sheet, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rowOf('Base view 1'))
    expect(props.onSelect).toHaveBeenLastCalledWith('v1', false)
    fireEvent.keyDown(rowOf('Base view 1'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rowOf('Projected view 1'))
    expect(props.onSelect).toHaveBeenLastCalledWith('v2', false)
    fireEvent.keyDown(rowOf('Projected view 1'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rowOf('Base view 1'))
    expect(props.onSelect).toHaveBeenLastCalledWith('v1', false)
    fireEvent.keyDown(rowOf('Base view 1'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rowOf('Sheet 1'))
    expect(props.onSelect).toHaveBeenLastCalledWith('s1', false)
  })

  it('clamps arrows at the ends instead of wrapping', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    focusRow(rowOf('Sheet 1'))
    fireEvent.keyDown(rowOf('Sheet 1'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rowOf('Sheet 1'))
    expect(props.onSelect).not.toHaveBeenCalled()
    focusRow(rowOf('Note 1'))
    fireEvent.keyDown(rowOf('Note 1'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rowOf('Note 1'))
    expect(props.onSelect).not.toHaveBeenCalled()
  })

  it('goes to the first and last row on Home and End', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    focusRow(rowOf('Projected view 1'))
    fireEvent.keyDown(rowOf('Projected view 1'), { key: 'Home' })
    expect(document.activeElement).toBe(rowOf('Sheet 1'))
    expect(props.onSelect).toHaveBeenLastCalledWith('s1', false)
    fireEvent.keyDown(rowOf('Sheet 1'), { key: 'End' })
    expect(document.activeElement).toBe(rowOf('Note 1'))
    expect(props.onSelect).toHaveBeenLastCalledWith('n1', false)
  })

  it('extends the range on Shift+Arrow from the plain-arrow anchor', () => {
    const props = makeProps({ selection: ['s1'] })
    render(<DrawingTree {...props} />)
    focusRow(rowOf('Sheet 1'))
    fireEvent.keyDown(rowOf('Sheet 1'), { key: 'ArrowDown', shiftKey: true })
    expect(document.activeElement).toBe(rowOf('Base view 1'))
    expect(props.onSelectRange).toHaveBeenCalledWith(['s1', 'v1'], [])
    expect(props.onSelect).not.toHaveBeenCalled()
    fireEvent.keyDown(rowOf('Base view 1'), { key: 'ArrowDown', shiftKey: true })
    expect(document.activeElement).toBe(rowOf('Projected view 1'))
    expect(props.onSelectRange).toHaveBeenLastCalledWith(['s1', 'v1', 'v2'], [])
  })

  it('falls back to a plain select on Shift+Arrow with no anchor or selection', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    focusRow(rowOf('Sheet 1'))
    fireEvent.keyDown(rowOf('Sheet 1'), { key: 'ArrowDown', shiftKey: true })
    expect(document.activeElement).toBe(rowOf('Base view 1'))
    expect(props.onSelectRange).not.toHaveBeenCalled()
    expect(props.onSelect).toHaveBeenCalledWith('v1', false)
  })

  it('keeps focus on the next row when the focused row is deleted', () => {
    const props = makeProps()
    const { rerender } = render(<DrawingTree {...props} />)
    focusRow(rowOf('Sheet 1'))
    fireEvent.keyDown(rowOf('Sheet 1'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rowOf('Base view 1'))
    rerender(<DrawingTree {...props} doc={{ oversolved: 1, kind: 'drawing', features: [SHEET, NOTE] }} />)
    expect(document.activeElement).toBe(rowOf('Note 1'))
  })

  it('keeps focus on the previous row when the focused last row is deleted', () => {
    const props = makeProps()
    const { rerender } = render(<DrawingTree {...props} />)
    focusRow(rowOf('Note 1'))
    rerender(<DrawingTree {...props} doc={{ oversolved: 1, kind: 'drawing', features: [SHEET, BASE_VIEW, PROJECTED_VIEW] }} />)
    expect(document.activeElement).toBe(rowOf('Projected view 1'))
  })

  it('does not steal focus back after an arrow clamp onto another row', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    focusRow(rowOf('Sheet 1'))
    fireEvent.keyDown(rowOf('Sheet 1'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rowOf('Sheet 1'))
    focusRow(rowOf('Base view 1'))
    expect(document.activeElement).toBe(rowOf('Base view 1'))
  })

  it('moves the tab stop to the focused row after Shift+Arrow', () => {
    const props = makeProps({ selection: ['s1'] })
    const { container } = render(<DrawingTree {...props} />)
    focusRow(rowOf('Sheet 1'))
    fireEvent.keyDown(rowOf('Sheet 1'), { key: 'ArrowDown', shiftKey: true })
    expect(tabStops(container)).toEqual([rowOf('Base view 1')])
  })

  it('does not move the tab stop when a row button takes focus', () => {
    const { container } = render(<DrawingTree {...makeProps()} />)
    const pencil = within(rowOf('Base view 1')).getByRole('button', { name: 'Edit Base view' })
    act(() => pencil.focus())
    expect(document.activeElement).toBe(pencil)
    expect(tabStops(container)).toEqual([rowOf('Sheet 1')])
  })

  it('keeps focus when a neighbouring row is removed', () => {
    const props = makeProps()
    const { rerender } = render(<DrawingTree {...props} />)
    focusRow(rowOf('Base view 1'))
    rerender(<DrawingTree {...props} doc={{ oversolved: 1, kind: 'drawing', features: [SHEET, BASE_VIEW, NOTE] }} />)
    expect(document.activeElement).toBe(rowOf('Base view 1'))
  })

  it('falls back to the row that took its place after a reorder and deletion', () => {
    const props = makeProps()
    const { rerender } = render(<DrawingTree {...props} />)
    focusRow(rowOf('Base view 1'))
    // A second sheet first moves the focused view from index 1 to index 3.
    rerender(<DrawingTree {...props} doc={{ oversolved: 1, kind: 'drawing', features: [SHEET2, BASE_VIEW2, SHEET, BASE_VIEW, PROJECTED_VIEW, NOTE] }} />)
    rerender(<DrawingTree {...props} doc={{ oversolved: 1, kind: 'drawing', features: [SHEET2, BASE_VIEW2, SHEET, NOTE] }} />)
    expect(document.activeElement).toBe(rowOf('Note 1'))
  })

  it('selects on Enter and Space without a scroll toggle', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    fireEvent.keyDown(rowOf('Base view 1'), { key: 'Enter' })
    expect(props.onSelect).toHaveBeenCalledWith('v1', false)
    fireEvent.keyDown(rowOf('Base view 1'), { key: ' ' })
    expect(props.onSelect).toHaveBeenCalledWith('v1', false)
  })

  it('ignores key events bubbling from a row button', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    const pencil = within(rowOf('Base view 1')).getByRole('button', { name: 'Edit Base view' })
    fireEvent.keyDown(pencil, { key: 'Enter' })
    expect(props.onSelect).not.toHaveBeenCalled()
  })

  it('keeps row buttons tabbable and double-click editing', () => {
    const props = makeProps()
    render(<DrawingTree {...props} />)
    const pencil = within(rowOf('Base view 1')).getByRole('button', { name: 'Edit Base view' })
    expect(pencil.getAttribute('tabindex')).toBeNull()
    fireEvent.click(pencil)
    expect(props.onEdit).toHaveBeenCalledWith('v1')
    fireEvent.doubleClick(rowOf('Projected view 1'))
    expect(props.onEdit).toHaveBeenCalledWith('v2')
  })
})
