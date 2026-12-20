// The edge flange's geometry: one picked outline edge becomes a revolved bend
// zone plus a tangential flange prism. The panel keeps its outline
// (`bend_outside`): the bend starts at the picked side face and every bit of new
// material lies beyond it, so two flanges on adjacent edges leave the corner
// open with no rip, gap or relief.
//
// The bend id is the inner face's construction UUID, minted here through
// `sheetFacePath`. That is exactly the spine's bend-id rule (the first inner
// face UUID), so the recognizer's id equals this feature's without a lookup and
// the seed patch can key the per-bend K by it.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import { SubShapeMap } from '../occ/subshapeIdentity'
import {
  canonicalFaces,
  canonicalEdges,
} from '../occ/partNames'
import {
  faceCentroid,
  faceNormal,
  faceSurfaceFrame,
  makeFaceFromWire,
  makeLineEdge,
  makePrism,
  makeWire,
} from '../occ/primitives'
import { mintFaceUuid, sheetFacePath } from '../constructionName'
import { makeAxis } from '../occ/prismLineage'
import type { ProducedNames } from '../features/partSplit'
import type { TrackedSheet } from './sheetFeature'
import type { SheetLengthRef, SheetFlangePosition } from '@/types/cad'
import { constructionUuidToken, makeAncestryQuery } from '../query'

type Vec3 = [number, number, number]

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2])
const unit = (a: Vec3): Vec3 => {
  const l = length(a)
  if (l < 1e-12) throw new Error('Edge flange: a direction collapsed to zero')
  return scale(a, 1 / l)
}
const mid = (a: Vec3, b: Vec3): Vec3 => scale(add(a, b), 0.5)

function rotateAroundAxis(p: Vec3, origin: Vec3, axis: Vec3, angle: number): Vec3 {
  const r = sub(p, origin)
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  // Rodrigues' rotation about a unit axis.
  return add(origin, add(
    add(scale(r, c), scale(cross(axis, r), s)),
    scale(axis, dot(axis, r) * (1 - c)),
  ))
}

function rectangle(oc: OccModule, scope: DisposeScope, corners: readonly Vec3[]): OccShape {
  const edges = corners.map((corner, i) => makeLineEdge(oc, scope, corner, corners[(i + 1) % corners.length]))
  const wire = makeWire(oc, scope, edges, { requireClosed: true })
  return makeFaceFromWire(oc, scope, wire)
}

function lineEnds(oc: OccModule, scope: DisposeScope, edge: OccShape): { start: Vec3; end: Vec3 } {
  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge))
  const start = adaptor.Value(adaptor.FirstParameter())
  const end = adaptor.Value(adaptor.LastParameter())
  const out: { start: Vec3; end: Vec3 } = {
    start: [start.X(), start.Y(), start.Z()],
    end: [end.X(), end.Y(), end.Z()],
  }
  start.delete()
  end.delete()
  return out
}

function edgeMidpoint(oc: OccModule, scope: DisposeScope, edge: OccShape): Vec3 {
  const ends = lineEnds(oc, scope, edge)
  return mid(ends.start, ends.end)
}

function facesOnEdge(oc: OccModule, scope: DisposeScope, shape: OccShape, edge: OccShape): OccShape[] {
  const E = oc.TopAbs_ShapeEnum
  const out: OccShape[] = []
  for (const face of canonicalFaces(oc, scope, shape)) {
    const exp = scope.track(new oc.TopExp_Explorer_2(face, E.TopAbs_EDGE, E.TopAbs_SHAPE))
    let hit = false
    for (; exp.More(); exp.Next()) {
      const candidate = scope.track(oc.TopoDS.Edge_1(exp.Current())) as OccSubShape
      if ((candidate as OccSubShape).IsSame(edge as OccSubShape)) {
        hit = true
        break
      }
    }
    if (hit) out.push(face)
  }
  return out
}

/** The outline edge's side face normal: the outward in-plane direction the
 *  bend grows away from. A skin face is parallel to the panel normal; the one
 *  other adjacent face is the side. Reading it from the B-rep, rather than from
 *  the panel's centroid, keeps the direction right when the panel's first face
 *  is its B side (a flange's own free end). */
function outwardOfEdge(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  edge: OccShape,
  nA: Vec3,
): Vec3 {
  for (const face of facesOnEdge(oc, scope, shape, edge)) {
    const normal = faceNormal(oc, scope, face)
    if (Math.abs(dot(normal, nA)) < 0.5) return unit(normal)
  }
  throw new Error('Edge flange: the picked edge has no side face; pick an outline edge')
}

/** The flat flange length beyond the bend tangent. `length` is measured from
 *  the chosen reference; above 90 degrees the virtual sharp lies behind the
 *  bend, so outer and inner measure to the tangent of that skin instead. */
export function flangeFlatLength(
  lengthMm: number,
  ref: SheetLengthRef,
  angleDeg: number,
  radius: number,
  thickness: number,
): number {
  if (ref === 'tangent') return lengthMm
  const half = (angleDeg * Math.PI) / 180 / 2
  const OSSB = (radius + thickness) * Math.tan(half)
  const ISSB = radius * Math.tan(half)
  const flat = angleDeg > 90
    ? (ref === 'outer' ? lengthMm - (radius + thickness) : lengthMm - radius)
    : (ref === 'outer' ? lengthMm - OSSB : lengthMm - ISSB)
  if (!(flat > 0)) {
    throw new Error(`Edge flange: the ${ref} length leaves no flat flange; increase the length`)
  }
  return flat
}

export interface FlangeEdgeSpec {
  edge: OccShape
  edgeUuid: string
  // The naming key: the outline edge UUID for an edge pick, or
  // `<sketchId>/<entityId>` for a flange built from a sketch line.
  key: string
  role: 'outline_a' | 'outline_b'
  panel: number
  // The trimmed span, as distances along the outline edge from its stable
  // counter-clockwise start end seen from the A skin.
  span: [number, number]
}

export interface EdgeFlangeParams {
  length: number
  lengthRef: SheetLengthRef
  angleDeg: number
  direction: 'up' | 'down'
  radius: number
  k: number
  thickness: number
  position: SheetFlangePosition
}

export interface EdgeFlangePiece {
  shapes: OccShape[]
  names: ProducedNames
  bendId: string
  edgeUuid: string
  key: string
}

/** One outline edge oriented by the stable start rule: walk the panel outline
 *  counter-clockwise seen from the A skin (the A normal pointing at the
 *  viewer), and the end reached first is the start. The direction comes from
 *  the A normal and the edge's own side face, never OCC's edge parameter
 *  direction, which can flip on an unrelated rebuild. */
export interface StableEdgeFrame {
  start: Vec3
  end: Vec3
  dir: Vec3
  length: number
}

export function stableEdgeFrame(
  oc: OccModule,
  scope: DisposeScope,
  partShape: OccShape,
  edge: OccShape,
  nA: Vec3,
): StableEdgeFrame {
  const ends = lineEnds(oc, scope, edge)
  const edgeDir = unit(sub(ends.end, ends.start))
  const dOut = outwardOfEdge(oc, scope, partShape, edge, nA)
  // Counter-clockwise around nA (seen from the A skin) runs along cross(nA, dOut).
  const ccwDir = unit(cross(nA, dOut))
  const forward = dot(ccwDir, edgeDir) >= 0
  const start = forward ? ends.start : ends.end
  const end = forward ? ends.end : ends.start
  return { start, end, dir: unit(sub(end, start)), length: length(sub(end, start)) }
}

/** Name the faces of one bend zone or one flange. Geometry decides only
 *  *role*: a cylinder's radius says inner or outer, a plane's normal or radial
 *  distance says skin or side. The name strings themselves are symbolic, so
 *  the same feature re-derives the same UUIDs after a resize. */
function namePiece(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  piece: 'bend' | 'flange',
  spec: FlangeEdgeSpec,
  params: EdgeFlangeParams,
  featureId: string,
  axisOrigin: Vec3,
  axisDir: Vec3,
  tangentStart: Vec3,
  tangentEnd: Vec3,
  edgeDir: Vec3,
  edgeMid: Vec3,
): ProducedNames {
  const faceNames = new SubShapeMap<string>()
  const faceAncestry: Record<string, string[]> = {}
  const faceOwner: Record<string, string> = {}
  const key = spec.key
  const up = params.direction === 'up'
  for (const face of canonicalFaces(oc, scope, shape)) {
    const frame = faceSurfaceFrame(oc, scope, face)
    let role: string | null = null
    let suffix = ''
    if (frame !== null && frame.radius !== undefined) {
      // The delta's only cylinders are the bend skins.
      const inner = Math.abs(frame.radius - params.radius) <= 1e-4
      role = inner ? 'bend_inner' : 'bend_outer'
    } else {
      const normal = faceNormal(oc, scope, face)
      const centroid = faceCentroid(oc, scope, face)
      const radial = sub(centroid, axisOrigin)
      const radialLen = length(sub(radial, scale(axisDir, dot(radial, axisDir))))
      const nearInner = Math.abs(radialLen - params.radius) <= 1e-4
      const nearOuter = Math.abs(radialLen - (params.radius + sheetThicknessOf(params))) <= 1e-4
      if (Math.abs(dot(normal, edgeDir)) > 0.99) {
        // The bend's two end caps and the flange's two lateral faces are
        // coplanar pairs; give the bend caps their own role so the two faces
        // do not name-collide on one construction path.
        const side = dot(sub(centroid, edgeMid), edgeDir) < 0 ? 'start' : 'end'
        role = 'flange_side'
        suffix = piece === 'bend' ? `|bend_cap_${side}` : `|${side}`
      } else if (Math.abs(dot(normal, tangentEnd)) > 0.99) {
        role = 'flange_side'
        suffix = piece === 'flange' ? '|free' : '|bend_end'
      } else if (Math.abs(dot(normal, tangentStart)) > 0.99) {
        role = 'flange_side'
        suffix = piece === 'flange' ? '|near' : '|bend_start'
      } else if (nearInner || nearOuter) {
        // A skin face: the near-axis skin is A when the bend goes up.
        role = (nearInner === up) ? 'flange_a' : 'flange_b'
      } else {
        // A planar cap a weird angle left on the bend. Geometry still gives it
        // a stable end name; it is a side face to the recognizer.
        role = 'flange_side'
        suffix = `|${piece}_cap`
      }
    }
    const uuid = mintFaceUuid(sheetFacePath(featureId, role as never, `${key}${suffix}`))
    faceNames.set(face, uuid)
    faceAncestry[uuid] = []
    faceOwner[uuid] = featureId
  }
  return { faceNames, faceAncestry, faceOwner, edgeNames: null, edgeAncestry: null }
}

/** `namePiece` needs the sheet thickness for the outer-skin radius test; the
 *  caller has it on the params-adjacent sheet, but the signature stays small by
 *  reading it back from the two radii the bend carries. */
function sheetThicknessOf(params: EdgeFlangeParams): number {
  return params.thickness
}

/** Build one picked outline edge's bend zone and flange prism. Both are
 *  returned untracked-owning shapes in the caller's scope; the caller fuses
 *  them into the body in one boolean and the transaction recognizes it. */
export function buildFlangePiece(
  oc: OccModule,
  scope: DisposeScope,
  partShape: OccShape,
  sheet: TrackedSheet,
  featureId: string,
  spec: FlangeEdgeSpec,
  params: EdgeFlangeParams,
): EdgeFlangePiece {
  if (params.position !== 'bend_outside') {
    throw new Error('Edge flange: material_inside and material_outside arrive later; use bend_outside')
  }
  const panel = sheet.model.panels[spec.panel]
  if (panel === undefined) throw new Error('Edge flange: the picked edge names no panel')
  const t = sheet.model.thickness
  const nA = unit(panel.normal)
  const frame = stableEdgeFrame(oc, scope, partShape, spec.edge, nA)
  if (!(spec.span[1] > spec.span[0])) {
    throw new Error('Edge flange: the flange span has no length')
  }
  const edgeDir = frame.dir
  const p0 = add(frame.start, scale(edgeDir, spec.span[0]))
  const p1 = add(frame.start, scale(edgeDir, spec.span[1]))
  const edgeMid = mid(p0, p1)
  const dOut = outwardOfEdge(oc, scope, partShape, spec.edge, nA)
  const u = unit(cross(nA, dOut))
  const up = params.direction === 'up'
  // Positive rotation about this axis moves the side rectangle outward, so the
  // bend starts at the picked edge and grows beyond the panel.
  const axisDir = up ? scale(u, -1) : u
  // The axis sits R outside the skin that becomes the bend's inner side: A for
  // an up bend, B for a down one. The picked edge may be on either skin, so the
  // thickness is added when it is not the inner one.
  const pickedOnB = spec.role === 'outline_b'
  const axisOffset = params.radius + (pickedOnB === up ? t : 0)
  const center = up
    ? add(edgeMid, scale(nA, axisOffset))
    : sub(edgeMid, scale(nA, axisOffset))
  const aPoint = spec.role === 'outline_b' ? add(p0, scale(nA, t)) : p0
  const bPoint = spec.role === 'outline_b' ? p0 : sub(p0, scale(nA, t))
  const aEnd = spec.role === 'outline_b' ? add(p1, scale(nA, t)) : p1
  const bEnd = spec.role === 'outline_b' ? p1 : sub(p1, scale(nA, t))
  // Orient the side rectangle so its face normal points outward (dOut). The
  // profile's orientation decides which side of the face the revolve fills, so
  // the order follows the stable edge direction (a0 -> b0 -> b1 -> a1 for an A
  // normal and that direction); OCC's own edge parameter direction is never
  // consulted, so a flipped parameter cannot sweep the bend into the panel.
  const side = [aPoint, bPoint, bEnd, aEnd]
  const sideFace = rectangle(oc, scope, side)
  const angleRad = (params.angleDeg * Math.PI) / 180
  if (!(angleRad > 0 && angleRad < Math.PI)) {
    throw new Error('Edge flange: angle must be between 0 and 180 degrees')
  }
  const bendBuilder = scope.track(new oc.BRepPrimAPI_MakeRevol_1(
    sideFace, makeAxis(oc, scope, center, axisDir), angleRad, true,
  ))
  if (!bendBuilder.IsDone()) throw new Error('Edge flange: the bend revolve did not complete')
  const bend = bendBuilder.Shape()
  const endCorners = side.map((corner) => rotateAroundAxis(corner, center, axisDir, angleRad))
  const radial = sub(edgeMid, center)
  const tangentStart = unit(cross(axisDir, sub(radial, scale(axisDir, dot(radial, axisDir)))))
  const tangentEnd = unit(rotateAroundAxis(tangentStart, [0, 0, 0], axisDir, angleRad))
  const endFace = rectangle(oc, scope, endCorners)
  const lFlat = flangeFlatLength(params.length, params.lengthRef, params.angleDeg, params.radius, t)
  const flange = makePrism(oc, scope, endFace, tangentEnd, lFlat)

  const bendNames = namePiece(
    oc, scope, bend, 'bend', spec, params, featureId, center, axisDir, tangentStart, tangentEnd, edgeDir, edgeMid,
  )
  const flangeNames = namePiece(
    oc, scope, flange, 'flange', spec, params, featureId, center, axisDir, tangentStart, tangentEnd, edgeDir, edgeMid,
  )
  const names: ProducedNames = {
    faceNames: bendNames.faceNames,
    edgeNames: null,
    faceAncestry: bendNames.faceAncestry,
    edgeAncestry: null,
    faceOwner: bendNames.faceOwner,
  }
  for (const [face, uuid] of flangeNames.faceNames!.entries()) names.faceNames!.set(face, uuid)
  Object.assign(names.faceAncestry!, flangeNames.faceAncestry)
  Object.assign(names.faceOwner!, flangeNames.faceOwner)
  return {
    shapes: [bend, flange],
    names,
    bendId: mintFaceUuid(sheetFacePath(featureId, 'bend_inner', spec.key)),
    edgeUuid: spec.edgeUuid,
    key: spec.key,
  }
}

/** The refusal a non-outline pick carries: the nearest outline edge as a
 *  selector-ready query, so the pick can be replaced without hunting. */
export function nearestOutlineHint(
  oc: OccModule,
  scope: DisposeScope,
  sheet: TrackedSheet,
  picked: OccShape,
  edgeUuids: (string | null)[],
  partShape: OccShape,
): { queries: string[]; faces: string[]; edges: string[] } | undefined {
  const pickedMid = edgeMidpoint(oc, scope, picked)
  const edges = canonicalEdges(oc, scope, partShape)
  let best: { uuid: string; distance: number } | null = null
  for (const row of sheet.roles.edge_roles) {
    if (row.role !== 'outline_a' && row.role !== 'outline_b') continue
    if (row.edge === null) continue
    const index = edgeUuids.indexOf(row.edge)
    if (index < 0) continue
    const candidate = edges[index]
    if (candidate === undefined) continue
    const distance = length(sub(edgeMidpoint(oc, scope, candidate), pickedMid))
    if (best === null || distance < best.distance) best = { uuid: row.edge, distance }
  }
  if (best === null) return undefined
  const query = makeAncestryQuery([constructionUuidToken(best.uuid)], 'straightedge')
  return { queries: [query], faces: [], edges: [query] }
}

/** A typed error carrying the structural hint the builder copies onto the
 *  exception result. */
export function flangeRefusal(message: string, hint: { queries: string[]; faces: string[]; edges: string[] } | undefined): Error {
  const error = new Error(message)
  if (hint !== undefined) (error as Error & { hint?: unknown }).hint = hint
  return error
}
