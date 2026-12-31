import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { anchoredChipPlacement, type AnchoredChipPlacement } from './anchoredChipPlacement'
import { parseTip, TIP_GAP, TIP_SHOW_DELAY_MS, type TipContent } from './tooltipText'
import './TooltipLayer.css'

// Every element that names itself takes the styled tip, by construction: no
// control can fall back to the browser's grey native box by forgetting to be on
// a class list. `data-native-tip` is the explicit opt-out for the rare control
// that must keep the browser's own tip, `data-tip-suppressed` masks an anchor
// while its own popover is open, and `data-tip` is for a label that changes
// while the pointer rests on the control, so it never needs stashing.
const TIP_TARGET = '[title]:not([data-native-tip]):not([data-tip-suppressed]), [data-tip]:not([data-tip-suppressed])'

interface Shown extends TipContent {
  // The anchor's horizontal and vertical bounds, kept so the layout effect can
  // centre the tip under it and flip above when the anchor sits low.
  left: number
  width: number
  top: number
  bottom: number
}

function isDisabled(el: Element): boolean {
  return el.matches(':disabled')
}

// The label a control names itself with. `data-tip` wins: it is the live label
// of a control that toggles in place, and it is never stashed or restored.
function labelOf(el: Element): string | null {
  return el.getAttribute('data-tip') ?? el.getAttribute('title')
}

export function TooltipLayer() {
  const [shown, setShown] = useState<Shown | null>(null)
  const [placement, setPlacement] = useState<AnchoredChipPlacement | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let timer: number | undefined
    let anchor: HTMLElement | null = null
    // The title the anchor should have while no tip owns it. React may write a
    // new one while the tip is open (a Hide/Show toggle under the pointer), so
    // this always holds the latest label, never the first one.
    let stashed: string | null = null
    // Watches the open anchor for a title React writes back, so it can be taken
    // off again before the native tip draws.
    let observer: MutationObserver | null = null
    // Once one tip has opened the next opens at once, like the menu's warm grid.
    let warm = false
    let warmTimer: number | undefined

    const release = () => {
      window.clearTimeout(timer)
      observer?.disconnect()
      observer = null
      // A suppressed anchor (its popover took over the surface) must not get
      // its title back: that would resurrect a hover box over the popover.
      if (anchor && stashed !== null && !anchor.hasAttribute('title') && !anchor.hasAttribute('data-tip-suppressed')) {
        anchor.setAttribute('title', stashed)
      }
      anchor = null
      stashed = null
      setShown(null)
      window.clearTimeout(warmTimer)
      warmTimer = window.setTimeout(() => { warm = false }, 400)
    }

    // The pointer is on the anchor and React re-set its label (the tree's eye
    // flips Hide/Show in place). Take the attribute off again so the native tip
    // never appears over ours, keep the new word as what leave restores, and
    // show it at once.
    const refresh = () => {
      if (!anchor) return
      if (anchor.hasAttribute('data-tip-suppressed')) {
        release()
        return
      }
      const title = anchor.getAttribute('title')
      if (title !== null) {
        stashed = title
        anchor.removeAttribute('title')
      }
      const text = labelOf(anchor) ?? stashed
      if (text === null) {
        release()
        return
      }
      setShown(current => (current ? { ...current, ...parseTip(text) } : current))
    }

    // A click can remove the control it lands on, and a removed element reports
    // no pointerout: it may neither open a tip nor hold one.
    const open = () => {
      if (!anchor?.isConnected) return
      if (anchor.hasAttribute('data-tip-suppressed')) {
        release()
        return
      }
      const text = labelOf(anchor) ?? stashed
      if (text === null) return
      const rect = anchor.getBoundingClientRect()
      setShown({ ...parseTip(text), left: rect.left, width: rect.width, top: rect.top, bottom: rect.bottom })
      warm = true
    }

    // A disabled control receives no pointer events in the browser, so the hover
    // arrives on its parent. Read the geometry for the labelled control the
    // hit-test skipped: that is what gives a disabled toolbar button (and every
    // other disabled title) its styled tip, and it is solved here once instead
    // of every caller marking a `data-tip-host` ancestor.
    const targetFor = (e: Event): HTMLElement | null => {
      const target = e.target as Element | null
      const direct = target?.closest<HTMLElement>(TIP_TARGET) ?? null
      if (direct && !isDisabled(direct)) return direct
      if (e.type === 'pointerover' && typeof document.elementsFromPoint === 'function') {
        const pointer = e as PointerEvent
        const skipped = document.elementsFromPoint(pointer.clientX, pointer.clientY)
          .find(node => isDisabled(node) && node.matches(TIP_TARGET))
        if (skipped) return skipped as HTMLElement
      }
      return direct
    }

    const enter = (e: Event) => {
      if (anchor && !anchor.isConnected) release()
      const el = targetFor(e)
      if (!el || el === anchor) return
      release()
      const text = labelOf(el)
      if (!text) return
      anchor = el
      stashed = el.getAttribute('title')
      if (stashed !== null) el.removeAttribute('title')
      observer = new MutationObserver(refresh)
      observer.observe(el, { attributes: true, attributeFilter: ['title', 'data-tip', 'data-tip-suppressed'] })
      window.clearTimeout(warmTimer)
      if (warm || e.type === 'focusin') open()
      else timer = window.setTimeout(open, TIP_SHOW_DELAY_MS)
    }

    const leave = (e: Event) => {
      if (!anchor) return
      const to = (e as PointerEvent).relatedTarget as Node | null
      if (to && anchor.contains(to)) return
      release()
    }

    // A click or a key means the user is acting, not reading; drop the tip. A
    // data-tip anchor is the exception: it is the live label of a control that
    // toggles in place, so the tip stays through the click and the toggle's new
    // word is what it shows.
    const press = (e: Event) => {
      if (anchor?.hasAttribute('data-tip') && e.target instanceof Node && anchor.contains(e.target)) return
      release()
    }

    document.addEventListener('pointerover', enter)
    document.addEventListener('pointerout', leave)
    document.addEventListener('focusin', enter)
    document.addEventListener('focusout', leave)
    document.addEventListener('pointerdown', press)
    return () => {
      document.removeEventListener('pointerover', enter)
      document.removeEventListener('pointerout', leave)
      document.removeEventListener('focusin', enter)
      document.removeEventListener('focusout', leave)
      document.removeEventListener('pointerdown', press)
      window.clearTimeout(timer)
      window.clearTimeout(warmTimer)
      release()
    }
  }, [])

  // Centred under the anchor, pulled back inside the window so a control at an
  // edge (the mode switch) does not push its tip off screen, and flipped above
  // when a row near the bottom of the window has no room below it.
  useLayoutEffect(() => {
    if (!shown || !ref.current) return
    setPlacement(anchoredChipPlacement(
      shown,
      { width: ref.current.offsetWidth, height: ref.current.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    ))
  }, [shown])

  if (!shown) return null
  return (
    <div
      ref={ref}
      className="tooltip-tip"
      role="tooltip"
      data-placement={placement?.above ? 'above' : 'below'}
      style={{
        left: placement?.left ?? shown.left + shown.width / 2,
        top: placement?.top ?? shown.bottom + TIP_GAP,
      }}
    >
      <span>{shown.label}</span>
      {shown.shortcut && <kbd className="tooltip-key">{shown.shortcut}</kbd>}
    </div>
  )
}
