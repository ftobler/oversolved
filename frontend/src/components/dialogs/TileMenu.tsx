import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import '@/components/dialogs/TileMenu.css'
import { Icon } from '@/components/shared/Icon'
import { acquireModalEscape } from '@/utils/core/modalEscape'
import { clampMenuPosition } from '@/components/dialogs/menuPosition'
import type { ContextMenuItem } from '@/utils/contextMenuItem'

// Tiles per row (design/ui-style-lit/components/TileMenu): a shorter menu
// shrinks to its item count, so a two-item menu is not a row of empty slots.
const COLUMNS = 4

interface TileMenuProps {
  items: ContextMenuItem[]
  position: [number, number]
  onClose: () => void
  // The control that opened the menu, when there is one. A mousedown inside it
  // is the anchor toggling itself, not an outside click, so the anchor's own
  // click can close instead of being pre-empted by this close.
  anchorRef?: RefObject<HTMLElement | null>
}

const ENABLED_TILE = '.tile-menu-tile:not(:disabled)'

/**
 * Every menu of commands in the app (the context menus, the ⋮ row menus and
 * the workspace import menu): a grid of icon tiles, each naming itself in a
 * label under it on hover or keyboard focus (RECONCILE.md, "Menu vs TileMenu",
 * user 2026-12-05).
 */
export default function TileMenu({ items, position, onClose, anchorRef }: TileMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const columns = Math.max(1, Math.min(COLUMNS, items.length))
  // Once one hover label has opened, the next tile's opens at once, so
  // scanning the grid does not wait out the delay on every tile. Leaving the
  // menu resets it.
  const [warm, setWarm] = useState(false)

  useEffect(() => {
    // A menu has to work without a mouse: focus the first usable tile on open
    // so the arrow keys and Enter can reach the rest. A disabled tile cannot
    // take focus, so landing there would strand keyboard navigation. The
    // element focused before is where Escape and a pick hand focus back.
    const restore = document.activeElement as HTMLElement | null
    menuRef.current?.querySelector<HTMLElement>(ENABLED_TILE)?.focus()
    return () => {
      if (restore?.isConnected) restore.focus()
    }
  }, [])

  // The tiles are buttons, so focus is never an editable target and every
  // document-level command is one keystroke away from running behind the menu.
  // The claim is what stands them down, the same one Dialog.tsx takes; the
  // window Escape listener below stays as this menu's own answer.
  useEffect(() => acquireModalEscape(), [])

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (anchorRef?.current?.contains(e.target as Node)) return
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
        return
      }
      const next = nextTile(menuRef.current, e.key, columns)
      if (next === undefined) return
      e.preventDefault()
      next?.focus()
    }
    window.addEventListener('mousedown', close, { capture: true })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', close, { capture: true })
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose, anchorRef, columns])

  // The anchor point is the click, but the drawn position is measured and
  // clamped: a menu opened near the bottom or right edge would otherwise put its
  // last tiles outside the window. The layout effect runs before paint, so the
  // raw point is never seen.
  const [resolvedPosition, setResolvedPosition] = useState<[number, number]>(position)
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const next = clampMenuPosition(
      position,
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setResolvedPosition(prev => (prev[0] === next[0] && prev[1] === next[1] ? prev : next))
  }, [position])

  const [x, y] = resolvedPosition

  return (
    <div
      ref={menuRef}
      className={warm ? 'tile-menu is-warm' : 'tile-menu'}
      role="menu"
      style={{ left: x, top: y, '--tile-columns': columns } as CSSProperties}
      onMouseDown={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onPointerLeave={() => setWarm(false)}
      // The hover label's delay is a CSS transition; the first one to finish
      // is what warms the grid.
      onTransitionEnd={e => {
        if ((e.target as HTMLElement).classList.contains('tile-menu-tip')) setWarm(true)
      }}
    >
      {items.map((item, i) => (
        // A real button, so the tile is tabbable, Enter and Space activate it,
        // and a screen reader announces it as a menu item by its label.
        <button
          type="button"
          role="menuitem"
          key={`${item.label}-${i}`}
          aria-label={item.label}
          className={item.danger ? 'tile-menu-tile tile-menu-tile--danger' : 'tile-menu-tile'}
          disabled={item.disabled}
          onClick={() => {
            if (item.disabled) return
            item.onClick()
            onClose()
          }}
        >
          <Icon src={item.icon} />
          <span className="tile-menu-tip" aria-hidden>{item.label}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * The tile an arrow key moves focus to, null when the key is an arrow with
 * nowhere to go, undefined when it is not an arrow at all. Left and Right walk
 * the enabled tiles in reading order and wrap, so a disabled slot never
 * swallows a keypress; Up and Down step a whole row and stop at the grid's
 * edge, passing over disabled tiles in their column.
 */
function nextTile(menu: HTMLElement | null, key: string, columns: number): HTMLElement | null | undefined {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return undefined
  const enabled = [...(menu?.querySelectorAll<HTMLElement>(ENABLED_TILE) ?? [])]
  if (enabled.length === 0) return null
  const current = document.activeElement as HTMLElement
  if (!enabled.includes(current)) return enabled[0]
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const step = key === 'ArrowRight' ? 1 : -1
    return enabled[(enabled.indexOf(current) + step + enabled.length) % enabled.length]
  }
  const tiles = [...(menu?.querySelectorAll<HTMLElement>('.tile-menu-tile') ?? [])]
  const step = key === 'ArrowDown' ? columns : -columns
  for (let i = tiles.indexOf(current) + step; i >= 0 && i < tiles.length; i += step) {
    if (enabled.includes(tiles[i])) return tiles[i]
  }
  return null
}
