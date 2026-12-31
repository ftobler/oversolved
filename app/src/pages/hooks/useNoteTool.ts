// The Note and Text tools: one armed mode with two flavours. A note takes two
// clicks, the tip and then the text, and hangs as a preview between them. A
// text takes one. The hook owns the preview transaction; the page owns
// selection, the edit card and the canvas wiring.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor, NoteAttach, NoteLeader } from '@/types/generated/drawing'
import type { DrawingAnchorHover } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'

export const NOTE_TOOL_PROMPT = 'Click where the note points'
export const NOTE_PLACING_PROMPT = 'Click to place the note'
export const TEXT_TOOL_PROMPT = 'Click to place the text'

// `tip` waits for a note's first click, `note` for its second, `text` for a
// text's only one.
type ToolStep = 'idle' | 'tip' | 'note' | 'text'

/** The frame the first click landed in and the leader it made. */
interface NoteTip {
  attach: NoteAttach
  origin: [number, number]
  leader: NoteLeader
  // A mark note starts with no typed text, so its words come from the mark.
  followsMark: boolean
}

function isMarkAnchor(anchor: Anchor): boolean {
  return anchor.role === 'knurl'
    || (typeof anchor.role === 'object' && anchor.role !== null && 'thread' in anchor.role)
}

export interface NoteToolOptions {
  session: DrawingSession | null
  sheetId: string | null
  seedAnchors: (view: string, anchor: Anchor) => void
  beginEdit: (id: string, options?: { selectText?: boolean }) => void
  reject: (message: string) => void
}

export interface NoteTool {
  // A click is still to be collected on the sheet itself: a tip or a text.
  armed: boolean
  // A note's text hangs at the cursor.
  placing: boolean
  prompt: string | null
  anchorHover: DrawingAnchorHover | null
  start(): void
  startText(): void
  cancel(): boolean
  onAnchorHover(pick: string | null, at?: [number, number]): void
  onAnchorPick(pick: string | null, at: [number, number]): void
  onTextMove(at: [number, number]): void
  onPlace(at: [number, number]): void
}

function within(origin: [number, number], at: [number, number]): [number, number] {
  return [at[0] - origin[0], at[1] - origin[1]]
}

export function useNoteTool(options: NoteToolOptions): NoteTool {
  const { session, sheetId, seedAnchors, beginEdit, reject } = options
  const [step, setStepState] = useState<ToolStep>('idle')
  const [anchorHover, setAnchorHover] = useState<DrawingAnchorHover | null>(null)
  const stepRef = useRef<ToolStep>('idle')
  const tipRef = useRef<NoteTip | null>(null)
  const previewRef = useRef<{ txn: string; id: string } | null>(null)

  // The ref answers pointer events that arrive before the next render.
  const setStep = useCallback((next: ToolStep) => {
    stepRef.current = next
    setStepState(next)
    setAnchorHover(null)
    if (next !== 'note') tipRef.current = null
  }, [])

  const clearPreview = useCallback(() => {
    const preview = previewRef.current
    previewRef.current = null
    if (preview !== null && session) session.cancelPreview(preview.txn)
  }, [session])

  const cancel = useCallback((): boolean => {
    const wasActive = stepRef.current !== 'idle'
    clearPreview()
    setStep('idle')
    return wasActive
  }, [clearPreview, setStep])

  // The tip fixed the note to its sheet, so once another one is shown the note
  // is dropped: the second click would place the text where nobody sees it.
  const tipSheetRef = useRef<string | null>(null)
  const stillPlacing = useCallback((): boolean => {
    if (stepRef.current !== 'note') return false
    if (tipSheetRef.current === sheetId) return true
    cancel()
    return false
  }, [sheetId, cancel])

  const arm = useCallback((next: 'tip' | 'text') => {
    if (!session) return
    clearPreview()
    setStep(next)
  }, [session, clearPreview, setStep])
  const start = useCallback(() => arm('tip'), [arm])
  const startText = useCallback(() => arm('text'), [arm])

  // The view under a sheet point, else the sheet, as an attachment frame.
  const frameAt = useCallback((at: [number, number]): Omit<NoteTip, 'leader' | 'followsMark'> | null => {
    if (!session || sheetId === null) return null
    const inside = session.handle.viewAt(sheetId, at[0], at[1])
    return inside !== null
      ? { attach: { view: `@${inside.view}` }, origin: inside.origin }
      : { attach: { sheet: `@${sheetId}` }, origin: [0, 0] }
  }, [session, sheetId])

  const ensurePreview = useCallback((at: [number, number]): { txn: string; id: string } | null => {
    const tip = tipRef.current
    if (!session || tip === null) return null
    const localAt = within(tip.origin, at)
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
      attach: tip.attach,
      at: localAt,
      ...(tip.followsMark ? {} : { text: 'NOTE' }),
      leader: tip.leader,
    })
    if (!added.ok || added.createdIds[0] === undefined) {
      session.cancelPreview(started.id)
      reject(added.ok ? 'The note could not be placed.' : added.message)
      setStep('idle')
      return null
    }
    const info = { txn: started.id, id: added.createdIds[0] }
    previewRef.current = info
    return info
  }, [session, reject, setStep])

  const onAnchorHover = useCallback((pick: string | null, at?: [number, number]) => {
    // Only a note's tip lands on an element; a text goes wherever it is put.
    if (stepRef.current !== 'tip' || !session || pick === null || at === undefined) {
      setAnchorHover(null)
      return
    }
    const result = session.handle.leaderAt(pick, at[0], at[1])
    setAnchorHover(result === null ? null : { pick, result })
  }, [session])

  const pickTip = useCallback((pick: string | null, at: [number, number]) => {
    if (!session) return
    tipSheetRef.current = sheetId
    // On an element the tip holds on to it; anywhere else, on paper as on a
    // dimension or a title block, it is free at the click.
    const result = pick === null ? null : session.handle.leaderAt(pick, at[0], at[1])
    if (result === null) {
      const frame = frameAt(at)
      if (frame === null) {
        cancel()
        reject('the drawing has no sheet')
        return
      }
      setStep('note')
      tipRef.current = { ...frame, leader: { at: within(frame.origin, at) }, followsMark: false }
      return
    }
    seedAnchors(result.view, result.anchor)
    const origin = result.origin ?? session.handle.viewOrigin(result.view) ?? [0, 0]
    setStep('note')
    tipRef.current = {
      attach: { view: `@${result.view}` },
      origin,
      leader: { anchor: result.anchor, at: within(origin, at) },
      followsMark: isMarkAnchor(result.anchor),
    }
  }, [session, sheetId, frameAt, seedAnchors, reject, cancel, setStep])

  const placeText = useCallback((at: [number, number]) => {
    if (!session) return
    const frame = frameAt(at)
    setStep('idle')
    if (frame === null) {
      reject('the drawing has no sheet')
      return
    }
    const result = session.execute({
      type: 'add_text',
      attach: frame.attach,
      at: within(frame.origin, at),
      text: 'TEXT',
    })
    if (!result.ok) {
      reject(result.message)
      return
    }
    const id = result.createdIds[0]
    if (id !== undefined) beginEdit(id, { selectText: true })
  }, [session, frameAt, beginEdit, reject, setStep])

  const onAnchorPick = useCallback((pick: string | null, at: [number, number]) => {
    if (stepRef.current === 'tip') pickTip(pick, at)
    else if (stepRef.current === 'text') placeText(at)
  }, [pickTip, placeText])

  const onTextMove = useCallback((at: [number, number]) => {
    if (stillPlacing()) ensurePreview(at)
  }, [stillPlacing, ensurePreview])

  const onPlace = useCallback((at: [number, number]) => {
    if (!session || !stillPlacing()) return
    const info = ensurePreview(at)
    if (info === null) {
      cancel()
      return
    }
    const committed = session.commitPreview(info.txn, 'add note')
    previewRef.current = null
    setStep('idle')
    if (!committed.ok) {
      reject(committed.message)
      return
    }
    beginEdit(info.id, { selectText: true })
  }, [session, stillPlacing, ensurePreview, cancel, reject, beginEdit, setStep])

  return useMemo<NoteTool>(() => ({
    armed: step === 'tip' || step === 'text',
    placing: step === 'note',
    prompt: PROMPTS[step],
    anchorHover,
    start,
    startText,
    cancel,
    onAnchorHover,
    onAnchorPick,
    onTextMove,
    onPlace,
  }), [step, anchorHover, start, startText, cancel, onAnchorHover, onAnchorPick, onTextMove, onPlace])
}

const PROMPTS: Record<ToolStep, string | null> = {
  idle: null,
  tip: NOTE_TOOL_PROMPT,
  note: NOTE_PLACING_PROMPT,
  text: TEXT_TOOL_PROMPT,
}
