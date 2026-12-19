import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import '@/components/dialogs/TileMenu.css'
import { Icon } from '@/components/shared/Icon'
import { acquireModalEscape } from '@/utils/core/modalEscape'
import { clampMenuPosition } from '@/components/dialogs/menuPosition'
import type { ContextMenuItem } from '@/utils/contextMenuItem'

// Tiles per row (design/ui-style-lit/components/TileMenu): a shorter menu
// shrinks to its item count, so a two-item menu is not a row of empty slots.
const COLUMNS = 4

type TileMenuProps = {
  position: [number, number]
  onClose: () => void
  // The control that opened the menu, when there is one. A mousedown inside it
  // is the anchor toggling itself, not an outside click, so the anchor's own
  // click can close instead of being pre-empted by this close.
  anchorRef?: RefObject<HTMLElement | null>
} & (
  | { items: ContextMenuItem[]; rows?: never }
  | { rows: ContextMenuItem[][]; items?: never }
)

const ENABLED_TILE = '.tile-menu-tile:not(:disabled)'
const TILE = '.tile-menu-tile'
const CELL = '[data-row][data-col]'

interface MenuCell {
  item: ContextMenuItem | null
  row: number
  col: number
  key: string
}

function gridColumns(rows: ContextMenuItem[][]): number {
  return Math.max(1, ...rows.map(row => row.length))
}

function gridCells(rows: ContextMenuItem[][], columns: number): MenuCell[] {
  const cells: MenuCell[] = []
  rows.forEach((row, rowIndex) => {
    const rowNumber = rowIndex + 1
    const dangerLast = row.length > 0 && row[row.length - 1].danger === true
    const padding: null[] = Array.from({ length: Math.max(0, columns - row.length) }, () => null)
    // A trailing danger tile is pinned to the last column, so its pad goes
    // before it; every other short row pads at the end.
    const entries = dangerLast
      ? [...row.slice(0, -1), ...padding, row[row.length - 1]]
      : [...row, ...padding]
    entries.forEach((item, colIndex) => {
      const colNumber = colIndex + 1
      cells.push({
        item,
        row: rowNumber,
        col: colNumber,
        key: item ? `${rowNumber}-${colNumber}-${item.label}` : `empty-${rowNumber}-${colNumber}`,
      })
    })
  })
  return cells
}

function flowCells(items: ContextMenuItem[], columns: number): MenuCell[] {
  return items.map((item, index) => ({
    item,
    row: Math.floor(index / columns) + 1,
    col: (index % columns) + 1,
    key: `${item.label}-${index}`,
  }))
}

/**
 * Every menu of commands in the app (the context menus, the ⋮ row menus and
 * the workspace import menu): a grid of icon tiles, each naming itself in a
 * label under it on hover or keyboard focus (RECONCILE.md, "Menu vs TileMenu",
 * user 2026-12-05). A menu may pass a flat `items` list or an explicit `rows`
 * layout with padding around a trailing danger tile.
 */
export default function TileMenu({ items, rows, position, onClose, anchorRef }: TileMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const layout = rows !== undefined ? 'rows' : 'items'
  const flatItems = items ?? []
  const columns = rows !== undefined
    ? gridColumns(rows)
    : Math.max(1, Math.min(COLUMNS, flatItems.length))
  const cells = rows !== undefined
    ? gridCells(rows, columns)
    : flowCells(flatItems, columns)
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
      const next = nextTile(menuRef.current, e.key, layout)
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
  }, [onClose, anchorRef, layout])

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
  if ((items === undefined) === (rows === undefined)) {
    throw new Error('TileMenu requires exactly one of items or rows')
  }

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
      {cells.map(cell => cell.item ? (
        // A real button, so the tile is tabbable, Enter and Space activate it,
        // and a screen reader announces it as a menu item by its label.
        <button
          type="button"
          role="menuitem"
          key={cell.key}
          data-row={cell.row}
          data-col={cell.col}
          aria-label={cell.item.label}
          className={cell.item.danger ? 'tile-menu-tile tile-menu-tile--danger' : 'tile-menu-tile'}
          disabled={cell.item.disabled}
          onClick={() => {
            if (cell.item?.disabled) return
            cell.item?.onClick()
            onClose()
          }}
        >
          <Icon src={cell.item.icon} />
          <span className="tile-menu-tip" aria-hidden>{cell.item.label}</span>
        </button>
      ) : (
        <span
          key={cell.key}
          className="tile-menu-empty"
          data-row={cell.row}
          data-col={cell.col}
          aria-hidden="true"
        />
      ))}
    </div>
  )
}

function positionOf(el: HTMLElement): { row: number; col: number } {
  return { row: Number(el.dataset.row), col: Number(el.dataset.col) }
}

function byReadingOrder(a: HTMLElement, b: HTMLElement): number {
  const pa = positionOf(a)
  const pb = positionOf(b)
  return pa.row - pb.row || pa.col - pb.col
}

/**
 * The tile an arrow key moves focus to, null when the key is an arrow with
 * nowhere to go, undefined when it is not an arrow at all. Positions come from
 * the rendered cells' data-row and data-col, so padded rows stay aligned.
 */
function nextTile(
  menu: HTMLElement | null,
  key: string,
  layout: 'items' | 'rows',
): HTMLElement | null | undefined {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return undefined
  if (!menu) return null
  const enabled = [...menu.querySelectorAll<HTMLElement>(ENABLED_TILE)]
  if (enabled.length === 0) return null
  const current = document.activeElement as HTMLElement
  if (!enabled.includes(current)) return enabled[0]
  if (layout === 'items') return nextItemTile(menu, current, key, enabled)
  return nextRowTile(menu, current, key, enabled)
}

// The flat items path keeps its reading-order walk with wrap and its step over
// disabled tiles in the same column, across as many rows as it takes.
function nextItemTile(
  menu: HTMLElement,
  current: HTMLElement,
  key: string,
  enabled: HTMLElement[],
): HTMLElement | null {
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const ordered = [...enabled].sort(byReadingOrder)
    const step = key === 'ArrowRight' ? 1 : -1
    return ordered[(ordered.indexOf(current) + step + ordered.length) % ordered.length]
  }
  const { row, col } = positionOf(current)
  const tiles = [...menu.querySelectorAll<HTMLElement>(TILE)]
  const rowsPresent = new Set(tiles.map(tile => positionOf(tile).row))
  const step = key === 'ArrowDown' ? 1 : -1
  for (let targetRow = row + step; rowsPresent.has(targetRow); targetRow += step) {
    const target = tiles.find(tile => {
      const p = positionOf(tile)
      return p.row === targetRow && p.col === col
    })
    if (target && enabled.includes(target)) return target
  }
  return null
}

// A rows menu walks its padded grid: left and right cycle the focusable tiles
// of the same row, while up and down take the same column of the adjacent row
// or, when that cell is empty or disabled, the nearest focusable tile in it.
function nextRowTile(
  menu: HTMLElement,
  current: HTMLElement,
  key: string,
  enabled: HTMLElement[],
): HTMLElement | null {
  const { row, col } = positionOf(current)
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const inRow = enabled.filter(tile => positionOf(tile).row === row)
    const step = key === 'ArrowRight' ? 1 : -1
    const forward = inRow.filter(tile => {
      const tileCol = positionOf(tile).col
      return step > 0 ? tileCol > col : tileCol < col
    })
    const pool = forward.length > 0 ? forward : inRow
    return pool.reduce((best, tile) => {
      const bestCol = positionOf(best).col
      const tileCol = positionOf(tile).col
      return step > 0 ? (tileCol < bestCol ? tile : best) : (tileCol > bestCol ? tile : best)
    })
  }
  const targetRow = row + (key === 'ArrowDown' ? 1 : -1)
  const cells = [...menu.querySelectorAll<HTMLElement>(CELL)]
  if (!cells.some(cell => positionOf(cell).row === targetRow)) return null
  const sameColumn = menu.querySelector<HTMLElement>(
    `${TILE}[data-row="${targetRow}"][data-col="${col}"]`,
  )
  if (sameColumn && enabled.includes(sameColumn)) return sameColumn
  const inRow = enabled.filter(tile => positionOf(tile).row === targetRow)
  if (inRow.length === 0) return null
  return inRow.reduce((best, tile) => (isNearer(tile, best, col) ? tile : best))
}

function isNearer(candidate: HTMLElement, best: HTMLElement, col: number): boolean {
  const candidateCol = positionOf(candidate).col
  const bestCol = positionOf(best).col
  const candidateDistance = Math.abs(candidateCol - col)
  const bestDistance = Math.abs(bestCol - col)
  if (candidateDistance !== bestDistance) return candidateDistance < bestDistance
  // Equally distant on both sides keeps the grid's forward direction.
  if ((candidateCol > col) !== (bestCol > col)) return candidateCol > col
  return candidateCol < bestCol
}
