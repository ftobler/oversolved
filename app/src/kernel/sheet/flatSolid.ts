/**
 * The flat 3D body (spine, K7): the model's pieces as separate prisms, fused
 * without a face merge so every flat face still stands for one folded face.
 *
 * Identity is by construction, never by geometry. A panel piece's top and bottom
 * caps take the panel's A and B skin UUIDs from the role tables; a side face
 * takes the folded side face adjacent to the outline curve that produced it
 * (the folded body's edge incidence supplies that neighbour). A bend strip's
 * short ends come from the flat pattern's own outline runs, so their side faces
 * are named the same way. The fuse history maps every result face back to the
 * input face it came from, which is what keeps the array aligned with the flat
 * solid's canonical face order.
 *
 * This module is OCC-side only. It never reads `sheet_view` and never writes the
 * body store.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { OccPrismBuilder } from '../occ/occTypes'
import {
  makeArcEdge,
  makeBSplineChainEdge,
  makeFaceFromWire,
  makeLineEdge,
  makeWire,
  faceCentroid,
  faceNormal,
  faceSurfaceType,
  edgeToGeom,
} from '../occ/primitives'
import { siblingKeys } from '../constructionName'
import { buildIncidence } from '../occ/incidence'
import { booleanWithHistoryMany, splitWithHistory } from '../occ/booleans'
import { canonicalFaces, canonicalEdges } from '../occ/partNames'
import { SubShapeMap, SubShapeIndexMap } from '../occ/subshapeIdentity'
import { drainList } from '../occ/disposeScope'
import { volumeForMeasure } from '../occ/volume'
import { isKernelTrap } from '../errors'
import type { RecognizedSheetState } from './sheetState'
import type { FlatCurve, FlatLoop, Vec2, Vec3 } from './sheetTypes'

export interface FlatSolidInput {
  sheet: RecognizedSheetState
  // The folded body. Read only for edge-to-side-face incidence, never for a
  // geometric match against the flat pieces.
  foldedShape: OccShape
}

export interface FlatSolid {
  // Owned by the caller's scope, valid until it is disposed: the pieces, the
  // fused body and the split form imprints all ride that scope.
  shape: OccShape
  // Canonical flat-face index -> the folded face UUID it stands for, '' when the
  // construction named none (an internal side face a fuse removed, or a tangent
  // edge shared by two A skins).
  faceSource: string[]
  // Parallel to `faceSource`: a symbolic role path for each face built from its
  // piece and source curve, never a canonical index. It names a face whose
  // source is empty or already carried by another split piece of the same
  // folded face.
  facePath: string[]
  // Canonical flat-edge index -> the folded edge UUID it stands for, '' when
  // its adjacent folded faces do not pair to a single folded edge (an imprint
  // edge, or an ambiguous pair).
  edgeSource: string[]
}

/** A 2D curve in the flat frame, with the folded edge UUID behind it. */
interface PieceCurve {
  curve: FlatCurve
  // The folded side face adjacent to this curve's source edge, or ''. A tangent
  // edge (both neighbours are skins) and a zone line carry no side face.
  sideUuid: string
  // The stable symbolic role of the side face this curve extrudes.
  sidePath: string
}

interface PieceLoop {
  curves: PieceCurve[]
  hole: boolean
}

interface Piece {
  shape: OccShape
  // Faces of this piece and the folded UUID each stands for. SubShapeMap is
  // keyed by topological identity, so the fuse history can read it.
  uuidOf: SubShapeMap<string>
  // Faces of this piece and their symbolic role paths.
  pathOf: SubShapeMap<string>
}

const TOL = 1e-6

function near2(a: Vec2, b: Vec2): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOL
}

function startOf(curve: FlatCurve): Vec2 {
  if (curve.kind === 'line') return curve.a
  if (curve.kind === 'arc') {
    return [
      curve.centre[0] + curve.radius * Math.cos(curve.start_angle),
      curve.centre[1] + curve.radius * Math.sin(curve.start_angle),
    ]
  }
  return curve.poles[0]
}

function endOf(curve: FlatCurve): Vec2 {
  if (curve.kind === 'line') return curve.b
  if (curve.kind === 'arc') {
    return [
      curve.centre[0] + curve.radius * Math.cos(curve.end_angle),
      curve.centre[1] + curve.radius * Math.sin(curve.end_angle),
    ]
  }
  return curve.poles[curve.poles.length - 1]
}

/** A loop flattened to a polygon for containment only. Identity never comes
 *  from this: it decides which loops are holes of which outer loop. */
function loopPolygon(loop: FlatLoop): Vec2[] {
  const points: Vec2[] = []
  for (const curve of loop) {
    if (curve.kind === 'line') {
      points.push(curve.a)
    } else if (curve.kind === 'arc') {
      const steps = Math.max(8, Math.ceil(Math.abs(curve.end_angle - curve.start_angle) / (Math.PI / 16)))
      for (let i = 0; i < steps; i++) {
        const angle = curve.start_angle + (curve.end_angle - curve.start_angle) * (i / steps)
        points.push([curve.centre[0] + curve.radius * Math.cos(angle), curve.centre[1] + curve.radius * Math.sin(angle)])
      }
    } else {
      for (const pole of curve.poles) points.push(pole)
    }
  }
  return points
}

function pointInPolygon(point: Vec2, polygon: readonly Vec2[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]
    const b = polygon[j]
    if ((a[1] > point[1]) !== (b[1] > point[1])
      && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside
    }
  }
  return inside
}

/**
 * Group a panel's flat loops into regions: an outermost loop plus the loops
 * directly inside it. A panel whose A skin the recognizer merged from several
 * coplanar faces carries one outer loop per face and they tile the panel, so
 * each becomes its own piece rather than a hole of its neighbour. A form's
 * boundary loop is filled, not carried: the flat pattern marks the form as
 * absent, and `imprintForms` puts its footprint back as edges.
 */
function panelRegions(loops: readonly FlatLoop[], isFormLoop: (loop: FlatLoop) => boolean): PieceLoop[][] {
  const usable = loops.filter((loop) => !isFormLoop(loop))
  const polygons = usable.map(loopPolygon)
  const depth = usable.map((_loop, i) => {
    const probe = polygons[i][0]
    if (probe === undefined) return 0
    let count = 0
    for (let j = 0; j < usable.length; j++) {
      if (j !== i && pointInPolygon(probe, polygons[j])) count++
    }
    return count
  })
  const regions: PieceLoop[][] = []
  const regionOf = new Map<number, number>()
  usable.forEach((loop, i) => {
    if (depth[i] % 2 !== 0) return
    regionOf.set(i, regions.length)
    regions.push([{ curves: loop.map((curve) => ({ curve, sideUuid: '', sidePath: '' })), hole: false }])
  })
  usable.forEach((loop, i) => {
    if (depth[i] % 2 === 0) return
    // The smallest enclosing loop owns the hole.
    let owner = -1
    let ownerDepth = Infinity
    for (let j = 0; j < usable.length; j++) {
      if (j === i) continue
      if (!pointInPolygon(polygons[i][0], polygons[j])) continue
      if (depth[j] >= ownerDepth) continue
      owner = j
      ownerDepth = depth[j]
    }
    const region = regionOf.get(owner)
    if (region !== undefined) {
      regions[region].push({ curves: loop.map((curve) => ({ curve, sideUuid: '', sidePath: '' })), hole: true })
    }
  })
  return regions
}

/** The source edges of a loop, or null when any curve has no source. */
function loopSourceEdges(loop: FlatLoop): string[] | null {
  const out: string[] = []
  for (const curve of loop) {
    if (curve.source_edge === null) return null
    out.push(curve.source_edge)
  }
  return out
}

/** Which face UUID each panel and bend piece stands for, read from the role
 *  tables (K5): the first A-skin row of the element is its top face, the first
 *  B-skin row its bottom. */
function elementSkins(sheet: RecognizedSheetState): {
  panel: { a: string; b: string }[]
  bend: { a: string; b: string }[]
} {
  const panel = sheet.model.panels.map(() => ({ a: '', b: '' }))
  const bend = sheet.model.bends.map(() => ({ a: '', b: '' }))
  for (const row of sheet.roles.face_roles) {
    if (row.face === null) continue
    if (row.panel !== null && row.panel >= 0 && row.panel < panel.length) {
      if (row.role === 'a_skin' && panel[row.panel].a === '') panel[row.panel].a = row.face
      if (row.role === 'b_skin' && panel[row.panel].b === '') panel[row.panel].b = row.face
    }
    if (row.bend !== null && row.bend >= 0 && row.bend < bend.length) {
      if (row.role === 'a_skin' && bend[row.bend].a === '') bend[row.bend].a = row.face
      if (row.role === 'b_skin' && bend[row.bend].b === '') bend[row.bend].b = row.face
    }
  }
  return { panel, bend }
}

/**
 * The folded side face adjacent to each outline edge. `outline_a` and `hole_a`
 * edges sit between a skin and a wall; a tangent edge sits between two skins and
 * therefore names no side. This is topological incidence on the folded body, not
 * a geometric match: the flat side face is the prism of that very edge.
 */
function sideFaceByEdge(
  oc: OccModule,
  scope: DisposeScope,
  sheet: RecognizedSheetState,
  foldedShape: OccShape,
): Map<string, string> {
  const out = new Map<string, string>()
  const roleByFace = new Map<string, string>()
  for (const row of sheet.roles.face_roles) {
    if (row.face !== null) roleByFace.set(row.face, row.role)
  }
  const faceUuids = sheet.face_uuids
  const edgeUuids = sheet.edge_uuids
  if (faceUuids.length === 0 || edgeUuids.length === 0) return out
  const incidence = buildIncidence(oc, scope, foldedShape)
  const faces = canonicalFaces(oc, scope, foldedShape)
  const edges = canonicalEdges(oc, scope, foldedShape)
  const faceIndex = new SubShapeMap<number>()
  faces.forEach((face, index) => faceIndex.set(face as OccSubShape, index))
  edges.forEach((edge, index) => {
    const uuid = edgeUuids[index] ?? null
    if (uuid === null) return
    const adjacent: number[] = []
    for (const face of incidence.facesOfEdge.get(edge as OccSubShape) ?? []) {
      const at = faceIndex.get(face as OccSubShape)
      if (at !== undefined && !adjacent.includes(at)) adjacent.push(at)
    }
    if (adjacent.length < 1) return
    const skins = adjacent.filter((at) => {
      const role = roleByFace.get(faceUuids[at] ?? '')
      return role === 'a_skin' || role === 'b_skin'
    })
    const walls = adjacent.filter((at) => !skins.includes(at))
    // One wall and at least one skin is an outline edge. Two walls is a
    // thickness edge; two skins is a tangent edge, and neither has a flat side
    // face to name.
    if (walls.length !== 1 || skins.length === 0) return
    const uuidOfWall = faceUuids[walls[0]] ?? null
    if (uuidOfWall !== null) out.set(uuid, uuidOfWall)
  })
  return out
}

/** A stable symbolic key for one folded element: its construction UUID, else
 *  the first UUID of its face set, never its position in the model. */
function elementKey(primary: string | null, faces: readonly (string | null)[][]): string {
  if (primary !== null && primary !== '') return primary
  for (const list of faces) {
    const found = list.find((uuid): uuid is string => uuid !== null && uuid !== '')
    if (found !== undefined) return found
  }
  return 'unnamed'
}

/** The symbolic key of one flat curve for a face path: its folded source edge
 *  when it has one, else a description of the curve's own geometry. */
function curveKey(curve: FlatCurve): string {
  if (curve.source_edge !== null) return `edge:${curve.source_edge}`
  if (curve.kind === 'line') {
    return `line:${curve.a[0]},${curve.a[1]}-${curve.b[0]},${curve.b[1]}`
  }
  if (curve.kind === 'arc') {
    return `arc:${curve.centre[0]},${curve.centre[1]}:${curve.radius}:${curve.start_angle}-${curve.end_angle}`
  }
  const first = curve.poles[0]
  const last = curve.poles[curve.poles.length - 1]
  return `spline:${first?.[0]},${first?.[1]}-${last?.[0]},${last?.[1]}`
}

/** A panel region's stable path component: its outer loop's source edges. */
function regionKey(region: readonly PieceLoop[]): string {
  const outer = region.find((loop) => !loop.hole)
  if (outer === undefined || outer.curves.length === 0) return 'region'
  return outer.curves.map((entry) => curveKey(entry.curve)).join('+')
}

function facePairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`
}

/**
 * The folded edge behind each flat solid edge. A flat edge's two adjacent
 * faces name folded faces; the folded body's edge between those same two faces
 * is its source, which covers the cap outlines, internal seams and thickness
 * corners. Where that face pair is unnamed or ambiguous (an imprint edge, or a
 * merged/split face), the flat pattern's own curve on the same skin supplies
 * the source, paired to the other skin through the folded body's topology.
 */
function flatEdgeSources(
  oc: OccModule,
  scope: DisposeScope,
  sheet: RecognizedSheetState,
  foldedShape: OccShape,
  flatShape: OccShape,
  faceSource: readonly string[],
): string[] {
  const foldedIncidence = buildIncidence(oc, scope, foldedShape)
  const foldedFaces = canonicalFaces(oc, scope, foldedShape)
  const foldedFaceIndex = new SubShapeIndexMap()
  foldedFaces.forEach((face, index) => {
    foldedFaceIndex.set(face as OccSubShape, index)
  })
  const roleByFace = new Map<string, { role: string; owner: string }>()
  for (const row of sheet.roles.face_roles) {
    if (row.face === null) continue
    const owner = row.panel !== null ? `p:${row.panel}` : row.bend !== null ? `b:${row.bend}` : ''
    roleByFace.set(row.face, { role: row.role, owner })
  }
  const foldedEdgeByPair = new Map<string, string>()
  const skinPairs = new Map<string, { a: string[]; b: string[] }>()
  canonicalEdges(oc, scope, foldedShape).forEach((edge, index) => {
    const edgeUuid = sheet.edge_uuids[index] ?? null
    if (edgeUuid === null) return
    const uuids: string[] = []
    const adjacent: { uuid: string; role: string; owner: string }[] = []
    for (const face of foldedIncidence.facesOfEdge.get(edge as OccSubShape) ?? []) {
      const at = foldedFaceIndex.get(face as OccSubShape)
      if (at < 0) continue
      const uuid = sheet.face_uuids[at] ?? null
      if (uuid === null) continue
      if (!uuids.includes(uuid)) uuids.push(uuid)
      const info = roleByFace.get(uuid)
      if (info !== undefined && !adjacent.some((entry) => entry.uuid === uuid)) {
        adjacent.push({ uuid, ...info })
      }
    }
    if (uuids.length === 2) {
      const key = facePairKey(uuids[0], uuids[1])
      // A face pair shared by more than one folded edge is ambiguous; leave it
      // unpaired rather than hand a flat edge the wrong pick target.
      if (foldedEdgeByPair.has(key)) foldedEdgeByPair.set(key, '')
      else foldedEdgeByPair.set(key, edgeUuid)
    }
    const skins = adjacent.filter((entry) => entry.role === 'a_skin' || entry.role === 'b_skin')
    const walls = adjacent.filter((entry) => entry.role !== 'a_skin' && entry.role !== 'b_skin')
    if (skins.length === 1 && walls.length === 1) {
      const skin = skins[0]
      const key = `${skin.owner}|${walls[0].uuid}`
      const pair = skinPairs.get(key) ?? { a: [], b: [] }
      if (skin.role === 'a_skin') pair.a.push(edgeUuid)
      else pair.b.push(edgeUuid)
      skinPairs.set(key, pair)
    }
  })
  const opposite = new Map<string, string>()
  for (const pair of skinPairs.values()) {
    if (pair.a.length === 1 && pair.b.length === 1) {
      opposite.set(pair.a[0], pair.b[0])
      opposite.set(pair.b[0], pair.a[0])
    }
  }
  const { toWorld, normal } = fixedFrameMapper(sheet)
  const expected = flatCurveShapes(sheet, toWorld, normal)
  const flatIncidence = buildIncidence(oc, scope, flatShape)
  const flatFaces = canonicalFaces(oc, scope, flatShape)
  const flatFaceIndex = new SubShapeIndexMap()
  flatFaces.forEach((face, index) => {
    flatFaceIndex.set(face as OccSubShape, index)
  })
  return canonicalEdges(oc, scope, flatShape).map((edge) => {
    const uuids: string[] = []
    for (const face of flatIncidence.facesOfEdge.get(edge as OccSubShape) ?? []) {
      const at = flatFaceIndex.get(face as OccSubShape)
      if (at < 0) continue
      const uuid = faceSource[at] ?? ''
      if (uuid !== '' && !uuids.includes(uuid)) uuids.push(uuid)
    }
    let source = ''
    if (uuids.length === 2) source = foldedEdgeByPair.get(facePairKey(uuids[0], uuids[1])) ?? ''
    if (source === '') {
      const shape = edgeShapeOf(oc, scope, edge as OccShape)
      if (shape !== null) {
        const matches = expected.filter((candidate) => shapeMatchesCurve(shape, candidate))
        if (matches.length === 1) {
          const match = matches[0]
          source = match.skin === 0 ? match.source : opposite.get(match.source) ?? ''
        }
      }
    }
    return source
  })
}

/** The world point of a flat coordinate on the fixed panel's plane. */
type ToWorld = (u: number, v: number) => Vec3

function fixedFrameMapper(sheet: RecognizedSheetState): { toWorld: ToWorld; normal: Vec3; xAxis: Vec3 } {
  const frame = sheet.flat.fixed_frame
  const r = frame.rot
  const t = frame.trans
  // `fixed_frame` is world-to-flat, so its inverse places a flat point in the
  // body: the rotation's rows become the flat axes and the origin is the fixed
  // panel's own plane origin.
  const origin: Vec3 = [
    -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]),
    -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]),
    -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]),
  ]
  const toWorld: ToWorld = (u, v) => [
    r[0] * u + r[3] * v + origin[0],
    r[1] * u + r[4] * v + origin[1],
    r[2] * u + r[5] * v + origin[2],
  ]
  return {
    toWorld,
    normal: [r[6], r[7], r[8]],
    xAxis: [r[0], r[1], r[2]],
  }
}

function edgesOfCurve(
  oc: OccModule,
  scope: DisposeScope,
  curve: FlatCurve,
  toWorld: ToWorld,
  normal: Vec3,
  xAxis: Vec3,
): OccShape[] {
  if (curve.kind === 'line') {
    return [makeLineEdge(oc, scope, toWorld(curve.a[0], curve.a[1]), toWorld(curve.b[0], curve.b[1]))]
  }
  if (curve.kind === 'arc') {
    const center = toWorld(curve.centre[0], curve.centre[1])
    // GC_MakeArcOfCircle walks counter-clockwise from start to end, so a
    // clockwise flat arc swaps its ends; the same geometric arc results.
    const [a0, a1] = curve.ccw
      ? [curve.start_angle, curve.end_angle]
      : [curve.end_angle, curve.start_angle]
    return [makeArcEdge(oc, scope, center, normal, xAxis, curve.radius, a0, a1)]
  }
  const poles = curve.poles.map((p) => toWorld(p[0], p[1]))
  try {
    return [makeBSplineChainEdge(oc, scope, poles, curve.knots)]
  } catch {
    // A spline emitted with a multiplicity this helper does not carry still
    // has to bound a face: the pole polyline is the same curve to the flat's
    // tolerance and keeps the view drawable.
    const edges: OccShape[] = []
    for (let i = 1; i < poles.length; i++) edges.push(makeLineEdge(oc, scope, poles[i - 1], poles[i]))
    return edges
  }
}

/** A loop as one wire, plus its edges in order so each side face can be named. */
function wireOfLoop(
  oc: OccModule,
  scope: DisposeScope,
  curves: readonly PieceCurve[],
  toWorld: ToWorld,
  normal: Vec3,
  xAxis: Vec3,
): { wire: OccShape; edges: OccShape[]; edgeCurves: PieceCurve[] } {
  const edges: OccShape[] = []
  const edgeCurves: PieceCurve[] = []
  for (const entry of curves) {
    for (const edge of edgesOfCurve(oc, scope, entry.curve, toWorld, normal, xAxis)) {
      edges.push(scope.track(edge))
      edgeCurves.push(entry)
    }
  }
  // The wire holds its own copies of the edges, so both ride the scope. Read
  // the edges back off the wire: those are the shapes the prism face carries,
  // and Generated has to be asked on the face's own edges.
  const wire = scope.track(makeWire(oc, scope, edges, { requireClosed: true }))
  const wireEdges = canonicalEdges(oc, scope, wire)
  return { wire, edges: wireEdges.length === edgeCurves.length ? wireEdges : edges, edgeCurves }
}

/**
 * The flat outline run between two zone-line ends, as the flat pattern's own
 * curves (so the strip's short side carries the source edges of the outline it
 * follows). The zone ends lie on the outline's vertices; the run is found
 * topologically in the loop's curve order, not by a geometric nearest fit.
 */
function outerRun(loop: FlatLoop, from: Vec2, to: Vec2): FlatCurve[] | null {
  if (loop.length === 0) return null
  const forward = (startIndex: number): FlatCurve[] | null => {
    const run: FlatCurve[] = []
    for (let step = 0, i = startIndex; step < loop.length; step++, i = (i + 1) % loop.length) {
      const curve = loop[i]
      run.push(curve)
      if (near2(endOf(curve), to)) return run
    }
    return null
  }
  const backward = (endIndex: number): FlatCurve[] | null => {
    const run: FlatCurve[] = []
    for (let step = 0, i = endIndex; step < loop.length; step++, i = (i - 1 + loop.length) % loop.length) {
      const curve = loop[i]
      run.push(reverseCurve(curve))
      if (near2(startOf(curve), to)) return run
    }
    return null
  }
  const startAt = loop.findIndex((curve) => near2(startOf(curve), from))
  const endAt = loop.findIndex((curve) => near2(endOf(curve), from))
  const candidates = [
    startAt >= 0 ? forward(startAt) : null,
    endAt >= 0 ? backward(endAt) : null,
  ].filter((run): run is FlatCurve[] => run !== null)
  if (candidates.length === 0) return null
  // The loop has two ways round; the strip's short side is the one that stays
  // between the two zone lines, i.e. the shorter chain.
  return candidates.sort((a, b) => a.length - b.length)[0]
}

function reverseCurve(curve: FlatCurve): FlatCurve {
  if (curve.kind === 'line') return { ...curve, a: curve.b, b: curve.a }
  if (curve.kind === 'arc') {
    return { ...curve, start_angle: curve.end_angle, end_angle: curve.start_angle, ccw: !curve.ccw }
  }
  // Every knot span turns round with its piece.
  const ends = curve.knots[0] + curve.knots[curve.knots.length - 1]
  return {
    ...curve,
    poles: [...curve.poles].reverse(),
    knots: curve.knots.map((k) => ends - k).reverse(),
  }
}

/** Cap faces of one prism: FirstShape/LastShape when the builder reports them,
 *  else the two planar faces whose normals run along the extrusion. */
function capFaces(
  oc: OccModule,
  scope: DisposeScope,
  builder: OccPrismBuilder,
  shape: OccShape,
  normal: Vec3,
): { top: OccShape | null; bottom: OccShape | null } {
  const first = builder.FirstShape?.()
  const last = builder.LastShape?.()
  // The builder reports the cap shapes as untracked proxies; the caller reads
  // them off its own scope.
  if (first !== undefined) scope.track(first)
  if (last !== undefined) scope.track(last)
  const asFace = (shapeAt: OccShape | undefined): OccShape | null => {
    if (shapeAt === undefined) return null
    const exp = scope.track(new oc.TopExp_Explorer_2(shapeAt, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
    if (!exp.More()) return null
    return scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())))
  }
  const top = asFace(first)
  const bottom = asFace(last)
  if (top !== null && bottom !== null) return { top, bottom }
  let bestTop: OccShape | null = null
  let bestBottom: OccShape | null = null
  let bestTopDot = -Infinity
  let bestBottomDot = Infinity
  for (const face of canonicalFaces(oc, scope, shape) as OccShape[]) {
    let n: Vec3
    try {
      n = faceNormal(oc, scope, face)
    } catch {
      continue
    }
    const dot = n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2]
    if (dot > bestTopDot) {
      bestTopDot = dot
      bestTop = face
    }
    if (dot < bestBottomDot) {
      bestBottomDot = dot
      bestBottom = face
    }
  }
  return { top: top ?? bestTop, bottom: bottom ?? bestBottom }
}

function vecMid(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

function vecCross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function vecNear(a: Vec3, b: Vec3): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-4
}

interface EdgeShape {
  kind: 'line' | 'arc' | 'circle' | 'spline'
  points: [Vec3, Vec3, Vec3] | null
  endpoints: [Vec3, Vec3]
  circle?: { center: Vec3; radius: number; axis: Vec3 }
}

/** The geometry of one B-rep edge, enough to match two copies of a curve. */
function edgeShapeOf(oc: OccModule, scope: DisposeScope, edge: OccShape): EdgeShape | null {
  const ed = edgeToGeom(oc, scope, edge).ed
  if (ed.kind === 'line') {
    return {
      kind: 'line',
      points: [ed.start, vecMid(ed.start, ed.end), ed.end],
      endpoints: [ed.start, ed.end],
    }
  }
  if (ed.kind === 'circle' || ed.kind === 'arc') {
    const yAxis = vecCross(ed.axis, ed.x_axis)
    const at = (angle: number): Vec3 => {
      const x = ed.radius * Math.cos(angle)
      const y = ed.radius * Math.sin(angle)
      return [
        ed.center[0] + ed.x_axis[0] * x + yAxis[0] * y,
        ed.center[1] + ed.x_axis[1] * x + yAxis[1] * y,
        ed.center[2] + ed.x_axis[2] * x + yAxis[2] * y,
      ]
    }
    const s0 = at(ed.angle_start)
    const s1 = at(ed.angle_end)
    return {
      kind: ed.kind === 'circle' ? 'circle' : 'arc',
      points: [s0, at((ed.angle_start + ed.angle_end) / 2), s1],
      endpoints: [s0, s1],
      ...(ed.kind === 'circle'
        ? { circle: { center: ed.center, radius: ed.radius, axis: ed.axis } }
        : {}),
    }
  }
  if (ed.kind === 'spline' && ed.points.length >= 2) {
    const first = ed.points[0]
    const last = ed.points[ed.points.length - 1]
    return {
      kind: 'spline',
      points: [first, ed.points[Math.floor(ed.points.length / 2)], last],
      endpoints: [first, last],
    }
  }
  return null
}

/** Three points on an edge (start, middle, end) so two copies of one curve can
 *  be matched without relying on edge orientation. */
function edgePoints(oc: OccModule, scope: DisposeScope, edge: OccShape): [Vec3, Vec3, Vec3] | null {
  return edgeShapeOf(oc, scope, edge)?.points ?? null
}

function sameEdgePoints(a: [Vec3, Vec3, Vec3], b: [Vec3, Vec3, Vec3]): boolean {
  const forward = vecNear(a[0], b[0]) && vecNear(a[1], b[1]) && vecNear(a[2], b[2])
  const reverse = vecNear(a[0], b[2]) && vecNear(a[1], b[1]) && vecNear(a[2], b[0])
  return forward || reverse
}

function flatArcAngles(curve: Extract<FlatCurve, { kind: 'arc' }>): [number, number] {
  const span = Math.abs(curve.end_angle - curve.start_angle)
  if (span >= Math.PI * 2 - 1e-9) return [curve.start_angle, curve.start_angle + Math.PI * 2]
  return [
    Math.min(curve.start_angle, curve.end_angle),
    Math.max(curve.start_angle, curve.end_angle),
  ]
}

interface FlatCurveShape {
  kind: EdgeShape['kind']
  skin: 0 | 1
  source: string
  points: [Vec3, Vec3, Vec3] | null
  endpoints: [Vec3, Vec3]
  circle?: { center: Vec3; radius: number; axis: Vec3 }
}

/** The flat pattern's source curves on both skins, for matching an edge whose
 *  face-pair source is unavailable. */
function flatCurveShapes(
  sheet: RecognizedSheetState,
  toWorld: ToWorld,
  normal: Vec3,
): FlatCurveShape[] {
  const thickness = sheet.model.thickness
  const curves: FlatCurve[] = [
    ...sheet.flat.outer,
    ...sheet.flat.holes.flat(),
    ...sheet.flat.forms.flatMap((form) => form.footprint),
  ]
  const out: FlatCurveShape[] = []
  for (const curve of curves) {
    if (curve.source_edge === null) continue
    for (const skin of [0, 1] as const) {
      const offset: Vec3 = skin === 0
        ? [0, 0, 0]
        : [-normal[0] * thickness, -normal[1] * thickness, -normal[2] * thickness]
      const world = (p: Vec2): Vec3 => {
        const w = toWorld(p[0], p[1])
        return [w[0] + offset[0], w[1] + offset[1], w[2] + offset[2]]
      }
      if (curve.kind === 'line') {
        const a = world(curve.a)
        const b = world(curve.b)
        out.push({
          kind: 'line', skin, source: curve.source_edge,
          points: [a, vecMid(a, b), b], endpoints: [a, b],
        })
      } else if (curve.kind === 'arc') {
        const [a0, a1] = flatArcAngles(curve)
        const full = Math.abs(curve.end_angle - curve.start_angle) >= Math.PI * 2 - 1e-9
        if (full) {
          const center = world(curve.centre)
          out.push({
            kind: 'circle', skin, source: curve.source_edge,
            points: null, endpoints: [center, center],
            circle: { center, radius: curve.radius, axis: normal },
          })
          continue
        }
        const at = (angle: number): Vec3 => world([
          curve.centre[0] + curve.radius * Math.cos(angle),
          curve.centre[1] + curve.radius * Math.sin(angle),
        ])
        const s0 = at(a0)
        const s1 = at(a1)
        out.push({
          kind: 'arc', skin, source: curve.source_edge,
          points: [s0, at((a0 + a1) / 2), s1], endpoints: [s0, s1],
        })
      } else {
        const first = world(curve.poles[0])
        const last = world(curve.poles[curve.poles.length - 1])
        out.push({
          kind: 'spline', skin, source: curve.source_edge,
          points: null, endpoints: [first, last],
        })
      }
    }
  }
  return out
}

function shapeMatchesCurve(actual: EdgeShape, expected: FlatCurveShape): boolean {
  if (actual.kind !== expected.kind) return false
  if (expected.kind === 'circle') {
    if (actual.circle === undefined || expected.circle === undefined) return false
    const dot = actual.circle.axis[0] * expected.circle.axis[0]
      + actual.circle.axis[1] * expected.circle.axis[1]
      + actual.circle.axis[2] * expected.circle.axis[2]
    return vecNear(actual.circle.center, expected.circle.center)
      && Math.abs(actual.circle.radius - expected.circle.radius) <= 1e-4
      && Math.abs(dot) >= 1 - 1e-6
  }
  if (expected.kind !== 'spline' && actual.points !== null && expected.points !== null) {
    return sameEdgePoints(actual.points, expected.points)
  }
  const [a0, a1] = actual.endpoints
  const [e0, e1] = expected.endpoints
  return (vecNear(a0, e0) && vecNear(a1, e1)) || (vecNear(a0, e1) && vecNear(a1, e0))
}

/** One extruded piece, with every face it made mapped to its folded UUID and
 *  stable role path. */
function buildPiece(
  oc: OccModule,
  scope: DisposeScope,
  loops: readonly PieceLoop[],
  topUuid: string,
  bottomUuid: string,
  topPath: string,
  bottomPath: string,
  thickness: number,
  normal: Vec3,
  xAxis: Vec3,
  toWorld: ToWorld,
): Piece | null {
  const outer = loops.find((loop) => !loop.hole)
  if (outer === undefined) return null
  const outerWire = wireOfLoop(oc, scope, outer.curves, toWorld, normal, xAxis)
  const holeWires: OccShape[] = []
  const holeEdges: { edges: OccShape[]; curves: PieceCurve[] }[] = []
  for (const hole of loops) {
    if (!hole.hole) continue
    const built = wireOfLoop(oc, scope, hole.curves, toWorld, normal, xAxis)
    holeWires.push(built.wire)
    holeEdges.push({ edges: built.edges, curves: built.edgeCurves })
  }
  const face = scope.track(makeFaceFromWire(oc, scope, outerWire.wire, holeWires))
  const vec = scope.track(new oc.gp_Vec_4(-normal[0] * thickness, -normal[1] * thickness, -normal[2] * thickness))
  const builder = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, vec, true, true)) as OccPrismBuilder
  const shape = scope.track(builder.Shape())

  const uuidOf = new SubShapeMap<string>()
  const pathOf = new SubShapeMap<string>()
  // The prism copies the fixed face's edges, so Generated() must be asked
  // about the face's own edge copies, not the wire edges used to build it.
  // Match each face edge back to its curve by geometry, then name the side
  // face the prism generated from it.
  const curveEntries: { edge: OccShape; curve: PieceCurve; points: [Vec3, Vec3, Vec3] | null }[] = []
  const pushCurve = (edge: OccShape, curve: PieceCurve): void => {
    curveEntries.push({ edge, curve, points: edgePoints(oc, scope, edge) })
  }
  for (let i = 0; i < outerWire.edges.length; i++) {
    pushCurve(outerWire.edges[i], outerWire.edgeCurves[i])
  }
  for (const hole of holeEdges) {
    for (let i = 0; i < hole.edges.length; i++) {
      pushCurve(hole.edges[i], hole.curves[i])
    }
  }
  const sideOfEdge = (): void => {
    for (const faceEdge of canonicalEdges(oc, scope, face) as OccShape[]) {
      const points = edgePoints(oc, scope, faceEdge)
      if (points === null) continue
      const entry = curveEntries.find(({ points: entryPoints }) =>
        entryPoints !== null && sameEdgePoints(points, entryPoints))
      if (entry === undefined) continue
      const { sideUuid, sidePath } = entry.curve
      if (sideUuid === '' && sidePath === '') continue
      let generated = drainList(scope, builder.Generated(faceEdge)) as OccShape[]
      if (generated.length === 0) {
        generated = drainList(scope, builder.Generated(entry.edge)) as OccShape[]
      }
      for (const generatedShape of generated) {
        const exp = scope.track(new oc.TopExp_Explorer_2(generatedShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
        for (; exp.More(); exp.Next()) {
          const side = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current()))) as OccSubShape
          if (sideUuid !== '') uuidOf.set(side, sideUuid)
          if (sidePath !== '') pathOf.set(side, sidePath)
        }
      }
    }
  }
  // The spline polyline fallback can yield more edges than curves; those extra
  // joints carry no source, which is what `sideUuid` being empty already means.
  sideOfEdge()

  const caps = capFaces(oc, scope, builder, shape, normal)
  if (caps.top !== null) {
    if (topUuid !== '') uuidOf.set(caps.top as OccSubShape, topUuid)
    if (topPath !== '') pathOf.set(caps.top as OccSubShape, topPath)
  }
  if (caps.bottom !== null) {
    if (bottomUuid !== '') uuidOf.set(caps.bottom as OccSubShape, bottomUuid)
    if (bottomPath !== '') pathOf.set(caps.bottom as OccSubShape, bottomPath)
  }
  return { shape, uuidOf, pathOf }
}

/** The UUID each result face stands for, composed through the fuse history. */
function fusePieces(
  oc: OccModule,
  scope: DisposeScope,
  pieces: readonly Piece[],
): { shape: OccShape; faceSource: string[]; facePath: string[] } {
  if (pieces.length === 0) throw new Error('flat view: the model has no pieces')
  const target = pieces[0]
  if (pieces.length === 1) {
    const faces = canonicalFaces(oc, scope, target.shape)
    return {
      shape: target.shape,
      faceSource: faces.map((face) => target.uuidOf.get(face as OccSubShape) ?? ''),
      facePath: faces.map((face) => target.pathOf.get(face as OccSubShape) ?? ''),
    }
  }
  const { shape: fusedShape, faceOrigin } = booleanWithHistoryMany(
    oc, scope, target.shape, pieces.slice(1).map((piece) => piece.shape), 'fuse',
  )
  // The fuse result is handed back untracked; the caller's scope owns it now.
  const shape = scope.track(fusedShape)
  const uuidOfInput = new SubShapeMap<string>()
  const pathOfInput = new SubShapeMap<string>()
  for (const piece of pieces) {
    for (const [source, uuid] of piece.uuidOf.entries()) uuidOfInput.set(source, uuid)
    for (const [source, path] of piece.pathOf.entries()) pathOfInput.set(source, path)
  }
  const uuidOfOutput = new SubShapeMap<string>()
  const pathOfOutput = new SubShapeMap<string>()
  for (const origin of faceOrigin) {
    const uuid = uuidOfInput.get(origin.source as OccSubShape)
    if (uuid !== undefined) uuidOfOutput.set(origin.output as OccSubShape, uuid)
    const path = pathOfInput.get(origin.source as OccSubShape)
    if (path !== undefined) pathOfOutput.set(origin.output as OccSubShape, path)
  }
  const faces = canonicalFaces(oc, scope, shape)
  return {
    shape,
    faceSource: faces.map((face) => uuidOfOutput.get(face as OccSubShape) ?? ''),
    facePath: faces.map((face) => pathOfOutput.get(face as OccSubShape) ?? ''),
  }
}

/** Imprint each form's footprint on the top face, marked rather than cut. The
 *  splitter's history keeps every result face pointing at the face it came
 *  from, so the bend/panel identity survives the added edges. */
function imprintForms(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  faceSource: string[],
  facePath: string[],
  sheet: RecognizedSheetState,
  toWorld: ToWorld,
  normal: Vec3,
  xAxis: Vec3,
): { shape: OccShape; faceSource: string[]; facePath: string[] } {
  const forms = sheet.flat.forms
  if (forms.length === 0) return { shape, faceSource, facePath }
  const tools: OccShape[] = []
  for (const form of forms) {
    // A form the recognizer grouped but could not bound has no footprint to
    // imprint; the marker still draws its centre alone.
    if (form.footprint.length === 0) continue
    const loop: PieceCurve[] = form.footprint.map((curve) => ({ curve, sideUuid: '', sidePath: '' }))
    tools.push(wireOfLoop(oc, scope, loop, toWorld, normal, xAxis).wire)
  }
  if (tools.length === 0) return { shape, faceSource, facePath }
  const uuidBySource = new SubShapeMap<string>()
  const pathBySource = new SubShapeMap<string>()
  canonicalFaces(oc, scope, shape).forEach((face, index) => {
    if (faceSource[index] !== '') uuidBySource.set(face as OccSubShape, faceSource[index])
    if (facePath[index] !== '') pathBySource.set(face as OccSubShape, facePath[index])
  })
  const split = splitWithHistory(oc, scope, shape, tools)
  const out: string[] = []
  const outPath: string[] = []
  const uuidByOutput = new SubShapeMap<string>()
  const pathByOutput = new SubShapeMap<string>()
  for (const origin of split.faceOrigin) {
    const uuid = uuidBySource.get(origin.source as OccSubShape)
    if (uuid !== undefined) uuidByOutput.set(origin.output as OccSubShape, uuid)
    const path = pathBySource.get(origin.source as OccSubShape)
    if (path !== undefined) pathByOutput.set(origin.output as OccSubShape, path)
  }
  for (const face of canonicalFaces(oc, scope, split.shape)) {
    out.push(uuidByOutput.get(face as OccSubShape) ?? '')
    outPath.push(pathByOutput.get(face as OccSubShape) ?? '')
  }
  // The splitter hands its result back untracked; it rides the caller's scope.
  return { shape: scope.track(split.shape), faceSource: out, facePath: outPath }
}

/** Make every face's role path unique. A fuse or form-split can hand one
 *  source path to several result faces, and an unnamed element can repeat its
 *  fallback; each of the split siblings is named by its place and their number
 *  (`siblingKeys`), so none is taken for another when one is added. */
function uniqueFacePaths(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  facePath: readonly string[],
): string[] {
  const faces = canonicalFaces(oc, scope, shape)
  const paths = faces.map((_face, index) => facePath[index] ?? '')
  const groups = new Map<string, number[]>()
  paths.forEach((path, index) => {
    const group = groups.get(path)
    if (group === undefined) groups.set(path, [index])
    else group.push(index)
  })
  const out = [...paths]
  for (const [path, indices] of groups) {
    if (path !== '' && indices.length === 1) continue
    const keys = siblingKeys(indices, () => '', (index) => [...faceCentroid(oc, scope, faces[index])])
    indices.forEach((index, i) => {
      const base = path !== '' ? path : `flat|${faceSurfaceType(oc, scope, faces[index])}`
      // Two pieces in one place still need two names; `tied` never answers for a place.
      const key = keys[i] ?? `tied${i}/${indices.length}`
      out[index] = indices.length === 1 ? base : `${base}|piece|${key}`
    })
  }
  return out
}

/** The volume read's own error. It is this small only because the read is the
 *  accurate one: the two faster rules are off by up to 3e-4 of the body when the
 *  outline has a freeform edge, enough to refuse a good flat or to hide a lost
 *  hole on a large sheet. */
const VOLUME_ROUNDING = 1e-9

/** Refuse a fused body that is not the whole flat. A fuse of crossing or
 *  overlapping pieces can drop some of them without an error, and what is left
 *  would be drawn and exported as if it were the part. */
function requireWholeFlat(oc: OccModule, scope: DisposeScope, shape: OccShape, sheet: RecognizedSheetState): void {
  const { thickness, tolerance } = sheet.model
  const { area, outer, holes } = sheet.flat
  const outline = [outer, ...holes].reduce((sum, loop) => sum + polygonLength(loopPolygon(loop)), 0)
  const expected = area * thickness
  const slack = expected * VOLUME_ROUNDING + 2 * tolerance * outline * thickness
  if (Math.abs(volumeForMeasure(oc, scope, shape) - expected) > slack) {
    throw new Error('the flat could not be built: its pieces do not add up to the whole sheet')
  }
}

/** True when a cut leaves a bend's strip less than whole: a corner of the
 *  outline or of a hole lies on a line where the bend meets a panel, or such a
 *  line ends off the outline. Every edge is split where it passes from a panel
 *  into a bend, so a cut across that line always has a corner on it. */
function cutCrossesBend(sheet: RecognizedSheetState): boolean {
  const { outer, holes } = sheet.flat
  const corners = [outer, ...holes].flat().map(startOf)
  return sheet.model.bends.some(({ zone }) => zone.some(({ a, b }) => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const length = Math.hypot(dx, dy)
    let onEnds = 0
    for (const p of corners) {
      const [px, py] = [p[0] - a[0], p[1] - a[1]]
      if (near2(p, a) || near2(p, b)) onEnds++
      else if (Math.abs(dx * py - dy * px) <= TOL * length) {
        const along = (dx * px + dy * py) / length
        if (along > 0 && along < length) return true
      }
    }
    return onEnds < 2
  }))
}

function polygonLength(points: readonly Vec2[]): number {
  return points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length]
    return sum + Math.hypot(q[0] - p[0], q[1] - p[1])
  }, 0)
}

/**
 * Build the flat solid for one tracked body. Throws with a user-facing sentence
 * when the sheet cannot supply a flat (an unnamed model, a piece the fuse lost);
 * the worker turns that into the request's refusal.
 */
export function buildFlatSolid(oc: OccModule, scope: DisposeScope, input: FlatSolidInput): FlatSolid {
  try {
    return buildFromPieces(oc, scope, input)
  } catch (e) {
    // The strip of a bend is cut only by holes that lie inside it, so a cut
    // that runs on into a panel makes pieces that do not fit together.
    if (isKernelTrap(e) || !cutCrossesBend(input.sheet)) throw e
    throw new Error('the flat body could not be built: a cut crosses a bend; the DXF outline is complete')
  }
}

function buildFromPieces(oc: OccModule, scope: DisposeScope, input: FlatSolidInput): FlatSolid {
  const { sheet, foldedShape } = input
  const model = sheet.model
  const flat = sheet.flat
  const { toWorld, normal, xAxis } = fixedFrameMapper(sheet)
  const skins = elementSkins(sheet)
  const sideOfEdge = sideFaceByEdge(oc, scope, sheet, foldedShape)
  const formEdges = new Set<string>()
  for (const form of flat.forms) {
    for (const edge of loopSourceEdges(form.footprint) ?? []) formEdges.add(edge)
  }
  const isFormLoop = (loop: FlatLoop): boolean => {
    const sources = loopSourceEdges(loop)
    return sources !== null && sources.length > 0 && sources.every((edge) => formEdges.has(edge))
  }

  const sideFor = (curve: FlatCurve): string => {
    const source = curve.source_edge
    return source === null ? '' : sideOfEdge.get(source) ?? ''
  }
  const pieces: Piece[] = []

  model.panels.forEach((panel, panelIndex) => {
    const regions = panelRegions(panel.loops, isFormLoop)
    const skinsOfPanel = skins.panel[panelIndex] ?? { a: '', b: '' }
    const panelKey = elementKey(panel.id, [panel.a_faces, panel.b_faces])
    for (const region of regions) {
      const pieceKey = `panel|${panelKey}|region|${regionKey(region)}`
      const loops = region.map((loop) => ({
        hole: loop.hole,
        curves: loop.curves.map((entry) => ({
          curve: entry.curve,
          sideUuid: sideFor(entry.curve),
          sidePath: `${pieceKey}|side|${curveKey(entry.curve)}`,
        })),
      }))
      const piece = buildPiece(
        oc, scope, loops, skinsOfPanel.a, skinsOfPanel.b,
        `${pieceKey}|a`, `${pieceKey}|b`,
        model.thickness, normal, xAxis, toWorld,
      )
      if (piece !== null) pieces.push(piece)
    }
  })

  model.bends.forEach((bend, bendIndex) => {
    const [near, far] = bend.zone
    const bendKey = `bend|${elementKey(bend.id, [bend.inner_faces, bend.outer_faces])}`
    const runCurve = (curve: FlatCurve, tag: string): PieceCurve => ({
      curve,
      sideUuid: sideFor(curve),
      sidePath: `${bendKey}|side|${curve.source_edge !== null ? curveKey(curve) : tag}`,
    })
    const zoneCurve = (a: Vec2, b: Vec2): FlatCurve => ({ kind: 'line', a, b, source_edge: null })
    const runs: PieceCurve[][] = []
    const runA = outerRun(flat.outer, near.a, far.a)
    const runB = outerRun(flat.outer, near.b, far.b)
    if (runA !== null && runB !== null) {
      runs.push(runA.map((curve) => runCurve(curve, `run|a|${curve.kind}`)))
      runs.push(runB.map((curve) => runCurve(curve, `run|b|${curve.kind}`)))
    }
    const loop: PieceCurve[] = []
    if (runA !== null && runB !== null) {
      // near.a -> near.b, the far side's outline, far.b -> far.a, the near
      // side's outline, closing at near.a.
      loop.push({ curve: zoneCurve(near.a, near.b), sideUuid: '', sidePath: `${bendKey}|side|zone|near` })
      loop.push(...runs[1])
      loop.push({ curve: zoneCurve(far.b, far.a), sideUuid: '', sidePath: `${bendKey}|side|zone|far` })
      loop.push(...runs[0])
    } else {
      // A zone line whose ends are not on the flat outline (a tangent chain's
      // inner line, or a model the legacy pass could not chain): the strip is
      // still the quad between the two zone lines.
      loop.push({ curve: zoneCurve(near.a, near.b), sideUuid: '', sidePath: `${bendKey}|side|zone|near` })
      loop.push({ curve: zoneCurve(near.b, far.b), sideUuid: '', sidePath: `${bendKey}|side|quad|b` })
      loop.push({ curve: zoneCurve(far.b, far.a), sideUuid: '', sidePath: `${bendKey}|side|zone|far` })
      loop.push({ curve: zoneCurve(far.a, near.a), sideUuid: '', sidePath: `${bendKey}|side|quad|a` })
    }
    // Holes the bend strip carries (a hole in the bend) are the flat holes
    // whose first point falls inside the strip; the panel loops never hold them.
    const strip = loopPolygon(loop.map((entry) => entry.curve))
    const holes: PieceLoop[] = []
    for (const hole of flat.holes) {
      const probe = startOf(hole[0])
      if (!pointInPolygon(probe, strip)) continue
      holes.push({
        hole: true,
        curves: hole.map((curve) => ({
          curve,
          sideUuid: sideFor(curve),
          sidePath: `${bendKey}|side|hole|${curveKey(curve)}`,
        })),
      })
    }
    const skinsOfBend = skins.bend[bendIndex] ?? { a: '', b: '' }
    const piece = buildPiece(
      oc, scope,
      [{ hole: false, curves: loop }, ...holes],
      skinsOfBend.a, skinsOfBend.b,
      `${bendKey}|a`, `${bendKey}|b`,
      model.thickness, normal, xAxis, toWorld,
    )
    if (piece !== null) pieces.push(piece)
  })

  const fused = fusePieces(oc, scope, pieces)
  requireWholeFlat(oc, scope, fused.shape, sheet)
  const imprinted = imprintForms(
    oc, scope, fused.shape, fused.faceSource, fused.facePath, sheet, toWorld, normal, xAxis,
  )
  const edgeSource = flatEdgeSources(
    oc, scope, sheet, foldedShape, imprinted.shape, imprinted.faceSource,
  )
  // The top face count is panels plus bends only before the form imprints; the
  // test that pins it uses a form-free fixture.
  return {
    ...imprinted,
    edgeSource,
    facePath: uniqueFacePaths(oc, scope, imprinted.shape, imprinted.facePath),
  }
}
