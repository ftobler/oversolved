// The trim_entity applier: remove the piece of one sketch curve between two
// cuts. The cuts come from the WASM cut query at pick time (the trim tool, or
// the drive's `{entityId, at}` sugar) and are stored on the mutation, so this
// file, undo and replay need no WASM: each stored cut point is projected back
// onto the entity and must still lie on it.
//
// The rewrite is the split's piece engine (utils/geometry/sketchPieces) with
// the removed piece dropped, plus what a trim adds on top:
// - every new end lands on its cutter: a vertex coincident when the cut is the
//   cutter's own vertex (a T), else a point-on-curve coincident; a spline's own
//   crossing has no locus to name, so that end stays free;
// - a middle trim leaves two pieces that no longer meet, so they get no joint;
//   the new piece is tied to the id-keeping piece's carrier instead (colinear
//   for a line, concentric plus equal radius for an arc), which keeps every
//   carrier relation true for both without duplicating a dimension, and keeps
//   a fully constrained sketch determined (the new piece's offset is otherwise
//   free: its vertex refs moved, its carrier did not);
// - a `midpoint` or line `equal_length` on the entity, which a split refuses,
//   is removed with the piece, since the trim changes the length it measured.
// A `length` follows the split's rule: a middle trim keeps both outer ends, so
// it becomes their end-to-end `point_distance` (the size the user typed, and
// the pin that keeps a fully constrained sketch determined); an end trim drops
// it. Both cuts null deletes the whole entity with the usual cascade.

import type { PartConstraint, PartDoc, Point, SketchFeature, TrimCut } from '@/types/cad'
import { TOL_TOPOLOGY_MERGE } from '@/kernel/solverConstants'
import { entityPointXY } from '@/registry/entityRegistry'
import {
  PIECE_PICK_TOL,
  arcSweep,
  isPieceEntityKind,
  planPieceRewrite,
  pieceOfParam,
  pointOnEntity,
  type PieceRef,
  type PieceRewritePlan,
  type PlannedPieceConstraint,
} from '@/utils/geometry/sketchPieces'
import { CONSTRAINT_REF_FIELDS, findSketchFeature, localEntityRef, refMatchesEntity, warn } from './helpers'
import { applyDeleteElements } from './sketch'
import { applyPieceRewrite } from './sketchSplit'

type TrimFeatureInput = Pick<SketchFeature, 'id' | 'entities' | 'initial' | 'constraints'>
type RewriteOk = Exclude<PieceRewritePlan, { reason: string }>

export type TrimPlan =
  | { kind: 'delete'; entityId: string }
  | {
      kind: 'pieces'
      rewrite: RewriteOk
      // New ends at the entity's own crossing, which no constraint can hold.
      freeEnds: number
    }
  | { code: 'invalid' | 'unknown-target'; reason: string }

const fmt = (v: number) => String(Number(v.toPrecision(6)))
const near = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOL_TOPOLOGY_MERGE

/** Why this kind cannot be trimmed at a cut, by name. A whole-entity delete
 *  (no cuts) is open to every curve. Shared with the tool's hover. */
export function trimKindProblem(kind: string, hasCut: boolean): string | null {
  if (kind === 'point') return 'a point is not a curve to trim; delete it instead'
  if (!hasCut) return null
  if (kind === 'ellipse') {
    return 'an ellipse cannot be trimmed at a cut: there is no elliptical-arc entity kind for the piece that remains'
  }
  if (kind === 'fit_spline') {
    return 'a fit spline cannot be trimmed at a cut: a piece of it is not the interpolant of its own fit points'
  }
  if (!isPieceEntityKind(kind)) return `a ${kind} cannot be trimmed`
  return null
}

/** The vertex key a `$<eid><key>` ref names on this entity, '' for the bare
 *  entity, null when the ref names something else. */
function refKey(ref: unknown, entityId: string): string | null {
  return refMatchesEntity(ref, entityId) ? (ref as string).slice(1 + entityId.length) : null
}

export function entityRefs(c: PartConstraint, entityId: string): Array<{ field: string; key: string }> {
  const out: Array<{ field: string; key: string }> = []
  for (const field of CONSTRAINT_REF_FIELDS) {
    const key = refKey(c[field], entityId)
    if (key !== null) out.push({ field, key })
  }
  for (const ref of c.refs ?? []) {
    const key = refKey(ref, entityId)
    if (key !== null) out.push({ field: 'refs', key })
  }
  if (refKey(c.circle, entityId) !== null) out.push({ field: 'circle', key: refKey(c.circle, entityId)! })
  return out
}

/** Projection member ids: geometry the solve derives, which may cut or bound but
 *  has no row in `entities`. Shared with extend. */
export function projectionMemberIds(constraints: readonly PartConstraint[]): Set<string> {
  const ids = new Set<string>()
  for (const c of constraints) {
    if (c.kind !== 'projection') continue
    for (const member of Object.values(c.members ?? {})) ids.add(member)
  }
  return ids
}

/** The constraint that forbids editing the entity's geometry at all, whole or
 *  in part: geometry a group, a projection or a whole-entity fixed owns. Shared
 *  with extend. */
export function ownershipProblem(constraints: readonly PartConstraint[], entityId: string): string | null {
  for (const c of constraints) {
    const refs = entityRefs(c, entityId)
    const held = c.kind === 'projection'
      && (refs.length > 0 || Object.values(c.members ?? {}).includes(entityId))
    if (held) {
      return `the entity is projected geometry held by constraint "${c.id}"; edit its source instead`
    }
    if (refs.length === 0) continue
    if (c.kind === 'group') return `the entity is held by group constraint "${c.id}"; ungroup first`
    if (c.kind === 'fixed' && refs.some(r => r.key === '')) {
      return `constraint "${c.id}" fixes the whole entity; remove it first`
    }
  }
  return null
}

interface ResolvedCut {
  cut: TrimCut
  param: number
  foot: Point
}

/** A boundary the tie names: the point on the extended end and the curve that
 *  stops it. */
export interface TieCut {
  at: Point
  by: string | null
}

/** The constraint that puts a moved end on its boundary, and the coincident it
 *  supersedes: a boundary vertex already pinned onto the entity's carrier
 *  would hold the same point twice. Shared by trim's new ends and extend's
 *  moved end, so the vertex-to-vertex and point-on-curve rules cannot drift. */
export function cutterTie(
  feature: TrimFeatureInput,
  entityId: string,
  end: PieceRef | string,
  cut: TieCut,
  members: ReadonlySet<string>,
): { add: PlannedPieceConstraint | null; supersedes: string[] } | { reason: string } {
  const by = cut.by
  if (by === null || by === entityId) return { add: null, supersedes: [] }
  const cutter = (feature.entities ?? []).find(e => e.id === by)
  if (cutter === undefined && !members.has(by)) {
    return { reason: `the boundary at (${fmt(cut.at[0])}, ${fmt(cut.at[1])}) names "${by}", which is no entity in sketch "${feature.id}"` }
  }
  const featureId = feature.id
  let vertexKey: string | null = null
  if (cutter !== undefined) {
    const params = feature.initial?.[by] ?? []
    if (cutter.kind === 'point') vertexKey = 'xy'
    else {
      for (const key of ['start', 'end']) {
        const p = entityPointXY(cutter.kind, params, key)
        if (p !== undefined && near(p, cut.at)) vertexKey = key
      }
    }
  }
  if (vertexKey === null) {
    return { add: { kind: 'coincident', targets: [end, `entity:${featureId}:${by}`] }, supersedes: [] }
  }
  // The cutter's vertex already held on this curve by a point-on-curve
  // coincident: the new end's vertex coincident replaces it.
  const vertexRefs = new Set([localEntityRef(by, vertexKey), ...(vertexKey === 'xy' ? [localEntityRef(by)] : [])])
  const supersedes = (feature.constraints ?? [])
    .filter(c => c.kind === 'coincident'
      && ((refKey(c.a, entityId) === '' && vertexRefs.has(c.b as string))
        || (refKey(c.b, entityId) === '' && vertexRefs.has(c.a as string))))
    .map(c => c.id)
  return { add: { kind: 'coincident', targets: [end, `vertex:${featureId}:${by}:${vertexKey}`] }, supersedes }
}

/**
 * Validate a trim and plan it. `from` and `to` bound the removed piece in the
 * entity's parameter order (for a circle, CCW from `from` to `to`); a null end
 * is the open curve's own end, both null delete the entity. Each stored cut
 * must still lie on the entity (within the pick tolerance), inside its span and
 * off its ends.
 */
export function planTrimEntity(
  feature: TrimFeatureInput,
  entityId: string,
  from: TrimCut | null,
  to: TrimCut | null,
): TrimPlan {
  const entity = (feature.entities ?? []).find(e => e.id === entityId)
  if (entity === undefined) {
    return { code: 'unknown-target', reason: `entity "${entityId}" names no entity in sketch "${feature.id}"` }
  }
  const constraints = feature.constraints ?? []
  const kind = entity.kind
  const kindProblem = trimKindProblem(kind, from !== null || to !== null)
  if (kindProblem !== null) return { code: 'invalid', reason: kindProblem }
  const owned = ownershipProblem(constraints, entityId)
  if (owned !== null) return { code: 'invalid', reason: owned }
  if (from === null && to === null) return { kind: 'delete', entityId }
  if (kind === 'circle' && (from === null || to === null)) {
    return { code: 'invalid', reason: 'a circle trim needs both cuts: a closed curve has no end to trim to' }
  }

  const params = feature.initial?.[entityId] ?? []
  const ends = kind === 'circle'
    ? []
    : (['start', 'end'] as const).map(key => entityPointXY(kind, params, key)).filter(p => p !== undefined)
  const resolve = (cut: TrimCut, name: string): ResolvedCut | { reason: string } => {
    const where = `the ${name} cut (${fmt(cut.at[0])}, ${fmt(cut.at[1])})`
    const foot = pointOnEntity(kind, params, cut.at)
    if (foot === null) return { reason: `"${entityId}" has no usable geometry to trim` }
    if (foot.distance > PIECE_PICK_TOL) {
      return { reason: `${where} no longer lies on "${entityId}" (${fmt(foot.distance)} away, beyond the pick tolerance ${PIECE_PICK_TOL})` }
    }
    if (!foot.inSpan) return { reason: `${where} lies past the end of "${entityId}"` }
    if (ends.some(end => near(end, foot.foot))) {
      return { reason: `${where} lies on an end of "${entityId}"; trim to that end with a null ${name}` }
    }
    return { cut, param: foot.param, foot: foot.foot }
  }
  const cuts: ResolvedCut[] = []
  for (const [cut, name] of [[from, 'from'], [to, 'to']] as const) {
    if (cut === null) continue
    const resolved = resolve(cut, name)
    if ('reason' in resolved) return { code: 'invalid', reason: resolved.reason }
    cuts.push(resolved)
  }
  if (cuts.length === 2 && near(cuts[0].foot, cuts[1].foot)) {
    return { code: 'invalid', reason: 'the from and to cuts are the same point; there is no piece between them' }
  }
  if (cuts.length === 2 && kind !== 'circle' && cuts[0].param >= cuts[1].param) {
    return { code: 'invalid', reason: `the from cut must come before the to cut along "${entityId}"` }
  }

  // The removed piece, by index in the engine's piece order.
  const cutParams = cuts.map(c => c.param)
  const pieceCount = kind === 'circle' ? 2 : cuts.length + 1
  let removed: number
  if (kind === 'circle') {
    const [a, b] = cutParams
    removed = pieceOfParam(kind, params, cutParams, a + arcSweep(a, b) / 2)
  } else {
    removed = from === null ? 0 : 1
  }
  const keep = Array.from({ length: pieceCount }, (_, i) => i !== removed)

  // The rows a split refuses and a trim removes: the length they measured is
  // gone with the piece.
  const consumed = constraints
    .filter(c => {
      const refs = entityRefs(c, entityId)
      if (c.kind === 'midpoint') return refKey(c.line, entityId) === ''
      return c.kind === 'equal_length' && kind === 'line' && refs.some(r => r.key === '')
    })
    .map(c => c.id)

  // Each new end and the cut it sits on. A piece end is new unless it is the
  // entity's own start or end (a circle has neither).
  const last = pieceCount - 1
  const newEnds: Array<{ ref: PieceRef; at: Point }> = []
  const probe = planPieceRewrite({ ...feature, constraints: [] }, entityId, cutParams, keep)
  if ('reason' in probe) return probe
  probe.pieces.forEach((piece, index) => {
    if (!piece.kept) return
    for (const vertex of ['start', 'end'] as const) {
      const original = kind !== 'circle' && ((vertex === 'start' && index === 0) || (vertex === 'end' && index === last))
      if (original) continue
      const at = entityPointXY(piece.kind, piece.params, vertex)
      if (at !== undefined) newEnds.push({ ref: { piece: index, vertex }, at })
    }
  })
  const members = projectionMemberIds(constraints)
  const ties: PlannedPieceConstraint[] = []
  const superseded: string[] = []
  let freeEnds = 0
  for (const end of newEnds) {
    const cut = cuts.reduce((best, c) =>
      Math.hypot(c.foot[0] - end.at[0], c.foot[1] - end.at[1]) < Math.hypot(best.foot[0] - end.at[0], best.foot[1] - end.at[1]) ? c : best)
    const tie = cutterTie(feature, entityId, end.ref, { at: cut.foot, by: cut.cut.by }, members)
    if ('reason' in tie) return { code: 'invalid', reason: tie.reason }
    if (tie.add === null) freeEnds++
    else ties.push(tie.add)
    superseded.push(...tie.supersedes)
  }

  const dropped = new Set([...consumed, ...superseded])
  const rewrite = planPieceRewrite(
    { ...feature, constraints: constraints.filter(c => !dropped.has(c.id)) },
    entityId,
    cutParams,
    keep,
  )
  if ('reason' in rewrite) return rewrite
  rewrite.removeConstraintIds.push(...dropped)
  rewrite.addConstraints.push(...ties)

  // A middle trim mints a piece the engine gives no tie (the pieces no longer
  // meet). It still lies on the carrier the id-keeping piece keeps every
  // relation of, so it is tied to that carrier and to nothing else: colinear
  // for a line, concentric plus equal radius for an arc. A spline piece has no
  // carrier to share; its handles stay free, as after a split.
  const firstKept = keep.indexOf(true)
  rewrite.pieces.forEach((piece, index) => {
    if (!piece.kept || index === firstKept) return
    const pair: PieceRef[] = [{ piece: firstKept }, { piece: index }]
    if (piece.kind === 'line') rewrite.addConstraints.push({ kind: 'colinear', targets: pair })
    if (piece.kind === 'arc') {
      rewrite.addConstraints.push({ kind: 'concentric', targets: pair }, { kind: 'equal_length', targets: pair })
    }
  })
  return { kind: 'pieces', rewrite, freeEnds }
}

/** A cut as the query reports it: the point on the target and its cutter. */
export interface QueriedCut {
  at: Point
  by: string | null
}

/**
 * The two cuts that bracket a point on the entity: the piece under it, in the
 * stored `from`/`to` form. The cuts come from the WASM query, sorted in its own
 * parameter units; each is re-read here in the piece engine's (`pointOnEntity`),
 * the units the applier projects with, so the bracket and the applier agree. A
 * curve with no cut (a circle with fewer than two) is removed whole. `maxDistance`
 * bounds how far `at` may lie from the curve (the drive's pick tolerance); the
 * tool passes Infinity, its hover already picked the curve.
 */
export function bracketTrimCuts(
  kind: string,
  params: readonly number[],
  cuts: readonly QueriedCut[],
  at: Point,
  maxDistance: number,
): { from: TrimCut | null; to: TrimCut | null } | { reason: string } {
  const kindProblem = trimKindProblem(kind, false)
  if (kindProblem !== null) return { reason: kindProblem }
  const closedLike = kind === 'circle' ? 2 : 1
  if (cuts.length < closedLike) return { from: null, to: null }
  const cutProblem = trimKindProblem(kind, true)
  if (cutProblem !== null) return { reason: cutProblem }
  const foot = pointOnEntity(kind, params, at)
  if (foot === null) return { reason: 'the curve has no usable geometry to trim' }
  if (foot.distance > maxDistance) {
    return { reason: `(${fmt(at[0])}, ${fmt(at[1])}) lies ${fmt(foot.distance)} from the curve, beyond the pick tolerance ${maxDistance}` }
  }
  // A step names a point on the curve; the hover (no bound) may sit past an
  // end and still mean the end piece.
  if (Number.isFinite(maxDistance) && !foot.inSpan) {
    return { reason: `(${fmt(at[0])}, ${fmt(at[1])}) lies past the end of the curve` }
  }
  const located = cuts
    .map(cut => ({ cut: { at: [cut.at[0], cut.at[1]] as Point, by: cut.by }, foot: pointOnEntity(kind, params, cut.at) }))
    .filter((c): c is { cut: TrimCut; foot: NonNullable<typeof c.foot> } => c.foot !== null && c.foot.inSpan)
    .sort((a, b) => a.foot.param - b.foot.param)
  if (located.length < closedLike) return { from: null, to: null }
  if (kind === 'circle') {
    const mod = (deg: number) => ((deg % 360) + 360) % 360
    const p = mod(foot.param)
    const angles = located.map(c => mod(c.foot.param))
    // The piece CCW from the last cut at or below the foot, wrapping the seam.
    let i = angles.length - 1
    for (let k = 0; k < angles.length; k++) if (angles[k] <= p) i = k
    return { from: located[i].cut, to: located[(i + 1) % located.length].cut }
  }
  let from: TrimCut | null = null
  let to: TrimCut | null = null
  for (const c of located) {
    if (c.foot.param < foot.param) from = c.cut
    else if (to === null && c.foot.param > foot.param) to = c.cut
  }
  // Both branches of a spline's own crossing share one point, so a stored cut
  // there cannot say which branch it bounds: the applier would re-read it on
  // the nearer branch and remove a different piece. Refused until the stored
  // cut carries its branch (backlog).
  if (from?.by === null || to?.by === null) {
    return { reason: 'a piece bounded by the spline\'s own crossing cannot be trimmed yet: the crossing point names both branches' }
  }
  return { from, to }
}

/** trim_entity: one mutation, one undo entry. A refusal leaves the document
 *  byte-identical. */
export function applyTrimEntity(doc: PartDoc, featureId: string, entityId: string, from: TrimCut | null, to: TrimCut | null): void {
  const feature = findSketchFeature(doc, featureId)
  if (feature === undefined) {
    warn('trim_entity: feature id names no sketch', { featureId })
    return
  }
  const plan = planTrimEntity(feature, entityId, from, to)
  if ('reason' in plan) {
    warn('trim_entity: refused, document left untouched', { featureId, entityId, reason: plan.reason })
    return
  }
  if (plan.kind === 'delete') {
    applyDeleteElements(doc, [`entity:${featureId}:${entityId}`])
    return
  }
  applyPieceRewrite(doc, featureId, plan.rewrite, 'trim_entity')
}
