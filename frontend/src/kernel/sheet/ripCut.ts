/**
 * The rip cut Convert makes before it recognizes (spine, "Rips and overlap"):
 * a closed bend loop cannot unfold, so the user picks a bend face and this
 * module removes the bend zone plus a corner relief where the rip meets another
 * bend zone. It is the only geometry the start feature ever makes.
 *
 * A ripped bend face loses its whole zone, so both walls become free flanges;
 * the cut leaves a gap of the bend's own width, which is why the closed-loop
 * refusal suggests bend faces and not the tangent edges. An edge target along a
 * bend is refused: it would leave a bend with a free far end, which the walk's
 * tree has no node for. A fused-thickness edge, where both sides stay attached
 * to their own bends, is the only edge rip this version cuts.
 *
 * One `BRepAlgoAPI_Cut` takes every tool of every target, so a rip's walls and
 * reliefs share one history. The cut's own wall and relief faces are named
 * through `sheetFacePath`; their UUIDs are what the seed records, because the
 * target edge is gone afterwards.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { PartSolid } from '../types3d'
import { mintFaceUuid, sheetFacePath } from '../constructionName'
import { SubShapeMap, SubShapeIndexMap } from '../occ/subshapeIdentity'
import { canonicalEdges, canonicalFaces, readPartNames, type ShapeNames } from '../occ/partNames'
import type { Relief } from './sheetTypes'
import { buildIncidence, type Incidence } from '../occ/incidence'
import {
  faceCentroid,
  faceNormal,
  faceSurfaceType,
  makeArcEdge,
  makeCylinderWithFaces,
  makeFaceFromWire,
  makeLineEdge,
  makePrism,
  makeWire,
} from '../occ/primitives'
import { booleanWithDiffMany } from '../occ/booleans'
import { transferBooleanNames } from '../features/booleanLineage'
import {
  buildFaceIndex,
  makeFaceIndexCache,
  resolveFacesByQuery,
} from '../features/shared/faceResolution'
import { makeEdgeIndexCache, resolveEdgesByQuery } from '../features/filletChamfer'
import { TOL_SHEET_LINEAR_FACTOR, TOL_TOPOLOGY_MERGE } from '../solverConstants'

type Vec3 = [number, number, number]

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2])
const unit = (a: Vec3): Vec3 => {
  const l = length(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

/** The rips spec after defaults: targets are edge or bend-face queries. */
export interface RipField {
  targets: string[]
  gap: number
  relief: 'round' | 'square'
}

/** One resolved target's recorded identity. The UUIDs exist only after the cut,
 *  so the caller filters them against the re-seated body. */
export interface RipCutTarget {
  kind: 'edge' | 'bend'
  uuid: string | null
  wallUuids: string[]
  reliefUuids: string[]
  // The relief the tools actually cut (none when an edge end and a bend end
  // both met no bend zone).
  corner: Relief
  // The narrower flange the gap must stay under, from this target alone.
  flangeWidth: number
}

export interface RipCutResult {
  // Null when no target resolved to geometry.
  shape: OccShape | null
  produced: ShapeNames
  targets: RipCutTarget[]
  // The tolerance the gap was checked against.
  tolerance: number
}

/** The native linear tolerance the recognizer checks against (spine, K9). */
export function ripTolerance(thickness: number): number {
  return Math.max(TOL_TOPOLOGY_MERGE, TOL_SHEET_LINEAR_FACTOR * thickness)
}

/** The sheet thickness at the fixed face, read the way the recognizer deduces
 *  it: the nearest opposite plane one thickness away. The leaf needs the number
 *  to size its tools before any recognition. */
export function measuredThickness(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  fixedFace: OccShape,
): number {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(fixedFace, true))
  if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Plane.value) {
    throw new Error('the fixed face must be flat to convert a sheet')
  }
  const plane = scope.track(adaptor.Plane())
  const pos = plane.Position()
  const loc = pos.Location()
  const origin: Vec3 = [loc.X(), loc.Y(), loc.Z()]
  // The face's oriented outward normal, not the surface frame's.
  const normal = faceNormal(oc, scope, fixedFace)
  loc.delete()
  pos.delete()
  let best = Number.POSITIVE_INFINITY
  for (const face of canonicalFaces(oc, scope, shape)) {
    const other = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
    if (other.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Plane.value) continue
    // The adaptor's frame is the surface's own, not the face's oriented normal
    // (a reversed face points the other way); this is the same normal the
    // recognizer's `outward_sign` folds in.
    const otherPlane = scope.track(other.Plane())
    const otherPos = otherPlane.Position()
    const otherLoc = otherPos.Location()
    const o: Vec3 = [otherLoc.X(), otherLoc.Y(), otherLoc.Z()]
    otherLoc.delete()
    otherPos.delete()
    const n = faceNormal(oc, scope, face)
    if (dot(normal, n) > -1 + 1e-7) continue
    const gap = dot(sub(o, origin), normal)
    if (gap < 0 && -gap < best) best = -gap
  }
  if (!Number.isFinite(best)) throw new Error('no opposite skin was found for the fixed face')
  return best
}

interface CylinderFrame {
  origin: Vec3
  axis: Vec3
  xdir: Vec3
  ydir: Vec3
  radius: number
  u0: number
  u1: number
  v0: number
  v1: number
  convex: boolean
}

function cylinderFrame(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
): CylinderFrame | null {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) return null
  const cyl = scope.track(adaptor.Cylinder())
  const pos = cyl.Position()
  const loc = pos.Location()
  const xd = pos.XDirection()
  const yd = pos.YDirection()
  const dir = pos.Direction()
  const origin: Vec3 = [loc.X(), loc.Y(), loc.Z()]
  const xdir: Vec3 = [xd.X(), xd.Y(), xd.Z()]
  const storedY: Vec3 = [yd.X(), yd.Y(), yd.Z()]
  const axis: Vec3 = [dir.X(), dir.Y(), dir.Z()]
  const radius = cyl.Radius()
  loc.delete()
  xd.delete()
  yd.delete()
  dir.delete()
  pos.delete()
  // A cylinder's gp_Ax3 can be left-handed, and then its YDirection is not the
  // right-handed Y of (axis, xdir), which is what a circle builder uses. Fold
  // that into the parameter range so every angle here lives in one right-handed
  // frame: u runs from -u1 to -u0 when the stored frame is mirrored.
  const rightHanded = cross(axis, xdir)
  const mirrored = dot(rightHanded, storedY) < 0
  const ydir = mirrored ? rightHanded : storedY
  const u0 = mirrored ? -adaptor.LastUParameter() : adaptor.FirstUParameter()
  const u1 = mirrored ? -adaptor.FirstUParameter() : adaptor.LastUParameter()
  // The sign of the outward normal against the radial: a concave (inner) skin
  // points back at the axis.
  const uMid = (adaptor.FirstUParameter() + adaptor.LastUParameter()) / 2
  const vMid = (adaptor.FirstVParameter() + adaptor.LastVParameter()) / 2
  const point = scope.track(new oc.gp_Pnt_1())
  const du = scope.track(new oc.gp_Vec_1())
  const dv = scope.track(new oc.gp_Vec_1())
  adaptor.D1(uMid, vMid, point, du, dv)
  const p: Vec3 = [point.X(), point.Y(), point.Z()]
  const rel = sub(p, origin)
  const radial = unit(sub(rel, scale(axis, dot(rel, axis))))
  return {
    origin,
    axis,
    xdir,
    ydir,
    radius,
    u0,
    u1,
    v0: adaptor.FirstVParameter(),
    v1: adaptor.LastVParameter(),
    convex: dot(faceNormal(oc, scope, face), radial) > 0,
  }
}

/** A prism of the planar quad `corners` (in order) along `dir` by `distance`. */
function prismFromQuad(
  oc: OccModule,
  scope: DisposeScope,
  corners: Vec3[],
  dir: Vec3,
  distance: number,
): OccShape {
  const edges = corners.map((corner, i) =>
    makeLineEdge(oc, scope, corner, corners[(i + 1) % corners.length]),
  )
  const wire = makeWire(oc, scope, edges, { requireClosed: true })
  const face = makeFaceFromWire(oc, scope, wire)
  return makePrism(oc, scope, face, unit(dir), distance)
}

function isPlanar(oc: OccModule, scope: DisposeScope, face: OccShape): boolean {
  return faceSurfaceType(oc, scope, face) === 'flatface'
}

function isBendSurface(oc: OccModule, scope: DisposeScope, face: OccShape): boolean {
  const type = faceSurfaceType(oc, scope, face)
  return type === 'cylinderface' || type === 'sphereface' || type === 'torusface'
}

/** A tool's planar faces whose normal lies in its cross-section: the faces a
 *  boolean leaves along the cut. */
function crossSectionFaces(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  axis: Vec3,
): OccShape[] {
  return canonicalFaces(oc, scope, solid).filter(
    (face) => isPlanar(oc, scope, face) && Math.abs(dot(faceNormal(oc, scope, face), axis)) < 0.5,
  )
}

interface EdgeEnds {
  start: Vec3
  end: Vec3
}

function edgeEnds(oc: OccModule, scope: DisposeScope, edge: OccShape): EdgeEnds {
  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge))
  const a = scope.track(adaptor.Value(adaptor.FirstParameter()))
  const b = scope.track(adaptor.Value(adaptor.LastParameter()))
  return { start: [a.X(), a.Y(), a.Z()], end: [b.X(), b.Y(), b.Z()] }
}

function edgeLength(ends: EdgeEnds): number {
  return length(sub(ends.end, ends.start))
}

/** The edge's vertex nearest one of its curve ends. */
function endVertex(
  oc: OccModule,
  scope: DisposeScope,
  inc: Incidence,
  edge: OccShape,
  atStart: boolean,
): OccShape | null {
  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge))
  const u = atStart ? adaptor.FirstParameter() : adaptor.LastParameter()
  const p = scope.track(adaptor.Value(u))
  const point: Vec3 = [p.X(), p.Y(), p.Z()]
  let best: OccShape | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const vertex of inc.verticesOfEdge.get(edge as never) ?? []) {
    const gp = scope.track(oc.BRep_Tool.Pnt(vertex as unknown as OccShape))
    const v: Vec3 = [gp.X(), gp.Y(), gp.Z()]
    const distance = length(sub(v, point))
    if (distance < bestDistance) {
      bestDistance = distance
      best = vertex as unknown as OccShape
    }
  }
  return best
}

/** Whether an edge rip's end meets a bend zone: a bend surface among the faces
 *  meeting at that vertex that the edge itself does not border. */
function edgeEndMeetsZone(
  oc: OccModule,
  scope: DisposeScope,
  inc: Incidence,
  ownFaces: OccShape[],
  vertex: OccShape,
): boolean {
  for (const other of inc.facesOfVertex.get(vertex as never) ?? []) {
    if (ownFaces.some((face) => (face as unknown as OccSubShape).IsSame(other))) continue
    if (isBendSurface(oc, scope, other)) return true
  }
  return false
}

interface ToolBuild {
  shape: OccShape
  faceRoles: { face: OccShape; role: 'rip_wall' | 'relief'; key: string }[]
  flangeWidth: number
}

/** One corner relief: a round cylinder or a square prism at the rip end,
 *  starting at `start` and running `height` along `axis`. The caller places the
 *  caps outside the material so the cut is through, never a blind floor. */
function reliefTool(
  oc: OccModule,
  scope: DisposeScope,
  start: Vec3,
  axis: Vec3,
  height: number,
  radius: number,
  relief: 'round' | 'square',
  key: string,
): ToolBuild {
  if (relief === 'round') {
    const { shape, faces } = makeCylinderWithFaces(oc, scope, start, axis, radius, height)
    return {
      shape,
      faceRoles: [{ face: faces.lateral, role: 'relief', key }],
      flangeWidth: radius * 2,
    }
  }
  const xdir = unit(Math.abs(axis[0]) < 0.9 ? cross(axis, [1, 0, 0]) : cross(axis, [0, 1, 0]))
  const ydir = cross(axis, xdir)
  const corners: Vec3[] = [
    add(start, add(scale(xdir, radius), scale(ydir, radius))),
    add(start, add(scale(xdir, -radius), scale(ydir, radius))),
    add(start, add(scale(xdir, -radius), scale(ydir, -radius))),
    add(start, add(scale(xdir, radius), scale(ydir, -radius))),
  ]
  const shape = prismFromQuad(oc, scope, corners, axis, height)
  const faces = crossSectionFaces(oc, scope, shape, axis)
  const ordered = faces
    .map((face) => {
      const c = faceCentroid(oc, scope, face)
      return { face, angle: Math.atan2(dot(sub(c, start), ydir), dot(sub(c, start), xdir)) }
    })
    .sort((a, b) => a.angle - b.angle)
  return {
    shape,
    faceRoles: ordered.map((entry, i) => ({
      face: entry.face,
      role: 'relief' as const,
      key: `${key}|${i}`,
    })),
    flangeWidth: radius * 2,
  }
}

/** The tools for one bend-face target: the whole bend zone removed, a gap cut
 *  into the wall on each side, plus a relief at each end that meets another
 *  bend or a patch. */
function bendTools(
  oc: OccModule,
  scope: DisposeScope,
  frame: CylinderFrame,
  gap: number,
  thickness: number,
  key: string,
): ToolBuild[] {
  const rOuter = frame.convex ? frame.radius : frame.radius + thickness
  const margin = Math.max(thickness, gap) + gap
  // The pie spans the bend's own sector, tangent to tangent: the removed zone
  // is the gap between the freed walls (wider than the authored gap for any
  // real bend), and its radial faces are the tangent planes, exactly
  // perpendicular to both wall skins, so they classify as sides. Extending the
  // sector by the gap would tilt those faces off the walls and leave a bevel.
  const a0 = frame.u0
  const a1 = frame.u1
  const radial = rOuter + margin
  const vStart = frame.v0 - (rOuter + thickness + 2 * margin)
  const vEnd = frame.v1 + thickness + 2 * margin
  const axisPoint = add(frame.origin, scale(frame.axis, vStart))
  const p0 = add(
    axisPoint,
    add(
      scale(frame.xdir, radial * Math.cos(a0)),
      scale(frame.ydir, radial * Math.sin(a0)),
    ),
  )
  const p1 = add(
    axisPoint,
    add(
      scale(frame.xdir, radial * Math.cos(a1)),
      scale(frame.ydir, radial * Math.sin(a1)),
    ),
  )
  const arc = makeArcEdge(oc, scope, axisPoint, frame.axis, frame.xdir, radial, a0, a1)
  const wire = makeWire(
    oc,
    scope,
    [arc, makeLineEdge(oc, scope, p1, axisPoint), makeLineEdge(oc, scope, axisPoint, p0)],
    { requireClosed: true },
  )
  const pie = makeFaceFromWire(oc, scope, wire)
  const shape = makePrism(oc, scope, pie, frame.axis, vEnd - vStart)
  // The pie's own radial faces are the tangent planes, exactly perpendicular to
  // both wall skins: the gap it leaves is the bend zone itself, and no slab cut
  // through a bend end can be read as a side.
  const walls = crossSectionFaces(oc, scope, shape, frame.axis)
    .map((wallFace) => {
      const rel = sub(faceCentroid(oc, scope, wallFace), axisPoint)
      const planar = sub(rel, scale(frame.axis, dot(rel, frame.axis)))
      return { face: wallFace, angle: Math.atan2(dot(planar, frame.ydir), dot(planar, frame.xdir)) }
    })
    .sort((a, b) => a.angle - b.angle)
  const tools: ToolBuild[] = [{
    shape,
    faceRoles: walls.slice(0, 2).map((entry, i) => ({
      face: entry.face,
      role: 'rip_wall' as const,
      key: `${key}|${i === 0 ? 'a' : 'b'}`,
    })),
    flangeWidth: Math.abs(frame.v1 - frame.v0),
  }]
  // The pie reaches past the base and the free edge, so it removes the corner
  // patch itself; a separate relief would only drill through the neighbouring
  // walls, whose skins it cannot cut square.
  return tools
}

/** The tools for one edge target: a gap slab on the non-owner side, plus a
 *  relief at each end that meets a bend zone. */
function edgeTools(
  oc: OccModule,
  scope: DisposeScope,
  inc: Incidence,
  edge: OccShape,
  ownFaces: OccShape[],
  hops: number[],
  indexOfFace: (face: OccShape) => number,
  gap: number,
  thickness: number,
  relief: 'round' | 'square',
  key: string,
): ToolBuild[] {
  const ends = edgeEnds(oc, scope, edge)
  const dir = unit(sub(ends.end, ends.start))
  const skin = ownFaces.find((face) => isPlanar(oc, scope, face))
  if (skin === undefined) throw new Error('the rip edge must border a flat face')
  const normal = faceNormal(oc, scope, skin)
  const aSide = unit(sub(normal, scale(dir, dot(normal, dir))))
  const mid = scale(add(ends.start, ends.end), 0.5)
  // The gap goes into a panel wherever the edge joins one: a cut face parallel
  // to a bend's tangent plane is not perpendicular to the bend's radial skin and
  // reads as a bevel, while the panel's skin the cut face borders exactly. When
  // both sides are the same kind, the element nearer the fixed panel keeps its
  // full outline (the plan's owner rule) and the other gives up the gap.
  const planar = ownFaces.filter((face) => isPlanar(oc, scope, face))
  const ranked = [...ownFaces].sort(
    (a, b) =>
      (hops[indexOfFace(a)] ?? Number.POSITIVE_INFINITY)
        - (hops[indexOfFace(b)] ?? Number.POSITIVE_INFINITY)
      || indexOfFace(a) - indexOfFace(b),
  )
  const nonOwner = planar.length === 1 ? planar[0] : ranked[ranked.length - 1] ?? skin
  const toward = sub(faceCentroid(oc, scope, nonOwner), mid)
  const perpendicular = cross(aSide, dir)
  const side = dot(toward, perpendicular) >= 0 ? unit(perpendicular) : unit(scale(perpendicular, -1))
  const margin = Math.max(thickness, gap) + gap
  // The cut must clear the body past both ends of the edge, not just the sheet
  // thickness: an end that meets a bend zone sits inside material.
  const extension = edgeLength(ends) + thickness
  const half = scale(dir, edgeLength(ends) / 2 + extension)
  const top = add(mid, scale(normal, margin))
  const a = sub(top, half)
  const b = add(top, half)
  const corners: Vec3[] = [a, b, add(b, scale(side, gap)), add(a, scale(side, gap))]
  const shape = prismFromQuad(oc, scope, corners, scale(normal, -1), thickness + 2 * margin)
  const walls = crossSectionFaces(oc, scope, shape, normal)
    .filter((face) => Math.abs(dot(faceNormal(oc, scope, face), side)) > 0.5)
    .map((face) => ({ face, at: dot(sub(faceCentroid(oc, scope, face), mid), side) }))
    .sort((x, y) => x.at - y.at)
  const tools: ToolBuild[] = [{
    shape,
    faceRoles: walls.map((entry, i) => ({
      face: entry.face,
      role: 'rip_wall' as const,
      key: `${key}|${i === 0 ? 'a' : 'b'}`,
    })),
    flangeWidth: edgeLength(ends),
  }]
  // The relief radius follows the bend zone the end runs into when one is
  // visible; a patch-only end still gets a relief the thickness across.
  const meeting = [
    ...(inc.facesOfVertex.get(endVertex(oc, scope, inc, edge, true) as never) ?? []),
  ].filter((face) => ownFaces.every((own) => !(own as unknown as OccSubShape).IsSame(face)))
  let bendRadius: number | null = null
  for (const face of meeting) {
    if (faceSurfaceType(oc, scope, face) !== 'cylinderface') continue
    const frame = cylinderFrame(oc, scope, face)
    // The face may be the outer skin; the relief diameter is the inner radius
    // plus the thickness (decision 15), so read the inner radius first.
    if (frame !== null) {
      const inner = frame.convex ? frame.radius - thickness : frame.radius
      bendRadius = Math.min(bendRadius ?? inner, inner)
    }
  }
  const radius = Math.max(((bendRadius ?? thickness) + thickness) / 2, thickness / 2)
  for (const [i, point] of [ends.start, ends.end].entries()) {
    const vertex = endVertex(oc, scope, inc, edge, i === 0)
    if (vertex === null || !edgeEndMeetsZone(oc, scope, inc, ownFaces, vertex)) continue
    // The relief drills along the sheet normal, from outside the A skin past
    // the B skin, so both caps are clear of the material.
    const margin = Math.max(thickness, gap) + gap
    tools.push(
      reliefTool(
        oc, scope, add(point, scale(normal, thickness / 2 + margin)), normal,
        thickness + 2 * margin, radius, relief, `${key}|${i === 0 ? 'start' : 'end'}`,
      ),
    )
  }
  return tools
}

/** The relief a target's tools cut, or none when no end met a bend zone. */
function cornerOf(tools: ToolBuild[], relief: 'round' | 'square'): Relief {
  const reliefTool = tools.slice(1).find((tool) => tool.faceRoles.some((e) => e.role === 'relief'))
  if (reliefTool === undefined) return { kind: 'none' }
  return relief === 'square'
    ? { kind: 'square', w: reliefTool.flangeWidth }
    : { kind: 'round', d: reliefTool.flangeWidth }
}

/** A gap must exceed the sheet tolerance and stay narrower than the flange it
 *  runs down, or the cut would be a zero-width slit or eat the whole flange. */
function checkGap(gap: number, tolerance: number, flange: number, slot: number): void {
  if (!(gap > tolerance)) {
    throw new Error(
      `the rip gap ${gap} on target ${slot + 1} must be greater than the sheet tolerance ${tolerance}`,
    )
  }
  if (!(gap < flange)) {
    throw new Error(
      `the rip gap ${gap} on target ${slot + 1} is wider than the ${flange} flange it cuts`,
    )
  }
}

function emptyNames(): ShapeNames {
  return {
    faceNames: new SubShapeMap(),
    edgeNames: new SubShapeMap(),
    faceAncestry: {},
    edgeAncestry: {},
    capAncestry: {},
    faceOwner: {},
    edgeOwner: {},
  }
}

interface PendingTarget {
  kind: 'edge' | 'bend'
  uuid: string | null
  flangeWidth: number
  // The corner relief as authored: a bend rip removes the whole bend zone, so
  // its relief describes that removal; an edge rip adds relief tools where an
  // end meets a bend zone.
  corner: Relief
  tools: ToolBuild[]
}

/** Cut every rip target from the body in one boolean and name the cut faces.
 *  A target that names no geometry, or a gap outside the sheet's range, is a
 *  refusal by name. */
export function cutRips(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  part: PartSolid,
  shape: OccShape,
  fixedFaceUuid: string,
  startId: string,
  field: RipField,
  thickness: number,
): RipCutResult {
  const tolerance = ripTolerance(thickness)
  const faceIndexFor = makeFaceIndexCache(oc, scope, table)
  const faceIndex = faceIndexFor(part) ?? buildFaceIndex(oc, scope, table, part)
  const edgeIndexFor = makeEdgeIndexCache(oc, scope, table)
  const inc = buildIncidence(oc, scope, shape)
  const facePos = new SubShapeIndexMap()
  inc.faces.forEach((face, i) => facePos.set(face as never, i))
  const indexOfFace = (face: OccShape): number => facePos.get(face as never)

  // Face adjacency hops from the fixed face: the owner rule's distance.
  const hops = new Array<number>(inc.faces.length).fill(Number.POSITIVE_INFINITY)
  const fixedFace = faceIndex.byUuid.get(fixedFaceUuid)
  const startIndex = fixedFace === undefined ? -1 : indexOfFace(fixedFace)
  if (startIndex >= 0) {
    hops[startIndex] = 0
    const queue = [startIndex]
    while (queue.length > 0) {
      const at = queue.shift() as number
      for (const edge of inc.edgesOfFace.get(inc.faces[at] as never) ?? []) {
        for (const other of inc.facesOfEdge.get(edge as never) ?? []) {
          const oi = indexOfFace(other as OccShape)
          if (oi < 0 || hops[oi] !== Number.POSITIVE_INFINITY) continue
          hops[oi] = hops[at] + 1
          queue.push(oi)
        }
      }
    }
  }

  const faceUuidOf = (face: OccShape): string | null => {
    const at = indexOfFace(face)
    return at < 0 ? null : part.face_uuids?.[at] ?? null
  }
  const edgeUuidOf = (edge: OccShape): string | null => {
    const edges = canonicalEdges(oc, scope, shape)
    const at = edges.findIndex((e) => (e as unknown as OccSubShape).IsSame(edge))
    return at < 0 ? null : part.edge_uuids?.[at] ?? null
  }

  const pending: PendingTarget[] = []
  field.targets.forEach((query, slot) => {
    const face = resolveFacesByQuery(oc, scope, table, part, faceIndex, [query]).get(query) ?? null
    if (face !== null) {
      const frame = cylinderFrame(oc, scope, face)
      if (frame === null) {
        throw new Error(`rip target ${slot + 1} is not a bend face; pick the bend face`)
      }
      const uuid = faceUuidOf(face)
      const flange = Math.abs(frame.v1 - frame.v0)
      checkGap(field.gap, tolerance, flange, slot)
      const tools = bendTools(oc, scope, frame, field.gap, thickness, uuid ?? `t${slot}`)
      // The target may be the outer skin, whose radius is already the inner
      // radius plus the thickness; decision 15's relief diameter is R + t, so
      // the convex case must not add the thickness a second time.
      const size = frame.convex ? frame.radius : frame.radius + thickness
      const corner: Relief = field.relief === 'square'
        ? { kind: 'square', w: size }
        : { kind: 'round', d: size }
      pending.push({ kind: 'bend', uuid, flangeWidth: flange, corner, tools })
      return
    }
    const edges = resolveEdgesByQuery(oc, scope, table, part, edgeIndexFor(part), [query], null)
      .get(query) ?? []
    if (edges.length === 0) {
      throw new Error(`rip target ${slot + 1} names no edge or bend face`)
    }
    const edge = edges[0]
    const ownFaces = (inc.facesOfEdge.get(edge as never) ?? []) as OccShape[]
    // An edge along a bend is the panel-bend seam of a closed loop. Ripping it
    // leaves the bend attached to one panel only, a bend with a free far end
    // that the walk has no tree node for yet; the bend face itself is the
    // target that opens the same loop today.
    if (ownFaces.some((face) => isBendSurface(oc, scope, face))) {
      throw new Error(
        `rip target ${slot + 1} runs along a bend; edge rips arrive with edge flanges, ` +
        'so pick the bend face',
      )
    }
    const uuid = edgeUuidOf(edge)
    const flange = edgeLength(edgeEnds(oc, scope, edge))
    checkGap(field.gap, tolerance, flange, slot)
    const tools = edgeTools(
      oc, scope, inc, edge, ownFaces, hops, indexOfFace,
      field.gap, thickness, field.relief, uuid ?? `t${slot}`,
    )
    pending.push({ kind: 'edge', uuid, flangeWidth: flange, corner: cornerOf(tools, field.relief), tools })
  })

  // Mint every wall and relief UUID from its construction path, then collect the
  // ones each target owns so the seed can name the rip after the cut.
  const toolFaceNames = new SubShapeMap<string>()
  const toolFaceAncestry: Record<string, string[]> = {}
  const targets: RipCutTarget[] = pending.map((target) => ({
    kind: target.kind,
    uuid: target.uuid,
    wallUuids: [],
    reliefUuids: [],
    corner: target.corner,
    flangeWidth: target.flangeWidth,
  }))
  pending.forEach((target, t) => {
    for (const tool of target.tools) {
      for (const entry of tool.faceRoles) {
        const uuid = mintFaceUuid(sheetFacePath(startId, entry.role, entry.key))
        toolFaceNames.set(entry.face as never, uuid)
        toolFaceAncestry[uuid] = []
        const into = entry.role === 'rip_wall' ? targets[t].wallUuids : targets[t].reliefUuids
        if (!into.includes(uuid)) into.push(uuid)
      }
    }
  })

  if (pending.length === 0) {
    return { shape: null, produced: emptyNames(), targets, tolerance }
  }

  const targetNames = readPartNames(oc, scope, shape, part)
  const result = booleanWithDiffMany(
    oc, scope, shape, pending.flatMap((target) => target.tools.map((tool) => tool.shape)),
    'cut', { unifyFaces: true },
  )
  const produced = transferBooleanNames(oc, scope, {
    partShape: result.shape,
    faceOrigin: result.faceOrigin,
    targetFaceNames: targetNames.faceNames,
    targetFaceAncestry: targetNames.faceAncestry,
    targetCapAncestry: targetNames.capAncestry,
    targetFaceOwner: targetNames.faceOwner,
    targetEdgeOwner: targetNames.edgeOwner,
    toolFaceNames,
    toolFaceAncestry,
    toolCreatedBy: startId,
    toolUuidScope: null,
  })
  return { shape: result.shape, produced, targets, tolerance }
}

export type { ShapeNames }
