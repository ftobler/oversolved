// The Centre mark tool: an armed mode whose click on a circle or a cylinder
// edge adds one authored centre mark, opens its card and stays armed for the
// next click, which commits that card first. Each click is its own undo entry;
// Escape or another tool ends the mode.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor } from '@/types/generated/drawing'
import type { DrawingAnchorHover, DrawingAnchorResult, DrawingSnapOptions } from '@/drawing/engine'
import { isRepeatPress, type PlacedPress } from '@/drawing/repeatPress'
import type { DrawingSession } from '@/drawing/session'

export const CENTRE_MARK_TOOL_PROMPT = 'Click a circle for a centre mark, or a cylinder edge for a centre line.'
export const CENTRE_MARK_REJECT = 'Click a circle or a cylinder edge.'

export interface CentreMarkToolOptions {
  session: DrawingSession | null
  seedAnchors: (view: string, anchor: Anchor) => void
  editingIdRef: { readonly current: string | null }
  closeEdit: (commit: boolean) => void
  beginEdit: (id: string) => void
  reject: (message: string) => void
}

export interface CentreMarkTool {
  armed: boolean
  active: boolean
  prompt: string | null
  anchorHover: DrawingAnchorHover | null
  start(): void
  cancel(): boolean
  onAnchorHover(pick: string | null, at?: [number, number]): void
  onAnchorPick(pick: string | null, at: [number, number], options?: DrawingSnapOptions): void
}

function centreMarkAnchor(result: DrawingAnchorResult): Anchor | null {
  if (result.centre_mark !== undefined) return result.centre_mark
  // A fake or older engine answer without the classified anchor still names a
  // circle or an arc by its shape; an outline axis cannot be known without the
  // helper, and the anchor of a thread or a cut round names a face, which is no circle.
  if (typeof result.anchor.role === 'object') return null
  if (result.shape === 'circle' || result.shape === 'arc') return { ...result.anchor, role: 'center' }
  return null
}

export function useCentreMarkTool(options: CentreMarkToolOptions): CentreMarkTool {
  const { session, seedAnchors, editingIdRef, closeEdit, beginEdit, reject } = options
  const [armed, setArmed] = useState(false)
  const [anchorHover, setAnchorHover] = useState<DrawingAnchorHover | null>(null)
  const armedRef = useRef(false)
  const placedRef = useRef<PlacedPress | null>(null)

  const cancel = useCallback((): boolean => {
    const wasActive = armedRef.current
    armedRef.current = false
    setArmed(false)
    setAnchorHover(null)
    return wasActive
  }, [])

  const start = useCallback(() => {
    if (!session) return
    armedRef.current = true
    setAnchorHover(null)
    setArmed(true)
  }, [session])

  const onAnchorHover = useCallback((pick: string | null, at?: [number, number]) => {
    if (!armedRef.current || !session || pick === null || at === undefined) {
      setAnchorHover(null)
      return
    }
    const result = session.handle.anchorAt(pick, at[0], at[1])
    if (result === null || centreMarkAnchor(result) === null) {
      setAnchorHover(null)
      return
    }
    // A cut edge that answers for this line has a point of its own, but the mark
    // goes on the line itself.
    setAnchorHover({ pick, result: result.pick === undefined ? result : { ...result, point: undefined } })
  }, [session])

  const onAnchorPick = useCallback((pick: string | null, at: [number, number], options?: DrawingSnapOptions) => {
    if (!armedRef.current || !session) return
    if (pick === null) return
    if (isRepeatPress(placedRef.current, at, performance.now(), options?.mmPerPx)) return
    const result = session.handle.anchorAt(pick, at[0], at[1])
    const anchor = result === null ? null : centreMarkAnchor(result)
    if (result === null || anchor === null) {
      reject(CENTRE_MARK_REJECT)
      return
    }
    seedAnchors(result.view, anchor)
    // The previous mark's card commits as its OK would, before the add: an
    // execute under an open edit would fold into that edit's undo entry.
    const previous = editingIdRef.current
    closeEdit(true)
    const added = session.execute({
      type: 'add_centre_mark',
      view: `@${result.view}`,
      anchor,
    })
    if (!added.ok) {
      reject(added.message)
      // A refused mark (a circle that already has one) placed nothing, so the
      // card the user was in comes back.
      if (previous !== null) beginEdit(previous)
      return
    }
    placedRef.current = { at, time: performance.now() }
    const id = added.createdIds[0]
    if (id !== undefined) beginEdit(id)
  }, [session, seedAnchors, editingIdRef, closeEdit, beginEdit, reject])

  return useMemo<CentreMarkTool>(() => ({
    armed,
    active: armed,
    prompt: armed ? CENTRE_MARK_TOOL_PROMPT : null,
    anchorHover,
    start,
    cancel,
    onAnchorHover,
    onAnchorPick,
  }), [armed, anchorHover, start, cancel, onAnchorHover, onAnchorPick])
}
