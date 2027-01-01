// The shared point-ref rules for an instance pattern's targets and reference:
// which stored refs name a point, the site rule for a single sketch vertex, and
// the sentences both the kernel and the editor use when a pick is refused. Pure
// (no OCC, no React), so the editor's pick rule and the solver cannot drift.

import type { PartFeature } from '@/types/cad'
import { resolveBarePlaneId } from '../../solverConstants'
import { parseQuery } from '@/kernel/query'
import { isFaceRestriction } from '@/kernel/faceTypes'
import { pickPhrase } from '@/utils/query/pickName'
import { stripSelectionWrapper } from '@/utils/query/selectionId'
import { parseSketchVertexRef } from './partRef'
import { INSTANCE_SITE_WORDING, type SiteWording } from './drillSite'
import { pickedVertexSiteReason } from './sketchPointSites'
import { featureRows, sketchDisplayName, type NamingRow } from '@/utils/core/displayNames'

/** The fields a refusal reads off one feature row: its kind for the pick rule
 *  and, for a sketch, its entity list. A typed feature and a raw document row
 *  both narrow to this, so no loose record is needed at the boundary. */
export interface PointRefRow {
  id?: unknown
  kind?: unknown
  entities?: unknown
}

type SketchEntityRow = { id?: unknown; kind?: unknown; construction?: unknown }

type Role = 'target' | 'reference'

export interface InstanceSketchVertexPick {
  sketchId: string
  entityId: string
  sub: string
}

/** A stored canonical sketch vertex ref (`@<sketch>/<eid>/<sub>`) or the raw
 *  viewport selection id (`vertex:<sketch>:<eid>:<sub>`). */
export function parseInstanceSketchVertex(ref: string): InstanceSketchVertexPick | null {
  const raw = parseSketchVertexRef(ref)
  if (raw !== null) return { sketchId: raw.sketchId, entityId: raw.eid, sub: raw.sub }
  if (!ref.startsWith('@')) return null
  const parts = ref.slice(1).split('/')
  if (parts.length !== 3) return null
  const [sketchId, entityId, sub] = parts
  if (!sketchId || !entityId || !sub) return null
  return { sketchId, entityId, sub }
}

/** The old app-saved two-part sketch entity ref `@<sketch>/<entity>`. Only a
 *  point entity resolves (as its `xy` point site); other entity kinds stay
 *  refused as not points. */
export function parseLegacySketchPointRef(ref: string): { sketchId: string; entityId: string } | null {
  if (!ref.startsWith('@')) return null
  const parts = ref.slice(1).split('/')
  if (parts.length !== 2) return null
  const [sketchId, entityId] = parts
  if (!sketchId || !entityId) return null
  return { sketchId, entityId }
}

function namingOf(featuresById: Readonly<Record<string, PointRefRow>> | undefined): {
  features: NamingRow[]
  context: { featuresById: Readonly<Record<string, NamingRow>> }
} {
  const rows = featuresById ?? {}
  const features = featureRows(rows as Readonly<Record<string, NamingRow>>)
  const context = { featuresById: rows as Readonly<Record<string, NamingRow>> }
  return { features, context }
}

export function instanceNotPointRefusal(
  role: Role,
  ref: string,
  featuresById?: Readonly<Record<string, PointRefRow>>,
): string {
  const { context } = namingOf(featuresById)
  return `${pickPhrase(role, ref, context)} is not a point`
}

export function instanceFaceNotPointRefusal(
  role: Role,
  ref: string,
  featuresById?: Readonly<Record<string, PointRefRow>>,
): string {
  const { context } = namingOf(featuresById)
  return `${pickPhrase(role, ref, context)} is a face, not a point; ` +
    'pick a vertex, a sketch point or a circular edge'
}

function pointPickRemedy(allowWholeSketch: boolean): string {
  return allowWholeSketch
    ? 'pick a vertex, a sketch point, a whole sketch or the origin'
    : 'pick a vertex, a sketch point or the origin'
}

export function instancePlaneNotPointRefusal(
  role: Role,
  ref: string,
  featuresById?: Readonly<Record<string, PointRefRow>>,
  allowWholeSketch = true,
): string {
  const { context } = namingOf(featuresById)
  return `${pickPhrase(role, ref, context)} is a plane, not a point; ${pointPickRemedy(allowWholeSketch)}`
}

export function instanceEdgeNotPointRefusal(
  role: Role,
  ref: string,
  featuresById?: Readonly<Record<string, PointRefRow>>,
): string {
  const { context } = namingOf(featuresById)
  return `${pickPhrase(role, ref, context)} is an edge, not a point; ` +
    'pick a vertex, a circular edge, a cylinder or cone face, or a flat face with one circle or clean rectangle'
}

export function instanceSolidNotPointRefusal(
  role: Role,
  ref: string,
  featuresById?: Readonly<Record<string, PointRefRow>>,
  allowWholeSketch = true,
): string {
  const { context } = namingOf(featuresById)
  return `${pickPhrase(role, ref, context)} is a part, not a point; ${pointPickRemedy(allowWholeSketch)}`
}

export function instanceWholeSketchRefusal(
  role: Role,
  ref: string,
  featuresById?: Readonly<Record<string, PointRefRow>>,
): string {
  const { context } = namingOf(featuresById)
  return `${pickPhrase(role, ref, context)} is a whole sketch, which names no single point; ` +
    'pick one of its points'
}

/** Why a sketch vertex pick names no point site, or null when it can. The
 *  sketch row and the document features drive the naming in the refusal. */
export function instanceSketchVertexProblem(
  sketch: PointRefRow | undefined,
  sketchId: string,
  entityId: string,
  sub: string,
  features: readonly (PartFeature | PointRefRow)[],
  wording: SiteWording = INSTANCE_SITE_WORDING,
): string | null {
  const entities = (sketch?.entities as SketchEntityRow[] | undefined) ?? []
  return pickedVertexSiteReason(
    entities,
    sketchId,
    entityId,
    sub,
    wording,
    { sketch: sketch ?? { id: sketchId }, features: features as NamingRow[] },
  )
}

function sketchVertexProblemForFeatures(
  pick: InstanceSketchVertexPick,
  features: readonly (PartFeature | PointRefRow)[],
  featuresById: Readonly<Record<string, PointRefRow>>,
  role: Role,
  ref: string,
  wording: SiteWording,
): string | null {
  const sketch = featuresById[pick.sketchId]
  if (sketch === undefined) {
    const featuresRows: NamingRow[] = features as NamingRow[]
    return `${sketchDisplayName(pick.sketchId, featuresRows)} has no such entity; pick the point again`
  }
  if (sketch.kind !== 'sketch') return instanceNotPointRefusal(role, ref, featuresById)
  return instanceSketchVertexProblem(sketch, pick.sketchId, pick.entityId, pick.sub, features, wording)
}

const POINT_RESTRICTIONS: ReadonlySet<string> = new Set([
  'vertex', 'straightedge', 'edge', 'flatface', 'cylinderface', 'coneface',
])

function partQueryProblem(
  ref: string,
  role: Role,
  featuresById: Readonly<Record<string, PointRefRow>>,
): string | null {
  let restriction: string | null = null
  let ancestorIds: readonly string[] = []
  try {
    const parsed = parseQuery(ref)
    if (parsed.kind !== 'ancestry') return instanceNotPointRefusal(role, ref, featuresById)
    restriction = parsed.typeRestriction
    ancestorIds = parsed.ancestorIds
  } catch {
    // A shape-only caller may hand a shorthand query without the length
    // header; the trailing `:<type>` still states what was picked.
    const colon = ref.lastIndexOf(':')
    const tail = colon < 0 ? '' : ref.slice(colon + 1).split('@')[0]
    restriction = tail === '' ? null : tail
  }
  // A sketch area pick carries the sketch as a BARE `@<sketchId>` token. A
  // body element's query can also carry sketch lineage as `@<sketch>/<uuid>`
  // (the primitive's own ancestry); that names a body element, not a sketch
  // area. This mirrors `sketchIdFromQuery` in the kernel.
  const sketchIds = new Set(
    Object.entries(featuresById)
      .filter(([, row]) => row.kind === 'sketch')
      .map(([id]) => id),
  )
  if (ancestorIds.some((id) => id.startsWith('@') && !id.includes('/') && sketchIds.has(id.slice(1)))) {
    return instanceNotPointRefusal(role, ref, featuresById)
  }
  if (restriction !== null && POINT_RESTRICTIONS.has(restriction)) return null
  if (isFaceRestriction(restriction)) {
    return instanceFaceNotPointRefusal(role, ref, featuresById)
  }
  return instanceNotPointRefusal(role, ref, featuresById)
}

/**
 * The editor's pick refusal for an instance pattern point field: null for a
 * ref that can name a point, or the same sentence the kernel uses when the ref
 * is not a point namer. `features` may be absent in a shape-only call, where
 * feature-kind checks are skipped.
 */
export function instancePointPickRefusal(
  role: Role,
  selectionId: string,
  features?: readonly PartFeature[],
  allowWholeSketch: boolean = role !== 'reference',
  wording: SiteWording = INSTANCE_SITE_WORDING,
): string | null {
  if (!selectionId) return null
  let ref = selectionId
  if (ref.startsWith('face:') || ref.startsWith('edge:')) {
    try {
      ref = stripSelectionWrapper(ref)
    } catch {
      return instanceNotPointRefusal(role, selectionId)
    }
  }
<<<<<<< HEAD
  const featuresById: Record<string, PointRefRow> = features === undefined
    ? {}
    : Object.fromEntries(features.map((feature) => [feature.id, feature as PointRefRow]))
=======
  const featuresById: Record<string, Dict> = {}
  for (const feature of features ?? []) {
    featuresById[feature.id] = {
      id: feature.id,
      kind: feature.kind,
      label: feature.label,
      ...('entities' in feature ? { entities: feature.entities } : {}),
    }
  }
>>>>>>> origin/feature/transform-translation-kind
  const featureList = features ?? []

  if (ref === '@builtin_origin') return null

  // A body point query: the kernel still resolves its geometry and may drop
  // one with no point site, but a plain face/edge/plane query is refused here.
  if (ref.startsWith('?')) return partQueryProblem(ref, role, featuresById)

  // A sketch vertex, canonical-origin viewport id or raw viewport id. A
  // canonical `@a/b/c` is only a sketch vertex when `a` is a sketch feature:
  // otherwise it is a body topo fallback and no point.
  const vertexPick = parseInstanceSketchVertex(ref)
  if (vertexPick !== null) {
    const knownSketch = features === undefined
      ? undefined
      : featuresById[vertexPick.sketchId]
    if (ref.startsWith('vertex:')) {
      if (features === undefined) return null
      return sketchVertexProblemForFeatures(vertexPick, featureList, featuresById, role, ref, wording)
    }
    if (knownSketch === undefined) {
      return features === undefined ? null : instanceNotPointRefusal(role, ref, featuresById)
    }
    if (knownSketch.kind !== 'sketch') return instanceNotPointRefusal(role, ref, featuresById)
    return instanceSketchVertexProblem(
      knownSketch,
      vertexPick.sketchId,
      vertexPick.entityId,
      vertexPick.sub,
      featureList,
      wording,
    )
  }
  const legacyPoint = parseLegacySketchPointRef(ref)
  if (legacyPoint !== null) {
    if (features === undefined) return null
    const sketch = featuresById[legacyPoint.sketchId]
    if (sketch?.kind !== 'sketch') return instanceNotPointRefusal(role, ref, featuresById)
    const entities = (sketch.entities as SketchEntityRow[] | undefined) ?? []
    const entity = entities.find((row) => row.id === legacyPoint.entityId)
    if (entity?.kind !== 'point') return instanceNotPointRefusal(role, ref, featuresById)
    return instanceSketchVertexProblem(
      sketch,
      legacyPoint.sketchId,
      legacyPoint.entityId,
      'xy',
      featureList,
    )
  }
  if (ref.startsWith('entity:') || ref.startsWith('vertex:')) {
    return instanceNotPointRefusal(role, ref, featuresById)
  }

  const bare = ref.replace(/^[@$]/, '')
  if (bare.startsWith('builtin_plane_') || resolveBarePlaneId(ref) !== null
    || resolveBarePlaneId(bare) !== null) {
    return instancePlaneNotPointRefusal(role, ref, featuresById, allowWholeSketch)
  }
  const feature = featuresById[bare]
  if (feature !== undefined) {
    if (feature.kind === 'sketch') {
      if (ref.includes('/')) return instanceNotPointRefusal(role, ref, featuresById)
      return allowWholeSketch ? null : instanceWholeSketchRefusal(role, ref, featuresById)
    }
    if (feature.kind === 'plane') return instancePlaneNotPointRefusal(role, ref, featuresById, allowWholeSketch)
    return instanceNotPointRefusal(role, ref, featuresById)
  }
  return instanceNotPointRefusal(role, ref, featuresById)
}
