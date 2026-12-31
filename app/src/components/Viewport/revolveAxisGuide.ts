// Pure helpers for the revolve axis guide: building the last-solve record tables
// from the main-thread stores, resolving one hovered or held pick to an axis by
// the same accepted-kind table as the kernel's resolveCircularReference, and
// laying the dash-dot guide line out in screen-scaled runs. No React, no three,
// no picks: the viewport component only mounts the result.

import type {
  EdgeData, Entity, FaceData, PartFeature, PartResult, PlaneTransform, SketchData,
} from '@/types/cad'
import { BUILTIN_PLANES, resolveBarePlaneId } from '@/kernel/solverConstants'
import { sketchFrame, type RememberedSketchFrame } from '@/utils/geometry/sketchFrame'
import { stripSelectionWrapper, topoFallbackQuery } from '@/utils/query/selectionId'
import { CONSTRUCTION_DASH_PX } from '@/components/Geometry3D/constants'
import { dashDotPattern, patternedSegments } from '@/components/Viewport/sheetAnnotations'

export type Vec3 = [number, number, number]

export interface RevolveAxis {
  origin: Vec3
  direction: Vec3
}

export interface RevolveAxisFace {
  surface_type?: string
  type?: string
  surface_frame?: {
    origin?: number[]
    axis?: number[]
    radius?: number
  }
  centroid?: number[]
  normal?: number[]
}

export interface RevolveAxisEdge {
  kind?: string
  start?: number[]
  end?: number[]
  center?: number[]
  axis?: number[]
  points?: number[][]
}

export interface RevolveAxisSketchEntity {
  kind: string
  params: number[]
  sketchId: string
}

export interface RevolveAxisSketchPlane {
  origin: number[]
  x_axis: number[]
  y_axis: number[]
  normal: number[]
}

export interface RevolveAxisPlane {
  origin: number[]
  normal: number[]
}

export interface RevolveAxisRecords {
  faces: ReadonlyMap<string, RevolveAxisFace>
  edges: ReadonlyMap<string, RevolveAxisEdge>
  sketchEntities: ReadonlyMap<string, RevolveAxisSketchEntity>
  sketchPlanes: ReadonlyMap<string, RevolveAxisSketchPlane>
  planes: ReadonlyMap<string, RevolveAxisPlane>
}

export interface RevolveAxisSources {
  parts?: Readonly<Record<string, PartResult>> | null
  pickParts?: Readonly<Record<string, PartResult>> | null
  features?: readonly PartFeature[]
  solveResults?: Readonly<Record<string, SketchData>> | null
  sketchFrames?: Readonly<Record<string, RememberedSketchFrame>> | null
}

export interface AxisBounds {
  min: Vec3
  max: Vec3
}

// Screen-space geometry of the guide. The dash length comes from the shared
// construction-dash token; the gap and dot keep the centre-line cadence while
// the margin keeps the ends visible past the part at any zoom.
export const REVOLVE_AXIS_GUIDE_DASH_PX = CONSTRUCTION_DASH_PX
export const REVOLVE_AXIS_GUIDE_GAP_PX = CONSTRUCTION_DASH_PX * 0.4
export const REVOLVE_AXIS_GUIDE_DOT_PX = 1.5
export const REVOLVE_AXIS_GUIDE_MARGIN_PX = 48
const FALLBACK_HALF_LENGTH_PX = 120

function finiteVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length < 3) return null
  const [x, y, z] = value
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  return [x, y, z]
}

function normalize3(value: unknown, minLength = 1e-12): Vec3 | null {
  const v = finiteVec3(value)
  if (v === null) return null
  const length = Math.hypot(v[0], v[1], v[2])
  if (!(length > minLength)) return null
  return [v[0] / length, v[1] / length, v[2] / length]
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function addScaled(a: Vec3, dir: Vec3, t: number): Vec3 {
  return [a[0] + dir[0] * t, a[1] + dir[1] * t, a[2] + dir[2] * t]
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function liftSketchPoint(xy: number[], plane: RevolveAxisSketchPlane): Vec3 {
  const [u, v] = xy
  return [
    plane.origin[0] + u * plane.x_axis[0] + v * plane.y_axis[0],
    plane.origin[1] + u * plane.x_axis[1] + v * plane.y_axis[1],
    plane.origin[2] + u * plane.x_axis[2] + v * plane.y_axis[2],
  ]
}

function safeNormalizeRef(ref: string): string {
  try {
    return stripSelectionWrapper(ref)
  } catch {
    return ref
  }
}

function planeOfTransform(transform: PlaneTransform): RevolveAxisSketchPlane | null {
  const r = transform.rotation
  const origin = finiteVec3(transform.origin)
  if (r.length < 9 || origin === null) return null
  const normal = normalize3([r[6], r[7], r[8]])
  if (normal === null) return null
  return {
    origin,
    x_axis: [r[0], r[1], r[2]],
    y_axis: [r[3], r[4], r[5]],
    normal,
  }
}

function planeRecord(origin: unknown, normal: unknown): RevolveAxisPlane | null {
  const o = finiteVec3(origin)
  const n = finiteVec3(normal)
  if (o === null || n === null) return null
  return { origin: o, normal: n }
}

function lookupPlane(records: RevolveAxisRecords, ref: string): RevolveAxisPlane | null {
  if (!ref) return null
  const bareId = resolveBarePlaneId(ref) ?? resolveBarePlaneId(ref.replace(/^@/, ''))
  const candidates = bareId !== null
    ? ['@' + bareId, bareId]
    : [ref, safeNormalizeRef(ref), ref.startsWith('@') ? ref.slice(1) : ref,
        safeNormalizeRef(ref).startsWith('@') ? safeNormalizeRef(ref).slice(1) : safeNormalizeRef(ref)]
  for (const key of candidates) {
    const plane = records.planes.get(key)
    if (plane !== undefined) return plane
  }
  return null
}

function axisFromCenterAxis(center: unknown, axis: unknown): RevolveAxis | null {
  const o = finiteVec3(center)
  const dir = normalize3(axis)
  if (o === null || dir === null) return null
  return { origin: o, direction: dir }
}

function axisFromStartEnd(start: unknown, end: unknown): RevolveAxis | null {
  const a = finiteVec3(start)
  const b = finiteVec3(end)
  if (a === null || b === null) return null
  const dir = normalize3(sub3(b, a))
  if (dir === null) return null
  return { origin: a, direction: dir }
}

function axisFromFace(face: RevolveAxisFace): RevolveAxis | null {
  const kind = face.surface_type ?? face.type
  // A cone face is excluded like the solver bug plan: only a cylinder face's
  // analytic frame names a revolve axis. A planar or unknown face gives none.
  if (kind !== 'cylinderface') return null
  const frame = face.surface_frame
  if (frame === undefined) return null
  return axisFromCenterAxis(frame.origin, frame.axis)
}

function axisFromSketchEntity(
  entity: RevolveAxisSketchEntity,
  records: RevolveAxisRecords,
): RevolveAxis | null {
  const plane = records.sketchPlanes.get(entity.sketchId)
  if (plane === undefined) return null
  const params = entity.params
  if (entity.kind === 'line') {
    if (params.length < 4) return null
    const start = liftSketchPoint(params.slice(0, 2), plane)
    const end = liftSketchPoint(params.slice(2, 4), plane)
    const dir = normalize3(sub3(end, start))
    return dir === null ? null : { origin: start, direction: dir }
  }
  if (entity.kind === 'circle' || entity.kind === 'arc') {
    if (params.length < 2) return null
    const origin = liftSketchPoint(params.slice(0, 2), plane)
    const dir = normalize3(plane.normal)
    return dir === null ? null : { origin, direction: dir }
  }
  return null
}

/**
 * Resolve one pick to the revolve axis the solver would use for it, from the
 * last solve's main-thread records. Mirrors resolveCircularReference's order
 * and accepted kinds: a plane's normal through its origin; a record carrying
 * center/axis (a circular edge or another conic edge) before one carrying
 * start/end (a straight edge); sketch lines and circles/arcs lifted through
 * their sketch plane; a cylinder face from its analytic surface frame. Planar
 * faces, cone faces and arbitrary curves (for example a spline edge or a
 * point) return null.
 */
export function revolveAxisFromRecords(
  ref: string,
  records: RevolveAxisRecords,
): RevolveAxis | null {
  if (!ref) return null
  const normalized = safeNormalizeRef(ref)

  const plane = lookupPlane(records, ref)
  if (plane !== null) {
    const origin = finiteVec3(plane.origin)
    const direction = normalize3(plane.normal, 1e-10)
    return origin !== null && direction !== null ? { origin, direction } : null
  }

  const edge = records.edges.get(normalized) ?? records.edges.get(ref)
  if (edge !== undefined) {
    const centered = axisFromCenterAxis(edge.center, edge.axis)
    if (centered !== null) return centered
    const straight = axisFromStartEnd(edge.start, edge.end)
    if (straight !== null) return straight
  }

  const sketchEntity = records.sketchEntities.get(normalized) ?? records.sketchEntities.get(ref)
  if (sketchEntity !== undefined) return axisFromSketchEntity(sketchEntity, records)

  const face = records.faces.get(normalized) ?? records.faces.get(ref)
  if (face !== undefined) return axisFromFace(face)

  return null
}

function paramsFromSolvedEntity(entity: Entity): { kind: 'line' | 'circle'; params: number[] } | null {
  if ('center' in entity && 'radius' in entity) {
    const center = entity.center as number[]
    const radius = entity.radius
    if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(radius)) return null
    return { kind: 'circle', params: [center[0], center[1], radius] }
  }
  if ('start' in entity && 'end' in entity && !('center' in entity)) {
    const start = entity.start as number[]
    const end = entity.end as number[]
    if (!Array.isArray(start) || start.length < 2 || !Array.isArray(end) || end.length < 2) return null
    return { kind: 'line', params: [start[0], start[1], end[0], end[1]] }
  }
  return null
}

function addPartRecords(
  part: PartResult,
  faces: Map<string, RevolveAxisFace>,
  edges: Map<string, RevolveAxisEdge>,
): void {
  const mesh = part.mesh
  if (mesh !== undefined) {
    const data: readonly FaceData[] = mesh.face_data ?? []
    const queries = mesh.face_queries ?? []
    for (let index = 0; index < data.length; index++) {
      const datum = data[index]
      if (datum === undefined) continue
      const fallback = topoFallbackQuery(part.id, 'face', index)
      const query = queries[index] || fallback
      faces.set(query, datum)
      if (fallback !== query) faces.set(fallback, datum)
    }
  }
  const edgeData: readonly EdgeData[] = part.edges ?? []
  const edgeQueries = part.edge_queries ?? []
  const count = Math.max(edgeData.length, edgeQueries.length)
  for (let index = 0; index < count; index++) {
    const edge = edgeData[index]
    if (edge === undefined) continue
    const fallback = topoFallbackQuery(part.id, 'edge', index)
    const query = edgeQueries[index] || fallback
    edges.set(query, edge)
    if (fallback !== query) edges.set(fallback, edge)
  }
}

/**
 * Build the pure record tables the guide resolves against from the main-thread
 * stores: the solve's meshes (faces and edges), the sketch solve results plus
 * their remembered frames, and the builtin and datum plane records.
 */
export function collectRevolveAxisRecords(sources: RevolveAxisSources): RevolveAxisRecords {
  const faces = new Map<string, RevolveAxisFace>()
  const edges = new Map<string, RevolveAxisEdge>()
  const sketchEntities = new Map<string, RevolveAxisSketchEntity>()
  const sketchPlanes = new Map<string, RevolveAxisSketchPlane>()
  const planes = new Map<string, RevolveAxisPlane>()

  for (const part of Object.values(sources.pickParts ?? {})) addPartRecords(part, faces, edges)
  for (const part of Object.values(sources.parts ?? {})) addPartRecords(part, faces, edges)

  for (const [name, raw] of Object.entries(BUILTIN_PLANES)) {
    const origin = raw.origin as number[] | undefined
    const normal = raw.normal as number[] | undefined
    if (origin === undefined || normal === undefined) continue
    const record = planeRecord(origin, normal)
    if (record === null) continue
    planes.set('@' + name, record)
    planes.set(name, record)
  }

  for (const feature of sources.features ?? []) {
    if (feature.kind === 'plane') {
      const result = sources.solveResults?.[feature.id]
      const fromResult = result?.plane
      let record = fromResult !== undefined
        ? planeRecord(fromResult.origin, fromResult.normal)
        : null
      if (record === null && result?.plane_transform !== undefined) {
        const plane = planeOfTransform(result.plane_transform)
        if (plane !== null) record = { origin: plane.origin, normal: plane.normal }
      }
      if (record !== null) {
        planes.set('@' + feature.id, record)
        planes.set(feature.id, record)
      }
      continue
    }
    if (feature.kind !== 'sketch') continue
    const result = sources.solveResults?.[feature.id]
    const frame = sketchFrame(
      result,
      sources.sketchFrames?.[feature.id],
      feature.plane,
      feature.edit_frame,
      false,
    )
    const plane = frame === undefined ? null : planeOfTransform(frame.plane_transform)
    if (plane !== null) sketchPlanes.set(feature.id, plane)
    const solved = result?.solved
    if (solved !== undefined) {
      for (const [entityId, entity] of Object.entries(solved)) {
        const params = paramsFromSolvedEntity(entity)
        if (params === null) continue
        const record = { kind: params.kind, params: params.params, sketchId: feature.id }
        sketchEntities.set(`@${feature.id}/${entityId}`, record)
        sketchEntities.set(`entity:${feature.id}:${entityId}`, record)
      }
    }
  }

  return { faces, edges, sketchEntities, sketchPlanes, planes }
}

function meshBounds(mesh: NonNullable<PartResult['mesh']>): AxisBounds | null {
  const vertices = mesh.vertices
  if (vertices === undefined || vertices.length === 0) return null
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  const include = (x: number, y: number, z: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
    if (x < min[0]) min[0] = x
    if (y < min[1]) min[1] = y
    if (z < min[2]) min[2] = z
    if (x > max[0]) max[0] = x
    if (y > max[1]) max[1] = y
    if (z > max[2]) max[2] = z
  }
  if (Array.isArray(vertices)) {
    for (const point of vertices) include(point[0], point[1], point[2])
  } else {
    for (let i = 0; i + 2 < vertices.length; i += 3) include(vertices[i], vertices[i + 1], vertices[i + 2])
  }
  if (!Number.isFinite(min[0]) || !Number.isFinite(min[1]) || !Number.isFinite(min[2])) return null
  return { min, max }
}

/** Union the world bounds of every part in the given part stores. */
export function partBounds(...stores: ReadonlyArray<Readonly<Record<string, PartResult>> | null | undefined>): AxisBounds | null {
  let min: Vec3 | null = null
  let max: Vec3 | null = null
  const merge = (bounds: AxisBounds | null): void => {
    if (bounds === null) return
    if (min === null || max === null) {
      min = [...bounds.min] as Vec3
      max = [...bounds.max] as Vec3
      return
    }
    for (let i = 0; i < 3; i++) {
      if (bounds.min[i] < min[i]) min[i] = bounds.min[i]
      if (bounds.max[i] > max[i]) max[i] = bounds.max[i]
    }
  }
  for (const store of stores) {
    for (const part of Object.values(store ?? {})) {
      if (part.mesh !== undefined) merge(meshBounds(part.mesh))
    }
  }
  return min === null || max === null ? null : { min, max }
}

/**
 * The guide's dash-dot line as paired segment endpoints for a segments Line.
 * The line starts at the axis origin and runs along its direction across the
 * part's extent along that axis, with a screen-scaled margin past the bounds on
 * both sides. `worldPerPx` comes from the camera so the margin and the dash
 * pattern keep their on-screen size at any zoom.
 */
export function revolveAxisGuidePoints(
  axis: RevolveAxis,
  bounds: AxisBounds | null,
  worldPerPx: number,
): Vec3[] {
  const dir = normalize3(axis.direction)
  if (dir === null) return []
  let minT = -FALLBACK_HALF_LENGTH_PX * worldPerPx
  let maxT = FALLBACK_HALF_LENGTH_PX * worldPerPx
  if (bounds !== null) {
    const { min, max } = bounds
    minT = Infinity
    maxT = -Infinity
    for (let i = 0; i < 8; i++) {
      const corner: Vec3 = [
        i & 1 ? max[0] : min[0],
        i & 2 ? max[1] : min[1],
        i & 4 ? max[2] : min[2],
      ]
      const t = dot3(sub3(corner, axis.origin), dir)
      if (t < minT) minT = t
      if (t > maxT) maxT = t
    }
  }
  const margin = REVOLVE_AXIS_GUIDE_MARGIN_PX * worldPerPx
  const start = addScaled(axis.origin, dir, minT - margin)
  const end = addScaled(axis.origin, dir, maxT + margin)
  const pattern = dashDotPattern(
    REVOLVE_AXIS_GUIDE_DASH_PX * worldPerPx,
    REVOLVE_AXIS_GUIDE_GAP_PX * worldPerPx,
    REVOLVE_AXIS_GUIDE_DOT_PX * worldPerPx,
  )
  const points: Vec3[] = []
  for (const [a, b] of patternedSegments(start, end, pattern)) {
    points.push([a[0], a[1], a[2]], [b[0], b[1], b[2]])
  }
  return points
}

/** The same point pairs as the flat x,y,z stream Line2.setPositions reads. */
export function flattenAxisGuidePoints(points: readonly Vec3[]): number[] {
  const flat: number[] = []
  for (const point of points) flat.push(point[0], point[1], point[2])
  return flat
}
