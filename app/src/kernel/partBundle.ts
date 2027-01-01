// A PartBundle is a content-hash-keyed, derivable artifact built from a PartDoc
// by a transient OCC worker (the bundle builder). It carries everything an
// assembly solver needs (meshes, edge curves, and an anchor dict) so the
// assembly worker never touches OCC or runs solveLocally. The bundle is cached
// in IndexedDb keyed by (doc_id, content_hash); a miss triggers a cold rebuild.

import type {
  EdgeData, PartResult, PartStyleEntry, PartLook, FaceData, MateAnchorDescriptor, Mesh3D, LengthUnit, SketchData,
  KnurlPattern,
} from '../types/cad'
import type { PartSolid } from './types3d'
import { collectMarkSites, markedFaces, type ThreadSiteIndex } from './markSites'
import type { BendTableRow, FlatCurve, FlatLoop, FlatPattern } from './sheet/sheetTypes'
import type { SheetResult } from './sheet/sheetState'
import { sha256Hex } from './sha256'
import { constructionUuidToken, parseAncestry, partitionAncestryIds } from './queryWire'
import { BUILTIN_PLANES, resolveBarePlaneId } from './solverConstants'
import { BUILTIN_FEATURE_DEFAULTS } from '@/utils/builtins'
import { cross, sub } from '@/utils/vec3'

export type AnchorKind =
  | 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'line' | 'circle' | 'ellipse' | 'point'

export interface Anchor {
  kind: AnchorKind
  point: [number, number, number]
  axis: [number, number, number]
  geom_hash: string
  created_by: string
}

/**
 * An anchor's geometry without its match descriptor. This is what leaves the
 * solver for the main thread: `geom_hash` and `created_by` are rev-to-rev
 * migration inputs, and a renderer that could see them would be tempted to
 * match on them.
 *
 * `x_axis` is the anchor's canonical in-plane reference direction:
 * canonicalPerp(local axis) (utils/mateOrientation.ts) in a part-local pose,
 * R * that once posed (kernel/anchorPose.ts), the frame the editor measures roll against when capturing a fixed/sliding
 * mate's `angle`. Optional: static producers may omit it, and the capture then
 * simply writes no angle rather than measuring against a wrong frame.
 */
export type AnchorPose = Pick<Anchor, 'kind' | 'point' | 'axis'> & {
  x_axis?: [number, number, number]
}

export interface EdgeCurve {
  id: string
  kind: 'line' | 'circle' | 'ellipse' | 'b-spline'
  point: [number, number, number]
  axis?: [number, number, number]
  radius?: number  // circle radius; ellipse semi-major
  endpoints: [[number, number, number], [number, number, number]]

  // Parametric fields, carried for rendering only (utils/edgeSampling.ts); the
  // mate solve never reads them. Endpoints alone cannot reconstruct a curve: a
  // full circle's two endpoints coincide, an ellipse has no minor radius on the
  // wire, and a spline's interior is gone. Optional because a bundle cached
  // before these existed still has to sample (it degrades to a chord).
  x_axis?: [number, number, number]  // in-plane origin of the sweep; angles measure from here
  minor_radius?: number              // ellipse semi-minor
  angle_start?: number
  angle_end?: number
  points?: [number, number, number][]  // b-spline: the tessellated polyline
}

/**
 * Which anchors a picked entity offers as mate references. Indexed
 * positionally: `faces[i]` for the B-rep face `faceIdsPerTriangle` names, and
 * `edges[i]` / `vertices[i]` for the i-th edge / vertex of the source body.
 *
 * One entity maps to a LIST, never a single id: a pick contract that returned a
 * singleton could not express the corner where three faces, three edges and a
 * vertex all sit under one pixel. An entity with no matable anchor (a freeform
 * face, a spline edge) carries an empty list: not an error, just not matable.
 */
export interface EntityAnchorIndex {
  faces: string[][]
  edges: string[][]
  vertices: string[][]
}

/**
 * One face's analytic facts, carried in the part frame the rest of the bundle
 * uses (millimetres). The assembly pick adapter classifies a face from
 * `surface_type` and `frame` exactly as the part adapter classifies `FaceData`;
 * `normal` is the centroid's radial direction on a curved face, kept only for
 * the flat-face fallback and never read as a hole's axis.
 *
 * `face_edges` is the boundary walk as indices into the body's `edges`, so a
 * split circle can be merged and a disc or ring recognised on the bundle side
 * as well. `axial_length` is a cylinder face's own extent along its frame axis,
 * measured at build time because the adapter no longer carries the mesh.
 */
export interface BundleFaceFact {
  surface_type?: string
  frame?: {
    origin: [number, number, number]
    axis: [number, number, number]
    radius?: number
    semi_angle?: number
    minor_radius?: number
  }
  area?: number
  centroid: [number, number, number]
  normal?: [number, number, number]
  face_edges?: number[]
  axial_length?: number
}

/** The flat pattern a sheet body carries into the assembly: the 2D pattern in
 *  the assembly's millimetre frame, the bend table, thickness and K. The bundle
 *  stays OCC-free; a flat 3D mesh, when an instance asks for one, is a worker
 *  request against this pattern. */
export interface BundleSheet {
  flat: FlatPattern
  bend_table: BendTableRow[]
  thickness: number
  k: number
}

/** One marked wall face of a body: the face index (as `faceIdsPerTriangle`
 *  names it) and its run. Center, length and pitch share the bundle's length
 *  unit (millimetres once `scaleBundleToMillimetres` has run); the axis is a
 *  unit vector. A knurl also carries its pattern and finished wall radius; a
 *  thread leaves both absent. */
export interface BundleThreadFace {
  face: number
  center: [number, number, number]
  axis: [number, number, number]
  length: number
  pitch: number
  pattern?: KnurlPattern
  wall?: number
}

export interface PartMesh {
  // The body id inside the part document (`PartResult` key, such as
  // `body_<featureId>`), so an instance can name one part of a multi-part
  // document. Schema 14; `toPartBundle` always sets it, optional only so
  // hand-written test fixtures keep type-checking.
  partId?: string
  mesh: {
    vertices: Float32Array
    indices: Uint32Array
    faceIdsPerTriangle: Uint32Array
  }
  edges: EdgeCurve[]
  // Each edge's first and last vertex as indices into the body's vertex
  // anchors, aligned with `edges` (BodyResult.edge_vertices). Optional so a
  // bundle cached before this field existed reveals edges only, never guessed
  // corners.
  edgeVertices?: [number, number][]
  // The analytic facts of each face, aligned with the face indices
  // `faceIdsPerTriangle` names. Optional so a schema-5 bundle still renders and
  // mates (it just cannot measure a face analytically); the schema bump makes
  // the cache rebuild one.
  faces?: BundleFaceFact[]
  // The body's sparse display-only indices (BodyResult.hidden_edges /
  // hidden_vertices): a periodic face's own seam and the vertices that end no
  // visible open edge. `edges` and the anchor slots stay unfiltered, so the
  // positional joins (`edges[i]`, `entityAnchors.vertices[i]`) and every mate
  // already authored on one keep working; only the viewport and the ID layers
  // skip them. Optional so a bundle cached before the lists existed renders in
  // full (the schema bump rebuilds those anyway).
  hiddenEdges?: number[]
  hiddenVertices?: number[]
  // Optional so a bundle cached before entityAnchors existed still solves; it
  // just offers no mate picks until its part is rebuilt at a new rev.
  entityAnchors?: EntityAnchorIndex
  // A rigid sub-assembly's leaf path inside the composite (`child` or
  // `child/grandchild`). Absent for an ordinary part bundle.
  leafPath?: string
  // The composite body's body index in its own leaf part build, the index the
  // worker's measure rebuild uses. Absent for a direct part (its bundle body
  // order already is the part's own), and innermost for a nested composite.
  leafBody?: number
  // How the body looks, from its part document (see bundlePartLook). Absent
  // draws the assembly default; the selection colour always wins over its own.
  look?: PartLook
  // A tracked body's flat pattern (phase 5). An ended body carries no sheet.
  sheet?: BundleSheet
  // The body's marked thread faces (cosmetic thread shading). Absent when the body
  // has none, and for a bundle cached before schema 9.
  threads?: BundleThreadFace[]
}

export interface PartBundle {
  doc_id: string
  content_hash: string
  schema: number
  bodies: PartMesh[]
  anchors: Record<string, Anchor>
  // Which body's extractPartAnchors call minted each anchor id. The combined
  // `anchors` dict stays the lookup; this only lets an instance show its own
  // part's anchors plus the document frame. Schema 14; `toPartBundle` always
  // sets both, optional only so hand-written fixtures keep type-checking.
  partAnchors?: Record<string, string[]>
  // The ids of the document's PART_FRAME_ANCHORS, matable from every part.
  frameAnchors?: string[]
}

/**
 * Bumped whenever a bundle field's MEANING changes in a way that would strand
 * a cached bundle with stale semantics (not just a new optional field). The
 * `surface_frame`-derived anchor axes change was the first such case: a bundle
 * cached under an older schema keeps its wrong cylinder/cone/sphere/torus axes
 * forever unless the cache treats a schema mismatch as a miss. Schema 2 moves
 * the cylinder/cone/torus anchor POINT too, from the surface frame origin (an
 * end of the face, or outside it) to the face's own axial midpoint, so a cached
 * schema-1 bundle would hand an already-solved assembly its old end-anchored
 * pose. Schema 3 adds the part's own frame anchors (`PART_FRAME_ANCHORS`), so a
 * cached schema-2 bundle would leave every frame mate stale forever. Schema 4
 * makes every position in the bundle a millimetre: the assembly frame has no
 * unit, and an inch part is scaled at build, so a cached schema-3 inch bundle
 * carries geometry 25.4 times too small. Schema 5 adds the sparse
 * `hiddenEdges`/`hiddenVertices` display lists, so a cached schema-4 bundle
 * would keep drawing and picking every seam. Schema 6 adds the per-face
 * `faces` facts (surface class, frame, area, boundary edges, axial length) the
 * assembly measurement classifies from, so a cached schema-5 bundle would keep
 * blanking every face pick's readout. Schema 7 adds the per-body `color`, so a
 * cached schema-6 bundle would keep every instance in the default grey. Schema
 * 8 adds the per-body `sheet` flat payload, so a cached schema-7 bundle would
 * keep every sheet instance folded. Schema 9 adds the per-body `threads`, so a
 * cached schema-8 bundle would keep every marked wall plain. Schema 10 adds the
 * per-body `finish`, so a cached schema-9 bundle would keep every finished body
 * smooth. Schema 11 adds the ellipse edge anchors, so a cached schema-10 bundle
 * would keep offering no mate target on a slanted cut's end curves. Schema 12
 * takes a cone's tip off `hiddenVertices`, so a cached schema-11 bundle would
 * keep hiding the end of every drill point. Schema 13 replaces the per-body
 * `color` and `finish` with the whole `look`, so a cached schema-12 bundle would
 * draw its bodies in the default grey. Schema 14 adds per-body `partId`,
 * anchor ownership (`partAnchors`) and `frameAnchors`, so a cached schema-13
 * bundle could not scope an instance to one part of its document. See
 * `bundleCache.bundleCacheGet`.
 */
export const BUNDLE_SCHEMA = 14

// Bumped whenever geometry-producing code changes at an unchanged BUNDLE_SCHEMA
// (a tessellation tweak, a boolean-op fix, a builder behavior change). The
// anchor worker owns the bundle cache and cannot see builder code versions, so
// this id is the only signal it has that a cached bundle was built by different
// code. Forgetting to bump it serves stale geometry at unchanged revs; the
// drift guard test in partBundle.test.ts proves the fingerprint folds this id
// in, it cannot catch the forget.
//
// 2: the solver wire moved to f64 (rev 3). Solved geometry is no longer
// f32-quantized, so a bundle cached under the f32 wire carries positions this
// code would not reproduce and must read back as a miss.
// 3: an `@<arrayId>` boolean tool now folds every copy a disjoint add array
// split into. A document using that ref solved to different geometry before,
// so its cached bundle must read back as a miss.
// 4: a copied, moved or split bore keeps its cosmetic thread, so a bundle built
// before misses `threads` on those faces.
// 5: a cap carries its feature and side, and a feature's only cap has no region
// in its name. A bundle built before publishes face and edge names this code
// never mints.
// 6: a bore that runs on through a curved wall is one face. A bundle built before
// has it in two, and the second name is one this code never mints.
// 7: a profile keeps every area that different fit splines bound over the same
// end points, and a disc tangent to the areas around it is cut as the hole it
// is even when an arc's middle lies on a sketch axis. A bundle built before can
// miss such an area or have such a hole filled.
// 8: face_data.area is the exact B-rep area from BRepGProp, not the render
// triangle sum. A bundle built before carries chorded areas that can classify a
// disc or ring face differently in the assembly measurement.
export const BUNDLE_BUILD_ID = 8

// Deterministic fingerprint of the code that produced a bundle. Stamped on the
// cached record and compared at the cache's single call site (bundleCacheGet):
// a mismatch means the record was built by different code and reads back as a
// miss (a derivable artifact cold-rebuilds, never wrong geometry). Derived, not
// hand-set, so it cannot drift from BUNDLE_SCHEMA / BUNDLE_BUILD_ID.
export const BUNDLE_BUILD_FINGERPRINT = buildBundleFingerprint(BUNDLE_SCHEMA, BUNDLE_BUILD_ID)

/** Short deterministic hash of the schema + build id; collision-safe enough to serve as a miss tag. */
export function buildBundleFingerprint(schema: number, buildId: number): string {
  let hash = 5381
  for (const n of [schema, buildId]) {
    hash = ((hash << 5) + hash + n) | 0
  }
  return `bundle-${(hash >>> 0).toString(36)}`
}

// ─── Anchor ids are deterministic ───

function shortHash(s: string): string {
  return sha256Hex(s).slice(0, 16)
}

/**
 * The kind as identity sees it. One edge is a circle or an ellipse depending on
 * the angle its faces are cut at, and it keeps its construction token through
 * that edit, so its centre must stay the same anchor.
 */
function identityKind(kind: string): string {
  return kind === 'ellipse' ? 'circle' : kind
}

/**
 * An anchor's deterministic identity, shortHash(geom_hash + identityKind). The geom_hash
 * is the stable `@u|` construction token, so a rebuilt bundle mints the same id
 * for the same element and a persisted MateRef.anchor survives a cache wipe or
 * schema bump with no migration chain at all. Two elements sharing a geom_hash AND a kind
 * would hash to one id; `toPartBundle` disambiguates those with a suffix (the
 * tier-1 collision rule: never two elements on one id).
 */
export function anchorIdFor(geomHash: string, kind: AnchorKind): string {
  return `a_${shortHash(geomHash + identityKind(kind))}`
}

/**
 * Whether an anchor kind carries a meaningful axis. A sphere's and a vertex's
 * axis are placeholders (`[0, 0, 1]`), not geometry: every face kind's axis is
 * its surface frame axis (a plane's normal), a line's is its direction and a
 * circle's or ellipse's is its plane normal. The solve refuses an axis-reading
 * mate on a placeholder axis instead of welding it about an invented direction.
 */
export function anchorKindHasAxis(kind: AnchorKind): boolean {
  return kind === 'plane' || kind === 'cylinder' || kind === 'cone' ||
    kind === 'torus' || kind === 'line' || kind === 'circle' || kind === 'ellipse'
}

type Vec3 = [number, number, number]

// ─── The part's own frame ───

/** The origin feature has no plane record of its own; it shares Front's +Z so
 *  the frame anchor carries a real axis (a point anchor is refused by every
 *  axis-reading mate, the fixed mate this table exists for). */
function frameAxis(name: string): Vec3 {
  const planeId = resolveBarePlaneId(name)
  const normal = planeId === null ? undefined : BUILTIN_PLANES[planeId]?.normal as Vec3 | undefined
  const fallback = BUILTIN_PLANES[resolveBarePlaneId('Front')!].normal as Vec3
  const axis = normal ?? fallback
  return [axis[0], axis[1], axis[2]]
}

/**
 * A part's own coordinate frame as mate anchors: the names its builtin features
 * already own (`BUILTIN_FEATURE_IDS`), minted as PLANES at the origin with the
 * builtin plane's normal.
 *
 * Both halves of that choice are deliberate. Plane rather than point because
 * every axis-reading mate refuses a placeholder axis, and Origin is the very
 * anchor a fixed mate exists to reference. The names and normals come from the
 * builtin feature table and `BUILTIN_PLANES` rather than a second hand-typed
 * list, so the part frame and the builtin planes cannot drift apart (pinned by
 * a drift test in partBundle.test.ts).
 *
 * The geom_hash is a fixed `part-frame/` token, not a construction UUID: the
 * frame has no B-rep entity behind it, and a fixed token lets
 * `anchorByDescriptor` tier 1 re-find a stored frame ref after a cache wipe.
 * created_by is empty for the same reason: no feature built this anchor.
 */
export const PART_FRAME_ANCHORS: Readonly<Record<string, Anchor>> = Object.fromEntries(
  BUILTIN_FEATURE_DEFAULTS.map(feature => [feature.id, {
    kind: 'plane' as const,
    point: [0, 0, 0] as Vec3,
    axis: frameAxis(feature.id),
    geom_hash: `part-frame/${feature.id.toLowerCase()}`,
    created_by: '',
  }]),
)

/** The deterministic id `toPartBundle` mints for a part-frame anchor. */
export function partFrameAnchorId(name: string): string | undefined {
  const anchor = PART_FRAME_ANCHORS[name]
  return anchor === undefined ? undefined : anchorIdFor(anchor.geom_hash, anchor.kind)
}

// ─── Conversion from BuildResponse output ───

function normalize(v: Vec3): Vec3 {
  const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
  if (len < 1e-15) return [0, 0, 0]
  return [v[0] / len, v[1] / len, v[2] / len]
}

function midpoint(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5]
}

/** Point on a circle at parametric angle, given center, radius, x_axis, and the circle's normal axis. */
function circlePoint(
  center: Vec3, radius: number, axis: Vec3, xAxis: Vec3, angle: number,
): Vec3 {
  const yAxis = normalize(cross(axis, xAxis))
  const ux = normalize(xAxis)
  return [
    center[0] + radius * Math.cos(angle) * ux[0] + radius * Math.sin(angle) * yAxis[0],
    center[1] + radius * Math.cos(angle) * ux[1] + radius * Math.sin(angle) * yAxis[1],
    center[2] + radius * Math.cos(angle) * ux[2] + radius * Math.sin(angle) * yAxis[2],
  ]
}

/** Point on an ellipse at parametric eccentric angle. */
function ellipsePoint(
  center: Vec3, a: number, b: number, axis: Vec3, xAxis: Vec3, angle: number,
): Vec3 {
  const yAxis = normalize(cross(axis, xAxis))
  const ux = normalize(xAxis)
  return [
    center[0] + a * Math.cos(angle) * ux[0] + b * Math.sin(angle) * yAxis[0],
    center[1] + a * Math.cos(angle) * ux[1] + b * Math.sin(angle) * yAxis[1],
    center[2] + a * Math.cos(angle) * ux[2] + b * Math.sin(angle) * yAxis[2],
  ]
}

/** Convert a single EdgeData to an EdgeCurve for the assembly bundle. */
export function toEdgeCurve(ed: EdgeData, edgeQuery: string): EdgeCurve {
  const id = edgeQuery
  switch (ed.kind) {
    case 'line': {
      const dir = sub(ed.end, ed.start)
      return {
        id, kind: 'line',
        point: midpoint(ed.start, ed.end),
        axis: normalize(dir) as Vec3,
        endpoints: [ed.start, ed.end],
      }
    }
    case 'circle':
    case 'arc': {
      const startPt = circlePoint(ed.center, ed.radius, ed.axis, ed.x_axis, ed.angle_start)
      const endPt = circlePoint(ed.center, ed.radius, ed.axis, ed.x_axis, ed.angle_end)
      return {
        id, kind: 'circle',
        point: ed.center,
        axis: ed.axis,
        radius: ed.radius,
        endpoints: [startPt, endPt],
        x_axis: ed.x_axis,
        angle_start: ed.angle_start,
        angle_end: ed.angle_end,
      }
    }
    case 'ellipse': {
      const startPt = ellipsePoint(ed.center, ed.a, ed.b, ed.axis, ed.x_axis, ed.angle_start)
      const endPt = ellipsePoint(ed.center, ed.a, ed.b, ed.axis, ed.x_axis, ed.angle_end)
      return {
        id, kind: 'ellipse',
        point: ed.center,
        axis: ed.axis,
        radius: ed.a,
        endpoints: [startPt, endPt],
        x_axis: ed.x_axis,
        minor_radius: ed.b,
        angle_start: ed.angle_start,
        angle_end: ed.angle_end,
      }
    }
    case 'spline': {
      const pts = ed.points
      const midIdx = Math.floor(pts.length / 2)
      return {
        id, kind: 'b-spline',
        point: pts[midIdx],
        endpoints: [pts[0], pts[pts.length - 1]],
        points: pts,
      }
    }
  }
}

// Both flatteners accept an already-flat typed array too, so a typed-array mesh
// (a possible future producer) is copied, never reused: a bundle's arrays must
// be owned by the bundle, because bundleTransferables transfers them and
// reusing an engine-owned buffer would detach the producer's cache.
function flattenVerts(verts: [number, number, number][] | Float32Array): Float32Array {
  if (verts instanceof Float32Array) return new Float32Array(verts)
  const out = new Float32Array(verts.length * 3)
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i]
    out[i * 3] = v[0]; out[i * 3 + 1] = v[1]; out[i * 3 + 2] = v[2]
  }
  return out
}

function flattenFaces(faces: [number, number, number][] | Uint32Array): Uint32Array {
  if (faces instanceof Uint32Array) return new Uint32Array(faces)
  const out = new Uint32Array(faces.length * 3)
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]
    out[i * 3] = f[0]; out[i * 3 + 1] = f[1]; out[i * 3 + 2] = f[2]
  }
  return out
}

function toUint32(arr: number[]): Uint32Array {
  const out = new Uint32Array(arr.length)
  for (let i = 0; i < arr.length; i++) out[i] = arr[i]
  return out
}

/**
 * Each face's axial extent along its own analytic axis, for the cylinder faces
 * a single-pick readout states a length for. One pass over the body's triangles
 * serves every face, the same shape `faceAxialMidpoints` uses for the anchors;
 * a face with no frame or no triangle is simply absent, which reads as "no
 * length stated" rather than a made-up zero.
 */
function faceAxialLengths(partResult: PartResult, fds: FaceData[]): Map<number, number> {
  const out = new Map<number, number>()
  const wanted = new Set<number>()
  const origins: Vec3[] = []
  const axes: Vec3[] = []
  for (let i = 0; i < fds.length; i++) {
    if (fds[i].surface_type !== 'cylinderface') continue
    const frame = fds[i].surface_frame
    if (!frame) continue
    const axis = normalize(frame.axis)
    if (axis[0] === 0 && axis[1] === 0 && axis[2] === 0) continue
    wanted.add(i)
    origins[i] = frame.origin
    axes[i] = axis
  }
  if (wanted.size === 0) return out

  const mesh = partResult.mesh
  const triangles = mesh?.faces
  const triangleToFace = mesh?.triangle_to_face
  const vertices = mesh?.vertices
  if (!triangles || !triangleToFace || !vertices) return out
  const isFlat = triangles instanceof Uint32Array
  const cornerIndex = (tri: number, k: number): number =>
    isFlat ? (triangles as Uint32Array)[tri * 3 + k] : (triangles as [number, number, number][])[tri][k]
  const triCount = isFlat ? (triangles as Uint32Array).length / 3 : triangles.length

  const spans = new Map<number, { lo: number; hi: number }>()
  for (let tri = 0; tri < triCount; tri++) {
    const face = triangleToFace[tri]
    if (!wanted.has(face)) continue
    const origin = origins[face]
    const axis = axes[face]
    for (let k = 0; k < 3; k++) {
      const v = vertexAt(vertices, cornerIndex(tri, k))
      const t = (v[0] - origin[0]) * axis[0] + (v[1] - origin[1]) * axis[1] + (v[2] - origin[2]) * axis[2]
      const span = spans.get(face)
      if (!span) spans.set(face, { lo: t, hi: t })
      else {
        if (t < span.lo) span.lo = t
        if (t > span.hi) span.hi = t
      }
    }
  }
  for (const [face, span] of spans) {
    const length = span.hi - span.lo
    if (Number.isFinite(length) && length > 0) out.set(face, length)
  }
  return out
}

/**
 * The face facts the assembly measurement reads, aligned with `face_data` so a
 * render face index names its own fact. The boundary walks are translated from
 * ancestry queries to edge indices here, where both query arrays are still in
 * hand; a face whose walk names an edge the bundle does not carry keeps no
 * walk, so it cannot be mistaken for a disc.
 */
function toFaceFacts(partResult: PartResult, fds: FaceData[]): BundleFaceFact[] {
  const edgeIndex = new Map<string, number>()
  partResult.edge_queries?.forEach((query, index) => {
    if (query) edgeIndex.set(query, index)
  })
  const walks = partResult.mesh?.face_edge_queries
  const lengths = faceAxialLengths(partResult, fds)
  return fds.map((fd, index) => {
    const fact: BundleFaceFact = {
      centroid: [...fd.centroid] as Vec3,
      normal: [...fd.normal] as Vec3,
    }
    if (fd.surface_type !== undefined) fact.surface_type = fd.surface_type
    if (fd.area !== undefined) fact.area = fd.area
    if (fd.surface_frame) {
      fact.frame = {
        origin: [...fd.surface_frame.origin] as Vec3,
        axis: [...fd.surface_frame.axis] as Vec3,
        ...(fd.surface_frame.radius !== undefined && { radius: fd.surface_frame.radius }),
        ...(fd.surface_frame.semi_angle !== undefined && { semi_angle: fd.surface_frame.semi_angle }),
        ...(fd.surface_frame.minor_radius !== undefined && { minor_radius: fd.surface_frame.minor_radius }),
      }
    }
    const walk = walks?.[index]
    if (walk) {
      const mapped = walk.map(query => edgeIndex.get(query))
      // An incomplete walk cannot be classified: dropping the unknown entry
      // would let a face whose boundary the bundle cannot fully name look round.
      if (mapped.every((edge): edge is number => edge !== undefined)) fact.face_edges = mapped
    }
    const length = lengths.get(index)
    if (length !== undefined) fact.axial_length = length
    return fact
  })
}

/** Copied so the bundle owns the array: it is transferred to the anchor worker. */
function copyEdgeVertices(edgeVertices?: [number, number][]): [number, number][] | undefined {
  return edgeVertices?.map(([first, last]) => [first, last])
}

/** Convert a single BodyResult (raw from tessellation) to a BodyMesh for the bundle. */
export function toPartMesh(partResult: PartResult): PartMesh {
  const mesh = partResult.mesh
  const edges: EdgeCurve[] = []
  if (partResult.edges && partResult.edge_queries) {
    for (let i = 0; i < partResult.edges.length; i++) {
      // `?? ''` because the zip is positional and `edge_queries` can be shorter
      // than `edges` (a bundle produced before solidToEdges padded, or one that
      // arrived from outside this kernel). An unguarded index puts `undefined`
      // into `id`, which is typed `string`: no throw, just a bundle of edges
      // whose id nothing matches.
      edges.push(toEdgeCurve(partResult.edges[i], partResult.edge_queries[i] ?? ''))
    }
  }
  if (!mesh) {
    return {
      partId: '',
      mesh: {
        vertices: new Float32Array(0),
        indices: new Uint32Array(0),
        faceIdsPerTriangle: new Uint32Array(0),
      },
      edges,
      edgeVertices: copyEdgeVertices(partResult.edge_vertices),
    }
  }
  // Always flatten to a fresh copy; never reuse an engine-owned typed array.
  const vertices = flattenVerts(mesh.vertices as [number, number, number][] | Float32Array)
  const indices = flattenFaces(mesh.faces as [number, number, number][] | Uint32Array)
  const triCount = indices.length / 3
  const faceIdsPerTriangle = mesh.triangle_to_face
    ? toUint32(mesh.triangle_to_face)
    : new Uint32Array(triCount)
  return {
    partId: '',
    mesh: { vertices, indices, faceIdsPerTriangle },
    edges,
    edgeVertices: copyEdgeVertices(partResult.edge_vertices),
    ...(mesh.face_data ? { faces: toFaceFacts(partResult, mesh.face_data) } : {}),
    // Copied, so the bundle owns them: it is transferred to the anchor worker
    // and an engine-owned array would detach the producer's result.
    hiddenEdges: partResult.hidden_edges ? [...partResult.hidden_edges] : undefined,
    hiddenVertices: partResult.hidden_vertices ? [...partResult.hidden_vertices] : undefined,
  }
}

/** The part_style fields that are not part of a body's look. Everything else in
 *  an entry is, so a new style property reaches the assembly by default. */
export const PART_STYLE_NOT_LOOK = ['name', 'visible', 'created_by'] as const satisfies
  readonly Exclude<keyof PartStyleEntry, keyof PartLook>[]

/**
 * A body's look in the assembly: the part document's own part_style (what the
 * part editor shows, including a user recolour). A body with no colour there
 * takes the one its STEP file gave it (a headless add_step_part document has no
 * part_style until a write-back runs on it). Undefined when nothing is set.
 * Copied, so the bundle owns it.
 */
export function bundlePartLook(
  partId: string,
  partResult: PartResult,
  partStyle: Readonly<Record<string, PartStyleEntry>> | undefined,
): PartLook | undefined {
  const style: PartStyleEntry = { ...partStyle?.[partId] }
  for (const field of PART_STYLE_NOT_LOOK) delete style[field]
  const look: PartLook = style
  look.color ??= partResult.import_color
  if (look.finish) look.finish = { ...look.finish }
  // An unset property stays absent rather than undefined, so a bundle reads the
  // same after a structured clone as after a JSON copy.
  for (const field of Object.keys(look) as (keyof PartLook)[]) {
    if (look[field] === undefined) delete look[field]
  }
  return Object.keys(look).length > 0 ? look : undefined
}

export function bundlePartIds(store: Record<string, PartSolid>): string[] {
  return Object.entries(store)
    .filter(([, part]) => part.shape !== null)
    .map(([id]) => id)
}

/** Build a PartBundle from the raw solve output (tuples still in place from tessellation). */
export function toPartBundle(
  doc_id: string,
  content_hash: string,
  partResults: Record<string, PartResult>,
  partStyle?: Readonly<Record<string, PartStyleEntry>>,
  sheets?: Readonly<Record<string, SheetResult>>,
  featureResults?: Readonly<Record<string, SketchData>>,
  lengthUnit: LengthUnit = 'mm',
): PartBundle {
  const parts: PartMesh[] = []
  // Feature visibility does not filter this: a feature-level flag only hides a
  // reference overlay, and the assembly shows the part as built.
  const threadSites = featureResults === undefined
    ? null
    : collectMarkSites(
      Object.keys(featureResults).map(id => ({ id })),
      featureResults,
      lengthUnit,
    )
  // Anchor ids are deterministic from the element's stable geom_hash + kind, so
  // a persisted mate ref survives any rebuild with no cache at all. The old
  // minter drew a random prefix per build, which stranded every ref on a cache
  // wipe. Two elements that hash to one id (a tier-1 collision: same geom_hash,
  // same kind) never share it: the first keeps the bare id, later ones get a
  // disambiguation suffix.
  const mintedBaseIds = new Map<string, number>()
  const mintAnchorId = (geomHash: string, kind: AnchorKind): string => {
    const base = anchorIdFor(geomHash, kind)
    const n = mintedBaseIds.get(base) ?? 0
    mintedBaseIds.set(base, n + 1)
    return n === 0 ? base : `${base}_${n + 1}`
  }
  const allAnchors: Record<string, Anchor> = {}
  const partAnchors: Record<string, string[]> = {}
  for (const [partId, part] of Object.entries(partResults)) {
    const { anchors, entityAnchors } = extractPartAnchors(part, mintAnchorId)
    partAnchors[partId] = Object.keys(anchors)
    const look = bundlePartLook(partId, part, partStyle)
    const sheet = bundleSheetOf(sheets?.[partId])
    const threads = bundleThreadFaces(part, threadSites)
    parts.push({
      ...toPartMesh(part),
      partId,
      entityAnchors,
      ...(look !== undefined && { look }),
      ...(sheet !== undefined && { sheet }),
      ...(threads !== undefined && { threads }),
    })
    Object.assign(allAnchors, anchors)
  }
  // The part frame is intrinsic to the document, so every bundle carries it,
  // even one with no geometry. Minted after the body anchors so an entity id
  // keeps its bare hash; the fixed geom_hash tokens cannot collide with a `@u|`
  // construction UUID. The point/axis are copied so the bundle owns them, the
  // same rule the mesh arrays follow.
  const frameAnchors: string[] = []
  for (const anchor of Object.values(PART_FRAME_ANCHORS)) {
    const id = mintAnchorId(anchor.geom_hash, anchor.kind)
    frameAnchors.push(id)
    allAnchors[id] = {
      ...anchor,
      point: [...anchor.point] as Vec3,
      axis: [...anchor.axis] as Vec3,
    }
  }
  return {
    doc_id, content_hash, schema: BUNDLE_SCHEMA, bodies: parts, anchors: allAnchors,
    partAnchors, frameAnchors,
  }
}

/** The view one assembly instance sees of a document bundle. */
export type PartViewResult =
  | {
    ok: true
    // The selected part id: explicit, or the only part of a single-part
    // legacy binding. Absent for an empty legacy bundle.
    partId?: string
    meshes: PartMesh[]
    // Only the selected part's anchors plus the document frame.
    anchors: Record<string, Anchor>
  }
  | {
    ok: false
    reason: 'missing-part' | 'legacy-multi-part' | 'assembly-target'
    error: string
  }

/** The named refusal for an explicit `part_id` that is no longer in the document. */
export const MISSING_PART_ERROR = 'The chosen part is no longer in this part document.'

/**
 * Select the part an assembly instance shows from its document bundle. The
 * bundle build stays whole-document and cached; this only slices. The rules
 * are fail-safe: an explicit miss never falls back to another body, and a
 * legacy whole-document binding of a multi-part document refuses rather than
 * drawing every part.
 */
export function partViewOfBundle(bundle: PartBundle, partId?: string): PartViewResult {
  if ((bundle as { leaves?: unknown }).leaves !== undefined) {
    if (partId !== undefined) {
      return {
        ok: false,
        reason: 'assembly-target',
        error: 'An assembly instance cannot carry a part id',
      }
    }
    return {
      ok: true,
      meshes: bundle.bodies,
      anchors: bundle.anchors,
    }
  }
  const legacyWithoutOwnership = bundle.partAnchors === undefined
    && bundle.frameAnchors === undefined
    && bundle.bodies.length <= 1
  const frame: Record<string, Anchor> = {}
  for (const id of bundle.frameAnchors ?? []) {
    const anchor = bundle.anchors[id]
    if (anchor !== undefined) frame[id] = anchor
  }
  const ownedFor = (id: string): readonly string[] => {
    if (bundle.partAnchors !== undefined) return bundle.partAnchors[id] ?? []
    // A malformed multi-body bundle without ownership still must not leak a
    // sibling's anchors: derive one body's owned ids from its entity slots.
    const mesh = bundle.bodies.find(candidate => candidate.partId === id)
    if (mesh?.entityAnchors === undefined) return []
    const slots = mesh.entityAnchors
    return [...new Set([...slots.faces.flat(), ...slots.edges.flat(), ...slots.vertices.flat()])]
  }
  const anchorsFor = (id: string): Record<string, Anchor> => {
    if (legacyWithoutOwnership) return { ...bundle.anchors }
    const owned = ownedFor(id)
    const out: Record<string, Anchor> = { ...frame }
    let live = 0
    for (const anchorId of owned) {
      const anchor = bundle.anchors[anchorId]
      if (anchor === undefined) continue
      live++
      out[anchorId] = anchor
    }
    // A single-body fixture whose anchors were replaced while the ownership
    // list still names the old ids keeps the legacy whole dictionary view. On a
    // multi-body bundle a stale ownership list never leaks sibling anchors.
    if (owned.length > 0 && live === 0 && bundle.bodies.length === 1) return { ...bundle.anchors }
    return out
  }
  if (partId !== undefined) {
    const mesh = bundle.bodies.find(candidate => candidate.partId === partId)
    // A body fixture without a partId can never match an explicit ref.
    if (mesh === undefined) {
      return { ok: false, reason: 'missing-part', error: MISSING_PART_ERROR }
    }
    return { ok: true, partId, meshes: [mesh], anchors: anchorsFor(partId) }
  }
  if (bundle.bodies.length === 1) {
    const mesh = bundle.bodies[0]
    return {
      ok: true,
      ...(mesh.partId !== undefined && mesh.partId !== '' && { partId: mesh.partId }),
      meshes: [mesh],
      anchors: anchorsFor(mesh.partId ?? ''),
    }
  }
  if (bundle.bodies.length === 0) {
    return { ok: true, meshes: [], anchors: legacyWithoutOwnership ? { ...bundle.anchors } : frame }
  }
  return {
    ok: false,
    reason: 'legacy-multi-part',
    error: `This part document has ${bundle.bodies.length} parts; replace this instance with one part.`,
  }
}

/**
 * The body's marked faces as a sparse list, matched once here by construction
 * UUID where the face queries still exist. Copied, so the bundle owns them.
 */
function bundleThreadFaces(part: PartResult, sites: ThreadSiteIndex | null): BundleThreadFace[] | undefined {
  const mesh = part.mesh
  if (!mesh) return undefined
  const perFace = markedFaces(mesh, sites)
  if (perFace === null) return undefined
  const out: BundleThreadFace[] = []
  perFace.forEach((site, face) => {
    if (site === null) return
    const knurl = site.mark.type === 'knurl'
    out.push({
      face,
      center: [...site.center] as Vec3,
      axis: [...site.axis] as Vec3,
      length: site.length,
      pitch: site.pitch,
      ...(knurl && site.mark.type === 'knurl' && { pattern: site.mark.pattern }),
      ...(knurl && { wall: site.wall }),
    })
  })
  return out
}

/** The flat a sheet body contributes: a tracked body has one; an ended body
 *  carries none. The arrays and curves are copied so the bundle owns them: it
 *  is transferred to the anchor worker. */
function bundleSheetOf(sheet: SheetResult | undefined): BundleSheet | undefined {
  if (sheet === undefined) return undefined
  return {
    flat: sheet.flat,
    bend_table: sheet.flat.bend_table.map((row) => ({ ...row })),
    thickness: sheet.model.thickness,
    k: sheet.model.k_factor,
  }
}

function scaleVec(v: Vec3, factor: number): Vec3 {
  return [v[0] * factor, v[1] * factor, v[2] * factor]
}

/**
 * Re-express a freshly built bundle in the assembly's millimetre frame. An
 * assembly document has no length unit, so its mate offsets and instance
 * transforms are millimetres; a part's stored numbers are in its own unit, and
 * an inch part enters at 25.4 times its stored size. Positions and lengths
 * scale; axes and normals are already unit vectors and stay as they are.
 *
 * Mutates the bundle it is given: it comes straight from `toPartBundle`, and
 * copying every mesh a second time would double the build's allocation.
 */
export function scaleBundleToMillimetres(bundle: PartBundle, factor: number): PartBundle {
  if (factor === 1) return bundle
  for (const part of bundle.bodies) {
    const vertices = part.mesh.vertices
    for (let i = 0; i < vertices.length; i++) vertices[i] *= factor
    for (const edge of part.edges) {
      edge.point = scaleVec(edge.point, factor)
      edge.endpoints = [scaleVec(edge.endpoints[0], factor), scaleVec(edge.endpoints[1], factor)]
      if (edge.radius !== undefined) edge.radius *= factor
      if (edge.minor_radius !== undefined) edge.minor_radius *= factor
      if (edge.points !== undefined) edge.points = edge.points.map(p => scaleVec(p, factor))
    }
    for (const face of part.faces ?? []) {
      face.centroid = scaleVec(face.centroid, factor)
      if (face.frame) {
        face.frame.origin = scaleVec(face.frame.origin, factor)
        if (face.frame.radius !== undefined) face.frame.radius *= factor
        if (face.frame.minor_radius !== undefined) face.frame.minor_radius *= factor
      }
      // An area is the only quantity that is not linear: a face 25.4 times
      // larger is 25.4 squared times the area.
      if (face.area !== undefined) face.area *= factor * factor
      if (face.axial_length !== undefined) face.axial_length *= factor
    }
  }
  for (const part of bundle.bodies) {
    if (part.sheet !== undefined) part.sheet = scaleBundleSheet(part.sheet, factor)
    // Centre, run length and pitch are lengths; the axis is a unit vector.
    for (const thread of part.threads ?? []) {
      thread.center = scaleVec(thread.center, factor)
      thread.length *= factor
      thread.pitch *= factor
      if (thread.wall !== undefined) thread.wall *= factor
    }
  }
  for (const anchor of Object.values(bundle.anchors)) {
    anchor.point = scaleVec(anchor.point, factor)
  }
  return bundle
}

function scaleCurve(curve: FlatCurve, factor: number): FlatCurve {
  if (curve.kind === 'line') {
    return { ...curve, a: [curve.a[0] * factor, curve.a[1] * factor], b: [curve.b[0] * factor, curve.b[1] * factor] }
  }
  if (curve.kind === 'arc') {
    return {
      ...curve,
      centre: [curve.centre[0] * factor, curve.centre[1] * factor],
      radius: curve.radius * factor,
    }
  }
  return { ...curve, poles: curve.poles.map(p => [p[0] * factor, p[1] * factor] as [number, number]) }
}

function scaleLoop(loop: FlatLoop, factor: number): FlatLoop {
  return loop.map(curve => scaleCurve(curve, factor))
}

/** Scale a flat pattern's lengths. K, angles and the bend table's angles do not
 *  scale; every length that reaches the shop does. */
export function scaleBundleSheet(sheet: BundleSheet, factor: number): BundleSheet {
  const flat = sheet.flat
  return {
    thickness: sheet.thickness * factor,
    k: sheet.k,
    bend_table: sheet.bend_table.map(row => ({
      ...row,
      inner_radius: row.inner_radius * factor,
      ba: row.ba * factor,
      bend_deduction: row.bend_deduction === null ? null : row.bend_deduction * factor,
      outer_setback: row.outer_setback === null ? null : row.outer_setback * factor,
    })),
    flat: {
      ...flat,
      outer: scaleLoop(flat.outer, factor),
      holes: flat.holes.map(loop => scaleLoop(loop, factor)),
      forms: flat.forms.map(form => ({
        ...form,
        footprint: scaleLoop(form.footprint, factor),
        centre: [form.centre[0] * factor, form.centre[1] * factor],
      })),
      bend_lines: flat.bend_lines.map(line => ({
        ...line,
        a: [line.a[0] * factor, line.a[1] * factor],
        b: [line.b[0] * factor, line.b[1] * factor],
      })),
      fixed_frame: {
        rot: flat.fixed_frame.rot,
        trans: [
          flat.fixed_frame.trans[0] * factor,
          flat.fixed_frame.trans[1] * factor,
          flat.fixed_frame.trans[2] * factor,
        ],
      },
      area: flat.area * factor * factor,
      bbox: [
        [flat.bbox[0][0] * factor, flat.bbox[0][1] * factor],
        [flat.bbox[1][0] * factor, flat.bbox[1][1] * factor],
      ],
      min_web: flat.min_web * factor,
    },
  }
}

// ─── Anchor extraction ───

function faceTypeToAnchorKind(st: string | null | undefined): AnchorKind | null {
  if (st === 'flatface') return 'plane'
  if (st === 'cylinderface') return 'cylinder'
  if (st === 'coneface') return 'cone'
  if (st === 'sphereface') return 'sphere'
  if (st === 'torusface') return 'torus'
  return null  // skip unsupported (bspline/bezier/other)
}

function edgeAnchorKind(ed: EdgeData): AnchorKind | null {
  if (ed.kind === 'line') return 'line'
  if (ed.kind === 'circle' || ed.kind === 'arc') return 'circle'
  if (ed.kind === 'ellipse') return 'ellipse'
  return null  // skip spline
}

// Same angle slack the kernel's edge reader separates a full circle from an arc with.
const FULL_TURN_TOL = 1e-4

/**
 * The mid-sweep point of an open arc or ellipse edge, or null for an edge that
 * has none. A closed curve has no ends and so no middle; a line's own anchor
 * already is its midpoint.
 *
 * The raw angle mean is the sweep midpoint because OCC publishes an ascending
 * contiguous range, even across the 2 pi seam (a 350 to 10 degree arc reads
 * 6.108..6.458 rad, whose mean is 360 degrees). That ascending range contract
 * is pinned by solveAssembly.arcMidpointRevealReal.test.ts; a wrapped
 * [350, 10] range would put the mean on the complement instead.
 */
function edgeMidSweepPoint(ed: EdgeData): Vec3 | null {
  switch (ed.kind) {
    case 'arc':
      return circlePoint(ed.center, ed.radius, ed.axis, ed.x_axis, (ed.angle_start + ed.angle_end) / 2)
    case 'ellipse':
      // Unlike circle/arc, a full and a partial ellipse share one edge kind.
      if (Math.abs(ed.angle_end - ed.angle_start) >= 2 * Math.PI - FULL_TURN_TOL) return null
      return ellipsePoint(ed.center, ed.a, ed.b, ed.axis, ed.x_axis, (ed.angle_start + ed.angle_end) / 2)
    default:
      return null
  }
}

function edgeAnchorPoint(ed: EdgeData): Vec3 {
  switch (ed.kind) {
    case 'line': return midpoint(ed.start, ed.end)
    case 'circle': case 'arc': return ed.center
    case 'ellipse': return ed.center
    case 'spline': {
      const midIdx = Math.floor(ed.points.length / 2)
      return ed.points[midIdx]
    }
  }
}

/**
 * The anchor kinds whose point is one representative point of an AXIS rather
 * than the face's whole identity. They are the kinds whose extent is measured
 * axially at build time (`faceAxialMidpoints`) and the kinds descriptor
 * matching measures against the axis line. A sphere is absent on purpose: its
 * centre IS its identity, and its axis is a placeholder.
 */
const AXIAL_ANCHOR_KINDS: ReadonlySet<string> = new Set(['cylinder', 'cone', 'torus'])

/** One mesh vertex, in typed-array or tuple-array shape. */
function vertexAt(verts: Mesh3D['vertices'], i: number): Vec3 {
  return verts instanceof Float32Array ? [verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]] : verts[i]
}

/**
 * For every cylinder/cone/torus face, the axial parameter t such that
 * `origin + t * normalize(axis)` is the MIDPOINT of that face's own extent.
 *
 * `surface_frame.origin` is wherever OCC built the surface: the extrude's start
 * plane, the cut tool's start, the cone's construction point. That is an end of
 * the face or outside the face entirely, and a mate welds whatever point it is
 * handed, so the anchor has to be the middle of the face it names. The extent
 * comes from the body's own tessellation: one pass over the triangles serves
 * every face, where a per-face scan would be quadratic.
 *
 * A face whose extent cannot be measured (no mesh, no triangle-to-face map, a
 * sliver that tessellated to nothing) gets no entry, and its anchor falls back
 * to the frame origin -- the old anchor, which is at least on the axis.
 */
function faceAxialMidpoints(partResult: PartResult, fds: FaceData[]): Map<number, number> {
  const out = new Map<number, number>()
  const wanted = new Set<number>()
  const origins: Vec3[] = []
  const axes: Vec3[] = []
  for (let i = 0; i < fds.length; i++) {
    const fd = fds[i]
    const kind = faceTypeToAnchorKind(fd.surface_type)
    if (!kind || !AXIAL_ANCHOR_KINDS.has(kind)) continue
    const frame = fd.surface_frame
    if (!frame) continue
    wanted.add(i)
    origins[i] = frame.origin
    axes[i] = normalize(frame.axis)
  }
  if (wanted.size === 0) return out

  const mesh = partResult.mesh
  const triangles = mesh?.faces
  const triangleToFace = mesh?.triangle_to_face
  const vertices = mesh?.vertices
  if (!triangles || !triangleToFace || !vertices) return out
  const isFlat = triangles instanceof Uint32Array
  const cornerIndex = (tri: number, k: number): number =>
    isFlat ? (triangles as Uint32Array)[tri * 3 + k] : (triangles as [number, number, number][])[tri][k]
  const triCount = isFlat ? (triangles as Uint32Array).length / 3 : triangles.length

  const spans = new Map<number, { lo: number; hi: number }>()
  for (let tri = 0; tri < triCount; tri++) {
    const face = triangleToFace[tri]
    if (!wanted.has(face)) continue
    const origin = origins[face]
    const axis = axes[face]
    for (let k = 0; k < 3; k++) {
      const v = vertexAt(vertices, cornerIndex(tri, k))
      const t = (v[0] - origin[0]) * axis[0] + (v[1] - origin[1]) * axis[1] + (v[2] - origin[2]) * axis[2]
      const span = spans.get(face)
      if (!span) {
        spans.set(face, { lo: t, hi: t })
      } else {
        if (t < span.lo) span.lo = t
        if (t > span.hi) span.hi = t
      }
    }
  }
  for (const [face, span] of spans) out.set(face, (span.lo + span.hi) / 2)
  return out
}

/**
 * A face anchor's point + axis. A plane's axis IS its normal (unchanged). A
 * curved face's axis comes ONLY from `surface_frame` -- never from
 * `normal`, which is radial on a cylinder/cone and would make a coaxial mate
 * align two radial vectors instead of two axes. No frame (a bundle built
 * before this field existed, or an unreadable surface class) means no anchor:
 * fail-safe over fail-wrong.
 *
 * For an axial kind the point is the midpoint of the face's own extent along
 * that axis (`axialMid`), not the frame origin: two mated features then meet in
 * the middle of their faces instead of at one end. An unmeasurable extent keeps
 * the frame origin, so the failure mode is the old anchor, never a stray point.
 */
function faceAnchorPointAxis(
  kind: AnchorKind, fd: FaceData, axialMid?: number,
): { point: Vec3; axis: Vec3 } | null {
  if (kind === 'plane') return { point: fd.centroid, axis: fd.normal }
  const frame = fd.surface_frame
  if (!frame) return null
  if (kind === 'sphere') return { point: frame.origin, axis: [0, 0, 1] }
  if (axialMid === undefined) return { point: frame.origin, axis: frame.axis }
  const n = normalize(frame.axis)
  return {
    point: [
      frame.origin[0] + n[0] * axialMid,
      frame.origin[1] + n[1] * axialMid,
      frame.origin[2] + n[2] * axialMid,
    ],
    axis: frame.axis,
  }
}

function edgeAnchorAxis(ed: EdgeData): Vec3 {
  switch (ed.kind) {
    case 'line': return normalize(sub(ed.end, ed.start))
    case 'circle': case 'arc': return ed.axis
    case 'ellipse': return ed.axis
    case 'spline': return [0, 0, 0]
  }
}

/**
 * The construction-UUID token (`@u|<uuid>`) of a primitive's ancestry query,
 * the anchor's durable key, or null when the query names none.
 */
function uuidTokenOfQuery(query: string | undefined): string | null {
  // Absent or malformed is "unnamed", never a throw. solidToEdges/solidToVertices
  // pad their arrays with '' so the positional zip below cannot run off the end,
  // the way solidToMesh has always padded face_queries -- but a BodyResult can
  // also arrive from outside this kernel (a cached bundle, a remote solve), so
  // this stays a real guard rather than an assertion. Degrading to "unnamed"
  // beats taking the whole bundle's anchors down: toPartBundle's body loop has
  // no per-body catch.
  if (!query?.startsWith('?')) return null
  let ids: string[]
  try {
    ids = parseAncestry(query)[0]
  } catch {
    return null
  }
  const [uuid] = partitionAncestryIds(ids).uuids
  return uuid === undefined ? null : constructionUuidToken(uuid)
}

export interface PartAnchorExtraction {
  anchors: Record<string, Anchor>
  // Positional entity → anchor-id lists, the join a pick needs.
  entityAnchors: EntityAnchorIndex
}

/**
 * Extract all supported anchors from a single BodyResult.
 * Skips freeform (bspline) faces and spline edges. All vertices are kept.
 * A skipped entity keeps its slot in `entityAnchors` with an empty list, so the
 * positional join to `faceIdsPerTriangle` / `edges` / `vertices` stays intact.
 * Each loop below is therefore bounded by its ENTITY array -- `face_data`,
 * `edges`, `vertices` -- and never by the parallel query array. Bounding by the
 * queries is the bug this whole seam keeps producing: the query array is the one
 * that can come up short, and a short `entityAnchors` list silently drops the
 * tail entities out of the join (`assemblyPick` even reads
 * `entityAnchors.faces.length` as the face count).
 * @param mintId factory for deterministic anchor ids within this bundle, keyed
 *        on the anchor's own geom_hash + kind.
 */
export function extractPartAnchors(
  partResult: PartResult,
  mintId: (geomHash: string, kind: AnchorKind) => string,
): PartAnchorExtraction {
  const anchors: Record<string, Anchor> = {}
  const entityAnchors: EntityAnchorIndex = { faces: [], edges: [], vertices: [] }
  const created_by = partResult.created_by || ''

  const emit = (slot: string[][], anchor: Anchor): void => {
    const id = mintId(anchor.geom_hash, anchor.kind)
    anchors[id] = anchor
    slot[slot.length - 1].push(id)
  }

  // Face anchors: centroid + normal from face_data, kind from surface_type.
  const fqs = partResult.mesh?.face_queries
  const fds = partResult.mesh?.face_data
  if (fds) {
    // Measured once per body: one pass over its triangles, not one per face.
    const axialMids = faceAxialMidpoints(partResult, fds)
    for (let i = 0; i < fds.length; i++) {
      entityAnchors.faces.push([])
      const fd = fds[i]
      const fq = fqs?.[i]
      const desc = uuidTokenOfQuery(fq)
      if (!desc) continue
      const kind = faceTypeToAnchorKind(fd?.surface_type)
      if (!kind) continue
      const pa = faceAnchorPointAxis(kind, fd, axialMids.get(i))
      if (!pa) continue
      emit(entityAnchors.faces, {
        kind,
        point: pa.point,
        axis: pa.axis,
        geom_hash: desc,
        created_by,
      })
    }
  }

  // Edge anchors: representative point + axis from EdgeData.
  if (partResult.edges) {
    for (let i = 0; i < partResult.edges.length; i++) {
      entityAnchors.edges.push([])
      const ed = partResult.edges[i]
      const kind = edgeAnchorKind(ed)
      if (!kind) continue
      const eq = partResult.edge_queries?.[i]
      const desc = uuidTokenOfQuery(eq)
      if (!desc) continue
      emit(entityAnchors.edges, {
        kind,
        point: edgeAnchorPoint(ed),
        axis: edgeAnchorAxis(ed),
        geom_hash: desc,
        created_by,
      })
      // An open arc or ellipse also offers its mid-sweep point as a mate
      // target: its centre anchor is not on the curve, and the user may want
      // the middle of the fillet.
      const mid = edgeMidSweepPoint(ed)
      if (mid) {
        emit(entityAnchors.edges, {
          kind: 'point',
          point: mid,
          axis: [0, 0, 1],
          geom_hash: desc,
          created_by,
        })
      }
    }
  }

  // Vertex anchors: point from vertices array.
  if (partResult.vertices) {
    for (let i = 0; i < partResult.vertices.length; i++) {
      entityAnchors.vertices.push([])
      const vq = partResult.vertex_queries?.[i]
      const desc = uuidTokenOfQuery(vq)
      if (!desc) continue
      emit(entityAnchors.vertices, {
        kind: 'point',
        point: partResult.vertices[i] as Vec3,
        axis: [0, 0, 1],
        geom_hash: desc,
        created_by,
      })
    }
  }

  return { anchors, entityAnchors }
}

// ─── Anchor migration ───

function distSq(a: Vec3, b: Vec3): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
}

// The point-distance tie guard shared by the build-time remap and the
// resolve-time descriptor fallback. Two candidates closer than this are a tie,
// and a tie refuses rather than guessing.
export const ANCHOR_TIE_EPSILON_SQ = 1e-10

// The fields descriptor matching reads, a structural subset of both `Anchor`
// and `MateAnchorDescriptor`. A descriptor table and an anchor dict are both
// legal inputs, which is what lets resolve-time matching run on either.
export interface AnchorMatchInput {
  geom_hash: string
  kind: string
  created_by: string
  point: Vec3
  // Carried by a bundle anchor, absent from a stored descriptor: the axis an
  // axial kind is matched against. A descriptor point is a position captured at
  // pick time, so after the anchor moved from the surface frame origin to the
  // face's axial midpoint it can sit at either end of that axis (or past one);
  // the distance to the AXIS LINE still names the face, where a 3D point
  // distance can prefer a sibling face on another axis.
  axis?: Vec3
}

/** Primary (distance to the axis line, or to the point) then axial offset. */
interface MatchKey {
  primary: number
  secondary: number
}

function matchKey(p: Vec3, a: AnchorMatchInput): MatchKey {
  if (a.axis && AXIAL_ANCHOR_KINDS.has(a.kind)) {
    const n = normalize(a.axis)
    const dx = p[0] - a.point[0]
    const dy = p[1] - a.point[1]
    const dz = p[2] - a.point[2]
    const along = dx * n[0] + dy * n[1] + dz * n[2]
    // Clamped: a point ON the line squares to a hair below zero from rounding.
    const perpSq = Math.max(0, dx * dx + dy * dy + dz * dz - along * along)
    return { primary: perpSq, secondary: along * along }
  }
  return { primary: distSq(p, a.point), secondary: 0 }
}

/**
 * Whether key `a` clearly beats `b`: clearly better on the primary, or within
 * the tie epsilon on the primary and clearly better on the secondary. A margin
 * the epsilon cannot see orders nothing, which is what keeps a near-tie
 * refusing instead of picking a side on rounding noise.
 */
function keyBeats(a: MatchKey, b: MatchKey): boolean {
  if (a.primary <= b.primary - ANCHOR_TIE_EPSILON_SQ) return true
  if (b.primary <= a.primary - ANCHOR_TIE_EPSILON_SQ) return false
  return a.secondary <= b.secondary - ANCHOR_TIE_EPSILON_SQ
}

/**
 * The id of the candidate that clearly beats EVERY other one, or undefined for
 * an empty set or a tie. Beating only the nearest rival is not enough: a
 * candidate no epsilon can separate from the winner means there is no unique
 * answer, and a tie refuses rather than guessing.
 */
function uniqueNearestId(candidates: [string, AnchorMatchInput][], p: Vec3): string | undefined {
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0][0]
  const keys = candidates.map(([, a]) => matchKey(p, a))
  let winner = 0
  for (let i = 1; i < candidates.length; i++) {
    if (keyBeats(keys[i], keys[winner])) winner = i
  }
  for (let i = 0; i < candidates.length; i++) {
    if (i !== winner && !keyBeats(keys[winner], keys[i])) return undefined
  }
  return candidates[winner][0]
}

/**
 * Re-find the id of the element a persisted descriptor named, in a freshly
 * built bundle with no cache. The same two tiers the retired anchor remap ran,
 * but the seed is the descriptor on the MateRef instead of a previous cached
 * bundle.
 *
 * Tier 1 is the descriptor's own geom_hash plus kind; a `@u|` token that no
 * longer exists is a gone identity, so it refuses rather than falling to tier
 * 2, which would bind the ref to a same-kind neighbour. Tier 2 is the same
 * `(created_by, kind)` bucket plus the nearest stored point.
 */
export function anchorIdByDescriptor(
  anchors: Record<string, AnchorMatchInput>,
  d: MateAnchorDescriptor,
): string | undefined {
  const kind = identityKind(d.kind)
  const all = Object.entries(anchors).filter(([, a]) => identityKind(a.kind) === kind)

  const exact = all.filter(([, a]) => a.geom_hash === d.geom_hash)
  if (exact.length > 0) {
    const best = uniqueNearestId(exact, d.point)
    // A tier-1 tie is not a dead end: fall through so the `@u|` refusal and the
    // tier-2 match still get their chance.
    if (best !== undefined) return best
  }

  // A construction UUID that no longer exists means the element's identity is
  // gone. Do not guess positionally; fail-safe over fail-wrong.
  if (d.geom_hash.startsWith('@u|')) return undefined

  const near = all.filter(([, a]) => a.created_by === d.created_by)
  return uniqueNearestId(near, d.point)
}

/**
 * Re-find the element a persisted descriptor named. Wraps the id-returning
 * `anchorIdByDescriptor` so the solve's anchor resolve keeps its Anchor result.
 */
export function anchorByDescriptor(
  anchors: Record<string, Anchor>,
  d: MateAnchorDescriptor,
): Anchor | undefined {
  const id = anchorIdByDescriptor(anchors, d)
  return id !== undefined ? anchors[id] : undefined
}
