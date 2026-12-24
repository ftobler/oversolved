// Where the mouse cursor rests, for an action that is not itself a pointer event
// (a keyboard paste). A ref, not state: every move writes it and nothing renders
// from it.

import { useEffect, useRef, type RefObject } from 'react'

export interface CursorPosition {
  clientX: number
  clientY: number
}

/** The last cursor position in client pixels. Null before the first move, after
 *  the cursor left the window, and after a touch, which leaves no cursor. */
export function useCursorPosition(): RefObject<CursorPosition | null> {
  const position = useRef<CursorPosition | null>(null)

  useEffect(() => {
    const record = (e: PointerEvent): void => {
      position.current = e.pointerType === 'touch' ? null : { clientX: e.clientX, clientY: e.clientY }
    }
    const forget = (): void => { position.current = null }
    // Capture on the window, so a control that keeps its pointer events to
    // itself still counts as where the cursor is.
    window.addEventListener('pointermove', record, { capture: true, passive: true })
    window.addEventListener('pointerdown', record, { capture: true, passive: true })
    const root = document.documentElement
    root.addEventListener('pointerleave', forget)
    return () => {
      window.removeEventListener('pointermove', record, { capture: true })
      window.removeEventListener('pointerdown', record, { capture: true })
      root.removeEventListener('pointerleave', forget)
    }
  }, [])

  return position
}
