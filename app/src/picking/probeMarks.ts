// PURE LOGIC -- no three.js, no React, no GL.
//
// Mark extraction: the probe's world-space pickables are derived from the same
// builder output the ID layers register, so the probe can never describe
// geometry the resolver's pixels were not drawn from. The ID layers own the
// GPU buffers; this module owns the probe-facing view of the same data.

import {
  sketchPointToWorld, type ProbePickableSource, type ProbePlane, type ProbeScreenSizedMark,
} from './sceneProbe'

export function pointPickable(
  layer: string, entityKey: string, point: readonly [number, number, number],
): ProbePickableSource {
  return { pickKey: entityKey, entityKey, layer, kind: 'point', points: [point] }
}

export function polylinePickable(
  layer: string, entityKey: string, points: ReadonlyArray<readonly [number, number, number]>,
  screenSized?: ProbeScreenSizedMark,
): ProbePickableSource {
  return {
    pickKey: entityKey, entityKey, layer, kind: 'polyline', points,
    ...(screenSized && { screenSized }),
  }
}

export function polygonPickable(
  layer: string, entityKey: string, points: ReadonlyArray<readonly [number, number, number]>,
): ProbePickableSource {
  return { pickKey: entityKey, entityKey, layer, kind: 'polygon', points }
}

/**
 * How a publisher that hands the ID layers per-primitive pick keys gives the
 * probe the same ones. The B-rep layers allocate by `bodyKey#layer#index`
 * (`primitivePickKey`) while the record's entityKey stays the ancestral query,
 * so a probe mark joined to a real resolve hit needs both halves: the query for
 * the selection, the key for which primitive of a shared query it is.
 */
export interface MarkPickKeys {
  pickKeyFor?: (primitiveIndex: number) => string
}

/**
 * One point pickable per vertex/query pair, skipping non-finite positions the
 * way `VertexIdLayer` does before it allocates an id, and skipping the body's
 * hidden seam vertices it also skips: a vertex nothing draws must not be a mark
 * a probe read reports. Co-located sketch point-group members are all kept so
 * the probe sees every query the pick layer registers.
 */
export function pointPickables(
  layer: string,
  vertices: ReadonlyArray<readonly [number, number, number]>,
  vertexQueries: ReadonlyArray<string>,
  opts?: MarkPickKeys & { hiddenIndices?: ReadonlySet<number> },
): ProbePickableSource[] {
  const out: ProbePickableSource[] = []
  for (let i = 0; i < vertices.length; i++) {
    const query = vertexQueries[i]
    if (query === undefined) continue
    if (opts?.hiddenIndices?.has(i)) continue
    const v = vertices[i]
    if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) continue
    out.push({ ...pointPickable(layer, query, v), pickKey: opts?.pickKeyFor?.(i) ?? query })
  }
  return out
}

/**
 * Group an edge layer's segment soup into one polyline per edge, in edge-seen
 * order. Consecutive segment endpoints that coincide are collapsed, which is
 * what turns a sampled circle's 64 segments into one 65-point ring.
 */
export function polylinePickables(
  layer: string,
  edgeQueries: ReadonlyArray<string>,
  segmentPositions: ArrayLike<number>,
  segmentToEdge: ArrayLike<number>,
  opts?: MarkPickKeys,
): ProbePickableSource[] {
  const pointsByEdge = new Map<number, [number, number, number][]>()
  const numSegments = Math.floor(segmentPositions.length / 6)
  for (let s = 0; s < numSegments; s++) {
    const edge = segmentToEdge[s]
    if (edgeQueries[edge] === undefined) continue
    const base = s * 6
    const a: [number, number, number] = [segmentPositions[base], segmentPositions[base + 1], segmentPositions[base + 2]]
    const b: [number, number, number] = [segmentPositions[base + 3], segmentPositions[base + 4], segmentPositions[base + 5]]
    if (![...a, ...b].every(Number.isFinite)) continue
    let pts = pointsByEdge.get(edge)
    if (!pts) { pts = []; pointsByEdge.set(edge, pts) }
    appendPointIfNew(pts, a)
    appendPointIfNew(pts, b)
  }
  const out: ProbePickableSource[] = []
  for (const [edge, points] of pointsByEdge) {
    const query = edgeQueries[edge]
    out.push({
      pickKey: opts?.pickKeyFor?.(edge) ?? query,
      entityKey: query,
      layer,
      kind: 'polyline',
      points,
    })
  }
  return out
}

function appendPointIfNew(
  pts: [number, number, number][], p: readonly [number, number, number],
): void {
  const last = pts[pts.length - 1]
  if (last && last[0] === p[0] && last[1] === p[1] && last[2] === p[2]) return
  pts.push([p[0], p[1], p[2]])
}

export interface ProbeSurfaceOutline {
  query: string
  // Outer boundary in sketch-local 2D coordinates.
  outline: ReadonlyArray<readonly [number, number]>
}

/**
 * One polygon pickable per surface outline, transformed to world space. Holes
 * are not published in phase 1: the visible surface fill is holed, but the
 * probe's area coverage is only used for ordering and gross reach, so the
 * outer ring is the exact shape where it matters (the boundary) and an
 * accepted approximation inside a hole.
 */
export function polygonPickables(
  layer: string,
  surfaces: ReadonlyArray<ProbeSurfaceOutline>,
  plane: ProbePlane | null,
): ProbePickableSource[] {
  const out: ProbePickableSource[] = []
  for (const surface of surfaces) {
    if (surface.outline.length < 3) continue
    out.push(polygonPickable(
      layer,
      surface.query,
      surface.outline.map(([x, y]) => sketchPointToWorld(plane, x, y)),
    ))
  }
  return out
}

/**
 * One point mark per drawable B-rep face, at the centroid of that face's
 * LARGEST triangle.
 *
 * The aim point has to lie ON the face, and a centroid of the face's whole
 * vertex set does not: an annular face's vertex mean falls in the hole, and a
 * curved face's falls off its own surface. A triangle's centroid is always
 * inside that triangle, and a triangle is the surface the ID pass actually
 * rasterized, so every aim point is a point a click there can resolve.
 *
 * Triangles are filtered exactly as `FaceIdLayer` filters them: non-finite
 * positions and faces with no query are not drawn, so they are not marks.
 * `pickKeyFor` mints the layer's per-primitive key (`bodyKey#face#index`), the
 * index the allocator keyed the id on.
 */
export function facePickables(
  layer: string,
  positions: ArrayLike<number>,
  triangleToFace: ArrayLike<number>,
  faceQueries: ReadonlyArray<string>,
  opts?: MarkPickKeys,
): ProbePickableSource[] {
  const numTris = Math.floor(positions.length / 9)
  const best = new Map<number, { area: number; centroid: [number, number, number] }>()
  for (let tri = 0; tri < numTris; tri++) {
    const base = tri * 9
    const face = triangleToFace[tri]
    if (face === undefined) continue
    if (faceQueries[face] === undefined) continue
    let finite = true
    for (let i = 0; i < 9; i++) {
      if (!Number.isFinite(positions[base + i])) { finite = false; break }
    }
    if (!finite) continue
    const ax = positions[base], ay = positions[base + 1], az = positions[base + 2]
    const bx = positions[base + 3], by = positions[base + 4], bz = positions[base + 5]
    const cx = positions[base + 6], cy = positions[base + 7], cz = positions[base + 8]
    // Double the triangle area: the comparison is what matters, not the scale,
    // and the square root would only cost precision.
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    const prev = best.get(face)
    if (prev !== undefined && prev.area >= area) continue
    best.set(face, {
      area,
      centroid: [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3],
    })
  }
  return [...best.keys()].sort((a, b) => a - b).map(face => {
    const query = faceQueries[face]
    return {
      pickKey: opts?.pickKeyFor?.(face) ?? query,
      entityKey: query,
      layer,
      kind: 'point' as const,
      points: [best.get(face)!.centroid],
    }
  })
}
