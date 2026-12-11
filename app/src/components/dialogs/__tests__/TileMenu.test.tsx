import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import TileMenu from '@/components/dialogs/TileMenu'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import { registerCommand, clearAllHandlers, dispatchKey } from '@/hooks/commandRegistry'
import { modalOwnsEscape, resetModalEscape } from '@/utils/core/modalEscape'
import renameIcon from '@/assets/icons/rename.svg'

// The menu is used for the library's import door, so it has to work without a
// mouse: focus moves in on open, the arrows walk the grid, Escape closes, and
// a pick hands focus back to whatever opened it.

function tile(label: string, extra: Partial<ContextMenuItem> = {}): ContextMenuItem {
  return { label, icon: renameIcon, onClick: () => {}, ...extra }
}

function items(onOne: () => void = () => {}, onTwo: () => void = () => {}) {
  return [tile('One', { onClick: onOne }), tile('Two', { onClick: onTwo })]
}

describe('TileMenu tiles', () => {
  it('draws each item as an icon tile named by its label, with the label as its hover tip', () => {
    render(<TileMenu items={items()} position={[0, 0]} onClose={() => {}} />)
    const one = screen.getByRole('menuitem', { name: 'One' })
    expect(one).toHaveClass('tile-menu-tile')
    expect(one.querySelector('.icon')).not.toBeNull()
    expect(one.querySelector('.tile-menu-tip')?.textContent).toBe('One')
  })

  it('marks a destructive item so its tile and tip take the error colour', () => {
    render(<TileMenu items={[tile('Rename'), tile('Delete', { danger: true })]} position={[0, 0]} onClose={() => {}} />)
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveClass('tile-menu-tile--danger')
    expect(screen.getByRole('menuitem', { name: 'Rename' })).not.toHaveClass('tile-menu-tile--danger')
  })

  it('lays out four tiles a row, and only as many columns as a short menu has items', () => {
    const { unmount } = render(
      <TileMenu items={['A', 'B', 'C', 'D', 'E', 'F'].map(label => tile(label))} position={[0, 0]} onClose={() => {}} />,
    )
    expect(screen.getByRole('menu').style.getPropertyValue('--tile-columns')).toBe('4')
    unmount()

    render(<TileMenu items={items()} position={[0, 0]} onClose={() => {}} />)
    expect(screen.getByRole('menu').style.getPropertyValue('--tile-columns')).toBe('2')
  })
})

describe('TileMenu keyboard', () => {
  it('focuses the first tile on open and wraps with the left and right arrows', () => {
    render(<TileMenu items={items()} position={[0, 0]} onClose={() => {}} />)
    const one = screen.getByRole('menuitem', { name: 'One' })
    const two = screen.getByRole('menuitem', { name: 'Two' })

    expect(one).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(two).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(one).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(two).toHaveFocus()
  })

  it('steps a whole row with the up and down arrows and stops at the grid edge', () => {
    const labels = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
    render(<TileMenu items={labels.map(label => tile(label))} position={[0, 0]} onClose={() => {}} />)
    const b = screen.getByRole('menuitem', { name: 'B' })
    const f = screen.getByRole('menuitem', { name: 'F' })
    b.focus()

    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(f).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(f).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(b).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(b).toHaveFocus()
  })

  it('passes over a disabled tile in the column when stepping a row', () => {
    const labels = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']
    render(
      <TileMenu
        items={labels.map(label => tile(label, { disabled: label === 'E' }))}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitem', { name: 'I' })).toHaveFocus()
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(<TileMenu items={items()} position={[0, 0]} onClose={onClose} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('activates the focused tile with Enter', async () => {
    const onPick = vi.fn()
    const onClose = vi.fn()
    render(<TileMenu items={[tile('Pick', { onClick: onPick })]} position={[0, 0]} onClose={onClose} />)

    await userEvent.keyboard('{Enter}')

    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('returns focus to the opener on close', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()

    const { unmount } = render(<TileMenu items={items()} position={[0, 0]} onClose={() => {}} />)
    unmount()

    expect(opener).toHaveFocus()
    opener.remove()
  })
})

describe('TileMenu disabled tiles', () => {
  it('renders a disabled slot and refuses its click', () => {
    const onPick = vi.fn()
    const onClose = vi.fn()
    render(<TileMenu items={[tile('Dead', { onClick: onPick, disabled: true })]} position={[0, 0]} onClose={onClose} />)
    const dead = screen.getByRole('menuitem', { name: 'Dead' })
    expect(dead).toBeDisabled()
    fireEvent.click(dead)
    expect(onPick).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('focuses the first enabled slot when the first slot is disabled', () => {
    render(
      <TileMenu items={[tile('Dead', { disabled: true }), tile('Live')]} position={[0, 0]} onClose={() => {}} />,
    )
    expect(screen.getByRole('menuitem', { name: 'Live' })).toHaveFocus()
  })

  it('renders an all-disabled menu with nothing focused and the arrows inert', () => {
    const onPick = vi.fn()
    render(
      <TileMenu
        items={[
          tile('Dead one', { onClick: onPick, disabled: true }),
          tile('Dead two', { onClick: onPick, disabled: true }),
        ]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    const one = screen.getByRole('menuitem', { name: 'Dead one' })
    const two = screen.getByRole('menuitem', { name: 'Dead two' })

    // No enabled tile to land on, so opening leaves focus where it was.
    expect(document.body).toHaveFocus()

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(one).not.toHaveFocus()
    expect(two).not.toHaveFocus()

    fireEvent.click(one)
    expect(onPick).not.toHaveBeenCalled()
  })

  it('skips disabled slots with the left and right arrows and wraps over the enabled ones', () => {
    render(
      <TileMenu
        items={[tile('One'), tile('Two', { disabled: true }), tile('Three')]}
        position={[0, 0]}
        onClose={() => {}}
      />,
    )
    const one = screen.getByRole('menuitem', { name: 'One' })
    const three = screen.getByRole('menuitem', { name: 'Three' })

    expect(one).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(three).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(one).toHaveFocus()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(three).toHaveFocus()
  })
})

// A menu opened near the bottom of the window must not put its last tiles
// outside it: the measured size shifts it above (or left of) the click.
describe('TileMenu window clamp', () => {
  afterEach(() => vi.restoreAllMocks())

  function stubLayout(width: number, height: number, viewportHeight: number) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(viewportHeight)
  }

  it('renders above the click point when there is no room below', () => {
    stubLayout(180, 200, 300)
    render(<TileMenu items={items()} position={[40, 280]} onClose={() => {}} />)

    const menu = screen.getByRole('menu')
    expect(menu.style.top).toBe('80px')
    expect(menu.style.left).toBe('40px')
  })

  it('renders left of the click point when there is no room right', () => {
    stubLayout(180, 200, 800)
    render(<TileMenu items={items()} position={[700, 40]} onClose={() => {}} />)

    const menu = screen.getByRole('menu')
    expect(menu.style.left).toBe('520px')
    expect(menu.style.top).toBe('40px')
  })
})

// The menu is a grid of buttons, so focus is never an editable target: every
// document-level command is one keystroke away from running behind it. Escape
// is swallowed by this menu's own listener; the claim is what stands the rest
// of them down.
describe('TileMenu modal stand-down', () => {
  afterEach(() => {
    clearAllHandlers()
    resetModalEscape()
  })

  it('holds the claim while it is open and drops it on unmount', () => {
    const view = render(<TileMenu items={items()} position={[0, 0]} onClose={() => {}} />)
    expect(modalOwnsEscape()).toBe(true)
    view.unmount()
    expect(modalOwnsEscape()).toBe(false)
  })

  it('a ctrl+z from a focused tile does not run the document undo', () => {
    resetModalEscape()
    const undo = vi.fn()
    registerCommand('undo', undo)
    window.addEventListener('keydown', dispatchKey)

    render(<TileMenu items={items()} position={[0, 0]} onClose={() => {}} />)
    const one = screen.getByRole('menuitem', { name: 'One' })
    one.focus()
    fireEvent.keyDown(one, { key: 'z', ctrlKey: true })

    window.removeEventListener('keydown', dispatchKey)
    expect(undo).not.toHaveBeenCalled()
  })
})
