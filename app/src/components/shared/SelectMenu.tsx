import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { placeAnchoredPopover } from '@/components/dialogs/menuPosition'
import './SelectMenu.css'

// A menu of choices is a popover, not a page: past this many rows the list
// scrolls instead of running down the window.
const LIST_MAX_HEIGHT = 320

export interface SelectMenuOption {
  value: string
  label: string
  // A choice the document cannot use in this state (an axis the plane has no
  // letter for). The row says so, and the arrows step over it.
  disabled?: boolean
}

interface SelectMenuProps {
  value: string
  options: readonly SelectMenuOption[]
  onChange: (value: string) => void
  // The visible field label. It names the trigger and the listbox, so a field
  // whose label sits in a sibling span still has one accessible name.
  label: string
  disabled?: boolean
  // The field's one-line explanation, drawn by the shared tooltip layer from
  // data-tip. A native title would draw a second grey tip beside it.
  hint?: string
}

interface MenuGeometry {
  left: number
  top: number
  maxHeight: number
  minWidth: number
}

// The highlight walks the enabled rows and wraps, as a native select's popup
// does; -1 means there is no row to land on.
function stepIndex(options: readonly SelectMenuOption[], from: number, delta: number): number {
  const count = options.length
  if (count === 0) return -1
  for (let i = 1; i <= count; i += 1) {
    const index = ((from < 0 ? 0 : from) + delta * i + count * i) % count
    if (!options[index].disabled) return index
  }
  return -1
}

// Home and End land on the first and last enabled rows, skipping a placeholder
// pinned at either end.
function edgeIndex(options: readonly SelectMenuOption[], fromEnd: boolean): number {
  const indices = fromEnd
    ? options.map((_, i) => i).reverse()
    : options.map((_, i) => i)
  return indices.find(i => !options[i].disabled) ?? -1
}

// Type-ahead starts at the row after the highlight, so pressing the same letter
// again walks through the choices that share it.
function letterIndex(options: readonly SelectMenuOption[], from: number, char: string): number {
  const lower = char.toLowerCase()
  const count = options.length
  for (let i = 1; i <= count; i += 1) {
    const index = ((from < 0 ? -1 : from) + i) % count
    const option = options[index]
    if (!option.disabled && option.label.toLowerCase().startsWith(lower)) return index
  }
  return -1
}

/**
 * The Lit Select (design/ui-style-lit/components/Select and Menu): a well
 * trigger with a value and a chevron, opening a frosted menu of rows. The list
 * is portalled to the body because the edit panels clip their children, and it
 * never takes focus: the trigger keeps it and tells the list which row the
 * highlight is on through aria-activedescendant, so an armed pick slot in the
 * same panel is not disturbed.
 */
export function SelectMenu({ value, options, onChange, label, disabled = false, hint }: SelectMenuProps) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [geometry, setGeometry] = useState<MenuGeometry | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const id = useId()
  const listId = `${id}-list`

  const selectedIndex = options.findIndex(option => option.value === value)
  const shown = selectedIndex >= 0 ? options[selectedIndex].label : ''

  const place = useCallback(() => {
    const trigger = triggerRef.current
    const list = listRef.current
    if (!trigger || !list) return
    const anchor = trigger.getBoundingClientRect()
    const rect = list.getBoundingClientRect()
    // The menu is at least as wide as its trigger, so a short list still reads
    // as the field it came from.
    const minWidth = Math.max(rect.width, anchor.width)
    const placed = placeAnchoredPopover(
      anchor,
      { width: minWidth, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
      { gap: 4, align: 'left' },
    )
    const next = { ...placed, minWidth }
    setGeometry(previous => (
      previous
      && previous.left === next.left
      && previous.top === next.top
      && previous.maxHeight === next.maxHeight
      && previous.minWidth === next.minWidth
        ? previous
        : next
    ))
  }, [])

  // Measure before paint, so the menu's unwrapped corner is never seen. jsdom
  // reports zero rects, which the placement helper still clamps.
  useLayoutEffect(() => {
    if (open) place()
  }, [open, place, options])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || listRef.current?.contains(target)) return
      setOpen(false)
    }
    // A list anchored to a control that scrolls away would hang over the wrong
    // row, so any scroll outside the list itself closes it.
    const onScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && listRef.current?.contains(target)) return
      setOpen(false)
    }
    const onResize = () => place()
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, place])

  const focusTrigger = () => {
    triggerRef.current?.focus({ preventScroll: true })
  }

  const close = (returnFocus: boolean) => {
    setOpen(false)
    setGeometry(null)
    if (returnFocus) focusTrigger()
  }

  const choose = (index: number) => {
    const option = options[index]
    if (!option || option.disabled) return
    // A native select fires no change for the value it already holds, so
    // re-picking it must not write a second undo entry.
    if (option.value !== value) onChange(option.value)
    close(true)
  }

  const openMenu = (start: number) => {
    // The first render of an open menu must be unmeasured (no stale cap from a
    // previous open), so the layout effect sees the list's natural height.
    setGeometry(null)
    setActive(start)
    setOpen(true)
  }

  const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    const { key } = event
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault()
        openMenu(selectedIndex >= 0 ? selectedIndex : edgeIndex(options, false))
        return
      }
      if (key.length === 1 && key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        // Opening on a letter is type-ahead without the popup: the highlight
        // lands on the first match and Enter still commits it.
        const start = selectedIndex >= 0 ? selectedIndex : edgeIndex(options, false)
        const match = letterIndex(options, start, key)
        openMenu(match >= 0 ? match : start)
      }
      return
    }
    switch (key) {
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        close(true)
        return
      case 'ArrowDown':
        event.preventDefault()
        setActive(previous => stepIndex(options, previous, 1))
        return
      case 'ArrowUp':
        event.preventDefault()
        setActive(previous => stepIndex(options, previous, -1))
        return
      case 'Home':
        event.preventDefault()
        setActive(edgeIndex(options, false))
        return
      case 'End':
        event.preventDefault()
        setActive(edgeIndex(options, true))
        return
      case 'Enter':
      case ' ':
        event.preventDefault()
        choose(active)
        return
      default:
        if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const match = letterIndex(options, active, key)
          if (match >= 0) setActive(match)
        }
    }
  }

  const listStyle: CSSProperties = geometry
    ? {
      left: geometry.left,
      top: geometry.top,
      minWidth: geometry.minWidth,
      maxHeight: `min(${LIST_MAX_HEIGHT}px, ${geometry.maxHeight}px)`,
    }
    : { left: 0, top: 0, visibility: 'hidden' }

  return (
    <div
      className="select-menu"
      onClick={event => event.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        className="select-menu-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${id}-option-${active}` : undefined}
        data-tip={hint}
        disabled={disabled}
        onClick={() => (open ? close(true) : openMenu(selectedIndex >= 0 ? selectedIndex : edgeIndex(options, false)))}
        onKeyDown={onTriggerKeyDown}
        onBlur={event => {
          // Tabbing away closes the menu with the value untouched; a mousedown
          // on an option is prevented, so it never blurs the trigger.
          if (!open) return
          const next = event.relatedTarget
          if (next instanceof Node && listRef.current?.contains(next)) return
          setOpen(false)
        }}
      >
        <span className={value === '' ? 'select-menu-value is-empty' : 'select-menu-value'}>{shown}</span>
        <svg className="select-menu-chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6l6 -6" />
        </svg>
      </button>
      {open && createPortal(
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          className="select-menu-list"
          style={listStyle}
          onMouseDown={event => {
            // The list is not a focus target: the press must not pull focus off
            // the trigger (or an armed pick slot), and must not reach a card.
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={event => event.stopPropagation()}
        >
          {options.map((option, index) => {
            const selected = option.value === value
            const classes = ['select-menu-option']
            if (index === active) classes.push('is-active')
            if (selected) classes.push('is-selected')
            if (option.disabled) classes.push('is-disabled')
            return (
              <div
                key={option.value}
                id={`${id}-option-${index}`}
                role="option"
                className={classes.join(' ')}
                aria-selected={selected}
                aria-disabled={option.disabled ? true : undefined}
                onMouseEnter={() => {
                  if (!option.disabled) setActive(index)
                }}
                onClick={() => choose(index)}
              >
                <span className="select-menu-check" aria-hidden="true">
                  {selected && (
                    <svg viewBox="0 0 24 24">
                      <path d="M5 12l5 5l10 -10" />
                    </svg>
                  )}
                </span>
                <span className="select-menu-option-label">{option.label}</span>
              </div>
            )
          })}
        </div>,
        document.body,
      )}
    </div>
  )
}
