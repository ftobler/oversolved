/**
 * Canonical sub-shape incidence for one body: faces, edges and vertices in
 * canonical order plus the maps between them.
 *
 * Extracted from `moveFaceTweak.ts` unchanged (the move-face tests are the
 * guard). `TopExp::MapShapesAndAncestors` is not bound by the pinned OCCT
 * release, so the maps are built from the canonical arrays; a consumer that
 * needs only the canonical edge/face index pairs uses `edgeFaceIndices`.
 */

import type { DisposeScope } from './disposeScope'
import type { OccModule, OccShape, OccSubShape } from './occTypes'
import { SubShapeIndexMap, SubShapeMap as IdentityMap } from './subshapeIdentity'
import { canonicalEdges, canonicalFaces, canonicalVertices } from './partNames'

export interface Incidence {
  faces: OccSubShape[]
  edges: OccSubShape[]
  vertices: OccSubShape[]
  edgesOfFace: IdentityMap<OccSubShape[]>
  facesOfEdge: IdentityMap<OccSubShape[]>
  verticesOfEdge: IdentityMap<OccSubShape[]>
  edgesOfVertex: IdentityMap<OccSubShape[]>
  facesOfVertex: IdentityMap<OccSubShape[]>
  verticesOfFace: (face: OccSubShape) => OccSubShape[]
}

export function buildIncidence(oc: OccModule, scope: DisposeScope, part: OccShape): Incidence {
  const faces = canonicalFaces(oc, scope, part)
  const edges = canonicalEdges(oc, scope, part)
  const vertices = canonicalVertices(oc, scope, part)
  const edgesOfFace = new IdentityMap<OccSubShape[]>()
  const facesOfEdge = new IdentityMap<OccSubShape[]>()
  const verticesOfEdge = new IdentityMap<OccSubShape[]>()
  const edgesOfVertex = new IdentityMap<OccSubShape[]>()
  const facesOfVertex = new IdentityMap<OccSubShape[]>()
  const push = <T>(map: IdentityMap<T[]>, key: OccSubShape, value: T): void => {
    const list = map.get(key)
    if (list === undefined) map.set(key, [value])
    else list.push(value)
  }
  const addFace = (face: OccSubShape, edge: OccSubShape): void => {
    push(edgesOfFace, face, edge)
    push(facesOfEdge, edge, face)
  }
  const addVertex = (edge: OccSubShape, vertex: OccSubShape): void => {
    push(verticesOfEdge, edge, vertex)
    push(edgesOfVertex, vertex, edge)
  }
  for (const face of faces) {
    for (const edge of canonicalEdges(oc, scope, face)) addFace(face, edge)
  }
  for (const edge of edges) {
    for (const vertex of canonicalVertices(oc, scope, edge)) addVertex(edge, vertex)
  }
  // facesOfVertex from the edge incidence, not a scan: every face of a vertex
  // owns one of its edges.
  for (const vertex of vertices) {
    const list: OccSubShape[] = []
    for (const edge of edgesOfVertex.get(vertex) ?? []) {
      for (const face of facesOfEdge.get(edge) ?? []) {
        if (!list.some((f) => f.IsSame(face))) list.push(face)
      }
    }
    facesOfVertex.set(vertex, list)
  }
  const verticesOfFace = (face: OccSubShape): OccSubShape[] => {
    const out: OccSubShape[] = []
    for (const edge of edgesOfFace.get(face) ?? []) {
      for (const vertex of verticesOfEdge.get(edge) ?? []) {
        if (!out.some((v) => v.IsSame(vertex))) out.push(vertex)
      }
    }
    return out
  }
  return { faces, edges, vertices, edgesOfFace, facesOfEdge, verticesOfEdge, edgesOfVertex, facesOfVertex, verticesOfFace }
}

/**
 * For each canonical edge, the canonical indices of its one or two adjacent
 * faces. The wire wants exactly this pair, without walking the maps twice.
 */
export function edgeFaceIndices(
  inc: Incidence,
  faces: readonly OccSubShape[],
  edges: readonly OccSubShape[],
): [number, number?][] {
  const faceIndex = new SubShapeIndexMap()
  faces.forEach((f, i) => faceIndex.set(f, i))
  return edges.map((edge) => {
    const indices: number[] = []
    for (const face of inc.facesOfEdge.get(edge) ?? []) {
      const i = faceIndex.get(face as OccSubShape)
      if (i >= 0 && !indices.includes(i)) indices.push(i)
    }
    return indices.length > 1 ? [indices[0], indices[1]] : [indices[0] ?? -1]
  })
}
