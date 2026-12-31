import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { WheelNumberInput } from '@/components/editors/widgets/WheelNumberInput'
import { anchoredChipPlacement, type AnchoredChipPlacement } from '@/components/shared/anchoredChipPlacement'
import '@/components/layout/Glass.css'
import './NgonSidesPopover.css'

interface NgonSidesPopoverProps {
  // The toolbar button this popover hangs from. It lives in the toolbar row,
  // which clips its children, so the popover is portaled to the body and placed
  // against this element.
  anchorRef: RefObject<HTMLButtonElement | null>
  value: string
  onChange: (raw: string) => void
  // Every raw box reading, including the half-typed one the input's own
  // contract hides from onChange (`validity.badInput`), so a tool switch can
  // commit with the same fallback as blur.
  onRawInput?: (raw: string) => void
  onCommit: (raw: string) => void
  onClose: () => void
  onDiscard: () => void
}

function inputText(input: HTMLInputElement | null): string {
  if (!input) return ''
  // A half-typed number reads as '' in the DOM; the store's clamp turns both
  // that and a cleared box into its default, matching blur.
  return input.validity.badInput ? '' : input.value
}

export default function NgonSidesPopover({ anchorRef, value, onChange, onRawInput, onCommit, onClose, onDiscard }: NgonSidesPopoverProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<AnchoredChipPlacement | null>(null)
  // Guards the blur a focus change fires when Escape or Enter closes the
  // popover: the discard/commit has already been decided, so the blur must not
  // write the draft a second time.
  const skipBlurRef = useRef(false)
  const latest = useRef({ onCommit, onClose, onDiscard })
  useEffect(() => { latest.current = { onCommit, onClose, onDiscard } })

  const place = useCallback(() => {
    const element = rootRef.current
    const anchor = anchorRef.current
    if (!element || !anchor) return
    const rect = anchor.getBoundingClientRect()
    setPlacement(anchoredChipPlacement(
      { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width },
      { width: element.offsetWidth, height: element.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    ))
  }, [anchorRef])

  // Measure and place before paint, so the raw corner is never seen, then
  // follow a window resize or a scroll (captured, because the toolbar itself
  // can scroll on a narrow window) that moves the anchor from under the chip.
  useLayoutEffect(() => { place() }, [place])

  useEffect(() => {
    const onResize = () => place()
    const onScroll = (event: Event) => {
      if (rootRef.current?.contains(event.target as Node)) return
      place()
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [place])

  // Opening focuses and selects the count so the user can click the icon and
  // type a new one immediately.
  useEffect(() => {
    const input = rootRef.current?.querySelector<HTMLInputElement>('input')
    input?.focus()
    input?.select()
  }, [])

  // Escape, an outside press and focus return live on the window so they work
  // even after focus moves off the input (clicking the label or background).
  // Capture runs before the canvas handlers: an outside press commits the
  // draft first so the same press already draws with the new count, and the
  // event is not stopped so the press still reaches the canvas.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && (anchorRef.current?.contains(target) || rootRef.current?.contains(target))) return
      const input = rootRef.current?.querySelector<HTMLInputElement>('input')
      // The press commits here; a focus change or unmount blur that follows
      // must not write the same draft a second time.
      skipBlurRef.current = true
      latest.current.onCommit(inputText(input ?? null))
      latest.current.onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      // Stand the document commands down for this press: Escape closes the
      // popover and must not also cancel the armed tool or the gesture behind
      // it.
      event.stopImmediatePropagation()
      const input = rootRef.current?.querySelector<HTMLInputElement>('input')
      skipBlurRef.current = input !== null && document.activeElement === input
      latest.current.onDiscard()
      anchorRef.current?.focus()
      if (skipBlurRef.current) skipBlurRef.current = false
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [anchorRef])

  function handleBlur(raw: string) {
    if (skipBlurRef.current) {
      skipBlurRef.current = false
      return
    }
    onCommit(raw)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    skipBlurRef.current = true
    onCommit(event.currentTarget.value)
    onClose()
    anchorRef.current?.focus()
    if (skipBlurRef.current) skipBlurRef.current = false
  }

  return createPortal(
    <div
      ref={rootRef}
      className="ngon-sides-popover"
      role="dialog"
      aria-label="N-gon sides"
      data-placement={placement?.above ? 'above' : 'below'}
      style={{
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        visibility: placement ? 'visible' : 'hidden',
      }}
      onPointerDown={(event) => {
        // Non-input surfaces must not move focus off the field or leak the
        // press into the drawing canvas behind the chip.
        if (event.target instanceof HTMLInputElement) return
        event.preventDefault()
        event.stopPropagation()
      }}
      onInput={(event) => {
        const target = event.target
        if (target instanceof HTMLInputElement) onRawInput?.(inputText(target))
      }}
    >
      <span className="ngon-sides-label">Sides</span>
      <WheelNumberInput
        min={3}
        max={64}
        accept={(n) => n >= 3 && n <= 64}
        value={value}
        ariaLabel="Number of sides"
        quantity="none"
        grow={false}
        onChange={onChange}
        onStep={(n) => onCommit(String(n))}
        onBlur={(e) => handleBlur(inputText(e.currentTarget))}
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => e.stopPropagation()}
        className=""
      />
    </div>,
    document.body,
  )
}
