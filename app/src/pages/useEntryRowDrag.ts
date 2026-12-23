import { useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { shouldActivateDrag } from '@/utils/geometry/dragLogic'
import { isLostRelease } from '@/utils/pointerAbstraction'

// A press becomes a drag only after the click threshold (or a long press on
// touch), so a plain click still opens the entry under it. The workspace
// grid's tile drag uses the same rule and hold.
const TOUCH_LONG_PRESS_MS = 350

interface RowGesture {
  id: string
  // The group's ids in their shown order; a row only moves within its group.
  groupIds: readonly string[]
  list: HTMLElement
  pointerId: number
  pointerType: string
  startX: number
  startY: number
  lastX: number
  lastY: number
}

export interface EntryRowDragView {
  id: string
  // The dragged row's slot among the group's other rows.
  slot: number
}

/**
 * The slot a pointer at `y` drops into: how many of the other rows' vertical
 * midpoints lie above it. Rows are measured once at activation, so the live
 * reflow cannot move the target mid-gesture.
 */
export function rowSlotAt(midpoints: readonly number[], y: number): number {
  let slot = 0
  for (const mid of midpoints) if (y > mid) slot++
  return slot
}

/** The group's ids as shown while a drag previews `view`. */
export function previewGroupOrder(ids: readonly string[], view: EntryRowDragView | null): string[] {
  if (view === null || !ids.includes(view.id)) return [...ids]
  const rest = ids.filter(id => id !== view.id)
  const at = Math.min(view.slot, rest.length)
  return [...rest.slice(0, at), view.id, ...rest.slice(at)]
}

/**
 * Pointer reordering for the workspace's entry rows, the vertical counterpart
 * of the grid's tile drag. The page renders each group through
 * `previewGroupOrder` and calls `onDrop` with the dragged id, its group and
 * the slot among the group's other rows.
 */
export function useEntryRowDrag(onDrop: (id: string, groupIds: readonly string[], slot: number) => void) {
  const [gesture, setGesture] = useState<RowGesture | null>(null)
  const [view, setView] = useState<EntryRowDragView | null>(null)
  const suppressClickRef = useRef(false)
  const onDropRef = useRef(onDrop)
  useEffect(() => { onDropRef.current = onDrop }, [onDrop])

  const beginDrag = (e: ReactPointerEvent<HTMLElement>, id: string, groupIds: readonly string[]) => {
    if (e.button !== 0 || !e.isPrimary) return
    // The row's action buttons own their own clicks; the open surface is a
    // button too, so only the actions are excluded.
    if ((e.target as HTMLElement).closest('.workspace-entry-actions')) return
    const list = e.currentTarget.closest('ul')
    if (!list) return
    setGesture({
      id,
      groupIds,
      list,
      pointerId: e.pointerId,
      pointerType: e.pointerType || 'mouse',
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    })
  }

  useEffect(() => {
    if (gesture === null) return
    const { id, list, pointerId, pointerType } = gesture
    let active = false
    let timer: number | null = null
    let blocker: ((e: TouchEvent) => void) | null = null
    let midpoints: number[] = []
    const ownsPointer = (e: PointerEvent) => e.pointerId === pointerId
    const rows = () => Array.from(list.querySelectorAll<HTMLElement>('[data-entry-id]'))

    const finish = () => {
      active = false
      if (timer !== null) window.clearTimeout(timer)
      if (blocker !== null) window.removeEventListener('touchmove', blocker)
      if (list.hasPointerCapture?.(pointerId)) list.releasePointerCapture(pointerId)
      // The click from the released pointer arrives in the same task; clear
      // the suppression on the next one so it cannot open the entry.
      window.setTimeout(() => { suppressClickRef.current = false }, 0)
      setGesture(null)
      setView(null)
    }

    const activate = () => {
      if (active) return
      midpoints = rows()
        .filter(row => row.dataset.entryId !== id)
        .map(row => {
          const rect = row.getBoundingClientRect()
          return rect.top + rect.height / 2
        })
      active = true
      if (pointerType === 'touch') {
        // Only an activated hold blocks touchmove, so a swipe still scrolls.
        blocker = event => event.preventDefault()
        window.addEventListener('touchmove', blocker, { passive: false })
      }
      if (list.setPointerCapture) list.setPointerCapture(pointerId)
      suppressClickRef.current = true
      setView({ id, slot: rowSlotAt(midpoints, gesture.lastY) })
    }

    const onMove = (e: PointerEvent) => {
      if (!ownsPointer(e)) return
      if (isLostRelease(pointerType, e.buttons)) {
        finish()
        return
      }
      gesture.lastX = e.clientX
      gesture.lastY = e.clientY
      if (!active) {
        if (pointerType === 'touch') {
          // A finger that travels before the hold is a scroll, not a reorder.
          if (shouldActivateDrag([gesture.startX, gesture.startY], [e.clientX, e.clientY])) finish()
          return
        }
        if (shouldActivateDrag([gesture.startX, gesture.startY], [e.clientX, e.clientY])) activate()
        return
      }
      setView({ id, slot: rowSlotAt(midpoints, e.clientY) })
    }

    const onUp = (e: PointerEvent) => {
      if (!ownsPointer(e)) return
      const wasActive = active
      const slot = rowSlotAt(midpoints, e.clientY)
      finish()
      if (wasActive) onDropRef.current(id, gesture.groupIds, slot)
    }

    const onCancel = (e: PointerEvent) => { if (ownsPointer(e)) finish() }
    // A touch long press on the row's image raises the browser's own menu and,
    // on Android, cancels the pointer as it opens. The menu is only refused for
    // a touch gesture: a mouse's own right click (including a Mac's ctrl-click,
    // which reports button 0) is not this gesture's business.
    const onContextMenu = (e: Event) => { if (pointerType === 'touch') e.preventDefault() }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && active) {
        e.preventDefault()
        finish()
      }
    }

    if (pointerType === 'touch') timer = window.setTimeout(activate, TOUCH_LONG_PRESS_MS)
    // Capture phase, so a handler that stops the event cannot hide the release.
    window.addEventListener('pointermove', onMove, { capture: true })
    window.addEventListener('pointerup', onUp, { capture: true })
    window.addEventListener('pointercancel', onCancel, { capture: true })
    window.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      if (blocker !== null) window.removeEventListener('touchmove', blocker)
      window.removeEventListener('pointermove', onMove, { capture: true })
      window.removeEventListener('pointerup', onUp, { capture: true })
      window.removeEventListener('pointercancel', onCancel, { capture: true })
      window.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [gesture])

  // Swallows the click a drop's release produces, so it does not open the row.
  const onClickCapture = (e: ReactMouseEvent) => {
    if (!suppressClickRef.current) return
    e.preventDefault()
    e.stopPropagation()
  }

  return { view, beginDrag, onClickCapture }
}
