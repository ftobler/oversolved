// Dragging one label at an end of a section's cut line; the line stays. The
// label's place is stored in the frame of its end and the arrows, so it follows
// the line, a shortened end and a direction switch. One preview transaction per
// drag, so a drag is one undo entry. The page owns selection, the edit card and
// the canvas wiring.

import { useCallback, useMemo, useRef } from 'react'
import type { Side } from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import { featureById } from '@/drawing/viewModel'

type LineEnd = 'start' | 'end'

export interface SectionLabelDragOptions {
  session: DrawingSession | null
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface SectionLabelDrag {
  onDragStart(sectionId: string, end: LineEnd): void
  // `to` is the sheet point the label's text is centred on.
  onDragMove(to: [number, number]): void
  onDragEnd(moved: boolean): void
}

interface Drag {
  txn: string
  section: string
  end: LineEnd
  // The tip of the dragged end, and the label's frame there.
  tip: [number, number]
  out: [number, number]
  ahead: [number, number]
  lineLabels: { start?: { out: number; ahead: number }; end?: { out: number; ahead: number } } | undefined
}

const SIDE_VECTOR: Record<Side, [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  above: [0, 1],
  below: [0, -1],
}

export function useSectionLabelDrag(options: SectionLabelDragOptions): SectionLabelDrag {
  const { session, closeEdit, select, reject } = options
  const dragRef = useRef<Drag | null>(null)

  const onDragStart = useCallback((sectionId: string, end: LineEnd) => {
    if (!session) return
    closeEdit(true)
    const feature = featureById(session.doc(), sectionId)
    if (feature?.kind !== 'section_view') return
    const grips = session.handle.sectionGrips(sectionId)
    if (grips === null) return
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The label could not be moved.' : started.message)
      return
    }
    const { from, line, line_labels: lineLabels } = feature.section_view
    const [sx, sy] = SIDE_VECTOR[from]
    const ahead: [number, number] = [-sx, -sy]
    const along: [number, number] = line.orientation === 'vertical' ? [0, 1] : [1, 0]
    const out: [number, number] = end === 'start' ? [-along[0], -along[1]] : along
    const tip = grips[end === 'start' ? 0 : 1]
    dragRef.current = {
      txn: started.id,
      section: sectionId,
      end,
      tip: [tip[0], tip[1]],
      out,
      ahead,
      lineLabels,
    }
    select(sectionId)
  }, [session, closeEdit, select, reject])

  const onDragMove = useCallback((to: [number, number]) => {
    const drag = dragRef.current
    if (!session || drag === null) return
    const [dx, dy] = [to[0] - drag.tip[0], to[1] - drag.tip[1]]
    const place = {
      out: dx * drag.out[0] + dy * drag.out[1],
      ahead: dx * drag.ahead[0] + dy * drag.ahead[1],
    }
    const lineLabels = { ...(drag.lineLabels ?? {}), [drag.end]: place }
    session.preview({
      type: 'set_section_field',
      target: `@${drag.section}`,
      field: 'line_labels',
      value: { line_labels: lineLabels },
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
    const result = session.commitPreview(drag.txn, 'move section label')
    if (!result.ok) reject(result.message)
  }, [session, reject])

  return useMemo<SectionLabelDrag>(
    () => ({ onDragStart, onDragMove, onDragEnd }),
    [onDragStart, onDragMove, onDragEnd],
  )
}
