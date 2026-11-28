// The extend_entity applier: grow one open end of a line or an arc along its
// own carrier to a boundary and tie it there. The boundary comes from the WASM
// extension query at pick time (the extend tool, or the drive's bare
// `{entityId, end}` sugar) and is stored on the mutation, so this file, undo
// and replay need no WASM: the stored point is checked back against the
// entity's carrier continuation and against the boundary it names.
//
// The rules:
// - only a line and an arc have a continuation. A circle and an ellipse have
//   no ends, and a spline's polynomial extrapolation is not the curve the user
//   drew, so those are refused by name;
// - the same tie rule as trim's new ends (utils/yamlMutations/sketchTrim): a
//   vertex coincident when the boundary is a cutter's own endpoint, else
//   point-on-curve;
// - a driving `length` on the line, or a line `equal_length`, stated the old
//   size, so it is removed and named; a coincident on the moved end, a `fixed`
//   there or a driving dimension to it is the user's statement about where the
//   end is, so the step is refused by id. A driven dimension only measures and
//   follows;
// - carrier relations (horizontal, parallel, tangent to a circle, concentric,
//   radius) stay true when the end slides along the carrier, so they stay;
// - geometry a group, a projection or a whole-entity fixed owns is refused by
//   id, as split and trim refuse it.

import type { PartDoc, Point, SketchFeature } from '@/types/cad'
import { TOL_TOPOLOGY_MERGE } from '@/kernel/solverConstants'
import { isDimensionKind } from '@/registry/constraintRegistry'
import { entityPointXY } from '@/registry/entityRegistry'
import { fitSplineFromParams } from '@/utils/geometry/fitSpline'
import {
  PIECE_PICK_TOL,
  arcSweep,
  pointOnEntity,
  type PieceRef,
  type PlannedPieceConstraint,
} from '@/utils/geometry/sketchPieces'
import { MutationRefusal, findSketchFeature, localEntityRef, resolveSketch, round, warn } from './helpers'
import { applyAddConstraint, applyDeleteElements } from './sketch'
import { cutterTie, entityRefs, ownershipProblem, projectionMemberIds } from './sketchTrim'
import type { CurveEnd } from '@/wasm-kernel/sketchCuts'

type ExtendFeatureInput = Pick<SketchFeature, 'id' | 'entities' | 'initial' | 'constraints'>

// The wire union is defined once, in the facade; re-exported here for callers
// that only know the mutation module.
export type { CurveEnd }

export type ExtendPlan =
  | {
      kind: 'write'
      // The entity's params block with the chosen end moved.
      params: number[]
      // The coincidence that holds the end on its boundary, if one is authored.
      tie: PlannedPieceConstraint | null
      // Constraints that stated the old geometry and go with it.
      removeConstraintIds: string[]
    }
  | { code: 'invalid' | 'unknown-target'; reason: string }

const fmt = (v: number) => String(Number(v.toPrecision(6)))
const DEG = Math.PI / 180
const mod360 = (deg: number) => ((deg % 360) + 360) % 360

/** Why this kind has no extension, by name. A line and an arc continue along
 *  their own carrier; nothing else does. A full-turn arc is a circle in all
 *  but its entity kind, so it has no ends either. */
export function extendKindProblem(kind: string, params?: readonly number[]): string | null {
  if (kind === 'line') return null
  if (kind === 'arc') {
    if (params !== undefined && params.length >= 5) {
      const sweep = arcSweep(params[3], params[4])
      if (sweep === 0 || sweep >= 360) return 'a full-turn arc has no ends'
    }
    return null
  }
  if (kind === 'circle') return 'a circle has no end to extend'
  if (kind === 'ellipse') return 'an ellipse has no end to extend'
  if (kind === 'spline') return 'a spline cannot be extended: its continuation is not defined by the curve'
  if (kind === 'fit_spline') return 'a fit spline cannot be extended: its continuation is not defined by the curve'
  if (kind === 'point') return 'a point is not a curve to extend'
  return `a ${kind} cannot be extended`
}

/** The angular slack of an arc boundary, in degrees: the world vertex merge
 *  read as a chord angle at this radius. */
function angularSlack(r: number): number {
  return Math.max(TOL_TOPOLOGY_MERGE / Math.max(r, 1e-9) / DEG, 1e-9)
}

/** The distance from `p` to an ellipse, by a sampled bracket and a ternary
 *  refinement of the eccentric angle. The exact nearest point solves a quartic;
 *  this is a staleness guard, not a projection. */
function ellipseDistance(params: readonly number[], p: Point): number | null {
  const [cx, cy, a, b, theta] = params
  if (![cx, cy, a, b, theta].every(Number.isFinite) || a <= 0 || b <= 0) return null
  const ct = Math.cos(theta * DEG)
  const st = Math.sin(theta * DEG)
  const at = (t: number): number => {
    const ex = a * Math.cos(t)
    const ey = b * Math.sin(t)
    return Math.hypot(cx + ex * ct - ey * st - p[0], cy + ex * st + ey * ct - p[1])
  }
  const steps = 72
  let best = 0
  let bestDistance = Infinity
  for (let i = 0; i < steps; i++) {
    const d = at((i / steps) * 2 * Math.PI)
    if (d < bestDistance) {
      bestDistance = d
      best = i
    }
  }
  let lo = ((best - 1) / steps) * 2 * Math.PI
  let hi = ((best + 1) / steps) * 2 * Math.PI
  for (let k = 0; k < 60; k++) {
    const m1 = lo + (hi - lo) / 3
    const m2 = hi - (hi - lo) / 3
    if (at(m1) < at(m2)) hi = m2
    else lo = m1
  }
  return at((lo + hi) / 2)
}

/** The foot of `p` on a boundary: its distance and whether it lies on the
 *  finite curve rather than on the carrier's extension. A line boundary is its
 *  segment and an arc boundary its sweep, so a stored point past either holds
 *  the tie off the visible curve and must be refused. */
interface BoundaryFoot {
  distance: number
  inSpan: boolean
}

/** The foot of `p` on an entity's geometry, for the on-boundary check. A
 *  boundary can be any other curve, so this covers every kind: an exact foot
 *  where the entity admits one, an ellipse search and the fit spline's own
 *  closest point otherwise. */
function boundaryFoot(
  kind: string,
  params: readonly number[],
  p: Point,
  handles?: 'start' | 'end' | 'both',
): BoundaryFoot | null {
  if (kind === 'point') {
    const at = entityPointXY('point', params, 'xy')
    return at === undefined ? null : { distance: Math.hypot(at[0] - p[0], at[1] - p[1]), inSpan: true }
  }
  const foot = pointOnEntity(kind, params, p)
  if (foot !== null) return { distance: foot.distance, inSpan: foot.inSpan }
  if (kind === 'ellipse') {
    const distance = ellipseDistance(params, p)
    return distance === null ? null : { distance, inSpan: true }
  }
  if (kind === 'fit_spline') {
    try {
      return { distance: fitSplineFromParams(params, handles).closest([p[0], p[1]]).distance, inSpan: true }
    } catch {
      return null
    }
  }
  return null
}

/** The entity's params with `end` moved to `to`, or why `to` is not on the
 *  end's continuation. The carrier is unchanged, so every carrier relation
 *  stays true. */
function movedParams(
  entityId: string,
  kind: 'line' | 'arc',
  params: readonly number[],
  end: CurveEnd,
  to: Point,
): { params: number[] } | { reason: string } {
  const at = `(${fmt(to[0])}, ${fmt(to[1])})`
  if (kind === 'line') {
    if (params.length < 4) return { reason: `"${entityId}" has no usable geometry to extend` }
    const [x0, y0, x1, y1] = params
    const foot = pointOnEntity('line', params, to)
    if (foot === null) return { reason: `"${entityId}" has no usable geometry to extend` }
    if (foot.distance > PIECE_PICK_TOL) {
      return { reason: `${at} does not lie on the line through "${entityId}" (${fmt(foot.distance)} away, beyond the pick tolerance ${PIECE_PICK_TOL})` }
    }
    const len = Math.hypot(x1 - x0, y1 - y0)
    const beyond = end === 'end' ? (foot.param - 1) * len : -foot.param * len
    if (beyond <= TOL_TOPOLOGY_MERGE) {
      return { reason: `${at} lies at or behind the ${end} of "${entityId}"; extend moves the end outward` }
    }
    const next = [...params]
    if (end === 'end') {
      next[2] = round(to[0])
      next[3] = round(to[1])
    } else {
      next[0] = round(to[0])
      next[1] = round(to[1])
    }
    return { params: next }
  }

  if (params.length < 5) return { reason: `"${entityId}" has no usable geometry to extend` }
  const [, , r, a0, a1] = params
  const foot = pointOnEntity('arc', params, to)
  if (foot === null) return { reason: `"${entityId}" has no usable geometry to extend` }
  if (foot.distance > PIECE_PICK_TOL) {
    return { reason: `${at} does not lie on the circle of "${entityId}" (${fmt(foot.distance)} away, beyond the pick tolerance ${PIECE_PICK_TOL})` }
  }
  const slack = angularSlack(r)
  const sweep = arcSweep(a0, a1)
  if (end === 'end') {
    const rel = mod360(foot.param - a0)
    // The gap runs CCW from the end round to the arc's own start; the start is
    // the sweep's other end, so an extension never wraps onto it.
    if (!(rel > sweep + slack && rel < 360 - slack)) {
      return { reason: `${at} lies behind the end of "${entityId}"; extend moves the end outward` }
    }
    const next = [...params]
    next[4] = round(a0 + rel)
    return { params: next }
  }
  const back = mod360(a0 - foot.param)
  if (!(back > slack && back < 360 - sweep - slack)) {
    return { reason: `${at} lies inside the arc of "${entityId}"; extend moves the start outward` }
  }
  const next = [...params]
  next[3] = round(a0 - back)
  return { params: next }
}

/**
 * Validate an extend and plan the write. `to` is the stored boundary point and
 * `by` the boundary entity. Every check runs before anything is written, so a
 * refusal leaves the document byte-identical.
 */
export function planExtendEntity(
  feature: ExtendFeatureInput,
  entityId: string,
  end: CurveEnd,
  to: Point,
  by: string,
): ExtendPlan {
  const entity = (feature.entities ?? []).find(e => e.id === entityId)
  if (entity === undefined) {
    return { code: 'unknown-target', reason: `entity "${entityId}" names no entity in sketch "${feature.id}"` }
  }
  if (end !== 'start' && end !== 'end') {
    return { code: 'invalid', reason: `end must be "start" or "end", got ${JSON.stringify(end)}` }
  }
  const params = feature.initial?.[entityId] ?? []
  const kindProblem = extendKindProblem(entity.kind, params)
  if (kindProblem !== null) return { code: 'invalid', reason: kindProblem }
  const constraints = feature.constraints ?? []
  const owned = ownershipProblem(constraints, entityId)
  if (owned !== null) return { code: 'invalid', reason: owned }
  if (!Array.isArray(to) || to.length !== 2 || !Number.isFinite(to[0]) || !Number.isFinite(to[1])) {
    return { code: 'invalid', reason: `the boundary (${fmt(to[0])}, ${fmt(to[1])}) is not a finite point` }
  }
  if (typeof by !== 'string' || by.length === 0) {
    return { code: 'invalid', reason: 'the boundary must name a boundary entity id' }
  }
  if (by === entityId) {
    return { code: 'invalid', reason: `"${entityId}" cannot bound its own extension` }
  }

  const moved = movedParams(entityId, entity.kind as 'line' | 'arc', params, end, to)
  if ('reason' in moved) return { code: 'invalid', reason: moved.reason }

  // The boundary curve itself, so a stale boundary that names nothing, or a
  // point that is not on it, is refused rather than stored. Checked after the
  // continuation so a point behind the end reads as that, not as off a
  // boundary it never reaches.
  const members = projectionMemberIds(constraints)
  const cutter = (feature.entities ?? []).find(e => e.id === by)
  if (cutter === undefined && !members.has(by)) {
    return { code: 'invalid', reason: `the boundary names "${by}", which is no entity in sketch "${feature.id}"` }
  }
  // A projection member has no row in `entities`; its geometry is derived by
  // the solve, so there is nothing here to check the point against.
  if (cutter !== undefined) {
    const foot = boundaryFoot(cutter.kind, feature.initial?.[by] ?? [], to, cutter.handles)
    if (foot === null) {
      return { code: 'invalid', reason: `"${by}" has no usable geometry to hold the boundary` }
    }
    if (foot.distance > PIECE_PICK_TOL) {
      return { code: 'invalid', reason: `(${fmt(to[0])}, ${fmt(to[1])}) does not lie on "${by}" (${fmt(foot.distance)} away, beyond the pick tolerance ${PIECE_PICK_TOL})` }
    }
    if (!foot.inSpan) {
      return { code: 'invalid', reason: `(${fmt(to[0])}, ${fmt(to[1])}) lies beyond the end of "${by}"; the boundary is a finite curve` }
    }
  }

  // Any statement that names the moved vertex pins where the end is: a joint, a
  // fixed point, a dimension, a horizontal or vertical alignment. Extending
  // would contradict it, so the step is refused by id instead of silently
  // dropping the user's intent. A carrier relation (horizontal on the whole
  // line, radius or tangent on the arc) names the entity bare and stays true,
  // so it is not in this set.
  const held = constraints.filter(c => entityRefs(c, entityId).some(ref => ref.key === end))
  for (const c of held) {
    if (c.kind === 'coincident') {
      return { code: 'invalid', reason: `constraint "${c.id}" joins the ${end} of "${entityId}"; remove it first` }
    }
    if (c.kind === 'fixed') {
      return { code: 'invalid', reason: `constraint "${c.id}" fixes the ${end} of "${entityId}"; remove it first` }
    }
    if (isDimensionKind(c.kind)) {
      // A driven dimension only measures the end; it follows the extend rather
      // than contradicting it, so it is not a refusal.
      if (c.driven === true) continue
      return { code: 'invalid', reason: `constraint "${c.id}" is a dimension on the ${end} of "${entityId}"; remove or re-anchor it first` }
    }
    return { code: 'invalid', reason: `constraint "${c.id}" names the ${end} of "${entityId}"; remove or re-anchor it first` }
  }

  // A driving length, or a line equal_length, stated the old span. Keeping
  // either would pull the moved end back (or move the other line instead), so
  // it goes with the extension and the step note names it.
  const consumedIds = entity.kind === 'line'
    ? constraints
      .filter(c => (c.kind === 'length' || c.kind === 'equal_length') && c.driven !== true
        && entityRefs(c, entityId).some(ref => ref.key === ''))
      .map(c => c.id)
    : []
  const tie = cutterTie(feature, entityId, localEntityRef(entityId, end), { at: to, by }, members)
  if ('reason' in tie) return { code: 'invalid', reason: tie.reason }
  return {
    kind: 'write',
    params: moved.params,
    tie: tie.add,
    // A boundary vertex already pinned onto this carrier would hold the same
    // point twice; the new vertex coincidence replaces it, as trim does.
    removeConstraintIds: [...consumedIds, ...tie.supersedes],
  }
}

/** The tie targets as absolute refs. `cutterTie` is handed the moved end as a
 *  local ref, so both are strings; a piece ref would be a programming error. */
function tieTargets(tie: PlannedPieceConstraint): string[] {
  return tie.targets.map((target: PieceRef | string) => {
    if (typeof target !== 'string') {
      throw new MutationRefusal('extend_entity: the boundary tie names a piece, not a vertex')
    }
    return target
  })
}

/** extend_entity: one mutation, one undo entry. A refusal leaves the document
 *  byte-identical. */
export function applyExtendEntity(
  doc: PartDoc,
  featureId: string,
  entityId: string,
  end: CurveEnd,
  to: Point,
  by: string,
): void {
  const feature = findSketchFeature(doc, featureId)
  if (feature === undefined) {
    warn('extend_entity: feature id names no sketch', { featureId })
    return
  }
  const plan = planExtendEntity(feature, entityId, end, to, by)
  if (!('kind' in plan)) {
    warn('extend_entity: refused, document left untouched', { featureId, entityId, reason: plan.reason })
    return
  }
  const writable = resolveSketch(doc, featureId, 'initial', 'constraints')
  if (writable === undefined) return
  if (plan.removeConstraintIds.length > 0) {
    applyDeleteElements(doc, plan.removeConstraintIds.map(id => `constraint:${featureId}:${id}`))
  }
  if (plan.tie !== null) {
    const outcome = applyAddConstraint(
      doc,
      featureId,
      plan.tie.kind,
      tieTargets(plan.tie),
      plan.tie.value,
      undefined,
      plan.tie.sign,
    )
    // The plan only authors a tie the moved end satisfies by construction; a
    // refusal would leave half an extend, so the whole step is refused instead
    // (the session discards its working copy on a refusal).
    if (outcome !== 'added') {
      throw new MutationRefusal(`extend_entity: the tie to the boundary was ${outcome}; the step was not applied`)
    }
  }
  writable.initial[entityId] = plan.params
}
