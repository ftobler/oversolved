import type { Mutation, PartDoc } from '@/types/cad'
import { warn, findSketchFeature } from './helpers'
import { applyPortedMutationReport } from '@/session/partMutationBridge'
import { offsetSidePlan, type OffsetSource } from '@/utils/geometry/offsetSide'
import { circumcircle, arcEndpointOrder } from '@/utils/geometry/arcFromPoints'

// The rect, n-gon, three-point arc and offset sugar is the Rust reducer's
// (`part-core/src/mutations/sketch/{sugar,offset}.rs`). These adapters keep the
// historical call shapes and print the reducer's warnings here, where the dev
// console is. The offset side rule stays on this side of the crossing because
// it needs the viewport's even-odd profile probe; its answer rides in the
// internal `sideFactors` payload field.

/** Print the warnings a sugar reducer reports (`{ warnings }`). A bridge
 *  refusal (a non-finite payload number) answers null and has warned itself. */
function printSugarWarnings(report: unknown): void {
  if (report === null || typeof report !== 'object') return
  const { warnings } = report as { warnings?: Array<{ message: string; detail: unknown }> }
  for (const { message, detail } of warnings ?? []) warn(message, detail)
}

/** Send one sugar mutation, omitting the absent optional fields: the Rust
 *  payload denies unknown keys, and `undefined` is dropped by the crossing.
 *  `object`, because the offset carries the internal `sideFactors` field the
 *  typed union does not name. */
function applySugar(doc: PartDoc, mutation: object): void {
  printSugarWarnings(applyPortedMutationReport(doc, mutation as Mutation))
}

export function applyAddRect(
  doc: PartDoc,
  featureId: string,
  p0: [number, number],
  p1: [number, number],
  p0Ref?: string | null,
  p1Ref?: string | null,
  entityIds?: readonly string[],
  dimensions?: boolean,
  construction?: boolean,
): void {
  applySugar(doc, {
    type: 'add_rect', featureId, p0, p1, p0Ref, p1Ref, entityIds, dimensions,
    ...(construction === true ? { construction: true } : {}),
  })
}

export function applyAddCenterRect(
  doc: PartDoc,
  featureId: string,
  center: [number, number],
  corner: [number, number],
  centerRef?: string | null,
  cornerRef?: string | null,
  entityIds?: readonly string[],
  dimensions?: boolean,
  construction?: boolean,
): void {
  applySugar(doc, {
    type: 'add_center_rect', featureId, center, corner, centerRef, cornerRef, entityIds, dimensions,
    ...(construction === true ? { construction: true } : {}),
  })
}

/** N-gon sugar: N line entities forming a closed coincident chain, a
 *  construction circumcircle, and a single `ngon` regularity constraint. The
 *  `ngon` constraint is expanded at solve time to equal-length + angle
 *  primitives plus the vertex-on-circle coupling, so the solver never sees a
 *  real `ngon` kind. */
export function applyAddNgon(
  doc: PartDoc,
  featureId: string,
  center: [number, number],
  corner: [number, number],
  sides: number,
  cornerRef?: string | null,
  centerRef?: string | null,
  entityIds?: readonly string[],
  dimensions?: boolean,
  construction?: boolean,
): void {
  applySugar(doc, {
    type: 'add_ngon', featureId, center, corner, sides, centerRef, cornerRef, entityIds, dimensions,
    ...(construction === true ? { construction: true } : {}),
  })
}

/** Which stored arc vertex key holds each given point of a three-point arc.
 *
 *  The arc is stored counter-clockwise, so a through point that sends
 *  start -> through -> end clockwise makes the given start the stored `end`
 *  and the given end the stored `start`. The reply names this so a caller can
 *  write `vertex:<sketch>:<arc>:<key>` without guessing. The reducer's own
 *  copy of this rule is `arc_endpoint_order` in `sketch/sugar.rs`. */
export function threePointArcVertexKeys(
  start: [number, number],
  through: [number, number],
  end: [number, number],
): { start: 'start' | 'end'; end: 'start' | 'end' } | null {
  const cc = circumcircle(start, end, through)
  if (!cc) return null
  const { startsAtFirst } = arcEndpointOrder(cc.cx, cc.cy, start, end, through)
  return startsAtFirst ? { start: 'start', end: 'end' } : { start: 'end', end: 'start' }
}

/** Three-point arc sugar: the arc the app's draw tool makes, in CadQuery's
 *  `threePointArc(start, through, end)` order. The through point decides which
 *  authored end becomes the stored `start` vertex; a ref is pinned to the
 *  vertex its own point occupies, never to the click order. */
export function applyAddThreePointArc(
  doc: PartDoc,
  featureId: string,
  start: [number, number],
  through: [number, number],
  end: [number, number],
  startRef?: string | null,
  endRef?: string | null,
  entityId?: string,
  construction?: boolean,
): void {
  applySugar(doc, {
    type: 'add_three_point_arc', featureId, start, through, end, startRef, endRef, entityId,
    ...(construction === true ? { construction: true } : {}),
  })
}

/** The offset side plan the reducer cannot compute itself: each source's seed
 *  factor (positive out of a closed region, or to the left of an open chain's
 *  walk), plus the branch warning. Read on the document as the applier saw it,
 *  before any clone is written. */
export function offsetSideFactors(
  doc: PartDoc,
  featureId: string,
  sourceIds: readonly string[],
): Record<string, number> | undefined {
  const feature = findSketchFeature(doc, featureId)
  if (!feature) return undefined
  const entities = feature.entities ?? []
  const initial = feature.initial ?? {}
  const sources: OffsetSource[] = sourceIds.flatMap((id) => {
    const entity = entities.find(e => e.id === id)
    const params = initial[id]
    return entity && params ? [{ id, kind: entity.kind, params }] : []
  })
  const plan = offsetSidePlan(sources, feature.constraints ?? [])
  if (plan.branches) {
    warn('applyAddOffset: selection branches, keeping the per-entity side for every copy',
      { featureId, sourceIds })
  }
  return plan.factors.size > 0 ? Object.fromEntries(plan.factors) : undefined
}

/** Offset: clone each source and tie the copy to it with only a geometric
 *  relationship (parallel for lines, concentric for circles/arcs); the
 *  distance and side are baked into the seed, never stored as a dimension. A
 *  connected selection is rebuilt corner to corner on the copies. */
export function applyAddOffset(
  doc: PartDoc,
  featureId: string,
  sourceIds: string[],
  distance: number,
): void {
  // A non-finite distance is refused by the bridge before the crossing, so it
  // is not planned (the applier warned before planning too).
  const sideFactors = Number.isFinite(distance) ? offsetSideFactors(doc, featureId, sourceIds) : undefined
  applySugar(doc, { type: 'apply_offset', featureId, sourceIds, distance, sideFactors })
}
