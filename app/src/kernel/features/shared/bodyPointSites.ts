// The body point sites an instance pattern can place a copy on, computed from
// one body's render payload (the same data the viewport and the select engine
// read) without OCC. Every site carries the stored query string a click would
// write and the point resolvePickTarget resolves for that query, so the
// checkerball orbs and the kernel agree on where a pick lands.
//
// The accepted sites are the body anchors an instance pattern reads: a vertex
// (its origin), a straight edge (its midpoint), a circular, arc or ellipse edge
// (its centre), a cylindrical or conical face (its pickTarget free-end axial
// point), and a flat face with one obvious outline point (a single full circle
// or a clean rectangle). A spline edge, another curved face, or a face with no
// such outline is not a point and has no site.

import type { EdgeData, EdgeDataLine, FaceData, PartResult } from '@/types/cad'
import { TOL_TOPOLOGY_MERGE } from '../../solverConstants'

export type Vec3 = [number, number, number]

/** One point site on a body: the stored query and the point it resolves to. */
export interface BodyPointSite {
  // The stored pick ref (the entity's ancestry query).
  ref: string
  // The element kind this site came from.
  kind: 'vertex' | 'edge' | 'face'
  // The resolved point, matching resolvePickTarget for this ref.
  point: Vec3
  // The outward normal for a face site, else null.
  normal: Vec3 | null
}

/** The point a face outline gives, or null when it has none: one full circle
 *  gives its centre; a clean rectangle gives the crossing of its diagonals.
 *  Both are read from the boundary edges, never the area centroid. Shared by
 *  the kernel pick table and this payload enumeration so they cannot drift. */
export function outlinePointOfEdges(geoms: readonly EdgeData[]): Vec3 | null {
  if (geoms.length === 1) {
    const only = geoms[0]
    return only.kind === 'circle' ? [only.center[0], only.center[1], only.center[2]] : null
  }
  if (geoms.length !== 4) return null
  const lines = geoms.filter((edge): edge is EdgeDataLine => edge.kind === 'line')
  if (lines.length !== 4) return null

  // Chain the four lines into the loop they must form: a corner is a shared
  // endpoint, and an outline that does not close is not one wire of four.
  const unused = lines.map((edge) => ({ start: [...edge.start] as Vec3, end: [...edge.end] as Vec3 }))
  const first = unused.shift()!
  const corners: Vec3[] = [first.start]
  let at = first.end
  while (unused.length > 0) {
    const next = unused.findIndex((line) => near(line.start, at) || near(line.end, at))
    if (next < 0) return null
    const line = unused.splice(next, 1)[0]
    corners.push(at)
    at = near(line.start, at) ? line.end : line.start
  }
  if (!near(at, corners[0])) return null

  const sides = corners.map((corner, i) => sub3(corners[(i + 1) % 4], corner))
  const lengths = sides.map(len3)
  const units = sides.map((side, i) => (lengths[i] > 0 ? side.map((c) => c / lengths[i]) as Vec3 : side))
  const nearlyEqual = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, a, b)
  // Opposite sides parallel and equal, adjacent sides perpendicular: a right
  // angled parallelogram, so its diagonals bisect at its centre.
  if (!nearlyEqual(lengths[0], lengths[2]) || !nearlyEqual(lengths[1], lengths[3])) return null
  if (Math.abs(dot3(units[0], units[2])) < 1 - 1e-6) return null
  if (Math.abs(dot3(units[1], units[3])) < 1 - 1e-6) return null
  if (Math.abs(dot3(units[0], units[1])) > 1e-6) return null
  return [
    (corners[0][0] + corners[2][0]) / 2,
    (corners[0][1] + corners[2][1]) / 2,
    (corners[0][2] + corners[2][2]) / 2,
  ]
}

/** The axial end a face's direction leaves from: the high end when the direction
 *  runs with the surface axis, the low end otherwise. Shared by the kernel and
 *  the payload site enumeration. */
export function axialEndPointOf(
  origin: Vec3,
  axis: Vec3,
  geoms: readonly EdgeData[],
  direction: Vec3,
): Vec3 | null {
  let low = Infinity
  let high = -Infinity
  for (const geom of geoms) {
    const point = edgeRepresentativePoint(geom)
    if (point === null) continue
    const t = (point[0] - origin[0]) * axis[0]
      + (point[1] - origin[1]) * axis[1]
      + (point[2] - origin[2]) * axis[2]
    low = Math.min(low, t)
    high = Math.max(high, t)
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null
  const withAxis = dot3(direction, axis) >= 0
  const t = withAxis ? high : low
  return [origin[0] + axis[0] * t, origin[1] + axis[1] * t, origin[2] + axis[2] * t]
}

function edgeRepresentativePoint(geom: EdgeData): Vec3 | null {
  if (geom.kind === 'circle' || geom.kind === 'arc' || geom.kind === 'ellipse') {
    return [geom.center[0], geom.center[1], geom.center[2]]
  }
  if (geom.kind === 'line') {
    return [
      (geom.start[0] + geom.end[0]) / 2,
      (geom.start[1] + geom.end[1]) / 2,
      (geom.start[2] + geom.end[2]) / 2,
    ]
  }
  return null
}

function near(a: readonly number[], b: readonly number[]): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= TOL_TOPOLOGY_MERGE
}

function sub3(a: readonly number[], b: readonly number[]): number[] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function len3(v: readonly number[]): number {
  return Math.hypot(v[0], v[1], v[2])
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function unit(v: readonly number[] | null | undefined): Vec3 | null {
  if (v === null || v === undefined) return null
  const len = Math.hypot(v[0], v[1], v[2])
  return len < 1e-12 ? null : [v[0] / len, v[1] / len, v[2] / len]
}

type FaceDatum = FaceData & { axis?: Vec3 }

function edgeGeomsByQuery(part: PartResult): Map<string, EdgeData> {
  const out = new Map<string, EdgeData>()
  const queries = part.edge_queries ?? []
  const edges = part.edges ?? []
  for (let i = 0; i < edges.length; i++) {
    const query = queries[i]
    if (query && !out.has(query)) out.set(query, edges[i])
  }
  return out
}

function faceBoundaryEdges(
  part: PartResult,
  faceIndex: number,
  edgeByQuery: Map<string, EdgeData>,
): EdgeData[] {
  const queries = part.mesh?.face_edge_queries?.[faceIndex] ?? []
  const seams = part.mesh?.face_seam_queries?.[faceIndex] ?? []
  const seen = new Set<string>()
  const out: EdgeData[] = []
  for (const query of [...queries, ...seams]) {
    if (seen.has(query)) continue
    seen.add(query)
    const edge = edgeByQuery.get(query)
    if (edge !== undefined) out.push(edge)
  }
  return out
}

function edgeGeomFor(part: PartResult, index: number): EdgeData | undefined {
  return part.edges?.[index]
}

function faceNeighboursOfEdge(
  part: PartResult,
  faceIndex: number,
  edgeQuery: string,
): number[] {
  const out: number[] = []
  const meshes = part.mesh?.face_edge_queries ?? []
  for (let i = 0; i < meshes.length; i++) {
    if (i === faceIndex) continue
    if (meshes[i].includes(edgeQuery)) out.push(i)
  }
  return out
}

function adjacentFaceNormal(part: PartResult, faceIndex: number): Vec3 | null {
  const normal = (part.mesh?.face_data?.[faceIndex] as FaceDatum | undefined)?.normal
  if (!normal) return null
  const len = Math.hypot(normal[0], normal[1], normal[2])
  return len < 1e-12 ? null : [normal[0], normal[1], normal[2]]
}

function axialFaceSite(
  part: PartResult,
  faceIndex: number,
  fd: FaceDatum,
  edgeByQuery: Map<string, EdgeData>,
): BodyPointSite | null {
  const frame = fd.surface_frame
  if (!frame) return null
  const origin: Vec3 = [frame.origin[0], frame.origin[1], frame.origin[2]]
  const axis = unit(frame.axis)
  if (axis === null) return null
  const boundaryQueries = [
    ...(part.mesh?.face_edge_queries?.[faceIndex] ?? []),
    ...(part.mesh?.face_seam_queries?.[faceIndex] ?? []),
  ]
  const seen = new Set<string>()
  const entries: { query: string; geom: EdgeData; t: number }[] = []
  for (const query of boundaryQueries) {
    if (seen.has(query)) continue
    seen.add(query)
    const geom = edgeByQuery.get(query)
    if (geom === undefined) continue
    const point = edgeRepresentativePoint(geom)
    if (point === null) continue
    const t = (point[0] - origin[0]) * axis[0]
      + (point[1] - origin[1]) * axis[1]
      + (point[2] - origin[2]) * axis[2]
    entries.push({ query, geom, t })
  }
  if (entries.length === 0) return null
  const low = entries.reduce((a, b) => (b.t < a.t ? b : a))
  const high = entries.reduce((a, b) => (b.t > a.t ? b : a))
  let direction = axis
  if (low !== high) {
    const lowFree = endIsFree(part, faceIndex, low.query, [-axis[0], -axis[1], -axis[2]])
    const highFree = endIsFree(part, faceIndex, high.query, axis)
    if (lowFree !== highFree) {
      direction = highFree ? axis : [-axis[0], -axis[1], -axis[2]]
    }
  }
  const geoms = entries.map((entry) => entry.geom)
  const point = axialEndPointOf(origin, axis, geoms, direction)
  if (point === null) return null
  const query = part.mesh?.face_queries?.[faceIndex] ?? ''
  if (!query) return null
  return { ref: query, kind: 'face', point, normal: direction }
}

function endIsFree(
  part: PartResult,
  faceIndex: number,
  edgeQuery: string,
  leaving: Vec3,
): boolean {
  return faceNeighboursOfEdge(part, faceIndex, edgeQuery).some((neighbour) => {
    const normal = adjacentFaceNormal(part, neighbour)
    return normal !== null && dot3(normal, leaving) > 1e-6
  })
}

function facePointSite(
  part: PartResult,
  faceIndex: number,
  edgeByQuery: Map<string, EdgeData>,
): BodyPointSite | null {
  const fd = part.mesh?.face_data?.[faceIndex] as FaceDatum | undefined
  const query = part.mesh?.face_queries?.[faceIndex] ?? ''
  if (!fd || !query) return null
  const surfaceType = fd.surface_type ?? 'face'
  if (surfaceType === 'cylinderface' || surfaceType === 'coneface') {
    return axialFaceSite(part, faceIndex, fd, edgeByQuery)
  }
  if (surfaceType !== 'flatface') return null
  const geoms = faceBoundaryEdges(part, faceIndex, edgeByQuery)
  const point = outlinePointOfEdges(geoms)
  if (point === null) return null
  const normal = unit(fd.normal)
  return { ref: query, kind: 'face', point, normal }
}

function edgePointSite(part: PartResult, edgeIndex: number): BodyPointSite | null {
  const query = part.edge_queries?.[edgeIndex] ?? ''
  if (!query || (part.hidden_edges ?? []).includes(edgeIndex)) return null
  const edge = edgeGeomFor(part, edgeIndex)
  if (!edge) return null
  if (edge.kind === 'line') {
    return {
      ref: query,
      kind: 'edge',
      point: [
        (edge.start[0] + edge.end[0]) / 2,
        (edge.start[1] + edge.end[1]) / 2,
        (edge.start[2] + edge.end[2]) / 2,
      ],
      normal: null,
    }
  }
  if (edge.kind === 'circle' || edge.kind === 'arc' || edge.kind === 'ellipse') {
    return { ref: query, kind: 'edge', point: [edge.center[0], edge.center[1], edge.center[2]], normal: null }
  }
  return null
}

function vertexPointSite(part: PartResult, vertexIndex: number): BodyPointSite | null {
  const query = part.vertex_queries?.[vertexIndex] ?? ''
  if (!query || (part.hidden_vertices ?? []).includes(vertexIndex)) return null
  const point = part.vertices?.[vertexIndex]
  if (!point || !point.every(Number.isFinite)) return null
  return { ref: query, kind: 'vertex', point: [point[0], point[1], point[2]], normal: null }
}

/** One body point site for a selector item, or null when the element is not a
 *  point site. Used by the selection aid rule so a selector resolves to the
 *  same point-nameable body elements the viewport offers. */
export function bodyPointSiteOf(
  part: PartResult,
  kind: 'vertex' | 'edge' | 'face',
  index: number,
): BodyPointSite | null {
  if (kind === 'vertex') return vertexPointSite(part, index)
  if (kind === 'edge') return edgePointSite(part, index)
  return facePointSite(part, index, edgeGeomsByQuery(part))
}

/** Every body point site of one body, in a stable order: vertices, edges, then
 *  faces. */
export function bodyPointSites(part: PartResult): BodyPointSite[] {
  const out: BodyPointSite[] = []
  const edgeByQuery = edgeGeomsByQuery(part)
  const vertexCount = Math.min(
    part.vertices?.length ?? 0,
    Math.max(part.vertex_queries?.length ?? 0, part.vertices?.length ?? 0),
  )
  for (let i = 0; i < vertexCount; i++) {
    const site = vertexPointSite(part, i)
    if (site !== null) out.push(site)
  }
  const edgeCount = Math.max(part.edges?.length ?? 0, part.edge_queries?.length ?? 0)
  for (let i = 0; i < edgeCount; i++) {
    const site = edgePointSite(part, i)
    if (site !== null) out.push(site)
  }
  const faceCount = Math.max(
    part.mesh?.face_data?.length ?? 0,
    part.mesh?.face_queries?.length ?? 0,
  )
  for (let i = 0; i < faceCount; i++) {
    const site = facePointSite(part, i, edgeByQuery)
    if (site !== null) out.push(site)
  }
  return out
}
