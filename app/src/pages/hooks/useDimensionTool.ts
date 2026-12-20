// The Drawing Dimension tool: arm through a view check, collect up to two
// anchors (or one circle for a diameter), preview the dimension at the text
// point and commit it as one undo entry for the gesture; a drag later moves
// only its text. The hook owns the preview transaction; the page owns
// selection, the edit card and the canvas wiring.
//
// Re-picking a note leader or a centre mark also lives here for now: it shares
// one RepickState and one handleAnchorPick branch with a dimension's anchor
// re-pick. Moving those two to the note and centre-mark hooks is a later
// change, not this one.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor, DimKind, DrawingDoc } from '@/types/generated/drawing'
import type { DrawingAnchorHover, DrawingAnchorResult } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import { kindForPlacement } from '@/drawing/dimensionPlacement'
import { dimensionView, featureById } from '@/drawing/viewModel'
import { hasViewOnSheet } from '@/session/drawingCommandSpecs'
import { CENTRE_MARK_REJECT } from './useCentreMarkTool'

export const DIMENSION_PICK_PROMPT = 'Pick an edge or point in a view'
export const DIMENSION_PICK_SECOND_PROMPT = 'Pick a second element in the same view, or click empty paper for its length'
export const DIMENSION_PLACING_PROMPT = 'Place the dimension text'

/** One anchor the dimension tool has collected, with its sheet point. */
interface AnchorPick {
  anchor: Anchor
  view: string
  point?: [number, number]
  span?: [[number, number], [number, number]]
  shape?: string
  origin?: [number, number]
}

/** Two anchors waiting for the text placement that decides the kind. */
interface ArmedDimension {
  view: string
  a: Anchor
  b?: Anchor
  aPoint?: [number, number]
  bPoint?: [number, number]
  fixedKind?: DimKind
  origin: [number, number]
}

/** What the canvas re-pick gesture repairs: one dimension slot, a note leader
 *  or a centre mark target. */
export type RepickState =
  | { kind: 'dimension'; id: string; view: string; which: 'a' | 'b' }
  | { kind: 'note'; id: string; view: string }
  | { kind: 'centre_mark'; id: string; view: string }

interface DimensionTxn {
  txn: string
  id: string
  view: string
  kind: DimKind
}

interface DimensionDrag {
  txn: string
  id: string
  view: string
  origin: [number, number]
  grab: [number, number]
}

export interface DimensionToolOptions {
  session: DrawingSession | null
  doc: DrawingDoc | null
  sheetId: string | null
  seedAnchors: (view: string, anchor: Anchor) => void
  labelOf: (id: string) => string
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface DimensionTool {
  mode: boolean
  placing: boolean
  picked: boolean
  repick: RepickState | null
  active: boolean
  prompt: string | null
  // The anchor the pointer is over while collecting or re-picking, resolved
  // through anchorAt so the preview matches the click.
  anchorHover: DrawingAnchorHover | null
  // The first anchor pick of a dimension gesture, kept lit until it commits or
  // is cancelled.
  armedPick: string | null
  start(): boolean
  cancel(): boolean
  onAnchorHover(pick: string | null, at?: [number, number]): void
  onAnchorPick(pick: string | null, at: [number, number]): void
  onTextMove(at: [number, number]): void
  onPlace(at: [number, number]): void
  startRepick(kind: RepickState['kind'], id: string, view: string, which?: 'a' | 'b'): void
  onDragStart(id: string, at: [number, number]): void
  onDragMove(at: [number, number]): void
  onDragEnd(moved: boolean): void
}

export function useDimensionTool(options: DimensionToolOptions): DimensionTool {
  const { session, doc, sheetId, seedAnchors, labelOf, closeEdit, select, reject } = options
  const [mode, setMode] = useState(false)
  const [placing, setPlacing] = useState(false)
  // The hint advances once one line anchor is collected, before the second
  // pick tells the user the one-view rule.
  const [picked, setPicked] = useState(false)
  const [repick, setRepick] = useState<RepickState | null>(null)
  const [anchorHover, setAnchorHover] = useState<DrawingAnchorHover | null>(null)
  const [armedPick, setArmedPick] = useState<string | null>(null)
  const modeRef = useRef(false)
  const repickRef = useRef<RepickState | null>(null)
  const picksRef = useRef<AnchorPick[]>([])
  const armedRef = useRef<ArmedDimension | null>(null)
  const txnRef = useRef<DimensionTxn | null>(null)
  const dragRef = useRef<DimensionDrag | null>(null)

  const cancel = useCallback((): boolean => {
    const wasActive = modeRef.current || armedRef.current !== null || txnRef.current !== null || repickRef.current !== null
    const txn = txnRef.current
    if (session && txn) session.cancelPreview(txn.txn)
    txnRef.current = null
    armedRef.current = null
    picksRef.current = []
    modeRef.current = false
    repickRef.current = null
    setPicked(false)
    setPlacing(false)
    setMode(false)
    setRepick(null)
    setAnchorHover(null)
    setArmedPick(null)
    return wasActive
  }, [session])

  const start = useCallback((): boolean => {
    cancel()
    if (!hasViewOnSheet(doc, sheetId)) {
      reject('add a view to dimension')
      return false
    }
    closeEdit(true)
    picksRef.current = []
    armedRef.current = null
    setPicked(false)
    setPlacing(false)
    modeRef.current = true
    setMode(true)
    return true
  }, [cancel, doc, sheetId, reject, closeEdit])

  const armDimension = useCallback((armed: ArmedDimension) => {
    armedRef.current = armed
    picksRef.current = []
    setPicked(false)
    modeRef.current = false
    setMode(false)
    setPlacing(true)
    setAnchorHover(null)
  }, [])

  // The first text point opens the preview: one undo entry for the whole
  // gesture, and the kind comes from where the text was dragged.
  const ensureDimensionTxn = useCallback(
    (at: [number, number]): DimensionTxn | null => {
      if (!session) return null
      const armed = armedRef.current
      if (armed === null) return null
      const local: [number, number] = [at[0] - armed.origin[0], at[1] - armed.origin[1]]
      // The kind follows the final text point. A move that changes it replaces
      // the still-uncommitted preview: nothing was recorded, so the gesture
      // still banks one entry. The anchor points are absolute sheet points, so
      // the deciding point is too; only the stored text is view-local.
      const kind = armed.fixedKind ?? kindForPlacement(armed.aPoint, armed.bPoint, at)
      const existing = txnRef.current
      if (existing !== null) {
        if (existing.kind === kind) return existing
        session.cancelPreview(existing.txn)
        txnRef.current = null
      }
      const started = session.beginPreview()
      if (!started.ok || started.id === undefined) {
        reject(started.ok ? 'The dimension could not be placed.' : started.message)
        return null
      }
      const added = session.preview({
        type: 'add_dimension',
        view: `@${armed.view}`,
        kind,
        a: armed.a,
        ...(armed.b !== undefined ? { b: armed.b } : {}),
        text_at: local,
      })
      if (!added.ok || added.createdIds[0] === undefined) {
        session.cancelPreview(started.id)
        reject(added.ok ? 'The dimension could not be placed.' : added.message)
        armedRef.current = null
        setPlacing(false)
        setAnchorHover(null)
        setArmedPick(null)
        return null
      }
      const info: DimensionTxn = { txn: started.id, id: added.createdIds[0], view: armed.view, kind }
      txnRef.current = info
      return info
    },
    [session, reject],
  )

  const onTextMove = useCallback((at: [number, number]) => {
    if (!session) return
    const info = ensureDimensionTxn(at)
    const armed = armedRef.current
    if (!info || armed === null) return
    session.preview({
      type: 'move_dimension_text',
      target: `@${info.id}`,
      to: [at[0] - armed.origin[0], at[1] - armed.origin[1]],
    })
  }, [session, ensureDimensionTxn])

  const onPlace = useCallback((at: [number, number]) => {
    if (!session) return
    const info = ensureDimensionTxn(at)
    if (info === null) {
      cancel()
      return
    }
    const committed = session.commitPreview(info.txn, 'add dimension')
    txnRef.current = null
    armedRef.current = null
    setPlacing(false)
    setArmedPick(null)
    if (!committed.ok) {
      reject(committed.message)
      return
    }
    select(info.id)
  }, [session, ensureDimensionTxn, cancel, reject, select])

  const onAnchorHover = useCallback((pick: string | null, at?: [number, number]) => {
    if (!session || pick === null || at === undefined || (!modeRef.current && repickRef.current === null)) {
      setAnchorHover(null)
      return
    }
    const result = session.handle.anchorAt(pick, at[0], at[1])
    if (result === null) {
      setAnchorHover(null)
      return
    }
    // A centre-mark re-pick refuses anything but a circle or a cylinder edge.
    if (repickRef.current?.kind === 'centre_mark' && result.centre_mark === undefined && result.shape !== 'circle') {
      setAnchorHover(null)
      return
    }
    setAnchorHover({ pick, result })
  }, [session])

  const onAnchorPick = useCallback((pick: string | null, at: [number, number]) => {
    if (!session) return
    const activeRepick = repickRef.current
    if (activeRepick !== null) {
      if (pick === null) return
      const result = session.handle.anchorAt(pick, at[0], at[1])
      if (result === null) {
        reject('That element cannot be anchored.')
        return
      }
      if (result.view !== activeRepick.view) {
        reject(activeRepick.kind === 'note'
          ? "Re-pick an element in the note's view."
          : activeRepick.kind === 'centre_mark'
            ? "Re-pick an element in the centre mark's view."
            : "Re-pick an element in the dimension's view.")
        return
      }
      if (activeRepick.kind === 'centre_mark') {
        const anchor = result.centre_mark
          ?? (result.shape === 'circle' ? { ...result.anchor, role: 'center' as const } : null)
        if (anchor === null) {
          reject(CENTRE_MARK_REJECT)
          return
        }
        seedAnchors(result.view, anchor)
        const done = session.execute({
          type: 'reattach_anchor',
          target: `@${activeRepick.id}`,
          anchor,
        })
        if (!done.ok) {
          reject(done.message)
          return
        }
        repickRef.current = null
        setRepick(null)
        setAnchorHover(null)
        return
      }
      seedAnchors(result.view, result.anchor)
      const done = session.execute(activeRepick.kind === 'note'
        ? {
            type: 'reattach_anchor',
            target: `@${activeRepick.id}`,
            which: 'a',
            anchor: result.anchor,
          }
        : {
            type: 'reattach_anchor',
            target: `@${activeRepick.id}`,
            which: activeRepick.which,
            anchor: result.anchor,
          })
      if (!done.ok) {
        reject(done.message)
        return
      }
      repickRef.current = null
      setRepick(null)
      setAnchorHover(null)
      return
    }
    const picks = picksRef.current
    if (pick === null) {
      // An empty click after one line anchor finishes the pick set; a circle
      // finished on its own.
      const first = picks[0]
      if (picks.length === 1 && first !== undefined && first.origin !== undefined) {
        // A whole line already carries its two sheet ends, so the text point
        // picks the kind through the same rule as a two-point dimension.
        armDimension({
          view: first.view,
          a: first.anchor,
          aPoint: first.span?.[0] ?? first.point,
          ...(first.span !== undefined && { bPoint: first.span[1] }),
          origin: first.origin,
        })
      } else {
        picksRef.current = []
        setPicked(false)
        modeRef.current = false
        setMode(false)
        setAnchorHover(null)
        setArmedPick(null)
      }
      return
    }
    const result: DrawingAnchorResult | null = session.handle.anchorAt(pick, at[0], at[1])
    if (result === null || result.origin === undefined) {
      reject('That element cannot be dimensioned.')
      return
    }
    if (picks.length === 0) {
      setArmedPick(pick)
      seedAnchors(result.view, result.anchor)
      if (result.shape === 'circle') {
        armDimension({
          view: result.view,
          a: result.anchor,
          fixedKind: 'diameter',
          origin: result.origin,
        })
        return
      }
      picksRef.current = [{
        anchor: result.anchor,
        view: result.view,
        ...(result.point !== undefined && { point: result.point }),
        ...(result.span !== undefined && { span: result.span }),
        ...(result.shape !== undefined && { shape: result.shape }),
        origin: result.origin,
      }]
      setPicked(true)
      return
    }
    const first = picks[0]
    if (result.view !== first.view) {
      reject(`A dimension stays in one view: pick in ${labelOf(first.view)}.`)
      return
    }
    seedAnchors(result.view, result.anchor)
    armDimension({
      view: first.view,
      a: first.anchor,
      b: result.anchor,
      ...(first.point !== undefined && { aPoint: first.point }),
      ...(result.point !== undefined && { bPoint: result.point }),
      origin: first.origin ?? result.origin,
    })
  }, [session, armDimension, reject, seedAnchors, labelOf])

  const startRepick = useCallback((kind: RepickState['kind'], id: string, view: string, which?: 'a' | 'b') => {
    const next: RepickState = kind === 'dimension'
      ? { kind, id, view, which: which ?? 'a' }
      : { kind, id, view }
    repickRef.current = next
    setRepick(next)
    setAnchorHover(null)
    setArmedPick(null)
  }, [])

  const onDragStart = useCallback((id: string, at: [number, number]) => {
    if (!session || !doc) return
    const feature = featureById(doc, id)
    if (feature === undefined || feature.kind !== 'dimension') return
    const view = dimensionView(feature)
    const origin = session.handle.viewOrigin(view)
    if (origin === null) return
    closeEdit(true)
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      reject(started.ok ? 'The dimension could not be moved.' : started.message)
      return
    }
    // Keep the grab offset: the pointer can land anywhere on the glyph, and
    // the text must not jump under it.
    const textAt = feature.dimension.text_at
    dragRef.current = {
      txn: started.id,
      id,
      view,
      origin,
      grab: [origin[0] + textAt[0] - at[0], origin[1] + textAt[1] - at[1]],
    }
    select(id)
  }, [session, doc, closeEdit, reject, select])

  const onDragMove = useCallback((at: [number, number]) => {
    if (!session) return
    const drag = dragRef.current
    if (drag === null) return
    session.preview({
      type: 'move_dimension_text',
      target: `@${drag.id}`,
      to: [at[0] + drag.grab[0] - drag.origin[0], at[1] + drag.grab[1] - drag.origin[1]],
    })
  }, [session])

  const onDragEnd = useCallback((moved: boolean) => {
    if (!session) return
    const drag = dragRef.current
    dragRef.current = null
    if (drag === null) return
    if (moved) {
      const result = session.commitPreview(drag.txn, 'move dimension text')
      if (!result.ok) reject(result.message)
    } else {
      session.cancelPreview(drag.txn)
    }
  }, [session, reject])

  return useMemo<DimensionTool>(() => ({
    mode,
    placing,
    picked,
    repick,
    active: mode || placing || repick !== null,
    prompt: placing
      ? DIMENSION_PLACING_PROMPT
      : picked
        ? DIMENSION_PICK_SECOND_PROMPT
        : mode
          ? DIMENSION_PICK_PROMPT
          : null,
    anchorHover,
    armedPick,
    start,
    cancel,
    onAnchorHover,
    onAnchorPick,
    onTextMove,
    onPlace,
    startRepick,
    onDragStart,
    onDragMove,
    onDragEnd,
  }), [
    mode, placing, picked, repick, anchorHover, armedPick,
    start, cancel, onAnchorHover, onAnchorPick, onTextMove, onPlace,
    startRepick, onDragStart, onDragMove, onDragEnd,
  ])
}
