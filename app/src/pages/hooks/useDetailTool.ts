// The Detail View tool: the first click says where, the second how much of the
// part around it, the third where the enlarged picture goes. Before the third
// click the new view hangs at the pointer as a preview: it only repeats lines
// its parent already has, so it needs no projection. The page owns selection,
// the edit card and the canvas wiring.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { DrawingDetailSpot, DrawingSnapOptions } from '@/drawing/engine'
import { isRepeatPress, type PlacedPress } from '@/drawing/repeatPress'
import type { DrawingSession } from '@/drawing/session'
import { featureById } from '@/drawing/viewModel'
import { SECTION_VIEW_NOT_DRAWN } from './useSectionTool'

export const DETAIL_MIDDLE_PROMPT = 'Click the middle of the detail'
export const DETAIL_SIZE_PROMPT = 'Click to set the size'
// The circle lies on another sheet than the one shown.
export const DETAIL_OTHER_SHEET_PROMPT = 'Go back to the sheet with the circle to set its size'
export const DETAIL_PLACE_PROMPT = 'Click to place the detail'
export const DETAIL_WRONG_VIEW = 'Pick a view that is not a detail itself.'

/** The smallest circle a detail is made of, in sheet millimetres. */
export const MIN_DETAIL_RADIUS_MM = 2

/** The model radius to store for one drawn in sheet millimetres. A pointer sets
 *  no more than three digits on purpose, so the card shows no more, and a tiny
 *  circle on a large scale still keeps its three. */
export function storedRadius(sheetMm: number, mmPerUnit: number): number {
  return Number((sheetMm / mmPerUnit).toPrecision(3))
}

type ToolStep = 'idle' | 'middle' | 'size' | 'place'

/** The circle being drawn, in sheet millimetres of the parent's sheet. */
interface ToolCircle {
  view: string
  sheet: string
  at: [number, number]
  radius: number
  spot: DrawingDetailSpot
}

export interface DetailToolOptions {
  session: DrawingSession | null
  sheetId: string | null
  viewUnder: (pick: string | null, at: [number, number]) => string | null
  beginEdit: (id: string) => void
  reject: (message: string) => void
}

export interface DetailTool {
  armed: boolean
  // The new view hangs at the pointer.
  placing: boolean
  prompt: string | null
  // The circle to draw while no document feature draws it yet.
  overlay: { at: [number, number]; radius: number } | null
  start(): void
  cancel(): boolean
  // One step back: from placing to sizing, to the middle, out of the tool.
  escape(): boolean
  onAnchorHover(pick: string | null, at?: [number, number]): void
  onAnchorPick(pick: string | null, at: [number, number], options?: DrawingSnapOptions): void
}

const PROMPTS: Record<ToolStep, string | null> = {
  idle: null,
  middle: DETAIL_MIDDLE_PROMPT,
  size: DETAIL_SIZE_PROMPT,
  place: DETAIL_PLACE_PROMPT,
}

const STEP_BACK: Record<ToolStep, ToolStep> = {
  idle: 'idle',
  middle: 'idle',
  size: 'middle',
  place: 'size',
}

function distance(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

export function useDetailTool(options: DetailToolOptions): DetailTool {
  const { session, sheetId, viewUnder, beginEdit, reject } = options
  const [step, setStepState] = useState<ToolStep>('idle')
  const [circle, setCircleState] = useState<ToolCircle | null>(null)
  const [previewing, setPreviewing] = useState(false)
  // The refs answer pointer events that arrive before the next render.
  const stepRef = useRef<ToolStep>('idle')
  const circleRef = useRef<ToolCircle | null>(null)
  const previewRef = useRef<{ txn: string; id: string; sheet: string } | null>(null)
  // The press that set the size: a double-click's second one is not a place.
  const sizedRef = useRef<PlacedPress | null>(null)

  const setCircle = useCallback((next: ToolCircle | null) => {
    circleRef.current = next
    setCircleState(next)
  }, [])

  const setStep = useCallback((next: ToolStep) => {
    stepRef.current = next
    setStepState(next)
    if (next === 'idle' || next === 'middle') setCircle(null)
  }, [setCircle])

  const clearPreview = useCallback(() => {
    const preview = previewRef.current
    previewRef.current = null
    setPreviewing(false)
    if (preview !== null && session) session.cancelPreview(preview.txn)
  }, [session])

  const start = useCallback(() => {
    if (!session) return
    clearPreview()
    setStep('middle')
  }, [session, clearPreview, setStep])

  const cancel = useCallback((): boolean => {
    const wasActive = stepRef.current !== 'idle'
    clearPreview()
    setStep('idle')
    return wasActive
  }, [clearPreview, setStep])

  const escape = useCallback((): boolean => {
    if (stepRef.current === 'idle') return false
    clearPreview()
    setStep(STEP_BACK[stepRef.current])
    return true
  }, [clearPreview, setStep])

  const pickMiddle = useCallback((pick: string | null, at: [number, number]) => {
    if (!session || sheetId === null) return
    const view = viewUnder(pick, at)
    // Empty paper is a miss, not a mistake: the tool keeps waiting.
    if (view === null) return
    if (featureById(session.doc(), view)?.kind === 'detail_view') {
      reject(DETAIL_WRONG_VIEW)
      return
    }
    const spot = session.handle.detailSpotAt(view, at[0], at[1])
    if (spot === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return
    }
    setCircle({ view, sheet: sheetId, at, radius: 0, spot })
    setStep('size')
  }, [session, sheetId, viewUnder, reject, setCircle, setStep])

  // The circle through the pointer. It lies on its parent's sheet, so on any
  // other one the pointer says nothing about it.
  const resize = useCallback((at: [number, number]): number | null => {
    const current = circleRef.current
    if (current === null || current.sheet !== sheetId) return null
    const radius = distance(current.at, at)
    setCircle({ ...current, radius })
    return radius
  }, [sheetId, setCircle])

  // Hang the new view at the pointer, on whichever sheet is shown.
  const ensurePreview = useCallback((at: [number, number]): { txn: string; id: string } | null => {
    const current = circleRef.current
    if (!session || sheetId === null || current === null) return null
    const existing = previewRef.current
    if (existing !== null) {
      const target = `@${existing.id}`
      if (existing.sheet !== sheetId) {
        const taken = session.preview({ type: 'set_detail_field', target, field: 'sheet', value: { sheet: `@${sheetId}` } })
        if (taken.ok) existing.sheet = sheetId
        else reject(taken.message)
      }
      const moved = session.preview({ type: 'set_detail_field', target, field: 'at', value: { at } })
      if (!moved.ok) reject(moved.message)
      return existing
    }
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The detail could not be placed.' : started.message)
      return null
    }
    const added = session.preview({
      type: 'add_detail_view',
      parent: `@${current.view}`,
      center: current.spot.center,
      radius: storedRadius(current.radius, current.spot.mm_per_unit),
      scale: current.spot.scale,
      sheet: `@${sheetId}`,
      at,
    })
    if (!added.ok || added.createdIds[0] === undefined) {
      session.cancelPreview(started.id)
      reject(added.ok ? 'The detail could not be placed.' : added.message)
      setStep('idle')
      return null
    }
    const preview = { txn: started.id, id: added.createdIds[0], sheet: sheetId }
    previewRef.current = preview
    setPreviewing(true)
    return preview
  }, [session, sheetId, reject, setStep])

  const place = useCallback((at: [number, number]) => {
    if (!session) return
    const preview = ensurePreview(at)
    if (preview === null) {
      cancel()
      return
    }
    previewRef.current = null
    setPreviewing(false)
    const committed = session.commitPreview(preview.txn, 'add detail view')
    setStep('idle')
    if (!committed.ok) {
      reject(committed.message)
      return
    }
    beginEdit(preview.id)
  }, [session, ensurePreview, cancel, setStep, reject, beginEdit])

  const onAnchorHover = useCallback((_pick: string | null, at?: [number, number]) => {
    if (at === undefined) return
    if (stepRef.current === 'size') resize(at)
    else if (stepRef.current === 'place') ensurePreview(at)
  }, [resize, ensurePreview])

  const onAnchorPick = useCallback((pick: string | null, at: [number, number], options?: DrawingSnapOptions) => {
    if (stepRef.current === 'middle') pickMiddle(pick, at)
    else if (stepRef.current === 'place') {
      if (!isRepeatPress(sizedRef.current, at, performance.now(), options?.mmPerPx)) place(at)
    } else if (stepRef.current === 'size') {
      const radius = resize(at)
      if (radius === null || radius < MIN_DETAIL_RADIUS_MM) return
      sizedRef.current = { at, time: performance.now() }
      setStep('place')
    }
  }, [pickMiddle, place, resize, setStep])

  const overlay = useMemo(
    () => circle === null || previewing || circle.sheet !== sheetId || circle.radius === 0
      ? null
      : { at: circle.at, radius: circle.radius },
    [circle, previewing, sheetId],
  )

  const elsewhere = step === 'size' && circle !== null && circle.sheet !== sheetId
  const prompt = elsewhere ? DETAIL_OTHER_SHEET_PROMPT : PROMPTS[step]
  return useMemo<DetailTool>(() => ({
    armed: step !== 'idle',
    placing: step === 'place',
    prompt,
    overlay,
    start,
    cancel,
    escape,
    onAnchorHover,
    onAnchorPick,
  }), [step, prompt, overlay, start, cancel, escape, onAnchorHover, onAnchorPick])
}
