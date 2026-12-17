// PURE LOGIC -- no Three.js, no React, no store reads.
// Lowers a pickable ID (body face/edge/vertex query, or a foreign sketch
// entity or vertex) into the `add_projected_entity` mutations that pull it
// onto the active sketch plane. Shared by the project tool's click path (drawLogic) and
// by the pre-selection path, so both agree on kind resolution. A face becomes one
// live projection constraint; its boundary members are derived per solve, never
// one mutation per edge.
import type { Mutation } from '@/types/cad'
import { parseQuery, emitWire, absolute } from '@/utils/query'
import { isWholePartSelectionId } from '@/utils/query/selectionId'
import { isFaceRestriction, isEdgeRestriction } from '@/kernel/occ/primitives'
import { projectedKindForEdge, PROJECTABLE_CURVE_KINDS } from '@/tools/operandProjection'

/** Everything the pure lowering needs from the outside world, injected so the
 *  click path can answer from hover state and the selection path from the
 *  body/sketch registries. */
export interface ProjectionResolvers {
  // Geometric kind of a sketch entity, or null when it cannot be resolved.
  entityKind: (featureId: string, entityId: string) => string | null
  // Curve kind ('line'|'circle'|'arc'|'spline') of a body edge query.
  edgeKind: (query: string) => string | null
  // Projection sources of a body face query's boundary edges.
  faceEdges: (query: string) => { source: string; kind: string }[] | null
}

// The shared curve kinds plus 'point': a foreign sketch vertex projects as a
// point, which is not a curve and reaches here through its own branch. Anything
// else (an unknown or unresolved source) degrades to a line.
const PROJECTABLE_KINDS: readonly string[] = [...PROJECTABLE_CURVE_KINDS, 'point']

/**
 * Mutations that project one pickable id onto `featureId`'s sketch plane.
 * Empty when the id is not projectable: an unknown id form, or an entity of the
 * active sketch itself (a sketch cannot project onto its own plane).
 */
export function projectionMutationsForId(
  id: string,
  featureId: string,
  resolvers: ProjectionResolvers,
  construction = false,
): Mutation[] {
  // A whole-body pick (parts-list `@body_...`) is not a projectable source:
  // only body primitives (face/edge/vertex queries) and foreign sketch entities
  // can land on the active sketch plane. Excluded up front rather than falling
  // through to the generic empty return so the decision is explicit.
  if (isWholePartSelectionId(id)) return []

  // Sketch entity pick: entity:<featureId>:<entityId>
  if (id.startsWith('entity:')) {
    const parts = id.split(':')
    if (parts.length < 3) return []
    const sourceFeatureId = parts[1]
    const sourceEntityId = parts[2]
    if (sourceFeatureId === featureId) return []

    // Projection is carried by `source`, not by a distinct entity kind: emit
    // the base geometric kind of the source curve plus the source query.
    const source = emitWire(absolute(sourceFeatureId, sourceEntityId))
    const ek = resolvers.entityKind(sourceFeatureId, sourceEntityId)
    const kind = ek && PROJECTABLE_KINDS.includes(ek) ? ek : 'line'
    return [{ type: 'add_projected_entity', featureId, kind, source,
      ...(construction ? { construction: true } : {}) }]
  }

  // Foreign sketch vertex pick: vertex:<featureId>:<entityId>:<sub>
  // An endpoint or control point of another sketch's entity is real,
  // projectable point geometry, the same as the body-vertex ancestry query
  // handled below. A vertex of the active sketch is excluded for the same
  // reason its entities are: a sketch cannot project onto its own plane.
  if (id.startsWith('vertex:')) {
    const parts = id.split(':')
    // A sub-point ref needs an actual sub key: without it the source would
    // degrade to the whole entity, projecting a curve where a point was picked.
    if (parts.length < 4 || parts[3] === '') return []
    const sourceFeatureId = parts[1]
    const sourceEntityId = parts[2]
    const sub = parts[3]
    if (sourceFeatureId === featureId) return []

    // Projection is carried by `source`: emit the absolute sub-point ref plus
    // the fixed point kind (a vertex has no curve kind to resolve).
    const source = emitWire(absolute(sourceFeatureId, sourceEntityId, sub))
    return [{ type: 'add_projected_entity', featureId, kind: 'point', source,
      ...(construction ? { construction: true } : {}) }]
  }

  // Part geometry pick: ancestry query from face/edge/vertex layer
  if (id.startsWith('?')) {
    let kind = 'point'
    let isFace = false
    try {
      const q = parseQuery(id)
      if (q.kind === 'ancestry' && q.typeRestriction) {
        const tr = q.typeRestriction
        if (isEdgeRestriction(tr)) {
          // The query alone can't tell a line from a circle/arc; the source
          // edge's curve kind (when known) selects the base entity kind.
          kind = projectedKindForEdge(resolvers.edgeKind(id))
        } else if (isFaceRestriction(tr)) {
          // Conic/sphere/torus faces are faces too: they must take the
          // boundary-wire branch below, not the centroid-as-point fallback.
          isFace = true
        }
      }
    } catch {  /* parse failure: keep default point */ }

    // A face is ONE live projection, not a frozen wire: the solver derives its
    // boundary edges (seams excluded) as members on every solve. The resolver
    // still has to answer, because a face with no solved body has no boundary to
    // derive from and the applier would refuse the constraint.
    if (isFace) {
      const faceEdges = resolvers.faceEdges(id)
      if (!faceEdges || faceEdges.length === 0) return []
      return [{ type: 'add_projected_entity', featureId, source: id,
        ...(construction ? { construction: true } : {}) }]
    }

    return [{ type: 'add_projected_entity', featureId, kind, source: id,
      ...(construction ? { construction: true } : {}) }]
  }

  return []
}

/** Mutations that project every projectable id of a selection, in selection
 *  order. Non-projectable ids (constraints, own entities, planes) are skipped
 *  silently so a mixed selection still projects what it can. */
export function projectionMutationsForSelection(
  ids: Iterable<string>,
  featureId: string,
  resolvers: ProjectionResolvers,
): Mutation[] {
  const mutations: Mutation[] = []
  for (const id of ids) mutations.push(...projectionMutationsForId(id, featureId, resolvers))
  return mutations
}
