import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { FeatureQuickDoc } from '@/registry/featureQuickDocs'
import { quickDocTipPlacement, type QuickDocTipPlacement } from './quickDocTipPlacement'
import { QUICK_DOC_SHOW_DELAY_MS } from './tooltipText'
import './QuickDocTip.css'

/**
 * The quick doc's hover target and its tip: the card header wraps its icon in
 * this. It is its own component instead of a branch of TooltipLayer because the
 * layer is built around a plain-text `title` it stashes and splits, and prose
 * with a step list does not fit in an attribute. The target carries no `title`,
 * so the layer never adds a second tip to it.
 */
export function QuickDocTip({ content, children }: { content: ReactNode; children: ReactNode }) {
  const id = useId()
  const anchorRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<QuickDocTipPlacement | null>(null)

  const close = useCallback(() => {
    window.clearTimeout(timer.current)
    setOpen(false)
  }, [])

  // A press or Escape anywhere means the user is acting, not reading. Window
  // capture, because an armed section pick stops Escape there already and the
  // cards stop presses further in; the event itself goes on, so Escape still
  // cancels what it cancels. A resize moves the card away from a placed tip.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', close, { capture: true })
    window.addEventListener('keydown', onKeyDown, { capture: true })
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', close, { capture: true })
      window.removeEventListener('keydown', onKeyDown, { capture: true })
      window.removeEventListener('resize', close)
      window.clearTimeout(timer.current)
    }
  }, [close])

  // The tip's size is only known once it is laid out, and it changes when the
  // card moves on to another kind under a resting pointer.
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const tip = tipRef.current
    if (!open || !anchor || !tip) return
    const card = anchor.closest('.glass-panel') ?? anchor
    setPlacement(quickDocTipPlacement(
      anchor.getBoundingClientRect(),
      card.getBoundingClientRect(),
      { width: tip.offsetWidth, height: tip.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    ))
  }, [open, content])

  return (
    <span
      ref={anchorRef}
      className="quick-doc-anchor"
      tabIndex={0}
      aria-describedby={open ? id : undefined}
      onPointerEnter={() => {
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setOpen(true), QUICK_DOC_SHOW_DELAY_MS)
      }}
      onPointerLeave={close}
      // Keyboard focus only: a mouse press focuses the icon too, and would
      // reopen the tip the same press just closed.
      onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setOpen(true) }}
      onBlur={close}
    >
      {children}
      {open && createPortal(
        <div
          ref={tipRef}
          id={id}
          role="tooltip"
          className="quick-doc-tip"
          data-placement={placement?.side}
          style={{ left: placement?.left ?? 0, top: placement?.top ?? 0 }}
        >
          {content}
        </div>,
        document.body,
      )}
    </span>
  )
}

/** What the tip says about one kind: the same table entry /docs renders. */
export function QuickDocContent({ doc }: { doc: FeatureQuickDoc }) {
  return (
    <>
      <div className="quick-doc-title">About {doc.label}</div>
      <p className="quick-doc-summary">{doc.summary}</p>
      <ol className="quick-doc-steps">
        {doc.steps.map((step) => <li key={step}>{step}</li>)}
      </ol>
      {doc.notes !== undefined && doc.notes.length > 0 && (
        <ul className="quick-doc-notes">
          {doc.notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
    </>
  )
}
