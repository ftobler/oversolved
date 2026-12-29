// Dragging one side of a dimension to another element. Over an element the
// dimension's own kind can measure, a preview already shows the new lines and
// value; anywhere else the preview is dropped, so the document is always either
// as it was or with that one side re-picked. A drag that ends elsewhere leaves
// nothing behind. The page owns selection, the edit card and the canvas wiring.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { Anchor, DimensionDef, DrawingDoc, DrawingMutation } from '@/types/generated/drawing'
import type {
  DrawingAnchorHover,
  DrawingAnchorResult,
  DrawingDimensionRow,
  DrawingGrabPoint,
  DrawingGrabShapes,
} from '@/drawing/engine'
import { anchorHoverOf } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import { cutEdgeRole, cutPointOf, dimensionPickOf, sameAnchor, sideTakes } from '@/drawing/dimensionPlacement'
import { holdAngle } from '@/drawing/holdAngle'
import { dimensionView, featureById } from '@/drawing/viewModel'

/** What the dimension shows: enough to tell a new place from the old one. */
interface Shown {
  row: DrawingDimensionRow | undefined
  shapes: DrawingGrabShapes | null
}

interface DragState {
  id: string
  view: string
  def: DimensionDef
  point: DrawingGrabPoint
  // The dimension before the drag.
  before: Shown
  // The last anchor tried, and the open preview if it was usable.
  tried: Anchor | null
  txn: string | null
}

export interface DimensionEndDragOptions {
  session: DrawingSession | null
  doc: DrawingDoc | null
  seedAnchors: (view: string, anchor: Anchor) => void
  closeEdit: (commit: boolean) => void
  select: (id: string) => void
  reject: (message: string) => void
}

export interface DimensionEndDrag {
  // The element the dragged side would land on.
  anchorHover: DrawingAnchorHover | null
  // The dragged dimension's own pick, which would hide the element under it.
  ownPicks: readonly string[]
  onDragStart(id: string, point: DrawingGrabPoint): void
  // The element under the pointer and the pointer's sheet point.
  onDragMove(pick: string | null, at: [number, number]): void
  onDragEnd(moved: boolean): void
}

const NO_PICKS: readonly string[] = []

export function useDimensionEndDrag(options: DimensionEndDragOptions): DimensionEndDrag {
  const { session, doc, seedAnchors, closeEdit, select, reject } = options
  const dragRef = useRef<DragState | null>(null)
  const [anchorHover, setAnchorHover] = useState<DrawingAnchorHover | null>(null)
  const [ownPicks, setOwnPicks] = useState<readonly string[]>(NO_PICKS)

  const onDragStart = useCallback((id: string, point: DrawingGrabPoint) => {
    if (!session || !doc) return
    if (featureById(doc, id)?.kind !== 'dimension') return
    closeEdit(true)
    // The card may just have written the dimension.
    const feature = featureById(session.doc(), id)
    if (feature?.kind !== 'dimension') return
    dragRef.current = {
      id,
      view: dimensionView(feature),
      def: feature.dimension,
      point,
      before: shown(session, id),
      tried: null,
      txn: null,
    }
    setOwnPicks([`d:${id}`])
    select(id)
  }, [session, doc, closeEdit, select])

  const springBack = useCallback((drag: DragState) => {
    if (drag.txn !== null) session?.cancelPreview(drag.txn)
    drag.txn = null
  }, [session])

  // Previews the dimension with its side on `anchor`, and leaves the preview open
  // only if the dimension can measure that.
  const land = useCallback((drag: DragState, anchor: Anchor) => {
    const started = session?.beginPreview()
    if (!session || !started?.ok || started.id === undefined) return
    drag.txn = started.id
    const applied = repick(drag, anchor).every(mutation => session.preview(mutation).ok)
    if (!applied || !isUsable(drag, shown(session, drag.id))) {
      springBack(drag)
      return
    }
    // The new edge may lean far from the old one: from here on its own
    // direction names the wedge.
    holdAngle(session, drag.id)
  }, [session, springBack])

  const onDragMove = useCallback((pick: string | null, at: [number, number]) => {
    const drag = dragRef.current
    if (!session || drag === null) return
    const answer = pick === null ? null : session.handle.anchorAt(pick, at[0], at[1])
    const result = answer === null ? null : wholeElement(drag.def, answer)
    const candidate = result === null ? null : dimensionPickOf(result)
    if (pick === null || result === null || candidate === null || result.view !== drag.view) {
      springBack(drag)
      drag.tried = null
      setAnchorHover(null)
      return
    }
    // Moving along one element answers the same anchor again and again.
    if (drag.tried === null || !sameAnchor(drag.tried, result.anchor)) {
      springBack(drag)
      drag.tried = result.anchor
      const { own, other } = sidesOf(drag)
      const paired = drag.def.b !== undefined
      if (
        sideTakes(drag.def.kind, paired, candidate)
        && !(own !== undefined && sameAnchor(own, result.anchor))
        && !(other !== undefined && sameAnchor(other, result.anchor))
      ) {
        // A mark's stored reference can be older than this projection. It
        // already has its answer, which seeding would overwrite.
        if (session.handle.pickInfo(pick)?.kind !== 'centre_mark') seedAnchors(drag.view, result.anchor)
        land(drag, result.anchor)
      }
    }
    setAnchorHover(drag.txn === null ? null : anchorHoverOf(pick, result))
  }, [session, seedAnchors, springBack, land])

  const onDragEnd = useCallback((moved: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    setAnchorHover(null)
    setOwnPicks(NO_PICKS)
    if (!session || drag === null || drag.txn === null) return
    if (!moved) {
      springBack(drag)
      return
    }
    const result = session.commitPreview(drag.txn, 'move dimension side')
    if (!result.ok) reject(result.message)
  }, [session, springBack, reject])

  return useMemo<DimensionEndDrag>(() => ({
    anchorHover,
    ownPicks,
    onDragStart,
    onDragMove,
    onDragEnd,
  }), [anchorHover, ownPicks, onDragStart, onDragMove, onDragEnd])
}

function shown(session: DrawingSession, id: string): Shown {
  return {
    row: session.handle.dimensions().find(row => row.id === id),
    shapes: session.handle.grabShapes(id),
  }
}

/** The element itself where the dimension can mean nothing else. A small circle
 *  answers with its centre wherever it is touched, but a radius or a diameter
 *  measures the circle; a line answers with a point near its ends and middle,
 *  but an angle measures the line. */
function wholeElement({ kind }: DimensionDef, result: DrawingAnchorResult): DrawingAnchorResult {
  const { role } = result.anchor
  const cutEdge = kind === 'angle' && cutPointOf(role) !== undefined ? cutEdgeRole(role) : undefined
  // Its point does not say whether it is straight; the engine refuses a curve.
  if (cutEdge !== undefined) return { ...result, shape: 'line', anchor: { ...result.anchor, role: cutEdge } }
  const meant = kind === 'angle'
    ? role === 'start' || role === 'end' || role === 'mid'
    : (kind === 'radius' || kind === 'diameter') && role === 'center'
  return meant ? { ...result, anchor: { ...result.anchor, role: 'whole' } } : result
}

/** The dragged side's own anchor and the one that stays. The length of one line
 *  stores a single anchor, whose two ends are its sides. */
function sidesOf({ def, point }: DragState): { own?: Anchor; other?: Anchor } {
  if (point.keeps !== undefined) {
    const end = point.slot === 'a' ? 'start' : 'end'
    return { own: { ...def.a, role: cutEdgeRole(def.a.role, end) ?? end }, other: point.keeps }
  }
  return point.slot === 'a' ? { own: def.a, other: def.b } : { own: def.b, other: def.a }
}

function repick({ id, point }: DragState, anchor: Anchor): DrawingMutation[] {
  const which = point.slot === 'a' ? 'a' : 'b'
  const reattach = (slot: 'a' | 'b', to: Anchor): DrawingMutation =>
    ({ type: 'reattach_anchor', target: `@${id}`, which: slot, anchor: to })
  return [
    ...(point.keeps === undefined ? [] : [reattach(which === 'a' ? 'b' : 'a', point.keeps)]),
    reattach(which, anchor),
  ]
}

/** Whether the previewed dimension measures something new. One whose other side
 *  is lost cannot tell yet: it stays red until that side is dragged too. */
function isUsable(drag: DragState, { row, shapes }: Shown): boolean {
  const { before } = drag
  if (row === undefined) return false
  if (row.status !== 'ok') {
    return row.lost === true && before.row?.lost === true && sidesOf(drag).other !== undefined
  }
  // Two points one over the other are no distance.
  if (row.value !== undefined && Math.abs(row.value) <= 1e-9) return false
  return before.row?.status !== 'ok' || row.value !== before.row.value || !samePlaces(shapes, before.shapes)
}

function samePlaces(a: DrawingGrabShapes | null, b: DrawingGrabShapes | null): boolean {
  if (a === null || b === null || a.points.length !== b.points.length) return false
  return a.points.every(({ at }, index) => {
    const other = b.points[index]!.at
    return Math.hypot(at[0] - other[0], at[1] - other[1]) <= 1e-6
  })
}
