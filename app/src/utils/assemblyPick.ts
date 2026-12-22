// The ID-buffer geometry of an assembly scene, computed without a viewport.
//
// The part editor's Part3D registers its layers from `BodyResult` queries. An
// assembly has no queries: its entities are named positionally by the bundle
// (`assemblyEntityKey`), and the anchors they offer come from `entityAnchors`.
// So the registration payloads are built here, from the solved mesh payloads,
// and a thin component hands them to the pipeline.
//
// Every face, edge and vertex is registered, matable or not. A hit on an
// anchor-less entity must resolve to an empty candidate set (Stage 7's
// contract), and it can only do that if the entity has a pick id at all.

import { buildFaceBoundarySegments, lazyFaceTriangles, toNonIndexedPositions } from '@/utils/partGeometry'
import type { MeshPayload } from '@/kernel/solveAssembly'
import { assemblyEntityKey } from '@/utils/anchorCandidates'
import { assemblyPartId } from '@/utils/assemblyBodies'
import type { AnchorTable } from '@/utils/anchorGizmos'
import type { Mesh3D, Transform3D } from '@/types/cad'
import { buildIndexedCurveSegments } from '@/utils/edgeSampling'
import {
  relativeTransform,
  rotateVector,
  transformQuat,
  type Vec3,
} from '@/utils/transform3d'

export interface AssemblyPickPart {
  // The part instance this body belongs to; the offsetter keys its pose by it.
  handle: string
  // Registration key for all three layers; `assemblyBodyId` already scopes it by part.
  partKey: string
  faces: { positions: Float32Array; triangleToFace: Uint32Array; faceQueries: string[] } | null
  edges: { segmentPositions: Float32Array; segmentToEdge: Uint32Array; edgeQueries: string[] } | null
  vertices: {
    vertices: Vec3[]
    vertexQueries: string[]
    // The bundle's entity-anchor slot behind each entry, in order. The payload
    // is compacted (an anchor-less vertex has no position and no pick), so a
    // hidden-slot filter must read this, not the compacted position.
    slotIndices?: number[]
  } | null
  /** Per-face boundary-loop segments (6 floats per segment), keyed by face index.
   *  Absent for a face that produced no closed loop (degenerate/open tessellation). */
  faceBoundaries: Map<number, Float32Array> | null
  /** The body's sparse display-only indices (bundle `hiddenEdges` /
   *  `hiddenVertices`). `edges` and `vertices` stay whole so a seam an already
   *  authored mate names still highlights from the tree; only the ID layers skip
   *  them, through `pickEdgesForRegistration` / `pickVerticesForRegistration`. */
  hiddenEdges?: number[]
  hiddenVertices?: number[]
}

function faceCount(m: MeshPayload): number {
  let maxId = -1
  for (let i = 0; i < m.faceIdsPerTriangle.length; i++) {
    if (m.faceIdsPerTriangle[i] > maxId) maxId = m.faceIdsPerTriangle[i]
  }
  // `entityAnchors` is authoritative when present: a trailing face carrying no
  // triangles still owns an entity slot, and dropping it would shift nothing
  // but would leave that face unpickable.
  return Math.max(maxId + 1, m.entityAnchors?.faces.length ?? 0)
}

function buildFaces(handle: string, partIndex: number, m: MeshPayload): AssemblyPickPart['faces'] {
  if (m.indices.length === 0) return null
  const n = faceCount(m)
  if (n === 0) return null
  const faceQueries: string[] = []
  for (let i = 0; i < n; i++) faceQueries.push(assemblyEntityKey(handle, partIndex, 'face', i))
  return {
    positions: toNonIndexedPositions(m.vertices, m.indices),
    triangleToFace: m.faceIdsPerTriangle,
    faceQueries,
  }
}

/**
 * Part editor's boundary-loop algorithm (`buildFaceBoundarySegments`) needs the
 * original indexed mesh: an edge shared by exactly one triangle within a face is
 * on that face's boundary, and that count only works before the mesh gets
 * flattened into the non-indexed triangle soup `buildFaces` produces. So this
 * runs on the raw `MeshPayload`, ahead of that flattening, wrapped in a shim
 * matching the `Mesh3D` shape the shared algorithm expects.
 */
function buildFaceBoundaries(m: MeshPayload): AssemblyPickPart['faceBoundaries'] {
  if (m.indices.length === 0) return null
  const n = faceCount(m)
  if (n === 0) return null
  const mesh: Mesh3D = {
    vertices: m.vertices,
    faces: m.indices,
    triangle_to_face: Array.from(m.faceIdsPerTriangle),
  }
  // One grouping pass, shared by every face. Without it each face re-scans the
  // whole triangle list to find its own triangles, making the loop
  // O(faces x triangles) -- the shape that froze the UI on an imported assembly.
  const triangles = lazyFaceTriangles(mesh)
  const boundaries = new Map<number, Float32Array>()
  for (let i = 0; i < n; i++) {
    const segments = buildFaceBoundarySegments(mesh, i, triangles.get(i))
    if (segments.length > 0) boundaries.set(i, segments)
  }
  return boundaries.size > 0 ? boundaries : null
}

function buildEdges(handle: string, partIndex: number, m: MeshPayload): AssemblyPickPart['edges'] {
  const curves = m.edges ?? []
  if (curves.length === 0) return null
  const { positions, segmentToCurve } = buildIndexedCurveSegments(curves)
  if (positions.length === 0) return null
  return {
    segmentPositions: positions,
    segmentToEdge: segmentToCurve,
    edgeQueries: curves.map((_, i) => assemblyEntityKey(handle, partIndex, 'edge', i)),
  }
}

/**
 * The edge payload an ID layer registers, with every segment a hidden seam owns
 * removed. Segment -> edge indices are kept, so a segment of a later edge still
 * names its own entity. The drawn buffer and the selection overlay read the
 * unfiltered `AssemblyPickBody.edges`, which is what lets a tree-selected seam
 * still highlight.
 */
export function pickEdgesForRegistration(
  edges: AssemblyPickPart['edges'],
  hidden?: readonly number[],
): AssemblyPickPart['edges'] {
  if (!edges || !hidden || hidden.length === 0) return edges
  const hiddenSet = new Set(hidden)
  const kept: number[] = []
  for (let seg = 0; seg < edges.segmentToEdge.length; seg++) {
    if (!hiddenSet.has(edges.segmentToEdge[seg])) kept.push(seg)
  }
  if (kept.length === edges.segmentToEdge.length) return edges
  if (kept.length === 0) return null
  const segmentPositions = new Float32Array(kept.length * 6)
  const segmentToEdge = new Uint32Array(kept.length)
  kept.forEach((seg, i) => {
    segmentPositions.set(edges.segmentPositions.subarray(seg * 6, seg * 6 + 6), i * 6)
    segmentToEdge[i] = edges.segmentToEdge[seg]
  })
  return { segmentPositions, segmentToEdge, edgeQueries: edges.edgeQueries }
}

/** The vertex payload an ID layer registers, with hidden indices removed. The
 *  surviving vertices keep their own queries, so a pick still names its slot.
 *  `hidden` is in bundle slot space, which only `slotIndices` can map back. */
export function pickVerticesForRegistration(
  vertices: AssemblyPickPart['vertices'],
  hidden?: readonly number[],
): AssemblyPickPart['vertices'] {
  if (!vertices || !hidden || hidden.length === 0) return vertices
  const hiddenSet = new Set(hidden)
  const keptVertices: Vec3[] = []
  const keptQueries: string[] = []
  const keptSlots: number[] = []
  vertices.vertices.forEach((point, i) => {
    const slot = vertices.slotIndices?.[i] ?? i
    if (hiddenSet.has(slot)) return
    keptVertices.push(point)
    keptQueries.push(vertices.vertexQueries[i])
    keptSlots.push(slot)
  })
  if (keptVertices.length === 0) return null
  if (keptVertices.length === vertices.vertices.length) return vertices
  return { vertices: keptVertices, vertexQueries: keptQueries, slotIndices: keptSlots }
}

/**
 * Vertex positions come from the anchor table, not from the mesh: the bundle
 * never ships a B-rep vertex list, and a vertex anchor's `point` IS the vertex,
 * already carried into the solved pose. A vertex the extractor skipped has no
 * anchor and therefore no position, so it gets no pick id. It could not have
 * been mated anyway.
 */
function buildVertices(
  handle: string, partIndex: number, m: MeshPayload, anchors: Readonly<AnchorTable>,
): AssemblyPickPart['vertices'] {
  const slots = m.entityAnchors?.vertices
  if (!slots || slots.length === 0) return null
  const partAnchors = anchors[handle] ?? {}
  const vertices: Vec3[] = []
  const vertexQueries: string[] = []
  const slotIndices: number[] = []
  slots.forEach((anchorIds, index) => {
    const anchor = anchorIds.length > 0 ? partAnchors[anchorIds[0]] : undefined
    if (!anchor) return
    vertices.push([...anchor.point] as Vec3)
    vertexQueries.push(assemblyEntityKey(handle, partIndex, 'vertex', index))
    slotIndices.push(index)
  })
  if (vertices.length === 0) return null
  return { vertices, vertexQueries, slotIndices }
}

/** One registration payload per body of every part instance, in handle order. */
export function buildPickParts(
  parts: Record<string, MeshPayload[]>,
  anchors: Readonly<AnchorTable>,
): AssemblyPickPart[] {
  const out: AssemblyPickPart[] = []
  for (const [handle, meshes] of Object.entries(parts)) {
    meshes.forEach((m, partIndex) => {
      out.push({
        handle,
        partKey: assemblyPartId(handle, partIndex),
        faces: buildFaces(handle, partIndex, m),
        edges: buildEdges(handle, partIndex, m),
        vertices: buildVertices(handle, partIndex, m, anchors),
        faceBoundaries: buildFaceBoundaries(m),
        hiddenEdges: m.hiddenEdges,
        hiddenVertices: m.hiddenVertices,
      })
    })
  }
  return out
}

function offsetPositions(positions: Float32Array, t: Transform3D): Float32Array {
  const q = transformQuat(t)
  const out = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const r = rotateVector(q, [positions[i], positions[i + 1], positions[i + 2]])
    out[i] = r[0] + t.tx
    out[i + 1] = r[1] + t.ty
    out[i + 2] = r[2] + t.tz
  }
  return out
}

function offsetPoints(points: readonly Vec3[], t: Transform3D): Vec3[] {
  const q = transformQuat(t)
  return points.map(p => {
    const r = rotateVector(q, p)
    return [r[0] + t.tx, r[1] + t.ty, r[2] + t.tz] as Vec3
  })
}

function offsetPart(part: AssemblyPickPart, t: Transform3D): AssemblyPickPart {
  return {
    ...part,
    faces: part.faces ? { ...part.faces, positions: offsetPositions(part.faces.positions, t) } : null,
    edges: part.edges ? { ...part.edges, segmentPositions: offsetPositions(part.edges.segmentPositions, t) } : null,
    vertices: part.vertices ? { ...part.vertices, vertices: offsetPoints(part.vertices.vertices, t) } : null,
    faceBoundaries: part.faceBoundaries
      ? new Map([...part.faceBoundaries].map(([index, segs]) => [index, offsetPositions(segs, t)]))
      : null,
  }
}

// A pick snapshot is point/segment soup: a difference this small can never flip
// which primitive a pixel resolves to, so it is the same drawn placement. Kept
// separate from transformsEqual, whose 1 - eps^2 rounds to 1 in double precision
// and therefore demands a bit-exact dot product for a composed identity -- the
// at-rest case this short-circuit exists to catch.
const IDENTITY_OFFSET_EPS = 1e-6

function isIdentityOffset(t: Transform3D): boolean {
  return (
    Math.abs(t.tx) <= IDENTITY_OFFSET_EPS &&
    Math.abs(t.ty) <= IDENTITY_OFFSET_EPS &&
    Math.abs(t.tz) <= IDENTITY_OFFSET_EPS &&
    // qw = +/-1 with the vector part small is a rotation by a negligible angle;
    // the absolute value covers the quaternion double cover.
    Math.abs(1 - Math.abs(t.qw)) <= IDENTITY_OFFSET_EPS
  )
}

/**
 * The pick parts a click may land on: only the drawn ones (`drawnPartIds`). The
 * snapshot is baked per solve and a hide runs none, so the filter follows the eye
 * live. Kept parts stay the same objects, which is what lets a toggle register or
 * free one part instead of the whole scene.
 */
export function drawnPickParts(
  pickParts: AssemblyPickPart[],
  drawnIds: ReadonlySet<string>,
): AssemblyPickPart[] {
  const kept = pickParts.filter(part => drawnIds.has(part.partKey))
  return kept.length === pickParts.length ? pickParts : kept
}

/**
 * Translate a baked pick snapshot onto the drawn pose. Each body carries its
 * instance handle; its offset is the drawn pose relative to the pose the
 * snapshot was baked at. Parts already at their drawn pose are returned by
 * reference, so a settle re-registers only the parts that actually moved.
 */
export function offsetPickParts(
  pickParts: readonly AssemblyPickPart[],
  bakedPose: Readonly<Record<string, Transform3D>>,
  drawnPoses: Readonly<Record<string, Transform3D>>,
): AssemblyPickPart[] {
  return pickParts.map(part => {
    const baked = bakedPose[part.handle]
    const drawn = drawnPoses[part.handle]
    if (!baked || !drawn) return part
    const offset = relativeTransform(drawn, baked)
    if (isIdentityOffset(offset)) return part
    return offsetPart(part, offset)
  })
}
