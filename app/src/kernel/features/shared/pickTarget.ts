// One viewport pick reduced to what an instance pattern needs: a point to put
// the reference on, and a normal to turn a copy onto (or null when the pick
// carries none). The dispatch table is the plan's: a sketch entity takes its
// point from its kind and the sketch plane's normal; a body face, edge or vertex
// is read from its own geometry. A cylindrical or conical face and a circular
// edge take their sense from the free-end rule (shared/axisSense.ts), which is
// the same rule the linear direction pick uses.
//
// A face is not a point (user, 2026-12-13: "an arbitrary face is not a point
// and you give it the centroid; that's wrong"). A flat face gives a point only
// from an outline with one obvious centre, a single full circle or a clean
// rectangle, and any other face refuses by name. A centroid is never a target.
//
// A pick that resolves to no target is returned as null and the caller drops it
// with a warning naming the pick. A pick that names something the table refuses
// (a whole body, a whole sketch where one point is wanted, an arbitrary face)
// throws, so the sentence reaches the feature instead of being silently
// dropped. The instance pattern's target list expands a sketch row before the
// table sees it, so a sketch is only refused there as a single-point pick (its
// `reference`).

import type { DisposeScope } from '../../occ/disposeScope'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { HandleTable } from '../../occ/handleTable'
import type { PartSolid } from '../../types3d'
import type { Repository } from '../../query'
import { exploreEdges } from '../../occ/edgeModifier'
import { edgeToGeom, faceNormal, faceSurfaceFrame, type Vec3 } from '../../occ/primitives'
import type { EdgeData, EdgeDataLine } from '@/types/cad'
import { sha256Hex } from '../../sha256'
import { resolveBarePlaneId, TOL_TOPOLOGY_MERGE } from '../../solverConstants'
import { parseSketchEntityRef, sketchIdFromQuery, soleEntityInQuery } from './partRef'
import { buildFaceIndex, resolveFacesByQuery, type FaceIndex } from './faceResolution'
import { resolveSketchPlane } from '../postRegister'
import { sketchToWorld2d, type PlaneLike } from './planes'
import { resolveAxisCarrier, type AxisSenseContext } from './axisSense'
import { pickPhrase } from '@/utils/query/pickName'

type Dict = Record<string, unknown>

export interface PickTarget {
  // The stable naming key: the sketch entity id, or a short hash of the pick
  // ref so deleting an earlier pick cannot rename a later copy's faces.
  key: string
  // A readable label for the editor hint and warning text.
  label: string
  point: Vec3
  normal: Vec3 | null
  // What the pick names, when it names a sketch entity: `<sketchId>:<entityId>`.
  // Two sketches may both hold an entity id `p1`, so the naming key alone cannot
  // tell whether two picks reached the same point; the callers that dedupe read
  // this first and fall back to the point's position.
  identity?: string
}

export interface PickTargetContext {
  oc: OccModule
  scope: DisposeScope
  table: HandleTable
  globalRepo: Repository
  partStore: Record<string, PartSolid>
  featuresById: Record<string, Dict>
}

function unit(v: readonly number[] | null | undefined): Vec3 | null {
  if (v === null || v === undefined) return null
  const len = Math.hypot(v[0], v[1], v[2])
  return len < 1e-12 ? null : [v[0] / len, v[1] / len, v[2] / len]
}

function shortRefKey(ref: string): string {
  return sha256Hex(ref).slice(0, 8)
}

function isSketchEntityPick(ctx: PickTargetContext, ref: string): { sketchId: string; entityId: string } | null {
  const direct = parseSketchEntityRef(ref)
  if (direct !== null) return { sketchId: direct.sketchId, entityId: direct.eid }
  // A bare `@<sketchId>` is the whole-sketch pick the targets list refuses.
  const bare = ref.replace(/^[@$]/, '')
  if (ctx.featuresById[bare]?.kind === 'sketch') return { sketchId: bare, entityId: '' }
  // A headless script reaches the same entity as `@<sketchId>/<entityId>`; the
  // sketch is only a sketch when the document says so.
  const slash = /^@([^/]+)\/(.+)$/.exec(ref)
  if (slash !== null) {
    const sketch = ctx.featuresById[slash[1]]
    if (sketch !== undefined && sketch.kind === 'sketch') {
      return { sketchId: slash[1], entityId: slash[2].split('/')[0] }
    }
  }
  if (!ref.startsWith('?')) return null
  // An area pick is a body face unless its ancestry names a sketch. A sketch
  // area bounded by several curves names no one entity, which the caller reads
  // as a whole-sketch refusal.
  const sketchId = sketchIdFromQuery(ref, ctx.globalRepo)
  if (sketchId === null) return null
  return { sketchId, entityId: soleEntityInQuery(ref, sketchId) ?? '' }
}

/** One solved sketch entity's point, in sketch coordinates. */
function sketchEntityPoint(kind: string, params: number[], entity: Dict): number[] | null {
  if (kind === 'point') return [params[0] ?? 0, params[1] ?? 0]
  if (kind === 'line') {
    return [(params[0] + params[2]) / 2, (params[1] + params[3]) / 2]
  }
  if (kind === 'circle' || kind === 'arc' || kind === 'ellipse') {
    return [params[0] ?? 0, params[1] ?? 0]
  }
  if (kind === 'spline') {
    // The cubic Bezier's middle station: (P1 + 3 P2 + 3 P3 + P4) / 8.
    const at = (offset: number): number =>
      (params[offset] + 3 * params[offset + 2] + 3 * params[offset + 4] + params[offset + 6]) / 8
    return [at(0), at(1)]
  }
  if (kind === 'fit_spline') {
    // Fit points then the optional handles; the middle fit point is the station.
    const handles = entity.handles === 'both' ? 2 : entity.handles === 'start' || entity.handles === 'end' ? 1 : 0
    const count = Math.max(0, (params.length - 2 * handles) / 2)
    if (count === 0) return null
    const middle = Math.floor((count - 1) / 2)
    return [params[2 * middle] ?? 0, params[2 * middle + 1] ?? 0]
  }
  return null
}

function sketchTarget(ctx: PickTargetContext, ref: string): PickTarget | 'whole-sketch' | null {
  const named = isSketchEntityPick(ctx, ref)
  if (named === null) return null
  if (named.entityId === '') return 'whole-sketch'
  const sketch = ctx.featuresById[named.sketchId]
  if (sketch === undefined || sketch.kind !== 'sketch') return null
  const entities = (sketch.entities as Dict[] | undefined) ?? []
  const entity = entities.find((row) => row.id === named.entityId)
  if (entity === undefined) return null
  const initial = (sketch.initial as Record<string, number[]> | undefined) ?? {}
  const params = initial[named.entityId]
  if (params === undefined) return null
  // The solved plane the sketch registered is authoritative (a face parent
  // resolves to the face's centroid and axes); the stored parent ref is only
  // the fallback for a hand-built document.
  const solved = ctx.globalRepo.elements.get('_pt_' + named.sketchId) as PlaneLike | undefined
  const plane = solved ?? resolveSketchPlane(sketch.plane as string | undefined, ctx.globalRepo, {
    frameRule: sketch.frame_rule === 'legacy' ? 'legacy' : 'world-up',
  }) as PlaneLike
  const xy = sketchEntityPoint(String(entity.kind ?? ''), params, entity)
  if (xy === null) return null
  return {
    key: named.entityId,
    label: named.entityId,
    point: sketchToWorld2d(xy, plane) as Vec3,
    normal: unit(plane.normal),
    identity: `${named.sketchId}:${named.entityId}`,
  }
}

/** The face outline's one obvious point, or null when it has none: exactly one
 *  full circle gives that circle's centre; a clean rectangle (one closed loop
 *  of four straight edges, opposite sides parallel and equal, right angles)
 *  gives the crossing of its diagonals. Both are read from the boundary edges,
 *  never from the area centroid, so a disc with a notch or a rounded corner
 *  has no answer instead of a near miss. */
function faceOutlinePoint(oc: OccModule, scope: DisposeScope, face: OccShape): Vec3 | null {
  let geoms: EdgeData[]
  try {
    geoms = exploreEdges(oc, scope, face).map((edge) => edgeToGeom(oc, scope, edge).ed)
  } catch {
    return null
  }
  if (geoms.length === 1) {
    const only = geoms[0]
    return only.kind === 'circle' ? [...only.center] : null
  }
  if (geoms.length !== 4) return null
  const lines = geoms.filter((edge): edge is EdgeDataLine => edge.kind === 'line')
  if (lines.length !== 4) return null

  // Chain the four lines into the loop they must form: a corner is a shared
  // endpoint, and an outline that does not close is not one wire of four.
  const unused = lines.map((edge) => ({ start: edge.start, end: edge.end }))
  const first = unused.shift()!
  const corners: Vec3[] = [first.start]
  let at = first.end
  while (unused.length > 0) {
    const next = unused.findIndex((line) => near(line.start, at) || near(line.end, at))
    if (next < 0) return null
    const line = unused.splice(next, 1)[0]
    corners.push(at)
    at = near(line.start, at) ? line.end : line.start
  }
  if (!near(at, corners[0])) return null

  const sides = corners.map((corner, i) => sub3(corners[(i + 1) % 4], corner))
  const lengths = sides.map(len3)
  const units = sides.map((side, i) => (lengths[i] > 0 ? side.map((c) => c / lengths[i]) : side))
  const nearlyEqual = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, a, b)
  // Opposite sides parallel and equal, adjacent sides perpendicular: a right
  // angled parallelogram, so its diagonals bisect at its centre.
  if (!nearlyEqual(lengths[0], lengths[2]) || !nearlyEqual(lengths[1], lengths[3])) return null
  if (Math.abs(dot3(units[0], units[2])) < 1 - 1e-6) return null
  if (Math.abs(dot3(units[1], units[3])) < 1 - 1e-6) return null
  if (Math.abs(dot3(units[0], units[1])) > 1e-6) return null
  return [
    (corners[0][0] + corners[2][0]) / 2,
    (corners[0][1] + corners[2][1]) / 2,
    (corners[0][2] + corners[2][2]) / 2,
  ]
}

function near(a: readonly number[], b: readonly number[]): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= TOL_TOPOLOGY_MERGE
}

function sub3(a: readonly number[], b: readonly number[]): number[] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function len3(v: readonly number[]): number {
  return Math.hypot(v[0], v[1], v[2])
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** The refusal an arbitrary face pick earns: it is not a point, and the table
 *  names the picks that do give one. */
function refuseFacePick(ctx: PickTargetContext, ref: string, role: 'target' | 'reference'): never {
  throw new Error(
    `instance_pattern: ${pickPhrase(role, ref, { featuresById: ctx.featuresById })} is a face, not a point; ` +
    'pick a vertex, a sketch point or a circular edge',
  )
}

function faceTarget(
  ctx: PickTargetContext,
  ref: string,
  data: Dict,
  sense: AxisSenseContext,
  indexFor: (part: PartSolid) => FaceIndex,
  role: 'target' | 'reference',
): PickTarget | null {
  const partId = typeof data.body_id === 'string' ? data.body_id : ''
  const part = ctx.partStore[partId]
  if (part === undefined || part.shape === null) return null
  const face = resolveFacesByQuery(ctx.oc, ctx.scope, ctx.table, part, indexFor(part), [ref]).get(ref) ?? null
  const surfaceType = String(data.type ?? 'face')
  const label = `face ${String(data.face_index ?? '')}`.trim()
  if (surfaceType === 'cylinderface' || surfaceType === 'coneface') {
    // The direction is the shared free-end rule; the point is the axial end the
    // direction leaves from, which the analytic frame places. Without the OCC
    // face there is no free end to read, so the pick is unresolved rather than
    // guessed from a radial normal, and with it a face that carries no frame
    // refuses like any other face.
    if (face === null) return null
    const carrierKind = surfaceType === 'cylinderface' ? 'cylinderface' : 'coneface'
    const rawAxis = unit(data.axis as number[] | undefined)
    const senseResult = resolveAxisCarrier(
      carrierKind, ref, rawAxis, sense, ctx.globalRepo, ctx.partStore,
    )
    const direction = senseResult?.direction ?? rawAxis
    if (direction !== null) {
      const point = faceEndPoint(ctx.oc, ctx.scope, face, direction)
      if (point !== null) return { key: shortRefKey(ref), label, point, normal: direction }
    }
    return refuseFacePick(ctx, ref, role)
  }
  // A flat face's point comes from its outline; another curved face has no
  // point of its own at all (a surface point at (u, v) is a parameter value,
  // not a feature of the face), so it refuses.
  if (face === null || surfaceType !== 'flatface') return refuseFacePick(ctx, ref, role)
  const outline = faceOutlinePoint(ctx.oc, ctx.scope, face)
  if (outline === null) return refuseFacePick(ctx, ref, role)
  const normal = unit(data.normal as number[]) ?? faceNormal(ctx.oc, ctx.scope, face)
  return { key: shortRefKey(ref), label, point: outline, normal }
}

/** The axial end a face's direction leaves from: the high end when the
 *  direction runs with the surface axis, the low end otherwise. The free-end
 *  rule itself lives in axisSense.ts; this only places its result on the face. */
function faceEndPoint(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  direction: Vec3,
): Vec3 | null {
  const frame = faceSurfaceFrame(oc, scope, face)
  if (frame === null) return null
  const axis = unit(frame.axis)
  if (axis === null) return null
  let low = Infinity
  let high = -Infinity
  for (const edge of exploreEdges(oc, scope, face)) {
    let geom: ReturnType<typeof edgeToGeom>['ed']
    try {
      geom = edgeToGeom(oc, scope, edge).ed
    } catch {
      continue
    }
    const point = geom.kind === 'circle' || geom.kind === 'arc' || geom.kind === 'ellipse'
      ? geom.center
      : geom.kind === 'line'
        ? [(geom.start[0] + geom.end[0]) / 2, (geom.start[1] + geom.end[1]) / 2, (geom.start[2] + geom.end[2]) / 2]
        : null
    if (point === null) continue
    const t = (point[0] - frame.origin[0]) * axis[0]
      + (point[1] - frame.origin[1]) * axis[1]
      + (point[2] - frame.origin[2]) * axis[2]
    low = Math.min(low, t)
    high = Math.max(high, t)
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null
  const withAxis = direction[0] * axis[0] + direction[1] * axis[1] + direction[2] * axis[2] >= 0
  const t = withAxis ? high : low
  return [frame.origin[0] + axis[0] * t, frame.origin[1] + axis[1] * t, frame.origin[2] + axis[2] * t]
}

function edgeTarget(ctx: PickTargetContext, ref: string, data: Dict, sense: AxisSenseContext): PickTarget | null {
  const kind = String(data.kind ?? '')
  if (kind === 'line') {
    const start = data.start as number[] | undefined
    const end = data.end as number[] | undefined
    if (!start || !end) return null
    return {
      key: shortRefKey(ref),
      label: 'edge',
      point: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2],
      normal: null,
    }
  }
  // A circular body edge: its centre is the point, its sense comes from the
  // faces around it through the shared free-end rule. A bare edge with no
  // readable neighbour keeps the axis it resolved with.
  if (!data.center || !data.axis) return null
  const center = data.center as Vec3
  const axis = unit(data.axis as number[]) ?? [0, 0, 1]
  const senseResult = resolveAxisCarrier(
    'circular_edge', ref, axis, sense, ctx.globalRepo, ctx.partStore,
  )
  return { key: shortRefKey(ref), label: 'edge', point: center, normal: senseResult?.direction ?? axis }
}

function vertexTarget(ref: string, data: Dict): PickTarget | null {
  const origin = data.origin as number[] | undefined
  if (!origin) return null
  return { key: shortRefKey(ref), label: 'vertex', point: [origin[0], origin[1], origin[2]], normal: null }
}

/** The OCC context the shared free-end rule needs for one resolution pass. */
export function axisSenseContext(ctx: PickTargetContext): AxisSenseContext {
  return { oc: ctx.oc, scope: ctx.scope, table: ctx.table }
}

/**
 * Resolve one pick. Null means the pick names nothing the table can use (the
 * caller drops it with a warning); a throw means the pick names something the
 * table refuses, such as a whole sketch.
 */
export function resolvePickTarget(
  ctx: PickTargetContext,
  ref: string,
  sense: AxisSenseContext = axisSenseContext(ctx),
  indexFor: (part: PartSolid) => FaceIndex = faceIndexCache(ctx),
  role: 'target' | 'reference' = 'target',
): PickTarget | null {
  if (!ref) return null
  const sketch = sketchTarget(ctx, ref)
  if (sketch === 'whole-sketch') {
    throw new Error(
      `instance_pattern: '${ref}' is a whole sketch, which names no single point; ` +
      'pick one of its points',
    )
  }
  if (sketch !== null) return sketch

  const data = ctx.globalRepo.query(ref, null, ctx.partStore) as Dict | null
  if (data !== null) {
    const type = String(data.type ?? '')
    if (type === 'sketch-feature') {
      throw new Error(
        `instance_pattern: '${ref}' is a whole sketch, which names no single point; ` +
        'pick one of its points',
      )
    }
    if (type === 'vertex') return vertexTarget(ref, data)
    if (type === 'solid') {
      throw new Error(
        `instance_pattern: '${ref}' is a part, which names no single target; pick one of its faces, edges or vertices`,
      )
    }
    if (data.kind === 'line' || (data.center && data.axis)) return edgeTarget(ctx, ref, data, sense)
    if (type.endsWith('face') || (data.centroid && data.normal)) return faceTarget(ctx, ref, data, sense, indexFor, role)
  }

  // A plane (builtin, datum, or a flat-face query) carries an origin and a
  // normal; a sketch's own plane element is not a target.
  const bare = ref.replace(/^[@$]/, '')
  const feature = ctx.featuresById[bare]
  const builtin = bare.startsWith('builtin_plane_')
  if (feature?.kind === 'plane' || builtin || resolveBarePlaneId(ref) !== null || resolveBarePlaneId(bare) !== null) {
    const plane = resolveSketchPlane(ref, ctx.globalRepo)
    return { key: shortRefKey(ref), label: 'plane', point: plane.origin as Vec3, normal: unit(plane.normal) }
  }
  return null
}

/** One face index per body for the whole resolution pass. A pattern of many
 *  face picks walks each body's faces once, not once per pick. */
export function faceIndexCache(ctx: PickTargetContext): (part: PartSolid) => FaceIndex {
  const cache = new Map<string, FaceIndex>()
  return (part: PartSolid): FaceIndex => {
    let index = cache.get(part.id)
    if (index === undefined) {
      index = buildFaceIndex(ctx.oc, ctx.scope, ctx.table, part, ctx.globalRepo)
      cache.set(part.id, index)
    }
    return index
  }
}
