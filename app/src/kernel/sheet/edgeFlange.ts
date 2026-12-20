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
import {
  canonicalFaces,
  canonicalEdges,
} from '../occ/partNames'
import {
  faceNormal,
  makePrism,
} from '../occ/primitives'
import { mintFaceUuid, sheetFacePath } from '../constructionName'
import type { ProducedNames } from '../features/partSplit'
import type { TrackedSheet } from './sheetFeature'
import type { SheetLengthRef, SheetFlangePosition } from '@/types/cad'
import { constructionUuidToken, makeAncestryQuery } from '../query'
import {
  add,
  sub,
  scale,
  dot,
  cross,
  length,
  unit,
  mid,
  rotateAroundAxis,
  rectangle,
  revolveBendProfile,
  bendTangentDirs,
  nameSheetPiece,
  type Vec3,
} from './bendRevolve'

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
  role: 'outline_a' | 'outline_b'
  panel: number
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
  const ends = lineEnds(oc, scope, spec.edge)
  const edgeDir = unit(sub(ends.end, ends.start))
  const edgeMid = mid(ends.start, ends.end)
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
  const aPoint = spec.role === 'outline_b' ? add(ends.start, scale(nA, t)) : ends.start
  const bPoint = spec.role === 'outline_b' ? ends.start : sub(ends.start, scale(nA, t))
  const aEnd = spec.role === 'outline_b' ? add(ends.end, scale(nA, t)) : ends.end
  const bEnd = spec.role === 'outline_b' ? ends.end : sub(ends.end, scale(nA, t))
  // Orient the side rectangle so its face normal points outward (dOut). The
  // profile's orientation decides which side of the face the revolve fills; an
  // edge whose parametric direction happens to run the other way would
  // otherwise sweep the bend into the panel instead of beyond it.
  const side = [aPoint, aEnd, bEnd, bPoint]
  const sideFace = rectangle(oc, scope, side)
  const angleRad = (params.angleDeg * Math.PI) / 180
  if (!(angleRad > 0 && angleRad < Math.PI)) {
    throw new Error('Edge flange: angle must be between 0 and 180 degrees')
  }
  const bend = revolveBendProfile(oc, scope, sideFace, center, axisDir, angleRad, 'Edge flange')
  const endCorners = side.map((corner) => rotateAroundAxis(corner, center, axisDir, angleRad))
  const { tangentStart, tangentEnd } = bendTangentDirs(center, axisDir, edgeMid, angleRad)
  const endFace = rectangle(oc, scope, endCorners)
  const lFlat = flangeFlatLength(params.length, params.lengthRef, params.angleDeg, params.radius, t)
  const flange = makePrism(oc, scope, endFace, tangentEnd, lFlat)

  const bendNames = nameSheetPiece(
    oc, scope, bend, 'bend', spec.edgeUuid, edgeMid, params, featureId,
    center, axisDir, tangentStart, tangentEnd, edgeDir,
  )
  const flangeNames = nameSheetPiece(
    oc, scope, flange, 'flange', spec.edgeUuid, edgeMid, params, featureId,
    center, axisDir, tangentStart, tangentEnd, edgeDir,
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
    bendId: mintFaceUuid(sheetFacePath(featureId, 'bend_inner', spec.edgeUuid)),
    edgeUuid: spec.edgeUuid,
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
