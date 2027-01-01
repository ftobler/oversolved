/**
 * Iterates a solid's faces, tessellates each one (cadquery-exact, see `tessellateFace`),
 * computes per-face centroid/normal/area/surface type, sorts faces flat-before-curved by
 * (normal, centroid) so a later curved feature can never shift a flat face's index, and
 * assembles the flat vertex/triangle arrays plus `triangle_to_face`.
 */

import { DisposeScope } from './disposeScope'
import { HandleTable, type OccHandle } from './handleTable'
import type { OccModule, OccShape, OccSubShape } from './occTypes'
import {
  edgeToGeom,
  faceAxialRange,
  readEdgeSamplePoints,
  readSolidEdges,
  readSolidVertices,
  SubShapeDedup,
  SubShapeIndexMap,
  faceArea,
  tessellateFace,
  type EdgeSortKey,
  type SurfaceFrame,
  type SurfaceType,
  type Vec3,
} from './primitives'
import { faceSortKey, compareFaceSortKeys, type FaceSortItem } from './shapes'
import { geometryClassifiers } from '../geomHash'
import { assertAligned, canonicalEdges, canonicalFaces, canonicalIndex, canonicalVertices } from './partNames'
import { elementCreator, namedElementCreator, type NewIndexSets } from './modifierAttribution'
import { deriveVertexUuid, siblingKeys } from '../constructionName'
import { shapeNormalFrame, normalizedWorldKey, type NormalFrame } from './constructionLineage'
import { buildFaceQuery } from '../faceQuery'
import { isKernelTrap } from '../errors'
import { readEdgeEnds, type FaceNamesOfPart } from './edgeEnds'
import { classifyFaceEdges } from './moveFace'
import { emitWithTiesTagged, type QueryParts } from '../tiedQuery'
import { ref, makeAncestryQuery, constructionUuidToken, lineageTokens } from '../query'
import type { EdgeData } from '@/types/cad'
import { timePhase } from './phaseTimer'
import { readFaceFacts, assertFactCount, factAt, factNormal, type FaceFact } from './faceFacts'
import { createFaceBoundsCache, faceBoundsExact } from './faceBoundsExact'
import type { Bounds3 } from './curveBounds'

export interface FaceDatum {
  centroid: Vec3
  normal: Vec3
  // The exact B-rep face area (BRepGProp), present only on the render pass.
  // Absent on the mesh-free metadata pass and on meshes built with
  // `computeArea: false`; consumers must treat absence as unknown, never zero.
  area?: number
  surface_type: SurfaceType
  classifiers?: string[]
  // Additive: the curved-surface rotation
  // axis, distinct from `normal` (which is radial on a cylinder/cone). Absent
  // for a plane (normal already IS the axis) and for a bundle built before this
  // field existed -- the anchor extractor falls back to no-anchor, never to
  // `normal`, when this is missing on a curved face.
  surface_frame?: SurfaceFrame
  // Cylinder axis direction; set for cylinderface only (circular-array axis picks).
  axis?: Vec3
  // Axial extent of a cylinder/cone/torus face along its surface frame axis,
  // relative to the frame origin. The metadata pass leaves these absent.
  axial_lo?: number
  axial_hi?: number
  // Exact world bounds of the face from the B-rep, absent on a face whose
  // bounds could not be proven and on the metadata pass.
  bounds?: Bounds3
}

export interface TessMesh {
  vertices: Vec3[]
  faces: [number, number, number][]
  face_data: FaceDatum[]
  triangle_to_face: number[]
  face_queries: string[]
  // The construction UUID minted into face_queries[i] (null where none). The
  // registrar reads this rather than re-deriving it, so the query a face
  // carries and the element it is registered as agree by construction.
  face_uuids?: (string | null)[]
  // The feature each face is registered under: the last modifier for a face it
  // created, else the body's creator.
  face_created_by?: string[]
  // Per-face boundary edge ancestry queries, aligned with `face_queries`.
  face_edge_queries?: string[][]
  // Per-face seam edge queries: an edge the face meets twice (a full cylinder's
  // lateral seam). Aligned with `face_edge_queries`; an open shell's free edge
  // is met once and appears in neither seam list. Absent on a body decoded
  // before this field existed, where the selector falls back to a face-list count.
  face_seam_queries?: string[][]
  is_fallback: boolean
}

interface TessellateOptions {
  deflection?: number
  angularDeflection?: number
}

/** One face's tessellated geometry plus the metadata the mesh assembly needs. */
export interface RawFaceGeom {
  vertices: Vec3[]
  triangles: [number, number, number][]
  centroid: Vec3
  normal: Vec3
  surfaceType: SurfaceType
  surfaceFrame: SurfaceFrame | null
  // Exact B-rep face area from `faceArea`, present iff `readShapeFaces` ran
  // with `computeArea: true`. Absent when the caller never reads area (STL,
  // flat pattern); consumers must treat absence as unknown, never zero.
  area?: number
  // Cylinder axis direction; set for cylinderface only (circular-array axis picks).
  axis?: Vec3
  // Axial extent of a cylinder/cone/torus face along its surface frame axis,
  // relative to the frame origin. Computed only on the render pass.
  axial_lo?: number
  axial_hi?: number
  // Exact world bounds from the B-rep, computed only when the read asks for
  // them (the render mesh pass, not flatMesh/stepIo).
  bounds?: Bounds3
  // The face's position in the shape's canonical order (occ/partNames.ts),
  // which indexes the body's `face_uuids`. Never leaves the worker; always set
  // by `readShapeFaces`, optional only for hand-built mesh fixtures.
  canon?: number
}

/**
 * Canonical index of each face an explorer walk visits, in visit order. The
 * canonical order is that walk deduped by IsSame, so a repeat visit (a face
 * shared by two solids of a shell-only shape) maps to its first index.
 */
function canonicalCounter(): (face: OccSubShape) => number {
  const seen = new SubShapeIndexMap()
  let next = 0
  return (face) => {
    const at = seen.get(face)
    if (at >= 0) return at
    seen.set(face, next)
    return next++
  }
}

/** How many canonical faces a `readShapeFaces` walk saw (its distinct `canon`s). */
function canonicalCount(raw: readonly { canon?: number }[]): number {
  let n = 0
  for (const r of raw) if (r.canon !== undefined && r.canon >= n) n = r.canon + 1
  return n
}

/** Options shared by the face readers. `computeArea` belongs to the exact-area
 *  change; `computeBounds` gates the B-rep face bounds, on for the render mesh
 *  pass and off for the flat-mesh and STL writers that never read them. */
export interface ShapeFaceOptions {
  computeArea?: boolean
  computeBounds?: boolean
}

/** Mirror of `_sort_shape_faces`: tessellate + classify every face (unsorted). */
export function readShapeFaces(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  deflection: number,
  angularDeflection: number,
  known?: readonly FaceFact[],
  options?: ShapeFaceOptions,
): RawFaceGeom[] {
  const E = oc.TopAbs_ShapeEnum
  // One bulk read for every face's facts, in the explorer order the loop
  // below walks (faceFacts.ts), unless the caller already holds it.
  const facts = known ?? timePhase('mesh.faceFacts', () => readFaceFacts(oc, solid))
  const computeArea = options?.computeArea ?? true
  const exp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_FACE, E.TopAbs_SHAPE))
  const raw: RawFaceGeom[] = []
  const canonOf = canonicalCounter()
  const computeBounds = options?.computeBounds !== false
  // Spline edge bounds are cached by edge identity across the faces of one
  // readShapeFaces call; the mesh pass and the edge pass run in separate
  // scopes, so each evaluates the shared wire edges separately.
  const boundsCache = computeBounds ? createFaceBoundsCache() : null
  for (let i = 0; exp.More(); exp.Next(), i++) {
    const face = scope.track(oc.TopoDS.Face_1(exp.Current()))
    const canon = canonOf(face as OccSubShape)
    const { vertices, triangles } = timePhase('mesh.triangulate', () =>
      tessellateFace(oc, scope, face, deflection, angularDeflection))
    const fact = factAt(facts, i)
    const axial = fact.surfaceType === 'cylinderface'
      || fact.surfaceType === 'coneface'
      || fact.surfaceType === 'torusface'
      ? faceAxialRange(oc, scope, face)
      : null
    let bounds: Bounds3 | undefined
    if (computeBounds) {
      // Independent of tessellateFace so a zero-triangle face keeps bounds. A
      // per-face failure omits only this face's bounds; it never aborts the
      // whole read.
      try {
        bounds = faceBoundsExact(oc, scope, face, fact.surfaceType, boundsCache) ?? undefined
      } catch (e) {
        if (isKernelTrap(e)) throw e
      }
    }
    raw.push({
      vertices,
      triangles,
      centroid: fact.centroid,
      // Refused at this face, as the per-face reader did, so the faces before
      // it are meshed exactly as they were.
      normal: factNormal(fact),
      surfaceType: fact.surfaceType,
      surfaceFrame: fact.surfaceFrame,
      ...(computeArea && { area: timePhase('mesh.faceArea', () => faceArea(oc, scope, face)) }),
      // A degenerate cylinder axis is null; fold to undefined so the optional
      // field stays absent instead of carrying a null.
      axis: fact.cylinderAxis ?? undefined,
      ...(axial && { axial_lo: axial.lo, axial_hi: axial.hi }),
      ...(bounds !== undefined && { bounds }),
      canon,
    })
  }
  assertFactCount(facts, raw.length)
  return raw
}

/** Mirror of `_append_face_triangles`: append one face's triangles to the accumulators. */
function appendFaceTriangles(
  allVertices: Vec3[],
  allFaces: [number, number, number][],
  triangleToFace: number[],
  faceIdx: number,
  verts: Vec3[],
  tris: [number, number, number][],
): void {
  const offset = allVertices.length
  for (const v of verts) allVertices.push(v)
  for (const tri of tris) {
    const i0 = offset + tri[0]
    const i1 = offset + tri[1]
    const i2 = offset + tri[2]
    allFaces.push([i0, i1, i2])
    triangleToFace.push(faceIdx)
  }
}

/**
 * Pure mesh assembly from per-face tessellations (no OCC). Sorts faces
 * flat-before-curved by (normal, centroid), then flattens into the
 * vertex/triangle arrays + `triangle_to_face`, mirroring
 * `_tessellate_and_assemble_faces`. Exposed for always-on unit testing.
 */
export function assembleMesh(rawFaces: RawFaceGeom[]): TessMesh {
  return assembleMeshKeeping(rawFaces).mesh
}

/** `assembleMesh`, plus the raw face behind each `face_data` entry, index for index. */
function assembleMeshKeeping(rawFaces: RawFaceGeom[]): { mesh: TessMesh; sorted: RawFaceGeom[] } {
  const sorted = [...rawFaces].sort((a, b) => {
    const ka = faceSortKey(a as FaceSortItem)
    const kb = faceSortKey(b as FaceSortItem)
    return compareFaceSortKeys(ka, kb)
  })

  const vertices: Vec3[] = []
  const faces: [number, number, number][] = []
  const triangleToFace: number[] = []
  const faceData: FaceDatum[] = []

  // Every B-rep face gets a `faceData` slot, a face that tessellates to nothing
  // (a sliver below the deflection) included: it is a slot with no triangles.
  // The mesh-free `readShapeFaceMetadata` numbers faces the same way and the
  // builder registers `@body/faceN` off that numbering, so dropping the empty
  // face here would shift every later render face index one below its
  // registered one, and picks, `face_queries[i]` and the registrar would name
  // different faces by the same index.
  sorted.forEach((rf, faceIdx) => {
    appendFaceTriangles(
      vertices,
      faces,
      triangleToFace,
      faceIdx,
      rf.vertices,
      rf.triangles,
    )
    faceData.push({
      centroid: rf.centroid,
      normal: rf.normal,
      area: rf.area,
      surface_type: rf.surfaceType,
      surface_frame: rf.surfaceFrame ?? undefined,
      axis: rf.axis,
      ...(rf.axial_lo !== undefined && rf.axial_hi !== undefined
        ? { axial_lo: rf.axial_lo, axial_hi: rf.axial_hi }
        : {}),
      ...(rf.bounds !== undefined ? { bounds: rf.bounds } : {}),
    })
  })

  return {
    mesh: { vertices, faces, face_data: faceData, triangle_to_face: triangleToFace, face_queries: [], is_fallback: false },
    sorted,
  }
}

// Edge samples per curved edge feeding the body AABB. Lines contribute only
// their endpoints; 16 is ample to capture a circular edge's extent and is
// validated against the mesh-AABB result on a cylinder (see tessellation tests).
const SAMPLES_PER_EDGE = 16

/**
 * Edge-sampled B-rep bounding box: the AABB over the solid's vertices UNION
 * samples along its edges (`readEdgeSamplePoints`). Mesh-free, so identification
 * (`cls_*` classifiers on both faces and edges) can be computed without the
 * render tessellation. Unifies the body frame that faces and edges classify
 * against -- previously faces used the mesh-vertex box and edges used the
 * vertex-only box, which disagreed on curved bodies. On a cylinder the circular
 * edges sample the full diameter so this matches the old mesh box; it degrades
 * only on edgeless bulging surfaces (a full sphere), absorbed by the classifier
 * tolerance. Exact bounds are available (`BRepBndLib.AddOptimal`, used by the
 * measure record), but this frame stays edge-sampled on purpose: identification
 * runs on every solve and the classifiers only need a stable, cheap frame.
 */
export function partFrame(oc: OccModule, scope: DisposeScope, solid: OccShape): { center: Vec3; half: Vec3 } {
  // The two point sets are folded separately, never concatenated: an imported
  // STEP assembly has tens of thousands of edges, and `push(...samples)` passes
  // one argument per point, which overflows the call stack well before the
  // geometry itself is a problem. That threw a RangeError out of every
  // identification path, and `tessellateParts`/`extractBrepMetadata` swallow a
  // per-body throw, so the whole import silently rendered as nothing.
  return partFrameFromPoints(
    readSolidVertices(oc, scope, solid),
    readEdgeSamplePoints(oc, scope, solid, SAMPLES_PER_EDGE),
  )
}

interface SolidMeshOptions extends TessellateOptions {
  createdBy?: string
  partId?: string
  profileQueries?: string[] | null
  faceAncestry?: Record<string, string[]> | null
  // A cap face's identification net (Part.face_cap_ancestry): read where a face
  // has no `faceAncestry` entry, so a cap still carries its producing profile.
  faceCapAncestry?: Record<string, string[]> | null
  // The body's face UUIDs in the solid's canonical order (Part.face_uuids).
  faceUuids?: (string | null)[] | null
  // UUID -> the feature that minted it (Part.face_owner), for a face a later
  // modifier reshaped without recreating it.
  faceOwner?: Record<string, string> | null
  // What the body's last modifier created (Part.brep_new) and the modifier
  // history, for the per-face creator.
  newElements?: NewIndexSets | null
  modifiedBy?: string[]
  // This solid's face facts (readFaceFacts), when the caller already read them
  // for another pass over the same solid; read here otherwise.
  faceFacts?: readonly FaceFact[]
}

/** Per canonical face, the feature it is attributed to (modifierAttribution.ts). */
function faceCreators(oc: OccModule, scope: DisposeScope, solid: OccShape, opts: SolidMeshOptions): string[] {
  const createdBy = opts.createdBy ?? ''
  return canonicalFaces(oc, scope, solid).map((_f, i) =>
    namedElementCreator(
      opts.faceUuids?.[i] ?? null, opts.faceOwner,
      opts.newElements?.faces.has(i) ?? false, createdBy, opts.modifiedBy,
    ))
}

/** The uuid of the face at canonical index `canon`, or null. */
function faceUuidAt(opts: SolidMeshOptions, canon: number | undefined): string | null {
  return canon === undefined ? null : (opts.faceUuids?.[canon] ?? null)
}

/**
 * Tessellate a solid (held in `table` under `handle`) to a mesh. Mirrors
 * `solid_to_mesh`: per-face tessellation, flat-before-curved face ordering,
 * `triangle_to_face` mapping, per-face geometry in `face_data`, plus the
 * ancestry `face_queries` and spatial `classifiers` wired here.
 */
export function solidToMesh(
  oc: OccModule,
  table: HandleTable,
  handle: OccHandle,
  opts: SolidMeshOptions = {},
): TessMesh {
  const deflection = opts.deflection ?? 0.1
  const angularDeflection = opts.angularDeflection ?? 0.1
  const solid = table.get(handle)
  const scope = new DisposeScope()
  try {
    // Render tessellation is a function of the B-rep and the deflection only.
    // BRepMesh_IncrementalMesh keeps an existing triangulation that is finer
    // than the request, so a solver sampling mesh (for example representativePoints
    // in defeatureWedge) left on a face would survive here and make the body
    // render differently from a copied body whose copyShape/transform copy
    // dropped the mesh. That breaks the provenance mesh-reuse proof, so
    // discard any prior triangulation before meshing.
    oc.BRepTools.Clean(solid)
    const raw = readShapeFaces(oc, scope, solid, deflection, angularDeflection, opts.faceFacts)
    assertAligned(canonicalCount(raw), opts.faceUuids, `${opts.partId ?? 'solid'} faces`)
    const { mesh, sorted } = assembleMeshKeeping(raw)
    const { center, half } = partFrame(oc, scope, solid)
    const faceQueries: string[] = []
    const faceUuids: (string | null)[] = []
    const creators = faceCreators(oc, scope, solid, opts)
    const faceCreatedBy: string[] = []
    for (let faceIdx = 0; faceIdx < mesh.face_data.length; faceIdx++) {
      const fd = mesh.face_data[faceIdx]
      const uuid = faceUuidAt(opts, sorted[faceIdx].canon)
      faceUuids.push(uuid)
      const creator = creators[sorted[faceIdx].canon ?? -1] ?? opts.createdBy ?? ''
      faceCreatedBy.push(creator)
      const { classifiers, query } = classifyFace(
        faceIdx, fd.centroid, fd.surface_type, center, half, opts, uuid, creator,
      )
      fd.classifiers = classifiers
      // Push a placeholder even when `buildFaceQuery` returns null, so
      // `face_queries[i]` always lines up with `face_data[i]`.
      // `extractBodyAnchors` zips the two by index; a shorter `face_queries`
      // would shift every anchor past the gap onto the WRONG face's geometry
      // instead of just skipping the one face with no query. An empty string
      // is a safe placeholder: `uuidTokenOfQuery('')` returns null,
      // so that face is (correctly) skipped, same as it would have been.
      faceQueries.push(query ?? '')
    }
    mesh.face_queries = faceQueries
    mesh.face_uuids = faceUuids
    mesh.face_created_by = faceCreatedBy
    return mesh
  } finally {
    scope.dispose()
  }
}

// Spatial classifier + ancestry query for one face, given the body frame and
// the face's construction UUID. The single source of truth for both the render
// mesh (which adds triangles and exact GProp area) and
// `readShapeFaceMetadata` (which adds neither), so identification is computed
// identically whether or not the face was triangulated. `creator` is the
// face's attributed feature (`faceCreators`), the same one the registrar
// records, so the query's ancestral net matches it.
function classifyFace(
  faceIdx: number,
  centroid: Vec3,
  surfaceType: SurfaceType,
  center: Vec3,
  half: Vec3,
  opts: SolidMeshOptions,
  uuid: string | null,
  creator: string,
): { classifiers: string[]; query: string | null } {
  const classifiers = geometryClassifiers(centroid, center, half)
  // A face with no name has no tokens of its own; its body's profile stays the
  // separate argument, because buildFaceQuery has to know it names no one face.
  const ancestorTokens = uuid
    ? lineageTokens(opts.faceAncestry?.[uuid], opts.faceCapAncestry?.[uuid], opts.profileQueries)
    : null
  const query = buildFaceQuery(
    opts.createdBy ? creator : undefined,
    opts.partId,
    faceIdx,
    surfaceType,
    uuid ? null : opts.profileQueries,
    ancestorTokens,
    classifiers,
    uuid,
  )
  return { classifiers, query }
}

/**
 * Mesh-free face identification: per-face centroid/normal/surface_type +
 * classifiers + ancestry `face_queries`, in the SAME flat-before-curved
 * `(normal, centroid)` order the render mesh uses, with NO `tessellateFace`.
 * This is the "eyes only" half -- the builder registers B-rep face ancestry from
 * this in the feature loop, so the expensive triangulation happens once,
 * post-loop, for rendering only. `face_data.area` is absent here: the exact
 * B-rep area is a GProp read the render pass computes, and registration never
 * reads area. Consumers must treat absence as unknown, never zero.
 *
 * INVARIANT (guarded by faceMetadataReal.test): the face count here must equal
 * `solidToMesh().face_data.length`, index for index. Both walk the same faces
 * in the same sort order, and the render path's `assembleMesh` keeps a face
 * that tessellates to nothing as a slot with no triangles, so they agree by
 * construction. The post-loop checkpoint registration
 * (`snapshotWithBrepGeometry`) re-registers off the render mesh and keys
 * eviction on the face index, so a divergence here would shift those indices.
 */
export function readShapeFaceMetadata(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  opts: SolidMeshOptions = {},
): { face_data: FaceDatum[]; face_queries: string[]; face_uuids: (string | null)[]; face_created_by: string[] } {
  const rows = sortedFaceRows(oc, scope, solid)
  assertAligned(rows.length, opts.faceUuids, `${opts.partId ?? 'solid'} faces`)
  const { center, half } = partFrame(oc, scope, solid)
  const face_data: FaceDatum[] = []
  const face_queries: string[] = []
  const face_uuids: (string | null)[] = []
  const creators = faceCreators(oc, scope, solid, opts)
  const face_created_by: string[] = []
  rows.forEach((row, faceIdx) => {
    const uuid = faceUuidAt(opts, row.canon)
    face_uuids.push(uuid)
    face_created_by.push(creators[row.canon])
    const { classifiers, query } = classifyFace(
      faceIdx, row.centroid, row.surfaceType, center, half, opts, uuid, creators[row.canon],
    )
    face_data.push({
      centroid: row.centroid,
      normal: row.normal,
      surface_type: row.surfaceType,
      classifiers,
      surface_frame: row.fact.surfaceFrame ?? undefined,
      axis: row.fact.cylinderAxis ?? undefined,
    })
    // Placeholder on a null query, same reasoning as solidToMesh above: keeps
    // face_queries[i] aligned with face_data[i] for extractBodyAnchors's zip.
    face_queries.push(query ?? '')
  })
  return { face_data, face_queries, face_uuids, face_created_by }
}

/** One face of a solid with the sort facts the render order is derived from,
 *  and its canonical index (occ/partNames.ts). */
interface FaceRow extends FaceSortItem {
  shape: OccSubShape
  canon: number
  // The bulk-read facts the sort key came from, kept for the frame and axis.
  fact: FaceFact
}

/**
 * Every face of a solid in the order `solidToMesh` and `readShapeFaceMetadata`
 * place it in the render arrays, with the canonical index behind each row. The
 * sort key is centroid + normal + surface type, all read straight off the face,
 * so this needs no triangulation: the one thing a caller that asks "which face
 * does render index i name" needs, at the cost of a few analytic reads.
 *
 * A measurement pick names a face by that render index, so this is the walk
 * that maps it back; it shares `faceSortKey`/`compareFaceSortKeys` with the
 * mesh pass rather than restating the order.
 */
export function renderFaceRows(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
): { shape: OccSubShape; canon: number }[] {
  return sortedFaceRows(oc, scope, solid).map((row) => ({ shape: row.shape, canon: row.canon }))
}

function sortedFaceRows(oc: OccModule, scope: DisposeScope, solid: OccShape): FaceRow[] {
  const E = oc.TopAbs_ShapeEnum
  const facts = readFaceFacts(oc, solid)
  const exp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_FACE, E.TopAbs_SHAPE))
  const rows: FaceRow[] = []
  const canonOf = canonicalCounter()
  for (let i = 0; exp.More(); exp.Next(), i++) {
    const face = scope.track(oc.TopoDS.Face_1(exp.Current())) as OccSubShape
    const canon = canonOf(face)
    const fact = factAt(facts, i)
    rows.push({
      shape: face,
      centroid: fact.centroid,
      normal: factNormal(fact),
      surfaceType: fact.surfaceType,
      canon,
      fact,
    })
  }
  assertFactCount(facts, rows.length)
  rows.sort((a, b) => compareFaceSortKeys(faceSortKey(a), faceSortKey(b)))
  return rows
}

/** Lexicographic comparator over heterogeneous edge sort keys (number|string). */
export function compareEdgeSortKeys(a: EdgeSortKey, b: EdgeSortKey): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a[i]
    const y = b[i]
    if (typeof x === 'number' && typeof y === 'number') {
      if (Number.isNaN(x) || Number.isNaN(y)) {
        // A NaN component makes every comparison false, so the sort silently
        // returns an order that depends on the input permutation. Same hazard as
        // compareFaceSortKeys; refuse it loudly here too.
        throw new Error(`edge sort key component ${i} is NaN`)
      }
      if (x < y) return -1
      if (x > y) return 1
    } else {
      const sx = String(x)
      const sy = String(y)
      if (sx < sy) return -1
      if (sx > sy) return 1
    }
  }
  return a.length - b.length
}

interface SolidEdgesOptions {
  createdBy?: string
  partId?: string
  profileQueries?: string[] | null
  edgeAncestry?: Record<string, string[]> | null
  // The body's edge UUIDs in the solid's canonical order (Part.edge_uuids).
  edgeUuids?: (string | null)[] | null
  // UUID -> the feature that minted it (Part.edge_owner).
  edgeOwner?: Record<string, string> | null
  // The body, for the names of the faces its edges end at.
  faceNames?: FaceNamesOfPart | null
  newElements?: NewIndexSets | null
  modifiedBy?: string[]
  // Fill EdgeData.convexity from one BRepOffset_Analyse over the solid. Opt-in
  // and set only by the final render pass (`tessellateParts`): the metadata
  // pass runs per body per feature version and its ancestry output never reads
  // the class, so it must not pay for the analyse.
  computeConvexity?: boolean
}

interface SolidEdgesResult {
  edges: EdgeData[]
  edge_queries: string[]
  // Indices into the body's `vertices` array of each edge's first and last
  // vertex, aligned with `edges`. Taken from the same canonical vertex order
  // solidToVertices numbers, topologically rather than by coordinates. A closed
  // edge names its one vertex twice; a degenerated edge is already dropped so
  // the arrays stay aligned.
  edge_vertices: [number, number][]
  // The construction UUID minted into edge_queries[i] (null where none), for
  // the registrar; same contract as TessMesh.face_uuids.
  edge_uuids: (string | null)[]
  // The feature edge_queries[i] names (empty without a `createdBy`).
  edge_created_by: string[]
  // The end tokens of each edge (`edgeEnds.ts`), for the registrar. Absent when no
  // edge has any.
  edge_ends?: string[][]
}

interface SolidVerticesOptions {
  createdBy?: string
  partId?: string
  profileQueries?: string[] | null
  // The body's face UUIDs in canonical order (Part.face_uuids). A vertex UUID
  // is derived from the UUIDs of the faces meeting at it, so the emitter needs
  // the face names to walk the adjacency.
  faceUuids?: (string | null)[] | null
  // The body's edge UUIDs in canonical order (Part.edge_uuids): the symbolic
  // tiebreak for vertices whose face sets match and whose positions near-tie.
  edgeUuids?: (string | null)[] | null
  // What the body's last modifier created and the modifier history, for the
  // per-vertex creator.
  newElements?: NewIndexSets | null
  modifiedBy?: string[]
}

interface SolidVerticesResult {
  vertices: Vec3[]
  vertex_queries: string[]
  // Per-vertex construction UUID (null where the vertex could not earn one),
  // parallel to `vertices`. The registrar attaches it to the vertex payload and
  // to `byUuid` so the resolver's UUID tier can resolve a persisted vertex query.
  vertex_uuids: (string | null)[]
  // The feature each vertex is registered under (modifierAttribution.ts).
  vertex_created_by: string[]
}

/**
 * Vertex construction UUIDs derived from face adjacency, one per canonical
 * vertex of `solid` (null where none). A vertex's UUID is the
 * (unordered) set of its adjacent NAMED face UUIDs (`deriveVertexUuid`).
 * Several vertices sharing one face set are told apart by the named edges each
 * bounds, and by position only where those are the same (`siblingKeys`); on a
 * near-tie they stay unnamed -- never fail-wrong. Mirrors the edge derivation,
 * op-independent.
 *
 * ANY non-empty named-face set identifies a vertex; there is no >=3 bar. The
 * bar came from "a vertex is where 3 faces meet", which holds for a box but not
 * for a curved body: a cylinder's two seam vertices each touch only 2 named
 * faces (one cap + the lateral face). They therefore earned no UUID, and unlike
 * a face or an edge a vertex query has no classifier tokens to fall back on, so
 * both collapsed onto the identical `createdBy + bodyId` ancestral string. Since
 * that string is the key of the durable selection, the two were ONE selectable
 * entity and the second could never be added. Naming them off their adjacent
 * face set is the identity fix: the ingredients stay symbolic (face UUIDs), and
 * geometry stays confined to the split-sibling ordering it was already allowed.
 */
function vertexUuidsFromFaces(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  vertexPoints: readonly Vec3[],
  faceUuids: readonly (string | null)[],
  edgeUuids: readonly (string | null)[] | null,
): (string | null)[] {
  const faces = canonicalFaces(oc, scope, solid)
  assertAligned(faces.length, faceUuids, 'vertex naming faces')
  const vertexIdx = canonicalIndex(canonicalVertices(oc, scope, solid))
  // Canonical vertex index -> its adjacent named face uuids, in first-touch order.
  const adjacency = new Map<number, Set<string>>()
  faces.forEach((face, fi) => {
    const uuid = faceUuids[fi]
    if (!uuid) return
    for (const vertex of canonicalVertices(oc, scope, face)) {
      const vi = vertexIdx.get(vertex)
      if (vi < 0) continue
      let set = adjacency.get(vi)
      if (set === undefined) adjacency.set(vi, (set = new Set()))
      set.add(uuid)
    }
  })

  const out: (string | null)[] = vertexPoints.map(() => null)
  const bySet = new Map<string, number[]>()  // "uuidA|uuidB|uuidC..." -> [vertex index...]
  for (const [vi, uuidSet] of adjacency) {
    const setKey = [...uuidSet].sort().join('|')
    const group = bySet.get(setKey)
    if (group === undefined) bySet.set(setKey, [vi])
    else group.push(vi)
  }
  // Vertex points are world coordinates: normalize them by the solid's span so
  // a uniform resize cancels and the refusal is relative, not unit-dependent.
  let frame: NormalFrame | null = null
  // Built on the first group only: a body without one never pays for the walk.
  let boundingEdges: Map<number, string[]> | null = null
  for (const [setKey, group] of bySet) {
    const adjacent = setKey.split('|')
    if (group.length === 1) {
      out[group[0]] = deriveVertexUuid(adjacent)
      continue
    }
    frame ??= shapeNormalFrame(oc, scope, solid)
    boundingEdges ??= edgeUuids ? vertexBoundingEdges(oc, scope, solid, vertexIdx, edgeUuids) : new Map()
    const [f, bounds] = [frame, boundingEdges]
    const keys = siblingKeys(
      group,
      (vi) => [...new Set(bounds.get(vi) ?? [])].sort().join('|'),
      (vi) => normalizedWorldKey(f, vertexPoints[vi]),
    )
    group.forEach((vi, i) => {
      const key = keys[i]
      if (key !== null) out[vi] = deriveVertexUuid(adjacent, key)
    })
  }
  return out
}

/** Canonical vertex index -> the uuids of the named edges it bounds, in edge
 *  order (a closed edge lists its one vertex twice, as the walk meets it). */
function vertexBoundingEdges(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  vertexIdx: ReturnType<typeof canonicalIndex>,
  edgeUuids: readonly (string | null)[],
): Map<number, string[]> {
  const edges = canonicalEdges(oc, scope, solid)
  assertAligned(edges.length, edgeUuids, 'vertex naming edges')
  const bounds = new Map<number, string[]>()
  edges.forEach((edge, ei) => {
    const uuid = edgeUuids[ei]
    if (!uuid) return
    for (const vertex of canonicalVertices(oc, scope, edge)) {
      const vi = vertexIdx.get(vertex)
      if (vi < 0) continue
      const list = bounds.get(vi)
      if (list === undefined) bounds.set(vi, [uuid])
      else list.push(uuid)
    }
  })
  return bounds
}

/** AABB center + half-extents over one or more point clouds; degrades to
 *  zero-extent. Takes the clouds separately so a caller never has to merge two
 *  large arrays just to bound them. */
function partFrameFromPoints(...clouds: Vec3[][]): { center: Vec3; half: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  let seen = 0
  for (const points of clouds) {
    seen += points.length
    for (const p of points) {
      for (let i = 0; i < 3; i++) {
        if (p[i] < min[i]) min[i] = p[i]
        if (p[i] > max[i]) max[i] = p[i]
      }
    }
  }
  if (seen === 0) return { center: [0, 0, 0], half: [0, 0, 0] }
  return {
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    half: [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2],
  }
}

/** One point standing in for an edge when classifying its position:
 * line midpoint, circle/arc center, spline middle. */
export function edgeRepresentativePoint(ed: EdgeData): Vec3 | null {
  if (ed.kind === 'line') {
    return [(ed.start[0] + ed.end[0]) / 2, (ed.start[1] + ed.end[1]) / 2, (ed.start[2] + ed.end[2]) / 2]
  }
  if (ed.kind === 'spline') {
    if (ed.midpoint) return [ed.midpoint[0], ed.midpoint[1], ed.midpoint[2]]
    const pts = ed.points
    if (pts && pts.length) {
      const m = pts[Math.floor(pts.length / 2)]
      return [m[0], m[1], m[2]]
    }
    return null
  }
  return [ed.center[0], ed.center[1], ed.center[2]]
}

/**
 * The edges of a solid in the order `solidToEdges` publishes them, with the
 * canonical index behind each row (occ/partNames.ts). A measurement pick names
 * an edge by that render index, so this is the walk that maps it back. Shares
 * `readSolidEdges` and `compareEdgeSortKeys` with the render pass: the order is
 * the same code, not a copy of it, including the dropped degenerated edges.
 */
export function renderEdgeRows(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
): ReturnType<typeof readSolidEdges> {
  const rows = readSolidEdges(oc, scope, solid)
  rows.sort((a, b) => compareEdgeSortKeys(a.sortKey, b.sortKey))
  return rows
}

/**
 * The first and last vertex of one edge as indices into the canonical vertex
 * order `solidToVertices` numbers. A closed edge has one distinct vertex and
 * reports it twice; an edge with no vertex at all reports [-1, -1] so the
 * positional array still stays aligned.
 */
function edgeEndVertexIndices(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
  vertexIndex: SubShapeIndexMap,
): [number, number] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(edge, E.TopAbs_VERTEX, E.TopAbs_SHAPE))
  const seen = new SubShapeDedup()
  const ends: number[] = []
  for (; exp.More(); exp.Next()) {
    const v = scope.track(oc.TopoDS.Vertex_1(scope.track(exp.Current()))) as OccSubShape
    if (!seen.add(v)) continue
    const at = vertexIndex.get(v)
    if (at >= 0) ends.push(at)
  }
  if (ends.length === 0) return [-1, -1]
  return [ends[0], ends[ends.length - 1]]
}

/**
 * Unique edge geometry of a solid, sorted into deterministic indices, plus the
 * per-edge ancestry `edge_queries`, ALWAYS one per edge. A real query is built
 * only when `createdBy` is set; the rest are '' placeholders that keep the
 * positional zip `edges[i]` <-> `edge_queries[i]` intact. `edge_created_by[i]`
 * is the feature the query names, which the registrar registers the edge under.
 */
export function solidToEdges(
  oc: OccModule,
  table: HandleTable,
  handle: OccHandle,
  opts: SolidEdgesOptions = {},
): SolidEdgesResult {
  const solid = table.get(handle)
  const scope = new DisposeScope()
  try {
    const raw = renderEdgeRows(oc, scope, solid)
    const canon = canonicalEdges(oc, scope, solid)
    assertAligned(canon.length, opts.edgeUuids, `${opts.partId ?? 'solid'} edges`)
    const edges = raw.map((r) => r.ed)
    const vertexIndex = canonicalIndex(canonicalVertices(oc, scope, solid))
    const edgeVertices = raw.map((r) =>
      edgeEndVertexIndices(oc, scope, canon[r.canon] as OccShape, vertexIndex))
    const edge_uuids = raw.map((r) => opts.edgeUuids?.[r.canon] ?? null)
    const endsOf = readEdgeEnds(oc, scope, solid, opts.faceNames)
    const ends = raw.map((r) => endsOf(canon[r.canon]))
    const edge_queries: string[] = []
    const edge_created_by: string[] = []
    if (opts.computeConvexity) {
      // One analyse over the whole solid, mapped back through each row's
      // canonical index. A shape the analyse refuses (an open shell, a
      // non-manifold weld) leaves the field absent rather than failing the
      // solve: the class is an authoring aid. A heap trap still escapes,
      // because the module cannot be read after one.
      try {
        const classify = classifyFaceEdges(oc, scope, solid)
        const classes = raw.map((r) => classify(canon[r.canon] as OccShape))
        edges.forEach((ed, i) => { ed.convexity = classes[i] })
      } catch (e) {
        if (isKernelTrap(e)) throw e
      }
    }
    const { createdBy, partId: bodyId } = opts
    if (createdBy) {
      const { center, half } = partFrame(oc, scope, solid)
      const parts: QueryParts[] = []
      // A named face keeps the feature that minted its UUID; an element with no
      // recorded owner (or none at all) falls back to the last-modifier rule,
      // the same attribution the fillet/chamfer edge index applies.
      edges.forEach((ed, i) => {
        // `rep` is the spline's exact B-rep parameter midpoint, which survives
        // the render mesh replacing the display polyline, so identification
        // stays mesh-free and the metadata and render passes name an edge
        // identically.
        const pt = raw[i].rep ?? edgeRepresentativePoint(ed)
        const classifiers = pt ? geometryClassifiers(pt, center, half) : []
        const uuid = edge_uuids[i]
        const edgeType = ed.kind === 'line' ? 'straightedge' : 'edge'
        const isNew = opts.newElements?.edges.has(raw[i].canon) ?? false
        const edgeCreatedBy = namedElementCreator(uuid, opts.edgeOwner, isNew, createdBy, opts.modifiedBy)
        edge_created_by.push(edgeCreatedBy)
        if (bodyId) {
          const ids: string[] = []
          if (uuid) ids.push(constructionUuidToken(uuid))
          ids.push(ref(edgeCreatedBy), ref(bodyId))
          ids.push(...lineageTokens(uuid ? opts.edgeAncestry?.[uuid] : null, null, opts.profileQueries))
          if (uuid) ids.push(...ends[i])
          if (classifiers.length) ids.push(...classifiers.map(ref))
          parts.push({ ids, type: edgeType, named: uuid !== null })
        } else {
          const ids = [ref(edgeCreatedBy)]
          if (classifiers.length) ids.push(...classifiers.map(ref))
          edge_queries.push(makeAncestryQuery(ids, edgeType))
        }
      })
      if (bodyId) edge_queries.push(...emitWithTiesTagged(parts, bodyId, 'edge'))
    }
    // Pad to one query per edge, like solidToMesh does for faces (see the
    // reasoning there). Without `createdBy` the loop above emits NOTHING while
    // `edges` still holds every edge, and every caller passes
    // `body.created_by || ''` -- so N edges / 0 queries is a state the codebase
    // routinely produces. Consumers zip the two by index, and an unpadded array
    // hands them `undefined` in a field typed `string`. '' is the safe
    // placeholder: it carries no descriptor and no ancestry, so an edge with no
    // query is skipped rather than silently taking a neighbour's identity.
    while (edge_queries.length < edges.length) edge_queries.push('')
    return {
      edges, edge_queries, edge_vertices: edgeVertices, edge_uuids, edge_created_by,
      ...(ends.some((e) => e.length > 0) ? { edge_ends: ends } : {}),
    }
  } finally {
    scope.dispose()
  }
}

/** The sorted unique edges of a solid, retaining the OCC sub-shape so a face's
 *  boundary edge can be matched back to its position (and thus its query).
 *  Degenerated edges (a cone apex, a sphere pole) are dropped after the identity
 *  dedup, exactly as `readSolidEdges` drops them, so the sort and the resulting
 *  indices line up with `solidToEdges`' `edge_queries`. Exported only for the
 *  real test that pins that alignment. */
export function sortedUniqueEdges(oc: OccModule, scope: DisposeScope, solid: OccShape): OccSubShape[] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  const dedup = new SubShapeDedup()
  const uniq: OccSubShape[] = []
  for (; exp.More(); exp.Next()) {
    const edge = scope.track(oc.TopoDS.Edge_1(exp.Current())) as OccSubShape
    if (!dedup.add(edge)) continue
    // Degenerated edges have no EdgeData in solidToEdges, so keeping one here
    // shifts every later index onto its neighbour's query.
    if (oc.BRep_Tool.Degenerated?.(edge)) continue
    uniq.push(edge)
  }
  const entries = uniq.map((shape) => ({ shape, sortKey: edgeToGeom(oc, scope, shape as unknown as OccShape).sortKey }))
  entries.sort((a, b) => compareEdgeSortKeys(a.sortKey, b.sortKey))
  return entries.map((e) => e.shape)
}

/** The per-face boundary edge queries and the seam edges seen inside each face. */
export interface FaceEdgeQueryData {
  face_edge_queries: string[][]
  face_seam_queries: string[][]
}

/** One face's boundary walk, reduced to sorted-edge indices. */
interface FaceEdgeWalk {
  shape: OccShape
  // Edges the walk meets the first time, in walk order.
  first: number[]
  // Edges the walk meets again: this face's own seams.
  second: number[]
  // The degenerated edges of a cone face: each one is the cone's tip. A
  // sphere's poles are degenerated edges too, and are not tips.
  tips: OccSubShape[]
}

/**
 * Every face of a solid in the same flat-before-curved order
 * `solidToMesh`/`readShapeFaceMetadata` use, with its boundary edges resolved
 * to positions in `sortedEdges`. The one walk behind both
 * `solidToFaceEdgeQueries` (which maps the indices to queries) and
 * `hiddenFromWalks` (which keeps the second visits), so the seam list a body
 * draws from and the `face_seam_queries` the selector reads can never disagree.
 */
function faceEdgeWalks(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  edgeIndex: SubShapeIndexMap,
  known?: readonly FaceFact[],
): FaceEdgeWalk[] {
  // Faces in the same sorted order solidToMesh/readShapeFaceMetadata use.
  const E = oc.TopAbs_ShapeEnum
  const facts = known ?? readFaceFacts(oc, solid)
  const fexp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_FACE, E.TopAbs_SHAPE))
  const faces: { shape: OccShape; surfaceType: SurfaceType; sortKey: number[] }[] = []
  for (let i = 0; fexp.More(); fexp.Next(), i++) {
    const face = scope.track(oc.TopoDS.Face_1(fexp.Current()))
    const fact = factAt(facts, i)
    const item: FaceSortItem = {
      centroid: fact.centroid,
      normal: factNormal(fact),
      surfaceType: fact.surfaceType,
    }
    faces.push({ shape: face, surfaceType: fact.surfaceType, sortKey: faceSortKey(item) })
  }
  assertFactCount(facts, faces.length)
  faces.sort((a, b) => compareFaceSortKeys(a.sortKey, b.sortKey))

  return faces.map(({ shape, surfaceType }) => {
    const seen = new SubShapeDedup()
    const first: number[] = []
    const second: number[] = []
    const tips: OccSubShape[] = []
    const eexp = scope.track(new oc.TopExp_Explorer_2(shape, E.TopAbs_EDGE, E.TopAbs_SHAPE))
    for (; eexp.More(); eexp.Next()) {
      const edge = scope.track(oc.TopoDS.Edge_1(eexp.Current())) as OccSubShape
      const idx = edgeIndex.get(edge)
      if (idx < 0) {
        // `sortedUniqueEdges` dropped it, so the index cannot carry it.
        if (surfaceType === 'coneface' && oc.BRep_Tool.Degenerated?.(edge)) tips.push(edge)
        continue
      }
      // The face meets this edge again: it is this face's seam. A second visit
      // can only be the same face on both sides of a closed surface.
      if (!seen.add(edge)) {
        second.push(idx)
        continue
      }
      first.push(idx)
    }
    return { shape, first, second, tips }
  })
}

/**
 * For each face of a solid (in the same flat-before-curved order as
 * `solidToMesh().face_queries`), the ancestry queries of its boundary edges.
 * `edgeQueries` is the sorted per-edge query list from `solidToEdges`; each
 * boundary edge is matched to its sorted position by topological identity
 * (`IsSame`) so the returned queries are exactly the ones a direct edge pick
 * would carry. This is what lets the project tool turn a face pick into a closed
 * wire of projected entities (full-brep-projection face silhouette).
 *
 * A face's boundary walk meets a seam edge twice (the same face on both sides
 * of a full cylinder, cone, sphere or torus), and `face_edge_queries` lists it
 * once. `face_seam_queries` keeps that second visit: an edge this face meets
 * twice is a seam of this face. An open shell's free edge is met once and is
 * not a seam, which is what keeps the two apart when no second face shares it.
 */
export function solidToFaceEdgeQueries(
  oc: OccModule,
  table: HandleTable,
  handle: OccHandle,
  edgeQueries: string[],
): FaceEdgeQueryData {
  const solid = table.get(handle)
  const scope = new DisposeScope()
  try {
    const sortedEdges = sortedUniqueEdges(oc, scope, solid)
    return queriesFromWalks(faceEdgeWalks(oc, scope, solid, indexOfEdges(sortedEdges)), edgeQueries)
  } finally {
    scope.dispose()
  }
}

/**
 * O(1) identity->position lookup over the sorted edges, built once. Replaces a
 * per-edge per-face findIndex(IsSame) scan (O(F x E x E)).
 */
function indexOfEdges(sortedEdges: readonly OccSubShape[]): SubShapeIndexMap {
  const edgeIndex = new SubShapeIndexMap()
  sortedEdges.forEach((e, i) => edgeIndex.set(e, i))
  return edgeIndex
}

/** The walks' edge positions mapped to the edges' queries, per face. */
function queriesFromWalks(walks: readonly FaceEdgeWalk[], edgeQueries: string[]): FaceEdgeQueryData {
  const faceEdgeQueries: string[][] = []
  const faceSeamQueries: string[][] = []
  for (const { first, second } of walks) {
    const queries: string[] = []
    const seams: string[] = []
    for (const idx of first) {
      const query = edgeQueries[idx]
      if (query) queries.push(query)
    }
    for (const idx of second) {
      const query = edgeQueries[idx]
      if (query && !seams.includes(query)) seams.push(query)
    }
    faceEdgeQueries.push(queries)
    faceSeamQueries.push(seams)
  }
  return { face_edge_queries: faceEdgeQueries, face_seam_queries: faceSeamQueries }
}

/**
 * `solidToFaceEdgeQueries` and `hiddenSubShapeIndices` in one pass, for the
 * render pass that wants both: they share the sorted edge list (a geometry
 * read per edge) and the per-face boundary walk (the face facts plus an edge
 * explorer per face), which run once here instead of once each. Results are
 * the two functions' own, field for field.
 */
export function solidFaceEdgeData(
  oc: OccModule,
  table: HandleTable,
  handle: OccHandle,
  edgeQueries: string[],
  faceFacts?: readonly FaceFact[],
): FaceEdgeQueryData & HiddenSubShapeIndices {
  const solid = table.get(handle)
  const scope = new DisposeScope()
  try {
    const sortedEdges = sortedUniqueEdges(oc, scope, solid)
    const walks = faceEdgeWalks(oc, scope, solid, indexOfEdges(sortedEdges), faceFacts)
    return {
      ...queriesFromWalks(walks, edgeQueries),
      ...hiddenFromWalks(oc, scope, solid, sortedEdges, walks),
    }
  } finally {
    scope.dispose()
  }
}

/** The two sparse index lists a body result carries for the viewport. */
export interface HiddenSubShapeIndices {
  // Indices into the sorted `edges` array.
  hidden_edges: number[]
  // Indices into the canonical `vertices` array.
  hidden_vertices: number[]
}

/**
 * The indices (into `sortedEdges`, the same order `solidToEdges` emits) of a
 * solid's seam edges: every edge some face meets twice in its own boundary
 * walk, i.e. `BRep_Tool::IsClosed(edge, face)`. A periodic face closes on
 * itself along one such edge; it is kernel bookkeeping, not authored geometry,
 * so the viewport neither draws nor picks it. Naming, `select`, measure and
 * export keep seeing it: this list is display-only.
 */
function seamsFromWalks(walks: readonly FaceEdgeWalk[]): number[] {
  const hidden = new Set<number>()
  for (const walk of walks) {
    for (const idx of walk.second) hidden.add(idx)
  }
  return [...hidden].sort((a, b) => a - b)
}

/**
 * The indices (into the canonical vertex order `readSolidVertices` walks) of
 * vertices that end no visible open edge and are no cone's tip. Apart from the
 * tip, a vertex is vouched for only by an edge the viewport draws that has two
 * distinct end vertices:
 *
 * - a full circle's single vertex ends a closed edge, so it is hidden,
 * - a seam's two ends sit on closed rim circles, so they are hidden,
 * - a sphere's/torus's poles and seam vertices are hidden,
 * - every prism corner and every arc or line end is kept.
 *
 * A cone's tip (a drill point's end) is a real point of the part although only
 * the hidden seam runs into it, so the face walk names it: the cone face has a
 * degenerated edge there.
 *
 * Deliberately broader than "on a seam": the dot on a flat hole rim is the same
 * artifact, a closed edge's vertex with no seam edge anywhere in the body.
 */
function seamVertexIndices(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  sortedEdges: readonly OccSubShape[],
  hiddenEdges: readonly number[],
  walks: readonly FaceEdgeWalk[],
): number[] {
  const vertices = canonicalVertices(oc, scope, solid)
  const vertexIndex = canonicalIndex(vertices)
  const hidden = new Set(hiddenEdges)
  const kept = new Set<number>()
  const keep = (ends: readonly OccSubShape[]) => {
    for (const end of ends) {
      const at = vertexIndex.get(end)
      if (at >= 0) kept.add(at)
    }
  }
  sortedEdges.forEach((edge, i) => {
    if (hidden.has(i)) return
    // `canonicalVertices` dedups by IsSame, so a closed edge yields its one
    // vertex once and cannot vouch for an end it does not have.
    const ends = canonicalVertices(oc, scope, edge)
    if (ends.length === 2) keep(ends)
  })
  for (const { tips } of walks) {
    for (const tip of tips) keep(canonicalVertices(oc, scope, tip))
  }
  const out: number[] = []
  for (let i = 0; i < vertices.length; i++) if (!kept.has(i)) out.push(i)
  return out
}

/** Both sparse lists off one set of face walks. */
function hiddenFromWalks(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  sortedEdges: readonly OccSubShape[],
  walks: readonly FaceEdgeWalk[],
): HiddenSubShapeIndices {
  const hiddenEdges = seamsFromWalks(walks)
  return {
    hidden_edges: hiddenEdges,
    hidden_vertices: seamVertexIndices(oc, scope, solid, sortedEdges, hiddenEdges, walks),
  }
}

/**
 * Classify one solid for the viewport: the seam edges and the vertices that end
 * no visible open edge, a cone's tip excepted. Absent lists mean "hide nothing",
 * so an older cached result or a producer that does not classify still renders
 * in full.
 */
export function hiddenSubShapeIndices(
  oc: OccModule,
  table: HandleTable,
  handle: OccHandle,
): HiddenSubShapeIndices {
  const solid = table.get(handle)
  const scope = new DisposeScope()
  try {
    const sortedEdges = sortedUniqueEdges(oc, scope, solid)
    return hiddenFromWalks(oc, scope, solid, sortedEdges, faceEdgeWalks(oc, scope, solid, indexOfEdges(sortedEdges)))
  } finally {
    scope.dispose()
  }
}

/**
 * Unique B-rep vertices of a solid plus per-vertex ancestry `vertex_queries`,
 * always one per vertex ('' where there is no `createdBy` to name it by).
 * Vertices are not sorted, so the order follows OCC iteration; callers that
 * need geometry parity compare as a set.
 */
export function solidToVertices(
  oc: OccModule,
  table: HandleTable,
  handle: OccHandle,
  opts: SolidVerticesOptions = {},
): SolidVerticesResult {
  const solid = table.get(handle)
  const scope = new DisposeScope()
  try {
    const vertices = readSolidVertices(oc, scope, solid)
    const vertex_queries: string[] = []
    const vertex_uuids: (string | null)[] = vertices.map(() => null)
    const { createdBy, partId: bodyId } = opts
    // A vertex the last modifier created is attributed to it, in the query and
    // in the registered ancestry alike, so the query's ancestral net matches.
    // `readSolidVertices` walks the canonical vertex order (see below).
    const vertex_created_by = vertices.map((_v, i) =>
      elementCreator(opts.newElements?.vertices.has(i) ?? false, createdBy ?? '', opts.modifiedBy))
    if (createdBy) {
      // Vertex UUID = the set of its adjacent named-face UUIDs (adjacency-derived,
      // op-independent). A vertex query carries only its @u| UUID (whenever it
      // touches at least one named face) plus the ancestral tokens. A vertex with
      // no uuid falls back to the ancestral net; that net is shared with its
      // unnamed siblings, so the tied ones get the registrar's index tag as a last
      // resort (`emitWithTiesTagged`): selectable, though only by position.
      // `readSolidVertices` walks the canonical vertex order, so index idx of
      // `vertices` is canonical vertex idx.
      const uuids = opts.faceUuids
        ? vertexUuidsFromFaces(oc, scope, solid, vertices, opts.faceUuids, opts.edgeUuids ?? null)
        : null
      const parts: QueryParts[] = []
      for (let idx = 0; idx < vertices.length; idx++) {
        const uuid = uuids?.[idx] ?? null
        vertex_uuids[idx] = uuid
        const ids: string[] = []
        if (uuid) ids.push(constructionUuidToken(uuid))
        ids.push(ref(vertex_created_by[idx]))
        if (bodyId) {
          ids.push(ref(bodyId))
          if (opts.profileQueries && opts.profileQueries.length) ids.push(...opts.profileQueries)
        }
        parts.push({ ids, type: 'vertex', named: uuid !== null })
      }
      vertex_queries.push(...(bodyId
        ? emitWithTiesTagged(parts, bodyId, 'vertex')
        : parts.map((p) => makeAncestryQuery(p.ids, p.type))))
    }
    // One query per vertex even with no `createdBy`, for the reason spelled out
    // in solidToEdges: the positional zip is the contract, '' is the placeholder.
    while (vertex_queries.length < vertices.length) vertex_queries.push('')
    return { vertices, vertex_queries, vertex_uuids, vertex_created_by }
  } finally {
    scope.dispose()
  }
}
