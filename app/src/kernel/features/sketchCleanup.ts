/**
 * The plan of the sketch cleanup command, duplicates included.
 *
 * The projections and constraints to remove follow from the last solve alone
 * (`danglingCleanupPlan`). Merging elements changes what the constraints say
 * together, so it is tried on a copy of the document first: a merge stays in
 * the plan only when the real solver finds the sketch where it was. That solve
 * also says which constraints became superfluous, so one cleanup is enough.
 *
 * It costs nothing on a sketch without duplicates.
 */

import type { DanglingContentPlan, DuplicateElement, PartDoc, SketchData, SketchFeature } from '@/types/cad'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { danglingCleanupPlan, sketchHasElement } from '@/utils/yamlMutations/solveResult'
import { duplicateTurn } from './duplicateEntities'
import { planDuplicates } from './duplicatePlan'
import { probeSketch, resolvedKindsOfSketch, type SketchProbe } from './sketch'
import { laterVariablesAt, variableScopeAt, type SolveResultsByFeature } from './variable'

const findSketch = (doc: PartDoc, id: string) =>
  doc.features?.find((f): f is SketchFeature => f.id === id && f.kind === 'sketch')

function probeOf(doc: PartDoc, sketchId: string, data: SketchData, results: SolveResultsByFeature): SketchProbe | null {
  const features = doc.features ?? []
  const index = features.findIndex(f => f.id === sketchId)
  const feature = findSketch(doc, sketchId)
  if (feature === undefined) return null
  const flagged = new Set(data.projection_unpositioned)
  const variables = variableScopeAt(features, index, results)
  return probeSketch(feature, {
    resolvedKinds: resolvedKindsOfSketch(data.solved),
    derivedMembers: Object.values(data.projection_members ?? {})
      .flatMap(report => report.entities)
      .filter(member => sketchHasElement(feature, member.id)),
    originLocal: data.originLocal ?? [0, 0],
    unpositioned: new Set((feature.constraints ?? [])
      .filter(c => flagged.has(c.id) && typeof c.target === 'string')
      .map(c => (c.target as string).replace(/^\$/, ''))),
    variables,
    laterVariables: laterVariablesAt(features, index, variables),
  })
}

/** Whether every element left is where it was, held at least as well, and every
 *  constraint that worked still does. */
function sameSketch(before: SketchProbe, after: SketchProbe): boolean {
  if (before.fullyConstrained && !after.fullyConstrained) return false
  if ([...after.dropped].some(id => !before.dropped.has(id))) return false
  if ([...after.free].some(id => !before.free.has(id))) return false
  return [...after.entities].every(([id, entity]) => {
    const old = before.entities.get(id)
    return old !== undefined && duplicateTurn(old, entity) === 0
  })
}

interface Merged {
  duplicates: DuplicateElement[]
  probe: SketchProbe
}

/** The merges that leave the sketch as it is. A group that does not is left out
 *  whole, found by halving, so one bad group costs a few solves only. */
function acceptedMerges(
  groups: readonly DuplicateElement[][],
  held: Merged,
  attempt: (duplicates: DuplicateElement[]) => Merged | null,
): Merged {
  const tried = attempt([...held.duplicates, ...groups.flat()])
  if (tried !== null) return tried
  if (groups.length < 2) return held
  const middle = groups.length >> 1
  return acceptedMerges(groups.slice(middle), acceptedMerges(groups.slice(0, middle), held, attempt), attempt)
}

function mergesOf(doc: PartDoc, sketchId: string, data: SketchData, results: SolveResultsByFeature): Merged | null {
  const feature = findSketch(doc, sketchId)
  if (feature === undefined || !data.duplicate_entities?.length) return null
  const before = probeOf(doc, sketchId, data, results)
  if (before === null) return null
  // The document may have moved on since the solve that found the groups.
  const groups = planDuplicates(doc, feature, data.duplicate_entities).filter(group => group.every(pair => {
    const [keep, remove] = [before.entities.get(pair.keep), before.entities.get(pair.remove)]
    return keep !== undefined && remove !== undefined
      && (keep.construction === true) === (remove.construction === true)
      && duplicateTurn(keep, remove) !== null
  }))
  if (groups.length === 0) return null
  const attempt = (duplicates: DuplicateElement[]): Merged | null => {
    const copy = structuredClone(doc)
    applyPortedMutation(copy, {
      type: 'remove_dangling_content',
      features: { [sketchId]: { projections: [], constraints: [], duplicates } },
    })
    const merged = findSketch(copy, sketchId)
    // The reducer leaves a pair alone that it cannot merge.
    const done = duplicates.filter(pair => merged !== undefined && !sketchHasElement(merged, pair.remove))
    if (done.length === 0) return null
    const probe = probeOf(copy, sketchId, data, results)
    return probe !== null && sameSketch(before, probe) ? { duplicates: done, probe } : null
  }
  const merged = acceptedMerges(groups, { duplicates: [], probe: before }, attempt)
  return merged.duplicates.length > 0 ? merged : null
}

/** What the cleanup command would do to one sketch, from its last solve. */
export function sketchCleanupPlan(
  doc: PartDoc,
  sketchId: string,
  solveResults: Readonly<Record<string, SketchData>>,
): DanglingContentPlan {
  const data = solveResults[sketchId]
  const plan = danglingCleanupPlan(data)
  if (data === undefined) return plan
  const merged = mergesOf(doc, sketchId, data, solveResults as SolveResultsByFeature)
  if (merged === null) return plan
  const unused = danglingCleanupPlan({ dropped_constraints: data.dropped_constraints }).constraints
  return {
    projections: plan.projections,
    constraints: [...new Set([...merged.probe.superfluous, ...unused])],
    duplicates: merged.duplicates,
  }
}
