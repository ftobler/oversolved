// A local cut's border on the sheet: the selected cut shows its points, and
// dragging one, or the line between two, reshapes it. While the drag runs only
// the line moves, drawn by the engine without touching the document; the
// release stores it as one change and the view is cut again then. The hints
// here also light the hovered border and draw every untraced cut's dashed
// border.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DrawingBorderGrab, DrawingCutBorder } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingSheetDrag } from '@/drawing/sheetDrag'
import type { DrawingSectionOverlay } from '@/drawing/sectionPlacement'
import { bareRef, featureById, localCutsOf, sheetOfFeature } from '@/drawing/viewModel'

export interface LocalCutBorderOptions {
  session: DrawingSession | null
  // The selected local cut whose border can be dragged, or null while a tool
  // owns the clicks.
  cutId: string | null
  // Changes whenever the engine's picture does, so the border is read again.
  revision: unknown
  reject: (message: string) => void
}

export interface LocalCutBorder {
  overlay: DrawingSectionOverlay | null
  sheetDrag: DrawingSheetDrag | null
}

interface Drag {
  cut: string
  view: string
  from: DrawingCutBorder
  grab: DrawingBorderGrab
  now: DrawingCutBorder | null
}

export function useLocalCutBorder(options: LocalCutBorderOptions): LocalCutBorder {
  const { session, cutId, revision, reject } = options
  const [dragged, setDragged] = useState<DrawingCutBorder | null>(null)
  const dragRef = useRef<Drag | null>(null)

  // A deleted cut, another selection or a tool takes the border away while the
  // pointer is still down. The drag ends there and stores nothing.
  const [shownCut, setShownCut] = useState(cutId)
  if (shownCut !== cutId) {
    setShownCut(cutId)
    setDragged(null)
  }
  useEffect(() => () => { dragRef.current = null }, [cutId])

  const stored = useMemo(
    () => session === null || cutId === null ? null : session.handle.localCutBorderOf(cutId),
    // `revision` stands for the engine state the call reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, cutId, revision],
  )
  const traced = useMemo(
    () => session !== null && cutId !== null && session.handle.pickInfo(`lc:${cutId}`)?.traced === true,
    // `revision` stands for the engine state the call reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, cutId, revision],
  )

  const end = useCallback((moved: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    setDragged(null)
    if (!session || drag === null || drag.now === null || !moved) return
    if (drag.now.problem !== undefined) {
      reject(drag.now.problem)
      return
    }
    const result = session.execute({
      type: 'set_local_cut_field', target: `@${drag.cut}`, field: 'boundary', value: drag.now.boundary,
    })
    if (!result.ok) reject(result.message)
  }, [session, reject])

  const sheetDrag = useMemo<DrawingSheetDrag | null>(() => {
    if (session === null || cutId === null || stored === null) return null
    const grabAt = (at: [number, number], mmPerPx: number) =>
      session.handle.localCutGrab(stored.sheet, at[0], at[1], mmPerPx)
    return {
      takes: (at, { mmPerPx }) => grabAt(at, mmPerPx) !== null,
      onStart: (at, _pick, { mmPerPx }) => {
        const feature = featureById(session.doc(), cutId)
        const grab = grabAt(at, mmPerPx)
        if (feature?.kind !== 'local_cut' || grab === null) return
        dragRef.current = { cut: cutId, view: bareRef(feature.local_cut.view), from: stored, grab, now: null }
      },
      onMove: (at, { mmPerPx }) => {
        const drag = dragRef.current
        if (drag === null) return
        drag.now = session.handle.localCutDrag(
          drag.view,
          drag.from.sheet,
          drag.grab,
          at[0],
          at[1],
          mmPerPx,
        )
        setDragged(drag.now)
      },
      onEnd: end,
    }
  }, [session, cutId, stored, end])

  const border = dragged ?? stored
  const overlay = useMemo<DrawingSectionOverlay | null>(() => border === null ? null : {
    lineSvg: border.svg,
    marks: border.handles,
    tone: border.problem === undefined ? 'picked' : 'refused',
    cutBorder: true,
    dashed: !traced,
  }, [border, traced])

  return useMemo(() => ({ overlay, sheetDrag }), [overlay, sheetDrag])
}

export interface LocalCutBorderHint {
  id: string
  overlay: DrawingSectionOverlay
}

export interface LocalCutHintsOptions {
  session: DrawingSession | null
  sheetId: string | null
  // Changes whenever the engine's picture does, so the borders are read again.
  revision: unknown
  // The cut whose selected border with handles is already drawn, if any.
  selectedCutId: string | null
  hoveredCutId: string | null
}

interface ShownBorder {
  id: string
  svg: string
  traced: boolean
}

/** The borders of the shown local cuts that take no selection: the hovered one
 *  in the hover blue, and every cut with no visible trace dashed and dim. */
export function useLocalCutHints(options: LocalCutHintsOptions): LocalCutBorderHint[] {
  const { session, sheetId, revision, selectedCutId, hoveredCutId } = options
  const borders = useMemo<ShownBorder[]>(() => {
    if (session === null || sheetId === null) return []
    const doc = session.doc()
    return localCutsOf(doc).flatMap(feature => {
      if (feature.visible === false || sheetOfFeature(doc, feature.id) !== sheetId) return []
      const info = session.handle.pickInfo(`lc:${feature.id}`)
      if (info?.kind !== 'local_cut') return []
      const border = session.handle.localCutBorderOf(feature.id)
      if (border === null) return []
      return [{ id: feature.id, svg: border.svg, traced: info.traced === true }]
    })
    // `revision` stands for the engine state the calls read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, sheetId, revision])

  return useMemo(() => borders.flatMap(({ id, svg, traced }): LocalCutBorderHint[] => {
    if (id === selectedCutId) return []
    if (id === hoveredCutId) {
      return [{ id, overlay: { lineSvg: svg, tone: 'hover', cutBorder: true, dashed: !traced } }]
    }
    if (traced) return []
    return [{ id, overlay: { lineSvg: svg, tone: 'dim', cutBorder: true, dashed: true } }]
  }), [borders, selectedCutId, hoveredCutId])
}
