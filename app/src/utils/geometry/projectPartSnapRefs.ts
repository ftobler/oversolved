// A draw snap onto a body vertex or edge names the body query. The sketch can
// only store a constraint on sketch geometry, so the commit plans the same
// projection the constraint command plans and rewrites each body ref to the
// projected target. Every body ref in one gesture shares one `pending` list, so
// a rectangle with two corners on one body edge projects that edge once.
import type { Mutation } from '@/types/cad'
import {
  classifyBrepOperand, planProjectedOperand,
  type PlannedProjection, type PlannedProjectionMutation, type RecordedProjection,
} from '@/tools/operandProjection'

/** The mutation fields a drawing tool puts a snap ref in. A body ref in any
 *  other field is not a snap and is left alone. */
const SNAP_REF_FIELDS = [
  'targets', 'snapVertexId', 'snapEntityRef',
  'startRef', 'endRef', 'p0Ref', 'p1Ref', 'centerRef', 'cornerRef',
] as const

/** A mutation with the snap-ref fields writable by field name. The rewrite
 *  touches only the ref slots, so the rest of the mutation rides through. */
type MutableMutation = Mutation & { [field: string]: unknown }

export interface PartSnapPlanContext {
  recorded?: readonly RecordedProjection[]
  pending?: PlannedProjection[]
  newEntityId: () => string
}

/** What a draw click or finish needs to turn body snap refs into projections:
 *  the sketch's recorded projections (reuse), the pending plans of the points
 *  already rewritten in this gesture, and an id source. */
export interface DrawProjectionContext {
  recorded?: readonly RecordedProjection[]
  pending?: PlannedProjection[]
  newEntityId?: () => string
}

function rewriteRef(
  ref: unknown,
  featureId: string,
  ctx: PartSnapPlanContext,
  pending: PlannedProjection[],
  projections: PlannedProjectionMutation[],
): unknown {
  if (typeof ref !== 'string') return ref
  const brep = classifyBrepOperand(ref)
  if (brep === null) return ref
  const plan = planProjectedOperand({
    query: ref,
    featureId,
    sketch: null,
    recorded: ctx.recorded,
    pending,
    isVertexPick: brep.isVertex,
    // Draw snaps only author coincident (same point or on that curve), which
    // does not read the curve kind; the lowerer resolves the stored entity.
    projectedKind: brep.isVertex ? null : 'line',
    newEntityId: ctx.newEntityId,
  })
  projections.push(...plan.mutations)
  pending.push(plan)
  return plan.target
}

/** Rewrite every body snap ref in a gesture's mutations to its projection
 *  target, with the projections ahead of the entity add. */
export function projectPartSnapRefs(
  mutations: readonly Mutation[],
  featureId: string,
  ctx: PartSnapPlanContext,
): Mutation[] {
  const pending = ctx.pending ?? []
  const projections: PlannedProjectionMutation[] = []
  const rewritten = mutations.map(mutation => {
    const record = mutation as MutableMutation
    const copy: MutableMutation = { ...record }
    for (const field of SNAP_REF_FIELDS) {
      const value = record[field]
      if (Array.isArray(value)) copy[field] = value.map(ref => rewriteRef(ref, featureId, ctx, pending, projections))
      else if (typeof value === 'string') copy[field] = rewriteRef(value, featureId, ctx, pending, projections)
    }
    return copy as Mutation
  })
  return [...projections, ...rewritten]
}
