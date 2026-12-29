// The fillet_corners planner and applier adapter: round one or more corners of
// a sketch profile by trimming both straight sides to their tangent points and
// joining them with one authored arc per corner. The math lives in
// utils/geometry/filletCorner. The document write is the Rust reducer
// (part-core `sketch/fillet.rs`), which owns the whole constraint policy with
// the same sentences; the planner stays here for the command gate and the
// drive's value rule, which need the geometry and the validation refusals.
//
// Every corner is validated before the first write. A step with one bad corner
// applies nothing: there is no per-corner partial apply, and the drive boundary
// is expected to have refused the same step before it reached here.
//
// Constraint policy:
// - the coincident joint(s) between the two trimmed endpoints are deleted;
// - a side a trim uses up within TOL_TOPOLOGY_MERGE is deleted; its direction
//   rows, ties, equal lengths, joints and tangents go, and a midpoint on a
//   corner endpoint is replaced by the arc centre when the rewrite still holds;
// - a surviving side's driving `length` dimension measured the whole side
//   before the trim, so it is replaced: by the overall size between two
//   surviving perpendicular sides when that pair is unambiguous, else by the
//   remaining straight run. A deleted side's length is dropped when the radius
//   already fixes that size, else rewritten to the overall size between two
//   surviving sides, else dropped. Keeping the old value on the shortened line
//   collapses the arc and skews the profile; a driven `length` row on a
//   surviving side only measures and is left untouched;
// - the broken `equal_length` rewrite, the corner direction rows and the
//   merged circle/arc geometry are owned by the Rust reducer alone; they do
//   not change this planner's geometry or validation verdicts;
// - every new arc gets a `radius` dimension, so the arcs introduce no free
//   radius degree of freedom;
// - a tangent between the two sides, a second coincident on either trimmed
//   endpoint, or a fixed/dimension that anchors either trimmed endpoint is
//   refused by constraint id, because moving the endpoint would silently change
//   what it meant; any other constraint on a deleted side is refused by its id;
// - a value-less row that names a surviving trimmed endpoint is kept when it
//   still holds and refused by constraint id otherwise; the Rust reducer also
//   rewrites a rectangle's centre midpoint (to the other diagonal, else two
//   side distances), which this planner only needs to validate;
// - every other constraint is left alone.

import type { PartConstraint, PartDoc, SketchFeature } from '@/types/cad'
import { isVertexPointKey } from '@/types/vertexKeys'
import { TOL_TOPOLOGY_MERGE } from '@/kernel/solverConstants'
import { entityPointXY } from '@/registry/entityRegistry'
import { resolveVertexRef, type VertexRefPoint } from '@/types/vertexRef'
import { pointOnEntity } from '@/utils/geometry/sketchPieces'
import {
  planFilletGeometry,
  type FilletCorner,
  type FilletCornerSide,
  type FilletGeometry,
} from '@/utils/geometry/filletCorner'
import {
  CONSTRAINT_REF_FIELDS,
  isVertexKeyRef,
  localEntityRef,
  refMatchesEntity,
  round,
} from './helpers'
import { applyPieceMutation } from './sketchSplit'

export interface PlannedFilletCorner extends FilletGeometry {
  // The joint coincidents to delete before the trims are written.
  removeConstraintIds: string[]
}

// One constraint the step authors after the trims. Radius dimensions are not
// listed here: they name the arc the applier mints, so it adds them inline.
// The Rust reducer also owns the equal_length rewrite and the corner direction
// rows; this planner's list serves validation and the side-dimension checks,
// not the document write.
export interface PlannedFilletConstraint {
  kind: string
  targets: string[]
  value?: number
  pos?: [number, number]
  // Directional dimensions (the overall line_distance) carry the side the
  // solved distance lies on, so a reversed source line still satisfies the
  // value instead of failing by twice it.
  sign?: number
}

export type FilletSketchPlan =
  | {
      corners: PlannedFilletCorner[]
      // The stale side `length` dimensions consumed by the rewrite.
      removeConstraintIds: string[]
      // Replacement dimensions, plus the side dimensions the reducer writes.
      // Direction constraints are owned by the Rust reducer.
      addConstraints: PlannedFilletConstraint[]
    }
  | { code: 'invalid' | 'unknown-target'; reason: string }

type FilletSketchInput = Pick<SketchFeature, 'id' | 'entities' | 'initial' | 'constraints'>

type Point = [number, number]

interface LineInfo {
  id: string
  params: readonly number[]
  start: Point
  end: Point
  dir: Point
  length: number
  construction: boolean
}

const PARALLEL_TOL = 1e-6
// A side length is a dimension the user typed; the drawn overall distance only
// has to identify which pair of sides the value names, so it tolerates the
// solver's own noise.
const OVERALL_TOL_REL = 1e-4
const OVERALL_TOL_ABS = 1e-4

function constraintRefs(c: PartConstraint): string[] {
  const refs: string[] = []
  for (const field of CONSTRAINT_REF_FIELDS) {
    const value = c[field]
    if (typeof value === 'string') refs.push(value)
  }
  if (Array.isArray(c.refs)) refs.push(...c.refs)
  if (typeof c.circle === 'string') refs.push(c.circle)
  return refs
}

function touchesEntity(c: PartConstraint, entityId: string): boolean {
  return constraintRefs(c).some(ref => refMatchesEntity(ref, entityId))
}

function touchesVertex(c: PartConstraint, entityId: string, vertexKey: string): boolean {
  return constraintRefs(c).some(ref => isVertexKeyRef(ref, entityId, vertexKey))
}

function isJoint(c: PartConstraint, corner: FilletCorner): boolean {
  if (c.kind !== 'coincident' || typeof c.a !== 'string' || typeof c.b !== 'string') return false
  const forward = isVertexKeyRef(c.a, corner.a, corner.aVertex)
    && isVertexKeyRef(c.b, corner.b, corner.bVertex)
  const backward = isVertexKeyRef(c.a, corner.b, corner.bVertex)
    && isVertexKeyRef(c.b, corner.a, corner.aVertex)
  return forward || backward
}

function lineInfo(entity: FilletCornerSide): LineInfo | null {
  if (entity.kind !== 'line' || entity.params.length < 4) return null
  const [x0, y0, x1, y1] = entity.params
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null
  const dx = x1 - x0
  const dy = y1 - y0
  const length = Math.hypot(dx, dy)
  if (!(length > 0)) return null
  return {
    id: entity.id,
    params: entity.params,
    start: [x0, y0],
    end: [x1, y1],
    dir: [dx / length, dy / length],
    length,
    construction: entity.construction === true,
  }
}

function cross(a: Point, b: Point): number {
  return a[0] * b[1] - a[1] * b[0]
}

function dot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1]
}

function sub(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1]]
}

/**
 * The overall-size replacement for one side's stale `length`: the distance
 * between the two parallel lines perpendicular to the side, measured to a
 * vertex of the far one. The rectangle's bottom length is the distance between
 * its two vertical sides, which is the number the user typed and which the
 * trimmed geometry keeps exactly.
 *
 * Only an unambiguous pair is accepted. An open chain, a triangle, or a profile
 * with several equally plausible parallel pairs falls back to the straight-run
 * rewrite, which is always true of the trimmed line.
 */
function overallPair(
  side: LineInfo,
  value: number,
  lines: readonly LineInfo[],
  neighbourIds: ReadonlySet<string>,
  usedPairs: ReadonlySet<string>,
): { line: LineInfo; point: LineInfo; sign: number } | null {
  const tol = Math.max(OVERALL_TOL_ABS, Math.abs(value) * OVERALL_TOL_REL)
  const candidates: Array<{ line: LineInfo; point: LineInfo; key: string; neighbour: boolean }> = []
  for (const line of lines) {
    if (line.id === side.id || line.construction !== side.construction) continue
    // The measuring line must be perpendicular to the dimensioned side.
    if (Math.abs(dot(line.dir, side.dir)) > PARALLEL_TOL) continue
    for (const point of lines) {
      if (point.id === side.id || point.id === line.id) continue
      if (point.construction !== side.construction) continue
      // The two sides the dimension spans are parallel to each other.
      if (Math.abs(cross(line.dir, point.dir)) > PARALLEL_TOL) continue
      const separation = Math.abs(cross(line.dir, sub(point.start, line.start)))
      if (Math.abs(separation - value) > tol) continue
      // The dimensioned side has to lie between the pair, or this is some other
      // parallel pair that happens to be the same distance apart.
      const fromLine = cross(line.dir, sub(side.start, line.start))
      const fromPoint = cross(line.dir, sub(side.start, point.start))
      if (fromLine * fromPoint > 0) continue
      const key = [line.id, point.id].sort().join('|')
      if (usedPairs.has(key)) continue
      candidates.push({
        line,
        point,
        key,
        neighbour: neighbourIds.has(line.id) || neighbourIds.has(point.id),
      })
    }
  }
  if (candidates.length === 0) return null
  const preferred = candidates.filter(candidate => candidate.neighbour)
  const pool = preferred.length > 0 ? preferred : candidates
  // Several distinct pairs of the same size are ambiguous: guessing one would
  // dimension a relation the user never named.
  const keys = new Set(pool.map(candidate => candidate.key))
  if (keys.size > 1) return null
  const [only] = pool
  // The solver's line_distance measures the signed perpendicular offset from
  // the line's own direction; the pair is parallel, so the far side's vertex
  // fixes which side of the line the size is on. Without the sign a reversed
  // source line fails by twice the value.
  const signed = cross(only.line.dir, sub(only.point.start, only.line.start))
  return { line: only.line, point: only.point, sign: signed >= 0 ? 1 : -1 }
}

/** How much the fillet cuts off this side: one tangent distance per trimmed
 *  end. */
function trimTotal(sideId: string, corners: readonly FilletGeometry[]): number {
  let total = 0
  for (const corner of corners) {
    if (corner.a === sideId || corner.b === sideId) total += corner.tangentDistance
  }
  return total
}

interface TrimMove {
  point: Point
  index: number
}

interface TrimTrigger {
  entity: string
  key: string
  index: number
}

function nearPoint(a: Point, b: Point): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOL_TOPOLOGY_MERGE
}

function endpointMoveKey(vertex: string): 'start' | 'end' | null {
  return vertex === 'start' || vertex === 'end' ? vertex : null
}

function entityInfo(
  feature: FilletSketchInput,
  id: string,
): { kind: string; params: readonly number[] } | null {
  const entities = feature.entities ?? []
  for (let index = entities.length - 1; index >= 0; index--) {
    const row = entities[index]
    if (row.id !== id) continue
    return { kind: row.kind, params: feature.initial?.[id] ?? [] }
  }
  return null
}

function resolveField(
  known: ReadonlySet<string>,
  constraint: PartConstraint,
  field: string,
): VertexRefPoint | null {
  const raw = field === 'line' ? constraint.line
    : field === 'point' ? constraint.point
      : field === 'point_a' ? constraint.point_a
        : field === 'point_b' ? constraint.point_b
          : field === 'a' ? constraint.a
            : field === 'b' ? constraint.b
              : undefined
  return resolveVertexRef(known, raw)
}

function pointKeyFor(
  feature: FilletSketchInput,
  resolved: VertexRefPoint,
): string | null {
  if (resolved.point !== undefined) return resolved.point
  return entityInfo(feature, resolved.entity)?.kind === 'point' ? 'xy' : null
}

function originalRefPoint(
  feature: FilletSketchInput,
  resolved: VertexRefPoint,
): Point | null {
  const key = pointKeyFor(feature, resolved)
  const info = entityInfo(feature, resolved.entity)
  if (key === null || info === null) return null
  return entityPointXY(info.kind, info.params, key) ?? null
}

interface LineDistanceParts {
  lineId: string
  point: VertexRefPoint
  pointOnLine: string | null
}

// The fillet writes an overall size or placement as a line-to-point distance:
// one whole line and one vertex (a point entity or a line endpoint). A
// line-to-line dimension stays a user row and is refused when its side goes.
function lineDistanceParts(
  feature: FilletSketchInput,
  known: ReadonlySet<string>,
  constraint: PartConstraint,
): LineDistanceParts | null {
  if (constraint.kind !== 'line_distance') return null
  const a = resolveField(known, constraint, 'a')
  const b = resolveField(known, constraint, 'b')
  if (a === null || b === null) return null
  const wholeLine = (resolved: VertexRefPoint): boolean =>
    resolved.point === undefined && entityInfo(feature, resolved.entity)?.kind === 'line'
  const pointOnLine = (resolved: VertexRefPoint): string | null =>
    resolved.point !== undefined && entityInfo(feature, resolved.entity)?.kind === 'line'
      ? resolved.entity
      : null
  if (wholeLine(a) && b.point !== undefined) {
    return { lineId: a.entity, point: b, pointOnLine: pointOnLine(b) }
  }
  if (wholeLine(b) && a.point !== undefined) {
    return { lineId: b.entity, point: a, pointOnLine: pointOnLine(a) }
  }
  return null
}

function lineDistanceHoldsAfterTrim(
  feature: FilletSketchInput,
  known: ReadonlySet<string>,
  constraint: PartConstraint,
  sideId: string,
  vertexKey: string,
  tangent: Point,
): boolean {
  if (constraint.kind !== 'line_distance' || typeof constraint.sign !== 'number') return false
  if (typeof constraint.value !== 'number' || !Number.isFinite(constraint.value)) return false
  const parts = lineDistanceParts(feature, known, constraint)
  if (parts === null) return false
  const info = entityInfo(feature, parts.lineId)
  if (info === null || info.kind !== 'line' || info.params.length < 4) return false
  const [x0, y0, x1, y1] = info.params
  const dx = x1 - x0
  const dy = y1 - y0
  const length = Math.hypot(dx, dy)
  if (!(length > 0)) return false
  const point = parts.point.entity === sideId && parts.point.point === vertexKey
    ? tangent
    : originalRefPoint(feature, parts.point)
  if (point === null) return false
  const signed = (dx / length) * (point[1] - y0) - (dy / length) * (point[0] - x0)
  return Math.abs(Math.abs(signed) - Math.abs(constraint.value)) <= 1e-4
}

function trimmedMove(
  moves: ReadonlyMap<string, TrimMove>,
  resolved: VertexRefPoint,
): TrimMove | null {
  if (resolved.point !== 'start' && resolved.point !== 'end') return null
  return moves.get(`${resolved.entity}\u0000${resolved.point}`) ?? null
}

function postRefPoint(
  feature: FilletSketchInput,
  moves: ReadonlyMap<string, TrimMove>,
  resolved: VertexRefPoint,
): Point | null {
  return trimmedMove(moves, resolved)?.point ?? originalRefPoint(feature, resolved)
}

function originalLineEnd(
  feature: FilletSketchInput,
  id: string,
  key: 'start' | 'end',
): Point | null {
  const info = entityInfo(feature, id)
  if (info === null || info.kind !== 'line' || info.params.length < 4) return null
  return key === 'start'
    ? [info.params[0], info.params[1]]
    : [info.params[2], info.params[3]]
}

function postLineEnd(
  feature: FilletSketchInput,
  moves: ReadonlyMap<string, TrimMove>,
  id: string,
  key: 'start' | 'end',
): Point | null {
  const moved = moves.get(`${id}\u0000${key}`)
  return moved !== undefined ? moved.point : originalLineEnd(feature, id, key)
}

function oppositeEndpoint(key: 'start' | 'end'): 'start' | 'end' {
  return key === 'start' ? 'end' : 'start'
}

function trimmedTrigger(
  moves: ReadonlyMap<string, TrimMove>,
  resolved: VertexRefPoint,
): TrimTrigger | null {
  const move = trimmedMove(moves, resolved)
  if (move === null) return null
  return { entity: resolved.entity, key: resolved.point ?? '', index: move.index }
}

function refuseTrimmedRow(cid: string, kind: string, trigger: TrimTrigger): string {
  return `corner ${trigger.index}: constraint "${cid}" (${kind}) names the trimmed endpoint `
    + `"${trigger.entity}:${trigger.key}"; the fillet cannot rewrite it, remove or re-anchor it first`
}

function midpointHolds(a: Point | null, b: Point | null, point: Point | null): boolean {
  if (a === null || b === null || point === null) return false
  return nearPoint([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], point)
}

function lineEndpointRef(
  feature: FilletSketchInput,
  resolved: VertexRefPoint,
): resolved is VertexRefPoint & { point: 'start' | 'end' } {
  return (resolved.point === 'start' || resolved.point === 'end')
    && entityInfo(feature, resolved.entity)?.kind === 'line'
}

function sideLineAt(
  lines: readonly LineInfo[],
  lineA: LineInfo,
  lineB: LineInfo,
  corner: Point,
): LineInfo | null {
  let fallback: LineInfo | null = null
  for (const line of lines) {
    if (line.id === lineA.id || line.id === lineB.id) continue
    if (Math.abs(cross(lineA.dir, line.dir)) <= PARALLEL_TOL) continue
    const end: Point = [line.params[2], line.params[3]]
    if (nearPoint(line.start, corner) || nearPoint(end, corner)) return line
    fallback ??= line
  }
  return fallback
}

function findLine(lines: readonly LineInfo[], id: string): LineInfo | null {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index].id === id) return lines[index]
  }
  return null
}

function auditMidpointRow(
  feature: FilletSketchInput,
  known: ReadonlySet<string>,
  constraint: PartConstraint,
  moves: ReadonlyMap<string, TrimMove>,
  lines: readonly LineInfo[],
): string | null {
  if (constraint.line !== undefined) {
    const lineRef = resolveField(known, constraint, 'line')
    if (lineRef === null) return null
    const pointRef = constraint.point !== undefined
      ? resolveField(known, constraint, 'point')
      : null
    let lineTrigger: TrimTrigger | null = null
    for (const [key, move] of moves) {
      const [entity, endpoint] = key.split('\u0000')
      if (entity !== lineRef.entity) continue
      // Match the Rust planner's sorted endpoint order ("end" before "start").
      if (lineTrigger !== null && endpoint >= lineTrigger.key) continue
      lineTrigger = { entity, key: endpoint, index: move.index }
    }
    const pointTrigger = pointRef !== null ? trimmedTrigger(moves, pointRef) : null
    if (lineTrigger === null && pointTrigger === null) return null
    const mid = (() => {
      const start = postLineEnd(feature, moves, lineRef.entity, 'start')
      const end = postLineEnd(feature, moves, lineRef.entity, 'end')
      if (start === null || end === null) return null
      return [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2] as Point
    })()
    const point = pointRef !== null ? postRefPoint(feature, moves, pointRef) : null
    if (mid !== null && point !== null && nearPoint(mid, point)) return null
    const trigger = pointTrigger ?? lineTrigger
    if (trigger === null) return null
    return refuseTrimmedRow(constraint.id, 'midpoint', trigger)
  }
  const pa = constraint.point_a !== undefined
    ? resolveField(known, constraint, 'point_a') : null
  const pb = constraint.point_b !== undefined
    ? resolveField(known, constraint, 'point_b') : null
  const pt = constraint.point !== undefined
    ? resolveField(known, constraint, 'point') : null
  if (pa === null || pb === null || pt === null) return null
  const triggers: TrimTrigger[] = []
  for (const resolved of [pa, pb, pt]) {
    const trigger = trimmedTrigger(moves, resolved)
    if (trigger !== null) triggers.push(trigger)
  }
  if (triggers.length === 0) return null
  const paPost = postRefPoint(feature, moves, pa)
  const pbPost = postRefPoint(feature, moves, pb)
  const ptPost = postRefPoint(feature, moves, pt)
  if (midpointHolds(paPost, pbPost, ptPost)) return null
  const pointNotMoved = trimmedMove(moves, pt) === null
  if (
    pointNotMoved
    && pa.entity !== pb.entity
    && lineEndpointRef(feature, pa)
    && lineEndpointRef(feature, pb)
  ) {
    const lineA = findLine(lines, pa.entity)
    const lineB = findLine(lines, pb.entity)
    if (lineA !== null && lineB !== null
      && Math.abs(cross(lineA.dir, lineB.dir)) <= PARALLEL_TOL) {
      const otherA: VertexRefPoint = {
        entity: pa.entity, point: oppositeEndpoint(pa.point),
      }
      const otherB: VertexRefPoint = {
        entity: pb.entity, point: oppositeEndpoint(pb.point),
      }
      if (
        midpointHolds(
          originalRefPoint(feature, pa),
          originalRefPoint(feature, pb),
          originalRefPoint(feature, pt),
        )
        && midpointHolds(
          originalRefPoint(feature, otherA),
          originalRefPoint(feature, otherB),
          originalRefPoint(feature, pt),
        )
        && midpointHolds(
          postRefPoint(feature, moves, otherA),
          postRefPoint(feature, moves, otherB),
          ptPost,
        )
      ) return null
      const corner = originalRefPoint(feature, pa)
      const point = originalRefPoint(feature, pt)
      if (
        corner !== null
        && point !== null
        && midpointHolds(
          originalRefPoint(feature, pa),
          originalRefPoint(feature, pb),
          originalRefPoint(feature, pt),
        )
        && sideLineAt(lines, lineA, lineB, corner) !== null
      ) return null
    }
  }
  return refuseTrimmedRow(constraint.id, 'midpoint', triggers[0])
}

function auditAxisPairRow(
  feature: FilletSketchInput,
  known: ReadonlySet<string>,
  constraint: PartConstraint,
  moves: ReadonlyMap<string, TrimMove>,
): string | null {
  if (constraint.a === undefined || constraint.b === undefined) return null
  const a = resolveField(known, constraint, 'a')
  const b = resolveField(known, constraint, 'b')
  if (a === null || b === null) return null
  const trigger = trimmedTrigger(moves, a) ?? trimmedTrigger(moves, b)
  if (trigger === null) return null
  const pa = postRefPoint(feature, moves, a)
  const pb = postRefPoint(feature, moves, b)
  if (pa !== null && pb !== null) {
    const holds = constraint.kind === 'horizontal'
      ? Math.abs(pa[1] - pb[1]) <= TOL_TOPOLOGY_MERGE
      : Math.abs(pa[0] - pb[0]) <= TOL_TOPOLOGY_MERGE
    if (holds) return null
  }
  return refuseTrimmedRow(constraint.id, constraint.kind, trigger)
}

function auditColinearRow(
  feature: FilletSketchInput,
  known: ReadonlySet<string>,
  constraint: PartConstraint,
  moves: ReadonlyMap<string, TrimMove>,
): string | null {
  if (constraint.a === undefined || constraint.b === undefined) return null
  const a = resolveField(known, constraint, 'a')
  const b = resolveField(known, constraint, 'b')
  if (a === null || b === null) return null
  const trigger = trimmedTrigger(moves, a) ?? trimmedTrigger(moves, b)
  if (trigger === null) return null
  let holds = true
  for (const [pointRef, lineRef] of [[a, b], [b, a]] as const) {
    if (trimmedMove(moves, pointRef) === null) continue
    const point = postRefPoint(feature, moves, pointRef)
    const info = entityInfo(feature, lineRef.entity)
    if (point === null || info === null || lineRef.point !== undefined
      || info.kind !== 'line' || info.params.length < 4) {
      holds = false
      break
    }
    const dx = info.params[2] - info.params[0]
    const dy = info.params[3] - info.params[1]
    const length = Math.hypot(dx, dy)
    if (length <= 0) {
      holds = false
      break
    }
    const distance = Math.abs(
      (point[0] - info.params[0]) * dy - (point[1] - info.params[1]) * dx,
    ) / length
    if (distance > TOL_TOPOLOGY_MERGE) {
      holds = false
      break
    }
  }
  return holds ? null : refuseTrimmedRow(constraint.id, 'colinear', trigger)
}

function auditCoincidentRow(
  feature: FilletSketchInput,
  known: ReadonlySet<string>,
  constraint: PartConstraint,
  moves: ReadonlyMap<string, TrimMove>,
): string | null {
  if (constraint.a === undefined || constraint.b === undefined) return null
  const a = resolveField(known, constraint, 'a')
  const b = resolveField(known, constraint, 'b')
  if (a === null || b === null) return null
  const trigger = trimmedTrigger(moves, a) ?? trimmedTrigger(moves, b)
  if (trigger === null) return null
  const isPoint = (resolved: VertexRefPoint): boolean =>
    resolved.point !== undefined || entityInfo(feature, resolved.entity)?.kind === 'point'
  let holds = false
  if (isPoint(a) && isPoint(b)) {
    const pa = postRefPoint(feature, moves, a)
    const pb = postRefPoint(feature, moves, b)
    holds = pa !== null && pb !== null && nearPoint(pa, pb)
  } else {
    const [pointRef, curveRef] = isPoint(a) ? [a, b] : isPoint(b) ? [b, a] : [null, null]
    if (pointRef !== null && curveRef !== null) {
      const point = postRefPoint(feature, moves, pointRef)
      const info = entityInfo(feature, curveRef.entity)
      if (point !== null && info !== null) {
        const foot = pointOnEntity(info.kind, info.params, point)
        holds = foot !== null && foot.distance <= TOL_TOPOLOGY_MERGE
      }
    }
  }
  return holds ? null : refuseTrimmedRow(constraint.id, 'coincident', trigger)
}

function auditTrimmedRows(
  feature: FilletSketchInput,
  planned: readonly PlannedFilletCorner[],
  lines: readonly LineInfo[],
  skipIds: ReadonlySet<string>,
): string | null {
  const moves = new Map<string, TrimMove>()
  planned.forEach((corner, index) => {
    for (const [side, vertex, point] of [
      [corner.a, corner.aVertex, corner.ta],
      [corner.b, corner.bVertex, corner.tb],
    ] as const) {
      const key = endpointMoveKey(vertex)
      if (key !== null) moves.set(`${side}\u0000${key}`, { point, index })
    }
  })
  if (moves.size === 0) return null
  const known = new Set((feature.entities ?? []).map(entity => entity.id))
  const jointRemoved = new Set(planned.flatMap(corner => corner.removeConstraintIds))
  for (const constraint of feature.constraints ?? []) {
    if (jointRemoved.has(constraint.id) || skipIds.has(constraint.id)) continue
    if (constraint.value !== undefined || constraint.driven === true) continue
    switch (constraint.kind) {
      case 'midpoint': {
        const reason = auditMidpointRow(feature, known, constraint, moves, lines)
        if (reason !== null) return reason
        break
      }
      case 'horizontal':
      case 'vertical': {
        const reason = auditAxisPairRow(feature, known, constraint, moves)
        if (reason !== null) return reason
        break
      }
      case 'colinear': {
        const reason = auditColinearRow(feature, known, constraint, moves)
        if (reason !== null) return reason
        break
      }
      case 'coincident': {
        const reason = auditCoincidentRow(feature, known, constraint, moves)
        if (reason !== null) return reason
        break
      }
      case 'dock': {
        if (constraint.point === undefined) break
        const point = resolveField(known, constraint, 'point')
        const trigger = point !== null ? trimmedTrigger(moves, point) : null
        if (trigger !== null) return refuseTrimmedRow(constraint.id, 'dock', trigger)
        break
      }
    }
  }
  return null
}

/**
 * Validate the whole step and return the geometry plus the side-dimension
 * constraints it replaces. Shared by the applier and the drive value rule so an
 * external step is refused for exactly the reason the document write would use;
 * the Rust reducer authors the direction rows.
 */
export function planFilletCorners(
  feature: FilletSketchInput,
  radius: number,
  corners: readonly FilletCorner[],
): FilletSketchPlan {
  const entities = feature.entities ?? []
  const initial = feature.initial ?? {}
  const constraints = feature.constraints ?? []
  const byId = new Map(entities.map(entity => [entity.id, entity]))
  const entityIds = new Set(entities.map(entity => entity.id))

  for (let index = 0; index < corners.length; index++) {
    for (const [id, key] of [[corners[index].a, 'a'], [corners[index].b, 'b']] as const) {
      if (!byId.has(id)) {
        return {
          code: 'unknown-target',
          reason: `corner ${index}: side "${id}" (${key}) names no entity in the sketch`,
        }
      }
    }
  }

  const heldByProjection = new Set(
    (feature.constraints ?? [])
      .filter(c => c.kind === 'projection' && typeof c.target === 'string')
      .map(c => String(c.target).replace(/^\$/, '')),
  )
  const sides: FilletCornerSide[] = entities.map(entity => ({
    id: entity.id,
    kind: entity.kind,
    params: initial[entity.id] ?? [],
    construction: entity.construction === true,
    heldByProjection: heldByProjection.has(entity.id),
  }))
  const geometry = planFilletGeometry(sides, corners, radius)
  if ('reason' in geometry) {
    return { code: geometry.missingId === undefined ? 'invalid' : 'unknown-target', reason: geometry.reason }
  }

  const planned: PlannedFilletCorner[] = []
  for (let index = 0; index < geometry.corners.length; index++) {
    const corner = corners[index]
    const geo = geometry.corners[index]
    const where = `corner ${index}`

    const joints = constraints.filter(c => isJoint(c, corner))
    const jointIds = new Set(joints.map(c => c.id))

    // A tangent between the two sides says the corner does not exist: the
    // "corner" is already a smooth blend.
    const tangent = constraints.find(c =>
      c.kind === 'tangent' && touchesEntity(c, corner.a) && touchesEntity(c, corner.b))
    if (tangent !== undefined) {
      return {
        code: 'invalid',
        reason: `${where}: sides "${corner.a}" and "${corner.b}" already meet tangentially `
          + `(constraint "${tangent.id}"); there is no corner to fillet`,
      }
    }

    for (const side of [
      { id: corner.a, key: corner.aVertex },
      { id: corner.b, key: corner.bVertex },
    ]) {
      const secondJoint = constraints.find(c =>
        c.kind === 'coincident' && !jointIds.has(c.id) && touchesVertex(c, side.id, side.key))
      if (secondJoint !== undefined) {
        return {
          code: 'invalid',
          reason: `${where}: the trimmed endpoint "${side.id}:${side.key}" carries a second coincident `
            + `(constraint "${secondJoint.id}"); a T-junction or duplicate joint is ambiguous`,
        }
      }

      const fixed = constraints.find(c =>
        c.kind === 'fixed'
        && (touchesEntity(c, side.id) || touchesVertex(c, side.id, side.key)))
      if (fixed !== undefined) {
        return {
          code: 'invalid',
          reason: `${where}: constraint "${fixed.id}" is a fixed on the trimmed endpoint `
            + `"${side.id}:${side.key}"; remove or re-anchor it first`,
        }
      }

      // Trimming changes the side's held shape, which is exactly what a Group
      // constraint forbids: the corner cannot be rounded while the entity is
      // glued to its current form. `touchesEntity` already matches a ref to one
      // of the entity's points (`$<eid>start`), so a group holding only the
      // corner point is caught too.
      const group = constraints.find(c => c.kind === 'group' && touchesEntity(c, side.id))
      if (group !== undefined) {
        return {
          code: 'invalid',
          reason: `${where}: side "${side.id}" is held by group constraint "${group.id}"; ungroup first`,
        }
      }

      const dimension = constraints.find(c =>
        c.value !== undefined
        && touchesVertex(c, side.id, side.key)
        && !lineDistanceHoldsAfterTrim(
          feature,
          entityIds,
          c,
          side.id,
          side.key,
          side.id === geo.a && side.key === geo.aVertex ? geo.ta : geo.tb,
        ))
      if (dimension !== undefined) {
        return {
          code: 'invalid',
          reason: `${where}: constraint "${dimension.id}" dimensions the trimmed endpoint `
            + `"${side.id}:${side.key}"; remove or re-anchor it first`,
        }
      }
    }

    planned.push({ ...geo, removeConstraintIds: [...jointIds] })
  }

  const lines: LineInfo[] = []
  for (const entity of entities) {
    const info = lineInfo({
      id: entity.id,
      kind: entity.kind,
      params: initial[entity.id] ?? [],
      construction: entity.construction === true,
    })
    if (info !== null) lines.push(info)
  }
  const lineById = new Map(lines.map(line => [line.id, line]))

  // The sides each corner trims, with the neighbour it shares that corner with.
  const trimmedSides = new Set<string>()
  const neighbours = new Map<string, Set<string>>()
  for (const corner of planned) {
    for (const [id, other] of [[corner.a, corner.b], [corner.b, corner.a]] as const) {
      trimmedSides.add(id)
      const set = neighbours.get(id) ?? new Set<string>()
      set.add(other)
      neighbours.set(id, set)
    }
  }
  const deletedSides = new Set<string>()
  for (const id of trimmedSides) {
    const line = lineById.get(id)
    if (line !== undefined && line.length - trimTotal(id, planned) <= TOL_TOPOLOGY_MERGE) {
      deletedSides.add(id)
    }
  }
  const survivingLines = lines.filter(line => !deletedSides.has(line.id))

  const parseRef = (text: string): { id: string; key?: string } | null => {
    if (!text.startsWith('$')) return null
    const bare = text.slice(1)
    if (entityIds.has(bare)) return { id: bare }
    for (const id of entityIds) {
      if (!bare.startsWith(id)) continue
      const suffix = bare.slice(id.length)
      if (isVertexPointKey(suffix)) return { id, key: suffix }
    }
    return null
  }
  const deletedEndpointCenter = (id: string, key: string): Point | null => {
    const atCorner = corners
      .map((corner, index) => ({ corner, index }))
      .filter(({ corner }) => {
        const touches = (corner.a === id && corner.aVertex === key)
          || (corner.b === id && corner.bVertex === key)
        return touches && (deletedSides.has(corner.a) || deletedSides.has(corner.b))
      })
    let index = atCorner[0]?.index ?? -1
    if (index < 0 && deletedSides.has(id)) {
      const endpoint = initial[id]?.slice(key === 'start' ? 0 : 2, key === 'start' ? 2 : 4)
      const candidates = corners
        .map((corner, cornerIndex) => ({ corner, index: cornerIndex }))
        .filter(({ corner }) => corner.a === id || corner.b === id)
        .map(({ corner, index: cornerIndex }) => {
          const geometry = planned[cornerIndex]
          const tangent = corner.a === id ? geometry.ta : geometry.tb
          const distance = endpoint && endpoint.length === 2
            ? Math.hypot(tangent[0] - endpoint[0], tangent[1] - endpoint[1])
            : 0
          return { index: cornerIndex, distance }
        })
        .sort((left, right) => left.distance - right.distance)
      index = candidates[0]?.index ?? -1
    }
    return index < 0 ? null : [planned[index].center[0], planned[index].center[1]]
  }
  const lineMidpoint = (id: string): Point | null => {
    const params = initial[id]
    if (params === undefined || params.length < 4) return null
    let start: Point = [params[0], params[1]]
    let end: Point = [params[2], params[3]]
    for (const corner of planned) {
      if (corner.a === id) {
        if (corner.aVertex === 'start') start = corner.ta
        else end = corner.ta
      }
      if (corner.b === id) {
        if (corner.bVertex === 'start') start = corner.tb
        else end = corner.tb
      }
    }
    return [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
  }
  const deletedVertexCenter = (text: string): Point | null => {
    const parsed = parseRef(text)
    if (parsed === null || parsed.key === undefined) return null
    return deletedEndpointCenter(parsed.id, parsed.key)
  }
  const pointOfRef = (text: string): Point | null => {
    if (text === '@builtin_origin') return [0, 0]
    const parsed = parseRef(text)
    if (parsed === null) return null
    const { id, key } = parsed
    const entity = byId.get(id)
    if (entity === undefined) return null
    const params = initial[id] ?? []
    if (entity.kind === 'point') return params.length >= 2 ? [params[0], params[1]] : null
    if (entity.kind === 'line') {
      if (key !== 'start' && key !== 'end') return null
      for (const corner of planned) {
        if (corner.a === id && corner.aVertex === key) return corner.ta
        if (corner.b === id && corner.bVertex === key) return corner.tb
      }
      return key === 'start' ? [params[0], params[1]] : [params[2], params[3]]
    }
    if ((entity.kind === 'arc' || entity.kind === 'circle') && (key === undefined || key === 'center')) {
      return params.length >= 2 ? [params[0], params[1]] : null
    }
    return null
  }
  const midpointProblem = (c: PartConstraint): string | null => {
    const fail = () => `constraint "${c.id}" is a midpoint on a side the fillet deletes, `
      + 'and its rewrite does not hold on the new geometry; remove or re-anchor it first'
    const pointText = typeof c.point === 'string' ? c.point : undefined
    if (pointText === undefined) return null
    const point = deletedVertexCenter(pointText) ?? pointOfRef(pointText)
    if (point === null) return fail()
    const lineText = typeof c.line === 'string' ? c.line : undefined
    if (lineText !== undefined) {
      const line = parseRef(lineText)
      if (line === null) return null
      if (!deletedSides.has(line.id)) {
        const mid = lineMidpoint(line.id)
        return mid !== null && Math.hypot(mid[0] - point[0], mid[1] - point[1]) <= 1e-4
          ? null : fail()
      }
      const targetA = deletedEndpointCenter(line.id, 'start')
      const targetB = deletedEndpointCenter(line.id, 'end')
      if (targetA === null || targetB === null) return fail()
      const same = Math.hypot(targetA[0] - targetB[0], targetA[1] - targetB[1]) <= TOL_TOPOLOGY_MERGE
      if (same) {
        return Math.hypot(targetA[0] - point[0], targetA[1] - point[1]) <= 1e-4 ? null : fail()
      }
      const mid = [(targetA[0] + targetB[0]) / 2, (targetA[1] + targetB[1]) / 2]
      return Math.hypot(mid[0] - point[0], mid[1] - point[1]) <= 1e-4 ? null : fail()
    }
    const paText = typeof c.point_a === 'string' ? c.point_a : undefined
    const pbText = typeof c.point_b === 'string' ? c.point_b : undefined
    if (paText === undefined || pbText === undefined) return null
    const centerA = deletedVertexCenter(paText)
    const centerB = deletedVertexCenter(pbText)
    const pa = centerA ?? pointOfRef(paText)
    const pb = centerB ?? pointOfRef(pbText)
    if (pa === null || pb === null) return fail()
    const sameCenter = centerA !== null && centerB !== null
      && Math.hypot(centerA[0] - centerB[0], centerA[1] - centerB[1]) <= TOL_TOPOLOGY_MERGE
    if (sameCenter) {
      return Math.hypot(pa[0] - point[0], pa[1] - point[1]) <= 1e-4 ? null : fail()
    }
    const mid = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2]
    return Math.hypot(mid[0] - point[0], mid[1] - point[1]) <= 1e-4 ? null : fail()
  }
  const constraintRefsOf = (c: PartConstraint): unknown[] => {
    const refs: unknown[] = []
    for (const field of CONSTRAINT_REF_FIELDS) {
      const value = c[field]
      if (typeof value === 'string') refs.push(value)
    }
    if (Array.isArray(c.refs)) refs.push(...c.refs)
    if (typeof c.circle === 'string') refs.push(c.circle)
    return refs
  }
  const namesDeletedSide = (c: PartConstraint): boolean =>
    constraintRefsOf(c).some(ref =>
      typeof ref === 'string' && [...deletedSides].some(id => refMatchesEntity(ref, id)))

  const midpointTouchesDeleted = (c: PartConstraint): boolean => c.kind === 'midpoint'
    && [c.point, c.point_a, c.point_b].some(value => {
      if (typeof value !== 'string') return false
      const parsed = parseRef(value)
      return parsed !== null && deletedSides.has(parsed.id)
    })
  const lineDistanceDeletedHandled = (c: PartConstraint): boolean => {
    if (typeof c.sign !== 'number' || typeof c.value !== 'number') return false
    if (!Number.isFinite(c.value)) return false
    const parts = lineDistanceParts(feature, entityIds, c)
    if (parts === null) return false
    const line = lineById.get(parts.lineId)
    if (line === undefined) return false
    const lineDeleted = deletedSides.has(parts.lineId)
    const pointDeleted = deletedSides.has(parts.point.entity)
    if (!lineDeleted && !pointDeleted) return false
    const pointOnLine = parts.pointOnLine !== null ? lineById.get(parts.pointOnLine) : undefined
    const overall = pointOnLine !== undefined
      && Math.abs(cross(pointOnLine.dir, line.dir)) <= PARALLEL_TOL
    if (overall) {
      const deletedSide = lineDeleted ? parts.lineId : parts.pointOnLine!
      const survivingSide = lineDeleted ? parts.pointOnLine! : parts.lineId
      if (deletedSides.has(survivingSide)) {
        const axis = Math.abs(line.dir[0]) <= PARALLEL_TOL ? 0
          : Math.abs(line.dir[1]) <= PARALLEL_TOL ? 1 : null
        if (axis === null) return false
        const first = planned.find(corner => corner.a === deletedSide || corner.b === deletedSide)
        const second = planned.find(corner => corner.a === survivingSide || corner.b === survivingSide)
        if (first === undefined || second === undefined) return false
        const delta = Math.abs(second.center[axis] - first.center[axis])
        return Math.abs(Math.abs(c.value) - (2 * radius + delta)) <= 1e-3
      }
      return planned.some(corner => corner.a === deletedSide || corner.b === deletedSide)
    }
    if (!lineDeleted || pointDeleted) return false
    const axisAligned = Math.abs(line.dir[0]) <= PARALLEL_TOL
      || Math.abs(line.dir[1]) <= PARALLEL_TOL
    if (!axisAligned) return false
    if (!planned.some(corner => corner.a === parts.lineId || corner.b === parts.lineId)) return false
    return originalRefPoint(feature, parts.point) !== null
  }
  const consumedExistingArcIds = (): Set<string> => {
    const existingOrder = new Map<string, number>()
    const existingParams = new Map<string, readonly number[]>()
    const existingConstruction = new Map<string, boolean>()
    for (const entity of entities) {
      if (entity.kind !== 'arc') continue
      const params = initial[entity.id]
      if (params === undefined || params.length < 5) continue
      existingOrder.set(entity.id, existingOrder.size)
      existingParams.set(entity.id, params)
      existingConstruction.set(entity.id, entity.construction === true)
    }
    if (existingOrder.size === 0) return new Set()
    const arcEndPoint = (id: string, end: 'start' | 'end'): Point | null => {
      const params = existingParams.get(id)
      if (params === undefined) return null
      const deg = end === 'start' ? params[3] : params[4]
      const rad = deg * Math.PI / 180
      return [
        params[0] + params[2] * Math.cos(rad),
        params[1] + params[2] * Math.sin(rad),
      ]
    }
    const nodes: Array<{ point: Point; arcs: Set<string>; corners: Set<number> }> = []
    const attach = (point: Point, member: { arc?: string; corner?: number }): void => {
      let node = nodes.find(existing => nearPoint(existing.point, point))
      if (node === undefined) {
        node = { point, arcs: new Set<string>(), corners: new Set<number>() }
        nodes.push(node)
      }
      if (member.arc !== undefined) node.arcs.add(member.arc)
      if (member.corner !== undefined) node.corners.add(member.corner)
    }
    const usedExisting = new Set<string>()
    for (const sideId of deletedSides) {
      const side = lineById.get(sideId)
      if (side === undefined || side.params.length < 4) continue
      const endpoints: Array<['start' | 'end', Point]> = [
        ['start', [side.params[0], side.params[1]]],
        ['end', [side.params[2], side.params[3]]],
      ]
      for (const [key, endpointPoint] of endpoints) {
        const sref = localEntityRef(sideId, key)
        const wholeSide = localEntityRef(sideId)
        for (const c of constraints) {
          const refs = constraintRefsOf(c).filter((ref): ref is string => typeof ref === 'string')
          if (c.kind === 'coincident') {
            if (!refs.includes(sref)) continue
            for (const other of refs) {
              if (other === sref) continue
              const parsed = parseRef(other)
              if (parsed === null || byId.get(parsed.id)?.kind !== 'arc') continue
              attach(endpointPoint, { arc: parsed.id })
              usedExisting.add(parsed.id)
            }
          } else if (c.kind === 'tangent') {
            if (!refs.includes(wholeSide)) continue
            for (const other of refs) {
              if (other === wholeSide) continue
              const parsed = parseRef(other)
              if (parsed === null || byId.get(parsed.id)?.kind !== 'arc') continue
              const start = arcEndPoint(parsed.id, 'start')
              const end = arcEndPoint(parsed.id, 'end')
              if (start === null || end === null) continue
              const nearest = nearPoint(start, endpointPoint) ? start : end
              if (Math.hypot(nearest[0] - endpointPoint[0], nearest[1] - endpointPoint[1])
                > TOL_TOPOLOGY_MERGE) continue
              attach(endpointPoint, { arc: parsed.id })
              usedExisting.add(parsed.id)
            }
          }
        }
      }
    }
    for (const [index, corner] of planned.entries()) {
      if (deletedSides.has(corner.a)) attach(corner.ta, { corner: index })
      if (deletedSides.has(corner.b)) attach(corner.tb, { corner: index })
    }
    const usedIds = [...usedExisting].sort((a, b) => (existingOrder.get(a) ?? 0) - (existingOrder.get(b) ?? 0))
    const pieceOfExisting = new Map(usedIds.map((id, index) => [id, index]))
    const parent = Array.from({ length: usedIds.length + planned.length }, (_, i) => i)
    const find = (index: number): number => {
      let root = index
      while (parent[root] !== root) root = parent[root]
      while (parent[index] !== root) {
        const next = parent[index]
        parent[index] = root
        index = next
      }
      return root
    }
    const union = (left: number, right: number): void => {
      const a = find(left)
      const b = find(right)
      if (a !== b) parent[b] = a
    }
    const pieceCircle = (piece: number): { center: Point; radius: number; construction: boolean } => {
      if (piece < usedIds.length) {
        const id = usedIds[piece]
        const params = existingParams.get(id)!
        return {
          center: [params[0], params[1]],
          radius: params[2],
          construction: existingConstruction.get(id) === true,
        }
      }
      const corner = planned[piece - usedIds.length]
      return { center: corner.center, radius: corner.radius, construction: corner.construction }
    }
    const sameCircle = (left: number, right: number): boolean => {
      if (left === right) return false
      const a = pieceCircle(left)
      const b = pieceCircle(right)
      return a.construction === b.construction
        && Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) <= TOL_TOPOLOGY_MERGE
        && Math.abs(a.radius - b.radius) <= TOL_TOPOLOGY_MERGE
    }
    for (const node of nodes) {
      const pieces: number[] = [
        ...[...node.arcs].map(id => pieceOfExisting.get(id)).filter((piece): piece is number => piece !== undefined),
        ...[...node.corners].map(corner => usedIds.length + corner),
      ]
      for (let i = 0; i < pieces.length; i++) {
        for (let j = i + 1; j < pieces.length; j++) {
          if (sameCircle(pieces[i], pieces[j])) union(pieces[i], pieces[j])
        }
      }
    }
    const components = new Map<number, string[]>()
    for (const id of usedIds) {
      const root = find(pieceOfExisting.get(id)!)
      const list = components.get(root) ?? []
      list.push(id)
      components.set(root, list)
    }
    const consumed = new Set<string>()
    for (const list of components.values()) {
      if (list.length < 2) continue
      list.sort((a, b) => (existingOrder.get(a) ?? 0) - (existingOrder.get(b) ?? 0))
      for (const id of list.slice(1)) consumed.add(id)
    }
    return consumed
  }
  const consumedArcs = consumedExistingArcIds()
  const auditSkipIds = new Set<string>()
  for (const c of constraints) {
    const midpointTouches = midpointTouchesDeleted(c)
    if (!namesDeletedSide(c) && !midpointTouches) continue
    auditSkipIds.add(c.id)
    if (c.driven === true) continue
    if (c.kind === 'midpoint') {
      const problem = midpointProblem(c)
      if (problem !== null) return { code: 'invalid', reason: problem }
      continue
    }
    if ([
      'coincident', 'tangent', 'horizontal', 'vertical', 'parallel', 'normal',
      'angle', 'colinear', 'equal_length', 'length',
    ].includes(c.kind)) continue
    if (c.kind === 'ngon') {
      const refs = Array.isArray(c.refs) ? c.refs : []
      const members = refs
        .map(ref => typeof ref === 'string' ? parseRef(ref)?.id : undefined)
        .filter((id): id is string => id !== undefined)
      const allDeleted = refs.length > 0
        && members.length === refs.length
        && members.every(id => deletedSides.has(id))
      const circleRef = typeof c.circle === 'string' ? parseRef(c.circle) : null
      const circleKind = circleRef !== null ? byId.get(circleRef.id)?.kind : undefined
      const touchesMember = planned.some(corner =>
        members.some(id => corner.a === id || corner.b === id))
      if (allDeleted && circleRef !== null
        && (circleKind === 'circle' || circleKind === 'arc')
        && !consumedArcs.has(circleRef.id)
        && touchesMember) continue
    }
    if (c.kind === 'line_distance' && lineDistanceDeletedHandled(c)) continue
    const side = [...deletedSides].sort().find(id => touchesEntity(c, id)) ?? ''
    return {
      code: 'invalid',
      reason: `the fillet deletes side "${side}", which constraint "${c.id}" (${c.kind}) names; `
        + 'remove or re-anchor it first',
    }
  }
  const trimmedRefusal = auditTrimmedRows(feature, planned, survivingLines, auditSkipIds)
  if (trimmedRefusal !== null) return { code: 'invalid', reason: trimmedRefusal }

  const removeConstraintIds: string[] = []
  const addConstraints: PlannedFilletConstraint[] = []
  const usedPairs = new Set<string>()

  // A driving `length` dimension measured the side before the trim. Left as-is
  // it asserts a straight run the fillet just shortened, which the solver
  // answers by collapsing the arcs. Replace it with what the user meant. A
  // driven row on a surviving side only measures, so it stays in place and
  // follows the trimmed side; a deleted side has nothing left to measure.
  for (const id of [...trimmedSides].sort()) {
    for (const dimension of constraints) {
      if (dimension.kind !== 'length' || dimension.value === undefined) continue
      if (!touchesEntity(dimension, id)) continue
      if (dimension.driven === true) {
        if (deletedSides.has(id)) removeConstraintIds.push(dimension.id)
        continue
      }
      if (typeof dimension.value !== 'number' || !Number.isFinite(dimension.value)) {
        return {
          code: 'invalid',
          reason: `the trimmed side "${id}" carries length dimension "${dimension.id}" with an expression value; `
            + 'the fillet cannot evaluate it, so edit or delete the dimension first',
        }
      }
      const side = lineById.get(id)
      if (side === undefined) continue
      const pair = overallPair(
        side,
        dimension.value,
        survivingLines,
        neighbours.get(id) ?? new Set(),
        usedPairs,
      )
      if (deletedSides.has(id)) {
        if (pair !== null && Math.abs(Math.abs(dimension.value) - 2 * radius) > TOL_TOPOLOGY_MERGE) {
          usedPairs.add([pair.line.id, pair.point.id].sort().join('|'))
          addConstraints.push({
            kind: 'line_distance',
            targets: [`entity:${feature.id}:${pair.line.id}`, `vertex:${feature.id}:${pair.point.id}:start`],
            value: round(Math.abs(dimension.value)),
            sign: pair.sign,
            ...(dimension.pos !== undefined ? { pos: [dimension.pos[0], dimension.pos[1]] as [number, number] } : {}),
          })
        }
        removeConstraintIds.push(dimension.id)
        continue
      }
      const pairRedundantWithArc = pair !== null
        && Math.abs(Math.abs(dimension.value) - 2 * radius) <= TOL_TOPOLOGY_MERGE
        && entities.some(entity =>
          entity.kind === 'arc'
          && constraints.some(c => c.kind === 'tangent'
            && touchesEntity(c, entity.id) && touchesEntity(c, pair.line.id))
          && constraints.some(c => c.kind === 'tangent'
            && touchesEntity(c, entity.id) && touchesEntity(c, pair.point.id)))
      if (pairRedundantWithArc) {
        removeConstraintIds.push(dimension.id)
        continue
      }
      const survivingPair = pair
      if (survivingPair !== null) {
        usedPairs.add([survivingPair.line.id, survivingPair.point.id].sort().join('|'))
        addConstraints.push({
          kind: 'line_distance',
          targets: [`entity:${feature.id}:${survivingPair.line.id}`, `vertex:${feature.id}:${survivingPair.point.id}:start`],
          value: round(Math.abs(dimension.value)),
          sign: survivingPair.sign,
          ...(dimension.pos !== undefined ? { pos: [dimension.pos[0], dimension.pos[1]] as [number, number] } : {}),
        })
      } else {
        const straight = round(dimension.value - trimTotal(id, planned))
        // The geometry plan already refuses a radius that consumes the line, so
        // this is positive by construction; the guard keeps a rounding edge from
        // authoring a zero length.
        const value = straight > 0 ? straight : round(side.length)
        addConstraints.push({
          kind: 'length',
          targets: [`entity:${feature.id}:${id}`],
          value,
          ...(dimension.pos !== undefined ? { pos: [dimension.pos[0], dimension.pos[1]] as [number, number] } : {}),
        })
      }
      removeConstraintIds.push(dimension.id)
    }
  }

  return { corners: planned, removeConstraintIds, addConstraints }
}

/**
 * fillet_corners: trim each named side to its tangent point and join the pair
 * with a tangent arc. One mutation is one undo entry, whatever the corner count.
 */
export function applyFilletCorners(
  doc: PartDoc,
  featureId: string,
  radius: number,
  corners: readonly FilletCorner[],
): void {
  applyPieceMutation(doc, { type: 'fillet_corners', featureId, radius, corners: [...corners] })
}
