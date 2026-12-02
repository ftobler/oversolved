/**
 * Bent-strip fixture geometry: one closed cross-section swept along Z.
 *
 * The centerline is a polyline of virtual sharp vertices with a fillet radius at
 * each interior corner. Offsetting it by +t/2 and -t/2 gives the two skins
 * exactly (a line offsets to a parallel line, a fillet arc to a concentric arc),
 * so a bend's inner radius is `Rc - t/2` and its outer radius `Rc + t/2`. The
 * same builder covers the plate, the Ls, the U, the Z, the hem and any other
 * profile, which is why one corpus authoring routine serves them all.
 */

import type { DisposeScope } from '../../occ/disposeScope'
import type { OccModule, OccShape } from '../../occ/occTypes'
import { canonicalEdges, canonicalFaces } from '../../occ/partNames'
import { faceArea, faceCentroid } from '../../occ/primitives'
import {
  makeArcEdge,
  makeBoxAt,
  makeCylinder,
  makeCone,
  makeFaceFromWire,
  makeLineEdge,
  makePrism,
  makeWire,
} from '../../occ/primitives'
import { noProgress } from '../../occ/defaultArgs'

export type P2 = [number, number]
export type P3 = [number, number, number]

interface LinePiece {
  kind: 'line'
  a: P2
  b: P2
}

interface ArcPiece {
  kind: 'arc'
  c: P2
  r: number
  a0: number
  a1: number
  ccw: boolean
}

export type Piece = LinePiece | ArcPiece

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]]
const dot = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1]
const cross = (a: P2, b: P2): number => a[0] * b[1] - a[1] * b[0]
const unit = (a: P2): P2 => {
  const l = Math.hypot(a[0], a[1]) || 1
  return [a[0] / l, a[1] / l]
}
const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]]
const mul = (a: P2, s: number): P2 => [a[0] * s, a[1] * s]
const left = (d: P2): P2 => [-d[1], d[0]]

/**
 * The tangent path of a polyline with fillets. `vertices` are the virtual sharp
 * corners; `radii[i]` is the fillet radius at vertex i (0 at the ends).
 */
export function filletPath(vertices: P2[], radii: number[]): Piece[] {
  const pieces: Piece[] = []
  const dirs: P2[] = []
  for (let i = 1; i < vertices.length; i++) dirs.push(unit(sub(vertices[i], vertices[i - 1])))
  let cursor: P2 = vertices[0]
  for (let i = 0; i < dirs.length; i++) {
    const end = vertices[i + 1]
    const r = radii[i + 1] ?? 0
    if (i + 1 === dirs.length || r <= 0) {
      pieces.push({ kind: 'line', a: cursor, b: end })
      cursor = end
      continue
    }
    const turn = Math.atan2(cross(dirs[i], dirs[i + 1]), dot(dirs[i], dirs[i + 1]))
    if (Math.abs(turn) < 1e-9) {
      pieces.push({ kind: 'line', a: cursor, b: end })
      cursor = end
      continue
    }
    if (Math.abs(Math.abs(turn) - Math.PI) < 1e-9) {
      // A 180 degree hem has no finite virtual corner: the arc starts at the
      // vertex, turns around the perpendicular through the center, and returns
      // on the parallel line 2r away.
      const center = add(end, mul(left(dirs[i]), Math.sign(turn) * r))
      const finish = add(center, mul(left(dirs[i]), Math.sign(turn) * r))
      pieces.push({ kind: 'line', a: cursor, b: end })
      const a0 = Math.atan2(end[1] - center[1], end[0] - center[0])
      const a1 = Math.atan2(finish[1] - center[1], finish[0] - center[0])
      pieces.push({ kind: 'arc', c: center, r, a0, a1, ccw: turn > 0 })
      cursor = finish
      continue
    }
    const tangent = r * Math.tan(Math.abs(turn) / 2)
    const start = sub(end, mul(dirs[i], tangent))
    const finish = add(end, mul(dirs[i + 1], tangent))
    pieces.push({ kind: 'line', a: cursor, b: start })
    const center = add(start, mul(left(dirs[i]), Math.sign(turn) * r))
    const a0 = Math.atan2(start[1] - center[1], start[0] - center[0])
    const a1 = Math.atan2(finish[1] - center[1], finish[0] - center[0])
    pieces.push({ kind: 'arc', c: center, r, a0, a1, ccw: turn > 0 })
    cursor = finish
  }
  return pieces
}

/** Offset one path side by `d` (positive is the left normal). */
export function offsetSide(pieces: Piece[], d: number): Piece[] {
  return pieces.map((p) => {
    if (p.kind === 'line') {
      const dir = unit(sub(p.b, p.a))
      const n = mul(left(dir), d)
      return { kind: 'line', a: add(p.a, n), b: add(p.b, n) } as Piece
    }
    // The left normal points at the center of a left (ccw) turn, so the left
    // offset is the inner skin there; a right turn's center is on the right.
    const radius = p.ccw ? p.r - d : p.r + d
    return { ...p, r: radius } as Piece
  })
}

function arcEdge(oc: OccModule, scope: DisposeScope, piece: ArcPiece): OccShape {
  const n: P3 = [0, 0, 1]
  const x: P3 = [1, 0, 0]
  const center: P3 = [piece.c[0], piece.c[1], 0]
  if (piece.r <= 1e-9) throw new Error('sheet fixture: an offset arc collapsed to zero radius')
  const a0 = piece.a0
  const a1 = piece.a1
  const tau = 2 * Math.PI
  const span = piece.ccw ? (a1 - a0 + tau) % tau : (a0 - a1 + tau) % tau
  // The wire only needs the arc's geometric set and endpoints; a clockwise
  // traversal is the same arc built from its lower angle.
  const lo = piece.ccw ? a0 : a1
  return makeArcEdge(oc, scope, center, n, x, piece.r, lo, lo + span)
}

function pieceEdge(oc: OccModule, scope: DisposeScope, piece: Piece): OccShape {
  if (piece.kind === 'line') {
    return makeLineEdge(oc, scope, [piece.a[0], piece.a[1], 0], [piece.b[0], piece.b[1], 0])
  }
  return arcEdge(oc, scope, piece)
}

/** The closed profile boundary: side A forward, the end cap, side B backward,
 *  the start cap. Shared by the OCC builder and the part-document fixture. */
export function boundaryPieces(pieces: Piece[], t: number): Piece[] {
  const leftPieces = offsetSide(pieces, t / 2)
  const rightPieces = offsetSide(pieces, -t / 2)
  const out: Piece[] = [...leftPieces]
  const leftEnd = leftPieces[leftPieces.length - 1]
  const rightEnd = rightPieces[rightPieces.length - 1]
  const leftEndPoint = leftEnd.kind === 'line' ? leftEnd.b : arcPoint(leftEnd)
  const rightEndPoint = rightEnd.kind === 'line' ? rightEnd.b : arcPoint(rightEnd)
  out.push({ kind: 'line', a: leftEndPoint, b: rightEndPoint })
  for (let i = rightPieces.length - 1; i >= 0; i--) {
    const p = rightPieces[i]
    out.push(p.kind === 'line'
      ? { kind: 'line', a: p.b, b: p.a }
      : { ...p, a0: p.a1, a1: p.a0, ccw: !p.ccw })
  }
  const leftStart = leftPieces[0]
  const rightStart = rightPieces[0]
  const leftStartPoint = leftStart.kind === 'line' ? leftStart.a : arcPointStart(leftStart)
  const rightStartPoint = rightStart.kind === 'line' ? rightStart.a : arcPointStart(rightStart)
  out.push({ kind: 'line', a: rightStartPoint, b: leftStartPoint })
  return out
}

/**
 * The closed profile: side A forward, the end cap, side B backward, the start
 * cap. `leftOffset` is +t/2 and `rightOffset` -t/2.
 */
export function stripProfile(
  oc: OccModule,
  scope: DisposeScope,
  pieces: Piece[],
  t: number,
): OccShape {
  const boundary = boundaryPieces(pieces, t)
  const edges: OccShape[] = []
  for (const p of boundary) edges.push(pieceEdge(oc, scope, p))
  const wire = makeWire(oc, scope, edges, { requireClosed: true })
  return makeFaceFromWire(oc, scope, wire)
}

function arcPoint(a: ArcPiece): P2 {
  return [a.c[0] + a.r * Math.cos(a.a1), a.c[1] + a.r * Math.sin(a.a1)]
}

function arcPointStart(a: ArcPiece): P2 {
  return [a.c[0] + a.r * Math.cos(a.a0), a.c[1] + a.r * Math.sin(a.a0)]
}

/** Sweep a planar face along +Z by `width`. */
export function extrude(oc: OccModule, scope: DisposeScope, face: OccShape, width: number): OccShape {
  return makePrism(oc, scope, face, [0, 0, 1], width)
}

/** Cut `tools` out of `target` with one boolean. */
export function cut(oc: OccModule, scope: DisposeScope, target: OccShape, tools: OccShape[]): OccShape {
  const op = scope.track(new oc.BRepAlgoAPI_Cut_1())
  const args = scope.track(new oc.TopTools_ListOfShape_1())
  args.Append_1(target)
  const list = scope.track(new oc.TopTools_ListOfShape_1())
  for (const tool of tools) list.Append_1(tool)
  op.SetArguments(args)
  op.SetTools(list)
  op.Build(noProgress(oc))
  if (!op.IsDone()) throw new Error('sheet fixture: the boolean cut did not complete')
  return op.Shape()
}

/** Fuse `tools` into `target` with one boolean. */
export function fuse(oc: OccModule, scope: DisposeScope, target: OccShape, tools: OccShape[]): OccShape {
  const op = scope.track(new oc.BRepAlgoAPI_Fuse_1())
  const args = scope.track(new oc.TopTools_ListOfShape_1())
  args.Append_1(target)
  const list = scope.track(new oc.TopTools_ListOfShape_1())
  for (const tool of tools) list.Append_1(tool)
  op.SetArguments(args)
  op.SetTools(list)
  op.Build(noProgress(oc))
  if (!op.IsDone()) throw new Error('sheet fixture: the boolean fuse did not complete')
  return op.Shape()
}

/** A through-hole cutter: a cylinder along `axis` long enough to cross. */
export function bore(
  oc: OccModule,
  scope: DisposeScope,
  center: P3,
  axis: P3,
  radius: number,
  length = 20,
): OccShape {
  return makeCylinder(oc, scope, center, axis, radius, length)
}

export function coneCutter(
  oc: OccModule,
  scope: DisposeScope,
  center: P3,
  axis: P3,
  r1: number,
  r2: number,
  length: number,
): OccShape {
  return makeCone(oc, scope, center, axis, r1, r2, length)
}

/** Synthetic construction names for a raw fixture body: one per canonical face
 *  and edge, so the recognizer and the role tables have identity to carry. */
export function syntheticNames(oc: OccModule, scope: DisposeScope, shape: OccShape): {
  face_uuids: (string | null)[]
  edge_uuids: (string | null)[]
  face_ancestry: Record<string, string[]>
} {
  const faces = canonicalFaces(oc, scope, shape)
  const edges = canonicalEdges(oc, scope, shape)
  return {
    face_uuids: faces.map((_, i) => `u_fixture_${i}`),
    edge_uuids: edges.map((_, i) => `e_fixture_${i}`),
    face_ancestry: {},
  }
}

/** A sphere primitive at `centre`. */
export function makeSphereAt(oc: OccModule, scope: DisposeScope, centre: P3, radius: number): OccShape {
  return scope.track(new oc.BRepPrimAPI_MakeSphere_5(
    scope.track(new oc.gp_Pnt_3(centre[0], centre[1], centre[2])),
    radius,
  )).Shape()
}

/** Intersect `target` with `tool` with one boolean. */
export function common(oc: OccModule, scope: DisposeScope, target: OccShape, tool: OccShape): OccShape {
  const op = scope.track(new oc.BRepAlgoAPI_Common_1())
  const args = scope.track(new oc.TopTools_ListOfShape_1())
  args.Append_1(target)
  const list = scope.track(new oc.TopTools_ListOfShape_1())
  list.Append_1(tool)
  op.SetArguments(args)
  op.SetTools(list)
  op.Build(noProgress(oc))
  if (!op.IsDone()) throw new Error('sheet fixture: the boolean common did not complete')
  return op.Shape()
}

/** Merge same-domain faces after a boolean that leaves a coincident seam. */
export function unify(oc: OccModule, scope: DisposeScope, shape: OccShape): OccShape {
  const up = scope.track(new oc.ShapeUpgrade_UnifySameDomain_2(shape, true, true, true))
  up.Build()
  return up.Shape()
}

/** A 180 degree hem as a base, a lip and a half-annulus between them. The half
 *  annulus avoids the folded-prism failure in this OCCT build. */
export function hemSolid(
  oc: OccModule,
  scope: DisposeScope,
  rc: number,
  t: number,
  width: number,
  baseLen: number,
  lipLen: number,
): OccShape {
  const inner = rc - t / 2
  const outer = rc + t / 2
  const base = makeBoxAt(oc, scope, [0, -t / 2, 0], baseLen, t, width)
  const lipStart = baseLen - lipLen
  const lip = makeBoxAt(oc, scope, [lipStart, 2 * rc - t / 2, 0], lipLen, t, width)
  const tubeOuter = makeCylinder(oc, scope, [baseLen, rc, 0], [0, 0, 1], outer, width)
  const tubeInner = makeCylinder(oc, scope, [baseLen, rc, 0], [0, 0, 1], inner, width)
  const tube = cut(oc, scope, tubeOuter, [tubeInner])
  const half = makeBoxAt(oc, scope, [baseLen, -20, 0], 50, 100, width)
  const halfTube = common(oc, scope, tube, half)
  return unify(oc, scope, fuse(oc, scope, fuse(oc, scope, base, [lip]), [halfTube]))
}

/** A closed ring face from two explicit boundaries (outer, inner). */
export function ringFaceFromBoundaries(
  oc: OccModule,
  scope: DisposeScope,
  outer: Piece[],
  inner: Piece[],
): OccShape {
  const outerWire = makeWire(oc, scope, outer.map((p) => pieceEdge(oc, scope, p)), { requireClosed: true })
  const innerWire = makeWire(oc, scope, inner.map((p) => pieceEdge(oc, scope, p)), { requireClosed: true })
  return makeFaceFromWire(oc, scope, outerWire, [innerWire])
}

/** A closed ring face: the outer offset boundary with the inner offset as a
 *  hole. Used by the closed-box and box-with-gaps fixtures. */
export function ringFace(oc: OccModule, scope: DisposeScope, pieces: Piece[], t: number): OccShape {
  const outer = offsetSide(pieces, -t / 2)
  const inner = offsetSide(pieces, t / 2)
  const outerWire = makeWire(oc, scope, outer.map((p) => pieceEdge(oc, scope, p)), { requireClosed: true })
  const innerWire = makeWire(oc, scope, inner.map((p) => pieceEdge(oc, scope, p)), { requireClosed: true })
  return makeFaceFromWire(oc, scope, outerWire, [innerWire])
}

/** A box bent up on four sides: a tray with a base bend on each of the four
 *  bottom edges and a vertical bend at each corner, so the four corner patches
 *  are real doubly curved blends and the bend graph closes four loops. The
 *  outer corners are filleted at `r + t` and the inner ones at `r`, the exact
 *  sheet metal corner. */
export function traySolid(
  oc: OccModule,
  scope: DisposeScope,
  side = 40,
  height = 30,
  t = 2,
  r = 3,
): OccShape {
  const outer = makeBoxAt(oc, scope, [0, 0, 0], side, side, height)
  // The cavity starts one thickness up and is open at the top, so the walls
  // run the full height and the base is one thickness.
  const inner = makeBoxAt(oc, scope, [t, t, t], side - 2 * t, side - 2 * t, height - t)
  const shape = cut(oc, scope, outer, [inner])
  const maker = scope.track(
    new oc.BRepFilletAPI_MakeFillet(shape, oc.ChFi3d_FilletShape.ChFi3d_Rational),
  )
  for (const edge of canonicalEdges(oc, scope, shape)) {
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge))
    const a = scope.track(adaptor.Value(adaptor.FirstParameter()))
    const b = scope.track(adaptor.Value(adaptor.LastParameter()))
    const pa: P3 = [a.X(), a.Y(), a.Z()]
    const pb: P3 = [b.X(), b.Y(), b.Z()]
    const vertical = Math.abs(pa[0] - pb[0]) < 1e-6 && Math.abs(pa[1] - pb[1]) < 1e-6
    const outerBottom = Math.abs(pa[2]) < 1e-6 && Math.abs(pb[2]) < 1e-6
    const innerBottom = Math.abs(pa[2] - t) < 1e-6 && Math.abs(pb[2] - t) < 1e-6
    if (!vertical && !outerBottom && !innerBottom) continue
    const outerSide = vertical
      ? Math.abs(pa[0]) < 1e-6 || Math.abs(pa[0] - side) < 1e-6
      : outerBottom
    maker.Add_2(outerSide ? r + t : r, edge)
  }
  maker.Build(noProgress(oc))
  if (!maker.IsDone()) throw new Error('sheet fixture: the tray fillet did not complete')
  return maker.Shape()
}

/** Fillet one edge with the bound BRepFilletAPI_MakeFillet. */
export function filletEdge(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  edge: OccShape,
  radius: number,
): OccShape {
  const maker = scope.track(new oc.BRepFilletAPI_MakeFillet(shape, oc.ChFi3d_FilletShape.ChFi3d_Rational))
  maker.Add_2(radius, edge)
  maker.Build(noProgress(oc))
  if (!maker.IsDone()) throw new Error('sheet fixture: the fillet did not complete')
  return maker.Shape()
}

/** Chamfer one edge with the bound BRepFilletAPI_MakeChamfer. */
export function chamferEdge(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  edge: OccShape,
  distance: number,
): OccShape {
  const maker = scope.track(new oc.BRepFilletAPI_MakeChamfer(shape))
  maker.Add_2(distance, edge)
  maker.Build(noProgress(oc))
  if (!maker.IsDone()) throw new Error('sheet fixture: the chamfer did not complete')
  return maker.Shape()
}

/** The canonical face nearest `point`, optionally restricted to planes. */
export function faceNear(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  point: P3,
  planeOnly = true,
): number {
  const faces = canonicalFaces(oc, scope, shape)
  let best = -1
  let bestD = Number.POSITIVE_INFINITY
  faces.forEach((face, i) => {
    if (planeOnly) {
      const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
      if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Plane.value) return
    }
    const c = faceCentroid(oc, scope, face)
    const d = Math.hypot(c[0] - point[0], c[1] - point[1], c[2] - point[2])
    if (d < bestD) {
      bestD = d
      best = i
    }
  })
  return best
}

/** The canonical edge nearest `point`, optionally restricted to line edges. */
export function edgeNear(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  point: P3,
  lineOnly = false,
): OccShape {
  const edges = canonicalEdges(oc, scope, shape)
  let best: OccShape | null = null
  let bestD = Number.POSITIVE_INFINITY
  const vertex = scope.track(new oc.BRepBuilderAPI_MakeVertex(
    scope.track(new oc.gp_Pnt_3(point[0], point[1], point[2])),
  )).Vertex()
  for (const edge of edges) {
    if (lineOnly) {
      const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge))
      if (adaptor.GetType().value !== oc.GeomAbs_CurveType.GeomAbs_Line.value) continue
    }
    const extrema = scope.track(new oc.BRepExtrema_DistShapeShape_3(
      vertex,
      edge,
      1e-7,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
      noProgress(oc),
    ))
    if (!extrema.IsDone()) continue
    if (extrema.Value() < bestD) {
      bestD = extrema.Value()
      best = edge
    }
  }
  if (best === null) throw new Error('sheet fixture: no edge near the requested point')
  return best
}

/** The canonical index of the outer skin face of the largest panel pair: the
 *  fixed face a shop would pick. A bend's outer skin is the shorter face of a
 *  parallel pair (the outer radius consumes more), so the pair is chosen by
 *  total area and the smaller member is the outer. */
export function fixedFaceOf(oc: OccModule, scope: DisposeScope, shape: OccShape, kind: 'plane' | 'cylinder' | 'cone'): number {
  if (kind === 'plane') return fixedFaceIndex(oc, scope, shape)
  const faces = canonicalFaces(oc, scope, shape)
  let best = -1
  let bestArea = -1
  faces.forEach((face, i) => {
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
    const t = adaptor.GetType().value
    const want = kind === 'cylinder'
      ? oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value
      : oc.GeomAbs_SurfaceType.GeomAbs_Cone.value
    if (t !== want) return
    const area = faceArea(oc, scope, face)
    if (area > bestArea) {
      bestArea = area
      best = i
    }
  })
  return best
}

export function fixedFaceIndex(oc: OccModule, scope: DisposeScope, shape: OccShape): number {
  const faces = canonicalFaces(oc, scope, shape)
  const plains: { index: number; c: P3; n: P3; area: number }[] = []
  faces.forEach((face, index) => {
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
    if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Plane.value) return
    const c = faceCentroid(oc, scope, face)
    const plane = scope.track(adaptor.Plane())
    const ax = scope.track(plane.Position())
    const n = scope.track(ax.Direction())
    const normal: P3 = [n.X(), n.Y(), n.Z()]
    n.delete()
    plains.push({ index, c, n: normal, area: faceArea(oc, scope, face) })
  })
  if (plains.length === 0) return -1
  let t = Number.POSITIVE_INFINITY
  for (let i = 0; i < plains.length; i++) {
    for (let j = i + 1; j < plains.length; j++) {
      if (dotP(plains[i].n, plains[j].n) > -0.999) continue
      const gap = dotP(subP(plains[j].c, plains[i].c), plains[i].n)
      if (gap < -1e-9) t = Math.min(t, -gap)
    }
  }
  let best: { a: number; b: number; total: number } | null = null
  for (let i = 0; i < plains.length; i++) {
    for (let j = i + 1; j < plains.length; j++) {
      if (dotP(plains[i].n, plains[j].n) > -0.999) continue
      const gap = dotP(subP(plains[j].c, plains[i].c), plains[i].n)
      if (Math.abs(gap + t) > 1e-6) continue
      const total = plains[i].area + plains[j].area
      if (best === null || total > best.total) best = { a: i, b: j, total }
    }
  }
  if (best === null) return plains[0].index
  const a = plains[best.a]
  const b = plains[best.b]
  return a.area <= b.area ? a.index : b.index
}

const subP = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dotP = (a: P3, b: P3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
