// Dragging a section's cut line across its parent, and the two ends of the
// selected section's line along it. While a drag runs only the line moves, drawn
// by the engine without touching the document; the release stores it as one undo
// entry and the section is cut again then. The page owns selection, the edit
// card and the canvas wiring.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Anchor, LineOrientation, SectionEnds, SectionLine, Side } from '@/types/generated/drawing'
import type { DrawingSectionEndDrag, DrawingSnapOptions } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingSheetDrag } from '@/drawing/sheetDrag'
import type { DrawingSectionOverlay } from '@/drawing/sectionPlacement'
import { GRAB_REACH_PX } from '@/components/drawing/grab'
import { bareRef, featureById } from '@/drawing/viewModel'
import { SECTION_VIEW_NOT_DRAWN } from './useSectionTool'

type LineEnd = keyof SectionEnds

export interface SectionLineDragOptions {
  session: DrawingSession | null
  // The selected section whose ends can be dragged, or null while a tool owns
  // the clicks.
  sectionId: string | null
  // Changes whenever the engine's picture does, so the ends are read again.
  revision: unknown
  seedAnchors: (view: string, anchor: Anchor) => void
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface SectionLineDrag {
  overlay: DrawingSectionOverlay | null
  // The ends of the selected section's line.
  sheetDrag: DrawingSheetDrag | null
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

interface EndDrag {
  section: string
  which: LineEnd
  // From the pointer to the end.
  grab: [number, number]
  now: DrawingSectionEndDrag | null
}

/** Where a line of this orientation reads the pointer: a vertical one by x. */
function acrossAxis(orientation: LineOrientation): 0 | 1 {
  return orientation === 'vertical' ? 0 : 1
}

export function useSectionLineDrag(options: SectionLineDragOptions): SectionLineDrag {
  const { session, sectionId, revision, seedAnchors, closeEdit, select, reject } = options
  const [lineOverlay, setLineOverlay] = useState<DrawingSectionOverlay | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const [draggedEnd, setDraggedEnd] = useState<{ drag: DrawingSectionEndDrag; which: LineEnd } | null>(null)
  const endRef = useRef<EndDrag | null>(null)

  // A deleted section, another selection or a tool takes the ends away while the
  // pointer is still down. The drag ends there and stores nothing.
  const [shownSection, setShownSection] = useState(sectionId)
  if (shownSection !== sectionId) {
    setShownSection(sectionId)
    setDraggedEnd(null)
  }
  useEffect(() => () => { endRef.current = null }, [sectionId])

  const cancel = useCallback((): boolean => {
    const wasActive = dragRef.current !== null || endRef.current !== null
    dragRef.current = null
    endRef.current = null
    setLineOverlay(null)
    setDraggedEnd(null)
    return wasActive
  }, [])

  const onDragStart = useCallback((draggedId: string, at: [number, number]) => {
    if (!session) return
    closeEdit(true)
    const feature = featureById(session.doc(), draggedId)
    const on = session.handle.pickInfo(`cl:${draggedId}`)?.at
    if (feature?.kind !== 'section_view' || on === undefined) return
    const { parent, line, from } = feature.section_view
    const axis = acrossAxis(line.orientation)
    dragRef.current = {
      section: draggedId,
      parent: bareRef(parent),
      orientation: line.orientation,
      from,
      grab: on[axis] - at[axis],
      line: null,
    }
    select(draggedId)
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
    setLineOverlay({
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

  // ─── The ends ───

  const grips = useMemo(
    () => session === null || sectionId === null ? null : session.handle.sectionGrips(sectionId),
    // `revision` stands for the engine state the call reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, sectionId, revision],
  )

  const storeEnds = useCallback((section: string, ends: SectionEnds | null) => {
    const result = session?.execute({
      type: 'set_section_field', target: `@${section}`, field: 'ends', value: ends === null ? null : { ends },
    })
    if (result && !result.ok) reject(result.message)
  }, [session, reject])

  const onEndRelease = useCallback((moved: boolean) => {
    const drag = endRef.current
    cancel()
    if (drag === null || !moved) return
    if (drag.now === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return
    }
    if (drag.now.problem !== undefined) {
      reject(drag.now.problem)
      return
    }
    storeEnds(drag.section, drag.now.ends ?? null)
  }, [cancel, reject, storeEnds])

  const sheetDrag = useMemo<DrawingSheetDrag | null>(() => {
    if (session === null || sectionId === null || grips === null) return null
    const held = (at: [number, number], mmPerPx: number): LineEnd | null => {
      const [first, second] = grips
      const length = Math.hypot(second[0] - first[0], second[1] - first[1])
      const reach = Math.min(GRAB_REACH_PX * mmPerPx, length / 3)
      const [start, end] = grips.map(([x, y]) => Math.hypot(at[0] - x, at[1] - y))
      if (Math.min(start, end) > reach) return null
      return start < end ? 'start' : 'end'
    }
    return {
      takes: (at, { mmPerPx }) => held(at, mmPerPx) !== null,
      onStart: (at, _pick, { mmPerPx }) => {
        const which = held(at, mmPerPx)
        if (which === null) return
        const [x, y] = grips[which === 'start' ? 0 : 1]
        endRef.current = { section: sectionId, which, grab: [x - at[0], y - at[1]], now: null }
      },
      onMove: (at, snap) => {
        const drag = endRef.current
        if (drag === null) return
        drag.now = session.handle.sectionEndDrag(
          drag.section, drag.which, at[0] + drag.grab[0], at[1] + drag.grab[1], snap,
        )
        setDraggedEnd(drag.now === null ? null : { drag: drag.now, which: drag.which })
      },
      onEnd: onEndRelease,
      onDoubleClick: (at, { mmPerPx }) => {
        const which = held(at, mmPerPx)
        const feature = featureById(session.doc(), sectionId)
        if (which === null || feature?.kind !== 'section_view') return false
        const { [which]: stored, ...rest } = feature.section_view.ends ?? {}
        // A side that is complete already leaves the click to the line.
        if (stored === undefined) return false
        storeEnds(sectionId, Object.keys(rest).length === 0 ? null : rest)
        return true
      },
    }
  }, [session, sectionId, grips, onEndRelease, storeEnds])

  const endOverlay = useMemo<DrawingSectionOverlay | null>(() => {
    if (draggedEnd !== null && sectionId !== null) {
      const { drag, which } = draggedEnd
      return {
        lineSvg: drag.svg,
        grips: [drag.grips[which === 'start' ? 0 : 1]],
        marks: drag.snapped === undefined ? [] : [drag.snapped],
        replaces: sectionId,
        tone: drag.problem === undefined ? 'picked' : 'refused',
      }
    }
    return grips === null ? null : { grips: [...grips], marks: [], tone: 'picked' }
  }, [draggedEnd, grips, sectionId])

  const overlay = lineOverlay ?? endOverlay
  return useMemo<SectionLineDrag>(
    () => ({ overlay, sheetDrag, onDragStart, onDragMove, onDragEnd, cancel }),
    [overlay, sheetDrag, onDragStart, onDragMove, onDragEnd, cancel],
  )
}
