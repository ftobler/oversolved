// Dragging a note or a text on the sheet: its words, or a note's leader tip.
// One preview transaction per drag, so a drag is one undo entry. The page owns
// selection, the edit card and the canvas wiring.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor, DrawingDoc, DrawingMutation, NoteLeader } from '@/types/generated/drawing'
import type { DrawingAnchorHover } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import type { NoteDragMove, NoteDragPart } from '@/components/drawing/DrawingCanvas'
import {
  bareRef,
  featureById,
  isTextItem,
  setTextItemField,
  textItemDef,
  textItemOnSheet,
  textItemTarget,
  type TextItemFeature,
} from '@/drawing/viewModel'

interface DragState {
  txn: string
  item: TextItemFeature
  part: NoteDragPart
  // The dragged item's own frame on the sheet.
  origin: [number, number]
  // Where the tip would land if released now.
  landing: { hover: DrawingAnchorHover; at: [number, number] } | null
}

export interface NoteDragOptions {
  session: DrawingSession | null
  doc: DrawingDoc | null
  seedAnchors: (view: string, anchor: Anchor) => void
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface NoteDrag {
  // The element the dragged tip would land on.
  anchorHover: DrawingAnchorHover | null
  // The dragged note's own picks, which follow the pointer and would hide the
  // element under it.
  ownPicks: readonly string[]
  onDragStart(id: string, part: NoteDragPart): void
  onDragMove(move: NoteDragMove): void
  onDragEnd(moved: boolean): void
}

const NO_PICKS: readonly string[] = []

export function useNoteDrag(options: NoteDragOptions): NoteDrag {
  const { session, doc, seedAnchors, closeEdit, select, reject } = options
  const dragRef = useRef<DragState | null>(null)
  const [anchorHover, setAnchorHover] = useState<DrawingAnchorHover | null>(null)
  const [ownPicks, setOwnPicks] = useState<readonly string[]>(NO_PICKS)

  const onDragStart = useCallback((id: string, part: NoteDragPart) => {
    if (!session || !doc) return
    const item = featureById(doc, id)
    if (item === undefined || !isTextItem(item)) return
    closeEdit(true)
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      const what = item.kind === 'note' ? 'note' : 'text'
      reject(started.ok ? `The ${what} could not be moved.` : started.message)
      return
    }
    const origin: [number, number] = textItemOnSheet(item)
      ? [0, 0]
      : session.handle.viewOrigin(bareRef(textItemTarget(item))) ?? [0, 0]
    dragRef.current = { txn: started.id, item, part, origin, landing: null }
    if (part === 'tip') setOwnPicks([`n:${id}`, `n:${id}:tip`])
    select(id)
  }, [session, doc, closeEdit, select, reject])

  const moveTip = useCallback((drag: DragState, { at, pick, alt }: NoteDragMove) => {
    if (!session) return
    const result = alt || pick === null ? null : session.handle.leaderAt(pick, at[0], at[1])
    // A view note points into its own view only; a sheet note takes any view,
    // because landing moves it there.
    const lands = result !== null
      && (textItemOnSheet(drag.item) || result.view === bareRef(textItemTarget(drag.item)))
    drag.landing = lands && pick !== null ? { hover: { pick, result }, at } : null
    setAnchorHover(drag.landing?.hover ?? null)
    session.preview(setLeader(drag.item, { at: minus(at, drag.origin) }))
  }, [session])

  const onDragMove = useCallback((move: NoteDragMove) => {
    const drag = dragRef.current
    if (!session || drag === null) return
    if (drag.part === 'tip') {
      moveTip(drag, move)
      return
    }
    // The item's frame does not move during the gesture, so the sheet travel
    // applies unchanged on a sheet and in a view.
    const { at } = textItemDef(drag.item)
    session.preview(setTextItemField(drag.item, {
      field: 'at',
      value: [at[0] + move.delta[0], at[1] + move.delta[1]],
    }))
  }, [session, moveTip])

  const onDragEnd = useCallback((moved: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    setAnchorHover(null)
    setOwnPicks(NO_PICKS)
    if (!session || drag === null) return
    if (!moved) {
      session.cancelPreview(drag.txn)
      return
    }
    if (drag.landing !== null) {
      const { view, anchor } = drag.landing.hover.result
      seedAnchors(view, anchor)
      const landed = session.preview(landOn(session, drag, drag.landing))
      if (!landed.ok) {
        session.cancelPreview(drag.txn)
        reject(landed.message)
        return
      }
    }
    const label = drag.part === 'tip' ? 'move note tip' : `move ${drag.item.kind}`
    const result = session.commitPreview(drag.txn, label)
    if (!result.ok) reject(result.message)
  }, [session, seedAnchors, reject])

  return useMemo<NoteDrag>(() => ({
    anchorHover,
    ownPicks,
    onDragStart,
    onDragMove,
    onDragEnd,
  }), [anchorHover, ownPicks, onDragStart, onDragMove, onDragEnd])
}

function minus(a: readonly [number, number], b: readonly [number, number]): [number, number] {
  return [a[0] - b[0], a[1] - b[1]]
}

function setLeader(item: TextItemFeature, leader: NoteLeader): DrawingMutation {
  return { type: 'set_note_field', target: `@${item.id}`, field: 'leader', value: leader }
}

/** The mutation that ties the tip to the element it was dropped on. A sheet
 *  note moves into that element's view, its text staying where it is drawn. */
function landOn(
  session: DrawingSession,
  drag: DragState,
  landing: { hover: DrawingAnchorHover; at: [number, number] },
): DrawingMutation {
  const { anchor, view, origin: known } = landing.hover.result
  if (!textItemOnSheet(drag.item)) {
    return setLeader(drag.item, { anchor, at: minus(landing.at, drag.origin) })
  }
  const origin = known ?? session.handle.viewOrigin(view) ?? [0, 0]
  return {
    type: 'set_note_field',
    target: `@${drag.item.id}`,
    field: 'attach',
    value: {
      attach: { view: `@${view}` },
      at: minus(textItemDef(drag.item).at, origin),
      leader: { anchor, at: minus(landing.at, origin) },
    },
  }
}
