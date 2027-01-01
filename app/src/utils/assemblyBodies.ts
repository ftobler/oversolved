// Bridge the anchor solver's per-part mesh payloads into the `BodyResult` dict
// the viewport's getBodiesToRender already consumes (partUtils.ts). Pure and
// viewport-free: the transforms are already baked into the vertices worker-side,
// so this is a relabelling, not geometry work.

import type { PartResult, MateAnchorDescriptor, MateRef } from '@/types/cad'
import type { BundleFaceFact, BundleThreadFace, EdgeCurve, EntityAnchorIndex } from '@/kernel/partBundle'
import type { MeshPayload } from '@/kernel/solveAssembly'
import {
  assemblyBuiltinEntityKey,
  assemblyEntityKey,
  refKey,
  type AssemblyEntityKind,
  type EntityMateRefs,
} from '@/utils/anchorCandidates'
import {
  ASSEMBLY_BUILTIN_IDS,
  ASSEMBLY_HANDLE,
} from '@/utils/assemblyBuiltins'

// Part ids are scoped by part handle, so two instances of the same part never
// collide in the flat dict.
export function assemblyPartId(handle: string, index: number): string {
  return `${handle}:body_${index}`
}

export function toPartResults(parts: Record<string, MeshPayload[]>): Record<string, PartResult> {
  const out: Record<string, PartResult> = {}
  for (const [handle, meshes] of Object.entries(parts)) {
    meshes.forEach((m, i) => {
      const id = assemblyPartId(handle, i)
      out[id] = {
        id,
        created_by: handle,
        modified_by: [],
        mesh: { vertices: m.vertices, faces: m.indices },
        ...(m.leafPath !== undefined && { leaf_path: m.leafPath }),
        ...(m.leafBody !== undefined && { leaf_body: m.leafBody }),
        ...(m.partId !== undefined && { leaf_part_id: m.partId }),
        ...(m.look !== undefined && { display_look: m.look }),
      }
    })
  }
  return out
}

/**
 * The bundle's analytic edges, under the same body ids `toBodyResults` mints.
 * They ride beside the `BodyResult` dict rather than in it: `BodyResult.edges`
 * is the part editor's `EdgeData`, a different shape, and round-tripping an
 * `EdgeCurve` through it would buy nothing but a lossy conversion.
 *
 * A hidden seam is dropped here, for the beauty pass only: the pick payload
 * (`assemblyPick.buildEdges`) keeps the whole curve list so a tree-selected
 * seam can still draw its highlight, and its ID registration applies the same
 * skip separately.
 */
export function toEdgeCurves(parts: Record<string, MeshPayload[]>): Record<string, EdgeCurve[]> {
  const out: Record<string, EdgeCurve[]> = {}
  for (const [handle, meshes] of Object.entries(parts)) {
    meshes.forEach((m, i) => {
      const edges = m.edges ?? []
      const hidden = m.hiddenEdges
      out[assemblyPartId(handle, i)] = hidden && hidden.length > 0
        ? edges.filter((_edge, index) => !hidden.includes(index))
        : edges
    })
  }
  return out
}

/**
 * One body's tapped bore faces in the solved pose, with the per-triangle face
 * index their `face` numbers name (the render mesh carries no
 * `triangle_to_face`, so it rides here).
 */
export interface AssemblyThreadFaces {
  threads: BundleThreadFace[]
  faceIds: Uint32Array
}

/**
 * The tapped bores of every solved body, under the same body ids
 * `toPartResults` mints. Like `toEdgeCurves` it sits beside the `BodyResult`
 * dict, not inside it. A body with no tapped face has no entry.
 */
export function toThreadFaces(parts: Record<string, MeshPayload[]>): Record<string, AssemblyThreadFaces> {
  const out: Record<string, AssemblyThreadFaces> = {}
  for (const [handle, meshes] of Object.entries(parts)) {
    meshes.forEach((m, i) => {
      if (!m.threads || m.threads.length === 0) return
      out[assemblyPartId(handle, i)] = { threads: m.threads, faceIds: m.faceIdsPerTriangle }
    })
  }
  return out
}

/** The analytic bundle facts one solved body offers a measurement. */
export interface AssemblyEntityFacts {
  // The UNFILTERED edge list: `adapters/bundle` addresses an edge by its bundle
  // index, and the beauty-pass `edgeCurves` above has the hidden seams dropped.
  edges: EdgeCurve[]
  faces?: BundleFaceFact[]
}

/**
 * The measurement facts of every solved body, under the same body ids
 * `toPartResults` mints. The mesh payload already carries them in the solved
 * pose, so this is a relabelling beside `toEdgeCurves`, not geometry work.
 */
export function toEntityFacts(parts: Record<string, MeshPayload[]>): Record<string, AssemblyEntityFacts> {
  const out: Record<string, AssemblyEntityFacts> = {}
  for (const [handle, meshes] of Object.entries(parts)) {
    meshes.forEach((m, i) => {
      out[assemblyPartId(handle, i)] = {
        edges: m.edges ?? [],
        ...(m.faces && { faces: m.faces }),
      }
    })
  }
  return out
}

const ENTITY_SLOTS: [AssemblyEntityKind, keyof EntityAnchorIndex][] = [
  ['face', 'faces'],
  ['edge', 'edges'],
  ['vertex', 'vertices'],
]

/**
 * The pick-side lookup Stage 7 resolves candidates through: every entity of
 * every part instance, plus the assembly's own built-ins, mapped to the mate
 * references it offers.
 *
 * The built-ins are matable ground (fasten a part's base to the assembly Top
 * plane), so they belong in the same table as part geometry. The pick path must
 * not care which side of the `ASSEMBLY_HANDLE` split a reference came from.
 * A bundle built before Stage 7 carries no `entityAnchors`; its parts simply
 * offer no picks until the part is rebuilt at a new rev.
 *
 * `anchorDescriptors` is the authoring-only descriptor table keyed like the
 * anchors payload. When present it stamps each part ref with the identity its
 * id was minted from, so a committed mate can re-resolve after a geom_hash
 * move; built-ins carry none (their ids are static).
 */
export function buildEntityMateRefs(
  parts: Record<string, MeshPayload[]>,
  anchorDescriptors?: Record<string, Record<string, MateAnchorDescriptor>>,
): EntityMateRefs {
  const out: EntityMateRefs = {}
  for (const id of ASSEMBLY_BUILTIN_IDS) {
    out[assemblyBuiltinEntityKey(id)] = [{ part: ASSEMBLY_HANDLE, anchor: id }]
  }
  for (const [handle, meshes] of Object.entries(parts)) {
    meshes.forEach((m, partIndex) => {
      if (!m.entityAnchors) return
      for (const [kind, slot] of ENTITY_SLOTS) {
        m.entityAnchors[slot].forEach((anchorIds, index) => {
          if (anchorIds.length === 0) return  // not matable; no pick id at all
          out[assemblyEntityKey(handle, partIndex, kind, index)] =
            mateRefsFor(handle, anchorIds, anchorDescriptors)
        })
      }
    })
  }
  return out
}

/** Stamp the authoring descriptor onto every ref for one entity's anchors. */
function mateRefsFor(
  handle: string,
  anchorIds: readonly string[],
  anchorDescriptors?: Record<string, Record<string, MateAnchorDescriptor>>,
): MateRef[] {
  return anchorIds.map(anchor => {
    const descriptor = anchorDescriptors?.[handle]?.[anchor]
    return descriptor ? { part: handle, anchor, anchor_descriptor: descriptor } : { part: handle, anchor }
  })
}

/** Append `refs` into `out`, skipping a reference already present in `seen`. */
function appendUniqueRefs(out: MateRef[], seen: Set<string>, refs: readonly MateRef[]): void {
  for (const ref of refs) {
    const key = refKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
}

/**
 * The hover-reveal table: entity key -> every reference its hover draws, kept
 * apart from `buildEntityMateRefs` because the pick/measure/highlight readers
 * treat the mate table as ref -> owning entity. Hovering a face reveals its own
 * anchor plus its boundary edges' anchors and the corner vertices (through the
 * aligned `edgeVertices`), so the user can aim an edge or corner orb with the
 * Shift latch; hovering an edge reveals its own anchors and its two endpoints.
 * The first revealed ref is the default candidate, which wears the hover cue
 * while unlatched.
 *
 * A hidden seam or hidden vertex never enters the reveal, matching the ID
 * layers; an entity that ends up with no ref is omitted. On a bundle cached
 * before `edgeVertices` existed a face reveals its own and edge refs only,
 * never guessed corners.
 */
export function buildEntityRevealRefs(
  parts: Record<string, MeshPayload[]>,
  anchorDescriptors?: Record<string, Record<string, MateAnchorDescriptor>>,
): EntityMateRefs {
  const out: EntityMateRefs = {}
  for (const id of ASSEMBLY_BUILTIN_IDS) {
    out[assemblyBuiltinEntityKey(id)] = [{ part: ASSEMBLY_HANDLE, anchor: id }]
  }
  for (const [handle, meshes] of Object.entries(parts)) {
    meshes.forEach((m, partIndex) => {
      const index = m.entityAnchors
      if (!index) return
      const hiddenEdges = new Set(m.hiddenEdges ?? [])
      const hiddenVertices = new Set(m.hiddenVertices ?? [])
      const edgeOwnRefs = (edgeIndex: number): MateRef[] => {
        if (edgeIndex < 0 || edgeIndex >= index.edges.length || hiddenEdges.has(edgeIndex)) return []
        return mateRefsFor(handle, index.edges[edgeIndex], anchorDescriptors)
      }
      const vertexRefs = (vertexIndex: number): MateRef[] => {
        if (vertexIndex < 0 || vertexIndex >= index.vertices.length || hiddenVertices.has(vertexIndex)) return []
        return mateRefsFor(handle, index.vertices[vertexIndex], anchorDescriptors)
      }

      // Faces: own anchor, boundary edge anchors in walk order, then corner
      // vertex anchors in the order the walk first reaches them.
      index.faces.forEach((anchorIds, faceIndex) => {
        const refs: MateRef[] = []
        const seen = new Set<string>()
        appendUniqueRefs(refs, seen, mateRefsFor(handle, anchorIds, anchorDescriptors))
        const walk = m.faces?.[faceIndex]?.face_edges ?? []
        const visibleEdges = walk.filter(edgeIndex => !hiddenEdges.has(edgeIndex))
        for (const edgeIndex of visibleEdges) {
          appendUniqueRefs(refs, seen, edgeOwnRefs(edgeIndex))
        }
        if (m.edgeVertices !== undefined) {
          for (const edgeIndex of visibleEdges) {
            const ends = m.edgeVertices[edgeIndex]
            if (!ends) continue
            appendUniqueRefs(refs, seen, vertexRefs(ends[0]))
            appendUniqueRefs(refs, seen, vertexRefs(ends[1]))
          }
        }
        if (refs.length > 0) out[assemblyEntityKey(handle, partIndex, 'face', faceIndex)] = refs
      })

      // Edges: own anchors (a line midpoint, a circle or full ellipse centre, an
      // open arc's or ellipse's centre then midpoint), then the two end vertices.
      index.edges.forEach((anchorIds, edgeIndex) => {
        if (hiddenEdges.has(edgeIndex)) return
        const refs: MateRef[] = []
        const seen = new Set<string>()
        appendUniqueRefs(refs, seen, mateRefsFor(handle, anchorIds, anchorDescriptors))
        const ends = m.edgeVertices?.[edgeIndex]
        if (ends) {
          appendUniqueRefs(refs, seen, vertexRefs(ends[0]))
          appendUniqueRefs(refs, seen, vertexRefs(ends[1]))
        }
        if (refs.length > 0) out[assemblyEntityKey(handle, partIndex, 'edge', edgeIndex)] = refs
      })

      // Vertices offer only their own point anchor.
      index.vertices.forEach((anchorIds, vertexIndex) => {
        if (hiddenVertices.has(vertexIndex)) return
        const refs = mateRefsFor(handle, anchorIds, anchorDescriptors)
        if (refs.length > 0) out[assemblyEntityKey(handle, partIndex, 'vertex', vertexIndex)] = refs
      })
    })
  }
  return out
}
