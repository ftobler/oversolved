import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useCommandRegistry } from '@/contexts/CommandRegistryContext'
import {
  filterPaletteEntries,
  isPaletteOpenerTarget,
  paletteEntries,
  type PaletteDialogAdapters,
  type PaletteEntry,
} from '@/utils/core/commandPalette'
import { acquireModalEscape, hasOpenModal } from '@/utils/core/modalEscape'
import type { CommandTableView } from '@/utils/core/commandSpec'
import '@/components/dialogs/CommandPalette.css'

// One palette owns the keyboard across co-mounted hosts: a second host must not
// open even in the same event tick before the first host's modal claim mounts.
let activePaletteHost: object | null = null

export interface CommandPaletteProps {
  dialogAdapters?: PaletteDialogAdapters
}

function firstEnabledIndex(entries: readonly PaletteEntry[]): number {
  return entries.findIndex(entry => entry.verdict === true)
}

function lastEnabledIndex(entries: readonly PaletteEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index].verdict === true) return index
  }
  return -1
}

function stepEnabled(entries: readonly PaletteEntry[], from: number, delta: number): number {
  const count = entries.length
  if (count === 0) return -1
  for (let step = 1; step <= count; step += 1) {
    const index = ((from < 0 ? 0 : from) + delta * step + count * step) % count
    if (entries[index].verdict === true) return index
  }
  return -1
}

interface CommandPaletteOverlayProps {
  entries: readonly PaletteEntry[]
  registry: CommandTableView
  dialogAdapters: PaletteDialogAdapters
  onClose: () => void
}

function CommandPaletteOverlay({
  entries,
  registry,
  dialogAdapters,
  onClose,
}: CommandPaletteOverlayProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(() => firstEnabledIndex(entries))
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const releaseRef = useRef<(() => void) | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const skipRestoreRef = useRef(false)
  const rowRefs = useRef<(HTMLDivElement | null)[]>([])
  const baseId = useId()
  const listId = `${baseId}-list`
  const optionId = (index: number) => `${baseId}-option-${index}`
  const visible = useMemo(() => filterPaletteEntries(entries, query), [entries, query])

  // Capture the previously focused element before moving focus into the
  // input, and claim the modal key lock for the palette's open lifetime.
  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null
    inputRef.current?.focus()
    releaseRef.current = acquireModalEscape()
    return () => {
      releaseRef.current?.()
      releaseRef.current = null
      if (!skipRestoreRef.current) {
        const restore = restoreRef.current
        if (restore?.isConnected) restore.focus()
      }
    }
  }, [])

  // A press outside the palette (the scrim included) closes it. Checking
  // containment on capture keeps a row press inside the panel from closing
  // before the row's click can pick it.
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (target !== null && panelRef.current?.contains(target)) return
      onClose()
    }
    window.addEventListener('mousedown', onMouseDown, true)
    return () => window.removeEventListener('mousedown', onMouseDown, true)
  }, [onClose])

  // Keep the highlighted row visible in the height-capped list.
  useEffect(() => {
    if (activeIndex < 0) return
    rowRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, visible])

  const releaseClaim = useCallback(() => {
    const release = releaseRef.current
    releaseRef.current = null
    release?.()
  }, [])

  const pickEntry = useCallback((entry: PaletteEntry) => {
    if (entry.verdict !== true) return
    // The command bodies read modalOwnsEscape() while they run (cancel_draw,
    // cancel_edit), so the palette's own claim must drop before execute.
    releaseClaim()
    if (entry.dialog !== undefined) {
      const adapter = dialogAdapters[entry.dialog]
      if (adapter === undefined) {
        onClose()
        return
      }
      // The opened dialog owns focus; restoring the old opener here would
      // pull focus back out of the dialog's field.
      skipRestoreRef.current = true
      onClose()
      adapter()
      return
    }
    onClose()
    registry.execute(entry.id)
  }, [dialogAdapters, onClose, registry, releaseClaim])

  const handleQueryChange = (value: string) => {
    setQuery(value)
    const nextVisible = filterPaletteEntries(entries, value)
    setActiveIndex(firstEnabledIndex(nextVisible))
  }

  // Handle Escape and every navigation key on the window while open, so the
  // palette keeps working if a click on a disabled row or gap moves focus to
  // the panel or body. The modal claim above stands document commands down.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      switch (e.key) {
        case 'Escape':
          e.preventDefault()
          onClose()
          return
        case 'ArrowDown':
          e.preventDefault()
          setActiveIndex(index => stepEnabled(visible, index, 1))
          return
        case 'ArrowUp':
          e.preventDefault()
          setActiveIndex(index => stepEnabled(visible, index, -1))
          return
        case 'Home':
          e.preventDefault()
          setActiveIndex(firstEnabledIndex(visible))
          return
        case 'End':
          e.preventDefault()
          setActiveIndex(lastEnabledIndex(visible))
          return
        case 'Enter': {
          e.preventDefault()
          const entry = activeIndex >= 0 ? visible[activeIndex] : undefined
          if (entry !== undefined) pickEntry(entry)
          return
        }
        case 'Tab':
          e.preventDefault()
          return
        default:
          return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeIndex, onClose, pickEntry, visible])

  return (
    <div className="command-palette-overlay">
      <div
        ref={panelRef}
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        // Keep focus in the search field when a press lands on a row or gap;
        // the input still sees its own mousedown for caret placement.
        onMouseDown={e => {
          if (e.target !== inputRef.current) e.preventDefault()
        }}
      >
        <input
          ref={inputRef}
          className="command-palette-input"
          role="combobox"
          aria-label="Search commands"
          aria-autocomplete="list"
          aria-expanded={true}
          aria-controls={listId}
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          placeholder="Search commands"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={e => handleQueryChange(e.target.value)}
        />
        <div
          id={listId}
          className="command-palette-list"
          role="listbox"
          aria-label="Commands"
        >
          {visible.map((entry, index) => {
            const enabled = entry.verdict === true
            const active = index === activeIndex
            const classes = ['command-palette-row']
            if (active) classes.push('is-active')
            if (!enabled) classes.push('is-disabled')
            return (
              <div
                key={entry.id}
                id={optionId(index)}
                ref={el => { rowRefs.current[index] = el }}
                className={classes.join(' ')}
                role="option"
                aria-selected={active}
                aria-disabled={enabled ? undefined : true}
                onMouseEnter={() => {
                  if (enabled) setActiveIndex(index)
                }}
                onClick={() => {
                  if (enabled) pickEntry(entry)
                }}
              >
                <div className="command-palette-row-main">
                  <span className="command-palette-label">{entry.label}</span>
                  {entry.shortcut !== undefined && (
                    <kbd className="command-palette-shortcut">{entry.shortcut}</kbd>
                  )}
                </div>
                <div className="command-palette-row-meta">
                  <span className="command-palette-category">{entry.category}</span>
                  {entry.description !== undefined && (
                    <span className="command-palette-description">{entry.description}</span>
                  )}
                  {!enabled && (
                    <span className="command-palette-reason">{entry.verdict}</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/**
 * The Spacebar command palette host: listens for a bare Space on a
 * non-interactive target, snapshots the active editor's registry verdicts once
 * on open, and mounts the overlay while open.
 */
export default function CommandPalette({ dialogAdapters }: CommandPaletteProps) {
  const registry = useCommandRegistry()
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<readonly PaletteEntry[]>([])
  const openRef = useRef(false)
  const hostTokenRef = useRef({})

  const openPalette = useCallback(() => {
    if (openRef.current || activePaletteHost !== null) return
    const specs = registry.specs()
    const verdictById = new Map(specs.map(spec => [spec.id, registry.enabled(spec.id)]))
    activePaletteHost = hostTokenRef.current
    openRef.current = true
    setEntries(paletteEntries(specs, verdictById, dialogAdapters ?? {}))
    setOpen(true)
  }, [dialogAdapters, registry])

  const closePalette = useCallback(() => {
    if (activePaletteHost === hostTokenRef.current) activePaletteHost = null
    openRef.current = false
    setOpen(false)
  }, [])

  useEffect(() => () => {
    if (activePaletteHost === hostTokenRef.current) activePaletteHost = null
    openRef.current = false
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (openRef.current) return
      if (e.defaultPrevented) return
      if (e.isComposing || e.key === 'Unidentified') return
      if (e.key !== ' ' || e.repeat) return
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (hasOpenModal()) return
      if (!isPaletteOpenerTarget(e.target)) return
      e.preventDefault()
      openPalette()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [openPalette])

  if (!open) return null
  return (
    <CommandPaletteOverlay
      entries={entries}
      registry={registry}
      dialogAdapters={dialogAdapters ?? {}}
      onClose={closePalette}
    />
  )
}
