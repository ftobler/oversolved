// The section card's Not cut field while its chip is armed: a click on a part
// in the section or in its parent adds it to the list, a second one takes it
// off again. It stays armed for the next part until the chip, Escape or
// another tool ends it, or the card closes.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DrawingSession } from '@/drawing/session'
import { featureById } from '@/drawing/viewModel'

export const UNCUT_PICK_PROMPT = 'Click an edge of a part in the section or its parent'
export const UNCUT_PICK_REJECT = 'Click an edge of a part in the section or its parent.'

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

export function useUncutPick(options: UncutPickOptions): UncutPick {
  const { session, editingId, reject } = options
  const [section, setSectionState] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const sectionRef = useRef<string | null>(null)

  const setSection = useCallback((next: string | null) => {
    sectionRef.current = next
    setSectionState(next)
    setHovered(null)
  }, [])

  const cancel = useCallback((): boolean => {
    const wasActive = sectionRef.current !== null
    setSection(null)
    return wasActive
  }, [setSection])

  const toggle = useCallback(() => {
    setSection(sectionRef.current === null ? editingId : null)
  }, [setSection, editingId])

  if (section !== null && section !== editingId) {
    setSectionState(null)
    setHovered(null)
  }
  useEffect(() => { sectionRef.current = section }, [section])

  const onAnchorHover = useCallback((pick: string | null) => {
    const active = sectionRef.current
    if (!session || active === null) return
    setHovered(pick !== null && session.handle.sectionPartAt(active, pick) !== null ? pick : null)
  }, [session])

  const onAnchorPick = useCallback((pick: string | null) => {
    const active = sectionRef.current
    if (!session || active === null || pick === null) return
    const feature = featureById(session.doc(), active)
    if (feature?.kind !== 'section_view') return
    const path = session.handle.sectionPartAt(active, pick)
    if (path === null) {
      reject(UNCUT_PICK_REJECT)
      return
    }
    const listed = feature.section_view.uncut ?? []
    const uncut = listed.includes(path) ? listed.filter(entry => entry !== path) : [...listed, path]
    const result = session.execute({
      type: 'set_section_field', target: `@${active}`, field: 'uncut', value: { uncut },
    })
    if (!result.ok) reject(result.message)
  }, [session, reject])

  return useMemo<UncutPick>(() => ({
    armed: section !== null,
    prompt: section !== null ? UNCUT_PICK_PROMPT : null,
    hovered,
    toggle,
    cancel,
    onAnchorHover,
    onAnchorPick,
  }), [section, hovered, toggle, cancel, onAnchorHover, onAnchorPick])
}
