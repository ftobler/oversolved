// The Centre mark tool: an armed mode whose click on a circle or a cylinder
// edge adds one authored centre mark and stays armed for the next click. Each
// click is its own undo entry; Escape or another tool ends the mode.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Anchor } from '@/types/generated/drawing'
import type { DrawingAnchorResult } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import { modalOwnsEscape } from '@/utils/core/modalEscape'

export const CENTRE_MARK_TOOL_PROMPT = 'Click a circle for a centre mark, or a cylinder edge for a centre line.'
export const CENTRE_MARK_REJECT = 'Click a circle or a cylinder edge.'

export interface CentreMarkToolOptions {
  session: DrawingSession | null
  seedAnchors: (view: string, anchor: Anchor) => void
  reject: (message: string) => void
}

export interface CentreMarkTool {
  armed: boolean
  active: boolean
  prompt: string | null
  start(): void
  cancel(): boolean
  onAnchorPick(pick: string | null, at: [number, number]): void
}

function centreMarkAnchor(result: DrawingAnchorResult): Anchor | null {
  if (result.centre_mark !== undefined) return result.centre_mark
  // A fake or older engine answer without the classified anchor still names a
  // circle by its shape; an outline axis cannot be known without the helper.
  if (result.shape === 'circle') return { ...result.anchor, role: 'center' }
  return null
}

export function useCentreMarkTool(options: CentreMarkToolOptions): CentreMarkTool {
  const { session, seedAnchors, reject } = options
  const [armed, setArmed] = useState(false)
  const armedRef = useRef(false)

  const cancel = useCallback((): boolean => {
    const wasActive = armedRef.current
    armedRef.current = false
    setArmed(false)
    return wasActive
  }, [])

  useEffect(() => {
    if (!armed) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || modalOwnsEscape()) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [armed, cancel])

  const start = useCallback(() => {
    if (!session) return
    armedRef.current = true
    setArmed(true)
  }, [session])

  const onAnchorPick = useCallback((pick: string | null, at: [number, number]) => {
    if (!armedRef.current || !session) return
    if (pick === null) return
    const result = session.handle.anchorAt(pick, at[0], at[1])
    const anchor = result === null ? null : centreMarkAnchor(result)
    if (result === null || anchor === null) {
      reject(CENTRE_MARK_REJECT)
      return
    }
    seedAnchors(result.view, anchor)
    const added = session.execute({
      type: 'add_centre_mark',
      view: `@${result.view}`,
      anchor,
    })
    if (!added.ok) reject(added.message)
  }, [session, seedAnchors, reject])

  return useMemo<CentreMarkTool>(() => ({
    armed,
    active: armed,
    prompt: armed ? CENTRE_MARK_TOOL_PROMPT : null,
    start,
    cancel,
    onAnchorPick,
  }), [armed, start, cancel, onAnchorPick])
}
