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
// - every other constraint is left alone.

import type { PartConstraint, PartDoc, SketchFeature } from '@/types/cad'
import { isVertexPointKey } from '@/types/vertexKeys'
import { TOL_TOPOLOGY_MERGE } from '@/kernel/solverConstants'
import {
  planFilletGeometry,
  type FilletCorner,
  type FilletCornerSide,
  type FilletGeometry,
} from '@/utils/geometry/filletCorner'
import { CONSTRAINT_REF_FIELDS, isVertexKeyRef, refMatchesEntity, round } from './helpers'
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
        c.value !== undefined && touchesVertex(c, side.id, side.key))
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

  const entityIds = new Set(entities.map(entity => entity.id))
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
    let index = corners.findIndex(corner => {
      const atCorner = (corner.a === id && corner.aVertex === key)
        || (corner.b === id && corner.bVertex === key)
      return atCorner && (deletedSides.has(corner.a) || deletedSides.has(corner.b))
    })
    if (index < 0 && deletedSides.has(id)) {
      index = corners.findIndex(corner => corner.a === id || corner.b === id)
    }
    return index < 0 ? null : [planned[index].center[0], planned[index].center[1]]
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
    if (point === null) return null
    const lineText = typeof c.line === 'string' ? c.line : undefined
    if (lineText !== undefined) {
      const line = parseRef(lineText)
      if (line === null || !deletedSides.has(line.id)) return null
      const targetA = deletedEndpointCenter(line.id, 'start')
      const targetB = deletedEndpointCenter(line.id, 'end')
      if (targetA === null || targetB === null) return null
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
    if (pa === null || pb === null) return null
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

  for (const c of constraints) {
    const midpointTouches = c.kind === 'midpoint'
      && [c.point, c.point_a, c.point_b].some(value =>
        typeof value === 'string' && deletedVertexCenter(value) !== null)
    if (!namesDeletedSide(c) && !midpointTouches) continue
    if (c.driven === true) continue
    if (c.kind === 'midpoint') {
      const problem = midpointProblem(c)
      if (problem !== null) return { code: 'invalid', reason: problem }
      continue
    }
    if ([
      'coincident', 'tangent', 'horizontal', 'vertical', 'parallel', 'normal',
      'angle', 'colinear', 'concentric', 'ngon', 'dock', 'equal_length',
      'length',
    ].includes(c.kind)) continue
    const side = [...deletedSides].find(id => touchesEntity(c, id)) ?? ''
    return {
      code: 'invalid',
      reason: `the fillet deletes side "${side}", which constraint "${c.id}" (${c.kind}) names; `
        + 'remove or re-anchor it first',
    }
  }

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
      if (pair !== null) {
        usedPairs.add([pair.line.id, pair.point.id].sort().join('|'))
        addConstraints.push({
          kind: 'line_distance',
          targets: [`entity:${feature.id}:${pair.line.id}`, `vertex:${feature.id}:${pair.point.id}:start`],
          value: round(Math.abs(dimension.value)),
          sign: pair.sign,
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
