// The Note tool: an armed mode whose first click either picks a view element
// as the leader target or places a plain label, and whose second click commits
// a leader note with one undo entry. The hook owns the preview transaction;
// the page owns selection, the edit card and the canvas wiring.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor } from '@/types/generated/drawing'
import type { DrawingAnchorHover } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'

export const NOTE_TOOL_PROMPT = 'Click an edge to point at, or empty paper for a plain note.'
export const NOTE_PLACING_PROMPT = 'Click to place the note'

interface NoteLeaderTarget {
  view: string
  anchor: Anchor
  origin: [number, number]
  // View-local sheet millimetres of the first click.
  hint: [number, number]
}

export interface NoteToolOptions {
  session: DrawingSession | null
  sheetId: string | null
  seedAnchors: (view: string, anchor: Anchor) => void
  beginEdit: (id: string, options?: { selectText?: boolean }) => void
  reject: (message: string) => void
}

export interface NoteTool {
  armed: boolean
  placing: boolean
  active: boolean
  prompt: string | null
  anchorHover: DrawingAnchorHover | null
  start(): void
  cancel(): boolean
  onAnchorHover(pick: string | null, at?: [number, number]): void
  onAnchorPick(pick: string | null, at: [number, number]): void
  onTextMove(at: [number, number]): void
  onPlace(at: [number, number]): void
}

export function useNoteTool(options: NoteToolOptions): NoteTool {
  const { session, sheetId, seedAnchors, beginEdit, reject } = options
  const [armed, setArmed] = useState(false)
  const [placing, setPlacing] = useState(false)
  const [anchorHover, setAnchorHover] = useState<DrawingAnchorHover | null>(null)
  const armedRef = useRef(false)
  const placingRef = useRef(false)
  const targetRef = useRef<NoteLeaderTarget | null>(null)
  const previewRef = useRef<{ txn: string; id: string } | null>(null)

  const clearPreview = useCallback(() => {
    const preview = previewRef.current
    previewRef.current = null
    if (preview !== null && session) session.cancelPreview(preview.txn)
  }, [session])

  const cancel = useCallback((): boolean => {
    const wasActive = armedRef.current || placingRef.current || previewRef.current !== null
    clearPreview()
    targetRef.current = null
    armedRef.current = false
    placingRef.current = false
    setArmed(false)
    setPlacing(false)
    setAnchorHover(null)
    return wasActive
  }, [clearPreview])

  const start = useCallback(() => {
    if (!session) return
    clearPreview()
    targetRef.current = null
    armedRef.current = true
    placingRef.current = false
    setAnchorHover(null)
    setArmed(true)
    setPlacing(false)
  }, [session, clearPreview])

  const ensurePreview = useCallback((at: [number, number]): { txn: string; id: string } | null => {
    if (!session) return null
    const target = targetRef.current
    if (target === null) return null
    const localAt: [number, number] = [at[0] - target.origin[0], at[1] - target.origin[1]]
    const existing = previewRef.current
    if (existing !== null) {
      const moved = session.preview({
        type: 'set_note_field',
        target: `@${existing.id}`,
        field: 'at',
        value: localAt,
      })
      if (!moved.ok) reject(moved.message)
      return existing
    }
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The note could not be placed.' : started.message)
      return null
    }
    const added = session.preview({
      type: 'add_note',
      attach: { view: `@${target.view}` },
      at: localAt,
      text: 'NOTE',
      height: 3.5,
      leader: { anchor: target.anchor, at: target.hint },
    })
    if (!added.ok || added.createdIds[0] === undefined) {
      session.cancelPreview(started.id)
      reject(added.ok ? 'The note could not be placed.' : added.message)
      targetRef.current = null
      placingRef.current = false
      setPlacing(false)
      return null
    }
    const info = { txn: started.id, id: added.createdIds[0] }
    previewRef.current = info
    return info
  }, [session, reject])

  const onAnchorHover = useCallback((pick: string | null, at?: [number, number]) => {
    if (!armedRef.current || !session || pick === null || at === undefined) {
      setAnchorHover(null)
      return
    }
    const result = session.handle.anchorAt(pick, at[0], at[1])
    setAnchorHover(result === null ? null : { pick, result })
  }, [session])

  const onAnchorPick = useCallback((pick: string | null, at: [number, number]) => {
    if (!armedRef.current || !session) return
    if (pick !== null) {
      const result = session.handle.anchorAt(pick, at[0], at[1])
      if (result === null) {
        // Only truly empty paper places a plain label; a title block, note,
        // dimension or other non-anchorable pick is refused.
        reject('That element cannot be a note leader target.')
        return
      }
      seedAnchors(result.view, result.anchor)
      const origin = result.origin ?? session.handle.viewOrigin(result.view) ?? [0, 0]
      targetRef.current = {
        view: result.view,
        anchor: result.anchor,
        origin,
        hint: [at[0] - origin[0], at[1] - origin[1]],
      }
      armedRef.current = false
      placingRef.current = true
      setAnchorHover(null)
      setArmed(false)
      setPlacing(true)
      return
    }
    if (sheetId === null) {
      cancel()
      reject('the drawing has no sheet')
      return
    }
    armedRef.current = false
    setAnchorHover(null)
    setArmed(false)
    const inside = session.handle.viewAt(sheetId, at[0], at[1])
    const attach = inside !== null
      ? { view: `@${inside.view}` }
      : { sheet: `@${sheetId}` }
    const noteAt: [number, number] = inside !== null
      ? [at[0] - inside.origin[0], at[1] - inside.origin[1]]
      : at
    const result = session.execute({
      type: 'add_note',
      attach,
      at: noteAt,
      text: 'NOTE',
      height: 3.5,
    })
    if (!result.ok) {
      reject(result.message)
      return
    }
    const id = result.createdIds[0]
    if (id !== undefined) beginEdit(id, { selectText: true })
  }, [session, sheetId, seedAnchors, beginEdit, reject, cancel])

  const onTextMove = useCallback((at: [number, number]) => {
    if (!placingRef.current) return
    ensurePreview(at)
  }, [ensurePreview])

  const onPlace = useCallback((at: [number, number]) => {
    if (!placingRef.current || !session) return
    const info = ensurePreview(at)
    if (info === null) {
      cancel()
      return
    }
    const committed = session.commitPreview(info.txn, 'add note')
    previewRef.current = null
    targetRef.current = null
    placingRef.current = false
    armedRef.current = false
    setAnchorHover(null)
    setPlacing(false)
    setArmed(false)
    if (!committed.ok) {
      reject(committed.message)
      return
    }
    beginEdit(info.id, { selectText: true })
  }, [session, ensurePreview, cancel, reject, beginEdit])

  return useMemo<NoteTool>(() => ({
    armed,
    placing,
    active: armed || placing,
    prompt: placing ? NOTE_PLACING_PROMPT : armed ? NOTE_TOOL_PROMPT : null,
    anchorHover,
    start,
    cancel,
    onAnchorHover,
    onAnchorPick,
    onTextMove,
    onPlace,
  }), [armed, placing, anchorHover, start, cancel, onAnchorHover, onAnchorPick, onTextMove, onPlace])
}
