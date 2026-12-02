/**
 * The flat mesh wire (spine, K7): tessellate the flat solid and emit it in the
 * shape the renderer and the pick path already consume.
 *
 * The pick path indexes the FOLDED body's tessellation order, so
 * `triangle_to_face` is translated here: each flat face's construction UUID
 * (`faceSource`) is looked up in the folded mesh's `face_uuids`, and an outline
 * edge's UUID in the folded `edge_uuids`. A source the folded body no longer has
 * (possible only for an ended-frozen sheet) maps to -1, which draws but cannot
 * be picked.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule } from '../occ/occTypes'
import { assembleMesh, readShapeFaces, renderFaceRows } from '../occ/tessellation'
import type { EdgeData } from '../../types/cad'
import type { FlatSolid } from './flatSolid'
import type { RecognizedSheetState } from './sheetState'
import type { BendDirection, FlatCurve, Vec3 } from './sheetTypes'

export interface FlatMeshEdgeLine {
  bend: number
  kind: 'zone_start' | 'zone_end' | 'centre'
  direction: BendDirection
  a: Vec3
  b: Vec3
}

export interface FlatMeshFormMarker {
  form: number
  // A closed polyline on the top face, in body coordinates.
  outline: Vec3[]
  centre: Vec3
  // The flat plane's in-plane unit axes at the marker. The sheet's fixed frame
  // is not necessarily XY, so the cross is placed on its own plane rather than
  // on the world axes.
  xAxis: Vec3
  yAxis: Vec3
}

/** Everything the flat body needs to draw and be picked, in body coordinates.
 *  Plain data and typed arrays only: it crosses the worker wire by structured
 *  clone (and its buffers by transfer). */
export interface FlatMeshPayload {
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  // Per triangle: the folded body's tessellation face index, or -1.
  triangle_to_face: Int32Array
  // The flat silhouette edges (outer and hole outlines), for drawing and picking.
  edges: EdgeData[]
  // Per flat edge: the folded body's edge index, or -1.
  edge_to_index: Int32Array
  bendLines: FlatMeshEdgeLine[]
  formMarkers: FlatMeshFormMarker[]
}

/** The folded render result fields the flat mesh reads, kept structural so this
 *  module does not depend on the whole PartResult. */
export interface FoldedMeshRef {
  face_uuids?: (string | null)[]
  edge_uuids?: (string | null)[]
}

interface Mapper {
  toWorld: (u: number, v: number) => Vec3
  normal: Vec3
  xAxis: Vec3
}

function mapperOf(sheet: RecognizedSheetState): Mapper {
  const r = sheet.flat.fixed_frame.rot
  const t = sheet.flat.fixed_frame.trans
  // `fixed_frame` is world-to-flat; its inverse places a flat point in the body
  // (rotation rows are the flat axes, translation negated through them).
  const origin: Vec3 = [
    -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]),
    -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]),
    -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]),
  ]
  return {
    toWorld: (u, v) => [
      r[0] * u + r[3] * v + origin[0],
      r[1] * u + r[4] * v + origin[1],
      r[2] * u + r[5] * v + origin[2],
    ],
    normal: [r[6], r[7], r[8]],
    xAxis: [r[0], r[1], r[2]],
  }
}

function arcAngles(curve: Extract<FlatCurve, { kind: 'arc' }>): [number, number] {
  const span = Math.abs(curve.end_angle - curve.start_angle)
  if (span >= Math.PI * 2 - 1e-9) return [curve.start_angle, curve.start_angle + Math.PI * 2]
  const a0 = Math.min(curve.start_angle, curve.end_angle)
  const a1 = Math.max(curve.start_angle, curve.end_angle)
  return [a0, a1]
}

/** The silhouette edge of one flat curve, in body space. */
function flatEdgeData(curve: FlatCurve, mapper: Mapper): EdgeData {
  if (curve.kind === 'line') {
    return {
      kind: 'line',
      start: mapper.toWorld(curve.a[0], curve.a[1]),
      end: mapper.toWorld(curve.b[0], curve.b[1]),
    }
  }
  if (curve.kind === 'arc') {
    const [a0, a1] = arcAngles(curve)
    return {
      kind: 'arc',
      center: mapper.toWorld(curve.centre[0], curve.centre[1]),
      radius: curve.radius,
      axis: mapper.normal,
      x_axis: mapper.xAxis,
      angle_start: a0,
      angle_end: a1,
    }
  }
  return {
    kind: 'spline',
    points: curve.poles.map((pole) => mapper.toWorld(pole[0], pole[1])),
  }
}

/** Sample a flat loop into a closed body-space polyline for the form marker. */
function loopPolyline(loop: FlatCurve[], mapper: Mapper): Vec3[] {
  const points: Vec3[] = []
  for (const curve of loop) {
    if (curve.kind === 'line') {
      points.push(mapper.toWorld(curve.a[0], curve.a[1]))
      continue
    }
    if (curve.kind === 'arc') {
      const [a0, a1] = arcAngles(curve)
      const steps = Math.max(8, Math.ceil((a1 - a0) / (Math.PI / 16)))
      for (let i = 0; i < steps; i++) {
        const angle = a0 + ((a1 - a0) * i) / steps
        points.push(mapper.toWorld(
          curve.centre[0] + curve.radius * Math.cos(angle),
          curve.centre[1] + curve.radius * Math.sin(angle),
        ))
      }
      continue
    }
    for (const pole of curve.poles) points.push(mapper.toWorld(pole[0], pole[1]))
  }
  if (points.length > 0) points.push(points[0])
  return points
}

/** Build the wire payload from the flat solid and the folded body's render
 *  result. The tessellation is the part preset's (the render's default). */
export function buildFlatMesh(
  oc: OccModule,
  scope: DisposeScope,
  solid: FlatSolid,
  sheet: RecognizedSheetState,
  folded: FoldedMeshRef,
): FlatMeshPayload {
  const raw = readShapeFaces(oc, scope, solid.shape, 0.1, 0.1)
  const mesh = assembleMesh(raw)
  const rows = renderFaceRows(oc, scope, solid.shape)
  const foldedFaceIndex = new Map<string, number>()
  ;(folded.face_uuids ?? []).forEach((uuid, index) => {
    if (uuid !== null) foldedFaceIndex.set(uuid, index)
  })
  const foldedEdgeIndex = new Map<string, number>()
  ;(folded.edge_uuids ?? []).forEach((uuid, index) => {
    if (uuid !== null) foldedEdgeIndex.set(uuid, index)
  })
  const faceAtRender = (renderIndex: number): number => {
    const canon = rows[renderIndex]?.canon
    if (canon === undefined) return -1
    const source = solid.faceSource[canon] ?? ''
    if (source === '') return -1
    return foldedFaceIndex.get(source) ?? -1
  }

  const positions = new Float32Array(mesh.vertices.length * 3)
  mesh.vertices.forEach((vertex, index) => {
    positions[index * 3] = vertex[0]
    positions[index * 3 + 1] = vertex[1]
    positions[index * 3 + 2] = vertex[2]
  })
  const indices = new Uint32Array(mesh.faces.length * 3)
  mesh.faces.forEach((triangle, index) => {
    indices[index * 3] = triangle[0]
    indices[index * 3 + 1] = triangle[1]
    indices[index * 3 + 2] = triangle[2]
  })
  const triangleToFace = new Int32Array(mesh.triangle_to_face.length)
  mesh.triangle_to_face.forEach((renderFace, triangle) => {
    triangleToFace[triangle] = faceAtRender(renderFace)
  })
  // Flat shading: a triangle's own normal at each of its three vertices. The
  // flat solid is planar per face, so this is exact and needs no smoothing.
  const normals = new Float32Array(mesh.vertices.length * 3)
  mesh.faces.forEach(([a, b, c]) => {
    const pa = mesh.vertices[a]
    const pb = mesh.vertices[b]
    const pc = mesh.vertices[c]
    const ux = pb[0] - pa[0]
    const uy = pb[1] - pa[1]
    const uz = pb[2] - pa[2]
    const vx = pc[0] - pa[0]
    const vy = pc[1] - pa[1]
    const vz = pc[2] - pa[2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    for (const vertex of [a, b, c]) {
      normals[vertex * 3] = nx / len
      normals[vertex * 3 + 1] = ny / len
      normals[vertex * 3 + 2] = nz / len
    }
  })

  const mapper = mapperOf(sheet)
  const edges: EdgeData[] = []
  const edgeToIndex: number[] = []
  const outline: FlatCurve[] = [...sheet.flat.outer, ...sheet.flat.holes.flat()]
  for (const curve of outline) {
    edges.push(flatEdgeData(curve, mapper))
    const source = curve.source_edge
    edgeToIndex.push(source === null ? -1 : foldedEdgeIndex.get(source) ?? -1)
  }

  const bendLines: FlatMeshEdgeLine[] = sheet.flat.bend_lines.map((line) => {
    const bend = sheet.model.bends[line.bend]
    return {
      bend: line.bend,
      kind: line.kind,
      direction: bend?.direction ?? 'up',
      a: mapper.toWorld(line.a[0], line.a[1]),
      b: mapper.toWorld(line.b[0], line.b[1]),
    }
  })

  const formMarkers: FlatMeshFormMarker[] = sheet.flat.forms.map((form) => ({
    form: form.form,
    outline: loopPolyline(form.footprint, mapper),
    centre: mapper.toWorld(form.centre[0], form.centre[1]),
    xAxis: mapper.xAxis,
    // y = n x x completes the in-plane frame (x, y, n right-handed).
    yAxis: [
      mapper.normal[1] * mapper.xAxis[2] - mapper.normal[2] * mapper.xAxis[1],
      mapper.normal[2] * mapper.xAxis[0] - mapper.normal[0] * mapper.xAxis[2],
      mapper.normal[0] * mapper.xAxis[1] - mapper.normal[1] * mapper.xAxis[0],
    ],
  }))

  return {
    positions,
    normals,
    indices,
    triangle_to_face: triangleToFace,
    edges,
    edge_to_index: Int32Array.from(edgeToIndex),
    bendLines,
    formMarkers,
  }
}
