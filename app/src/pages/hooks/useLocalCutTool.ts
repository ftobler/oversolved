// The Local Cut tool: draw a straight-cornered border around an area of a view,
// corner by corner. A corner clicked again or Enter closes it and makes the cut
// at once, half way through the part, then opens its card with the Depth field
// ready to type over. The page owns selection, the edit card and the canvas
// wiring.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DrawingCutBorder, DrawingSnapOptions } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingSectionOverlay } from '@/drawing/sectionPlacement'
import { takesCut } from '@/drawing/viewModel'
import { isEditableTarget } from '@/hooks/commandRegistry'
import { modalOwnsEscape } from '@/utils/core/modalEscape'
import { SECTION_VIEW_NOT_DRAWN, SECTION_WRONG_VIEW } from './useSectionTool'

export const LOCAL_CUT_BORDER_PROMPT = 'Click the corners of the area to cut open'
export const LOCAL_CUT_CLOSE_PROMPT = 'Click the first corner or press Enter to close the border'
export const LOCAL_CUT_NO_THICKNESS = 'The view has no measured thickness yet.'
export const LOCAL_CUT_NOTHING_DRAWN = 'This sheet has no drawn view to cut open.'

/** How near a click has to be to a border point, in screen pixels, to mean it. */
const POINT_REACH_PX = 8
const MIN_POINTS = 3

type Point = [number, number]

export interface LocalCutToolOptions {
  session: DrawingSession | null
  sheetId: string | null
  viewUnder: (pick: string | null, at: Point) => string | null
  beginEdit: (id: string, options?: { selectText?: boolean; focusField?: string }) => void
  reject: (message: string) => void
}

export interface LocalCutTool {
  armed: boolean
  prompt: string | null
  overlay: DrawingSectionOverlay | null
  start(): void
  cancel(): boolean
  // One step back: point by point.
  escape(): boolean
  onAnchorHover(pick: string | null, at?: Point, options?: DrawingSnapOptions): void
  onAnchorPick(pick: string | null, at: Point, options: DrawingSnapOptions): void
}

/** What a border being drawn shows: the line, its points, and red while it
 *  cannot be closed as it lies. */
function overlayOf(border: DrawingCutBorder | null, marks: Point[]): DrawingSectionOverlay | null {
  if (border === null) return marks.length === 0 ? null : { marks }
  return {
    lineSvg: border.svg,
    marks,
    cutBorder: true,
    ...(border.problem !== undefined && { tone: 'refused' as const }),
  }
}

function near(a: Point, b: Point | undefined, mmPerPx: number): boolean {
  return b !== undefined && Math.hypot(a[0] - b[0], a[1] - b[1]) <= POINT_REACH_PX * mmPerPx
}

/** Half the thickness in the drawing's unit, rounded to a plain number. Fixed
 *  unit decimals are kept when they stay within a tenth of a percent; a thin
 *  value keeps four significant digits instead so its default is not distorted. */
export function halfThickness(thickness: number, unit: 'mm' | 'inch' | undefined): number {
  const half = thickness / 2
  const decimals = unit === 'inch' ? 3 : 2
  const fixed = Number(half.toFixed(decimals))
  if (fixed > 0 && Math.abs(fixed - half) <= half * 0.001) return fixed
  return Number(half.toPrecision(4))
}

export function useLocalCutTool(options: LocalCutToolOptions): LocalCutTool {
  const { session, sheetId, viewUnder, beginEdit, reject } = options
  const [step, setStep] = useState<'idle' | 'border'>('idle')
  const [view, setView] = useState<string | null>(null)
  const [points, setPoints] = useState<Point[]>([])
  const [overlay, setOverlay] = useState<DrawingSectionOverlay | null>(null)
  // The ref answers pointer events that arrive before the next render.
  const state = useRef({
    step: 'idle' as 'idle' | 'border',
    view: null as string | null,
    points: [] as Point[],
  })

  const update = useCallback((next: Partial<typeof state.current>) => {
    Object.assign(state.current, next)
    const now = state.current
    setStep(now.step)
    setView(now.view)
    setPoints(now.points)
  }, [])

  const reset = useCallback(() => {
    update({ step: 'idle', view: null, points: [] })
    setOverlay(null)
  }, [update])

  const start = useCallback(() => {
    if (!session) return
    reset()
    update({ step: 'border' })
  }, [session, reset, update])

  const cancel = useCallback((): boolean => {
    const wasActive = state.current.step !== 'idle'
    reset()
    return wasActive
  }, [reset])

  // Every click belongs to one sheet.
  const [sheet, setSheet] = useState(sheetId)
  const lost = sheet !== sheetId
  if (sheet !== sheetId) setSheet(sheetId)
  if (lost && step !== 'idle') {
    setStep('idle')
    setView(null)
    setPoints([])
    setOverlay(null)
  }
  useEffect(() => {
    state.current = { step, view, points }
  }, [step, view, points])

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
    const shown = overlayOf(session.handle.localCutBorder(on, line), placed)
    // Fewer than three points enclose nothing yet, which is no mistake.
    setOverlay(shown !== null && line.length < MIN_POINTS ? { ...shown, tone: undefined } : shown)
  }, [session])

  const escape = useCallback((): boolean => {
    const now = state.current
    if (now.step === 'idle') return false
    if (now.points.length === 0) {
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
    if (session.handle.localCutBorder(under, [at]) === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return null
    }
    return under
  }, [session, sheetId, viewUnder, reject])

  const close = useCallback((on: string, drawn: Point[]) => {
    if (!session) return
    const border = session.handle.localCutBorder(on, drawn)
    if (border === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return
    }
    if (border.problem !== undefined) {
      reject(border.problem)
      return
    }
    const thickness = session.handle.localCutThickness(on)
    const scale = session.handle.localCutUnitScale(on)
    if (thickness === null || scale === null) {
      reject(LOCAL_CUT_NO_THICKNESS)
      return
    }
    const depth = halfThickness(thickness, session.doc().length_unit)
    if (!(depth > 0)) {
      reject(LOCAL_CUT_NO_THICKNESS)
      return
    }
    const result = session.execute({
      type: 'add_local_cut',
      view: `@${on}`,
      boundary: border.boundary,
      depth: depth * scale,
    })
    if (!result.ok) {
      reject(result.message)
      return
    }
    reset()
    const id = result.createdIds[0]
    if (id !== undefined) beginEdit(id, { focusField: 'depth' })
  }, [session, reject, reset, beginEdit])

  const closePoints = useCallback(() => {
    const { view: on, points: placed } = state.current
    if (on !== null && placed.length >= MIN_POINTS) close(on, placed)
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

  const onAnchorHover = useCallback((_pick: string | null, at?: Point, snap?: DrawingSnapOptions) => {
    if (state.current.step === 'border') showOpen(at ?? null, snap?.mmPerPx ?? 0)
  }, [showOpen])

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
      // The second half of a double-click, or a corner clicked twice.
      return
    } else {
      update({ points: [...placed, at] })
    }
    showOpen(null, 0)
  }, [cutView, update, closePoints, showOpen])

  const onAnchorPick = useCallback((pick: string | null, at: Point, snap: DrawingSnapOptions) => {
    if (state.current.step === 'border') pickPoint(pick, at, snap.mmPerPx)
  }, [pickPoint])

  const prompt = step === 'border'
    ? (closable ? LOCAL_CUT_CLOSE_PROMPT : LOCAL_CUT_BORDER_PROMPT)
    : null

  return useMemo<LocalCutTool>(() => ({
    armed: step !== 'idle',
    prompt,
    overlay,
    start,
    cancel,
    escape,
    onAnchorHover,
    onAnchorPick,
  }), [step, prompt, overlay, start, cancel, escape, onAnchorHover, onAnchorPick])
}
