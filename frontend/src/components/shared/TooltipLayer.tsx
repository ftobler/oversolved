import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import './TooltipLayer.css'

// The toolbar's icon buttons name themselves with a `title`, which the browser
// draws as its own grey native tip after a long delay and with the shortcut
// buried in the text. This layer draws the same label the ⋮ menu tiles show
// (TileMenu.css `.tile-menu-tip`) for those buttons, with the trailing
// "(D)" of the title pulled out as a shortcut chip. One layer for the whole
// app, so a button only needs its `title`.
const TIP_TARGET = '.editor-btn[title], .toolbar-btn[title], .mode-btn[title], .btn-tile-action[title], .btn-delete-tile[title], [data-tip]'
const SHOW_DELAY_MS = 300
// Gap between the button and the tip, and the margin kept to the window edge.
const GAP = 6
const EDGE = 8

export interface TipContent {
  label: string
  shortcut: string | null
}

/** Splits "Dimension (D)" into the label and its shortcut; no suffix, no chip. */
export function parseTip(text: string): TipContent {
  const m = /^(.*\S)\s+\(([^()]+)\)$/.exec(text)
  return m ? { label: m[1], shortcut: m[2] } : { label: text, shortcut: null }
}

interface Shown extends TipContent {
  x: number
  y: number
}

export function TooltipLayer() {
  const [shown, setShown] = useState<Shown | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let timer: number | undefined
    let anchor: HTMLElement | null = null
    // The title the anchor had before this layer took it off, so the native tip
    // does not draw over ours and the attribute is back when the pointer leaves.
    let stashed: string | null = null
    // Once one tip has opened the next opens at once, like the menu's warm grid.
    let warm = false
    let warmTimer: number | undefined

    const release = () => {
      window.clearTimeout(timer)
      if (anchor && stashed !== null && !anchor.hasAttribute('title')) anchor.setAttribute('title', stashed)
      anchor = null
      stashed = null
      setShown(null)
      window.clearTimeout(warmTimer)
      warmTimer = window.setTimeout(() => { warm = false }, 400)
    }

    const open = (el: HTMLElement, text: string) => {
      const rect = el.getBoundingClientRect()
      setShown({ ...parseTip(text), x: rect.left + rect.width / 2, y: rect.bottom + GAP })
      warm = true
    }

    const enter = (e: Event) => {
      const el = (e.target as Element | null)?.closest<HTMLElement>(TIP_TARGET) ?? null
      if (!el || el === anchor) return
      release()
      const text = el.getAttribute('data-tip') ?? el.getAttribute('title')
      if (!text) return
      anchor = el
      if (el.hasAttribute('title')) {
        stashed = el.getAttribute('title')
        el.removeAttribute('title')
      }
      window.clearTimeout(warmTimer)
      if (warm || e.type === 'focusin') open(el, text)
      else timer = window.setTimeout(() => open(el, text), SHOW_DELAY_MS)
    }

    const leave = (e: Event) => {
      if (!anchor) return
      const to = (e as PointerEvent).relatedTarget as Node | null
      if (to && anchor.contains(to)) return
      release()
    }

    document.addEventListener('pointerover', enter)
    document.addEventListener('pointerout', leave)
    document.addEventListener('focusin', enter)
    document.addEventListener('focusout', leave)
    // A click or a key means the user is acting, not reading; drop the tip.
    document.addEventListener('pointerdown', release)
    return () => {
      document.removeEventListener('pointerover', enter)
      document.removeEventListener('pointerout', leave)
      document.removeEventListener('focusin', enter)
      document.removeEventListener('focusout', leave)
      document.removeEventListener('pointerdown', release)
      window.clearTimeout(timer)
      window.clearTimeout(warmTimer)
      release()
    }
  }, [])

  // Centred under the button, then measured and pulled back inside the window
  // so a button at an edge (the mode switch) does not push its tip off screen.
  const [left, setLeft] = useState(0)
  useLayoutEffect(() => {
    if (!shown || !ref.current) return
    const half = ref.current.offsetWidth / 2
    setLeft(Math.min(Math.max(shown.x, half + EDGE), window.innerWidth - half - EDGE))
  }, [shown])

  if (!shown) return null
  return (
    <div
      ref={ref}
      className="tooltip-tip"
      role="tooltip"
      style={{ left, top: shown.y }}
    >
      <span>{shown.label}</span>
      {shown.shortcut && <kbd className="tooltip-key">{shown.shortcut}</kbd>}
    </div>
  )
}
