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
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import { canonicalEdges, canonicalFaces, canonicalIndex } from '../occ/partNames'
import { readFaceFacts, type FaceFact } from '../occ/faceFacts'
import { readSolidVertices } from '../occ/primitives'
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
  // The assembly instance handle path this body was placed at, null for a part.
  instancePath: string | null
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
  // A seam edge query -> the render face rows whose `face_seam_queries` list it.
  // A seam is the face meeting itself, so one edge can belong to two faces; the
  // encoder tries each candidate when it asks whether the seam is a silhouette.
  seamFaces: ReadonlyMap<string, readonly number[]>
  // Render edge index -> the canonical indices of the faces it bounds (into
  // `faceFacts`). The tangent-outline relabel asks whether one of them meets
  // the viewer edge-on along the edge.
  edgeFaces: readonly (readonly number[])[]
  // Set where a local cut changed the body: the HLR ran on another shape than
  // the rows above describe, and some rows have nothing left of them.
  drawn?: DrawnShape
  goneEdges?: ReadonlySet<number>
  goneFaces?: ReadonlySet<number>
}

/** The way from the canonical numbers of a locally cut shape to the rows of its
 *  source body. */
export interface DrawnShape {
  // Canonical index in the cut shape -> render row of the source body, or -1.
  edgeByCanon: Int32Array
  faceByCanon: Int32Array
  // Canonical edges drawn as the break line, and those not drawn at all: a
  // region draws the outline of a cut face.
  breakEdges: ReadonlySet<number>
  cutEdges: ReadonlySet<number>
  // Canonical edges that run inside one face of the source body, a piece of its
  // seam or a split the boolean left there. Drawn only where they are that
  // face's outline.
  innerEdges: ReadonlyMap<number, InnerEdge>
  // Canonical edges of real length that no row was found for.
  lostEdges: ReadonlySet<number>
  // Canonical faces the border left standing. They are seen edge-on.
  wallFaces: ReadonlySet<number>
}

export interface InnerEdge {
  // Canonical index of the face in the source body, as `faceFacts` counts.
  face: number
  // The piece itself. The seam it may once have been part of runs on elsewhere.
  geom: EdgeData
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
  mesh?: { face_queries?: readonly string[]; face_seam_queries?: readonly (readonly string[])[] }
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
export interface SourceTableOptions {
  // The assembly instance handle path, when the body was placed.
  instancePath?: string | null
  // The part's local body. When set, `solid` is the placed copy: geometry and
  // facts come from the placed body, while queries come from the local payload
  // through the canonical index both shapes share.
  sourceSolid?: OccShape
}

function canonToRender(rows: readonly { canon: number }[], canonicalCount: number, label: string): Int32Array {
  const byCanon = new Int32Array(canonicalCount).fill(-1)
  rows.forEach((row, index) => {
    if (row.canon >= byCanon.length) {
      throw new Error(`${label} canon ${row.canon} is outside ${byCanon.length}`)
    }
    byCanon[row.canon] = index
  })
  return byCanon
}

/**
 * Edge-face adjacency read off the shape itself: each canonical face's edges,
 * looked up in the canonical edge index, give every render edge the canonical
 * faces it bounds. Read on the shape the HLR runs on, so a placed or cut body
 * gets its own adjacency.
 */
export function edgeFaceAdjacency(
  oc: OccModule,
  scope: DisposeScope,
  canonEdges: readonly OccSubShape[],
  canonFaces: readonly OccSubShape[],
  edgeByCanon: Int32Array,
  renderEdgeCount: number,
): number[][] {
  const edgeCanon = canonicalIndex(canonEdges)
  const out: number[][] = Array.from({ length: renderEdgeCount }, () => [])
  canonFaces.forEach((face, faceCanon) => {
    const explorer = scope.track(new oc.TopExp_Explorer_2(face, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
    for (; explorer.More(); explorer.Next()) {
      const edge = scope.track(oc.TopoDS.Edge_1(scope.track(explorer.Current()))) as OccSubShape
      const canon = edgeCanon.get(edge)
      const render = canon >= 0 ? edgeByCanon[canon] : -1
      if (render < 0 || render >= renderEdgeCount) continue
      if (!out[render].includes(faceCanon)) out[render].push(faceCanon)
    }
  })
  return out
}

function renderToCanon(rows: readonly { canon: number }[]): Int32Array {
  const out = new Int32Array(rows.length)
  rows.forEach((row, index) => { out[index] = row.canon })
  return out
}

/**
 * Build the maps for one body. Throws when a body's render payload is missing:
 * a body with no minted queries cannot be projected with identity, and
 * guessing a query from geometry is forbidden (R4).
 *
 * A placed assembly body keeps the part's local queries but reads its geometry
 * (and analytic face facts, vertices) off the world-space copy, so every DVP
 * table value is in the frame the HLR ran in.
 */
export function sourceTableForBody(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  part: BodySourcePayload,
  bodyIndex: number,
  options: SourceTableOptions = {},
): BodySourceTable {
  assertSourceRowsNamed(part.id, part)
  const sourceEdges = part.edges ?? []
  const sourceEdgeQueries = part.edge_queries ?? []
  if (sourceEdges.length !== sourceEdgeQueries.length) {
    throw new Error(`projection: body ${part.id} has ${sourceEdges.length} edges but ${sourceEdgeQueries.length} edge queries`)
  }
  const sourceFaceQueries = part.mesh?.face_queries ?? []
  if (sourceFaceQueries.length === 0) {
    throw new Error(`projection: body ${part.id} has no face queries; it cannot be projected with identity`)
  }
  const sourceVertices = part.vertices ?? []
  const vertexQueries = part.vertex_queries ?? []
  if (sourceVertices.length !== vertexQueries.length) {
    throw new Error(`projection: body ${part.id} has ${sourceVertices.length} vertices but ${vertexQueries.length} vertex queries`)
  }

  const sourceSolid = options.sourceSolid ?? solid
  const geometryEdgeRows = renderEdgeRows(oc, scope, solid)
  const sourceEdgeRows = sourceSolid === solid ? geometryEdgeRows : renderEdgeRows(oc, scope, sourceSolid)
  const solidEdges = canonicalEdges(oc, scope, solid)
  const solidFaces = canonicalFaces(oc, scope, solid)
  const edgeByCanon = canonToRender(
    geometryEdgeRows,
    solidEdges.length,
    `projection: body ${part.id} edge`,
  )
  const sourceEdgeByCanon = sourceSolid === solid
    ? edgeByCanon
    : canonToRender(
      sourceEdgeRows,
      canonicalEdges(oc, scope, sourceSolid).length,
      `projection: body ${part.id} source edge`,
    )
  const geometryEdgeCanon = renderToCanon(geometryEdgeRows)
  const edges = geometryEdgeRows.map(row => row.ed)
  const edgeQueries = geometryEdgeRows.map((_row, index) => {
    const sourceRow = sourceEdgeByCanon[geometryEdgeCanon[index]]
    if (sourceRow < 0) return ''
    return sourceEdgeQueries[sourceRow] ?? ''
  })
  // Hidden edge indices are source render indices; carry them to the placed
  // render order through the canonical index.
  const hiddenEdges = new Set<number>()
  for (const sourceIndex of part.hidden_edges ?? []) {
    const canon = sourceEdgeRows[sourceIndex]?.canon
    if (canon === undefined) continue
    const placed = edgeByCanon[canon]
    if (placed >= 0) hiddenEdges.add(placed)
  }

  const geometryFaceRows = renderFaceRows(oc, scope, solid)
  const sourceFaceRows = sourceSolid === solid ? geometryFaceRows : renderFaceRows(oc, scope, sourceSolid)
  const faceByCanon = canonToRender(
    geometryFaceRows,
    solidFaces.length,
    `projection: body ${part.id} face`,
  )
  const sourceFaceByCanon = sourceSolid === solid
    ? faceByCanon
    : canonToRender(
      sourceFaceRows,
      canonicalFaces(oc, scope, sourceSolid).length,
      `projection: body ${part.id} source face`,
    )
  const geometryFaceCanon = renderToCanon(geometryFaceRows)
  const faceQueries = geometryFaceRows.map((_row, index) => {
    const sourceRow = sourceFaceByCanon[geometryFaceCanon[index]]
    if (sourceRow < 0) return ''
    return sourceFaceQueries[sourceRow] ?? ''
  })
  // The source payload's seam lists are aligned with its own face queries. A
  // placed body reads phase-corrected geometry, so map a seam's query back to
  // the render face whose boundary walk reported it.
  const seamFaces = new Map<string, number[]>()
  const sourceSeams = part.mesh?.face_seam_queries ?? []
  geometryFaceRows.forEach((_row, render) => {
    const sourceRow = sourceFaceByCanon[geometryFaceCanon[render]]
    if (sourceRow < 0) return
    for (const query of sourceSeams[sourceRow] ?? []) {
      const rows = seamFaces.get(query)
      if (rows === undefined) seamFaces.set(query, [render])
      else rows.push(render)
    }
  })

  // Vertices are canonical order on both sides; a placed body is read from its
  // own shape so the DVP points are world coordinates.
  const vertices = sourceSolid === solid && part.vertices !== undefined
    ? sourceVertices
    : readSolidVertices(oc, scope, solid)

  return {
    bodyId: part.id,
    bodyIndex,
    instancePath: options.instancePath ?? null,
    edgeByCanon,
    faceByCanon,
    edges,
    edgeQueries,
    hiddenEdges,
    vertices,
    vertexQueries,
    hiddenVertices: new Set(part.hidden_vertices ?? []),
    faceQueries,
    // Face facts are in the canonical (explorer) order; the map above turns a
    // canonical index into the render row that carries them.
    faceFacts: readFaceFacts(oc, solid),
    seamFaces,
    edgeFaces: edgeFaceAdjacency(oc, scope, solidEdges, solidFaces, edgeByCanon, edges.length),
  }
}

