// Face-query resolution shared by the shell leaf and (in principle) any other
// consumer that picks faces by construction. Mirrors the edge index
// (features/filletChamfer.ts): the construction-UUID tier resolves a query's
// `@u|<uuid>` token against the body's `face_uuids` in canonical order, then a
// per-body Repository recovers a face whose UUID died by its stable ancestry
// tokens plus classifiers. An ambiguous match stays unresolved -- never a guess.

import type { DisposeScope } from '../../occ/disposeScope'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { HandleTable } from '../../occ/handleTable'
import type { PartSolid } from '../../types3d'
import {
  Repository,
  AmbiguousQueryError,
  ref,
  parseAncestry,
  constructionUuidToken,
  isClassifierId,
  isConstructionUuidId,
  parseConstructionUuidId,
  lineageTokens,
  makeAncestryQuery,
  partIdOf,
} from '../../query'
import { canonicalFaces, assertAligned } from '../../occ/partNames'
import { faceCentroid, faceSurfaceType, type Vec3 } from '../../occ/primitives'
import { geometryClassifiers } from '../../geomHash'
import { mintFaceUuid, moveFaceExtendPath, moveFaceSetExtendPath, sideFacePath, splitFacePath } from '../../constructionName'
import { partFrame } from '../../occ/tessellation'

/** Payload registered per face in the ancestry repo; carries the OCC shape out. */
interface FaceAncestryPayload {
  type: string
  classifiers: string[]
  shape: OccShape
}

/** The per-body face lookup: UUID -> face, plus the stable-ancestry fallback. */
export interface FaceIndex {
  byUuid: Map<string, OccShape>
  ancestryRepo: Repository
  // See `liveQueryOn`.
  globalRepo?: Repository | null
}

/**
 * The query to look up on one body for the stored pick `q`: `q` itself, or, for
 * a cap or rim pick whose name died, the one that names its live successor. The
 * document's repository decides, because one body cannot know that another one
 * matches the pick as well. An index built without it (a tool or a test looking
 * at a bare body) takes every query as stored.
 */
export function liveQueryOn(index: { globalRepo?: Repository | null }, q: string): string {
  return index.globalRepo?.liveCapQuery(q) ?? q
}

/** Build the per-body face index for construction-based face resolution. */
export function buildFaceIndex(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  part: PartSolid,
  globalRepo: Repository | null = null,
): FaceIndex {
  const byUuid = new Map<string, OccShape>()
  const ancestryRepo = new Repository({ singlePart: true })
  if (part.shape === null) return { byUuid, ancestryRepo, globalRepo }
  const shape = table.get<OccShape>(part.shape)
  const faces = canonicalFaces(oc, scope, shape) as OccShape[]
  assertAligned(faces.length, part.face_uuids, `${part.id} face index`)
  const { center, half } = partFrame(oc, scope, shape)

  faces.forEach((face, idx) => {
    const uuid = part.face_uuids?.[idx] ?? null
    if (uuid) byUuid.set(uuid, face)
    if (!part.created_by) return
    const centroid = faceCentroid(oc, scope, face) as Vec3
    const classifiers = geometryClassifiers(centroid, center, half)
    const ids: string[] = []
    if (uuid) ids.push(constructionUuidToken(uuid))
    ids.push(ref(part.created_by), ref(part.id))
    ids.push(...lineageTokens(
      uuid ? part.face_ancestry?.[uuid] : null,
      uuid ? part.face_cap_ancestry?.[uuid] : null,
      part.profile_queries,
    ))
    if (classifiers.length) ids.push(...classifiers.map(ref))
    const stableIds = ids.filter((t) => !isClassifierId(t))
    const payload: FaceAncestryPayload = { type: faceSurfaceType(oc, scope, face), classifiers, shape: face }
    ancestryRepo.registerAncestor(stableIds, payload, uuid)
  })

  return { byUuid, ancestryRepo, globalRepo }
}

/** Per-body FaceIndex cache for one solve; building it walks every face and
 *  computes a bodyFrame, so a caller resolving several refs shares one. */
export function makeFaceIndexCache(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  globalRepo: Repository | null = null,
): (part: PartSolid) => FaceIndex {
  const cache = new Map<string, FaceIndex>()
  return (part: PartSolid): FaceIndex => {
    let idx = cache.get(part.id)
    if (idx === undefined) {
      idx = buildFaceIndex(oc, scope, table, part, globalRepo)
      cache.set(part.id, idx)
    }
    return idx
  }
}

/** The `@u|<uuid>` token of a query, or null when it names none. */
export function queryFaceUuid(q: string): string | null {
  try {
    const [ids] = parseAncestry(q)
    const tok = ids.find((i) => i.startsWith('@u|'))
    return tok !== undefined ? tok.slice(3) : null
  } catch {
    return null
  }
}

/** The one body a query names, decided in identity order. Shared by the shell,
 *  move-face and delete-face leaves, which pick faces but act on the owning
 *  body.
 *
 *  1. A live construction UUID decides: it is the face's identity. This comes
 *     before any ancestry tier because the stable-ancestry tokens of a split
 *     cap name a face on BOTH halves (the pre-split profile lineage plus a
 *     classifier the sibling's own cap also carries). The body the query names
 *     is asked first, so a duplicated UUID (no producer today, but cheap to
 *     guard) cannot be reassigned by store order. The test is the body's own
 *     `face_uuids`: no index is built, so an unrelated malformed body cannot
 *     abort the pick.
 *  2. Otherwise the `@body_*` token, but only when that body actually carries
 *     the face; a keep-both split or a resplit can leave the face on a sibling
 *     while the stored query still names the pre-split body. Scanning the
 *     store for the face recovers it, the rule delete face already had.
 *  3. When nothing contains the face, the named body is kept so the pick is
 *     reported against the body it names rather than silently dropped.
 */
export function partOfQuery(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  indexFor: (part: PartSolid) => FaceIndex,
  stored: string,
  globalRepo: Repository | null = null,
): string | null {
  const q = liveQueryOn({ globalRepo }, stored)
  const contains = (bid: string): boolean => {
    const part = partStore[bid]
    if (part === undefined || part.shape === null) return false
    return resolveFacesByQuery(oc, scope, table, part, indexFor(part), [q], partStore).get(q) != null
  }
  const parts = Object.keys(partStore)
  const named = partIdOf(q, partStore)
  const uuid = queryFaceUuid(q)
  if (uuid !== null) {
    const carries = (bid: string): boolean => {
      const part = partStore[bid]
      return part !== undefined && part.shape !== null && (part.face_uuids ?? []).includes(uuid)
    }
    if (named !== null && named in partStore && carries(named)) return named
    for (const bid of parts) {
      if (bid !== named && carries(bid)) return bid
    }
  }
  if (named !== null && named in partStore) {
    if (contains(named)) return named
    for (const bid of parts) {
      if (bid !== named && contains(bid)) return bid
    }
    return named
  }
  for (const bid of parts) {
    if (contains(bid)) return bid
  }
  return null
}

/** The `(createdBy, sketchId/entityId)` pairs a query's own lineage names. */
function preSplitSlotPairs(ids: string[]): { feature: string; slot: string }[] {
  const features: string[] = []
  const slots: string[] = []
  for (const id of ids) {
    if (!id.startsWith('@') || isConstructionUuidId(id) || isClassifierId(id)) continue
    const token = id.slice(1)
    if (token.startsWith('body_')) continue
    const parts = token.split('/')
    if (parts.length === 1) {
      if (token.length > 0) features.push(token)
    } else if (parts.length === 2 && parts[0].length > 0 && parts[1].length > 0) {
      slots.push(token)
    }
  }
  const out: { feature: string; slot: string }[] = []
  for (const feature of features) for (const slot of slots) out.push({ feature, slot })
  return out
}

/** True when `uuid` is the pre-split prism side-face UUID recomputed from
 *  exactly one `(createdBy, sketchId/entityId)` pair in the query's own lineage.
 *  The old producer named a whole profile entity's lateral face
 *  `<createdBy>|side|<sketchId>/<entity>`; before split side faces existed that
 *  uuid was unique. Only a query whose lineage reproduces the dead uuid this
 *  way may migrate, so an arbitrary stale uuid still misses. */
function isPreSplitPrismSideFaceUuid(ids: string[], uuid: string): boolean {
  const matches = new Set<string>()
  for (const { feature, slot } of preSplitSlotPairs(ids)) {
    if (mintFaceUuid(sideFacePath(feature, slot)) === uuid) matches.add(`${feature}|${slot}`)
  }
  return matches.size === 1
}

/**
 * A construction-split lateral face used to be named `splitFacePath(base, i)`
 * for each piece `i` of one entity. After collinear fusion those pieces are
 * one face named by `base`, so a pick stored on a piece carries a dead child
 * UUID. The child hash is one-way, so recognise it by probing the indices the
 * old producer used (a bounded handful; a side face was split once per
 * crossing on it).
 */
const MAX_LEGACY_SPLIT_CHILDREN = 64

function isPreSplitPrismSplitChildUuid(ids: string[], uuid: string): boolean {
  for (const { feature, slot } of preSplitSlotPairs(ids)) {
    const base = mintFaceUuid(sideFacePath(feature, slot))
    for (let i = 0; i < MAX_LEGACY_SPLIT_CHILDREN; i++) {
      if (mintFaceUuid(splitFacePath(base, i)) === uuid) return true
    }
  }
  return false
}

/** Stable-ancestry tier: recover a face whose UUID died, validated by its
 *  classifiers. An ambiguous match stays unresolved (fail-safe, never wrong). */
function resolveByStableAncestry(
  repo: Repository,
  q: string,
  partStore: Record<string, unknown> | null,
): OccShape | null {
  const [ids, typeRestriction, classifier] = parseAncestry(q)
  const wanted = ids.filter(isClassifierId).map((i) => i.slice(1))
  const accept = (resolved: unknown): OccShape | null => {
    if (resolved !== null && typeof resolved === 'object' && 'shape' in resolved) {
      const payload = resolved as FaceAncestryPayload
      if (wanted.every((c) => payload.classifiers.includes(c))) return payload.shape
    }
    return null
  }
  try {
    const hit = accept(repo.query(q, null, partStore))
    if (hit !== null) return hit
  } catch (e) {
    if (!(e instanceof AmbiguousQueryError)) throw e
  }
  // Migration for a pick minted before split prism side faces got their own
  // UUIDs: the old per-entity uuid is dead, but the query's lineage still
  // recomputes it and its classifiers name the surviving sibling. Retry
  // without the dead uuid only for that verified case; the repository keeps
  // its foreign-uuid exclusion for every other stale pick.
  const uuidTokens = ids
    .map(parseConstructionUuidId)
    .filter((u): u is string => u !== null)
  if (uuidTokens.length !== 1 || wanted.length === 0) return null
  const deadUuid = uuidTokens[0]
  const live = (repo.byUuid.get(deadUuid) ?? []).some((eid) => repo.elements.has(eid))
  const legacy =
    isPreSplitPrismSideFaceUuid(ids, deadUuid) || isPreSplitPrismSplitChildUuid(ids, deadUuid)
  if (live || !legacy) return null
  const withoutUuid = ids.filter((id) => !isConstructionUuidId(id))
  try {
    return accept(repo.query(makeAncestryQuery(withoutUuid, typeRestriction, classifier), null, partStore))
  } catch (e) {
    if (!(e instanceof AmbiguousQueryError)) throw e
  }
  return null
}

/** How many per-pick set suffixes a dead extension UUID may carry; the old
 *  producer's pick count is the group size, a bounded handful. */
const MAX_EXTEND_SET = 64

/**
 * Verified hand-off for a dead move-face extension UUID
 * `<feature>|extend|<neighbourUuid>` (or its `|set|<i>` sibling). The direct
 * tweak no longer mints extension faces: the neighbour itself grew and kept its
 * UUID. The path names the neighbour, so recompute the hash for every live face
 * UUID and every move feature the body records; exactly one match is the
 * neighbour, anything else stays unresolved (never a geometry guess).
 */
function resolveExtendHandoff(part: PartSolid, index: FaceIndex, q: string): OccShape | null {
  const dead = queryFaceUuid(q)
  if (dead === null || part.shape === null) return null
  const features = [...new Set([...(part.modified_by ?? []), part.created_by].filter(Boolean))]
  if (features.length === 0) return null
  const live = [...new Set((part.face_uuids ?? []).filter((u): u is string => u !== null))]
  const matches = new Set<string>()
  for (const feature of features) {
    for (const uuid of live) {
      if (mintFaceUuid(moveFaceExtendPath(feature, uuid)) === dead) matches.add(uuid)
      else {
        for (let i = 0; i < MAX_EXTEND_SET; i++) {
          if (mintFaceUuid(moveFaceSetExtendPath(feature, uuid, i)) === dead) {
            matches.add(uuid)
            break
          }
        }
      }
    }
  }
  if (matches.size !== 1) return null
  return index.byUuid.get([...matches][0]) ?? null
}

/**
 * Resolve face queries to OCC faces on a body, keyed by the query that produced
 * each. A query that matches nothing comes back as null rather than vanishing,
 * so a stale pick can be reported (`unresolved_faces`) and struck through.
 *
 * Only construction identity is consulted: a renamed cap is looked up under its
 * live name (`liveQueryOn`), then the exact UUID tier, the extension hand-off
 * and the stable-ancestry tier follow. Geometry never decides which face a query
 * means.
 */
export function resolveFacesByQuery(
  _oc: OccModule,
  _scope: DisposeScope,
  _table: HandleTable,
  part: PartSolid,
  index: FaceIndex,
  faceQueries: string[],
  partStore: Record<string, unknown> | null = null,
): Map<string, OccShape | null> {
  const out = new Map<string, OccShape | null>()
  const memo = new Map<string, OccShape | null>()
  for (const q of faceQueries) {
    const cached = memo.get(q)
    if (cached !== undefined) {
      out.set(q, cached)
      continue
    }
    let face: OccShape | null = null
    const live = liveQueryOn(index, q)
    const uuid = queryFaceUuid(live)
    if (uuid !== null) face = index.byUuid.get(uuid) ?? null
    if (face === null && uuid !== null) face = resolveExtendHandoff(part, index, live)
    if (face === null && live.startsWith('?')) {
      face = resolveByStableAncestry(index.ancestryRepo, live, partStore)
    }
    memo.set(q, face)
    out.set(q, face)
  }
  return out
}
