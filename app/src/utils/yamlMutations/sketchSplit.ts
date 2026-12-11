// The split_entity planner and applier adapter: cut one sketch curve at one or
// more points into entities meeting there. The shape does not change, only the
// entity boundaries do. The cut math and the constraint carry live in the
// shared piece-rewrite engine (utils/geometry/sketchPieces).
//
// The document write is the Rust reducer (part-core `sketch/split.rs`). The
// planner stays here because the split tool's hover and the drive value rule
// refuse a step with it before dispatch; the reducer plans the same step with
// the same sentences, so an external step is refused for exactly the reason
// the write would use. A refused split leaves the document byte-identical.

import type { Mutation, PartDoc, Point, SketchFeature } from '@/types/cad'
import { TOL_TOPOLOGY_MERGE } from '@/kernel/solverConstants'
import { entityPointXY } from '@/registry/entityRegistry'
import {
  PIECE_PICK_TOL,
  isPieceEntityKind,
  planPieceRewrite,
  pointOnEntity,
  type PieceRewritePlan,
} from '@/utils/geometry/sketchPieces'
import { applyPortedMutationReport } from '@/session/partMutationBridge'
import { warn } from './helpers'

type SplitFeatureInput = Pick<SketchFeature, 'id' | 'entities' | 'initial' | 'constraints'>

/** Why a kind cannot be split, by name. Shared with the tool's hover so the
 *  click never fails silently. */
export function splitKindProblem(kind: string): string | null {
  if (kind === 'ellipse') return 'an ellipse cannot be split: there is no elliptical-arc entity kind to cut it into'
  if (kind === 'fit_spline') {
    return 'a fit spline cannot be split: a piece of it is not the interpolant of its own fit points'
  }
  if (kind === 'point') return 'a point has no length to split'
  if (!isPieceEntityKind(kind)) return `a ${kind} cannot be split`
  return null
}

const fmt = (v: number) => String(Number(v.toPrecision(6)))

/**
 * Validate a split and plan it. `at` holds sketch-plane points; each is
 * projected onto the entity and must lie within the pick tolerance of it,
 * inside its span, away from an open curve's ends and away from every other
 * point. A circle needs two points: one cut cannot open a closed curve.
 */
export function planSplitEntity(
  feature: SplitFeatureInput,
  entityId: string,
  at: readonly Point[],
): PieceRewritePlan {
  const entity = (feature.entities ?? []).find(e => e.id === entityId)
  if (entity === undefined) {
    return { code: 'unknown-target', reason: `entity "${entityId}" names no entity in sketch "${feature.id}"` }
  }
  const kindProblem = splitKindProblem(entity.kind)
  if (kindProblem !== null) return { code: 'invalid', reason: kindProblem }
  if (at.length === 0) return { code: 'invalid', reason: 'at must name at least one point' }
  if (entity.kind === 'circle' && at.length < 2) {
    return { code: 'invalid', reason: 'a circle needs two split points: one cut cannot open a closed curve' }
  }
  const params = feature.initial?.[entityId] ?? []
  const ends = entity.kind === 'circle'
    ? []
    : (['start', 'end'] as const).map(key => entityPointXY(entity.kind, params, key)).filter(p => p !== undefined)
  const cuts: number[] = []
  const feet: Point[] = []
  for (let index = 0; index < at.length; index++) {
    const point = at[index]
    const where = `point ${index} (${fmt(point[0])}, ${fmt(point[1])})`
    const foot = pointOnEntity(entity.kind, params, point)
    if (foot === null) return { code: 'invalid', reason: `"${entityId}" has no usable geometry to split` }
    if (foot.distance > PIECE_PICK_TOL) {
      return {
        code: 'invalid',
        reason: `${where} lies ${fmt(foot.distance)} from "${entityId}", beyond the pick tolerance ${PIECE_PICK_TOL}`,
      }
    }
    if (!foot.inSpan) return { code: 'invalid', reason: `${where} lies past the end of "${entityId}"` }
    if (ends.some(end => Math.hypot(end[0] - foot.foot[0], end[1] - foot.foot[1]) <= TOL_TOPOLOGY_MERGE)) {
      return { code: 'invalid', reason: `${where} lies on an end of "${entityId}"; there is nothing to split there` }
    }
    const merged = feet.findIndex(other => Math.hypot(other[0] - foot.foot[0], other[1] - foot.foot[1]) <= TOL_TOPOLOGY_MERGE)
    if (merged >= 0) return { code: 'invalid', reason: `${where} is the same point as point ${merged}` }
    feet.push(foot.foot)
    cuts.push(foot.param)
  }
  const pieceCount = entity.kind === 'circle' ? cuts.length : cuts.length + 1
  return planPieceRewrite(feature, entityId, cuts, Array.from({ length: pieceCount }, () => true))
}

/** What a piece-rewrite reducer answers: the dev-console lines it would have
 *  printed, and the planner's reason when it refused the step. */
interface PieceReport {
  warnings?: Array<{ message: string; detail?: unknown }>
  refused?: string
}

/** Run one piece-rewrite mutation (split, trim, extend, fillet) through the
 *  Rust reducer and print its warnings here, where the dev console is. A tie
 *  the reducer cannot author throws `MutationRefusal` from the bridge. */
export function applyPieceMutation(doc: PartDoc, mutation: Mutation): void {
  const report = applyPortedMutationReport(doc, mutation)
  if (report === null || typeof report !== 'object') return
  for (const { message, detail } of (report as PieceReport).warnings ?? []) warn(message, detail)
}

/** split_entity: one mutation, one undo entry, whatever the point count. */
export function applySplitEntity(doc: PartDoc, featureId: string, entityId: string, at: readonly Point[]): void {
  applyPieceMutation(doc, { type: 'split_entity', featureId, entityId, at: at.map(p => [p[0], p[1]]) })
}
