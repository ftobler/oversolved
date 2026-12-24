// The Section View tool: one click says where to cut, the next where the
// section goes. The cut's direction and viewer side follow from the second
// click, so the user is never asked for either. Nothing enters the document or
// reaches the kernel before it. The page owns selection, the edit card and the
// canvas wiring.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Anchor, DrawingDoc } from '@/types/generated/drawing'
import type { DrawingSectionLineAt, DrawingSnapOptions } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import { sectionPlacement, type DrawingSectionOverlay } from '@/drawing/sectionPlacement'
import { effectiveProjection, featureById } from '@/drawing/viewModel'

export const SECTION_CUT_PROMPT = 'Click where to cut'
export const SECTION_PLACE_PROMPT = 'Click to place the section'
export const SECTION_WRONG_VIEW = 'Cut a base or projected view instead.'
export const SECTION_VIEW_NOT_DRAWN = 'This view is not drawn yet.'

type ToolStep = 'idle' | 'cut' | 'place'

/** What the first click fixed: the view and both lines through the point. */
interface SectionCut {
  view: string
  lines: DrawingSectionLineAt
}

export interface SectionToolOptions {
  session: DrawingSession | null
  sheetId: string | null
  viewUnder: (pick: string | null, at: [number, number]) => string | null
  seedAnchors: (view: string, anchor: Anchor) => void
  beginEdit: (id: string) => void
  reject: (message: string) => void
}

export interface SectionTool {
  armed: boolean
  prompt: string | null
  overlay: DrawingSectionOverlay | null
  start(): void
  cancel(): boolean
  // One step back: from placing to cutting, from cutting out of the tool.
  escape(): boolean
  onAnchorHover(pick: string | null, at?: [number, number], options?: DrawingSnapOptions): void
  onAnchorPick(pick: string | null, at: [number, number], options: DrawingSnapOptions): void
}

const PROMPTS: Record<ToolStep, string | null> = {
  idle: null,
  cut: SECTION_CUT_PROMPT,
  place: SECTION_PLACE_PROMPT,
}

function crossOf(lines: DrawingSectionLineAt): DrawingSectionOverlay {
  const both = [lines.vertical, lines.horizontal]
  return {
    cross: both.map(line => line.segment),
    marks: both.flatMap(line => line.snapped === undefined ? [] : [line.snapped]),
  }
}

/** Whether the drawing can cut this view: a section shows a cut already, and a
 *  detail only repeats its parent. */
function canCut(doc: DrawingDoc, view: string): boolean {
  const kind = featureById(doc, view)?.kind
  return kind === 'base_view' || kind === 'projected_view'
}

export function useSectionTool(options: SectionToolOptions): SectionTool {
  const { session, sheetId, viewUnder, seedAnchors, beginEdit, reject } = options
  const [step, setStepState] = useState<ToolStep>('idle')
  const [overlay, setOverlay] = useState<DrawingSectionOverlay | null>(null)
  // The ref answers pointer events that arrive before the next render.
  const stepRef = useRef<ToolStep>('idle')
  const cutRef = useRef<SectionCut | null>(null)

  const setStep = useCallback((next: ToolStep) => {
    stepRef.current = next
    setStepState(next)
    if (next !== 'place') {
      cutRef.current = null
      setOverlay(null)
    }
  }, [])

  const start = useCallback(() => {
    if (session) setStep('cut')
  }, [session, setStep])

  const cancel = useCallback((): boolean => {
    const wasActive = stepRef.current !== 'idle'
    setStep('idle')
    return wasActive
  }, [setStep])

  const escape = useCallback((): boolean => {
    if (stepRef.current === 'idle') return false
    setStep(stepRef.current === 'place' ? 'cut' : 'idle')
    return true
  }, [setStep])

  // Both clicks belong to one sheet: on another one the cut view is not shown.
  const [sheet, setSheet] = useState(sheetId)
  if (sheet !== sheetId) {
    setSheet(sheetId)
    setStepState('idle')
    setOverlay(null)
  }
  useEffect(() => {
    stepRef.current = step
    if (step !== 'place') cutRef.current = null
  }, [step])

  // The section the pointer would place now, or null inside the cut view.
  const placed = useCallback((at: [number, number]) => {
    const cut = cutRef.current
    if (!session || cut === null) return null
    const place = sectionPlacement(cut.lines.picture, effectiveProjection(session.doc()), at)
    return place === null ? null : { ...place, view: cut.view, option: cut.lines[place.orientation] }
  }, [session])

  const showPlacement = useCallback((at: [number, number]) => {
    const cut = cutRef.current
    if (!session || cut === null) return
    const place = placed(at)
    if (place === null) {
      setOverlay(crossOf(cut.lines))
      return
    }
    setOverlay({
      lineSvg: session.handle.sectionLinePreview(
        place.view, null, place.orientation, place.option.coordinate, place.from,
      ),
      marks: place.option.snapped === undefined ? [] : [place.option.snapped],
      frame: place.frame,
    })
  }, [session, placed])

  const onAnchorHover = useCallback((
    pick: string | null,
    at?: [number, number],
    snap: DrawingSnapOptions = { alt: false, mmPerPx: 0 },
  ) => {
    if (!session || at === undefined) {
      if (stepRef.current === 'cut') setOverlay(null)
      return
    }
    if (stepRef.current === 'place') {
      showPlacement(at)
      return
    }
    if (stepRef.current !== 'cut') return
    const view = viewUnder(pick, at)
    const lines = view !== null && canCut(session.doc(), view)
      ? session.handle.sectionLineAt(view, at[0], at[1], snap)
      : null
    setOverlay(lines === null ? null : crossOf(lines))
  }, [session, viewUnder, showPlacement])

  const pickCut = useCallback((pick: string | null, at: [number, number], snap: DrawingSnapOptions) => {
    if (!session) return
    const view = viewUnder(pick, at)
    // Empty paper is a miss, not a mistake: the tool keeps waiting.
    if (view === null) return
    if (!canCut(session.doc(), view)) {
      reject(SECTION_WRONG_VIEW)
      return
    }
    const lines = session.handle.sectionLineAt(view, at[0], at[1], snap)
    if (lines === null) {
      reject(SECTION_VIEW_NOT_DRAWN)
      return
    }
    cutRef.current = { view, lines }
    setStep('place')
    setOverlay(crossOf(lines))
  }, [session, viewUnder, reject, setStep])

  const place = useCallback((at: [number, number]) => {
    const target = placed(at)
    if (!session || target === null) return
    const { line } = target.option
    setStep('idle')
    // The anchor comes from the picture on screen, so the cut can be asked for
    // at once instead of waiting for the kernel to find it again.
    if (line.type === 'through') seedAnchors(target.view, line.anchor)
    const result = session.execute({
      type: 'add_section_view',
      parent: `@${target.view}`,
      line,
      from: target.from,
      offset: target.offset,
    })
    if (!result.ok) {
      reject(result.message)
      return
    }
    const id = result.createdIds[0]
    if (id !== undefined) beginEdit(id)
  }, [session, placed, seedAnchors, beginEdit, reject, setStep])

  const onAnchorPick = useCallback((pick: string | null, at: [number, number], snap: DrawingSnapOptions) => {
    if (stepRef.current === 'cut') pickCut(pick, at, snap)
    else if (stepRef.current === 'place') place(at)
  }, [pickCut, place])

  return useMemo<SectionTool>(() => ({
    armed: step !== 'idle',
    prompt: PROMPTS[step],
    overlay,
    start,
    cancel,
    escape,
    onAnchorHover,
    onAnchorPick,
  }), [step, overlay, start, cancel, escape, onAnchorHover, onAnchorPick])
}
