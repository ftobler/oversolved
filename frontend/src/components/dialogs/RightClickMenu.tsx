import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import '@/components/dialogs/RightClickMenu.css'
import { Icon } from '@/components/shared/Icon'
import { acquireModalEscape } from '@/utils/core/modalEscape'
import { clampMenuPosition } from '@/components/dialogs/menuPosition'
import type { ContextMenuItem } from '@/utils/contextMenuItem'

// Re-exported so the pages and the pure builders keep one import for the item
// shape, while the shape itself sits below the component layer.
export type { ContextMenuItem }

interface RightClickMenuProps {
  items: ContextMenuItem[]
  position: [number, number]
  onClose: () => void
  // The control that opened the menu, when there is one. A mousedown inside it
  // is the anchor toggling itself, not an outside click, so the anchor's own
  // click can close instead of being pre-empted by this close.
  anchorRef?: RefObject<HTMLElement | null>
}

export default function RightClickMenu({ items, position, onClose, anchorRef }: RightClickMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  // The element focused when the menu opened, so Escape and a selection hand
  // focus back to it instead of dropping it to the body.
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null
    // A menu has to work without a mouse: focus the first usable item on open so
    // the arrow keys and Enter can reach the rest. A disabled item cannot take
    // focus, so landing there would strand keyboard navigation.
    menuRef.current?.querySelector<HTMLElement>('.right-click-menu-item:not(:disabled)')?.focus()
    const restore = returnFocusRef.current
    return () => {
      if (restore?.isConnected) restore.focus()
    }
  }, [])

  // The items are buttons, so focus is never an editable target and every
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
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      // Walk the enabled items only, so a disabled slot is skipped rather than
      // swallowing a keypress the user aimed at the next live command.
      const nodes = [...(menuRef.current?.querySelectorAll<HTMLElement>('.right-click-menu-item:not(:disabled)') ?? [])]
      if (nodes.length === 0) return
      e.preventDefault()
      const index = nodes.indexOf(document.activeElement as HTMLElement)
      const step = e.key === 'ArrowDown' ? 1 : -1
      const next = index === -1 ? 0 : (index + step + nodes.length) % nodes.length
      nodes[next].focus()
    }
    window.addEventListener('mousedown', close, { capture: true })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', close, { capture: true })
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose, anchorRef])

  // The anchor point is the click, but the drawn position is measured and
  // clamped: a menu opened near the bottom or right edge would otherwise put its
  // last items outside the window. The layout effect runs before paint, so the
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
      className="right-click-menu"
      role="menu"
      style={{ left: x, top: y }}
      onMouseDown={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
    >
      {items.map((item, i) => (
        // A real button, so the item is tabbable, Enter and Space activate it,
        // and a screen reader announces it as a menu item rather than plain text.
        <button
          type="button"
          role="menuitem"
          key={`${item.label}-${i}`}
          className={`right-click-menu-item ${item.className || ''}`}
          disabled={item.disabled}
          onClick={() => {
            if (item.disabled) return
            item.onClick()
            onClose()
          }}
        >
          {item.icon && (
            <Icon src={item.icon} className="right-click-menu-icon" />
          )}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  )
}
