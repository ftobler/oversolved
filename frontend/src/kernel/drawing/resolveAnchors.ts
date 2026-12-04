/**
 * Resolve stored drawing anchor queries against one built part.
 *
 * The work happens in the OCC Worker, which is the only side that holds the
 * part's `Repository`; the answer is the element's CURRENT minted query, which
 * Rust compares as a string (architecture R5). This module is deliberately
 * thin: it goes through `Repository.query`, the same entry the measure and
 * select paths use for a stored pick (`features/faceBoundary.ts`), and adds no
 * resolver of its own and no geometry fallback. A query that does not resolve
 * is `unresolved`, never "the nearest face".
 */

import type { Repository } from '../queryRepository'
import { AmbiguousQueryError } from '../queryCoerce'
import type { AnchorResolution, RequestAnchor } from './types'
import type { BodySourcePayload } from './sourceTables'

/** The element fields a resolved repository payload names. */
interface ResolvedElement {
  body_id?: unknown
  edge_index?: unknown
  vertex_index?: unknown
  face_index?: unknown
}

function numberAt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

/** The element's current query in the body's source table, or null. */
function mintedQuery(
  bodies: Readonly<Record<string, BodySourcePayload>>,
  element: ResolvedElement,
): string | null {
  if (typeof element.body_id !== 'string') return null
  const body = bodies[element.body_id]
  if (body === undefined) return null

  const edge = numberAt(element.edge_index)
  if (edge !== null) {
    const query = body.edge_queries?.[edge]
    return query !== undefined && query !== '' ? query : null
  }
  const vertex = numberAt(element.vertex_index)
  if (vertex !== null) {
    const query = body.vertex_queries?.[vertex]
    return query !== undefined && query !== '' ? query : null
  }
  const face = numberAt(element.face_index)
  if (face !== null) {
    const query = body.mesh?.face_queries?.[face]
    return query !== undefined && query !== '' ? query : null
  }
  return null
}

/**
 * Resolve every query, in request order. Ambiguity is the resolver's own
 * `AmbiguousQueryError`; any other throw (a malformed query's parse refusal)
 * and a null answer are both `unresolved`. A body whose render payload is
 * missing from `bodies` cannot name an element, so it reads unresolved rather
 * than borrowing a neighbour's query.
 */
export function resolveAnchors(
  repo: Repository,
  bodies: Readonly<Record<string, BodySourcePayload>>,
  queries: readonly string[],
): AnchorResolution[] {
  return queries.map((query): AnchorResolution => resolveOne(repo, bodies, query))
}

function resolveOne(
  repo: Repository,
  bodies: Readonly<Record<string, BodySourcePayload>>,
  query: string,
): AnchorResolution {
  let element: unknown
  try {
    element = repo.query(query, null)
  } catch (e) {
    return e instanceof AmbiguousQueryError
      ? { query, status: 'ambiguous' }
      : { query, status: 'unresolved' }
  }
  if (element === null || typeof element !== 'object') return { query, status: 'unresolved' }
  const minted = mintedQuery(bodies, element as ResolvedElement)
  return minted === null
    ? { query, status: 'unresolved' }
    : { query, status: 'resolved', minted }
}

/** One instance's part build: the repository and render payloads its anchors
 *  resolve against. */
export interface InstanceQuerySource {
  repo: Repository
  bodies: Readonly<Record<string, BodySourcePayload>>
}

/**
 * Resolve every anchor against the part its `instance` names. A query is
 * part-local, so two placements of one part each get their own row; an anchor
 * whose instance is not in the solved assembly reads unresolved and the host
 * names it (the Worker cannot: the label lives in the workspace).
 */
export function resolveAssemblyAnchors(
  sources: ReadonlyMap<string, InstanceQuerySource>,
  anchors: readonly RequestAnchor[],
): AnchorResolution[] {
  return anchors.map((anchor): AnchorResolution => {
    if (anchor.instance === undefined) {
      return { query: anchor.query, status: 'unresolved' }
    }
    const source = sources.get(anchor.instance)
    if (source === undefined) {
      return { query: anchor.query, instance: anchor.instance, status: 'unresolved' }
    }
    return { ...resolveOne(source.repo, source.bodies, anchor.query), instance: anchor.instance }
  })
}
