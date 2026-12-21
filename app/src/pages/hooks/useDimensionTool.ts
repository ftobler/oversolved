// The Drawing Dimension tool: arm through a view check, collect up to two
// anchors (or one circle for a diameter, one arc for a radius), preview the
// dimension at the text point and commit it as one undo entry for the gesture;
// a drag later moves only its text. The hook owns the preview transaction; the
// page owns selection, the edit card and the canvas wiring.
//
// Re-picking a note leader or a centre mark also lives here for now: it shares
// one RepickState and one handleAnchorPick branch with a dimension's anchor
// re-pick. Moving those two to the note and centre-mark hooks is a later
// change, not this one.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor, DimKind, DrawingDoc } from '@/types/generated/drawing'
import type {
  DrawingAnchorHover,
  DrawingAnchorResult,
  DrawingAnchorShape,
  DrawingSnapOptions,
  DrawingSnapResult,
} from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import {
  kindForPlacement,
  obliqueRadialReject,
  radialKindForAnchorShape,
  samePlacementKind,
  type PlacementKind,
} from '@/drawing/dimensionPlacement'
import { dimensionView, featureById } from '@/drawing/viewModel'
import { hasViewOnSheet } from '@/session/drawingCommandSpecs'
import { CENTRE_MARK_REJECT } from './useCentreMarkTool'

export const DIMENSION_PICK_PROMPT = 'Pick an edge or point in a view'
export const DIMENSION_PICK_SECOND_PROMPT = 'Pick a second element in the same view, or click empty paper for its length'
export const DIMENSION_PLACING_PROMPT = 'Place the dimension text'

/** Soft snapping reaches this many screen pixels around the proposed text. */
export const DIMENSION_SNAP_PIXELS = 8

function isCircleOrArc(shape: DrawingAnchorShape | undefined): boolean {
  return shape === 'circle' || shape === 'arc'
}

function samePoint(a: readonly [number, number], b: readonly [number, number]): boolean {
  return Math.abs(a[0] - b[0]) <= 1e-9 && Math.abs(a[1] - b[1]) <= 1e-9
}

function sameGuide(a: DrawingSnapResult | null, b: DrawingSnapResult | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  if (!samePoint(a.at, b.at)) return false
  if (a.kind === null || b.kind === null) {
    if (a.kind !== b.kind) return false
  } else if ('grid' in a.kind && 'grid' in b.kind) {
    if (a.kind.grid.steps !== b.kind.grid.steps) return false
  } else if ('align' in a.kind && 'align' in b.kind) {
    if (a.kind.align.other !== b.kind.align.other) return false
  } else {
    return false
  }
  if (a.guide === null || b.guide === null) return a.guide === b.guide
  return samePoint(a.guide[0], b.guide[0]) && samePoint(a.guide[1], b.guide[1])
}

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
  kind: PlacementKind
  // The view-local text point last written into the preview, so an unchanged
  // move does not write a second mutation for the same position.
  written: [number, number]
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
  // The active snap guide while placing or dragging dimension text.
  snapGuide: DrawingSnapResult | null
  // The grid step label shown in the hint line while a grid snap holds.
  snapLabel: string | null
  start(): boolean
  cancel(): boolean
  onAnchorHover(pick: string | null, at?: [number, number]): void
  onAnchorPick(pick: string | null, at: [number, number]): void
  onTextMove(at: [number, number], options?: DrawingSnapOptions): void
  onPlace(at: [number, number], options?: DrawingSnapOptions): void
  startRepick(kind: RepickState['kind'], id: string, view: string, which?: 'a' | 'b'): void
  onDragStart(id: string, at: [number, number]): void
  onDragMove(at: [number, number], options?: DrawingSnapOptions): void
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
  const [snapGuide, setSnapGuide] = useState<DrawingSnapResult | null>(null)
  const modeRef = useRef(false)
  const repickRef = useRef<RepickState | null>(null)
  const picksRef = useRef<AnchorPick[]>([])
  const armedRef = useRef<ArmedDimension | null>(null)
  const txnRef = useRef<DimensionTxn | null>(null)
  const dragRef = useRef<DimensionDrag | null>(null)
  const snapGuideRef = useRef<DrawingSnapResult | null>(null)

  const updateGuide = useCallback((next: DrawingSnapResult | null) => {
    if (sameGuide(snapGuideRef.current, next)) return
    snapGuideRef.current = next
    setSnapGuide(next)
  }, [])

  // The snap runs in Rust over the measured anchors; Alt or a zero scale
  // bypasses it and a free answer leaves no guide.
  const snapSheetPoint = useCallback((
    id: string,
    sheet: [number, number],
    options?: DrawingSnapOptions,
  ): DrawingSnapResult | null => {
    if (!session || !options || options.alt) return null
    if (!Number.isFinite(options.mmPerPx) || options.mmPerPx <= 0) return null
    const tol = options.mmPerPx * DIMENSION_SNAP_PIXELS
    const result = session.handle.snapDimensionText(id, sheet[0], sheet[1], tol)
    return result.kind === null ? null : result
  }, [session])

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
    updateGuide(null)
    return wasActive
  }, [session, updateGuide])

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
    updateGuide(null)
  }, [updateGuide])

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
      // the deciding point is too; only the stored text is view-local. The
      // engine judges the point against the anchors' model geometry (an
      // axonometric view measures along model axes); the sheet rule stands in
      // while the view has no projection yet.
      const kind: PlacementKind = armed.fixedKind !== undefined
        ? { kind: armed.fixedKind }
        : session.handle.dimensionKindAt(armed.view, armed.a, armed.b, at[0], at[1])
          ?? kindForPlacement(armed.aPoint, armed.bPoint, at)
      const existing = txnRef.current
      if (existing !== null) {
        if (samePlacementKind(existing.kind, kind)) return existing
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
        kind: kind.kind,
        ...(kind.along !== undefined ? { along: kind.along } : {}),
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
        updateGuide(null)
        return null
      }
      const info: DimensionTxn = { txn: started.id, id: added.createdIds[0], view: armed.view, kind, written: local }
      txnRef.current = info
      return info
    },
    [session, reject, updateGuide],
  )

  const onTextMove = useCallback((at: [number, number], options?: DrawingSnapOptions) => {
    if (!session) return
    const info = ensureDimensionTxn(at)
    const armed = armedRef.current
    if (!info || armed === null) return
    const snapped = snapSheetPoint(info.id, at, options)
    updateGuide(snapped)
    const target = snapped?.at ?? at
    const local: [number, number] = [target[0] - armed.origin[0], target[1] - armed.origin[1]]
    if (samePoint(local, info.written)) return
    session.preview({
      type: 'move_dimension_text',
      target: `@${info.id}`,
      to: local,
    })
    info.written = local
  }, [session, ensureDimensionTxn, snapSheetPoint, updateGuide])

  const onPlace = useCallback((at: [number, number], options?: DrawingSnapOptions) => {
    if (!session) return
    const info = ensureDimensionTxn(at)
    if (info === null) {
      cancel()
      return
    }
    const armed = armedRef.current
    if (armed !== null) {
      const snapped = snapSheetPoint(info.id, at, options)
      const target = snapped?.at ?? at
      const local: [number, number] = [target[0] - armed.origin[0], target[1] - armed.origin[1]]
      if (!samePoint(local, info.written)) {
        session.preview({
          type: 'move_dimension_text',
          target: `@${info.id}`,
          to: local,
        })
        info.written = local
      }
    }
    updateGuide(null)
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
  }, [session, ensureDimensionTxn, snapSheetPoint, updateGuide, cancel, reject, select])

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
    // A centre-mark re-pick refuses anything but a circle, an arc or a
    // cylinder edge.
    if (repickRef.current?.kind === 'centre_mark' && result.centre_mark === undefined && !isCircleOrArc(result.shape)) {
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
          ?? (isCircleOrArc(result.shape) ? { ...result.anchor, role: 'center' as const } : null)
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
      if (activeRepick.kind === 'dimension') {
        const refusal = obliqueRadialReject(result.shape)
        const existing = featureById(session.doc(), activeRepick.id)
        const radial = existing?.kind === 'dimension'
          && (existing.dimension.kind === 'radius' || existing.dimension.kind === 'diameter')
          && (existing.dimension.space ?? result.space_default ?? '2d') === '2d'
        if (refusal !== null && radial) {
          reject(refusal)
          return
        }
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
      const radialKind = radialKindForAnchorShape(result.shape, result.space_default ?? '2d')
      if (radialKind === null) {
        const refusal = obliqueRadialReject(result.shape)
        if (refusal !== null) {
          reject(refusal)
          return
        }
      }
      setArmedPick(pick)
      seedAnchors(result.view, result.anchor)
      if (radialKind !== null) {
        armDimension({
          view: result.view,
          a: result.anchor,
          fixedKind: radialKind,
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
    updateGuide(null)
    select(id)
  }, [session, doc, closeEdit, reject, select, updateGuide])

  const onDragMove = useCallback((at: [number, number], options?: DrawingSnapOptions) => {
    if (!session) return
    const drag = dragRef.current
    if (drag === null) return
    const raw: [number, number] = [at[0] + drag.grab[0], at[1] + drag.grab[1]]
    const snapped = snapSheetPoint(drag.id, raw, options)
    updateGuide(snapped)
    const target = snapped?.at ?? raw
    session.preview({
      type: 'move_dimension_text',
      target: `@${drag.id}`,
      to: [target[0] - drag.origin[0], target[1] - drag.origin[1]],
    })
  }, [session, snapSheetPoint, updateGuide])

  const onDragEnd = useCallback((moved: boolean) => {
    updateGuide(null)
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
  }, [session, reject, updateGuide])

  const snapLabel = snapGuide !== null && snapGuide.kind !== null && 'grid' in snapGuide.kind
    ? String(snapGuide.kind.grid.steps)
    : null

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
    snapGuide,
    snapLabel,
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
    mode, placing, picked, repick, anchorHover, armedPick, snapGuide, snapLabel,
    start, cancel, onAnchorHover, onAnchorPick, onTextMove, onPlace,
    startRepick, onDragStart, onDragMove, onDragEnd,
  ])
}
