// The view drag gesture: one preview transaction for the selection's movable
// view roots and any selected notes and texts that do not ride a moving view. Every move
// is one delta from the drag-start snapshot so previews never accumulate. The
// page keeps selection, the edit card transaction and the canvas wiring.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { DrawingDoc } from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import {
  bareRef,
  featureById,
  isTextItem,
  setTextItemField,
  textItemDef,
  textItemTarget,
  viewPlacement,
  type TextItemFeature,
} from '@/drawing/viewModel'
import {
  replace,
  viewDragFamily,
  viewMoveRoots,
  viewsMovedByRoots,
  type DrawingSelection,
} from '@/drawing/selection'

/** One view drag's snapshot: the preview transaction, the dragged view's start
 *  centre, the selection's movable view roots and selected texts that do not
 *  ride a moving view. Captured at drag start so every preview is one delta
 *  from the same baseline, never accumulating across pointer moves. */
interface ViewDragState {
  viewId: string
  startAt: [number, number]
  // A section snaps back in line with its parent near that line, or is only
  // carried along.
  roots: Array<{ id: string; at: [number, number]; section?: 'snaps' | 'free' }>
  texts: TextItemFeature[]
  label: string
}

export interface ViewDragOptions {
  session: DrawingSession | null
  doc: DrawingDoc | null
  selectionRef: { current: DrawingSelection }
  setSelection: (next: DrawingSelection) => void
  editingIdRef: { current: string | null }
  setEditingId: (id: string | null) => void
  editTxnRef: { current: string | null }
  closeEdit: (commit: boolean) => void
  viewCenter: (viewId: string) => [number, number] | null
  reject: (message: string) => void
}

export interface ViewDrag {
  /** The views the running drag outlines to show what belongs together; null
   *  while no drag runs. */
  family: readonly string[] | null
  onDragStart(viewId: string): void
  onDragMove(to: [number, number]): void
  onDragEnd(moved: boolean): void
  cancel(): boolean
}

export function useViewDrag(options: ViewDragOptions): ViewDrag {
  const {
    session, doc, selectionRef, setSelection, editingIdRef, setEditingId,
    editTxnRef, closeEdit, viewCenter, reject,
  } = options
  const dragRef = useRef<ViewDragState | null>(null)
  const [family, setFamily] = useState<readonly string[] | null>(null)

  const onDragStart = useCallback((viewId: string) => {
    if (!session || !doc) return
    if (editingIdRef.current !== null) closeEdit(true)
    const current = selectionRef.current.includes(viewId)
      ? selectionRef.current
      : replace(viewId)
    const roots: ViewDragState['roots'] = []
    const rootIds = viewMoveRoots(doc, current)
    for (const id of rootIds) {
      const feature = featureById(doc, id)
      if (feature?.kind === 'section_view') {
        const place = session.handle.sectionPlace(id)
        if (place === null) continue
        // A section that moves together with its parent was pulled out of line
        // before, and keeps its place beside it.
        const parent = bareRef(feature.section_view.parent)
        const together = viewsMovedByRoots(doc, rootIds.filter(other => other !== id)).has(parent)
        roots.push({ id, at: place.at, section: together ? 'free' : 'snaps' })
        continue
      }
      const at = viewPlacement(doc, id)
      if (at !== null) roots.push({ id, at })
    }
    const movedViews = viewsMovedByRoots(doc, roots.map(root => root.id))
    const texts: TextItemFeature[] = []
    for (const id of current) {
      const feature = featureById(doc, id)
      if (feature === undefined || !isTextItem(feature)) continue
      if (movedViews.has(bareRef(textItemTarget(feature)))) continue
      texts.push(feature)
    }
    const startAt = viewCenter(viewId) ?? viewPlacement(doc, viewId)
    if (startAt === null) return
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The view could not be moved.' : started.message)
      return
    }
    editTxnRef.current = started.id
    editingIdRef.current = null
    setEditingId(null)
    if (current !== selectionRef.current) {
      selectionRef.current = current
      setSelection(current)
    }
    dragRef.current = {
      viewId,
      startAt,
      roots,
      texts,
      label: roots.length + texts.length > 1 ? 'move views' : 'move view',
    }
    setFamily(viewDragFamily(doc, viewId, roots.map(root => root.id)))
  }, [session, doc, selectionRef, setSelection, editingIdRef, setEditingId, editTxnRef, closeEdit, viewCenter, reject])

  const onDragMove = useCallback((to: [number, number]) => {
    const txn = editTxnRef.current
    const drag = dragRef.current
    if (!session || txn === null || drag === null) return
    const dx = to[0] - drag.startAt[0]
    const dy = to[1] - drag.startAt[1]
    const shifted = (at: readonly [number, number]): [number, number] => [at[0] + dx, at[1] + dy]
    for (const root of drag.roots) {
      const [x, y] = shifted(root.at)
      if (root.section === 'snaps') {
        const move = session.handle.sectionMove(root.id, x, y)
        if (move !== null) session.preview(move.mutation)
      } else if (root.section === 'free') {
        session.preview({ type: 'set_section_field', target: `@${root.id}`, field: 'at', value: { at: [x, y] } })
      } else {
        session.preview({ type: 'move_view', target: `@${root.id}`, to: [x, y] })
      }
    }
    for (const item of drag.texts) {
      session.preview(setTextItemField(item, { field: 'at', value: shifted(textItemDef(item).at) }))
      // A free tip moves with its note; an anchored one stays on its element.
      if (item.kind === 'note' && item.note.leader.anchor === undefined) {
        session.preview({
          type: 'set_note_field',
          target: `@${item.id}`,
          field: 'leader',
          value: { at: shifted(item.note.leader.at) },
        })
      }
    }
  }, [session, editTxnRef])

  const onDragEnd = useCallback((moved: boolean) => {
    const txn = editTxnRef.current
    const drag = dragRef.current
    editTxnRef.current = null
    dragRef.current = null
    setFamily(null)
    if (!session || txn === null) return
    if (moved) {
      const result = session.commitPreview(txn, drag?.label ?? 'move view')
      if (!result.ok) reject(result.message)
    } else {
      session.cancelPreview(txn)
    }
  }, [session, editTxnRef, reject])

  const cancel = useCallback((): boolean => {
    if (dragRef.current === null) return false
    onDragEnd(false)
    return true
  }, [onDragEnd])

  return useMemo<ViewDrag>(() => ({
    family,
    onDragStart,
    onDragMove,
    onDragEnd,
    cancel,
  }), [family, onDragStart, onDragMove, onDragEnd, cancel])
}
