// One viewport pick reduced to what an instance pattern needs: a point to put
// the reference on, and a normal to turn a copy onto (or null when the pick
// carries none). Four stored ref kinds are accepted: a body point site query
// (vertex, straight/circular edge, cylinder/cone face, flat face with one
// outline point), a single sketch vertex (`@<sketch>/<eid>/<sub>`), a whole
// sketch row (`@<sketch>` expands in the target list; refused as a reference),
// and `@builtin_origin`. A datum plane, a body and an arbitrary face are not
// points and refuse by name.
//
// A face is not a point (user, 2026-12-13: "an arbitrary face is not a point
// and you give it the centroid; that's wrong"). A flat face gives a point only
// from an outline with one obvious centre, a single full circle or a clean
// rectangle, and any other face refuses by name. A centroid is never a target.
//
// A pick that resolves to no target is returned as null and the caller drops it
// with a warning naming the pick. A pick that names something the table refuses
// (a whole body, a whole sketch where one point is wanted, an arbitrary face, a
// plane) throws, so the sentence reaches the feature instead of being silently
// dropped.

import type { DisposeScope } from '../../occ/disposeScope'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { HandleTable } from '../../occ/handleTable'
import type { PartSolid } from '../../types3d'
import type { Repository } from '../../query'
import { exploreEdges } from '../../occ/edgeModifier'
import { edgeToGeom, faceNormal, faceSurfaceFrame, type Vec3 } from '../../occ/primitives'
import type { EdgeData } from '@/types/cad'
import { sha256Hex } from '../../sha256'
import { resolveBarePlaneId } from '../../solverConstants'
import { parseSketchEntityRef, sketchIdFromQuery } from './partRef'
import { buildFaceIndex, resolveFacesByQuery, type FaceIndex } from './faceResolution'
import { resolveSketchPlane } from '../postRegister'
import { sketchToWorld2d, type PlaneLike } from './planes'
import { resolveAxisCarrier, type AxisSenseContext } from './axisSense'
import { axialEndPointOf, outlinePointOfEdges } from './bodyPointSites'
import { INSTANCE_SITE_WORDING, type SiteWording } from './drillSite'
import {
  instanceEdgeNotPointRefusal,
  instanceFaceNotPointRefusal,
  instanceNotPointRefusal,
  instancePlaneNotPointRefusal,
  instanceSketchVertexProblem,
  instanceSolidNotPointRefusal,
  instanceWholeSketchRefusal,
  parseInstanceSketchVertex,
  parseLegacySketchPointRef,
  type InstanceSketchVertexPick,
} from './pointRefs'
import { vertexPoint } from '@/utils/geometry/offsetProfile'
import { featureRows } from '@/utils/core/displayNames'

type Dict = Record<string, unknown>

export interface PickTarget {
  // The stable naming key: the sketch entity id, or a short hash of the pick
  // ref so deleting an earlier pick cannot rename a later copy's faces.
  key: string
  // A readable label for the solve result's target list.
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
  // The calling feature's prefix in a refusal sentence and its sketch-point
  // wording. Defaults keep the instance pattern's sentences unchanged.
  leaf?: string
  wording?: SiteWording
  // A transform refuses whole sketches at both ends, so its plane and part
  // refusals drop that remedy from the accepted-pick list.
  allowWholeSketch?: boolean
}

function leafOf(ctx: PickTargetContext): string {
  return ctx.leaf ?? 'instance_pattern'
}

function wordingOf(ctx: PickTargetContext): SiteWording {
  return ctx.wording ?? INSTANCE_SITE_WORDING
}

function unit(v: readonly number[] | null | undefined): Vec3 | null {
  if (v === null || v === undefined) return null
  const len = Math.hypot(v[0], v[1], v[2])
  return len < 1e-12 ? null : [v[0] / len, v[1] / len, v[2] / len]
}

function shortRefKey(ref: string): string {
  return sha256Hex(ref).slice(0, 8)
}

function isWholeSketchRef(ctx: PickTargetContext, ref: string): boolean {
  if (ref.startsWith('?') || ref.includes('/')) return false
  const bare = ref.replace(/^[@$]/, '')
  if (bare === '') return false
  return ctx.featuresById[bare]?.kind === 'sketch'
}

function isSingleSketchEntityRef(ctx: PickTargetContext, ref: string): boolean {
  const direct = parseSketchEntityRef(ref)
  if (direct !== null) return true
  if (!ref.startsWith('@')) return false
  const parts = ref.slice(1).split('/')
  return parts.length === 2 && ctx.featuresById[parts[0]]?.kind === 'sketch'
}

function sketchVertexTarget(ctx: PickTargetContext, named: InstanceSketchVertexPick): PickTarget | null {
  const sketch = ctx.featuresById[named.sketchId]
  if (sketch === undefined || sketch.kind !== 'sketch') return null
  const problem = instanceSketchVertexProblem(
    sketch,
    named.sketchId,
    named.entityId,
    named.sub,
    featureRows(ctx.featuresById),
    wordingOf(ctx),
  )
  if (problem !== null) throw new Error(`${leafOf(ctx)}: ${problem}`)
  const entities = (sketch.entities as Dict[] | undefined) ?? []
  const entity = entities.find((row) => row.id === named.entityId)
  if (entity === undefined) return null
  const initial = (sketch.initial as Record<string, number[]> | undefined) ?? {}
  const params = initial[named.entityId]
  if (params === undefined) return null
  const handles = entity.handles === 'both' || entity.handles === 'start' || entity.handles === 'end'
    ? entity.handles
    : undefined
  const xy = vertexPoint(String(entity.kind ?? ''), params, named.sub, handles)
  if (xy === null) return null
  // The solved plane the sketch registered is authoritative (a face parent
  // resolves to the face's centroid and axes); the stored parent ref is only
  // the fallback for a hand-built document.
  const solved = ctx.globalRepo.elements.get('_pt_' + named.sketchId) as PlaneLike | undefined
  const plane = solved ?? resolveSketchPlane(sketch.plane as string | undefined, ctx.globalRepo, {
    frameRule: sketch.frame_rule === 'legacy' ? 'legacy' : 'world-up',
  }) as PlaneLike
  // A point entity's `xy` vertex is the same site the whole-sketch expansion
  // produces, so it shares that identity and dedupes against the sketch row.
  const identity = entity.kind === 'point' && named.sub === 'xy'
    ? `${named.sketchId}:${named.entityId}`
    : `${named.sketchId}:${named.entityId}:${named.sub}`
  return {
    key: `${named.entityId}:${named.sub}`,
    label: `${named.entityId}:${named.sub}`,
    point: sketchToWorld2d(xy, plane) as Vec3,
    normal: unit(plane.normal),
    // A non-point vertex keeps its full identity so two vertices of one entity
    // never collide; a point entity shares the whole-sketch point identity.
    identity,
  }
}

/** The face outline's one obvious point, or null when it has none: exactly one
 *  full circle gives that circle's centre; a clean rectangle (one closed loop
 *  of four straight edges, opposite sides parallel and equal, right angles)
 *  gives the crossing of its diagonals. Both are read from the boundary edges,
 *  never from the area centroid, so a disc with a notch or a rounded corner
 *  has no answer instead of a near miss. The outline rule is shared with the
 *  payload site enumeration (bodyPointSites.ts). */
function faceOutlinePoint(oc: OccModule, scope: DisposeScope, face: OccShape): Vec3 | null {
  let geoms: EdgeData[]
  try {
    geoms = exploreEdges(oc, scope, face).map((edge) => edgeToGeom(oc, scope, edge).ed)
  } catch {
    return null
  }
  return outlinePointOfEdges(geoms)
}

/** The refusal an arbitrary face pick earns: it is not a point, and the table
 *  names the picks that do give one. */
function refuseFacePick(ctx: PickTargetContext, ref: string, role: 'target' | 'reference'): never {
  throw new Error(`${leafOf(ctx)}: ${instanceFaceNotPointRefusal(role, ref, ctx.featuresById)}`)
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
  const geoms: EdgeData[] = []
  for (const edge of exploreEdges(oc, scope, face)) {
    try {
      geoms.push(edgeToGeom(oc, scope, edge).ed)
    } catch {
      continue
    }
  }
  const origin: Vec3 = [frame.origin[0], frame.origin[1], frame.origin[2]]
  const point = axialEndPointOf(origin, axis, geoms, direction)
  return point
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
  const leaf = leafOf(ctx)
  if (ref === '@builtin_origin') {
    return { key: shortRefKey(ref), label: 'origin', point: [0, 0, 0], normal: null }
  }
  if (isWholeSketchRef(ctx, ref)) {
    throw new Error(`${leaf}: ${instanceWholeSketchRefusal(role, ref, ctx.featuresById)}`)
  }
  if (ref.startsWith('?')) {
    const querySketch = sketchIdFromQuery(ref, ctx.globalRepo)
    if (querySketch !== null) {
      throw new Error(`${leaf}: ${instanceNotPointRefusal(role, ref, ctx.featuresById)}`)
    }
  }
  const vertexPick = parseInstanceSketchVertex(ref)
  if (vertexPick !== null && (ref.startsWith('vertex:') || ctx.featuresById[vertexPick.sketchId]?.kind === 'sketch')) {
    return sketchVertexTarget(ctx, vertexPick)
  }
  const legacyPoint = parseLegacySketchPointRef(ref)
  if (legacyPoint !== null) {
    const sketch = ctx.featuresById[legacyPoint.sketchId]
    if (sketch?.kind === 'sketch') {
      const entities = (sketch.entities as Dict[] | undefined) ?? []
      const entity = entities.find((row) => row.id === legacyPoint.entityId)
      if (entity?.kind === 'point') {
        return sketchVertexTarget(ctx, { ...legacyPoint, sub: 'xy' })
      }
    }
  }
  if (isSingleSketchEntityRef(ctx, ref)) {
    throw new Error(`${leaf}: ${instanceNotPointRefusal(role, ref, ctx.featuresById)}`)
  }
  const bare = ref.replace(/^[@$]/, '')
  const feature = ctx.featuresById[bare]
  const builtin = bare.startsWith('builtin_plane_')
  if (feature?.kind === 'plane' || builtin || resolveBarePlaneId(ref) !== null || resolveBarePlaneId(bare) !== null) {
    throw new Error(`${leaf}: ${instancePlaneNotPointRefusal(role, ref, ctx.featuresById, ctx.allowWholeSketch !== false)}`)
  }
  if (feature !== undefined && feature.kind !== 'sketch') {
    throw new Error(`${leaf}: ${instanceNotPointRefusal(role, ref, ctx.featuresById)}`)
  }
  if (!ref.includes('/') && bare.startsWith('body_')) {
    throw new Error(`${leaf}: ${instanceSolidNotPointRefusal(role, ref, ctx.featuresById, ctx.allowWholeSketch !== false)}`)
  }

  const data = ctx.globalRepo.query(ref, null, ctx.partStore) as Dict | null
  if (data !== null) {
    const type = String(data.type ?? '')
    if (type === 'sketch-feature') {
      throw new Error(`${leaf}: ${instanceWholeSketchRefusal(role, ref, ctx.featuresById)}`)
    }
    if (type === 'vertex') return vertexTarget(ref, data)
    if (type === 'solid' || type === 'part') {
      throw new Error(`${leaf}: ${instanceSolidNotPointRefusal(role, ref, ctx.featuresById, ctx.allowWholeSketch !== false)}`)
    }
    if (type === 'plane') {
      throw new Error(`${leaf}: ${instancePlaneNotPointRefusal(role, ref, ctx.featuresById, ctx.allowWholeSketch !== false)}`)
    }
    const kind = typeof data.kind === 'string' ? data.kind : ''
    const edgeLike = type === 'edge' || type === 'straightedge'
      || kind === 'line' || kind === 'circle' || kind === 'arc' || kind === 'ellipse' || kind === 'spline'
      || (data.center !== undefined && data.axis !== undefined)
    if (edgeLike) {
      const target = edgeTarget(ctx, ref, data, sense)
      if (target !== null) return target
      throw new Error(`${leaf}: ${instanceEdgeNotPointRefusal(role, ref, ctx.featuresById)}`)
    }
    if (type.endsWith('face') || (data.centroid !== undefined && data.normal !== undefined)) {
      return faceTarget(ctx, ref, data, sense, indexFor, role)
    }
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
