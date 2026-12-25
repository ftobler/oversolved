/**
 * The section cut, in the OCC Worker: remove the material between a section's
 * viewer and its cut plane, then read the material left on the plane as the
 * region table the Rust hatcher fills.
 *
 * The cut is the split-by-plane route: a finite half-space box cut through
 * `booleanWithDiff(..., 'cut', { unifyFaces: false, precision })`, and every
 * region is a face the box's base left. The faces are not merged: a step that
 * lies in the plane is no cut material, and a merge would swallow the cut face
 * into it. A wall or the far face reaching the result means the box was too
 * small, never a usable region (`splitByPlane.ts`'s `assertOnlyBaseToolFaces`).
 *
 * Bodies keep their source numbering: the drawing hatches and threads a body by
 * its row, so one the cut removes keeps an empty row instead of renumbering the
 * rest.
 *
 * The plane crosses as a model point and normal computed by Rust; the Worker
 * never interprets an anchor query (R4/R5).
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import { booleanWithDiff, exploreSolids, type FaceOrigin } from '../occ/booleans'
import { makeHalfSpaceBox } from '../occ/halfSpace'
import { SubShapeIndexMap } from '../occ/subshapeIdentity'
import { canonicalEdges, canonicalFaces, canonicalIndex } from '../occ/partNames'
import { readFaceFacts } from '../occ/faceFacts'
import { edgeToGeom, shapeBndBox } from '../occ/primitives'
import { renderEdgeRows, renderFaceRows } from '../occ/tessellation'
import { swallowUnlessTrap } from '../errors'
import type { EdgeData } from '../../types/cad'
import type { KernelPrecision } from '../precision'
import type { SectionFrame, ViewFrame, Vec3 } from './types'
import { edgeFaceAdjacency, type BodySourceTable } from './sourceTables'
import type { DvpRegion, DvpRegionCurve, DvpRegionLoop } from './dvpCodec'

/** What the cut needs to know of a source body beside its shape. */
export interface SectionPart {
  // The name a reader knows the body by, for the note of a failed cut.
  name?: string
  precision?: KernelPrecision | null
}

/** One cut body set and its regions, ready for the HLR run. */
export interface SectionCut {
  // The material to draw, one shape per body the cut leaves something of.
  shapes: OccShape[]
  // The source body of each of `shapes`: HLR numbers its segments by shape.
  shapeParts: number[]
  // One table per source body, in source order. A removed body's is empty.
  tables: BodySourceTable[]
  // The region table; `body` is the source body's row.
  regions: DvpRegion[]
  // Per source body, the face rows a region names, so the DVP face table
  // carries them even when the view draws no outline of that face.
  requiredFaces: Set<number>[]
  // The source bodies the kernel could not cut; they are drawn whole.
  failed: number[]
}

// How far a body may reach past the plane and still only touch it, in model
// units: above the gap OCC adds to a bounding box, below any real material.
export const TOUCH = 1e-6

/** Stands for a face in the edge-to-face map of a cut face where the border of
 *  a local cut ends the material, not a face of the body. */
export const BORDER = Number.MAX_SAFE_INTEGER

export function explore(oc: OccModule, scope: DisposeScope, shape: OccShape, kind: unknown): OccShape[] {
  const exp = scope.track(new oc.TopExp_Explorer_2(shape, kind as never, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
  const out: OccShape[] = []
  for (; exp.More(); exp.Next()) out.push(scope.track(exp.Current()))
  return out
}

function same(a: OccShape | OccSubShape, b: OccShape | OccSubShape): boolean {
  return (a as OccSubShape).IsSame(b as OccSubShape)
}

/** A refusable construction guard, the split-by-plane wording: only the box's
 *  base may reach the result. */
function assertOnlyBaseToolFaces(faceOrigin: FaceOrigin[], base: OccSubShape, bodyId: string): void {
  for (const origin of faceOrigin) {
    if (!origin.fromTool) continue
    if (!same(origin.source, base)) {
      throw new Error(
        `section: internal: the half-space box for body '${bodyId}' was too small ` +
        '(a tool face other than its base reached the result)',
      )
    }
  }
}

/**
 * Build the source table of a cut shape from the original body's table. A
 * surviving edge or face keeps its minted query; a new cut edge or cap face has
 * no authored identity, so it gets a section-local synthetic string that can
 * never resolve against the part (a region's identity is its source face, not
 * the synthetic cut edge).
 */
function sourceTableForCutShape(
  oc: OccModule,
  scope: DisposeScope,
  cutShape: OccShape,
  originalShape: OccShape,
  original: BodySourceTable,
  faceOrigin: FaceOrigin[],
): BodySourceTable {
  const originalEdgeCanon = canonicalIndex(canonicalEdges(oc, scope, originalShape))
  const originalFaceCanon = canonicalIndex(canonicalFaces(oc, scope, originalShape))

  const edgeRows = renderEdgeRows(oc, scope, cutShape)
  const cutEdgeCanon = canonicalEdges(oc, scope, cutShape)
  const edgeByCanon = new Int32Array(cutEdgeCanon.length).fill(-1)
  const edges: EdgeData[] = []
  const edgeQueries: string[] = []
  const hiddenEdges = new Set<number>()
  for (const row of edgeRows) {
    const rowIndex = edges.length
    edgeByCanon[row.canon] = rowIndex
    edges.push(row.ed)
    const cutEdge = cutEdgeCanon[row.canon] as OccSubShape | undefined
    const origCanon = cutEdge === undefined ? -1 : originalEdgeCanon.get(cutEdge)
    const render = origCanon >= 0 ? original.edgeByCanon[origCanon] : -1
    if (render >= 0 && original.hiddenEdges.has(render)) hiddenEdges.add(rowIndex)
    edgeQueries.push(
      render >= 0
        ? original.edgeQueries[render]
        : `section:${original.bodyId}:edge:${row.canon}`,
    )
  }

  const faceRows = renderFaceRows(oc, scope, cutShape)
  const cutFaceCanon = canonicalFaces(oc, scope, cutShape)
  const faceByCanon = new Int32Array(cutFaceCanon.length).fill(-1)
  const faceQueries: string[] = []
  for (const row of faceRows) {
    faceByCanon[row.canon] = faceQueries.length
    const origin = faceOrigin.find((candidate) => same(candidate.output, row.shape))
    let query = `section:${original.bodyId}:cap:${row.canon}`
    if (origin !== undefined && !origin.fromTool) {
      const origCanon = originalFaceCanon.get(origin.source)
      const render = origCanon >= 0 ? original.faceByCanon[origCanon] : -1
      if (render >= 0) query = original.faceQueries[render]
    }
    faceQueries.push(query)
  }

  return {
    bodyId: original.bodyId,
    bodyIndex: original.bodyIndex,
    instancePath: original.instancePath,
    edgeByCanon,
    faceByCanon,
    edges,
    edgeQueries,
    hiddenEdges,
    vertices: [],
    vertexQueries: [],
    hiddenVertices: new Set(),
    faceQueries,
    faceFacts: readFaceFacts(oc, cutShape),
    // A cut face is a new face; the source body's seam lists do not describe
    // its boundary, so the seam relabel only runs on an uncut view.
    seamFaces: new Map(),
    edgeFaces: edgeFaceAdjacency(oc, scope, cutEdgeCanon, cutFaceCanon, edgeByCanon, edges.length),
  }
}

/** The row of a body the cut removed: it still counts, and has nothing to draw. */
export function emptyTable(original: BodySourceTable): BodySourceTable {
  return {
    bodyId: original.bodyId,
    bodyIndex: original.bodyIndex,
    instancePath: original.instancePath,
    edgeByCanon: new Int32Array(0),
    faceByCanon: new Int32Array(0),
    edges: [],
    edgeQueries: [],
    hiddenEdges: new Set(),
    vertices: [],
    vertexQueries: [],
    hiddenVertices: new Set(),
    faceQueries: [],
    faceFacts: [],
    seamFaces: new Map(),
    edgeFaces: [],
  }
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function negate(v: readonly number[]): Vec3 {
  return [-v[0], -v[1], -v[2]]
}

export interface ViewAxes {
  x: Vec3
  y: Vec3
}

/** The 2D view frame of a request: x is `x_dir`, y is `toViewer x x_dir`. */
export function frameAxes(frame: ViewFrame): ViewAxes {
  const toViewer = negate(frame.dir)
  return { x: frame.x_dir, y: cross(toViewer, frame.x_dir) }
}

function project(axes: { x: Vec3; y: Vec3 }, point: readonly number[]): [number, number] {
  return [dot(point, axes.x), dot(point, axes.y)]
}

function direction2(axes: { x: Vec3; y: Vec3 }, direction: readonly number[]): [number, number] {
  return [dot(direction, axes.x), dot(direction, axes.y)]
}

/** Whether a conic's axis points away from the viewer: the view's toViewer
 *  direction is `x cross y` of the sheet axes. */
function facesAway(axis: readonly number[], axes: { x: Vec3; y: Vec3 }): boolean {
  return dot(axis, cross(axes.x, axes.y)) < 0
}

/** One edge's DVP 2D curve. */
function projectEdge(
  ed: EdgeData,
  axes: { x: Vec3; y: Vec3 },
): { curve: number; params: number[] } {
  switch (ed.kind) {
    case 'line':
      return { curve: 0, params: [...project(axes, ed.start), ...project(axes, ed.end)] }
    case 'circle':
    case 'arc': {
      const centre = project(axes, ed.center)
      const x2 = direction2(axes, ed.x_axis)
      const base = Math.atan2(x2[1], x2[0])
      // The 3D sweep runs counter-clockwise about `axis`. When the axis points
      // away from the viewer the circle frame's y axis projects flipped, so a
      // 3D angle t sits at `base - t` on the sheet; the pair is written in
      // reverse to stay counter-clockwise (the DVP arc contract, dvpCodec.ts).
      if (facesAway(ed.axis, axes)) {
        return {
          curve: 1,
          params: [centre[0], centre[1], ed.radius, base - ed.angle_end, base - ed.angle_start],
        }
      }
      return {
        curve: 1,
        params: [centre[0], centre[1], ed.radius, base + ed.angle_start, base + ed.angle_end],
      }
    }
    case 'ellipse': {
      const centre = project(axes, ed.center)
      const x2 = direction2(axes, ed.x_axis)
      const rotation = Math.atan2(x2[1], x2[0])
      // Same flip as the circle: the eccentric parameter negates about the
      // projected major axis when the ellipse's axis faces away.
      if (facesAway(ed.axis, axes)) {
        return {
          curve: 2,
          params: [centre[0], centre[1], ed.a, ed.b, rotation, -ed.angle_end, -ed.angle_start],
        }
      }
      return {
        curve: 2,
        params: [centre[0], centre[1], ed.a, ed.b, rotation, ed.angle_start, ed.angle_end],
      }
    }
    case 'spline': {
      const points = ed.points.map((point) => project(axes, point))
      return { curve: 3, params: [points.length, ...points.flat()] }
    }
  }
}

/** One region curve sampled in its stored direction, both ends included. */
function curvePoints(curve: number, p: readonly number[]): [number, number][] {
  if (curve === 0) return [[p[0], p[1]], [p[2], p[3]]]
  const out: [number, number][] = []
  if (curve === 3) {
    for (let i = 0; i < p[0]; i++) out.push([p[1 + i * 2], p[2 + i * 2]])
    return out
  }
  const [cx, cy, a, b, rotation, t0, t1] = curve === 1 ? [p[0], p[1], p[2], p[2], 0, p[3], p[4]] : p
  const count = Math.max(2, Math.ceil(Math.abs(t1 - t0) / (Math.PI / 16)))
  const cr = Math.cos(rotation)
  const sr = Math.sin(rotation)
  for (let step = 0; step <= count; step++) {
    const t = t0 + ((t1 - t0) * step) / count
    const ax = a * Math.cos(t)
    const by = b * Math.sin(t)
    out.push([cx + ax * cr - by * sr, cy + ax * sr + by * cr])
  }
  return out
}

/** The params of a line or polyline turned to run the other way. */
function reversedParams(curve: number, p: readonly number[]): number[] {
  if (curve === 0) return [p[2], p[3], p[0], p[1]]
  const out = [p[0]]
  for (let i = p[0] - 1; i >= 0; i--) out.push(p[1 + i * 2], p[2 + i * 2])
  return out
}

type Point2 = [number, number]

/** One boundary curve and the points of its walk, in walking direction. */
interface WalkedCurve {
  // Null for an edge between two pieces of the same cut face: a plane that
  // touches a bore on its kept side splits the face along the line of contact.
  curve: DvpRegionCurve | null
  points: Point2[]
}

/**
 * Walk one wire of a cap face. Each curve is written in walking direction, so
 * it starts where the one before it ended. An arc or ellipse cannot be: the DVP
 * stores it counter-clockwise (dvpCodec.ts), so one walked clockwise is met at
 * its end, and the reader turns it.
 */
function walkWire(
  oc: OccModule,
  scope: DisposeScope,
  wire: OccSubShape,
  face: OccShape,
  edgeFaces: SubShapeIndexMap,
  axes: { x: Vec3; y: Vec3 },
): WalkedCurve[] {
  const walked: WalkedCurve[] = []
  const explorer = scope.track(new oc.BRepTools_WireExplorer_3(wire, face))
  for (; explorer.More(); explorer.Next()) {
    const edge = scope.track(explorer.Current()) as OccSubShape
    const faceCanon = edgeFaces.get(edge)
    // The curve is read in its own direction; the edge's orientation in the
    // wire says whether the walk runs along it or against it.
    const against = edge.Orientation_1().value
      === oc.TopAbs_Orientation.TopAbs_REVERSED.value
    const { ed } = edgeToGeom(oc, scope, scope.track(oc.TopoDS.Edge_1(edge)))
    const { curve, params } = projectEdge(ed, axes)
    const conic = ed.kind !== 'line' && ed.kind !== 'spline'
    const turned = conic ? against !== facesAway(ed.axis, axes) : against
    const points = curvePoints(curve, params)
    if (turned) points.reverse()
    walked.push({
      curve: faceCanon < 0
        ? null
        : {
            curve,
            params: turned && !conic ? reversedParams(curve, params) : params,
            face: faceCanon === BORDER ? null : faceCanon,
          },
      points,
    })
  }
  return walked
}

/**
 * The closed outlines of a cut face from the wires of its pieces. An edge two
 * pieces share is inside the material, so it is left out and the runs it leaves
 * open are joined where one ends and the next starts.
 */
function joinWires(wires: readonly WalkedCurve[][]): WalkedCurve[][] {
  const loops: WalkedCurve[][] = []
  const runs: WalkedCurve[][] = []
  for (const wire of wires) {
    const split = wire.findIndex((walked) => walked.curve === null)
    if (split < 0) {
      if (wire.length > 0) loops.push(joinStraights(wire))
      continue
    }
    let run: WalkedCurve[] = []
    for (const walked of [...wire.slice(split + 1), ...wire.slice(0, split + 1)]) {
      if (walked.curve !== null) {
        run.push(walked)
        continue
      }
      if (run.length > 0) runs.push(run)
      run = []
    }
  }
  const gap = (from: WalkedCurve[], to: WalkedCurve[]) => {
    const end = from[from.length - 1].points.at(-1)!
    const start = to[0].points[0]
    return Math.hypot(end[0] - start[0], end[1] - start[1])
  }
  for (let loop = runs.shift(); loop !== undefined; loop = runs.shift()) {
    for (;;) {
      // Nearest rather than within a tolerance: an imported body's vertices
      // are only as good as its file, and the closing gap is the fair measure.
      const gaps = runs.map((run) => gap(loop!, run))
      const nearest = Math.min(...gaps)
      if (!(nearest < gap(loop, loop))) break
      loop.push(...runs.splice(gaps.indexOf(nearest), 1)[0])
    }
    loops.push(joinStraights(loop))
  }
  return loops
}

/** A closed loop with its straight pieces of one source face made one line
 *  again. A bore that touches the plane splits the wall where the contact line
 *  ends, and an anchor on two pieces would be ambiguous. */
function joinStraights(loop: readonly WalkedCurve[]): WalkedCurve[] {
  const joined: WalkedCurve[] = []
  for (const walked of loop) {
    const longer = joined.length > 0 ? straightThrough(joined[joined.length - 1], walked) : null
    if (longer === null) joined.push(walked)
    else joined[joined.length - 1] = longer
  }
  const across = joined.length > 1 ? straightThrough(joined[joined.length - 1], joined[0]) : null
  return across === null ? joined : [across, ...joined.slice(1, -1)]
}

/** The one line two neighbours of a loop make, or null when they turn or do not
 *  meet: a gap must stay a gap, so the reader sees the loop is open. */
function straightThrough(a: WalkedCurve, b: WalkedCurve): WalkedCurve | null {
  if (a.curve?.curve !== 0 || b.curve?.curve !== 0 || a.curve.face !== b.curve.face) return null
  const [start, mid] = a.points
  const [from, end] = b.points
  if (Math.hypot(from[0] - mid[0], from[1] - mid[1]) > TOUCH) return null
  const u = [mid[0] - start[0], mid[1] - start[1]]
  const v = [end[0] - from[0], end[1] - from[1]]
  const sine = Math.abs(u[0] * v[1] - u[1] * v[0]) / (Math.hypot(...u) * Math.hypot(...v))
  if (!(sine < 1e-9) || u[0] * v[0] + u[1] * v[1] <= 0) return null
  return { curve: { ...a.curve, params: [...start, ...end] }, points: [start, end] }
}

/** Whether a loop lies inside another. Loops never cross, but they may touch,
 *  so most of its points decide, not one that could be on the other's line. */
function isInside(inner: readonly WalkedCurve[], outer: readonly WalkedCurve[]): boolean {
  const middles = inner.flatMap(({ points }) => (
    points.slice(1).map((point, i): Point2 => [(point[0] + points[i][0]) / 2, (point[1] + points[i][1]) / 2])
  ))
  const polygon = outer.flatMap(({ points }) => points)
  return middles.filter((middle) => pointInPolygon(middle, polygon)).length * 2 > middles.length
}

function pointInPolygon(point: Point2, polygon: Point2[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]
    const [xj, yj] = polygon[j]
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

/**
 * A body's cut faces as regions. One planar cap can carry two disjoint outer
 * wires (a cut through a hole opens the material in two pieces) and several caps
 * can be one piece of material, so the nesting decides: a loop inside an even
 * number of others bounds material and starts its own region, one inside an odd
 * number is a hole of the loop directly around it.
 */
export function readCapFaces(
  oc: OccModule,
  scope: DisposeScope,
  faces: readonly OccSubShape[],
  edgeFaces: SubShapeIndexMap,
  axes: { x: Vec3; y: Vec3 },
): DvpRegionLoop[][] {
  const loops = joinWires(faces.flatMap((face) => (
    explore(oc, scope, face, oc.TopAbs_ShapeEnum.TopAbs_WIRE).map((raw) => (
      walkWire(oc, scope, scope.track(oc.TopoDS.Wire_1(raw)) as OccSubShape, face, edgeFaces, axes)
    ))
  )))
  const curvesOf = (loop: readonly WalkedCurve[]) => (
    loop.flatMap(({ curve }) => (curve === null ? [] : [curve]))
  )
  const around = loops.map((loop, index) => loops.flatMap((other, at) => (
    at !== index && isInside(loop, other) ? [at] : []
  )))
  return loops.flatMap((loop, index) => {
    const depth = around[index].length
    if (depth % 2 === 1) return []
    const holes = loops.filter((_hole, at) => around[at].length === depth + 1 && around[at].includes(index))
    return [[
      { outer: true, curves: curvesOf(loop) },
      ...holes.map((hole) => ({ outer: false, curves: curvesOf(hole) })),
    ]]
  })
}

/** How far a body reaches past the plane toward the viewer: its nearest and its
 *  farthest point, off its bounding box (negative is behind the plane). */
export function reachPastPlane(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  section: Pick<SectionFrame, 'origin' | 'normal'>,
): { near: number; far: number } {
  const { min, max } = shapeBndBox(oc, scope, solid)
  let near = 0
  let far = 0
  for (let axis = 0; axis < 3; axis++) {
    const n = section.normal[axis]
    const low = (min[axis] - section.origin[axis]) * n
    const high = (max[axis] - section.origin[axis]) * n
    near += Math.min(low, high)
    far += Math.max(low, high)
  }
  return { near, far }
}

/** What the plane does to one body. `whole` draws the source body as it is. */
type PartCut =
  | { kind: 'removed' | 'whole' | 'failed' }
  | { kind: 'cut'; shape: OccShape; table: BodySourceTable; loops: DvpRegionLoop[][] }

/** Cut one body. A cut that fails, or leaves a result that cannot be read, costs
 *  this body its section and never the other bodies or views. */
function cutPart(...args: Parameters<typeof cutPartOrThrow>): PartCut {
  try {
    return cutPartOrThrow(...args)
  } catch (e) {
    swallowUnlessTrap(e)
    return { kind: 'failed' }
  }
}

function cutPartOrThrow(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  original: BodySourceTable,
  precision: KernelPrecision | null,
  section: SectionFrame,
  axes: { x: Vec3; y: Vec3 },
  uncut: boolean,
): PartCut {
  const { near, far } = reachPastPlane(oc, scope, solid, section)
  if (far <= TOUCH) return { kind: 'whole' }
  if (near >= -TOUCH) return { kind: 'removed' }
  if (uncut) return { kind: 'whole' }
  const box = makeHalfSpaceBox(oc, scope, section.origin, section.normal, solid)
  const result = booleanWithDiff(oc, scope, solid, box.shape, 'cut', { unifyFaces: false, precision })
  const cutShape = scope.track(result.shape)
  const solids = exploreSolids(oc, scope, cutShape)
  if (solids.length === 0) return { kind: 'removed' }
  const base = box.base as OccSubShape
  assertOnlyBaseToolFaces(result.faceOrigin, base, original.bodyId)
  const cutFaceCanon = canonicalIndex(canonicalFaces(oc, scope, cutShape))
  const resultFaces = explore(oc, scope, cutShape, oc.TopAbs_ShapeEnum.TopAbs_FACE).map(
    (face) => scope.track(oc.TopoDS.Face_1(face)) as OccSubShape,
  )
  const capFaces = resultFaces.filter((face) => {
    const origin = result.faceOrigin.find((candidate) => same(candidate.output, face))
    return origin !== undefined && origin.fromTool && same(origin.source, base)
  })
  // A box wider than its body sends one that only touches the plane here. No
  // solid was cut, so each one is still whole or is gone, and a full count
  // means the body is untouched.
  if (capFaces.length === 0 && solids.length === exploreSolids(oc, scope, solid).length) {
    return { kind: 'whole' }
  }

  // An edge on the outline of the cut material is shared with exactly one
  // non-cap result face; that face's canonical index is the cut curve's source.
  const capEdges = new SubShapeIndexMap()
  const edgeFaces = new SubShapeIndexMap()
  const edgesOf = (face: OccShape): OccSubShape[] => (
    explore(oc, scope, face, oc.TopAbs_ShapeEnum.TopAbs_EDGE)
      .map((edge) => scope.track(oc.TopoDS.Edge_1(edge)) as OccSubShape)
  )
  for (const face of capFaces) {
    for (const edge of edgesOf(face)) capEdges.set(edge, 1)
  }
  for (const face of resultFaces) {
    if (capFaces.some((cap) => same(cap, face))) continue
    const canon = cutFaceCanon.get(face)
    if (canon < 0) continue
    for (const edge of edgesOf(face)) {
      if (capEdges.get(edge) >= 0 && edgeFaces.get(edge) < 0) edgeFaces.set(edge, canon)
    }
  }
  return {
    kind: 'cut',
    shape: cutShape,
    table: sourceTableForCutShape(oc, scope, cutShape, solid, original, result.faceOrigin),
    loops: readCapFaces(oc, scope, capFaces, edgeFaces, axes),
  }
}

/**
 * Cut every source body with the section plane and read its regions. A body
 * wholly on the viewer's side is removed, listed as uncut or not: the list only
 * says what the plane may not cut, and a bolt kept in front of the plane would
 * float before the section. A listed body the plane passes through is drawn as
 * it is, like one behind the plane, and one the kernel cannot cut is drawn whole
 * and named in `failed`.
 */
export function cutSection(
  oc: OccModule,
  scope: DisposeScope,
  originals: readonly BodySourceTable[],
  originalShapes: readonly OccShape[],
  frame: ViewFrame,
  parts: readonly SectionPart[],
): SectionCut {
  const section = frame.section
  if (section === undefined) throw new Error('section: the frame carries no cut plane')
  const axes = frameAxes(frame)
  const out: SectionCut = { shapes: [], shapeParts: [], tables: [], regions: [], requiredFaces: [], failed: [] }
  originals.forEach((original, body) => {
    const solid = originalShapes[body]
    const path = original.instancePath ?? original.bodyId
    const uncut = section.uncut?.includes(path) ?? false
    const cut = cutPart(oc, scope, solid, original, parts[body]?.precision ?? null, section, axes, uncut)
    const required = new Set<number>()
    out.requiredFaces.push(required)
    if (cut.kind === 'removed') {
      out.tables.push(emptyTable(original))
      return
    }
    out.shapeParts.push(body)
    if (cut.kind !== 'cut') {
      out.tables.push(original)
      out.shapes.push(solid)
      if (cut.kind === 'failed') out.failed.push(body)
      return
    }
    out.tables.push(cut.table)
    out.shapes.push(cut.shape)
    for (const loops of cut.loops) {
      out.regions.push({ body, loops })
      for (const curve of loops.flatMap((loop) => loop.curves)) {
        const render = curve.face === null ? -1 : cut.table.faceByCanon[curve.face]
        if (render !== undefined && render >= 0) required.add(render)
      }
    }
  })
  return out
}
