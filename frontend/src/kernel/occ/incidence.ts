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
  faces: OccShape[]
  edges: OccShape[]
  vertices: OccShape[]
  edgesOfFace: IdentityMap<OccShape[]>
  facesOfEdge: IdentityMap<OccShape[]>
  verticesOfEdge: IdentityMap<OccShape[]>
  edgesOfVertex: IdentityMap<OccShape[]>
  facesOfVertex: IdentityMap<OccShape[]>
  verticesOfFace: (face: OccShape) => OccShape[]
}

export function buildIncidence(oc: OccModule, scope: DisposeScope, part: OccShape): Incidence {
  const faces = canonicalFaces(oc, scope, part) as OccShape[]
  const edges = canonicalEdges(oc, scope, part) as OccShape[]
  const vertices = canonicalVertices(oc, scope, part) as OccShape[]
  const edgesOfFace = new IdentityMap<OccShape[]>()
  const facesOfEdge = new IdentityMap<OccShape[]>()
  const verticesOfEdge = new IdentityMap<OccShape[]>()
  const edgesOfVertex = new IdentityMap<OccShape[]>()
  const facesOfVertex = new IdentityMap<OccShape[]>()
  const push = <T>(map: IdentityMap<T[]>, key: OccSubShape, value: T): void => {
    const list = map.get(key)
    if (list === undefined) map.set(key, [value])
    else list.push(value)
  }
  const addFace = (face: OccShape, edge: OccShape): void => {
    push(edgesOfFace, face as OccSubShape, edge)
    push(facesOfEdge, edge as OccSubShape, face)
  }
  const addVertex = (edge: OccShape, vertex: OccShape): void => {
    push(verticesOfEdge, edge as OccSubShape, vertex)
    push(edgesOfVertex, vertex as OccSubShape, edge)
  }
  for (const face of faces) {
    for (const edge of canonicalEdges(oc, scope, face) as OccShape[]) addFace(face, edge)
  }
  for (const edge of edges) {
    for (const vertex of canonicalVertices(oc, scope, edge) as OccShape[]) addVertex(edge, vertex)
  }
  // facesOfVertex from the edge incidence, not a scan: every face of a vertex
  // owns one of its edges.
  for (const vertex of vertices) {
    const list: OccShape[] = []
    for (const edge of edgesOfVertex.get(vertex as OccSubShape) ?? []) {
      for (const face of facesOfEdge.get(edge as OccSubShape) ?? []) {
        if (!list.some((f) => (f as OccSubShape).IsSame(face as OccSubShape))) list.push(face)
      }
    }
    facesOfVertex.set(vertex as OccSubShape, list)
  }
  const verticesOfFace = (face: OccShape): OccShape[] => {
    const out: OccShape[] = []
    for (const edge of edgesOfFace.get(face as OccSubShape) ?? []) {
      for (const vertex of verticesOfEdge.get(edge as OccSubShape) ?? []) {
        if (!out.some((v) => (v as OccSubShape).IsSame(vertex as OccSubShape))) out.push(vertex)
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
