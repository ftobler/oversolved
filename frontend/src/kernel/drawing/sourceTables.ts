/**
 * One built body's canonical index maps for the projection.
 *
 * The HLR helper numbers a segment's source in `TopExp::MapShapes` explorer
 * order, which is the kernel's canonical order (`occ/partNames.ts`). A drawing
 * never stores that index: it maps it to the body's render index and then to the
 * minted query at that index, so the projection speaks the same identity the
 * rest of the document does (architecture R4).
 *
 * Both maps are derived from the SAME walks naming uses: `renderEdgeRows` is
 * `readSolidEdges` sorted exactly as `solidToEdges` publishes, and
 * `renderFaceRows` is the flat-before-curved order `solidToMesh` and
 * `readShapeFaceMetadata` publish. Neither is a fresh explorer order of its own.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import { canonicalEdges, canonicalFaces } from '../occ/partNames'
import { readFaceFacts, type FaceFact } from '../occ/faceFacts'
import { renderEdgeRows, renderFaceRows } from '../occ/tessellation'
import type { EdgeData } from '../../types/cad'
import type { Vec3 } from './types'

/**
 * The per-body lookups a projection needs. Arrays stay aligned with the body's
 * own render payload: `edgeQueries[i]` names `edges[i]`, and `faceFacts` is in
 * canonical order so `faceByCanon[canon]` finds its render row.
 */
export interface BodySourceTable {
  bodyId: string
  // Position in the request's body list (the helper's `segShape`).
  bodyIndex: number
  // Canonical edge index -> body render edge index, -1 for a degenerated edge.
  edgeByCanon: Int32Array
  // Canonical face index -> body render face index.
  faceByCanon: Int32Array
  edges: readonly EdgeData[]
  edgeQueries: readonly string[]
  hiddenEdges: ReadonlySet<number>
  vertices: readonly Vec3[]
  vertexQueries: readonly string[]
  hiddenVertices: ReadonlySet<number>
  faceQueries: readonly string[]
  faceFacts: readonly FaceFact[]
}

/** The body fields the table reads, as the solve response carries them. */
export interface BodySourcePayload {
  id: string
  edges?: readonly EdgeData[]
  edge_queries?: readonly string[]
  hidden_edges?: readonly number[]
  vertices?: readonly Vec3[]
  vertex_queries?: readonly string[]
  hidden_vertices?: readonly number[]
  mesh?: { face_queries?: readonly string[] }
}

/**
 * Refuse a row that would be published with no minted query. An empty query is
 * what the body store pads in for a body with no `created_by`; such a row has
 * no identity, and drawing it would either be anonymous or tempt a geometry
 * fallback (R4). Hidden rows are not published, so they may stay unnamed.
 */
export function assertSourceRowsNamed(bodyId: string, part: BodySourcePayload): void {
  const hiddenEdges = new Set(part.hidden_edges ?? [])
  ;(part.edge_queries ?? []).forEach((query, index) => {
    if (hiddenEdges.has(index) || query !== '') return
    throw new Error(`projection: body ${bodyId} edge ${index} has no minted query; it cannot be projected with identity`)
  })
  const hiddenVertices = new Set(part.hidden_vertices ?? [])
  ;(part.vertex_queries ?? []).forEach((query, index) => {
    if (hiddenVertices.has(index) || query !== '') return
    throw new Error(`projection: body ${bodyId} vertex ${index} has no minted query; it cannot be projected with identity`)
  })
  ;(part.mesh?.face_queries ?? []).forEach((query, index) => {
    if (query !== '') return
    throw new Error(`projection: body ${bodyId} face ${index} has no minted query; it cannot be projected with identity`)
  })
}

/**
 * Build the maps for one body. Throws when a body's render payload is missing:
 * a body with no minted queries cannot be projected with identity, and
 * guessing a query from geometry is forbidden (R4).
 */
export function sourceTableForBody(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  part: BodySourcePayload,
  bodyIndex: number,
): BodySourceTable {
  assertSourceRowsNamed(part.id, part)
  const edges = part.edges ?? []
  const edgeQueries = part.edge_queries ?? []
  if (edges.length !== edgeQueries.length) {
    throw new Error(`projection: body ${part.id} has ${edges.length} edges but ${edgeQueries.length} edge queries`)
  }
  const faceQueries = part.mesh?.face_queries ?? []
  if (faceQueries.length === 0) {
    throw new Error(`projection: body ${part.id} has no face queries; it cannot be projected with identity`)
  }
  const vertices = part.vertices ?? []
  const vertexQueries = part.vertex_queries ?? []
  if (vertices.length !== vertexQueries.length) {
    throw new Error(`projection: body ${part.id} has ${vertices.length} vertices but ${vertexQueries.length} vertex queries`)
  }

  const edgeRows = renderEdgeRows(oc, scope, solid)
  if (edgeRows.length !== edges.length) {
    throw new Error(`projection: body ${part.id} reads ${edgeRows.length} edge rows for ${edges.length} render edges`)
  }
  const edgeByCanon = new Int32Array(canonicalEdges(oc, scope, solid).length).fill(-1)
  edgeRows.forEach((row, index) => {
    if (row.canon >= edgeByCanon.length) {
      throw new Error(`projection: body ${part.id} edge canon ${row.canon} is outside ${edgeByCanon.length}`)
    }
    edgeByCanon[row.canon] = index
  })

  const faceRows = renderFaceRows(oc, scope, solid)
  if (faceRows.length !== faceQueries.length) {
    throw new Error(`projection: body ${part.id} reads ${faceRows.length} face rows for ${faceQueries.length} face queries`)
  }
  const faceByCanon = new Int32Array(canonicalFaces(oc, scope, solid).length).fill(-1)
  faceRows.forEach((row, index) => {
    if (row.canon >= faceByCanon.length) {
      throw new Error(`projection: body ${part.id} face canon ${row.canon} is outside ${faceByCanon.length}`)
    }
    faceByCanon[row.canon] = index
  })

  return {
    bodyId: part.id,
    bodyIndex,
    edgeByCanon,
    faceByCanon,
    edges,
    edgeQueries,
    hiddenEdges: new Set(part.hidden_edges ?? []),
    vertices,
    vertexQueries,
    hiddenVertices: new Set(part.hidden_vertices ?? []),
    faceQueries,
    // Face facts are in the canonical (explorer) order; the map above turns a
    // canonical index into the render row that carries them.
    faceFacts: readFaceFacts(oc, solid),
  }
}

