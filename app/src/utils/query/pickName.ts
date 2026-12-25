// The name a person reads for one pick: "Edge of sketch 4", "Face of extrude
// 2". The chip renders it (queryLabel) and a kernel failure names the pick with
// it, so the two say the same thing and neither prints the raw query. Pure and
// React-free: the kernel hands in its id-keyed feature rows, the editor its
// PartFeature list.

import { entityDisplayName, sketchDisplayName, type NamingRow } from '@/utils/core/displayNames'
import type { EntitySelectionId, VertexSelectionId } from '@/types/query'
import { parseQuery } from '@/utils/query'
import { parseSelectionId, parseTopoFallbackQuery } from './selectionId'
import { featureIdOfToken } from './pickOrder'
import { isFaceRestriction, isEdgeRestriction, isVertexRestriction } from '@/kernel/occ/primitives'
import { isCapSideToken, isClassifierId, isConstructionUuidId } from '@/kernel/query'

/** What a name may be built from: the document's feature rows by id (the
 *  kernel's map or an editor's list keyed the same way), and the optional part
 *  labels a body pick resolves through. */
export interface PickNameContext {
  featuresById?: Readonly<Record<string, NamingRow>>
  partLabels?: Readonly<Record<string, string>>
  /** Whether a token that names no feature row still yields its id, the chip's
   *  existing fallback for a ghost ref. The kernel leaves this off: a refusal
   *  never prints an id it cannot turn into a name. */
  allowUnknownOwner?: boolean
}

/**
 * The feature id a raw ancestor token names, or null. Construction UUIDs and
 * classifiers are element identity, never feature refs, so they fall through to
 * the raw query string. Exported beside pickName because queryLabel has always
 * exposed it.
 */
export function extractFeatureId(ancestorId: string): string | null {
  if (isConstructionUuidId(ancestorId) || isClassifierId(ancestorId)) return null

  // The candidate id lives in the segment before the first "/" for the current
  // slash-joined wire tokens (@body_ex1/face0, @extrude1/face/3).
  const slash = ancestorId.indexOf("/")
  const head = slash >= 0 ? ancestorId.slice(0, slash) : ancestorId

  // Legacy concatenated token "@<featureId>face0" glues the entity suffix to
  // the id, so the lazy regex yields the shortest id prefix. Feature ids are
  // randomId(18) base64url, which mints "-" and "_", so the id class must be
  // [-\w]: a \w-only class makes real ids like @body_ab-1/face0 fall through.
  const m = head.match(/^@([-\w]+?)(face\d+|edge\d+|vertex\d+)?$/)
  if (!m) return null
  let id = m[1]

  // Part tags are "body_<featureId>": the owning feature is the suffix.
  // Derived bodies (array/mirror/split siblings) mint "body_<feat>_<N>", so a
  // trailing numbered suffix belongs to the body scheme, not the feature id.
  if (id.startsWith("body_")) {
    id = id.slice("body_".length)
    id = id.replace(/_\d+$/, "")
  }
  return id.length ? id : null
}

function entityTypeFromRestriction(typeRestriction: string | null): string {
  if (isFaceRestriction(typeRestriction)) return 'Face'
  if (isEdgeRestriction(typeRestriction)) return 'Edge'
  if (isVertexRestriction(typeRestriction)) return 'Vertex'
  return 'Entity'
}

/** The word for the geometry a query names, without an article: `edge`,
 *  `vertex`, `face`, `entity`. Reads the query's own type restriction, so a
 *  caller that never resolved the query still names the kind. */
export function pickKindWord(query: string): string {
  try {
    const parsed = parseQuery(query)
    if (parsed.kind !== 'ancestry') return 'entity'
    return entityTypeFromRestriction(parsed.typeRestriction).toLowerCase()
  } catch {
    return 'entity'
  }
}

/**
 * The label for one pick, or null when the pick names no feature this document
 * knows. Never the raw query: an unnameable pick is the caller's cue to fall
 * back to a plain noun. The forms match queryLabel's chip text exactly.
 */
export function pickName(query: string, context: PickNameContext = {}): string | null {
  if (!query || query === 'None') return null

  const features = context.featuresById ?? {}
  const known = new Set(Object.keys(features))
  const ownerOf = (token: string) => featureIdOfToken(token, known) ?? extractFeatureId(token)
  const ownerName = (featureId: string): string | null => {
    const row = features[featureId]
    if (row === undefined) return context.allowUnknownOwner === true ? featureId : null
    const label = typeof row?.label === 'string' ? row.label.trim() : ''
    return label !== '' ? label : featureId
  }

  if (query === '@builtin_plane_front') return 'Front'
  if (query === '@builtin_plane_top') return 'Top'
  if (query === '@builtin_plane_right') return 'Right'
  if (query === '@builtin_origin') return 'Origin'

  // Sketch picks are stored as the selection id the viewport toggled, not as a
  // query, so they never reach parseQuery. A profile ref would otherwise show
  // the raw `entity:sk1:c1` string; name it here. An id missing its entity
  // segment names no geometry, so it falls through to the query paths.
  if (query.startsWith('entity:') || query.startsWith('vertex:')) {
    try {
      const sel = parseSelectionId(query) as EntitySelectionId | VertexSelectionId
      if (sel.eid) {
        const owner = ownerName(sel.featureId)
        if (owner === null) return null
        return `${sel.kind === 'vertex' ? 'Vertex' : 'Entity'} of ${owner}`
      }
    } catch {
      // Malformed id (no entity segment) falls through to the query paths.
    }
  }

  // A sketch entity stored as an absolute `@<sketchId>/<entityId>` ref (the
  // revolve axis and edge-flange sketch-line forms): name it by its entity
  // ordinal and its sketch, never by the id.
  const sketchEntity = /^@([^/]+)\/([^/]+)(?:\/.+)?$/.exec(query)
  if (sketchEntity !== null) {
    const sketchId = sketchEntity[1]
    const entityId = sketchEntity[2]
    const sketchRow = features[sketchId]
    if (sketchRow?.kind === 'sketch') {
      const rows = Object.entries(features).map(([id, row]) => ({ id, ...row }))
      const sketchName = sketchDisplayName(sketchId, rows)
      const entityName = entityDisplayName(sketchRow as { entities?: unknown }, entityId)
      return `${entityName ?? 'entity'} of ${sketchName}`
    }
  }

  // A topo-fallback ref (@<bodyId>/<kind>/<idx>) is a body-primitive pick:
  // @body_ex1/face/3 must render as "Face of <owner>", not as the whole part
  // label its absolute-query parse would produce.
  const topo = parseTopoFallbackQuery(query)
  if (topo) {
    const labelKind = topo.kind === 'tri' ? 'face' : topo.kind
    const kind = labelKind.charAt(0).toUpperCase() + labelKind.slice(1)
    const featureId = ownerOf(query)
    const owner = featureId === null
      ? (context.allowUnknownOwner === true ? topo.partId : null)
      : ownerName(featureId)
    return owner === null ? null : `${kind} of ${owner}`
  }

  try {
    const parsed = parseQuery(query)
    if (parsed.kind === 'absolute') {
      const labels = context.partLabels
      if (labels?.[parsed.featureId]) return labels[parsed.featureId]!
      if (labels?.[query]) return labels[query]!
      return ownerName(parsed.featureId)
    }
    if (parsed.kind === 'ancestry') {
      // Scan from the closest (last-in-chain) ancestor id backward toward the
      // root, since a trailing special token resolves to null even when an
      // earlier id in the same chain names the owning feature. A cap's side is
      // identity like a UUID, so it does not change what the pick is called.
      let featureId: string | null = null
      for (let i = parsed.ancestorIds.length - 1; i >= 0; i--) {
        if (isCapSideToken(parsed.ancestorIds[i])) continue
        featureId = ownerOf(parsed.ancestorIds[i])
        if (featureId) break
      }
      if (featureId === null) return null
      const owner = ownerName(featureId)
      if (owner === null) return null
      return `${entityTypeFromRestriction(parsed.typeRestriction)} of ${owner}`
    }
  } catch {
    return null
  }
  return null
}

/** A sentence-ready subject for one pick: `the direction pick, Edge of sketch
 *  4,`, or `the direction pick` when the pick cannot be named. One helper so
 *  the kernel's refusal wording cannot drift between leaves. */
export function pickPhrase(field: string, query: string, context: PickNameContext = {}): string {
  const name = pickName(query, context)
  return name === null ? `the ${field} pick` : `the ${field} pick, ${name},`
}
