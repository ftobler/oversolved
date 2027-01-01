import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import TileMenu from '@/components/dialogs/TileMenu'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import renameIcon from '@/assets/icons/rename.svg'

function tile(label: string, extra: Partial<ContextMenuItem> = {}): ContextMenuItem {
  return { label, icon: renameIcon, onClick: () => {}, ...extra }
}

function topRow(): ContextMenuItem[] {
  return ['Open in new tab', 'Hide', 'Show all parts'].map(label => tile(label))
}

function bottomRow(extra: ContextMenuItem[] = []): ContextMenuItem[] {
  return [...extra, tile('Duplicate'), tile('Fix'), tile('Delete', { danger: true })]
}

function position(el: HTMLElement): [string | undefined, string | undefined] {
  return [el.dataset.row, el.dataset.col]
}

describe('TileMenu rows', () => {
  it('lays 3 and 3 as three columns with Delete in row 2, column 3', () => {
    render(
      <TileMenu
        rows={[topRow(), bottomRow()]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('menu').style.getPropertyValue('--tile-columns')).toBe('3')
    expect(position(screen.getByRole('menuitem', { name: 'Open in new tab' }))).toEqual(['1', '1'])
    expect(position(screen.getByRole('menuitem', { name: 'Show all parts' }))).toEqual(['1', '3'])
    expect(position(screen.getByRole('menuitem', { name: 'Delete' }))).toEqual(['2', '3'])
  })

  it('pads a shorter bottom row before a trailing danger tile', () => {
    const top = [...topRow(), tile('Show flat')]
    render(
      <TileMenu
        rows={[top, [tile('Duplicate'), tile('Fix'), tile('Delete', { danger: true })]]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('menu').style.getPropertyValue('--tile-columns')).toBe('4')
    expect(position(screen.getByRole('menuitem', { name: 'Duplicate' }))).toEqual(['2', '1'])
    expect(position(screen.getByRole('menuitem', { name: 'Fix' }))).toEqual(['2', '2'])
    const del = screen.getByRole('menuitem', { name: 'Delete' })
    expect(position(del)).toEqual(['2', '4'])
    expect(del).toHaveClass('tile-menu-tile--danger')

    const spacers = [...document.querySelectorAll<HTMLElement>('.tile-menu-empty')]
    expect(spacers.map(position)).toEqual([['2', '3']])
  })

  it('pads a shorter non-danger row at the end', () => {
    render(
      <TileMenu
        rows={[topRow(), bottomRow([tile('Replace part')])]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    const spacers = [...document.querySelectorAll<HTMLElement>('.tile-menu-empty')]
    expect(spacers.map(position)).toEqual([['1', '4']])
    expect(position(screen.getByRole('menuitem', { name: 'Delete' }))).toEqual(['2', '4'])
  })

  it('renders empty cells as non-focusable spacers with no label', () => {
    const top = [...topRow(), tile('Show flat')]
    render(
      <TileMenu
        rows={[top, [tile('Duplicate'), tile('Fix'), tile('Delete', { danger: true })]]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    const spacer = document.querySelector('.tile-menu-empty') as HTMLElement
    expect(spacer).toBeTruthy()
    expect(spacer.tagName).not.toBe('BUTTON')
    expect(spacer).not.toHaveAttribute('tabindex')
    expect(spacer).toHaveAttribute('aria-hidden', 'true')
    expect(spacer.textContent).toBe('')
    expect(screen.getAllByRole('menuitem')).toHaveLength(7)
  })

  it('moves with arrow keys by grid position, skipping empty cells', () => {
    const top = [...topRow(), tile('Show flat')]
    render(
      <TileMenu
        rows={[top, [tile('Duplicate'), tile('Fix'), tile('Delete', { danger: true })]]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    const duplicate = screen.getByRole('menuitem', { name: 'Duplicate' })
    const fix = screen.getByRole('menuitem', { name: 'Fix' })
    const del = screen.getByRole('menuitem', { name: 'Delete' })
    const showAll = screen.getByRole('menuitem', { name: 'Show all parts' })
    const showFlat = screen.getByRole('menuitem', { name: 'Show flat' })

    duplicate.focus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(fix).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(del).toHaveFocus()

    showAll.focus()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(del).toHaveFocus()

    showFlat.focus()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(del).toHaveFocus()

    del.focus()
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(showFlat).toHaveFocus()
  })

  it('steps straight between aligned rows', () => {
    render(
      <TileMenu
        rows={[topRow(), bottomRow()]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    const showAll = screen.getByRole('menuitem', { name: 'Show all parts' })
    const del = screen.getByRole('menuitem', { name: 'Delete' })

    showAll.focus()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(del).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(showAll).toHaveFocus()
  })

  it('skips disabled tiles and keeps their slots in the rows layout', () => {
    render(
      <TileMenu
        rows={[
          [tile('Open in new tab'), tile('Hide'), tile('Show all parts')],
          [tile('Duplicate'), tile('Fix', { disabled: true }), tile('Delete', { danger: true })],
        ]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    const duplicate = screen.getByRole('menuitem', { name: 'Duplicate' })
    const hide = screen.getByRole('menuitem', { name: 'Hide' })
    const fix = screen.getByRole('menuitem', { name: 'Fix' })
    const del = screen.getByRole('menuitem', { name: 'Delete' })
    expect(fix).toBeDisabled()
    expect(position(fix)).toEqual(['2', '2'])

    duplicate.focus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(del).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(duplicate).toHaveFocus()

    hide.focus()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(del).toHaveFocus()
  })

  it('lays a five-tile change row over a three-tile view row as five columns', () => {
    const change = ['Replace part', 'Duplicate', 'Align', 'Fix'].map(label => tile(label))
    render(
      <TileMenu
        rows={[topRow(), [...change, tile('Delete', { danger: true })]]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('menu').style.getPropertyValue('--tile-columns')).toBe('5')
    expect(position(screen.getByRole('menuitem', { name: 'Delete' }))).toEqual(['2', '5'])
    const spacers = [...document.querySelectorAll<HTMLElement>('.tile-menu-empty')]
    expect(spacers.map(position)).toEqual([['1', '4'], ['1', '5']])
  })

  it('keeps the flat items path at four columns', () => {
    render(
      <TileMenu
        items={['A', 'B', 'C', 'D', 'E', 'F'].map(label => tile(label))}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('menu').style.getPropertyValue('--tile-columns')).toBe('4')
    expect(position(screen.getByRole('menuitem', { name: 'F' }))).toEqual(['2', '2'])
  })
})
