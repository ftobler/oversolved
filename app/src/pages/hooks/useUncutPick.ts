// The Not cut field of a section's or a local cut's card while its chip is
// armed: a click on a part in the cut view (or in the view a section cuts) adds
// it to the list, a second one takes it off again. It stays armed for the next
// part until the chip, Escape or another tool ends it, or the card closes.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DrawingFeature } from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import { featureById } from '@/drawing/viewModel'

export const UNCUT_PICK_PROMPT = 'Click an edge of a part in the section or its parent'
export const UNCUT_PICK_REJECT = 'Click an edge of a part in the section or its parent.'
export const LOCAL_UNCUT_PICK_PROMPT = 'Click an edge of a part in the view'
export const LOCAL_UNCUT_PICK_REJECT = 'Click an edge of a part in the view.'

export interface UncutPickOptions {
  session: DrawingSession | null
  // The feature whose card is shown; the field lives and dies with it.
  editingId: string | null
  reject: (message: string) => void
}

export interface UncutPick {
  armed: boolean
  prompt: string | null
  // The element under the pointer, when a click would take its part.
  hovered: string | null
  toggle(): void
  cancel(): boolean
  onAnchorHover(pick: string | null): void
  onAnchorPick(pick: string | null): void
}

/** What a feature leaves whole and the words and mutation that go with it, or
 *  null for one that cuts nothing. */
function uncutOf(feature: DrawingFeature | undefined) {
  if (feature?.kind === 'section_view') {
    return {
      listed: feature.section_view.uncut ?? [],
      mutation: 'set_section_field',
      prompt: UNCUT_PICK_PROMPT,
      refusal: UNCUT_PICK_REJECT,
    }
  }
  if (feature?.kind === 'local_cut') {
    return {
      listed: feature.local_cut.uncut ?? [],
      mutation: 'set_local_cut_field',
      prompt: LOCAL_UNCUT_PICK_PROMPT,
      refusal: LOCAL_UNCUT_PICK_REJECT,
    }
  }
  return null
}

export function useUncutPick(options: UncutPickOptions): UncutPick {
  const { session, editingId, reject } = options
  const [cut, setCutState] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const cutRef = useRef<string | null>(null)

  const setCut = useCallback((next: string | null) => {
    cutRef.current = next
    setCutState(next)
    setHovered(null)
  }, [])

  const cancel = useCallback((): boolean => {
    const wasActive = cutRef.current !== null
    setCut(null)
    return wasActive
  }, [setCut])

  const toggle = useCallback(() => {
    setCut(cutRef.current === null ? editingId : null)
  }, [setCut, editingId])

  if (cut !== null && cut !== editingId) {
    setCutState(null)
    setHovered(null)
  }
  useEffect(() => { cutRef.current = cut }, [cut])

  const onAnchorHover = useCallback((pick: string | null) => {
    const active = cutRef.current
    if (!session || active === null) return
    setHovered(pick !== null && session.handle.sectionPartAt(active, pick) !== null ? pick : null)
  }, [session])

  const onAnchorPick = useCallback((pick: string | null) => {
    const active = cutRef.current
    if (!session || active === null || pick === null) return
    const field = uncutOf(featureById(session.doc(), active))
    if (field === null) return
    const path = session.handle.sectionPartAt(active, pick)
    if (path === null) {
      reject(field.refusal)
      return
    }
    const { listed } = field
    const uncut = listed.includes(path) ? listed.filter(entry => entry !== path) : [...listed, path]
    const result = session.execute({
      type: field.mutation, target: `@${active}`, field: 'uncut', value: { uncut },
    })
    if (!result.ok) reject(result.message)
  }, [session, reject])

  const prompt = cut === null || !session
    ? null
    : uncutOf(featureById(session.doc(), cut))?.prompt ?? null

  return useMemo<UncutPick>(() => ({
    armed: cut !== null,
    prompt,
    hovered,
    toggle,
    cancel,
    onAnchorHover,
    onAnchorPick,
  }), [cut, prompt, hovered, toggle, cancel, onAnchorHover, onAnchorPick])
}
