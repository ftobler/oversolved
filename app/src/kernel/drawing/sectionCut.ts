/**
 * The section cut, in the OCC Worker: remove the material between a section's
 * viewer and its cut plane, then read the material left on the plane as the
 * region table the Rust hatcher fills.
 *
 * The cut is the split-by-plane route: a finite half-space box cut through
 * `booleanWithDiff(..., 'cut', { unifyFaces, precision })`, so one planar cut
 * is one face per body (the `unifyFaces` clean) and every surviving region is
 * a base tool face. Reading the regions follows `splitByPlane.ts`'s
 * `assertOnlyBaseToolFaces`: a wall or the far face reaching the result means
 * the box was too small, never a usable region.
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
import { edgeToGeom } from '../occ/primitives'
import { renderEdgeRows, renderFaceRows } from '../occ/tessellation'
import { swallowUnlessTrap } from '../errors'
import type { EdgeData } from '../../types/cad'
import type { KernelPrecision } from '../precision'
import type { ViewFrame, Vec3 } from './types'
import { edgeFaceAdjacency, type BodySourceTable } from './sourceTables'
import type { DvpRegion, DvpRegionCurve, DvpRegionLoop } from './dvpCodec'

/** One cut body set and its regions, ready for the HLR run. */
export interface SectionCut {
  // The cut shapes, one per surviving body, in body order.
  shapes: OccShape[]
  // The source tables the cut shapes' segments map through.
  tables: BodySourceTable[]
  // The region table, body indexes aligned with `tables`.
  regions: DvpRegion[]
  // Per body, the face rows a region names, so the DVP face table carries
  // them even when the view draws no outline of that face.
  requiredFaces: Set<number>[]
}

function explore(oc: OccModule, scope: DisposeScope, shape: OccShape, kind: unknown): OccShape[] {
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
  bodyIndex: number,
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
    bodyIndex,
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

/** The 2D view frame of a request: x is `x_dir`, y is `toViewer x x_dir`. */
function frameAxes(frame: ViewFrame): { x: Vec3; y: Vec3 } {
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

/** One edge's DVP 2D curve, or null when its kind has no closed form. */
function projectEdge(
  ed: EdgeData,
  axes: { x: Vec3; y: Vec3 },
): { curve: number; params: number[] } | null {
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

/** Sample a region loop to a polygon for the containment test. */
function loopPoints(loop: DvpRegionLoop): [number, number][] {
  const out: [number, number][] = []
  for (const curve of loop.curves) {
    const p = curve.params
    const push = (point: [number, number]) => {
      const last = out[out.length - 1]
      if (last === undefined || Math.hypot(last[0] - point[0], last[1] - point[1]) > 1e-9) {
        out.push(point)
      }
    }
    if (curve.curve === 0) {
      push([p[0], p[1]])
      push([p[2], p[3]])
    } else if (curve.curve === 1) {
      const [cx, cy, r, a0, a1] = p
      const sweep = a1 - a0
      const count = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 16)))
      for (let step = 0; step <= count; step++) {
        const angle = a0 + (sweep * step) / count
        push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)])
      }
    } else if (curve.curve === 2) {
      const [cx, cy, a, b, rotation, t0, t1] = p
      const sweep = t1 - t0
      const count = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 16)))
      const cr = Math.cos(rotation)
      const sr = Math.sin(rotation)
      for (let step = 0; step <= count; step++) {
        const t = t0 + (sweep * step) / count
        const ax = a * Math.cos(t)
        const by = b * Math.sin(t)
        push([cx + ax * cr - by * sr, cy + ax * sr + by * cr])
      }
    } else {
      const count = p[0]
      for (let i = 0; i < count; i++) push([p[1 + i * 2], p[2 + i * 2]])
    }
  }
  return out
}

function pointInPolygon(point: [number, number], polygon: [number, number][]): boolean {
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
 * The cap face's boundary loops grouped into regions. A single planar cap can
 * carry two disjoint outer wires (a cut through a hole opens the material in
 * two pieces), so a loop contained by another is a hole of it and every
 * uncontained loop starts its own region.
 */
function readCapFace(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  edgeFaces: SubShapeIndexMap,
  axes: { x: Vec3; y: Vec3 },
): DvpRegionLoop[][] {
  const wires: OccSubShape[] = []
  for (const raw of explore(oc, scope, face, oc.TopAbs_ShapeEnum.TopAbs_WIRE)) {
    const wire = scope.track(oc.TopoDS.Wire_1(raw)) as OccSubShape
    if (!wires.some((seen) => same(seen, wire))) wires.push(wire)
  }
  const loops: DvpRegionLoop[] = wires.map((wire) => {
    const curves: DvpRegionCurve[] = []
    const explorer = scope.track(new oc.BRepTools_WireExplorer_3(wire, face))
    for (; explorer.More(); explorer.Next()) {
      const edge = scope.track(explorer.Current()) as OccSubShape
      const faceCanon = edgeFaces.get(edge)
      if (faceCanon < 0) {
        throw new Error('section: a region edge has no neighbouring source face')
      }
      const { ed } = edgeToGeom(oc, scope, scope.track(oc.TopoDS.Edge_1(edge)))
      const projected = projectEdge(ed, axes)
      if (projected === null) continue
      curves.push({ curve: projected.curve, params: projected.params, face: faceCanon })
    }
    return { outer: false, curves }
  }).filter((loop) => loop.curves.length > 0)
  const polygons = loops.map(loopPoints)
  const containedBy = loops.map((_, index) => {
    if (polygons[index].length < 3) return -1
    const point = polygons[index][0]
    for (let other = 0; other < loops.length; other++) {
      if (other === index || polygons[other].length < 3) continue
      if (pointInPolygon(point, polygons[other])) return other
    }
    return -1
  })
  const regions: DvpRegionLoop[][] = []
  loops.forEach((loop, index) => {
    if (containedBy[index] >= 0) return
    const group = [{ ...loop, outer: true }]
    loops.forEach((hole, holeIndex) => {
      if (containedBy[holeIndex] === index) group.push({ ...hole, outer: false })
    })
    regions.push(group)
  })
  return regions
}

/**
 * Cut every original body with the section plane and read its regions. A body
 * that loses all its material is omitted; the returned body indexes are the
 * DVP body table's.
 */
export function cutSection(
  oc: OccModule,
  scope: DisposeScope,
  originals: readonly BodySourceTable[],
  originalShapes: readonly OccShape[],
  frame: ViewFrame,
  parts: readonly { imported?: boolean; precision?: KernelPrecision | null }[],
): SectionCut {
  const section = frame.section
  if (section === undefined) throw new Error('section: the frame carries no cut plane')
  const axes = frameAxes(frame)
  const shapes: OccShape[] = []
  const tables: BodySourceTable[] = []
  const regions: DvpRegion[] = []
  const requiredFaces: Set<number>[] = []
  for (let index = 0; index < originalShapes.length; index++) {
    const solid = originalShapes[index]
    const original = originals[index]
    const part = parts[index] ?? {}
    let box
    let result
    try {
      box = makeHalfSpaceBox(oc, scope, section.origin, section.normal, solid)
      result = booleanWithDiff(oc, scope, solid, box.shape, 'cut', {
        unifyFaces: part.imported !== true,
        precision: part.precision ?? null,
      })
    } catch (e) {
      swallowUnlessTrap(e)
      // A body the plane removes entirely is no failure: the view simply has
      // no material there. A later read error is a real defect and surfaces.
      continue
    }
    {
      const cutShape = scope.track(result.shape)
      const solids = exploreSolids(oc, scope, cutShape)
      if (solids.length === 0) continue
      assertOnlyBaseToolFaces(result.faceOrigin, box.base as OccSubShape, original.bodyId)
      const cutTable = sourceTableForCutShape(
        oc,
        scope,
        cutShape,
        solid,
        original,
        tables.length,
        result.faceOrigin,
      )
      const cutFaceCanon = canonicalIndex(canonicalFaces(oc, scope, cutShape))
      const resultFaces = explore(oc, scope, cutShape, oc.TopAbs_ShapeEnum.TopAbs_FACE).map(
        (face) => scope.track(oc.TopoDS.Face_1(face)) as OccSubShape,
      )
      const capFaces: OccShape[] = []
      for (const face of resultFaces) {
        const origin = result.faceOrigin.find((candidate) => same(candidate.output, face))
        if (origin === undefined || !origin.fromTool) continue
        if (same(origin.source, box.base as OccSubShape)) capFaces.push(face)
      }
      if (capFaces.length === 0) continue

      // Every cap boundary edge is shared with exactly one non-cap result
      // face; that face's canonical index is the cut curve's source.
      const allEdges: OccSubShape[] = []
      const edgeKey = new SubShapeIndexMap()
      const edgeFaces = new SubShapeIndexMap()
      for (const face of capFaces) {
        for (const edge of explore(oc, scope, face, oc.TopAbs_ShapeEnum.TopAbs_EDGE)) {
          const cast = scope.track(oc.TopoDS.Edge_1(edge)) as OccSubShape
          if (edgeKey.get(cast) < 0) {
            edgeKey.set(cast, allEdges.length)
            allEdges.push(cast)
          }
        }
      }
      for (const face of resultFaces) {
        if (capFaces.some((cap) => same(cap, face))) continue
        const canon = cutFaceCanon.get(face)
        if (canon < 0) continue
        for (const edge of explore(oc, scope, face, oc.TopAbs_ShapeEnum.TopAbs_EDGE)) {
          const cast = scope.track(oc.TopoDS.Edge_1(edge)) as OccSubShape
          const key = edgeKey.get(cast)
          if (key >= 0 && edgeFaces.get(cast) < 0) edgeFaces.set(cast, canon)
        }
      }

      const bodyIndex = tables.length
      const partRegions: DvpRegion[] = []
      const required = new Set<number>()
      for (const face of capFaces) {
        for (const loops of readCapFace(oc, scope, face, edgeFaces, axes)) {
          for (const loop of loops) {
            for (const curve of loop.curves) {
              const render = cutTable.faceByCanon[curve.face]
              if (render !== undefined && render >= 0) required.add(render)
            }
          }
          partRegions.push({ body: bodyIndex, loops })
        }
      }
      if (partRegions.length === 0) continue
      shapes.push(cutShape)
      tables.push({ ...cutTable, bodyIndex })
      regions.push(...partRegions)
      requiredFaces.push(required)
    }
  }
  return { shapes, tables, regions, requiredFaces }
}
