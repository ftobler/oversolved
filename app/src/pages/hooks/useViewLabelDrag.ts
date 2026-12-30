// Dragging the title of a base, section or detail view, its name or label with
// the scale, on the sheet. One preview transaction per drag, so a drag is one
// undo entry. The page owns selection, the edit card and the canvas wiring.

import { useCallback, useMemo, useRef } from 'react'
import type { DrawingSession } from '@/drawing/session'

export interface ViewLabelDragOptions {
  session: DrawingSession | null
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface ViewLabelDrag {
  onDragStart(viewId: string): void
  // `to` is the sheet point the label's text is centred on.
  onDragMove(to: [number, number]): void
  onDragEnd(moved: boolean): void
}

export function useViewLabelDrag(options: ViewLabelDragOptions): ViewLabelDrag {
  const { session, closeEdit, select, reject } = options
  const dragRef = useRef<{ txn: string; viewId: string } | null>(null)

  const onDragStart = useCallback((viewId: string) => {
    if (!session) return
    closeEdit(true)
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The label could not be moved.' : started.message)
      return
    }
    dragRef.current = { txn: started.id, viewId }
    select(viewId)
  }, [session, closeEdit, select, reject])

  const onDragMove = useCallback((to: [number, number]) => {
    const drag = dragRef.current
    if (!session || drag === null) return
    session.preview({ type: 'move_view_label', target: `@${drag.viewId}`, to })
  }, [session])

  const onDragEnd = useCallback((moved: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!session || drag === null) return
    if (!moved) {
      session.cancelPreview(drag.txn)
      return
    }
    const result = session.commitPreview(drag.txn, 'move view label')
    if (!result.ok) reject(result.message)
  }, [session, reject])

  return useMemo<ViewLabelDrag>(
    () => ({ onDragStart, onDragMove, onDragEnd }),
    [onDragStart, onDragMove, onDragEnd],
  )
}
