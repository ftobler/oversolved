import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { slotAt } from '@/components/layout/featureDropSlot'
import { shouldActivateDrag } from '@/utils/geometry/dragLogic'
import { LONG_PRESS_HOLD_MS, isLongPressPointer } from '@/hooks/useLongPress'

// How close to the list's top or bottom edge a drag starts scrolling it, and how
// far one animation frame moves it.
const AUTO_SCROLL_EDGE_PX = 24
const AUTO_SCROLL_STEP_PX = 8
// A press that starts inside this cluster is a button click, not a grab. The
// default selector; a consumer with more button chrome appends its own entries.
export const DEFAULT_PRESS_IGNORE_SELECTOR = '.feature-item-actions'

interface RowDragStart {
  id: string
  fromIndex: number
  pointerId: number
  startX: number
  startY: number
  pointerType: string
}

export interface RowReorderDrop {
  // The row that was picked up.
  id: string
  // Its index among the rows `rowSelector` names, resolved from the pressed
  // element when the drag activates (a press-time index can be stale).
  fromIndex: number
  // The insertion index among those same rows.
  slot: number
}

export interface RowReorderGestureOptions {
  // The scroll container the gesture is confined to. Leaving its rect cancels,
  // so a drag can never commit on a row outside this list.
  listRef: RefObject<HTMLElement | null>
  // Names exactly the rows that are drop slots, in document order: nested rows
  // matched by the same selector would otherwise join the slot maths. Rows the
  // user can see but cannot reorder (a built-in, a child of a sub-assembly)
  // must not be named here.
  rowSelector: string
  // Smallest slot the gesture may report. The feature list measures its
  // built-in rows with the same selector and floors them here, so a pointer
  // above the first user row lands at that row's index.
  minSlot?: number
  // Whether this row may start a gesture at all. A row whose editor is open is
  // the usual veto.
  canDrag?: (id: string, index: number) => boolean
  // A press inside this element is a button click, not a row grab.
  pressIgnoreSelector?: string
  // Called once on release, only for an active gesture that lands on a slot
  // other than the row's own. `slot` is an insertion index in the committed
  // order; the consumer renders it with `previewOrder` while the gesture runs
  // and writes the order the same helper names, so the two cannot disagree.
  onDrop: (drop: RowReorderDrop) => void
  // A touch or pen hold released without moving: the row never became a
  // reorder, so it reports the press as the row's menu instead. The hold lifts
  // the row like a grab, which is the cue that it registered.
  onHold?: (hold: RowHold) => void
}

export interface RowHold {
  id: string
  // Its index among the rows at the hold, in the committed order.
  fromIndex: number
  position: [number, number]
}

export interface RowReorderGesture {
  // A row press owns the pointer, before or after it passes the activation
  // threshold. The list suppresses its own hover paint while this is true.
  pressing: boolean
  // The picked-up row once the gesture is active, else null.
  draggedId: string | null
  // The insertion slot under the pointer, or null when the pointer is outside
  // the list or no gesture is running.
  slot: number | null
  onRowPointerDown: (event: ReactPointerEvent, row: { id: string; index: number }) => void
  // True for the click the browser dispatches with the drag's release, which
  // must not also select the row. Consumes the flag.
  suppressClick: () => boolean
}

/**
 * The pointer reorder gesture both trees share: press a row, move past the drag
 * threshold (or hold a finger), and release over a slot. Native HTML5 DnD is
 * not used: it paints the browser's translucent row snapshot, and a drop only
 * exists where a `dragover` was prevented, so gaps, the empty tail and a
 * stalled main thread behave unevenly. Here the slot comes from the row rects
 * (`slotAt`), the pointer is captured on the pressed row, the list scrolls near
 * its edges, and Escape, pointercancel or a lost capture abandon the gesture.
 * The list rect is the cancel boundary.
 *
 * The row rects are read once, at activation, in the list's content
 * coordinates, with the held row removed. The consumer renders the list in
 * preview order while the gesture runs, so re-reading live rects would feed
 * that new order back into the slot: the row under the pointer becomes the
 * held one, and a still pointer would keep moving it. Scroll is added from the
 * live `scrollTop` instead, so auto-scroll walks the frozen rows past the
 * pointer as it should. The release writes the slot the last move previewed,
 * never a fresh read at the release point, so it can only commit an order the
 * user was shown; the list rect still cancels a release outside it.
 *
 * A release that never arrives must not leave the list in its preview order
 * under a document that kept the committed one: the window losing focus
 * abandons the gesture, and a later press carrying the tracked pointer is proof
 * the release was lost, so it abandons the stranded gesture before its own
 * release can commit that stale preview. So is a mouse or pen move with the
 * button up: before activation there is no pointer capture, so a release
 * outside the window never reaches the page, and the next plain move would
 * otherwise lift a row nobody holds. The pointer listeners run in the capture
 * phase, so no handler below the window can hide a release, and a gesture torn
 * down while a row is lifted puts the row back.
 *
 * A touch or pen hold that is released where it started is the same hold
 * `useLongPress` recognises, so `onHold` reports it as the row's menu: the lift
 * the drag renders is the cue that the hold registered, and nothing is written
 * unless the finger then travels to another slot.
 */
export function useRowReorderGesture({
  listRef,
  rowSelector,
  minSlot = 0,
  canDrag,
  pressIgnoreSelector = DEFAULT_PRESS_IGNORE_SELECTOR,
  onDrop,
  onHold,
}: RowReorderGestureOptions): RowReorderGesture {
  const [gesture, setGesture] = useState<RowDragStart | null>(null)
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [slot, setSlot] = useState<number | null>(null)
  // The row the gesture started on: pointer capture is taken there, so the
  // browser keeps sending the gesture to the list even off the row.
  const dragRowRef = useRef<HTMLElement | null>(null)
  // The click that follows a reorder release must not also select the row. The
  // flag is consumed by that click (same task as the release) and cleared on a
  // timer just after, so a click the browser delivers elsewhere cannot eat a
  // later one; any new press clears it too.
  const suppressRowClickRef = useRef(false)
  // The live gesture's own abandon, so a press can end a gesture whose release
  // never arrived before that press's release can commit its stale preview.
  const finishRef = useRef<((scheduleClickClear?: boolean) => void) | null>(null)
  // The drag effect must not re-subscribe (and drop a pending touch hold) every
  // time a solve or a rebuild re-renders the list.
  const onDropRef = useRef(onDrop)
  useEffect(() => { onDropRef.current = onDrop }, [onDrop])
  const onHoldRef = useRef(onHold)
  useEffect(() => { onHoldRef.current = onHold }, [onHold])

  const onRowPointerDown = useCallback((
    event: ReactPointerEvent,
    row: { id: string; index: number },
  ) => {
    // A new press ends whatever the last release left behind: the suppression
    // applies only to the click the drag itself made.
    suppressRowClickRef.current = false
    if (canDrag !== undefined && !canDrag(row.id, row.index)) return
    if (event.button !== 0 || event.isPrimary === false) return
    if (gesture !== null) {
      // The window press listener abandons a gesture whose release was lost
      // before this handler runs; the call here is idempotent and lets this
      // press start a fresh gesture instead of being swallowed by the stale one.
      // A genuinely second pointer (a second finger) keeps its own id and is
      // ignored.
      if (gesture.pointerId !== event.pointerId) return
      finishRef.current?.(false)
    }
    if (event.target instanceof Element && event.target.closest(pressIgnoreSelector)) return
    dragRowRef.current = event.currentTarget as HTMLElement
    setGesture({
      id: row.id,
      fromIndex: row.index,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      pointerType: event.pointerType || 'mouse',
    })
  }, [canDrag, gesture, pressIgnoreSelector])

  useEffect(() => {
    if (gesture === null) return
    const run = {
      ...gesture,
      active: false,
      timer: null as number | null,
      blocker: null as ((e: TouchEvent) => void) | null,
      frame: null as number | null,
      scrollDir: 0 as -1 | 0 | 1,
      lastX: gesture.startX,
      lastY: gesture.startY,
      // The press became a hold: a touch or pen rested here long enough to lift
      // the row. Releasing it in place is the row's menu, not a reorder.
      held: false,
      // The pointer travelled past the click tolerance at some point, so this
      // press is a drag and can never end as the row's menu.
      moved: false,
      // A second finger turned the press into a two-finger gesture; the hold is
      // no longer a menu request even if the first finger rests.
      holdCancelled: false,
      // Slot rects frozen at activation, in list-content coordinates and with
      // the held row taken out.
      rows: null as ReadonlyArray<{ top: number; height: number }> | null,
      // The slot the last cue computation previewed. Read synchronously by the
      // release, because the `slot` state may not have rendered yet.
      cueSlot: null as number | null,
    }

    // The list's own rect is the cancel boundary: whatever sits above or below
    // it is outside. The empty tail stays inside, because the list is the
    // flexible card body.
    const pointerInsideList = (clientX: number, clientY: number) => {
      const rect = listRef.current?.getBoundingClientRect()
      if (!rect) return true
      return clientX >= rect.left && clientX <= rect.right
        && clientY >= rect.top && clientY <= rect.bottom
    }
    const snapshotRows = (rowEls: readonly HTMLElement[]) => {
      const list = listRef.current
      const listRect = list?.getBoundingClientRect()
      const scrollTop = list?.scrollTop ?? 0
      const rows = rowEls.map(el => el.getBoundingClientRect())
      rows.splice(run.fromIndex, 1)
      return rows.map(row => ({
        top: listRect ? row.top - listRect.top + scrollTop : row.top,
        height: row.height,
      }))
    }
    const slotFromPointer = (clientX: number, clientY: number) => {
      if (!pointerInsideList(clientX, clientY) || run.rows === null) return null
      const list = listRef.current
      const listRect = list?.getBoundingClientRect()
      const contentY = listRect && list ? clientY - listRect.top + list.scrollTop : clientY
      // The snapshot has no held row, so every slot at or past its old place
      // names the row one further down in the committed order.
      const reduced = slotAt(run.rows, contentY, 0)
      return Math.max(reduced + (reduced >= run.fromIndex ? 1 : 0), minSlot)
    }
    const ownsPointer = (e: PointerEvent) => e.pointerId === run.pointerId
    const updateCue = (clientX: number, clientY: number) => {
      run.cueSlot = slotFromPointer(clientX, clientY)
      setSlot(run.cueSlot)
    }

    const finish = (scheduleClickClear = true) => {
      const wasActive = run.active
      run.active = false
      run.scrollDir = 0
      if (run.timer !== null) window.clearTimeout(run.timer)
      if (run.blocker !== null) window.removeEventListener('touchmove', run.blocker)
      if (run.frame !== null) cancelAnimationFrame(run.frame)
      const row = dragRowRef.current
      if (row?.hasPointerCapture?.(run.pointerId)) row.releasePointerCapture(run.pointerId)
      // The release's click is dispatched in the same task as pointerup. Clear
      // the flag on the next task so that click is still suppressed, while a
      // later click delivered elsewhere (another row, the edited row) is not
      // eaten. An abandoned gesture produced no click of its own to consume the
      // flag, and a timer armed here could clear the suppression of a gesture
      // the next press starts, so it arms none.
      if (wasActive && scheduleClickClear) {
        window.setTimeout(() => { suppressRowClickRef.current = false }, 0)
      }
      setDraggedId(null)
      setSlot(null)
      setGesture(null)
    }
    finishRef.current = finish

    // Native DnD scrolled a long list near its edges; a gesture that can only
    // reach the visible rows would strand the rows past them.
    const step = () => {
      run.frame = null
      const list = listRef.current
      if (!run.active || run.scrollDir === 0 || !list) return
      list.scrollTop += run.scrollDir * AUTO_SCROLL_STEP_PX
      updateCue(run.lastX, run.lastY)
      run.frame = requestAnimationFrame(step)
    }
    const updateAutoScroll = (clientX: number, clientY: number) => {
      const rect = listRef.current?.getBoundingClientRect()
      let dir: -1 | 0 | 1 = 0
      if (rect && pointerInsideList(clientX, clientY)) {
        if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) dir = -1
        else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) dir = 1
      }
      run.scrollDir = dir
      if (dir !== 0 && run.frame === null) run.frame = requestAnimationFrame(step)
    }

    const activate = () => {
      if (run.active) return
      const row = dragRowRef.current
      if (row === null) {
        finish()
        return
      }
      const list = listRef.current
      const rowEls = Array.from(list?.querySelectorAll<HTMLElement>(rowSelector) ?? [])
      // Resolve the held row from the element that was pressed, not from the
      // index the press reported: a re-render between press and activation can
      // have moved it. Without the element there is no layout to measure
      // against, so the gesture ends rather than guessing a row.
      const heldIndex = rowEls.indexOf(row)
      if (heldIndex < 0) {
        finish()
        return
      }
      run.active = true
      run.fromIndex = heldIndex
      // The hold timer must be disarmed here, not forgotten: a pen can activate
      // from a move before it fires, and an orphaned timer would re-enter this
      // on a finished gesture (a phantom lift, a capture on a dead pointer and a
      // stray auto-scroll).
      if (run.timer !== null) {
        window.clearTimeout(run.timer)
        run.timer = null
      }
      if (run.pointerType === 'touch') {
        // A browser fixes touch-action when the gesture starts, so setting it
        // now cannot stop a scroll that is already armed; a non-passive
        // touchmove blocker can. Only the activated hold blocks, so a quick
        // swipe still scrolls the list.
        run.blocker = (event: TouchEvent) => event.preventDefault()
        window.addEventListener('touchmove', run.blocker, { passive: false })
      }
      // jsdom has no pointer capture; the window listeners carry the gesture
      // there. In a browser the capture is what delivers the release when the
      // pointer is let go outside the window.
      if (typeof row.setPointerCapture === 'function') row.setPointerCapture(run.pointerId)
      suppressRowClickRef.current = true
      run.rows = snapshotRows(rowEls)
      setDraggedId(run.id)
      updateCue(run.lastX, run.lastY)
      updateAutoScroll(run.lastX, run.lastY)
    }

    const onMove = (e: PointerEvent) => {
      if (!ownsPointer(e)) return
      // A finger only sends moves while it touches; a mouse and a hovering pen
      // keep moving after the release.
      if (run.pointerType !== 'touch' && (e.buttons & 1) === 0) {
        finish(false)
        // The release is already past, so its click can no longer arrive: a
        // suppression left armed would eat an unrelated later one.
        suppressRowClickRef.current = false
        return
      }
      run.lastX = e.clientX
      run.lastY = e.clientY
      if (!run.active) {
        if (!shouldActivateDrag([run.startX, run.startY], [e.clientX, e.clientY])) return
        run.moved = true
        // A finger that travels before the hold is a scroll, not a reorder.
        if (run.pointerType === 'touch') {
          finish()
          return
        }
        activate()
        return
      }
      if (shouldActivateDrag([run.startX, run.startY], [e.clientX, e.clientY])) run.moved = true
      updateCue(e.clientX, e.clientY)
      updateAutoScroll(e.clientX, e.clientY)
    }

    const onUp = (e: PointerEvent) => {
      if (!ownsPointer(e)) return
      // Commit the slot the preview is showing, not one re-read at the release
      // point: the pointerup can land somewhere no pointermove ever reached, and
      // committing that would write an order the user never saw. The list rect
      // still cancels: a release outside it drops nothing.
      const target = run.active && pointerInsideList(e.clientX, e.clientY) ? run.cueSlot : null
      const { id, fromIndex } = run
      // A hold that never moved is the row's menu: it opened here, not a drop.
      // The hold wins over the cue even when auto-scroll walked it to another
      // slot, because the user never travelled, so they were never shown an
      // order they asked to commit.
      const hold = run.held && !run.holdCancelled && !run.moved
        ? { id, fromIndex, position: [e.clientX, e.clientY] as [number, number] }
        : null
      finish()
      if (hold !== null) {
        onHoldRef.current?.(hold)
        return
      }
      // Its own slot and the one right below it are where the row already is.
      if (target === null || target === fromIndex || target === fromIndex + 1) return
      onDropRef.current({ id, fromIndex, slot: target })
    }

    const onCancel = (e: PointerEvent) => {
      if (ownsPointer(e)) finish()
    }
    const onLostCapture = (e: PointerEvent) => {
      // A capture lost before the release means the pointer went somewhere the
      // page cannot see; that is a cancel, never a commit.
      if (ownsPointer(e) && run.active) finish()
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      finish()
    }
    // A window that loses focus may never deliver the release at all, which
    // would strand the list in its preview order under a document that kept the
    // committed one. Abandon the gesture when the page can no longer see the
    // pointer.
    const onBlur = () => finish(false)
    // The same pointer pressing again is the other proof the release was lost: a
    // left button cannot go down twice without coming up between. Capture phase,
    // so a press anywhere (a row, the bar, the empty tail) abandons the stranded
    // gesture before its own release could commit that preview. A genuine second
    // pointer (a second finger) keeps its own id: it ends the menu half of the
    // hold, because a two-finger gesture is a pinch or a scroll, never a menu.
    const onPressDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      if (e.pointerId !== run.pointerId) {
        run.holdCancelled = true
        if (run.timer !== null) {
          window.clearTimeout(run.timer)
          run.timer = null
        }
        return
      }
      finish(false)
    }
    // Chrome on Android raises its own menu during a touch hold. The row's menu
    // opens on the release, so the platform's must not also appear: the capture
    // listener stops it before the row's own contextmenu handler can open a
    // second board with it.
    const onContextMenu = (e: Event) => {
      if (!isLongPressPointer(run.pointerType)) return
      e.preventDefault()
      e.stopPropagation()
    }

    if (isLongPressPointer(run.pointerType)) {
      run.timer = window.setTimeout(() => {
        run.timer = null
        // A run that already activated from a move is a drag, not a hold: only a
        // still-live press may register one.
        if (run.active) return
        run.held = true
        // The lifted row is the cue that the hold registered.
        activate()
      }, LONG_PRESS_HOLD_MS)
    }
    window.addEventListener('pointerdown', onPressDown, { capture: true })
    window.addEventListener('pointermove', onMove, { capture: true })
    window.addEventListener('pointerup', onUp, { capture: true })
    window.addEventListener('pointercancel', onCancel, { capture: true })
    window.addEventListener('lostpointercapture', onLostCapture)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    window.addEventListener('contextmenu', onContextMenu, { capture: true })
    return () => {
      if (run.timer !== null) window.clearTimeout(run.timer)
      if (run.blocker !== null) window.removeEventListener('touchmove', run.blocker)
      if (run.frame !== null) cancelAnimationFrame(run.frame)
      window.removeEventListener('pointerdown', onPressDown, { capture: true })
      window.removeEventListener('pointermove', onMove, { capture: true })
      window.removeEventListener('pointerup', onUp, { capture: true })
      window.removeEventListener('pointercancel', onCancel, { capture: true })
      window.removeEventListener('lostpointercapture', onLostCapture)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('contextmenu', onContextMenu, { capture: true })
      finishRef.current = null
      // Torn down with the row still lifted (the options changed, a hot
      // reload): the listeners that would put it back are gone.
      if (run.active) finish(false)
    }
  }, [gesture, listRef, rowSelector, minSlot])

  const suppressClick = useCallback(() => {
    if (!suppressRowClickRef.current) return false
    suppressRowClickRef.current = false
    return true
  }, [])

  return {
    pressing: gesture !== null,
    draggedId,
    slot,
    onRowPointerDown,
    suppressClick,
  }
}
