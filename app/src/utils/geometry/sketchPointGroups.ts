// PURE LOGIC -- no three.js, no React, no store.
//
// A sketch point is a place, not one arbitrary vertex id among a pile of
// co-located ones. This module derives coordinate-backed point groups from the
// solved sketch geometry using the same tolerance and 2D cell index the picker
// uses for co-located marks. Constraints still hold the solver's per-entity
// points together; they do not decide whether two points are one visible handle.
import type { Sketch, LineSegment, Circle, Arc, PointEntity, Ellipse, Spline, FitSpline } from '@/types/cad'
import { getEntityKind } from '@/types/cad'
import { ellipseAxisPoints, ELLIPSE_AXIS_KEYS } from '@/utils/geometry/ellipseAxis'
import {
  pointCell, pointCellKey, pointsCoincide, POINT_CELL_NEIGHBOURS, MARK_ABS_TOL, MARK_REL_TOL,
} from '@/utils/geometry/pointCoincidence'

// Resting dot radius in CSS pixels per point kind, moved out of EntityLines so
// rendering and the group's deterministic dot size read one table. Kept in the
// pure leaf so utils never imports the component tree.
export const SKETCH_DOT_PX = {
  endpoint: 4,
  control: 3,
  fitPoint: 3.5,
  center: 2.5,
  point: 5,
  inferredRing: 4,
} as const

export const SKETCH_POINT_DOT_RADIUS_PX = SKETCH_DOT_PX.point

export interface SketchVertexEntry {
  id: string
  entityId: string
  vertexKey: string
  x: number
  y: number
  px: number
  inferred?: boolean
}

/** One member of a point group: a per-entity sketch vertex or an inferred
 *  contact handle (`dock:` / `isect:`). */
export type PointGroupMember = SketchVertexEntry

export interface SketchPointGroup {
  /** The group's canonical member id: the first real vertex in entry order, or
   *  the first inferred handle when the group holds no real vertex. */
  anchorId: string
  anchor: PointGroupMember
  members: PointGroupMember[]
  memberIds: string[]
  // The anchor's sketch-local position.
  position: [number, number]
  // Largest resting radius among real members, else the inferred ring radius.
  dotPx: number
  kind: 'vertex' | 'inferred' | 'mixed'
}

export interface SketchPointGroupIndex {
  groups: SketchPointGroup[]
  groupOf(id: string): SketchPointGroup | undefined
  anchorOf(id: string): string | undefined
  memberIdsOf(id: string): readonly string[]
}

export interface InferredPointEntry {
  id: string
  position: readonly [number, number]
}

function pushEntry(
  out: SketchVertexEntry[],
  featureId: string,
  entityId: string,
  vertexKey: string,
  x: number,
  y: number,
  px: number,
): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  out.push({
    id: `vertex:${featureId}:${entityId}:${vertexKey}`,
    entityId,
    vertexKey,
    x,
    y,
    px,
  })
}

/** Every sketch vertex entry `buildSketchVertices` and the renderer draw, in
 *  the entity/point order both have always used. Non-finite points are skipped
 *  so a NaN never buckets at the origin. */
export function sketchVertexEntries(featureId: string, sketch: Sketch): SketchVertexEntry[] {
  const out: SketchVertexEntry[] = []
  for (const [entityId, entity] of Object.entries(sketch)) {
    const kind = getEntityKind(entity)
    if (kind === 'line') {
      const l = entity as LineSegment
      pushEntry(out, featureId, entityId, 'start', l.start[0], l.start[1], SKETCH_DOT_PX.endpoint)
      pushEntry(out, featureId, entityId, 'end', l.end[0], l.end[1], SKETCH_DOT_PX.endpoint)
    } else if (kind === 'arc') {
      const a = entity as Arc
      pushEntry(out, featureId, entityId, 'start', a.start[0], a.start[1], SKETCH_DOT_PX.endpoint)
      pushEntry(out, featureId, entityId, 'end', a.end[0], a.end[1], SKETCH_DOT_PX.endpoint)
      pushEntry(out, featureId, entityId, 'center', a.center[0], a.center[1], SKETCH_DOT_PX.center)
    } else if (kind === 'circle') {
      const c = entity as Circle
      pushEntry(out, featureId, entityId, 'center', c.center[0], c.center[1], SKETCH_DOT_PX.center)
    } else if (kind === 'ellipse') {
      const el = entity as Ellipse
      pushEntry(out, featureId, entityId, 'center', el.center[0], el.center[1], SKETCH_DOT_PX.center)
      const ap = ellipseAxisPoints(el.center[0], el.center[1], el.a, el.b, el.theta)
      for (const key of ELLIPSE_AXIS_KEYS) {
        pushEntry(out, featureId, entityId, key, ap[key][0], ap[key][1], SKETCH_DOT_PX.endpoint)
      }
    } else if (kind === 'spline') {
      const sp = entity as Spline
      pushEntry(out, featureId, entityId, 'start', sp.p1[0], sp.p1[1], SKETCH_DOT_PX.endpoint)
      pushEntry(out, featureId, entityId, 'c1', sp.p2[0], sp.p2[1], SKETCH_DOT_PX.control)
      pushEntry(out, featureId, entityId, 'c2', sp.p3[0], sp.p3[1], SKETCH_DOT_PX.control)
      pushEntry(out, featureId, entityId, 'end', sp.p4[0], sp.p4[1], SKETCH_DOT_PX.endpoint)
    } else if (kind === 'fit_spline') {
      const fs = entity as FitSpline
      if (fs.points.length === 0) continue
      pushEntry(out, featureId, entityId, 'start', fs.points[0][0], fs.points[0][1], SKETCH_DOT_PX.endpoint)
      fs.points.slice(1, -1).forEach((p, i) => {
        pushEntry(out, featureId, entityId, `fit${i + 1}`, p[0], p[1], SKETCH_DOT_PX.fitPoint)
      })
      const last = fs.points[fs.points.length - 1]
      pushEntry(out, featureId, entityId, 'end', last[0], last[1], SKETCH_DOT_PX.endpoint)
      if (fs.handleStart) {
        pushEntry(out, featureId, entityId, 'c1', fs.handleStart[0], fs.handleStart[1], SKETCH_DOT_PX.control)
      }
      if (fs.handleEnd) {
        pushEntry(out, featureId, entityId, 'c2', fs.handleEnd[0], fs.handleEnd[1], SKETCH_DOT_PX.control)
      }
    } else if (kind === 'point') {
      const p = entity as PointEntity
      pushEntry(out, featureId, entityId, 'xy', p.x, p.y, SKETCH_DOT_PX.point)
    }
  }
  return out
}

/**
 * Coordinate-backed point groups for one sketch, in deterministic entry order.
 * Real vertices come first, then any inferred `dock:`/`isect:` candidates, so a
 * group anchor is always the first real vertex and matches the registration
 * order the resolver uses for its first co-located candidate.
 */
export function sketchPointGroups(
  featureId: string,
  sketch: Sketch,
  inferred?: ReadonlyArray<InferredPointEntry>,
): SketchPointGroupIndex {
  const entries: SketchVertexEntry[] = sketchVertexEntries(featureId, sketch)
  for (const candidate of inferred ?? []) {
    const x = candidate.position[0]
    const y = candidate.position[1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    entries.push({
      id: candidate.id,
      entityId: '',
      vertexKey: '',
      x,
      y,
      px: SKETCH_DOT_PX.inferredRing,
      inferred: true,
    })
  }

  const parent = entries.map((_, i) => i)
  const find = (i: number): number => {
    let r = i
    while (parent[r] !== r) r = parent[r]
    while (parent[i] !== r) {
      const next = parent[i]
      parent[i] = r
      i = next
    }
    return r
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    if (ra < rb) parent[rb] = ra
    else parent[ra] = rb
  }

  // Bucket earlier entries by cell. A window pair is never more than one cell
  // apart, so comparing against the 9 neighbour buckets is enough; the
  // union-find grows the transitive clusters the same way IdRegistry does.
  const buckets = new Map<string, number[]>()
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const [cx, cy] = pointCell(entry.x, entry.y)
    for (const [dx, dy] of POINT_CELL_NEIGHBOURS) {
      const bucket = buckets.get(pointCellKey(cx + dx, cy + dy))
      if (!bucket) continue
      for (const j of bucket) {
        const other = entries[j]
        if (pointsCoincide(entry.x, entry.y, other.x, other.y)) union(i, j)
      }
    }
    const key = pointCellKey(cx, cy)
    const at = buckets.get(key)
    if (at) at.push(i)
    else buckets.set(key, [i])
  }

  const byRoot = new Map<number, SketchVertexEntry[]>()
  for (let i = 0; i < entries.length; i++) {
    const root = find(i)
    const member = entries[i]
    const group = byRoot.get(root)
    if (group) group.push(member)
    else byRoot.set(root, [member])
  }

  const groups: SketchPointGroup[] = []
  const groupById = new Map<string, SketchPointGroup>()
  const memberIdsById = new Map<string, readonly string[]>()
  for (const members of byRoot.values()) {
    const anchor = members[0]
    const real = members.filter(m => !m.inferred)
    const inferredCount = members.length - real.length
    const dotPx = real.length > 0
      ? Math.max(...real.map(m => m.px))
      : Math.max(...members.map(m => m.px))
    const group: SketchPointGroup = {
      anchorId: anchor.id,
      anchor,
      members,
      memberIds: members.map(m => m.id),
      position: [anchor.x, anchor.y],
      dotPx,
      kind: real.length === 0 ? 'inferred' : inferredCount > 0 ? 'mixed' : 'vertex',
    }
    groups.push(group)
    for (const member of members) {
      groupById.set(member.id, group)
    }
    for (const id of group.memberIds) memberIdsById.set(id, group.memberIds)
  }

  return {
    groups,
    groupOf: id => groupById.get(id),
    anchorOf: id => groupById.get(id)?.anchorId,
    memberIdsOf: id => memberIdsById.get(id) ?? (groupById.has(id) ? [id] : []),
  }
}

/** True when any member of the group is selected or held as an edit reference. */
export function groupSelected(
  group: SketchPointGroup,
  normalSelection: ReadonlySet<string>,
  editReferences?: ReadonlySet<string>,
): boolean {
  return group.memberIds.some(id =>
    normalSelection.has(id) || editReferences?.has(id) === true)
}

/** True when the hovered vertex id is the group anchor or any member alias. */
export function groupHovered(
  group: SketchPointGroup,
  hoveredVertexId: string | null,
): boolean {
  return hoveredVertexId !== null && group.memberIds.includes(hoveredVertexId)
}

/** True when a hovered constraint/operand names any member as `entity:key`, or
 *  names a sketch point entity by its bare entity id (its `xy` point is the
 *  whole entity). */
export function groupConstraintHovered(
  group: SketchPointGroup,
  hoveredConstraintEntityIds: ReadonlySet<string>,
): boolean {
  if (hoveredConstraintEntityIds.size === 0) return false
  for (const member of group.members) {
    if (member.inferred) continue
    if (hoveredConstraintEntityIds.has(`${member.entityId}:${member.vertexKey}`)) return true
    if (member.vertexKey === 'xy' && hoveredConstraintEntityIds.has(member.entityId)) return true
  }
  return false
}

export { MARK_ABS_TOL, MARK_REL_TOL }
