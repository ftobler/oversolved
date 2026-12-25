// Dragging a detail's circle on its parent: its letter or its middle moves it,
// its line resizes it. One preview transaction per drag, so the detail follows
// live and a drag is one undo entry. The page owns selection, the edit card and
// the canvas wiring.

import { useCallback, useMemo, useRef } from 'react'
import type { DetailGrab } from '@/components/drawing/detailGrab'
import type { DrawingSelection } from '@/drawing/selection'
import type { DrawingSession } from '@/drawing/session'
import { bareRef, featureById, sheetOfView } from '@/drawing/viewModel'
import { MIN_DETAIL_RADIUS_MM, storedRadius } from './useDetailTool'
import { SECTION_VIEW_NOT_DRAWN } from './useSectionTool'

export interface DetailCircleDragOptions {
  session: DrawingSession | null
  sheetId: string | null
  selection: DrawingSelection
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

/** A selected detail's circle on the shown sheet, in sheet millimetres. */
export interface DetailMiddle {
  id: string
  at: [number, number]
  radius: number
}

export interface DetailCircleDrag {
  // The circles that offer their middle as a grab point, read anew per render:
  // take the handlers one by one where a dependency has to stay the same.
  middles: DetailMiddle[]
  onDragStart(detailId: string, grab: DetailGrab, at: [number, number]): void
  onDragMove(at: [number, number]): void
  onDragEnd(moved: boolean): void
  cancel(): boolean
}

interface Drag {
  txn: string
  detail: string
  parent: string
  grab: DetailGrab
  // Where the press was, and the circle it took hold of.
  from: [number, number]
  at: [number, number]
  radius: number
  mmPerUnit: number
}

function reach(drag: Drag, at: [number, number]): number {
  return Math.hypot(at[0] - drag.at[0], at[1] - drag.at[1])
}

/** The circle of a detail on its parent and that parent, or null when nothing
 *  draws it. */
function circleOf(session: DrawingSession, id: string): (DetailMiddle & { parent: string }) | null {
  const feature = featureById(session.doc(), id)
  if (feature?.kind !== 'detail_view') return null
  const info = session.handle.pickInfo(`dc:${id}`)
  if (info?.at === undefined || info.radius === undefined) return null
  return { id, at: info.at, radius: info.radius, parent: bareRef(feature.detail_view.parent) }
}

export function useDetailCircleDrag(options: DetailCircleDragOptions): DetailCircleDrag {
  const { session, sheetId, selection, closeEdit, select, reject } = options
  const dragRef = useRef<Drag | null>(null)

  const onDragStart = useCallback((detailId: string, grab: DetailGrab, from: [number, number]) => {
    if (!session) return
    closeEdit(true)
    const circle = circleOf(session, detailId)
    if (circle === null) return
    const spot = session.handle.detailSpotAt(circle.parent, circle.at[0], circle.at[1])
    if (spot === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return
    }
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The circle could not be moved.' : started.message)
      return
    }
    dragRef.current = {
      txn: started.id,
      detail: detailId,
      parent: circle.parent,
      grab,
      from,
      at: circle.at,
      radius: circle.radius,
      mmPerUnit: spot.mm_per_unit,
    }
    select(detailId)
  }, [session, closeEdit, select, reject])

  const onDragMove = useCallback((at: [number, number]) => {
    const drag = dragRef.current
    if (!session || drag === null) return
    const target = `@${drag.detail}`
    if (drag.grab === 'resize') {
      const radius = Math.max(MIN_DETAIL_RADIUS_MM, drag.radius + reach(drag, at) - reach(drag, drag.from))
      session.preview({
        type: 'set_detail_field', target, field: 'radius', value: { radius: storedRadius(radius, drag.mmPerUnit) },
      })
      return
    }
    const spot = session.handle.detailSpotAt(
      drag.parent,
      drag.at[0] + at[0] - drag.from[0],
      drag.at[1] + at[1] - drag.from[1],
    )
    if (spot === null) return
    session.preview({ type: 'set_detail_field', target, field: 'center', value: { center: spot.center } })
  }, [session])

  const onDragEnd = useCallback((moved: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!session || drag === null) return
    if (!moved) {
      session.cancelPreview(drag.txn)
      return
    }
    const label = drag.grab === 'resize' ? 'resize detail circle' : 'move detail circle'
    const result = session.commitPreview(drag.txn, label)
    if (!result.ok) reject(result.message)
  }, [session, reject])

  const cancel = useCallback((): boolean => {
    if (dragRef.current === null) return false
    onDragEnd(false)
    return true
  }, [onDragEnd])

  const middles = session === null
    ? []
    : selection.flatMap(id => {
        const circle = circleOf(session, id)
        return circle !== null && sheetOfView(session.doc(), circle.parent) === sheetId ? [circle] : []
      })

  const handlers = useMemo(
    () => ({ onDragStart, onDragMove, onDragEnd, cancel }),
    [onDragStart, onDragMove, onDragEnd, cancel],
  )
  return { ...handlers, middles }
}
