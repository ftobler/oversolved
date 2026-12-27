/**
 * The authoring gate for a new constraint: would it make the constraint set
 * redundant? The editor state store asks through a port before creating the
 * `add_constraint` mutation, so a refused add leaves the document untouched
 * (and undo untouched). Redundant constraints that are already IN a document
 * (loaded docs, auto-deduction, chained edits) are not errors: the solve
 * reports them and the UI marks them as non-drivers.
 *
 * The probe builds the exact mutation the document would take on a COPY of the
 * feature, then asks the real solver through `probeRedundantConstraint`. The
 * copy is what makes the doc side effect free; the real solver is what makes
 * the answer correct for implied redundancy (a parallel already implied by two
 * horizontals), which no static duplicate check could see.
 */
import type { PartConstraint, PartDoc, SketchFeature } from '@/types/cad'
import { applyAddConstraint, applyAddProjectedEntity } from '@/utils/yamlMutations/sketch'
import { duplicateConstraintOf } from '@/utils/constraintProblems'
import { isHoldableConstraintKind } from '@/registry/constraintRegistry'
import type { ProjectionMemberEntity } from './projectionMembers'
import { probeRedundantConstraintDetail } from './sketch'
import { laterVariablesAt, variableScopeAt, type SolveResultsByFeature } from './variable'
import { emitWire, local } from '@/kernel/query'
import { overconstrainReason } from '@/utils/core/constraintRefusals'

/** One `add_projected_entity` the pending add depends on. The constraint
 *  command plans the projection before the probe runs, so the probe applies it
 *  to its draft copy; otherwise the target names an entity the draft lacks and
 *  the add drops as unresolved. */
export interface ProjectionPrelude {
  type: 'add_projected_entity'
  featureId: string
  kind: string
  source: string
  entityId?: string
  constraintId?: string
}

export interface PendingConstraintAdd {
  featureId: string
  kind: string
  targets: string[]
  value?: number | string
  pos?: [number, number]
  sign?: number
  driven?: boolean
  prelude?: readonly ProjectionPrelude[]
  // An existing angle row's authored wedge, re-added as a probe. Placement
  // would re-read the wedge from `pos` against the current geometry, which may
  // have swung past the label since, so the stored flag overrides it.
  supplement?: boolean
}

/** One draft attempt's outcome. `duplicate` is separate from `dropped` so the
 *  authoring gate can answer `redundant` (the command's overconstrain message)
 *  when the applier refused an exact duplicate it could only see after a
 *  projection resolved, instead of silently no-oping. */
export type PendingConstraintDraft =
  | { status: 'drafted'; probeFeature: SketchFeature; draft: PartConstraint }
  | { status: 'duplicate' }
  | { status: 'dropped' }

/** The draft attempt behind `draftPendingConstraint`, with the refusal category
 *  kept. */
function draftPendingConstraintStatus(
  doc: PartDoc | null,
  pending: PendingConstraintAdd,
): PendingConstraintDraft | null {
  if (!doc) return null
  const feature = (doc.features ?? []).find((f) => f.id === pending.featureId)
  if (feature?.kind !== 'sketch') return null

  // Deep-clone just the touched feature: `applyAddConstraint` may materialize
  // inferred points into the entity list as well as append the constraint.
  const probeDoc: PartDoc = {
    ...doc,
    features: (doc.features ?? []).map((f) => (f.id === pending.featureId ? structuredClone(f) : f)),
  }
  // The planned projections are not in the document yet: apply them to the
  // draft first, so a target that names one resolves and the probe answers
  // about the constraint rather than dropping it as unresolved.
  for (const m of pending.prelude ?? []) {
    applyAddProjectedEntity(probeDoc, m.featureId, m.kind, m.source, m.entityId, m.constraintId)
  }
  const probeFeature = (probeDoc.features ?? []).find((f) => f.id === pending.featureId) as SketchFeature | undefined
  if (!probeFeature) return null
  // Count AFTER the prelude: the projections already grew the list, so
  // comparing against the original feature would read the projection as a
  // drafted constraint and hide a dropped add (one-target coincident, an
  // unresolvable dock/isect target, an unrecognised midpoint form).
  const before = probeFeature.constraints?.length ?? 0
  const outcome = applyAddConstraint(
    probeDoc, pending.featureId, pending.kind, pending.targets, pending.value, pending.pos, pending.sign,
    undefined, pending.driven === true ? true : undefined,
  )
  if (outcome === 'duplicate') return { status: 'duplicate' }
  const after = probeFeature.constraints?.length ?? 0
  if (outcome !== 'added' || after <= before) return { status: 'dropped' }
  const draft = probeFeature.constraints?.at(-1)
  if (!draft) return { status: 'dropped' }
  if (pending.supplement !== undefined && draft.kind === 'angle') {
    if (pending.supplement) draft.supplement = true
    else delete draft.supplement
  }
  return { status: 'drafted', probeFeature, draft }
}

/** The probe's draft: a copy of the touched feature with the planned
 *  projections and the pending constraint applied, or null when the add would
 *  no-op. Exported so the prelude contract is testable without a solve. */
export function draftPendingConstraint(
  doc: PartDoc | null,
  pending: PendingConstraintAdd,
): { probeFeature: SketchFeature; draft: PartConstraint } | null {
  const drafted = draftPendingConstraintStatus(doc, pending)
  return drafted?.status === 'drafted' ? drafted : null
}

/**
 * True when a planned projection has no position the draft probe can know. The
 * draft copy applies the prelude but never lowers it (that needs the body
 * repository and the sketch frame), so the projection sits at its default
 * zero-length block; a solver probe would judge the pending add against that
 * degenerate curve and call a genuine point-on-curve "already implied" (Phase 0
 * of the brep-operand-constraints plan). The document origin is the one source
 * whose default block IS its projection, so it stays probeable.
 */
function hasUnresolvedPrelude(pending: PendingConstraintAdd): boolean {
  return (pending.prelude ?? []).some(
    m => m.type === 'add_projected_entity' && m.source !== '@builtin_origin',
  )
}

/** What the authoring gate should do with a pending add. `redundant_satisfied`
 *  is the one add worth keeping: a valueless geometric row that the rank walk
 *  calls redundant but that is satisfied in the current geometry, so it can
 *  hold a branch the local walk cannot see. `conflict` is an unsatisfied draft:
 *  refused, never held. */
export type PendingConstraintVerdict = 'ok' | 'redundant' | 'redundant_satisfied' | 'conflict' | 'dropped'

/**
 * Classify a pending constraint add before any mutation is created. `dropped`
 * means the mutation layer would append nothing (the add is malformed for the
 * operand set), so the caller must emit nothing rather than its planned
 * projections. An exact duplicate is `redundant`, whether the duplicate is
 * visible in the stored targets or only after the applier resolves a projection.
 * A conclusive unsatisfied solve is `conflict`; only a missing answer (no solver
 * or an unlowerable sketch) falls open as `ok`, as it always did.
 *
 * `resolvedKinds` and `derivedMembers` are the last solve's render kinds and
 * face-projection rows. A caller that holds that solve must pass them: the
 * document kind only follows the resolution through the write-back, so the
 * probe would otherwise read a projected entity in a stale pick-time kind.
 * Part.tsx passes the render map even when empty (no solve has landed yet);
 * absent and empty mean the same thing, and the document's stored kind is then
 * the honest answer.
 */
export function classifyPendingAdd(
  doc: PartDoc | null,
  pending: PendingConstraintAdd,
  resolvedKinds?: Readonly<Record<string, string>>,
  derivedMembers?: readonly ProjectionMemberEntity[],
  solveResults?: SolveResultsByFeature,
): PendingConstraintVerdict {
  if (!doc) return 'ok'
  const feature = (doc.features ?? []).find((f) => f.id === pending.featureId)
  if (feature?.kind !== 'sketch') return 'ok'
  // An exact duplicate visible in the stored targets is redundant before any
  // solve, and the applier will drop it. Answering `redundant` here keeps the
  // command's refusal message instead of turning an authoring attempt into a
  // silent no-op.
  if (duplicateConstraintOf(
    feature.constraints, pending.featureId, pending.kind, pending.targets, pending.value, pending.sign,
    pending.driven === true,
  ) !== null) {
    return 'redundant'
  }
  // An unresolved planned projection cannot be judged by the solver: it has no
  // position in the draft. The pick-time applicability rule has already refused
  // an unusable body operand, and a fresh projection cannot duplicate a stored
  // row, so the add is authored.
  if (hasUnresolvedPrelude(pending)) return 'ok'
  const drafted = draftPendingConstraintStatus(doc, pending)
  if (drafted === null || drafted.status === 'dropped') return 'dropped'
  if (drafted.status === 'duplicate') return 'redundant'
  const features = doc.features ?? []
  const index = features.findIndex((f) => f.id === pending.featureId)
  const variables = index >= 0 ? variableScopeAt(features, index, solveResults) : {}
  const laterVariables = index >= 0 ? laterVariablesAt(features, index, variables) : {}
  const detail = probeRedundantConstraintDetail(
    drafted.probeFeature, drafted.draft.id, resolvedKinds, derivedMembers, { variables, laterVariables },
  )
  if (detail === null) return 'ok'
  // An unsatisfied draft cannot hold a branch: the solve could not settle on
  // one configuration at all. Refuse it before any mutation exists.
  if (detail.conflict) return 'conflict'
  if (!detail.redundant) return 'ok'
  // Holding is opt-in to valueless geometry that is satisfied here. A value is
  // a dimension (a redundant value becomes a driven dimension instead), and a
  // structural row such as group/projection has no branch to hold.
  if (detail.satisfied && drafted.draft.value === undefined && isHoldableConstraintKind(drafted.draft.kind)) {
    return 'redundant_satisfied'
  }
  return 'redundant'
}

/** Convert a stored constraint's operands to the target spellings the applier
 *  reads, for a probe that treats the row as if it were added at the end. */
function storedConstraintTargets(c: PartConstraint): string[] {
  const refText = (ref: unknown): string | null => {
    if (typeof ref === 'string') return ref
    if (ref !== null && typeof ref === 'object') {
      const r = ref as { entity?: unknown; point?: unknown }
      if (typeof r.entity === 'string') {
        return emitWire(local(r.entity, typeof r.point === 'string' ? r.point : ''))
      }
    }
    return null
  }
  return [c.target, c.a, c.b].map(refText).filter((t): t is string => t !== null)
}

/**
 * Ask whether an existing driving dimension is already implied by the rest of
 * the sketch. The row is removed from the probe copy first, so the answer is
 * about the other constraints, not about the row duplicating itself. This is
 * the edit-dialog twin of classifyPendingAdd: a true answer means the dimension
 * must stay driven and an un-drive would overconstrain the sketch.
 */
export function redundantWithoutConstraint(
  doc: PartDoc | null,
  featureId: string,
  constraintId: string,
  resolvedKinds?: Readonly<Record<string, string>>,
  derivedMembers?: readonly ProjectionMemberEntity[],
  solveResults?: SolveResultsByFeature,
): boolean {
  const feature = (doc?.features ?? []).find(f => f.id === featureId)
  if (doc === null || feature?.kind !== 'sketch') return false
  const c = (feature.constraints ?? []).find(row => row.id === constraintId)
  // A driven row is exactly who asks this question: un-driving it would add the
  // row back as a driver, so its own flag must not short-circuit the probe. The
  // row is removed from the copy below before the add is classified.
  if (!c) return false
  const targets = storedConstraintTargets(c)
  if (targets.length === 0) return false
  const probeDoc: PartDoc = {
    ...doc,
    features: (doc.features ?? []).map(f => f.id === featureId && f.kind === 'sketch'
      ? { ...f, constraints: (f.constraints ?? []).filter(row => row.id !== constraintId) }
      : f),
  }
  // Both redundant answers mean the dimension is implied by the rest; this
  // dialog asks only about dimensions, where "satisfied and geometric" cannot
  // apply, but it must not regress if the probe's answer is refined later.
  const verdict = classifyPendingAdd(probeDoc, {
    featureId, kind: c.kind, targets,
    ...(c.value !== undefined && { value: c.value }),
    ...(c.pos && { pos: c.pos }),
    ...(c.sign !== undefined && { sign: c.sign }),
    ...(c.kind === 'angle' && { supplement: c.supplement === true }),
  }, resolvedKinds, derivedMembers, solveResults)
  return verdict === 'redundant' || verdict === 'redundant_satisfied'
}

/**
 * The context-menu gate for turning a reference dimension back into a driver.
 * A redundant un-drive is refused with the same sentence the placement gate
 * uses; everything else is allowed. Both the menu and the probe live here so a
 * caller cannot skip the question by reading the row's `driven` flag.
 */
export function decideUnDrive(
  doc: PartDoc | null,
  featureId: string,
  constraintId: string,
  resolvedKinds?: Readonly<Record<string, string>>,
  derivedMembers?: readonly ProjectionMemberEntity[],
  solveResults?: SolveResultsByFeature,
): { allowed: boolean; reason?: string } {
  if (!redundantWithoutConstraint(doc, featureId, constraintId, resolvedKinds, derivedMembers, solveResults)) {
    return { allowed: true }
  }
  const feature = (doc?.features ?? []).find(f => f.id === featureId)
  const c = feature?.kind === 'sketch'
    ? (feature.constraints ?? []).find(row => row.id === constraintId)
    : undefined
  return { allowed: false, reason: overconstrainReason(c?.kind ?? 'dimension') }
}
