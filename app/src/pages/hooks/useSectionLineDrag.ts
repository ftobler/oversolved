// Dragging a section's cut line across its parent. While it runs only the line
// moves, drawn by the engine without touching the document; the release stores
// it as one undo entry and the section is cut again then. The page owns
// selection, the edit card and the canvas wiring.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor, LineOrientation, SectionLine, Side } from '@/types/generated/drawing'
import type { DrawingSnapOptions } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingSectionOverlay } from '@/drawing/sectionPlacement'
import { bareRef, featureById } from '@/drawing/viewModel'
import { SECTION_VIEW_NOT_DRAWN } from './useSectionTool'

export interface SectionLineDragOptions {
  session: DrawingSession | null
  seedAnchors: (view: string, anchor: Anchor) => void
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface SectionLineDrag {
  overlay: DrawingSectionOverlay | null
  onDragStart(sectionId: string, at: [number, number]): void
  onDragMove(at: [number, number], options: DrawingSnapOptions): void
  onDragEnd(moved: boolean): void
  cancel(): boolean
}

interface Drag {
  section: string
  parent: string
  orientation: LineOrientation
  from: Side
  // From the pointer to the line, across it: the press rarely hits the middle.
  grab: number
  line: SectionLine | null
}

/** Where a line of this orientation reads the pointer: a vertical one by x. */
function acrossAxis(orientation: LineOrientation): 0 | 1 {
  return orientation === 'vertical' ? 0 : 1
}

export function useSectionLineDrag(options: SectionLineDragOptions): SectionLineDrag {
  const { session, seedAnchors, closeEdit, select, reject } = options
  const [overlay, setOverlay] = useState<DrawingSectionOverlay | null>(null)
  const dragRef = useRef<Drag | null>(null)

  const cancel = useCallback((): boolean => {
    const wasActive = dragRef.current !== null
    dragRef.current = null
    setOverlay(null)
    return wasActive
  }, [])

  const onDragStart = useCallback((sectionId: string, at: [number, number]) => {
    if (!session) return
    closeEdit(true)
    const feature = featureById(session.doc(), sectionId)
    const on = session.handle.pickInfo(`cl:${sectionId}`)?.at
    if (feature?.kind !== 'section_view' || on === undefined) return
    const { parent, line, from } = feature.section_view
    const axis = acrossAxis(line.orientation)
    dragRef.current = {
      section: sectionId,
      parent: bareRef(parent),
      orientation: line.orientation,
      from,
      grab: on[axis] - at[axis],
      line: null,
    }
    select(sectionId)
  }, [session, closeEdit, select])

  const onDragMove = useCallback((at: [number, number], snap: DrawingSnapOptions) => {
    const drag = dragRef.current
    if (!session || drag === null) return
    const target: [number, number] = [...at]
    target[acrossAxis(drag.orientation)] += drag.grab
    const lines = session.handle.sectionLineAt(drag.parent, target[0], target[1], snap)
    if (lines === null) return
    const option = lines[drag.orientation]
    drag.line = option.line
    setOverlay({
      lineSvg: session.handle.sectionLinePreview(
        drag.parent, drag.section, drag.orientation, option.coordinate, drag.from,
      ),
      marks: option.snapped === undefined ? [] : [option.snapped],
      replaces: drag.section,
    })
  }, [session])

  const onDragEnd = useCallback((moved: boolean) => {
    const drag = dragRef.current
    cancel()
    if (!session || drag === null || !moved) return
    if (drag.line === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return
    }
    // The anchor comes from the picture on screen, so the new cut is asked for
    // at once.
    if (drag.line.type === 'through') seedAnchors(drag.parent, drag.line.anchor)
    const result = session.execute({
      type: 'set_section_field', target: `@${drag.section}`, field: 'line', value: drag.line,
    })
    if (!result.ok) reject(result.message)
  }, [session, cancel, seedAnchors, reject])

  return useMemo<SectionLineDrag>(
    () => ({ overlay, onDragStart, onDragMove, onDragEnd, cancel }),
    [overlay, onDragStart, onDragMove, onDragEnd, cancel],
  )
}
