// The one authored change the solver write-back makes: a projection whose source
// is gone and that never had geometry removes itself. It shows nothing and
// nothing can have been built on it, so there is nothing to ask the user. One
// that ever had geometry is not listed by the solve and stays in place.
//
// The browser and the headless write-back both call this, on a full solve of
// the current document only, and hand the returned mutation to
// `DocSession.applyDerived`, which journals it without an undo entry.

import type { DanglingContentPlan, Mutation, PartDoc } from '@/types/cad'
import { lostNamesStillRead } from '@/kernel/features/variable'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { constraintDisplayName, featureDisplayName } from '@/utils/core/displayNames'

export type RemoveDanglingContent = Extract<Mutation, { type: 'remove_dangling_content' }>

/** One removed projection, named before it went. */
export interface RemovedProjection {
  featureId: string
  // The sketch's own name, needed only when several sketches lose rows.
  sketchName: string
  name: string
}

export interface EmptyProjectionRemoval {
  mutation: RemoveDanglingContent
  removed: RemovedProjection[]
}

/**
 * What a write-back does with the projections that never had geometry:
 * - `leave`: the solve does not describe the whole document at rest.
 * - `remove`: they go.
 * - `hold`: a journal replay is running, whose entries remove them; until then
 *   the write-back only keeps what they do to their neighbours out of the
 *   document, as the recording did.
 */
export type EmptyProjectionPolicy = 'leave' | 'remove' | 'hold'

/**
 * Whether a solve carries the pull of an element about to go. It sits at a
 * placeholder on the origin and moves whatever is constrained to it, so such a
 * solve is not stored; the solve that follows the removal is.
 */
export function pulledByEmptyProjection(row: unknown, policy: EmptyProjectionPolicy): boolean {
  return policy !== 'leave' && reportedEmpty(row).length > 0
}

/** The solve facts this reads per feature, off either host's result map. */
export type EmptyProjectionReport = Readonly<Record<string, unknown>>

function reportedEmpty(row: unknown): readonly string[] {
  const ids = (row as { projection_empty?: unknown } | null | undefined)?.projection_empty
  return Array.isArray(ids) ? ids as string[] : []
}

function constraintIdsOf(doc: PartDoc, featureId: string): string[] {
  const feature = (doc.features ?? []).find(candidate => candidate.id === featureId)
  return feature?.kind === 'sketch' ? (feature.constraints ?? []).map(row => row.id) : []
}

function planFor(featureId: string, empty: string[]): RemoveDanglingContent {
  const plan: DanglingContentPlan = { projections: [], constraints: [], empty }
  return { type: 'remove_dangling_content', features: { [featureId]: plan } }
}

/**
 * Remove from `doc`, in place, every projection the solve proved never had
 * geometry, with its element and the constraints on it. A projection that would
 * take a dimension name something still reads stays, with its warning. Returns
 * null when nothing went.
 */
export function removeEmptyProjections(doc: PartDoc, results: EmptyProjectionReport): EmptyProjectionRemoval | null {
  const candidates: RemovedProjection[] = []
  const ids: string[] = []
  for (const feature of doc.features ?? []) {
    if (feature.kind !== 'sketch') continue
    for (const id of reportedEmpty(results[feature.id])) {
      // The kernel names a pre-migration row it synthesized itself; only a
      // stored row can be removed.
      const name = constraintDisplayName(feature, id)
      if (name === null) continue
      ids.push(id)
      candidates.push({
        featureId: feature.id,
        sketchName: featureDisplayName(feature, doc.features ?? []),
        name: name.charAt(0).toUpperCase() + name.slice(1),
      })
    }
  }

  const removed: RemovedProjection[] = []
  const features: RemoveDanglingContent['features'] = {}
  candidates.forEach((candidate, index) => {
    const mutation = planFor(candidate.featureId, [ids[index]])
    // Each row is tried on its own, so one that must stay holds back only
    // itself. A name read by a row that goes later in this pass keeps its owner
    // until the next solve, which finds it free.
    const trial = structuredClone(doc)
    applyPortedMutation(trial, mutation)
    if (lostNamesStillRead(doc, trial).length > 0) return
    // The recorded plan names every row that went. Which constraints sit on a
    // face's members is read from its member map, a solve fact that a replay
    // may hold differently.
    const kept = new Set(constraintIdsOf(trial, candidate.featureId))
    const gone = constraintIdsOf(doc, candidate.featureId).filter(id => !kept.has(id))
    applyPortedMutation(doc, mutation)
    const plan = features[candidate.featureId] ??= { projections: [], constraints: [], empty: [] }
    plan.empty!.push(...gone)
    removed.push(candidate)
  })
  if (removed.length === 0) return null
  return { mutation: { type: 'remove_dangling_content', features }, removed }
}

/** Two removals of one solve request as one mutation, so the journal holds one
 *  entry for the one write-back. */
export function mergeRemovals(
  first: EmptyProjectionRemoval | null,
  second: EmptyProjectionRemoval | null,
): EmptyProjectionRemoval | null {
  if (first === null || second === null) return first ?? second
  const features = { ...first.mutation.features }
  for (const [id, plan] of Object.entries(second.mutation.features)) {
    features[id] = {
      projections: [],
      constraints: [],
      empty: [...(features[id]?.empty ?? []), ...(plan.empty ?? [])],
    }
  }
  return {
    mutation: { type: 'remove_dangling_content', features },
    removed: [...first.removed, ...second.removed],
  }
}

/** The sentence that tells the user what went, by name. */
export function removedProjectionsNotice(removed: readonly RemovedProjection[]): string {
  const severalSketches = new Set(removed.map(row => row.featureId)).size > 1
  const names = removed.map(row => severalSketches ? `${row.name} in ${row.sketchName}` : row.name)
  const last = names[names.length - 1]
  if (names.length === 1) return `Removed ${last}: its source is gone and it had no geometry.`
  return `Removed ${names.slice(0, -1).join(', ')} and ${last}: `
    + 'their sources are gone and they had no geometry.'
}
