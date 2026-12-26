// Headless parity for a body operand in `add_constraint`: a script may name a
// body edge or vertex (a `?` query, or a `{selector}` the drive already
// resolved) exactly as the editor lets a click name one. The drive plans the
// same `add_projected_entity` the editor does and stores the constraint over
// the projection, reusing a projection already recorded on the sketch. A pick
// the editor would refuse is refused here with the same sentence, so a script
// cannot author a row the solve would ignore.
import type { EdgeData, Mutation, PartDoc, PartResult, SketchFeature } from '@/types/cad'
import type { PlaneFrame } from '@/kernel/features/projectionLowering'
import { projectedEdgeFacts } from '@/kernel/features/projectionLowering'
import { edgeQueryIndex } from '@/kernel/query'
import {
  classifyBrepOperand, planProjectedOperand, projectedKindForEdge,
  type PlannedProjection, type PlannedProjectionMutation, type RecordedProjection,
} from '@/tools/operandProjection'
import { brepOperandProblem, foreignConstraintTarget, type ConstraintBrepOperand } from '@/utils/constraintProblems'
import { resolveVertexRef } from '@/types/vertexRef'
import { randomId } from '@/utils/yamlMutations/helpers'

export type ConstraintOperandExpansion =
  | { ok: true; mutations: Mutation[] }
  | { ok: false; message: string }

function sketchOf(doc: PartDoc | null, featureId: string): SketchFeature | undefined {
  const feature = doc?.features?.find(candidate => candidate.id === featureId)
  return feature?.kind === 'sketch' ? feature : undefined
}

/** The edge geometry a solved body published for `query`, or null. */
function edgeForQuery(parts: Record<string, PartResult> | null, query: string): EdgeData | null {
  for (const part of Object.values(parts ?? {})) {
    const index = edgeQueryIndex(part.edge_queries ?? [], query)
    if (index >= 0) return part.edges?.[index] ?? null
  }
  return null
}

/** The sketch's recorded projections, the reuse source `planProjectedOperand`
 *  reads before its solve has landed. */
function recordedOf(feature: SketchFeature | undefined): RecordedProjection[] {
  if (feature === undefined) return []
  const kinds = new Map((feature.entities ?? []).map(entity => [entity.id, entity.kind]))
  const out: RecordedProjection[] = []
  for (const c of feature.constraints ?? []) {
    if (c.kind !== 'projection' || typeof c.target !== 'string' || typeof c.source !== 'string') continue
    const entityId = c.target.replace(/^\$/, '')
    out.push({ source: c.source, entityId, kind: kinds.get(entityId) ?? null })
  }
  return out
}

/** The kind a doc entity ref names, for the applicability rule's sketch side. */
function docOperandKind(feature: SketchFeature | undefined, target: string): string | null {
  if (target === '@builtin_origin') return 'point'
  if (target.startsWith('$')) {
    const ids = new Set((feature?.entities ?? []).map(entity => entity.id))
    const resolved = resolveVertexRef(ids, target)
    if (resolved === null) return null
    if (resolved.point !== undefined) return 'point'
    return feature?.entities?.find(entity => entity.id === resolved.entity)?.kind ?? null
  }
  if (target.startsWith('vertex:')) {
    const parts = target.split(':')
    return parts[1] === feature?.id && parts[2] !== undefined ? 'point' : null
  }
  if (target.startsWith('entity:')) {
    const parts = target.split(':')
    if (parts[1] !== feature?.id || parts[2] === undefined) return null
    return feature?.entities?.find(entity => entity.id === parts[2])?.kind ?? null
  }
  return null
}

/**
 * Expand a body edge/vertex target of `add_constraint` into its projection plus
 * the constraint. A target that is already sketch geometry passes through
 * untouched; every projection the same act needs goes ahead of the constraint,
 * so one step is one undo entry.
 */
export function expandBrepConstraintOperands(
  mutation: Mutation,
  doc: PartDoc | null,
  parts: Record<string, PartResult> | null,
  planeOf: (featureId: string) => PlaneFrame | null,
): ConstraintOperandExpansion {
  if (mutation.type !== 'add_constraint' || !Array.isArray(mutation.targets)) {
    return { ok: true, mutations: [mutation] }
  }
  const partTargets = mutation.targets.filter(target => typeof target === 'string' && classifyBrepOperand(target) !== null)
  if (partTargets.length === 0) return { ok: true, mutations: [mutation] }

  const feature = sketchOf(doc, mutation.featureId)
  const foreign = mutation.targets.find(target =>
    typeof target === 'string' && foreignConstraintTarget(target, mutation.featureId))
  if (foreign !== undefined) {
    return { ok: false, message: `the body pick must project into ${mutation.featureId}; ${String(foreign)} names another sketch` }
  }

  const plane = planeOf(mutation.featureId)
  const recorded = recordedOf(feature)
  const pending: PlannedProjection[] = []
  const projections: PlannedProjectionMutation[] = []
  const operands: ConstraintBrepOperand[] = []
  const targets: string[] = []

  for (const raw of mutation.targets) {
    const target = String(raw)
    const brep = classifyBrepOperand(target)
    if (brep === null) {
      targets.push(target)
      const kind = docOperandKind(feature, target)
      if (kind !== null) operands.push({ source: 'sketch', kind })
      continue
    }
    let projectedKind = 'point'
    if (!brep.isVertex) {
      const edge = edgeForQuery(parts, target)
      if (edge === null && parts !== null) {
        return { ok: false, message: `the body edge in ${mutation.featureId} did not resolve; it is not in the last solve` }
      }
      const facts = edge !== null && plane !== null
        ? projectedEdgeFacts(edge.kind, edge, plane)
        : { kind: projectedKindForEdge(edge?.kind ?? null), degenerate: false }
      projectedKind = facts.kind
      operands.push({
        source: 'body', kind: facts.kind,
        ...(facts.degenerate && { degenerate: true }),
      })
    } else {
      operands.push({ source: 'body', kind: 'point' })
    }
    const plan = planProjectedOperand({
      query: target,
      featureId: mutation.featureId,
      sketch: null,
      recorded,
      pending,
      isVertexPick: brep.isVertex,
      projectedKind,
      newEntityId: () => randomId(12),
    })
    projections.push(...plan.mutations)
    pending.push(plan)
    targets.push(plan.target)
  }

  // Only judge a set whose every operand kind is known; a target the document
  // cannot classify is the applier's or the solve's own refusal.
  if (operands.length === targets.length) {
    const problem = brepOperandProblem(mutation.kind, operands)
    if (problem !== null) return { ok: false, message: problem }
  }

  return {
    ok: true,
    mutations: [...projections, { ...mutation, targets }],
  }
}
