// The datum-plane leaf. Nine modes build a 3D frame (offset, mid_plane, three_point,
// plane_point, line_angle, on_face, on_face_edge_angle, edge_point, origin_rotation), an
// optional in-plane rotation is applied, and the resulting frame is registered under the
// feature id so downstream sketches resolve their plane through it (mirrors the bare-id
// register Python did in `_solve_plane`).
// The result carries `plane`; the frontend derives the plane_transform from it
// (useSolver.applySolveResult).

import type { Repository } from '../query'
import { getPoint3d } from '../query'
import { BUILTIN_PLANES } from '../solverConstants'
import type { PartSolid, Frame3D, FrameRule } from '../types3d'
import { sketchFrameAxes } from '../types3d'
import type { PlaneLike, PlaneRecord } from './shared/planes'
import { resolvePlaneRecord } from './shared/planes'
import { add, cross, dot, scale, sub, type Vec3 } from '@/utils/vec3'
import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import { resolveFaceSlashFrame } from './faceProfile'
import { resolveLegacyCapQuery } from './shared/legacyCapHandoff'

type Dict = Record<string, unknown>

interface PlaneResult {
  [key: string]: unknown
  status: string
  plane: Frame3D
}

// ─── Vector helpers ───

function norm(v: number[]): number {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
}

function normalize(v: number[]): Vec3 {
  const n = norm(v)
  if (n < 1e-12) throw new Error('Cannot normalize zero-length vector')
  return [v[0] / n, v[1] / n, v[2] / n]
}

/** Rotate (x, y) about `normal` by `degrees` (mirrors `_rotate_frame_around_normal`). */
function rotateFrameAroundNormal(
  xAxis: number[],
  yAxis: number[],
  degrees: number,
): [Vec3, Vec3] {
  const radians = (degrees * Math.PI) / 180
  const cosA = Math.cos(radians)
  const sinA = Math.sin(radians)
  const xNew = add(scale(xAxis, cosA), scale(yAxis, sinA))
  const yNew = add(scale(xAxis, -sinA), scale(yAxis, cosA))
  return [xNew, yNew]
}

function frame(origin: number[], xAxis: number[], yAxis: number[], normal: number[]): Frame3D {
  return {
    origin: [origin[0], origin[1], origin[2]],
    x_axis: [xAxis[0], xAxis[1], xAxis[2]],
    y_axis: [yAxis[0], yAxis[1], yAxis[2]],
    normal: [normal[0], normal[1], normal[2]],
  }
}

/** Query-result -> [start, end] (mirrors `_get_edge_3d`). */
function getEdge3d(ref: Dict, globalRepo: Repository): [Vec3, Vec3] {
  if ('external_params' in ref && ref.kind === 'line') {
    const p = ref.external_params as number[]
    const sketchId = ref.sketch_id as string | undefined
    if (sketchId) {
      const pt = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
      if (pt) {
        const lift = (a: number, b: number): Vec3 => [
          pt.origin[0] + a * pt.x_axis[0] + b * pt.y_axis[0],
          pt.origin[1] + a * pt.x_axis[1] + b * pt.y_axis[1],
          pt.origin[2] + a * pt.x_axis[2] + b * pt.y_axis[2],
        ]
        return [lift(p[0], p[1]), lift(p[2], p[3])]
      }
    }
    return [[p[0], p[1], 0.0], [p[2], p[3], 0.0]]
  }
  if ('start' in ref && 'end' in ref) {
    return [ref.start as Vec3, ref.end as Vec3]
  }
  throw new Error('edge reference has no line coordinates')
}

function isPartFaceRecord(record: PlaneRecord | Dict): boolean {
  return 'body_id' in record || 'face_index' in record || 'uuid' in record
}

/** The legacy axes a plane record carried before the world-up rule. Builtins
 *  and authored plane features keep their stored frame; a body face's payload
 *  is now registered with world-up axes, so the old normal rule reconstructs
 *  it; a sketch-surface or top-face record still carries its source plane axes. */
function legacyPlaneRecord(record: PlaneRecord | Dict): PlaneRecord {
  const legacy = (record as Dict).legacy_frame as PlaneRecord | undefined
  if (legacy !== undefined && Array.isArray(legacy.x_axis) && Array.isArray(legacy.y_axis)) {
    return legacy
  }
  if (isPartFaceRecord(record) && Array.isArray(record.normal)) {
    const normal = record.normal as [number, number, number]
    const old = sketchFrameAxes(normal, 'legacy')
    return {
      origin: record.origin as number[] | undefined,
      x_axis: old.x_axis,
      y_axis: old.y_axis,
      normal: record.normal as number[],
    }
  }
  return record
}

function planeAxes(
  plane: PlaneRecord | Dict,
  rule: FrameRule = 'world-up',
): { normal: Vec3; origin: Vec3; xAxis: Vec3; yAxis: Vec3 } {
  let record = rule === 'legacy' ? legacyPlaneRecord(plane) : plane
  if (rule === 'world-up') {
    const up = (plane as Dict).world_up_frame as PlaneRecord | undefined
    if (up !== undefined && Array.isArray(up.x_axis) && Array.isArray(up.y_axis)) {
      record = up
    }
  }
  const rawNormal = (record.normal as Vec3) ?? [0, 0, 1]
  const origin = (record.origin as Vec3) ?? [0, 0, 0]
  let xAxis = record.x_axis as Vec3 | undefined
  let yAxis = record.y_axis as Vec3 | undefined
  if (rule === 'world-up' && typeof record.type === 'string' && record.type.endsWith('face')) {
    const axes = sketchFrameAxes(rawNormal, rule)
    xAxis = axes.x_axis
    yAxis = axes.y_axis
  } else if (xAxis === undefined || yAxis === undefined) {
    const axes = sketchFrameAxes(rawNormal, rule)
    xAxis ??= axes.x_axis
    yAxis ??= axes.y_axis
  }
  return {
    normal: rawNormal,
    origin,
    xAxis,
    yAxis,
  }
}

// ─── Mode functions ───

function planeThreePoint(def: Dict, repo: Repository): Frame3D {
  const r1 = repo.query(def.p1 as string) as Dict | null
  const r2 = repo.query(def.p2 as string) as Dict | null
  const r3 = repo.query(def.p3 as string) as Dict | null
  if (r1 === null) throw new Error(`point not found: ${JSON.stringify(def.p1)}`)
  if (r2 === null) throw new Error(`point not found: ${JSON.stringify(def.p2)}`)
  if (r3 === null) throw new Error(`point not found: ${JSON.stringify(def.p3)}`)
  const p1 = getPoint3d(r1, repo)
  const p2 = getPoint3d(r2, repo)
  const p3 = getPoint3d(r3, repo)

  const origin = p1
  const xAxis = normalize(sub(p2, origin))
  const v = sub(p3, origin)
  const yAxisRaw = sub(v, scale(xAxis, dot(v, xAxis)))
  if (norm(yAxisRaw) < 1e-10) throw new Error('collinear points: cannot define a plane')
  const yAxis = normalize(yAxisRaw)
  const normal = cross(xAxis, yAxis)
  return frame(origin, xAxis, yAxis, normal)
}

// A topo-fallback face ref (`@<body>/face/<idx>`) the render layer mints when
// the kernel produced no named query for the face (selectionId.ts
// topoFallbackQuery). Faces register under ancestry keys, never under the
// slash key, so repo.query misses it and the frame must come from the shape.
const SLASH_FACE = /^@([^/]+)\/face\/(\d+)$/

interface ResolvedFace {
  centroid: Vec3
  normal: Vec3
  // The face's own OCC frame when resolved from a body shape (the slash form);
  // absent for repo face entries, which only carry centroid + normal.
  frame?: Frame3D
}

// Resolve a face ref to its centroid + normal. The `@<body>/face/<idx>` form
// goes through the body's OCC shape (the same path the extrude-on-face profile
// uses); every other form is a repo face entry carrying centroid + normal.
function resolveFaceFrame(
  ref: string,
  repo: Repository,
  partStore: Dict | null,
  oc: OccModule | null,
  scope: DisposeScope | null,
  table: HandleTable | null,
  rule: FrameRule = 'world-up',
): ResolvedFace {
  if (SLASH_FACE.test(ref)) {
    if (!oc || !scope || !table) {
      throw new Error(`face not found: ${JSON.stringify(ref)}`)
    }
    const frame3d = resolveFaceSlashFrame(
      oc, scope, table, ref, repo, partStore as Record<string, PartSolid>, rule,
    )
    return { centroid: frame3d.origin, normal: frame3d.normal, frame: frame3d }
  }
  const face = (resolveLegacyCapQuery(repo, ref) ??
    repo.query(ref, null, partStore)) as Dict | null
  if (face === null) throw new Error(`face not found: ${JSON.stringify(ref)}`)
  return { centroid: face.centroid as Vec3, normal: face.normal as Vec3 }
}

function planeOnFace(
  def: Dict,
  repo: Repository,
  partStore: Dict | null,
  oc: OccModule | null,
  scope: DisposeScope | null,
  table: HandleTable | null,
  rule: FrameRule = 'world-up',
): Frame3D {
  const resolved = resolveFaceFrame(def.face as string, repo, partStore, oc, scope, table, rule)
  if (resolved.frame) return resolved.frame
  const { x_axis, y_axis } = sketchFrameAxes(resolved.normal, rule)
  return frame(resolved.centroid, x_axis, y_axis, resolved.normal)
}

function planeOnFaceEdgeAngle(
  def: Dict,
  repo: Repository,
  partStore: Dict | null,
  oc: OccModule | null,
  scope: DisposeScope | null,
  table: HandleTable | null,
): Frame3D {
  const edgeStr = def.edge as string
  const angle = Number(def.angle ?? 0.0)

  const { centroid: origin, normal } = resolveFaceFrame(def.face as string, repo, partStore, oc, scope, table)
  const edge = repo.query(edgeStr, null, partStore) as Dict | null
  if (edge === null) throw new Error(`edge not found: ${JSON.stringify(edgeStr)}`)

  const edgeDir = normalize(sub(edge.end as Vec3, edge.start as Vec3))
  const xAxisRaw = sub(edgeDir, scale(normal, dot(edgeDir, normal)))
  let xAxisBase: Vec3
  if (norm(xAxisRaw) < 1e-12) {
    // edge_dir is parallel to normal -- pick an arbitrary perpendicular direction
    const arbitrary: Vec3 = Math.abs(normal[2]) < 0.9 ? [0.0, 0.0, 1.0] : [1.0, 0.0, 0.0]
    xAxisBase = normalize(cross(normal, arbitrary))
  } else {
    xAxisBase = normalize(xAxisRaw)
  }

  const [xAxis] = rotateFrameAroundNormal(xAxisBase, cross(normal, xAxisBase), angle)
  const yAxis = cross(normal, xAxis)
  return frame(origin, xAxis, yAxis, normal)
}

function planeEdgePoint(def: Dict, repo: Repository, partStore: Dict | null): Frame3D {
  const edgeStr = def.edge as string
  const pointStr = def.point as string

  const edge = repo.query(edgeStr, null, partStore) as Dict | null
  if (edge === null) throw new Error(`edge not found: ${JSON.stringify(edgeStr)}`)
  const pointRef = repo.query(pointStr, null, partStore) as Dict | null
  if (pointRef === null) throw new Error(`point not found: ${JSON.stringify(pointStr)}`)

  const [edgeStart, edgeEnd] = getEdge3d(edge, repo)
  const xAxis = normalize(sub(edgeEnd, edgeStart))
  const origin = getPoint3d(pointRef, repo) as Vec3
  const point3d = origin

  const t = dot(sub(point3d, edgeStart), xAxis)
  const projectedPoint = add(edgeStart, scale(xAxis, t))

  const pointToProjection = sub(projectedPoint, point3d)
  let yAxis: Vec3
  if (norm(pointToProjection) > 1e-10) {
    yAxis = normalize(pointToProjection)
  } else {
    const arbitrary: Vec3 = Math.abs(xAxis[2]) < 0.9 ? [0.0, 0.0, 1.0] : [1.0, 0.0, 0.0]
    yAxis = normalize(cross(xAxis, arbitrary))
  }

  const normal = cross(xAxis, yAxis)
  return frame(origin, xAxis, yAxis, normal)
}

function planeThroughPoint(def: Dict, repo: Repository, rule: FrameRule = 'world-up'): Frame3D {
  const planeQuery = (def.plane as string) ?? ''
  const pointQuery = (def.point as string) ?? ''
  // The parent goes through the shared spelling path: the leaf has no body
  // store (solvePlane holds it), and a stored `?...:flatface` ancestry query
  // resolves from the registered element without one.
  const refPlane = resolvePlaneRecord(repo, planeQuery, null, 'plane')
  const pointRef = repo.query(pointQuery) as Dict | null
  if (pointRef === null) throw new Error(`point not found: ${JSON.stringify(pointQuery)}`)

  const { normal, xAxis, yAxis, origin: refOrigin } = planeAxes(refPlane, rule)
  const point3d = getPoint3d(pointRef, repo)

  const t = dot(sub(point3d, refOrigin), normal)
  const origin = add(refOrigin, scale(normal, t))
  return frame(origin, xAxis, yAxis, normal)
}

function planeLineAngle(def: Dict, repo: Repository): Frame3D {
  const lineStr = (def.line as string) ?? ''
  const angle = Number(def.angle ?? 0.0)

  const lineRef = repo.query(lineStr) as Dict | null
  if (lineRef === null) throw new Error(`line not found: ${JSON.stringify(lineStr)}`)

  const [lineStart, lineEnd] = getEdge3d(lineRef, repo)
  const xAxis = normalize(sub(lineEnd, lineStart))
  const origin = lineStart

  const ref: Vec3 = Math.abs(xAxis[2]) < 0.9 ? [0.0, 0.0, 1.0] : [1.0, 0.0, 0.0]
  const yAxisDefault = normalize(sub(ref, scale(xAxis, dot(ref, xAxis))))

  const radians = (angle * Math.PI) / 180
  const zAxisDefault = cross(xAxis, yAxisDefault)
  const yAxis = add(scale(yAxisDefault, Math.cos(radians)), scale(zAxisDefault, Math.sin(radians)))
  const normal = cross(xAxis, yAxis)
  return frame(origin, xAxis, yAxis, normal)
}

function planeOffset(def: Dict, repo: Repository, rule: FrameRule = 'world-up'): Frame3D {
  const planeVal = def.plane
  const planeQuery = typeof planeVal === 'string' ? planeVal : ((def.reference as string) ?? '')
  const rawOffset = def.offset ?? def.distance
  const offset = Number(rawOffset ?? 0.0)
  // `reference` is the legacy alias for `plane`; both spellings take the same
  // parent ref vocabulary, including a bare builtin name.
  const plane = resolvePlaneRecord(repo, planeQuery, null, 'plane')

  const { normal, xAxis, yAxis, origin: refOrigin } = planeAxes(plane, rule)
  const origin = add(refOrigin, scale(normal, offset))
  return frame(origin, xAxis, yAxis, normal)
}

// Two unit normals within this dot of 1 are the same direction (or its
// opposite): the pair is parallel and the midpoint rule applies. The gap this
// tolerates is f64 drift, not a shallow angle a user could mean.
const PARALLEL_DOT = 1 - 1e-9

/** The ref a `mid_plane` field must hold, refusing a missing one by its own
 *  field name: the two refs are interchangeable, so "plane not found" alone
 *  cannot say which pick the row needs. */
function midPlaneRef(def: Dict, field: 'plane' | 'plane2'): string {
  const raw = def[field]
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`mid_plane needs a ${field === 'plane' ? 'first' : 'second'} plane reference in ${field}`)
  }
  return raw
}

/** The plane halfway between two referenced planes. `plane` is A and always
 *  supplies the axes, `plane2` is B. A parallel pair (a slab's two facing faces,
 *  or two offset planes) gives the midpoint along A's normal. An angled pair
 *  gives the bisector that contains the intersection line, taken on the acute
 *  side so a pair of sheets always yields the in-between plane a user drawing
 *  the wedge expects. The frame comes from the two analytic planes only: no
 *  centroid or world-origin default. */
function planeMidPlane(def: Dict, repo: Repository, rule: FrameRule = 'world-up'): Frame3D {
  const first = planeAxes(resolvePlaneRecord(repo, midPlaneRef(def, 'plane'), null, 'plane'), rule)
  const second = planeAxes(resolvePlaneRecord(repo, midPlaneRef(def, 'plane2'), null, 'plane2'), rule)
  const nA = normalize(first.normal)
  const nB = normalize(second.normal)
  const alignment = dot(nA, nB)

  if (Math.abs(alignment) >= PARALLEL_DOT) {
    // B's signed distance from A along A's own normal, so an antiparallel B (the
    // far face of a slab) still lands halfway instead of reflecting past A.
    const gap = dot(sub(second.origin, first.origin), nA)
    return frame(add(first.origin, scale(nA, gap / 2)), first.xAxis, first.yAxis, nA)
  }

  // An obtuse raw pair reads the same sheet as its flipped normal; agreeing the
  // two first is what picks the acute bisector rather than the supplement.
  const nOpposite = alignment < 0 ? scale(nB, -1) : nB
  const normal = normalize(add(nA, nOpposite))

  // The closest point to A's origin on the intersection line: solve the two
  // plane equations for a point in the normals' own span (the component along
  // the line is the one the closest point drops).
  const cos = dot(nA, nOpposite)
  const gap = dot(nOpposite, sub(second.origin, first.origin))
  const along = gap / (1 - cos * cos)
  const origin = add(first.origin, add(scale(nA, -cos * along), scale(nOpposite, along)))

  let xAxis = normalize(cross(nA, nOpposite))
  // x runs along the intersection line the way A's own x does; a pair whose A x
  // is perpendicular to that line keeps the direction the cross gave it.
  if (dot(xAxis, first.xAxis) < 0) xAxis = scale(xAxis, -1)
  const yAxis = cross(normal, xAxis)
  return frame(origin, xAxis, yAxis, normal)
}

// The three world axes, addressable as one letter on the wire. The letter is the
// common code-CAD `rotate=(60,0,0)` case, and it is a scalar the field setter can
// carry; a stored vector covers an axis no letter names. The accepted letters are
// exactly the wire schema's enum: one spelling path, no silent case folding.
const WORLD_AXIS_BY_LETTER: Record<string, Vec3> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
}

function rotationAxisOf(def: Dict): Vec3 {
  const raw = def.rotation_axis
  if (typeof raw === 'string') {
    const axis = WORLD_AXIS_BY_LETTER[raw]
    if (axis !== undefined) return axis
    throw new Error('rotation_axis must be "x", "y" or "z" or three finite numbers')
  }
  if (Array.isArray(raw) && raw.length === 3 && raw.every(n => typeof n === 'number' && Number.isFinite(n))) {
    try {
      // A zero-length vector is not a direction: `normalize` refuses it, and the
      // refusal has to name the field the caller must fix.
      return normalize(raw)
    } catch {
      throw new Error('rotation_axis must be a non-zero direction')
    }
  }
  throw new Error('rotation_axis must be "x", "y" or "z" or three finite numbers')
}

/** Rodrigues rotation of `v` about a unit axis by `degrees` (right-hand rule):
 *  about world +X, +Y swings toward +Z, so a 60 degree tilt of the XY frame tips
 *  its normal to [0, -sin60, cos60], the same reading cadquery's rotate=(60,0,0)
 *  gives a workplane. */
function rotateAbout(v: Vec3, axis: Vec3, degrees: number): Vec3 {
  const radians = (degrees * Math.PI) / 180
  const cosA = Math.cos(radians)
  const sinA = Math.sin(radians)
  const perp = cross(axis, v)
  const along = dot(axis, v)
  return [
    v[0] * cosA + perp[0] * sinA + axis[0] * along * (1 - cosA),
    v[1] * cosA + perp[1] * sinA + axis[1] * along * (1 - cosA),
    v[2] * cosA + perp[2] * sinA + axis[2] * along * (1 - cosA),
  ]
}

/** The mode's origin: a stored world point, or a ref the query engine resolves
 *  (a `select` kind "vertex" query is the corner-pick spelling). */
function originPointOf(def: Dict, repo: Repository): Vec3 {
  const raw = def.origin
  if (raw === undefined) {
    throw new Error('origin_rotation needs an origin: a point ref or three coordinates')
  }
  if (typeof raw === 'string') {
    const resolved = repo.query(raw) as Dict | null
    if (resolved === null) throw new Error(`origin not found: ${JSON.stringify(raw)}`)
    return getPoint3d(resolved, repo) as Vec3
  }
  if (Array.isArray(raw) && raw.length === 3 && raw.every(n => typeof n === 'number' && Number.isFinite(n))) {
    return [raw[0], raw[1], raw[2]] as Vec3
  }
  throw new Error('origin must be three finite numbers or a point ref')
}

/** The origin-plus-rotation mode: the parent frame's axes (the world XY frame
 *  when no parent is named) swung about one axis, then moved to the origin. The
 *  origin is the authored point itself, not a projection onto the parent plane
 *  the way `plane_point` places it. */
function planeOriginRotation(def: Dict, repo: Repository, rule: FrameRule = 'world-up'): Frame3D {
  const origin = originPointOf(def, repo)
  const parentQuery = def.plane
  let parent: PlaneRecord | Dict
  if (parentQuery === undefined) {
    parent = BUILTIN_PLANES.builtin_plane_front
  } else {
    // An empty parent is refused the way the other modes refuse it: the caller
    // must either name a plane or leave the field out to get world XY.
    if (typeof parentQuery !== 'string') throw new Error('plane must be a ref string')
    parent = resolvePlaneRecord(repo, parentQuery, null, 'plane')
  }
  const { normal, xAxis, yAxis } = planeAxes(parent, rule)

  const hasAxis = def.rotation_axis !== undefined
  const hasAngle = def.rotation_angle !== undefined
  // Half a rotation is not a rotation: an axis with no angle (or the reverse)
  // is the mistake to name, not a silent zero turn.
  if (hasAngle && !hasAxis) throw new Error('rotation_angle needs rotation_axis: "x", "y" or "z" or three finite numbers')
  if (hasAxis && !hasAngle) throw new Error('rotation_axis needs rotation_angle in degrees')
  if (!hasAngle) return frame(origin, xAxis, yAxis, normal)

  const angle = Number(def.rotation_angle)
  if (!Number.isFinite(angle)) throw new Error(`rotation_angle must be a finite number of degrees, got ${JSON.stringify(def.rotation_angle)}`)
  const axis = rotationAxisOf(def)
  const x = rotateAbout(xAxis, axis, angle)
  const y = rotateAbout(yAxis, axis, angle)
  // The turn is rebuilt from x and y rather than trusted from the rotated parent
  // normal, so a f64 drift cannot tilt the frame out of its own plane.
  return frame(origin, x, y, cross(x, y))
}

// ─── Dispatch ───

/** Build one mode's frame under the given in-plane axis rule. */
function solvePlaneFrame(
  oc: OccModule | null,
  scope: DisposeScope | null,
  table: HandleTable | null,
  definition: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  rule: FrameRule,
): Frame3D {
  const mode = definition.mode as string
  let f: Frame3D
  switch (mode) {
    case 'three_point': f = planeThreePoint(definition, globalRepo); break
    case 'plane_point': f = planeThroughPoint(definition, globalRepo, rule); break
    case 'line_angle': f = planeLineAngle(definition, globalRepo); break
    case 'on_face': f = planeOnFace(definition, globalRepo, partStore, oc, scope, table, rule); break
    case 'on_face_edge_angle': f = planeOnFaceEdgeAngle(definition, globalRepo, partStore, oc, scope, table); break
    case 'edge_point': f = planeEdgePoint(definition, globalRepo, partStore); break
    case 'offset': f = planeOffset(definition, globalRepo, rule); break
    case 'mid_plane': f = planeMidPlane(definition, globalRepo, rule); break
    case 'origin_rotation': f = planeOriginRotation(definition, globalRepo, rule); break
    default: throw new Error(`unknown plane mode: ${JSON.stringify(mode)}`)
  }

  const rotation = Number(definition.rotation ?? 0.0)
  if (rotation !== 0.0) {
    const [xNew, yNew] = rotateFrameAroundNormal(f.x_axis, f.y_axis, rotation)
    f = frame(f.origin, xNew, yNew, f.normal)
  }
  return f
}

/** Modes whose frame can depend on the in-plane axis rule (a face or a parent
 *  chain that reaches one); the explicit point/line modes have one fixed frame. */
function dependsOnFrameRule(definition: Dict): boolean {
  const mode = definition.mode as string
  return mode === 'on_face' || mode === 'offset' || mode === 'plane_point'
    || mode === 'mid_plane' || mode === 'origin_rotation'
}

/** Solve a plane feature (mirrors `_solve_plane`). The OCC context is only
 *  needed by the on_face modes when the face ref is a topo-fallback
 *  `@<body>/face/<idx>`; the pure modes ignore it, so tests pass null.
 *  A plane feature saved before the world-up rule keeps its old frame as the
 *  primary frame (so non-sketch consumers do not move) and carries the new
 *  world-up frame beside it for new sketches; an unstamped plane carries the
 *  legacy frame beside its world-up primary for legacy sketches. */
export function solvePlane(
  oc: OccModule | null,
  scope: DisposeScope | null,
  table: HandleTable | null,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): PlaneResult {
  const definition = (feature.definition as Dict) ?? {}
  const f = solvePlaneFrame(oc, scope, table, definition, globalRepo, partStore, 'world-up')
  const legacy = dependsOnFrameRule(definition)
    ? solvePlaneFrame(oc, scope, table, definition, globalRepo, partStore, 'legacy')
    : f
  const stampedLegacy = feature.frame_rule === 'legacy'
  const primary = stampedLegacy ? legacy : f
  const differs = !sameFrame3d(f, legacy)

  const planeId = feature.id as string
  // Register the frame under the bare plane id so downstream sketches resolve it
  // (resolveSketchPlane checks `_pt_<id>` then `<id>`), mirroring Python's
  // `global_repo.register(plane_id, frame_dict)`.
  globalRepo.register(planeId, {
    ...primary,
    type: 'plane',
    ...(!stampedLegacy && differs ? { legacy_frame: legacy } : {}),
    ...(stampedLegacy && differs ? { world_up_frame: f } : {}),
  })

  return { status: 'ok', plane: primary }
}

function sameFrame3d(a: Frame3D, b: Frame3D): boolean {
  for (const key of ['origin', 'x_axis', 'y_axis', 'normal'] as const) {
    for (let i = 0; i < 3; i++) {
      if (a[key][i] !== b[key][i]) return false
    }
  }
  return true
}
