// The Local Cut tool: draw a border around an area of a view, point by point
// or as a rectangle, then click what sets how deep to cut. Nothing enters the
// document or reaches the kernel before that last click. A local cut's Depth
// chip arms the last step alone, for the cut whose card is open. The page owns
// selection, the edit card and the canvas wiring.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Anchor, CutBoundary } from '@/types/generated/drawing'
import type { DrawingCutBorder, DrawingSnapOptions } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingSheetDrag } from '@/drawing/sheetDrag'
import type { DrawingSectionOverlay } from '@/drawing/sectionPlacement'
import { bareRef, featureById, takesCut } from '@/drawing/viewModel'
import { isEditableTarget } from '@/hooks/commandRegistry'
import { modalOwnsEscape } from '@/utils/core/modalEscape'
import { SECTION_VIEW_NOT_DRAWN, SECTION_WRONG_VIEW } from './useSectionTool'

export const LOCAL_CUT_BORDER_PROMPT = 'Click around the area to cut open, or drag a rectangle'
export const LOCAL_CUT_CLOSE_PROMPT = 'Click the first point or press Enter to close the border'
export const LOCAL_CUT_DEPTH_PROMPT = 'Click how deep to cut: a hole, a cylinder, an edge or a corner'
export const LOCAL_CUT_DEPTH_REJECT = 'Click a hole, a cylinder, an edge or a corner in the view.'
export const LOCAL_CUT_NO_VIEW_REJECT = 'Drag the rectangle over a view.'
export const LOCAL_CUT_NOTHING_DRAWN = 'This sheet has no drawn view to cut open.'

/** How near a click has to be to a border point, in screen pixels, to mean it. */
const POINT_REACH_PX = 8
const MIN_POINTS = 3

type Point = [number, number]
type ToolStep = 'idle' | 'border' | 'depth'

export interface LocalCutToolOptions {
  session: DrawingSession | null
  sheetId: string | null
  // The feature whose card is shown; a depth asked for from it dies with it.
  editingId: string | null
  viewUnder: (pick: string | null, at: Point) => string | null
  seedAnchors: (view: string, anchor: Anchor) => void
  beginEdit: (id: string) => void
  reject: (message: string) => void
}

export interface LocalCutTool {
  armed: boolean
  prompt: string | null
  overlay: DrawingSectionOverlay | null
  // The element under the pointer, when a click would take its depth.
  hovered: string | null
  // The view whose hidden lines can be clicked now, so the page shows them.
  revealed: string | null
  // The cut whose Depth chip armed the tool.
  depthOf: string | null
  // The rectangle drag, taken only while no border point is placed.
  sheetDrag: DrawingSheetDrag | null
  start(): void
  toggleDepth(cutId: string): void
  cancel(): boolean
  // One step back: from the depth to the border, then point by point.
  escape(): boolean
  onAnchorHover(pick: string | null, at?: Point, options?: DrawingSnapOptions): void
  onAnchorPick(pick: string | null, at: Point, options: DrawingSnapOptions): void
}

/** What a border being drawn shows: the line, its points, and red while it
 *  cannot be closed as it lies. */
function overlayOf(border: DrawingCutBorder | null, marks: Point[]): DrawingSectionOverlay | null {
  if (border === null) return marks.length === 0 ? null : { marks }
  return { lineSvg: border.svg, marks, ...(border.problem !== undefined && { tone: 'refused' as const }) }
}

function near(a: Point, b: Point | undefined, mmPerPx: number): boolean {
  return b !== undefined && Math.hypot(a[0] - b[0], a[1] - b[1]) <= POINT_REACH_PX * mmPerPx
}

export function useLocalCutTool(options: LocalCutToolOptions): LocalCutTool {
  const { session, sheetId, editingId, viewUnder, seedAnchors, beginEdit, reject } = options
  const [step, setStep] = useState<ToolStep>('idle')
  const [view, setView] = useState<string | null>(null)
  const [points, setPoints] = useState<Point[]>([])
  const [boundary, setBoundary] = useState<CutBoundary | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const [overlay, setOverlay] = useState<DrawingSectionOverlay | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  // The ref answers pointer events that arrive before the next render.
  const state = useRef({
    step: 'idle' as ToolStep,
    view: null as string | null,
    // The border in sheet millimetres: its points while it is drawn, then the
    // closed line.
    points: [] as Point[],
    boundary: null as CutBoundary | null,
    target: null as string | null,
  })
  const rectRef = useRef<{ from: Point; to: Point; pick: string | null; border: DrawingCutBorder | null } | null>(null)

  const update = useCallback((next: Partial<typeof state.current>) => {
    Object.assign(state.current, next)
    const now = state.current
    setStep(now.step)
    setView(now.view)
    setPoints(now.points)
    setBoundary(now.boundary)
    setTarget(now.target)
    setHovered(null)
  }, [])

  const reset = useCallback(() => {
    rectRef.current = null
    update({ step: 'idle', view: null, points: [], boundary: null, target: null })
    setOverlay(null)
  }, [update])

  const toBorder = useCallback(() => {
    reset()
    update({ step: 'border' })
  }, [reset, update])

  const start = useCallback(() => {
    if (session) toBorder()
  }, [session, toBorder])

  const cancel = useCallback((): boolean => {
    const wasActive = state.current.step !== 'idle'
    reset()
    return wasActive
  }, [reset])

  const toggleDepth = useCallback((cutId: string) => {
    if (!session) return
    if (state.current.target === cutId) {
      reset()
      return
    }
    const feature = featureById(session.doc(), cutId)
    if (feature?.kind !== 'local_cut') return
    reset()
    update({ step: 'depth', view: bareRef(feature.local_cut.view), target: cutId })
    const border = session.handle.localCutBorderOf(cutId)
    setOverlay(border === null ? null : { lineSvg: border.svg })
  }, [session, reset, update])

  // Every click belongs to one sheet, and a chip's step to its open card.
  const [sheet, setSheet] = useState(sheetId)
  const lost = sheet !== sheetId || (target !== null && target !== editingId)
  if (sheet !== sheetId) setSheet(sheetId)
  if (lost && step !== 'idle') {
    setStep('idle')
    setView(null)
    setPoints([])
    setBoundary(null)
    setTarget(null)
    setOverlay(null)
    setHovered(null)
  }
  useEffect(() => {
    state.current = { step, view, points, boundary, target }
    if (step === 'idle') rectRef.current = null
  }, [step, view, points, boundary, target])

  // The open line, with the pointer as its provisional last point.
  const showOpen = useCallback((pointer: Point | null, mmPerPx: number) => {
    const { view: on, points: placed } = state.current
    if (!session || on === null) {
      setOverlay(null)
      return
    }
    const closing = pointer !== null && placed.length >= MIN_POINTS && near(pointer, placed[0], mmPerPx)
    const line = pointer === null || closing || near(pointer, placed.at(-1), mmPerPx)
      ? placed
      : [...placed, pointer]
    const shown = overlayOf(session.handle.localCutBorder(on, { points: line }), placed)
    // Two points enclose nothing yet, which is no mistake.
    setOverlay(shown !== null && line.length < MIN_POINTS ? { ...shown, tone: undefined } : shown)
  }, [session])

  const escape = useCallback((): boolean => {
    const now = state.current
    if (now.step === 'idle') return false
    if (rectRef.current !== null) {
      rectRef.current = null
      update({ view: null })
      setOverlay(null)
      return true
    }
    if (now.step === 'depth' && now.target === null) {
      update({ step: 'border', boundary: null, ...(now.points.length === 0 && { view: null }) })
      showOpen(null, 0)
      return true
    }
    if (now.step === 'depth' || now.points.length === 0) {
      reset()
      return true
    }
    const left = now.points.slice(0, -1)
    update({ points: left, ...(left.length === 0 && { view: null }) })
    showOpen(null, 0)
    return true
  }, [update, reset, showOpen])

  // The view a border started there is drawn in, or null after saying why.
  const cutView = useCallback((pick: string | null, at: Point): string | null => {
    if (!session) return null
    const under = viewUnder(pick, at)
    if (under === null) {
      // A border around a part often starts beside its view.
      const nearest = sheetId === null ? null : session.handle.localCutView(sheetId, at, at)
      if (nearest === null) reject(LOCAL_CUT_NOTHING_DRAWN)
      return nearest?.view ?? null
    }
    if (!takesCut(session.doc(), under)) {
      reject(SECTION_WRONG_VIEW)
      return null
    }
    if (session.handle.localCutBorder(under, { points: [at] }) === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return null
    }
    return under
  }, [session, sheetId, viewUnder, reject])

  const close = useCallback((on: string, drawn: CutBoundary) => {
    const border = session?.handle.localCutBorder(on, drawn) ?? null
    if (border === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return
    }
    if (border.problem !== undefined) {
      reject(border.problem)
      return
    }
    update({ step: 'depth', view: on, boundary: border.sheet })
    setOverlay({ lineSvg: border.svg })
  }, [session, reject, update])

  const closePoints = useCallback(() => {
    const { view: on, points: placed } = state.current
    if (on !== null && placed.length >= MIN_POINTS) close(on, { points: placed })
  }, [close])

  // Enter closes the border. It is no key binding of its own: outside this step
  // Enter belongs to whatever button or row has the focus.
  const closable = step === 'border' && points.length >= MIN_POINTS
  useEffect(() => {
    if (!closable) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || isEditableTarget(event) || modalOwnsEscape()) return
      event.preventDefault()
      closePoints()
    }
    // Before the focused button, which is often the tool's own, takes the key.
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [closable, closePoints])

  const depthAt = useCallback((pick: string | null, at: Point) => {
    const on = state.current.view
    if (!session || pick === null || on === null) return null
    return session.handle.localCutDepth(on, pick, at[0], at[1])
  }, [session])

  const onAnchorHover = useCallback((pick: string | null, at?: Point, snap?: DrawingSnapOptions) => {
    const now = state.current
    if (now.step === 'border') showOpen(at ?? null, snap?.mmPerPx ?? 0)
    else if (now.step === 'depth') setHovered(at !== undefined && (depthAt(pick, at)?.type ?? 'none') !== 'none' ? pick : null)
  }, [showOpen, depthAt])

  const pickPoint = useCallback((pick: string | null, at: Point, mmPerPx: number) => {
    const { view: on, points: placed } = state.current
    if (on === null) {
      const under = cutView(pick, at)
      if (under === null) return
      update({ view: under, points: [at] })
    } else if (placed.length >= MIN_POINTS && near(at, placed[0], mmPerPx)) {
      closePoints()
      return
    } else if (placed.some(point => near(at, point, mmPerPx))) {
      // The second half of a double-click, or a border closed too early.
      return
    } else {
      update({ points: [...placed, at] })
    }
    showOpen(null, 0)
  }, [cutView, update, closePoints, showOpen])

  const pickDepth = useCallback((pick: string | null, at: Point) => {
    const { view: on, boundary: closed, target: cut } = state.current
    if (!session || pick === null || on === null) return
    const depth = depthAt(pick, at)
    if (depth === null || depth.type === 'none') {
      reject(depth?.problem ?? LOCAL_CUT_DEPTH_REJECT)
      return
    }
    // The border is read again: the view may have moved on the sheet since.
    const stored = closed === null ? undefined : session.handle.localCutBorder(on, closed)?.boundary
    if (cut === null && stored === undefined) return
    reset()
    // The anchor comes from the picture on screen, so the cut can be asked for
    // at once instead of waiting for the kernel to find it again.
    if (depth.type === 'through') seedAnchors(on, depth.anchor)
    const result = session.execute(cut === null
      ? { type: 'add_local_cut', view: `@${on}`, boundary: stored, depth }
      : { type: 'set_local_cut_field', target: `@${cut}`, field: 'depth', value: depth })
    if (!result.ok) {
      reject(result.message)
      return
    }
    const id = result.createdIds[0]
    if (cut === null && id !== undefined) beginEdit(id)
  }, [session, depthAt, reset, seedAnchors, beginEdit, reject])

  const onAnchorPick = useCallback((pick: string | null, at: Point, snap: DrawingSnapOptions) => {
    if (state.current.step === 'border') pickPoint(pick, at, snap.mmPerPx)
    else if (state.current.step === 'depth') pickDepth(pick, at)
  }, [pickPoint, pickDepth])

  const sheetDrag = useMemo<DrawingSheetDrag | null>(() => {
    if (step !== 'border' || points.length > 0) return null
    return {
      takes: () => true,
      onStart: (at, pick) => { rectRef.current = { from: at, to: at, pick, border: null } },
      onMove: at => {
        const rect = rectRef.current
        if (!session || sheetId === null || rect === null) return
        rect.to = at
        // Both corners may lie beside the view, so what the rectangle covers
        // says which one is meant.
        const over = session.handle.localCutView(sheetId, rect.from, at)
        const on = over?.touches ? over.view : null
        rect.border = on === null ? null : session.handle.localCutBorder(on, { rect: [rect.from, at] })
        update({ view: rect.border === null ? null : on })
        setOverlay(overlayOf(rect.border, []))
      },
      onEnd: moved => {
        const rect = rectRef.current
        rectRef.current = null
        if (rect === null) return
        const on = state.current.view
        update({ view: null })
        setOverlay(null)
        if (!moved) return
        if (on !== null && rect.border !== null) {
          close(on, rect.border.sheet)
          return
        }
        // A view at one of its corners has a reason of its own.
        const corner = viewUnder(rect.pick, rect.from) !== null ? rect.from : rect.to
        if (cutView(corner === rect.from ? rect.pick : null, corner) !== null) reject(LOCAL_CUT_NO_VIEW_REJECT)
      },
    }
  }, [step, points, session, sheetId, viewUnder, cutView, update, close, reject])

  const prompt = step === 'depth'
    ? LOCAL_CUT_DEPTH_PROMPT
    : step === 'border' ? (closable ? LOCAL_CUT_CLOSE_PROMPT : LOCAL_CUT_BORDER_PROMPT) : null

  return useMemo<LocalCutTool>(() => ({
    armed: step !== 'idle',
    prompt,
    overlay,
    hovered,
    revealed: step === 'depth' ? view : null,
    depthOf: target,
    sheetDrag,
    start,
    toggleDepth,
    cancel,
    escape,
    onAnchorHover,
    onAnchorPick,
  }), [step, prompt, overlay, hovered, view, target, sheetDrag, start, toggleDepth, cancel, escape, onAnchorHover, onAnchorPick])
}
