// `_resolve_face_index_via_hash`, `_extract_loops_from_occ_face`, `_resolve_face_profile`,
// `_collect_extrude_loops`. This is the routing layer the extrude/revolve leaves call to turn a
// profile reference (a `$sketch`, a body face `@feat/face/N`, or an ancestral surface query)
// into 2D loops + the plane to build on. The OCC face->loops work lives in occ/faceLoops.ts;
// the pure surface-loop assembly is extractProfileLoops (features/shared/profileLoops.ts).
//
// Part shapes are HandleTable handles, so the OCC-backed branches resolve them via the table;
// the topo-surface branches (`@`/`?` against stored sketch topology) are pure and need no OCC.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { HandleTable, OccHandle } from '../occ/handleTable'
import type { PartSolid, Frame3D, FrameRule } from '../types3d'
import { Repository, makeAncestryQuery, ref, constructionUuidToken, featureRefId } from '../query'
import { canonicalFaces, canonicalIndex, assertAligned } from '../occ/partNames'
import { extractOccFace, extractFaceLoops, sortedFacesOf, faceLoopsOfFace, computeFaceDatumFrame } from '../occ/faceLoops'
import { extractProfileLoops, type ProfileLoopDiag } from './shared/profileLoops'
import { parseSketchEntityRef, sketchIdFromQuery, surfaceEntityIds, matchSketchAreaSurface, entityDisplayName, noAreaReason } from './shared/partRef'
import type { PlaneLike } from './shared/planes'
import { stripRefSigil } from '@/utils/refSigil'
import { swallowUnlessTrap } from '../errors'

type Dict = Record<string, unknown>
type EdgeDict = Record<string, unknown>

interface FaceProfile {
  loops: EdgeDict[][]
  plane: PlaneLike
  // The OCC face when resolved from a body, else null (topo-surface paths).
  face: OccShape | null
  // Why some boundary did not form a closed loop (extractProfileLoops diags).
  loopDiags?: ProfileLoopDiag[]
  // Only the sketch-area paths: the areas THIS reference names (all of a whole
  // sketch, only the picked ones for an area query) and the indexes of those
  // that published a loop. Feeds the partial-profile accounting.
  profileSurfaces?: Dict[]
  builtSurfaces?: number[]
}

function partShape(table: HandleTable, part: PartSolid): OccShape {
  if (part.shape === null) throw new Error(`part ${part.id} has no shape`)
  return table.get<OccShape>(part.shape as OccHandle)
}

/**
 * Resolve an old sorted face index to the current index via the face's
 * construction UUID. Returns null when resolution fails (index out of range,
 * the face is unnamed, or the UUID does not resolve in the repo). `faceUuids`
 * is the body's array in `shape`'s canonical order. `faces` supplies a
 * pre-sorted face list in place of the internal traversal, for callers that
 * already sorted the shape once (M45).
 */
export function resolveFaceIndexViaUuid(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  oldIndex: number,
  globalRepo: Repository,
  partStore: Record<string, unknown> | null = null,
  faceUuids?: (string | null)[],
  faces?: OccShape[],
): number | null {
  let targetFace: OccShape
  try {
    if (faces !== undefined) {
      // Replicates extractOccFace's out-of-range refusal; the caller already
      // sorted this shape, so the list is the same index space.
      if (oldIndex >= faces.length) throw new Error(`face_index ${oldIndex} out of range`)
      targetFace = faces[oldIndex]
    } else {
      targetFace = extractOccFace(oc, scope, shape, oldIndex)
    }
  } catch (e) {
    swallowUnlessTrap(e)
    return null
  }
  if (faceUuids === undefined) return null
  const canon = canonicalFaces(oc, scope, shape)
  assertAligned(canon.length, faceUuids, 'resolveFaceIndexViaUuid')
  const at = canonicalIndex(canon).get(targetFace as OccSubShape)
  const uuid = at >= 0 ? faceUuids[at] : null

  // Construction-UUID tier: the body's array gives the face's stable
  // construction UUID, and the repo resolves the UUID to the CURRENT face
  // index. The query token must be the wire `@u|<uuid>` form; a bare `u_...`
  // string is in no ancestral set, so the resolver never matches it.
  if (uuid) {
    try {
      const uuidQuery = makeAncestryQuery([constructionUuidToken(uuid)], 'face')
      const faceEntry = globalRepo.query(uuidQuery, null, partStore) as Dict | null
      if (faceEntry && 'face_index' in faceEntry) {
        return faceEntry.face_index as number
      }
    } catch (e) {
      swallowUnlessTrap(e)
      // query failure -> null; the call site decides whether that is a miss
    }
  }
  return null
}

/** Loops + plane + face for a body's sorted face index (mirrors `_extract_loops_from_occ_face`). */
export function extractLoopsFromOccFace(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  faceIndex: number,
): FaceProfile {
  const { loops, plane, face } = extractFaceLoops(oc, scope, shape, faceIndex)
  return { loops, plane, face }
}

/**
 * Part a `@<id>/...` reference names. `<id>` is a BODY id in everything the
 * render layer mints today (utils/query/selectionId.ts topoFallbackQuery), so
 * an exact body id has to be tried FIRST: a sibling ref `body_ex1_1` would
 * otherwise be read as a feature name, looked up as `body_body_ex1_1`, miss,
 * and throw. The feature branches below stay for hand-written and legacy refs;
 * they answer with the feature's first body, which is also the index space
 * `@<feat>/face/N` was always understood in.
 */
export function findPartForRef(partStore: Record<string, PartSolid>, id: string): PartSolid | null {
  const exact = partStore[id]
  if (exact !== undefined && exact.shape !== null) return exact
  const prefixed = partStore['body_' + id]
  if (prefixed !== undefined && prefixed.shape !== null) return prefixed
  for (const b of Object.values(partStore)) {
    if (b.created_by === id && b.shape !== null) return b
  }
  return null
}

export const SLASH_FACE = /^@([^/]+)\/face\/(\d+)$/

/**
 * The remap verdict for a persisted `@<body>/face/<N>` ref. Returns the face
 * index the body's face identity resolved, else keeps the raw index.
 *
 * A body that carries face identity (`face_uuids`) but whose face at the old
 * index has no resolvable construction UUID is a genuine remap miss: the body
 * was rebuilt and the persisted index may name a DIFFERENT face now, so keeping
 * the raw index would silently rebind the pick. That fails loud, naming the ref
 * and the body. A body with NO face identity (a plain sketch extrude never
 * names its faces) has nothing to remap against, so the raw index is the only
 * answer and is kept as-is. That fallback is safe only when the face count is
 * unchanged; a shrunken count trips the caller's out-of-range guard, and a
 * grown count with no identity is accepted because there is no signal to
 * detect the shift against (the identity-bearing case, where the shift is
 * detectable, fails loud above).
 *
 * This sentence keeps its ids on purpose: it is not a refusal of user input but
 * an identity-integrity alarm (the body says it names its faces, yet this pick's
 * face has no construction UUID to rebind by). The ref, the part and the index
 * are what make a ghost uuid diagnosable, and the reader cannot act on it by
 * re-picking -- a fresh pick would hide the bug. Every other profile refusal in
 * this file addresses the user and prints no id.
 */
export function remapFaceIndex(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  faceIndex: number,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  part: PartSolid,
  faces: OccShape[],
  refStr: string,
): number {
  const resolved = resolveFaceIndexViaUuid(oc, scope, shape, faceIndex, globalRepo, partStore, part.face_uuids, faces)
  if (resolved !== null) return resolved
  if (part.face_uuids?.some((u) => u !== null)) {
    throw new Error(
      `Cannot remap persisted face ref '${refStr}': part '${part.id}' carries face identity ` +
        `but its face at index ${faceIndex} has no resolvable construction UUID`,
    )
  }
  return faceIndex
}

/**
 * Resolve a `?` sketch-area pick against the sketch's stored topology.
 * `matchSketchAreaSurface` ignores the `surface:N` rank, so an area added
 * elsewhere cannot move the pick, and it refuses a missing or ambiguous pick.
 */
function resolveSketchAreaProfile(
  sketchRef: string,
  sketchId: string,
  globalRepo: Repository,
): FaceProfile {
  const surfacePt = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  if (surfacePt === undefined) {
    throw new Error('the sketch this pick was drawn on no longer exists; pick the profile again')
  }
  const topo = (globalRepo.elements.get('_topo_' + sketchId) as Dict | undefined) ?? {}
  const matched = matchSketchAreaSurface(sketchRef, (topo.surfaces as Dict[]) ?? [])
  const diags: ProfileLoopDiag[] = []
  const built: number[] = []
  const referenced = [matched]
  const loops = extractProfileLoops(referenced, diags, built)
  return {
    loops,
    plane: surfacePt,
    face: null,
    loopDiags: diags,
    profileSurfaces: referenced,
    builtSurfaces: built,
  }
}

/**
 * Resolve a profile reference to (loops, plane, face) (mirrors
 * `_resolve_face_profile`). Handles the body-face slash form `@body/face/N`,
 * repo entries carrying body_id+face_index, `@feat`/`?...` topo-surface forms.
 */
export function resolveFaceProfile(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  sketchRef: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): FaceProfile {
  const slash = SLASH_FACE.exec(sketchRef)
  if (slash) {
    const refId = slash[1]
    let faceIndex = parseInt(slash[2], 10)
    const part = findPartForRef(partStore, refId)
    if (part === null) throw new Error('the part this pick names is missing or has no shape; pick the face again')
    const shape = partShape(table, part)
    // One sorted traversal serves both the index resolution and the loop
    // extraction. Both index the same shape with the same sort, so the two
    // index spaces are identical even though the remap returns a different
    // index than the literal one it resolved (M45).
    const faces = sortedFacesOf(oc, scope, shape)
    faceIndex = remapFaceIndex(oc, scope, shape, faceIndex, globalRepo, partStore, part, faces, sketchRef)
    if (faceIndex >= faces.length) throw new Error('the picked face no longer exists; pick it again')
    return faceLoopsOfFace(oc, scope, faces[faceIndex])
  }

  // An area query names its sketch with a bare `@<sketchId>` token. Resolve it
  // against the sketch topology before the repo: an area added elsewhere can
  // change the `surface:N` rank, which the repo lookup keys on, while the
  // boundary curves still identify the picked area.
  if (sketchRef.startsWith('?')) {
    const areaSketchId = sketchIdFromQuery(sketchRef, globalRepo)
    if (areaSketchId !== null) {
      return resolveSketchAreaProfile(sketchRef, areaSketchId, globalRepo)
    }
  }

  const faceEntry = globalRepo.query(sketchRef, null, partStore) as Dict | null
  if (faceEntry === null) {
    // A section or profile ref is a sketch, not a face: name what was picked.
    throw new Error(sketchRef.startsWith('@')
      ? 'the sketch this pick names no longer resolves; pick it again'
      : 'the picked face no longer resolves; pick it again')
  }

  const partId = faceEntry.body_id as string | undefined
  const faceIndex = faceEntry.face_index as number | undefined
  if (partId !== undefined && faceIndex !== undefined) {
    const part = partStore[partId]
    if (part === undefined || part.shape === null) {
      throw new Error('the part this pick names is missing or has no shape; pick the face again')
    }
    return extractLoopsFromOccFace(oc, scope, partShape(table, part), faceIndex)
  }

  if (sketchRef.startsWith('@')) {
    const refId = sketchRef.slice(1).split('/')[0]
    const part = findPartForRef(partStore, refId)
    if (part === null) throw new Error('the part this pick names is missing or has no shape; pick the face again')
    const topo = (globalRepo.elements.get('_topo_' + part.sketch_id) as Dict | undefined) ?? {}
    const surfaces = (topo.surfaces as Dict[]) ?? []
    const effectivePlane: PlaneLike = {
      origin: (faceEntry.origin as number[]) ?? [0, 0, 0],
      x_axis: (faceEntry.x_axis as number[]) ?? [1, 0, 0],
      y_axis: (faceEntry.y_axis as number[]) ?? [0, 1, 0],
      normal: (faceEntry.normal as number[]) ?? [0, 0, 1],
    }
    const diags: ProfileLoopDiag[] = []
    const built: number[] = []
    const loops = extractProfileLoops(surfaces, diags, built)
    return { loops, plane: effectivePlane, face: null, loopDiags: diags, profileSurfaces: surfaces, builtSurfaces: built }
  }

  if (sketchRef.startsWith('?')) {
    throw new Error('the picked area is not on a sketch; pick the area again')
  }

  throw new Error('this profile pick cannot be resolved; pick the profile again')
}

/**
 * Resolve a topo-fallback `@<body>/face/<idx>` ref to its OCC face and body id,
 * through the body's shape and the same remap the pick uses. The frame reader
 * below and the up-to curved target share this so one spelling cannot resolve
 * two different faces.
 */
export function resolveFaceSlashFace(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  ref: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): { face: OccShape; partId: string } {
  const slash = SLASH_FACE.exec(ref)
  if (slash === null) throw new Error(`not a slash face ref: ${ref}`)
  const refId = slash[1]
  let faceIndex = parseInt(slash[2], 10)
  const part = findPartForRef(partStore, refId)
  if (part === null) throw new Error('the part this pick names is missing or has no shape; pick the face again')
  const shape = partShape(table, part)
  // Same one-traversal-per-pick deal as resolveFaceProfile's slash branch: the
  // remap and the final pick both index the same sorted list (M45).
  const faces = sortedFacesOf(oc, scope, shape)
  faceIndex = remapFaceIndex(oc, scope, shape, faceIndex, globalRepo, partStore, part, faces, ref)
  if (faceIndex >= faces.length) throw new Error('the picked face no longer exists; pick it again')
  return { face: faces[faceIndex], partId: part.id }
}

/**
 * Resolve a topo-fallback `@<body>/face/<idx>` ref to the face's 3D frame via
 * the body's OCC shape. Shared by the extrude-on-face profile path and the
 * on_face plane mode so a plane built from the same pick a user sees resolves
 * identically: `repo.query` has no entry for the slash form (faces register
 * under ancestry keys), so the frame has to come from the shape itself.
 */
export function resolveFaceSlashFrame(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  ref: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  rule: FrameRule = 'world-up',
): Frame3D {
  const { face } = resolveFaceSlashFace(oc, scope, table, ref, globalRepo, partStore)
  return computeFaceDatumFrame(oc, scope, face, rule)
}

interface ExtrudeLoops {
  loops: EdgeDict[][]
  plane: PlaneLike
  sketchId: string
  face: OccShape | null
  // A picked area fills as seen; a whole sketch or picked curve keeps the
  // even/odd curve fill across profile references.
  kind?: 'area' | 'curve' | 'sketch'
  // Why some boundary did not form a closed loop (extractProfileLoops diags).
  loopDiags?: ProfileLoopDiag[]
  // The areas this reference names, and the indexes of those that published a
  // loop. Whole sketch: every area; an area or entity pick: just the picked
  // ones. A body face has no sketch areas, so it stays undefined.
  profileSurfaces?: Dict[]
  builtSurfaces?: number[]
  // Only set on the `$sketch` path; needed by the caller for registerTopFace.
  surfaces?: Dict[]
  // Only set on the `$sketch` path; needed by the caller for registerTopFace.
  pt?: PlaneLike
}

/**
 * Loops for a viewport pick of ONE sketch entity (`entity:<sketch>:<eid>`), i.e.
 * a click that landed on a sketch curve rather than on the area fill beside it.
 *
 * The answer is the curve's own closed loop, taken as a simple profile: the
 * pick names a boundary, and what is extruded is what that boundary encloses.
 * The loop is read from whichever of the two shapes the area builder left it in:
 *
 *  1. an undivided closed curve is already its own area (`build_standalone` in
 *     topology/dcel.rs), whose ancestry names that one entity and nothing else;
 *  2. a closed curve something crosses has no area of its own and survives as
 *     the split edges under its entity id, which chain back into its loop.
 *
 * Only the OUTER boundary is taken, never that area's `holes`. A hole in the
 * area model is not a void: the inner curve bounds its own filled area right
 * next to it, so the fill the user sees inside the picked curve is solid, and
 * the answer has to match it. It also has to match itself -- whether a chord
 * happens to divide the curve decides which branch above answers, and case 2
 * has no holes to speak of, so subtracting them in case 1 would make one drawing
 * extrude two different solids. Pick the ring's area itself to keep its hole.
 *
 * The regions the curve BORDERS are never the answer: a circle drawn inside a
 * rectangle borders the rectangle's region too, and a pick of the circle must
 * not drag the plate in with it.
 *
 * A curve that closes nothing (a lone line, an arc) is refused rather than
 * silently widened to the whole sketch. The pick is named in the error, and the
 * area fill next to the curve is still there to pick instead.
 */
function collectEntityProfileLoops(
  sketchId: string,
  eid: string,
  globalRepo: Repository,
  featuresById: Record<string, Dict>,
): ExtrudeLoops {
  const sketch = featuresById[sketchId]
  const plane = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  if (plane === undefined) throw new Error("the profile's sketch was not found; pick the profile again")
  const topo = (globalRepo.elements.get('_topo_' + sketchId) as Dict | undefined) ?? {}

  const token = ref(sketchId + '/' + eid)
  const ownArea = ((topo.surfaces as Dict[]) ?? []).find((s) => {
    const ids = surfaceEntityIds(s)
    return ids.length === 1 && ids[0] === token
  })
  // Either way it is one edge list to chain, and the chaining plus the closure
  // test are the same ones a real area's boundary goes through.
  const boundary = ownArea !== undefined
    ? ((ownArea.boundary as Dict[]) ?? [])
    : ((topo.edges as Dict[]) ?? []).filter((e) => e.entity_id === eid)
  const diags: ProfileLoopDiag[] = []
  const referenced = [{ boundary }]
  const built: number[] = []
  const loops = boundary.length > 0 ? extractProfileLoops(referenced, diags, built) : []
  if (loops.length === 0) {
    // Name the curve the user picked without the document ids: a kind and a
    // per-kind ordinal ("line 12"), qualified by the sketch's tree label when
    // it has one. A dangling id or a kind the registry does not know leaves the
    // name out rather than printing the id.
    const name = entityDisplayName(sketch, eid)
    const label = typeof sketch?.label === 'string' && sketch.label.trim() !== '' ? sketch.label.trim() : null
    const subject = name !== null
      ? (label === null ? name : `${name} of '${label}'`)
      : (label === null ? 'the picked entity' : `the picked entity in '${label}'`)
    throw new Error(noAreaReason(subject))
  }
  return {
    loops, plane, sketchId, face: null, kind: 'curve', loopDiags: diags,
    profileSurfaces: referenced, builtSurfaces: built,
  }
}

/**
 * The whole-sketch profile path: read the sketch's registered plane transform
 * and its topo surfaces and build loops from every closed region. Shared by the
 * canonical `@<sketchId>` form, the legacy `$<sketchId>` form, and anything
 * else that names a sketch directly. `registerTopFace` is called by the caller
 * (extrude.ts) after resolveDirection, so it uses the effective distance.
 */
function collectWholeSketchLoops(sketchId: string, globalRepo: Repository): ExtrudeLoops {
  const pt = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  if (pt === undefined) throw new Error("the profile's sketch was not found; pick the profile again")
  const topo = (globalRepo.elements.get('_topo_' + sketchId) as Dict | undefined) ?? {}
  const surfaces = (topo.surfaces as Dict[]) ?? []
  const diags: ProfileLoopDiag[] = []
  const built: number[] = []
  const loops = extractProfileLoops(surfaces, diags, built)
  return {
    loops, plane: pt, sketchId, face: null, kind: 'sketch', surfaces, pt, loopDiags: diags,
    profileSurfaces: surfaces, builtSurfaces: built,
  }
}

/**
 * Resolve an extrude's profile to (loops, plane, sketch_id, face) (mirrors
 * `_collect_extrude_loops`). For a plain `@sketch`/`$sketch` ref it registers
 * the swept top face and reads the sketch topology; for `@`/`?` refs it routes
 * through resolveFaceProfile; an `entity:`/`vertex:` viewport pick resolves to
 * the area that one entity bounds.
 */
export function collectExtrudeLoops(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  sketchRef: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  // The build's feature records in document order. Only the entity-pick refusal
  // reads it, for the sketch's tree label; absent means the label is left out.
  featuresById: Record<string, Dict> = {},
): ExtrudeLoops {
  const picked = parseSketchEntityRef(sketchRef)
  if (picked !== null) {
    return collectEntityProfileLoops(picked.sketchId, picked.eid, globalRepo, featuresById)
  }

  // A bare feature-level ref names a whole sketch. `@<sketchId>` is canonical
  // and `$<sketchId>` is the legacy spelling; both must take the whole-sketch
  // branch below. Without this the `@` form would fall through to the
  // face-profile path, which was written for body-face picks and has no sketch
  // topology to read, so migrating a doc to the canonical spelling used to red
  // the extrude out. A bare `@<bodyId>` (a body ref, not a sketch) still falls
  // through: the `_pt_` plane registry is what tells the two apart.
  const featureId = featureRefId(sketchRef)
  if (featureId !== null && globalRepo.elements.get('_pt_' + featureId) !== undefined) {
    return collectWholeSketchLoops(featureId, globalRepo)
  }

  if (sketchRef.startsWith('?') || sketchRef.startsWith('@')) {
    let sketchId = ''
    if (sketchRef.startsWith('?')) {
      sketchId = sketchIdFromQuery(sketchRef, globalRepo) ?? ''
    } else {
      sketchId = sketchRef.slice(1).split('/')[0]
    }
    const { loops, plane, face, loopDiags, profileSurfaces, builtSurfaces } =
      resolveFaceProfile(oc, scope, table, sketchRef, globalRepo, partStore)
    return {
      loops, plane, sketchId, face, kind: sketchRef.startsWith('?') ? 'area' : 'sketch',
      loopDiags, profileSurfaces, builtSurfaces,
    }
  }

  // A legacy `$<sketchId>` (or any other bare string) with no registered plane
  // reaches the whole-sketch branch so the missing sketch is refused by name.
  return collectWholeSketchLoops(stripRefSigil(sketchRef, '$'), globalRepo)
}

// Re-export Frame3D for consumers building plane inputs.
export type { Frame3D }
