// The assembly's display mesh for a flat instance (phase 5). The bundle carries
// the flat pattern in the assembly's millimetre frame; this extrudes its outer
// loop by the sheet thickness so an instance can show its blank at the solved
// pose. It is presentation only: the pick layers, mates and measurements keep
// reading the folded body.
//
// The flat is already a closed planar loop; holes are not cut in the display
// mesh (they would need a bridged triangulation), so a flat with holes draws as
// its outer blank. The DXF and the flat solid are the exact geometry.

import type { Mesh3D, EdgeData, Transform3D } from '@/types/cad'
import type { BundleSheet } from '@/kernel/partBundle'
import type { FlatCurve, Vec2, Vec3 } from '@/kernel/sheet/sheetTypes'
import { rotateVector, transformQuat } from '@/utils/transform3d'

function loopPoints(loop: FlatCurve[]): Vec2[] {
  const points: Vec2[] = []
  const push = (p: Vec2): void => {
    const last = points[points.length - 1]
    if (last !== undefined && Math.abs(last[0] - p[0]) < 1e-9 && Math.abs(last[1] - p[1]) < 1e-9) return
    points.push(p)
  }
  for (const curve of loop) {
    if (curve.kind === 'line') {
      push(curve.a)
      push(curve.b)
    } else if (curve.kind === 'arc') {
      const steps = Math.max(8, Math.ceil(Math.abs(curve.end_angle - curve.start_angle) / (Math.PI / 16)))
      for (let i = 0; i <= steps; i++) {
        const t = curve.start_angle + (curve.end_angle - curve.start_angle) * i / steps
        push([curve.centre[0] + curve.radius * Math.cos(t), curve.centre[1] + curve.radius * Math.sin(t)])
      }
    } else {
      for (const pole of curve.poles) push(pole)
    }
  }
  // A closed loop repeats its first point; ear clipping wants it once.
  const first = points[0]
  const last = points[points.length - 1]
  if (first !== undefined && last !== undefined
    && Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) {
    points.pop()
  }
  return points
}

function signedArea(poly: readonly Vec2[]): number {
  let sum = 0
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    sum += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]
  }
  return sum / 2
}

function pointInTriangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const sign = (p1: Vec2, p2: Vec2, p3: Vec2): number =>
    (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
  const d1 = sign(p, a, b)
  const d2 = sign(p, b, c)
  const d3 = sign(p, c, a)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

/** A simple ear-clipping triangulation of one simple polygon (concave is fine;
 *  a hole-less sheet blank). Returns index triples into the input. */
function triangulate(poly: readonly Vec2[]): [number, number, number][] {
  const n = poly.length
  if (n < 3) return []
  const indices = Array.from({ length: n }, (_, i) => i)
  const ccw = signedArea(poly) > 0
  const out: [number, number, number][] = []
  let guard = n * n
  while (indices.length > 3 && guard-- > 0) {
    let clipped = false
    for (let i = 0; i < indices.length; i++) {
      const i0 = indices[(i + indices.length - 1) % indices.length]
      const i1 = indices[i]
      const i2 = indices[(i + 1) % indices.length]
      const a = poly[i0]
      const b = poly[i1]
      const c = poly[i2]
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
      if (ccw ? cross <= 0 : cross >= 0) continue
      let contains = false
      for (const other of indices) {
        if (other === i0 || other === i1 || other === i2) continue
        if (pointInTriangle(poly[other], a, b, c)) {
          contains = true
          break
        }
      }
      if (contains) continue
      out.push(ccw ? [i0, i1, i2] : [i0, i2, i1])
      indices.splice(i, 1)
      clipped = true
      break
    }
    if (!clipped) break
  }
  if (indices.length === 3) {
    const [a, b, c] = indices
    const cross = (poly[b][0] - poly[a][0]) * (poly[c][1] - poly[a][1])
      - (poly[b][1] - poly[a][1]) * (poly[c][0] - poly[a][0])
    if (ccw && cross > 0) out.push([a, b, c])
    else if (!ccw && cross < 0) out.push([a, c, b])
  }
  return out
}

/** The flat plane's world frame: `fixed_frame` is world-to-flat, so its rows are
 *  the flat axes and the translation maps the other way. */
function flatFrame(sheet: BundleSheet): { toWorld: (u: number, v: number) => Vec3; normal: Vec3 } {
  const frame = sheet.flat.fixed_frame
  const r = frame.rot
  const t = frame.trans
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
  }
}

export interface FlatDisplay {
  mesh: Mesh3D
  edges: EdgeData[]
}

/** One sheet's blank as a triangle mesh: the outer loop extruded by `thickness`
 *  along the flat normal. */
export function flatDisplayMesh(sheet: BundleSheet): FlatDisplay {
  const poly = loopPoints(sheet.flat.outer)
  const tris = triangulate(poly)
  const frame = flatFrame(sheet)
  const t = sheet.thickness
  const toTop = (p: Vec2): Vec3 => frame.toWorld(p[0], p[1])
  const toBottom = (p: Vec2): Vec3 => {
    const w = frame.toWorld(p[0], p[1])
    return [w[0] - frame.normal[0] * t, w[1] - frame.normal[1] * t, w[2] - frame.normal[2] * t]
  }
  const vertices: [number, number, number][] = [
    ...poly.map(toTop),
    ...poly.map(toBottom),
  ]
  const n = poly.length
  const faces: [number, number, number][] = []
  for (const [a, b, c] of tris) {
    faces.push([a, b, c])
    faces.push([a + n, c + n, b + n])
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    faces.push([i, j, j + n])
    faces.push([i, j + n, i + n])
  }
  const edges: EdgeData[] = []
  for (let i = 0; i < n; i++) {
    edges.push({ kind: 'line', start: toTop(poly[i]), end: toTop(poly[(i + 1) % n]) })
  }
  return {
    mesh: { vertices, faces, triangle_to_face: faces.map(() => 0) },
    edges,
  }
}

/** The display mesh in world space: a flat is carried in the part's own frame
 *  (the bundle is built per part), while the solved instance pose is already
 *  baked into every folded body. The flat display has to take the same pose, or
 *  it would draw at the part origin. */
export function poseFlatDisplay(display: FlatDisplay, pose: Transform3D): FlatDisplay {
  const q = transformQuat(pose)
  const map = (p: Vec3): Vec3 => {
    const r = rotateVector(q, p)
    return [r[0] + pose.tx, r[1] + pose.ty, r[2] + pose.tz]
  }
  const mapEdge = (edge: EdgeData): EdgeData => {
    switch (edge.kind) {
      case 'line':
        return { ...edge, start: map(edge.start), end: map(edge.end) }
      case 'circle':
      case 'arc':
        return { ...edge, center: map(edge.center), axis: rotateVector(q, edge.axis), x_axis: rotateVector(q, edge.x_axis) }
      case 'ellipse':
        return { ...edge, center: map(edge.center), axis: rotateVector(q, edge.axis), x_axis: rotateVector(q, edge.x_axis) }
      case 'spline':
        return { ...edge, points: edge.points.map(map) }
    }
  }
  const mesh = display.mesh
  return {
    mesh: {
      ...mesh,
      vertices: (mesh.vertices as Vec3[]).map(map),
      faces: mesh.faces,
      triangle_to_face: mesh.triangle_to_face,
    },
    edges: display.edges.map(mapEdge),
  }
}
