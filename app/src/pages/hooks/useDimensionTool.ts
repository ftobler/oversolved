// The Drawing Dimension tool: arm through a view check, then work like the
// part sketcher's Dimension tool. Pick element A and, when A alone is
// dimensionable, the dimension hangs at the cursor at once; the next click
// either picks element B in the same view (the kind is re-inferred for the
// pair) or, on empty paper, places it. With A and B the next click anywhere
// places. The kind follows the picks and the cursor through
// `inferDrawingDimension`, and the whole gesture banks one undo entry. A
// placement opens the new dimension's card and leaves the tool armed; the next
// dimension's first pick commits that card, so a run of dimensions never needs
// its OK button. A drag later moves only the text. The hook owns the preview
// transaction; the page owns selection, the edit card and the canvas wiring.
//
// Re-picking a note leader or a centre mark also lives here for now: it shares
// one RepickState and one handleAnchorPick branch with a dimension's anchor
// re-pick. Moving those two to the note and centre-mark hooks is a later
// change, not this one.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor, DrawingDoc } from '@/types/generated/drawing'
import type {
  DrawingAnchorHover,
  DrawingAnchorResult,
  DrawingAnchorShape,
  DrawingSnapOptions,
  DrawingSnapResult,
  DrawingSnapSegment,
} from '@/drawing/engine'
import { isAlignSnap } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import {
  dimensionPickOf,
  inferDrawingDimension,
  obliqueRadialReject,
  sameAnchor,
  samePlacementKind,
  type DrawingDimensionInference,
  type DrawingDimensionPick,
  type PlacementKind,
} from '@/drawing/dimensionPlacement'
import { isRepeatPress, type PlacedPress } from '@/drawing/repeatPress'
import { dimensionView, featureById } from '@/drawing/viewModel'
import { hasViewOnSheet } from '@/session/drawingCommandSpecs'
import { CENTRE_MARK_REJECT } from './useCentreMarkTool'

export const DIMENSION_PICK_PROMPT = 'Pick an edge, a point or a circle'
// A alone is dimensionable and hangs at the cursor; B is still optional.
export const DIMENSION_HANGING_PROMPT = 'Place the dimension, or pick a second element'
// A alone (a point) measures nothing yet.
export const DIMENSION_PICK_SECOND_PROMPT = 'Pick a second element'
export const DIMENSION_PLACING_PROMPT = 'Place the dimension'

/** Soft snapping reaches this many screen pixels around the proposed text. */
export const DIMENSION_SNAP_PIXELS = 8

function isCircleOrArc(shape: DrawingAnchorShape | undefined): boolean {
  return shape === 'circle' || shape === 'arc'
}

function samePoint(a: readonly [number, number], b: readonly [number, number]): boolean {
  return Math.abs(a[0] - b[0]) <= 1e-9 && Math.abs(a[1] - b[1]) <= 1e-9
}

function sameSegment(a: DrawingSnapSegment | null, b: DrawingSnapSegment | null): boolean {
  if (a === null || b === null) return a === b
  return samePoint(a[0], b[0]) && samePoint(a[1], b[1])
}

function sameGuide(a: DrawingSnapResult | null, b: DrawingSnapResult | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  if (!samePoint(a.at, b.at)) return false
  if (isAlignSnap(a.kind) || isAlignSnap(b.kind)) {
    if (!isAlignSnap(a.kind) || !isAlignSnap(b.kind)) return false
    if (a.kind.align.other !== b.kind.align.other) return false
  } else if (a.kind !== b.kind) {
    return false
  }
  return sameSegment(a.guide, b.guide) && sameSegment(a.centre_guide, b.centre_guide)
}

/** One element the dimension tool has collected: the inference's view of it
 *  plus the canvas pick that lights it and the view it belongs to. */
interface AnchorPick extends DrawingDimensionPick {
  pick: string
  view: string
  origin: [number, number]
  axonometric: boolean
}

function sameOptionalAnchor(a: Anchor | undefined, b: Anchor | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return sameAnchor(a, b)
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
  // The second anchor the preview was added with; a pick that adds or drops
  // it replaces the preview like a kind change.
  b?: Anchor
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
  beginEdit: (id: string) => void
  reject: (message: string) => void
}

export interface DimensionTool {
  // Collecting anchors: clicks go to onAnchorPick.
  mode: boolean
  // A dimension hangs at the cursor: moves go to onTextMove.
  placing: boolean
  picked: boolean
  repick: RepickState | null
  active: boolean
  prompt: string | null
  // The anchor the pointer is over while collecting or re-picking, resolved
  // through anchorAt so the preview matches the click.
  anchorHover: DrawingAnchorHover | null
  // The picks of the dimension gesture (A, then B), kept lit until it commits
  // or is cancelled.
  armedPicks: readonly string[]
  // The hanging preview's own canvas pick: the dimension line runs through
  // the cursor, so the canvas must not hit it or a click on B would land on
  // the preview instead.
  previewPick: string | null
  // The active snap guide while placing or dragging dimension text.
  snapGuide: DrawingSnapResult | null
  start(): boolean
  // Ends the tool, dropping every pick and the preview.
  cancel(): boolean
  // Escape's first step: drop the picks and the preview and keep the tool
  // armed. False when there was nothing to drop, so the next press ends the
  // tool through cancel.
  escape(): boolean
  onAnchorHover(pick: string | null, at?: [number, number]): void
  onAnchorPick(pick: string | null, at: [number, number], options?: DrawingSnapOptions): void
  onTextMove(at: [number, number], options?: DrawingSnapOptions): void
  onPlace(at: [number, number], options?: DrawingSnapOptions): void
  startRepick(kind: RepickState['kind'], id: string, view: string, which?: 'a' | 'b'): void
  onDragStart(id: string, at: [number, number]): void
  onDragMove(at: [number, number], options?: DrawingSnapOptions): void
  onDragEnd(moved: boolean): void
}

export function useDimensionTool(options: DimensionToolOptions): DimensionTool {
  const { session, doc, sheetId, seedAnchors, labelOf, closeEdit, select, beginEdit, reject } = options
  const [mode, setMode] = useState(false)
  const [placing, setPlacing] = useState(false)
  const [repick, setRepick] = useState<RepickState | null>(null)
  const [anchorHover, setAnchorHover] = useState<DrawingAnchorHover | null>(null)
  // The collected picks' canvas ids, which also say how many there are.
  const [armedPicks, setArmedPicks] = useState<readonly string[]>([])
  const [snapGuide, setSnapGuide] = useState<DrawingSnapResult | null>(null)
  const modeRef = useRef(false)
  const repickRef = useRef<RepickState | null>(null)
  const picksRef = useRef<AnchorPick[]>([])
  // A dimension hangs at the cursor: the picks name one (A alone was
  // dimensionable, or B is in).
  const placingRef = useRef(false)
  const txnRef = useRef<DimensionTxn | null>(null)
  // The hanging preview's canvas pick, published so the canvas lets clicks
  // through it to the geometry underneath.
  const [previewPick, setPreviewPick] = useState<string | null>(null)
  const setTxn = useCallback((next: DimensionTxn | null) => {
    txnRef.current = next
    setPreviewPick(next === null ? null : `d:${next.id}`)
  }, [])
  const dragRef = useRef<DimensionDrag | null>(null)
  const placedRef = useRef<PlacedPress | null>(null)
  const snapGuideRef = useRef<DrawingSnapResult | null>(null)

  const updateGuide = useCallback((next: DrawingSnapResult | null) => {
    if (sameGuide(snapGuideRef.current, next)) return
    snapGuideRef.current = next
    setSnapGuide(next)
  }, [])

  // The snap runs in Rust over the measured anchors; Alt or a zero scale
  // bypasses it and an answer with neither axis snapped leaves no guide.
  const snapSheetPoint = useCallback((
    id: string,
    sheet: [number, number],
    options?: DrawingSnapOptions,
  ): DrawingSnapResult | null => {
    if (!session || !options || options.alt) return null
    if (!Number.isFinite(options.mmPerPx) || options.mmPerPx <= 0) return null
    const tol = options.mmPerPx * DIMENSION_SNAP_PIXELS
    const result = session.handle.snapDimensionText(id, sheet[0], sheet[1], tol)
    return result.kind === null && result.centre_guide === null ? null : result
  }, [session])

  // Publish the pick set: which picks are lit, whether clicks still collect
  // anchors (fewer than two picks) and whether a dimension hangs.
  const setPicks = useCallback((picks: AnchorPick[], hanging: boolean) => {
    picksRef.current = picks
    placingRef.current = hanging
    const collecting = picks.length < 2
    modeRef.current = collecting
    setMode(collecting)
    setPlacing(hanging)
    setArmedPicks(picks.map(pick => pick.pick))
  }, [])

  const dropPreview = useCallback(() => {
    const txn = txnRef.current
    if (session && txn) session.cancelPreview(txn.txn)
    setTxn(null)
    updateGuide(null)
  }, [session, updateGuide, setTxn])

  const cancel = useCallback((): boolean => {
    const wasActive = modeRef.current || placingRef.current || txnRef.current !== null || repickRef.current !== null
    dropPreview()
    setPicks([], false)
    modeRef.current = false
    setMode(false)
    repickRef.current = null
    setRepick(null)
    setAnchorHover(null)
    return wasActive
  }, [dropPreview, setPicks])

  // Back to the armed tool with nothing picked.
  const dropPicks = useCallback(() => {
    dropPreview()
    setPicks([], false)
    setAnchorHover(null)
  }, [dropPreview, setPicks])

  const escape = useCallback((): boolean => {
    if (repickRef.current !== null || (picksRef.current.length === 0 && txnRef.current === null)) return false
    dropPicks()
    return true
  }, [dropPicks])

  const start = useCallback((): boolean => {
    cancel()
    if (!hasViewOnSheet(doc, sheetId)) {
      reject('add a view to dimension')
      return false
    }
    closeEdit(true)
    setPicks([], false)
    return true
  }, [cancel, doc, sheetId, reject, closeEdit, setPicks])

  // What the picks name with the text at sheet point `at`. The engine judges
  // a point pair against the anchors' model geometry in an axonometric view;
  // a principal view takes the sketcher's sheet box rule.
  const inferAt = useCallback((picks: readonly AnchorPick[], at: [number, number]): DrawingDimensionInference => {
    const first = picks[0]
    if (first === undefined) return { status: 'wait' }
    return inferDrawingDimension(picks, at, {
      axonometric: first.axonometric,
      ...(session && {
        engineKind: (a: Anchor, b: Anchor | undefined) =>
          session.handle.dimensionKindAt(first.view, a, b, at[0], at[1]),
      }),
    })
  }, [session])

  // The preview for the current picks at the text point: one undo entry for
  // the whole gesture, the kind decided by where the text is.
  const ensureDimensionTxn = useCallback(
    (at: [number, number]): DimensionTxn | null => {
      if (!session || !placingRef.current) return null
      const picks = picksRef.current
      const first = picks[0]
      if (first === undefined) return null
      const inferred = inferAt(picks, at)
      if (inferred.status !== 'hang') return null
      const { kind, a, b } = inferred
      const local: [number, number] = [at[0] - first.origin[0], at[1] - first.origin[1]]
      // A move or a pick that changes the kind (or the anchors) replaces the
      // still-uncommitted preview: nothing was recorded, so the gesture still
      // banks one entry. The anchor points are absolute sheet points, so the
      // deciding point is too; only the stored text is view-local.
      const existing = txnRef.current
      if (existing !== null) {
        if (samePlacementKind(existing.kind, kind) && sameOptionalAnchor(existing.b, b)) return existing
        session.cancelPreview(existing.txn)
        setTxn(null)
      }
      const started = session.beginPreview()
      if (!started.ok || started.id === undefined) {
        reject(started.ok ? 'The dimension could not be placed.' : started.message)
        return null
      }
      const added = session.preview({
        type: 'add_dimension',
        view: `@${first.view}`,
        kind: kind.kind,
        ...(kind.along !== undefined ? { along: kind.along } : {}),
        a,
        ...(b !== undefined ? { b } : {}),
        text_at: local,
      })
      if (!added.ok || added.createdIds[0] === undefined) {
        session.cancelPreview(started.id)
        reject(added.ok ? 'The dimension could not be placed.' : added.message)
        // A refused second pick keeps the first, as an inference refusal
        // does; A's preview returns on the next move.
        const earlier = picks.slice(0, -1)
        if (earlier.length > 0) setPicks(earlier, inferAt(earlier, at).status === 'hang')
        else dropPicks()
        return null
      }
      const info: DimensionTxn = {
        txn: started.id,
        id: added.createdIds[0],
        view: first.view,
        kind,
        ...(b !== undefined && { b }),
        written: local,
      }
      setTxn(info)
      return info
    },
    [session, inferAt, reject, dropPicks, setPicks, setTxn],
  )

  // Move the hanging text to the (snapped) point; the raw point already
  // decided the kind.
  const writeText = useCallback((info: DimensionTxn, at: [number, number], options?: DrawingSnapOptions) => {
    const first = picksRef.current[0]
    if (!session || first === undefined) return
    const snapped = snapSheetPoint(info.id, at, options)
    updateGuide(snapped)
    const target = snapped?.at ?? at
    const local: [number, number] = [target[0] - first.origin[0], target[1] - first.origin[1]]
    if (samePoint(local, info.written)) return
    session.preview({
      type: 'move_dimension_text',
      target: `@${info.id}`,
      to: local,
    })
    info.written = local
  }, [session, snapSheetPoint, updateGuide])

  const onTextMove = useCallback((at: [number, number], options?: DrawingSnapOptions) => {
    const info = ensureDimensionTxn(at)
    if (info !== null) writeText(info, at, options)
  }, [ensureDimensionTxn, writeText])

  const onPlace = useCallback((at: [number, number], options?: DrawingSnapOptions) => {
    if (!session) return
    const info = ensureDimensionTxn(at)
    if (info === null) {
      cancel()
      return
    }
    writeText(info, at, options)
    updateGuide(null)
    const committed = session.commitPreview(info.txn, 'add dimension')
    setTxn(null)
    // Back to the armed tool with nothing picked, ready for the next one.
    setPicks([], false)
    setAnchorHover(null)
    if (!committed.ok) {
      reject(committed.message)
      return
    }
    placedRef.current = { at, time: performance.now() }
    beginEdit(info.id)
  }, [session, ensureDimensionTxn, writeText, updateGuide, cancel, setPicks, setTxn, reject, beginEdit])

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

  const onAnchorPick = useCallback((pick: string | null, at: [number, number], options?: DrawingSnapOptions) => {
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
    if (picks.length === 0 && isRepeatPress(placedRef.current, at, performance.now(), options?.mmPerPx)) return
    const result: DrawingAnchorResult | null = pick === null ? null : session.handle.anchorAt(pick, at[0], at[1])
    const candidate = result !== null && result.origin !== undefined ? dimensionPickOf(result) : null
    if (pick === null || candidate === null || result === null || result.origin === undefined) {
      // Empty paper, or something no dimension anchors to (the title block, a
      // note, another dimension): it places the hanging dimension. With
      // nothing hanging, an empty click ends a tool that has no picks yet and
      // is ignored after a point; a click on an unanchorable element says so.
      if (placingRef.current) {
        onPlace(at, options)
        return
      }
      if (pick !== null && picks.length === 0) {
        reject('That element cannot be dimensioned.')
        return
      }
      if (picks.length === 0) cancel()
      return
    }
    const first = picks[0]
    if (first !== undefined && result.view !== first.view) {
      reject(`A dimension stays in one view: pick in ${labelOf(first.view)}.`)
      return
    }
    const next: AnchorPick[] = [...picks, {
      ...candidate,
      pick,
      view: result.view,
      origin: first?.origin ?? result.origin,
      axonometric: (result.space_default ?? '2d') === '3d',
    }]
    // A pick that names nothing measurable is refused and the earlier picks
    // stay: an oblique circle in a principal view, two concentric circles.
    const inferred = inferAt(next, at)
    if (inferred.status === 'refuse') {
      reject(inferred.message)
      return
    }
    // The first accepted pick starts the next dimension: the card still open
    // on the last one commits as its OK would, before any preview begins.
    if (first === undefined) closeEdit(true)
    seedAnchors(result.view, result.anchor)
    setAnchorHover(null)
    setPicks(next, inferred.status === 'hang')
    // The dimension hangs at once, at the pick point, so it shows without a
    // move; a second pick re-infers the open preview there.
    if (inferred.status === 'hang') onTextMove(at, options)
  }, [session, inferAt, onPlace, onTextMove, cancel, closeEdit, reject, seedAnchors, labelOf, setPicks])

  const startRepick = useCallback((kind: RepickState['kind'], id: string, view: string, which?: 'a' | 'b') => {
    const next: RepickState = kind === 'dimension'
      ? { kind, id, view, which: which ?? 'a' }
      : { kind, id, view }
    // A re-pick replaces any dimension gesture in progress.
    dropPreview()
    setPicks([], false)
    modeRef.current = false
    setMode(false)
    repickRef.current = next
    setRepick(next)
    setAnchorHover(null)
  }, [dropPreview, setPicks])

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

  const picked = armedPicks.length > 0
  return useMemo<DimensionTool>(() => ({
    mode,
    placing,
    picked,
    repick,
    active: mode || placing || repick !== null,
    prompt: repick !== null
      ? null
      : placing
        ? mode ? DIMENSION_HANGING_PROMPT : DIMENSION_PLACING_PROMPT
        : picked
          ? DIMENSION_PICK_SECOND_PROMPT
          : mode
            ? DIMENSION_PICK_PROMPT
            : null,
    anchorHover,
    armedPicks,
    previewPick,
    snapGuide,
    start,
    cancel,
    escape,
    onAnchorHover,
    onAnchorPick,
    onTextMove,
    onPlace,
    startRepick,
    onDragStart,
    onDragMove,
    onDragEnd,
  }), [
    mode, placing, picked, repick, anchorHover, armedPicks, previewPick, snapGuide,
    start, cancel, escape, onAnchorHover, onAnchorPick, onTextMove, onPlace,
    startRepick, onDragStart, onDragMove, onDragEnd,
  ])
}
