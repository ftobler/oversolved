import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { shouldActivateDrag } from '@/utils/geometry/dragLogic'

// How long a finger or pen must rest before the press counts as a hold. The row
// reorder gesture arms its own timer from this same number, so a hold cannot
// lift a row at one time and open its menu at another.
export const LONG_PRESS_HOLD_MS = 350

/** Where a recognised hold was released: the point the menu opens at. */
export type LongPressOpener = (position: [number, number]) => void

export interface LongPressOptions {
  // What a completed hold opens. A list passes its per-row opener at press time
  // instead, because one hook serves every row.
  onHold?: LongPressOpener
  // A press inside this element is a button click, not a hold.
  pressIgnoreSelector?: string
}

export interface LongPressGesture {
  // The handler a row or pane attaches to its pointer-down. `key` names the row
  // (or any subject) the press stands for, so only that row wears the held cue.
  onPointerDown: (event: ReactPointerEvent, opener?: LongPressOpener, key?: string) => void
  // The key a press named once its hold registered, else null. A row that
  // cannot be grabbed shows the same accent a held row does while this names it,
  // which is the confirmation that the hold registered.
  heldKey: string | null
  // Whether the pointer currently down has registered a hold and not been
  // cancelled. Read by a release that must leave the gesture to the hold
  // (the assembly viewport's measurement select).
  isHolding: () => boolean
  // True for the click the browser dispatches right after a recognised hold.
  // Consumes the flag, so a second click is an ordinary click again.
  suppressClick: () => boolean
}

interface LongPressRun {
  pointerId: number
  startX: number
  startY: number
  key: string | null
  timer: number | null
  held: boolean
  cancelled: boolean
  opener: LongPressOpener
  cleanup: () => void
}

/** Whether a pointer's press may become a menu hold: a finger or a pen, never a mouse. */
export function isLongPressPointer(pointerType: string): boolean {
  return pointerType === 'touch' || pointerType === 'pen'
}

/**
 * A touch or pen long press is a right click: hold still and release, and the
 * caller opens the same menu the mouse's secondary button opens. The gesture is
 * the twin of the row reorder hold, so the two share the hold time and the move
 * tolerance: a finger that travels is a scroll, an orbit or a drag, never a
 * menu, and a second finger (a pinch, a pan) cancels the hold outright.
 *
 * The travel rule deliberately differs from the reorder gesture's for a pen: a
 * pen that moves before the hold activates the row drag (a pen is a mouse there,
 * so its drag needs no wait), while this hold is cancelled because a moving pen
 * is drawing or dragging, not asking for a menu. Do not unify the two: the row
 * gesture keeps a pen's immediate drag, and this one keeps the menu off a moving
 * pen.
 *
 * Android Chrome raises its own `contextmenu` during a long press while iOS
 * Safari raises a callout; neither may land on top of the app's menu, so the
 * hold swallows `contextmenu` for its own duration. The click the release
 * produces belongs to the menu too, and `suppressClick` is how a surface says
 * so on the click that follows (the browser dispatches it after pointer-up, so
 * the flag is held until the next task).
 */
export function useLongPress({ onHold, pressIgnoreSelector }: LongPressOptions = {}): LongPressGesture {
  const runRef = useRef<LongPressRun | null>(null)
  const suppressRef = useRef(false)
  // The row (or subject) a registered hold is standing for, so a row the reorder
  // gesture refuses can still show the held cue.
  const [heldKey, setHeldKey] = useState<string | null>(null)
  const onHoldRef = useRef(onHold)
  useEffect(() => { onHoldRef.current = onHold }, [onHold])

  const onPointerDown = useCallback((event: ReactPointerEvent, opener?: LongPressOpener, key?: string) => {
    const open = opener ?? onHoldRef.current
    if (open === undefined) return
    // Touch and pen only: the mouse's secondary button already opens the menu,
    // and a held primary button is a drag, not a menu request.
    if (event.button !== 0 || event.isPrimary === false) return
    if (!isLongPressPointer(event.pointerType)) return
    if (pressIgnoreSelector !== undefined
      && event.target instanceof Element && event.target.closest(pressIgnoreSelector)) return
    // A fresh press owns the gesture: whatever the last one left goes first.
    runRef.current?.cleanup()
    suppressRef.current = false

    const run: LongPressRun = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      key: key ?? null,
      timer: null,
      held: false,
      cancelled: false,
      opener: open,
      cleanup: () => {},
    }
    const pressedAt = Date.now()
    const owns = (e: PointerEvent) => e.pointerId === run.pointerId
    const cancel = () => {
      if (runRef.current === run) runRef.current = null
      run.cleanup()
    }
    const onMove = (e: PointerEvent) => {
      if (!owns(e)) return
      // The same travel rule the reorder gesture uses: past it this press is a
      // scroll or an orbit, and no menu may open at its release.
      if (shouldActivateDrag([run.startX, run.startY], [e.clientX, e.clientY])) cancel()
    }
    const onUp = (e: PointerEvent) => {
      if (!owns(e)) return
      const held = run.held && !run.cancelled
      const position: [number, number] = [e.clientX, e.clientY]
      cancel()
      if (!held) return
      // The release's click is the menu's, not a selection. The browser
      // dispatches it in this same task, so the flag clears on the next one; a
      // click delivered elsewhere later is an ordinary click again.
      suppressRef.current = true
      run.opener(position)
      window.setTimeout(() => { suppressRef.current = false }, 0)
    }
    const onCancel = (e: PointerEvent) => { if (owns(e)) cancel() }
    // A second finger turns the press into a two-finger gesture (a pinch or a
    // pan), which is never a menu. Capture phase, so the pan starts with the
    // hold already cancelled.
    const onSecondPress = (e: PointerEvent) => { if (e.pointerId !== run.pointerId) cancel() }
    // Chrome on Android raises this during the hold. Swallowing it in the
    // capture phase is what keeps it from reaching the row's own contextmenu
    // handler and opening a second menu; `preventDefault` suppresses the
    // platform's. The listener lives only for the hold, so a real right click
    // elsewhere is untouched. A release that never arrived would leave it
    // armed, so an event far past the hold drops the stale run and passes.
    const onContextMenu = (e: Event) => {
      if (Date.now() - pressedAt > LONG_PRESS_HOLD_MS * 4) {
        cancel()
        return
      }
      e.preventDefault()
      e.stopPropagation()
    }
    const onBlur = () => cancel()

    run.timer = window.setTimeout(() => {
      run.timer = null
      if (run.cancelled) return
      run.held = true
      setHeldKey(run.key)
    }, LONG_PRESS_HOLD_MS)
    run.cleanup = () => {
      run.cancelled = true
      if (run.timer !== null) window.clearTimeout(run.timer)
      run.timer = null
      setHeldKey(null)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('pointerdown', onSecondPress, { capture: true })
      window.removeEventListener('contextmenu', onContextMenu, { capture: true })
      window.removeEventListener('blur', onBlur)
    }

    runRef.current = run
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('pointerdown', onSecondPress, { capture: true })
    window.addEventListener('contextmenu', onContextMenu, { capture: true })
    window.addEventListener('blur', onBlur)
  }, [pressIgnoreSelector])

  const isHolding = useCallback(() => runRef.current?.held === true, [])

  const suppressClick = useCallback(() => {
    if (!suppressRef.current) return false
    suppressRef.current = false
    return true
  }, [])

  // An unmount mid-hold must not fire the menu later: the element is gone and
  // the listeners would keep the closure alive until the finger lifts.
  useEffect(() => () => {
    runRef.current?.cleanup()
    runRef.current = null
  }, [])

  return useMemo(
    () => ({ onPointerDown, heldKey, isHolding, suppressClick }),
    [onPointerDown, heldKey, isHolding, suppressClick],
  )
}
