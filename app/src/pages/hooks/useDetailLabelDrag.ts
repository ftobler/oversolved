// Dragging the label beside a detail's circle on its parent; the circle stays.
// What is stored is the direction and the gap seen from the circle, which only
// the drawn sheet knows. One preview transaction per drag, so a drag is one undo
// entry. The page owns selection, the edit card and the canvas wiring.

import { useCallback, useMemo, useRef } from 'react'
import type { DrawingSession } from '@/drawing/session'

export interface DetailLabelDragOptions {
  session: DrawingSession | null
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface DetailLabelDrag {
  onDragStart(detailId: string): void
  // `to` is the sheet point the label's text is centred on.
  onDragMove(to: [number, number]): void
  onDragEnd(moved: boolean): void
}

interface Drag {
  txn: string
  detail: string
  // The circle on the sheet, which a drag of its label never changes.
  middle: [number, number]
  radius: number
}

export function useDetailLabelDrag(options: DetailLabelDragOptions): DetailLabelDrag {
  const { session, closeEdit, select, reject } = options
  const dragRef = useRef<Drag | null>(null)

  const onDragStart = useCallback((detailId: string) => {
    if (!session) return
    closeEdit(true)
    const circle = session.handle.pickInfo(`dc:${detailId}`)
    if (circle?.at === undefined || circle.radius === undefined) return
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The label could not be moved.' : started.message)
      return
    }
    dragRef.current = { txn: started.id, detail: detailId, middle: circle.at, radius: circle.radius }
    select(detailId)
  }, [session, closeEdit, select, reject])

  const onDragMove = useCallback((to: [number, number]) => {
    const drag = dragRef.current
    if (!session || drag === null) return
    const [dx, dy] = [to[0] - drag.middle[0], to[1] - drag.middle[1]]
    session.preview({
      type: 'set_detail_field',
      target: `@${drag.detail}`,
      field: 'circle_label',
      value: {
        circle_label: { angle: Math.atan2(dy, dx) * 180 / Math.PI, gap: Math.hypot(dx, dy) - drag.radius },
      },
    })
  }, [session])

  const onDragEnd = useCallback((moved: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!session || drag === null) return
    if (!moved) {
      session.cancelPreview(drag.txn)
      return
    }
    const result = session.commitPreview(drag.txn, 'move detail label')
    if (!result.ok) reject(result.message)
  }, [session, reject])

  return useMemo<DetailLabelDrag>(
    () => ({ onDragStart, onDragMove, onDragEnd }),
    [onDragStart, onDragMove, onDragEnd],
  )
}
