// PURE LOGIC -- no Three.js, no React refs, no R3F hooks.
// This file must be importable in a plain vitest test without a DOM.
import type { PlaneTransform, SketchData } from '@/types/cad'
import { builtinPlaneTransform, projectWorldToSketch } from '@/utils/geometry/partSnapProjection'
import { normalizePlaneQuery } from '@/kernel/solverConstants'

/** The last frame a sketch (or plane) resolved to, kept beside the solve
 *  results so it outlives a single solve. `plane` is the query it was solved
 *  for, so a re-pick to another plane cannot draw the sketch on the old one. */
export interface RememberedSketchFrame {
  plane_transform: NonNullable<SketchData['plane_transform']>
  originLocal?: [number, number]
  plane?: string
}

/** A sketch frame the viewport can place a group on. */
export interface ResolvedSketchFrame {
  plane_transform: NonNullable<SketchData['plane_transform']>
  originLocal: [number, number]
}

/** A frame with no local origin attached yet: derive it when returned. */
function frameWithDerivedOrigin(plane_transform: PlaneTransform): ResolvedSketchFrame {
  return {
    plane_transform,
    originLocal: projectWorldToSketch([0, 0, 0], plane_transform),
  }
}

/**
 * The frame a sketch draws on, in this order: this solve's own frame; then, for
 * a result that ran but carries no frame (the plane pick broke) while the
 * sketch is not being edited, the frame stored at the end of its edit before
 * the last one the session saw; then, for no result at all, the session's last
 * frame before the stored one; then the builtin the query names, else nothing.
 * While the sketch is the open edit neither the stored edit-time preview nor
 * the session's remembered frame draws it; only this edit's solve frame or the
 * builtin its query names can, so a cleared or broken plane shows nothing.
 *
 * An absent or empty plane query has no frame at all: nothing solves it, and
 * no remembered or stored frame can stand in, because those belong to an
 * earlier plane pick. There is deliberately no identity fallback either. A face
 * or user-plane sketch whose frame cannot be resolved is not drawn at the world
 * origin: drawing it there is the spring-back bug, not a sensible default.
 *
 * A remembered frame is used only when it was resolved for the plane the sketch
 * names now. The same pick failing later keeps its last correct position, but a
 * re-pick to another plane never draws the sketch where the old plane was: the
 * remembered frame belongs to a position known to be wrong. A plane change
 * clears the stored `edit_frame` for the same reason.
 *
 * The two middle rungs differ on purpose. A failed solve (the plane pick broke)
 * is drawn where the user last edited the sketch, not where a later upstream
 * move left it. A missing result (a pruned window, a pending solve, a rollback)
 * keeps the session's frame first so the sketch never jumps to an older
 * edit-time position for the solve's duration.
 *
 * `originLocal` always belongs to the frame it is returned with, so a remembered
 * origin can never be paired with a fresh transform.
 */
export function sketchFrame(
  result: Pick<SketchData, 'plane_transform' | 'originLocal'> | undefined,
  remembered: RememberedSketchFrame | undefined,
  planeQuery: string | undefined,
  editFrame?: PlaneTransform,
  editing = false,
): ResolvedSketchFrame | undefined {
  // A sketch with no plane pick (or a whitespace-only one) is unplaced: the
  // kernel skips it and nothing draws, whatever frame an earlier pick left in
  // memory or in the document.
  if (planeQuery === undefined || planeQuery.trim() === '') return undefined
  if (result?.plane_transform) {
    return {
      plane_transform: result.plane_transform,
      originLocal: result.originLocal ?? projectWorldToSketch([0, 0, 0], result.plane_transform),
    }
  }
  const rememberedFrame = !editing && remembered?.plane_transform
    && normalizePlaneQuery(remembered.plane) === normalizePlaneQuery(planeQuery)
    ? {
      plane_transform: remembered.plane_transform,
      originLocal: remembered.originLocal
        ?? projectWorldToSketch([0, 0, 0], remembered.plane_transform),
    }
    : undefined
  const storedFrame = !editing && editFrame ? frameWithDerivedOrigin(editFrame) : undefined
  if (result !== undefined) {
    return storedFrame ?? rememberedFrame ?? builtinFallback(planeQuery)
  }
  return rememberedFrame ?? storedFrame ?? builtinFallback(planeQuery)
}

function builtinFallback(planeQuery: string): ResolvedSketchFrame | undefined {
  const builtin = builtinPlaneTransform(planeQuery)
  return builtin ? frameWithDerivedOrigin(builtin) : undefined
}
