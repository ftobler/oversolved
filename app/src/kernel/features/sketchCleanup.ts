/**
 * What the sketch cleanup command does to one sketch, duplicates included.
 *
 * The projections and constraints to remove follow from the last solve alone
 * (`danglingCleanupPlan`). Merging elements changes what the constraints say
 * together, so the click tries it on a copy of the document and solves that
 * copy. The merge stays in the plan only when the sketch is where it was, and
 * the same solve says which constraints became superfluous, so one cleanup is
 * enough.
 *
 * That is one solve of the sketch, more when a merge is refused, up to
 * `MAX_TRIALS`. The menu must not wait for it: `hasCleanupWork` reads the last
 * solve only, and can therefore offer a merge that the click then refuses. The
 * refusal is remembered, so it is offered once.
 */

import type { DanglingContentPlan, DuplicateElement, PartDoc, SketchData, SketchFeature } from '@/types/cad'
import { resolveVertexRef } from '@/types/vertexRef'
import { partMergeableDuplicates } from '@/persistence/partLoad'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { danglingCleanupPlan, hasDanglingContentInDoc, sketchElementIds } from '@/utils/yamlMutations/solveResult'
import { TOL_TOPOLOGY_MERGE } from '../solverConstants'
import { duplicateTurn, type QuarterTurns, type SolvedEntity } from './duplicateEntities'
import { planDuplicates } from './duplicatePlan'
import { probeSketch, resolvedKindsOfSketch, shownValues, type SketchProbe } from './sketch'
import { laterVariablesAt, variableScopeAt, type SolveResultsByFeature } from './variable'

type SolveResults = Readonly<Record<string, SketchData>>

/** The sentences for a cleanup that found duplicates and removed nothing. */
export const DUPLICATES_KEPT = {
  // Every merge was tried and changed the sketch.
  refused: 'The duplicates were kept, because removing them would change the sketch.',
  // No merge could be tried, for example before the solver is loaded.
  unchecked: 'The duplicates could not be checked, so they were kept.',
}

/** The most solves one click does. */
export const MAX_TRIALS = 3

// Two copies closer than this are the same up to the rounding of the document,
// so merging them cannot pull on anything.
const SAME_PLACE = 2e-6

// The document's grid of 1e-6 on an angle in degrees, as radians.
const ANGLE_ROUNDING = 1e-6 * (Math.PI / 180)

// How much a measured value may change, relative above 1. A merge that moves
// nothing leaves it alone, one that measures something else does not.
const MEASURE_TOL = 1e-3

/** `duplicateTurn` between positions the document stored, which rounds an angle
 *  like a length: on a large radius that is further than the tolerance. */
function storedTurn(a: SolvedEntity, b: SolvedEntity, tolerance: number): QuarterTurns | null {
  const round = a.kind === 'arc' || a.kind === 'ellipse'
  return duplicateTurn(a, b, tolerance + (round ? Math.abs(a.params[2]) * ANGLE_ROUNDING : 0))
}

const findSketch = (doc: PartDoc, id: string) =>
  doc.features?.find((f): f is SketchFeature => f.id === id && f.kind === 'sketch')

/** The sketch as the last solve left it, read from what it stored. */
interface Settled {
  entities: Map<string, SolvedEntity>
  isFree: (id: string) => boolean
  fullyConstrained: boolean
  dropped: Set<string>
  measured: Map<string, number>
}

function settledSketch(feature: SketchFeature, data: SketchData): Settled {
  const kinds = resolvedKindsOfSketch(data.solved)
  const present = sketchElementIds(feature)
  const entities = new Map<string, SolvedEntity>()
  for (const [constraintId, report] of Object.entries(data.projection_members ?? {})) {
    const construction = feature.constraints?.find(c => c.id === constraintId)?.construction === true
    for (const { id, kind, params } of report.entities) {
      if (present.has(id)) entities.set(id, { id, kind, params, construction })
    }
  }
  for (const { id, kind, construction, handles } of feature.entities ?? []) {
    const params = feature.initial?.[id]
    if (params !== undefined) {
      entities.set(id, { id, kind: kinds[id] ?? kind, params, construction: construction === true, handles })
    }
  }
  return {
    entities,
    isFree: id => data.features?.[id] === 'underconstrained',
    fullyConstrained: data.status === 'fully_constrained',
    dropped: new Set((data.dropped_constraints ?? []).map(row => row.id)),
    measured: shownValues(data.constraints ?? {}),
  }
}

// ─── What the last solve found ───

interface Duplicates {
  // One list of merges per group of equal elements.
  groups: DuplicateElement[][]
  settled: Settled
}

interface Findings {
  duplicates: Duplicates | null
  // The click tried them and none could be merged.
  refused: boolean
  // Whether the cleanup has work besides the duplicates.
  otherWork: boolean
}

// One answer per document and solve: both are replaced, never edited, when
// something changes.
const findingsOf = new WeakMap<PartDoc, WeakMap<SketchData, Findings>>()

function findings(doc: PartDoc, feature: SketchFeature, data: SketchData): Findings {
  const known = findingsOf.get(doc)?.get(data)
  if (known !== undefined) return known
  const found: Findings = {
    duplicates: mergeableDuplicates(doc, feature, data),
    refused: false,
    otherWork: hasDanglingContentInDoc(doc, { [feature.id]: danglingCleanupPlan(data) }),
  }
  const bySolve = findingsOf.get(doc) ?? new WeakMap<SketchData, Findings>()
  bySolve.set(data, found)
  findingsOf.set(doc, bySolve)
  return found
}

function mergeableDuplicates(doc: PartDoc, feature: SketchFeature, data: SketchData): Duplicates | null {
  if (!data.duplicate_entities?.length) return null
  const settled = settledSketch(feature, data)
  // The document may have moved on since the solve that found the groups.
  const equal = planDuplicates(doc, feature, data.duplicate_entities).filter(group => group.every(pair => {
    const [keep, remove] = [settled.entities.get(pair.keep), settled.entities.get(pair.remove)]
    return keep !== undefined && remove !== undefined && keep.construction === remove.construction
      && storedTurn(keep, remove, TOL_TOPOLOGY_MERGE) !== null
  }))
  if (equal.length === 0) return null
  const answers = partMergeableDuplicates(JSON.stringify(doc), feature.id, equal.flat()) ?? []
  let next = 0
  const groups = equal.map(group => group.filter(() => answers[next++])).filter(group => group.length > 0)
  return groups.length > 0 ? { groups, settled } : null
}

/** Whether the cleanup command is offered for a sketch. Does not solve. */
export function hasCleanupWork(doc: PartDoc, sketchId: string, solveResults: SolveResults): boolean {
  const [feature, data] = [findSketch(doc, sketchId), solveResults[sketchId]]
  if (feature === undefined || data === undefined) return false
  const found = findings(doc, feature, data)
  return found.otherWork || (found.duplicates !== null && !found.refused)
}

// ─── Trying the merge ───

interface Trial {
  feature: SketchFeature
  probe: SketchProbe
}

function tryMerge(
  doc: PartDoc, sketchId: string, duplicates: DuplicateElement[], solveResults: SolveResults,
): Trial | null {
  // The reducer writes into the features only.
  const copy: PartDoc = { ...doc, features: structuredClone(doc.features) }
  applyPortedMutation(copy, {
    type: 'remove_dangling_content',
    features: { [sketchId]: { projections: [], constraints: [], duplicates } },
  })
  const feature = findSketch(copy, sketchId)
  if (feature === undefined) return null
  const data = solveResults[sketchId]
  const present = sketchElementIds(feature)
  const flagged = new Set(data.projection_unpositioned)
  const features = copy.features ?? []
  const index = features.indexOf(feature)
  const variables = variableScopeAt(features, index, solveResults as SolveResultsByFeature)
  const probe = probeSketch(feature, {
    resolvedKinds: resolvedKindsOfSketch(data.solved),
    derivedMembers: Object.values(data.projection_members ?? {})
      .flatMap(report => report.entities)
      .filter(member => present.has(member.id)),
    originLocal: data.originLocal ?? [0, 0],
    unpositioned: new Set((feature.constraints ?? [])
      .filter(c => flagged.has(c.id) && typeof c.target === 'string')
      .map(c => (c.target as string).replace(/^\$/, ''))),
    variables,
    laterVariables: laterVariablesAt(features, index, variables),
  })
  return probe === null ? null : { feature, probe }
}

/** The elements each constraint names, by constraint id. */
function namedElements(feature: SketchFeature, known: ReadonlySet<string>): Map<string, string[]> {
  const named = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(named)
    const at = resolveVertexRef(known, value)
    return at === null ? [] : [at.entity]
  }
  return new Map((feature.constraints ?? []).map(c => [c.id, Object.values(c).flatMap(named)]))
}

/** The elements a merge did something to: moved, freed, or named by a
 *  constraint that no longer works or measures something else. Null when the
 *  sketch is as it was. An empty set is a change no element explains. */
function changedElements(before: Settled, { feature, probe }: Trial): Set<string> | null {
  const changed = new Set<string>()
  for (const [id, entity] of probe.entities) {
    const old = before.entities.get(id)
    const moved = probe.satisfied && (old === undefined || storedTurn(old, entity, TOL_TOPOLOGY_MERGE) !== 0)
    if (moved || (probe.free.has(id) && !before.isFree(id))) changed.add(id)
  }
  const broken = [...probe.culprits, ...[...probe.dropped].filter(id => !before.dropped.has(id))]
  for (const { id, driven } of feature.constraints ?? []) {
    const shown = before.measured.get(id)
    if (driven !== true || shown === undefined) continue
    const now = probe.measured.get(id)
    const allowed = MEASURE_TOL * Math.max(1, Math.abs(shown))
    if (now === undefined || Math.abs(now - shown) > allowed) broken.push(id)
  }
  if (broken.length > 0) {
    const named = namedElements(feature, sketchElementIds(feature))
    broken.flatMap(id => named.get(id) ?? []).forEach(id => changed.add(id))
  }
  const worse = !probe.satisfied || (before.fullyConstrained && !probe.fullyConstrained)
  return changed.size > 0 || broken.length > 0 || worse ? changed : null
}

/** The elements `from` is tied to through constraints, itself included. */
function tiedElements(feature: SketchFeature, from: ReadonlySet<string>, steps: number): Set<string> {
  const rowsOf = new Map<string, string[][]>()
  for (const row of namedElements(feature, sketchElementIds(feature)).values()) {
    for (const id of row) {
      const held = rowsOf.get(id)
      if (held === undefined) rowsOf.set(id, [row])
      else held.push(row)
    }
  }
  const reached = new Set(from)
  const walked = new Set<string[]>()
  let edge = [...from]
  for (let step = 0; step < steps && edge.length > 0; step++) {
    const next: string[] = []
    for (const row of edge.flatMap(id => rowsOf.get(id) ?? [])) {
      if (walked.has(row)) continue
      walked.add(row)
      for (const id of row) {
        if (reached.has(id)) continue
        reached.add(id)
        next.push(id)
      }
    }
    edge = next
  }
  return reached
}

/** The merges to leave out after a trial changed something. Copies that lie a
 *  hair apart are the likely cause, wherever the change shows; after them the
 *  merges right beside it. With `all` every merge that is tied to it goes. */
function suspects(
  groups: readonly DuplicateElement[][], before: Settled, trial: Trial, changed: Set<string>, all: boolean,
): readonly DuplicateElement[][] {
  const among = (elements: ReadonlySet<string>) => groups.filter(group => elements.has(group[0].keep))
  const tied = among(tiedElements(trial.feature, changed, Infinity))
  if (all) return tied.length > 0 ? tied : groups
  const apart = tied.filter(group => group.some(({ keep, remove }) =>
    storedTurn(before.entities.get(keep)!, before.entities.get(remove)!, SAME_PLACE) === null))
  if (apart.length > 0) return apart
  const beside = among(tiedElements(trial.feature, changed, 1))
  return beside.length > 0 ? beside : tied.length > 0 ? tied : groups
}

/** The merges that leave the sketch as it is, with the solve that proved it, or
 *  why there are none. Not always all of them: finding out more would cost more
 *  solves. */
function provenMerges(
  doc: PartDoc, sketchId: string, { groups, settled }: Duplicates, solveResults: SolveResults,
): { duplicates: DuplicateElement[]; probe: SketchProbe } | keyof typeof DUPLICATES_KEPT {
  let left: readonly DuplicateElement[][] = groups
  for (let trials = 1; trials <= MAX_TRIALS && left.length > 0; trials++) {
    const duplicates = left.flat()
    const trial = tryMerge(doc, sketchId, duplicates, solveResults)
    if (trial === null) return 'unchecked'
    const changed = changedElements(settled, trial)
    if (changed === null) return { duplicates, probe: trial.probe }
    const out = new Set(suspects(left, settled, trial, changed, trials === MAX_TRIALS - 1))
    left = left.filter(group => !out.has(group))
  }
  return 'refused'
}

/** The cleanup of one sketch. `keptDuplicates` says why none of its duplicates
 *  could be merged, null when some were or there are none. Solves the sketch when it has duplicates. */
export function planSketchCleanup(
  doc: PartDoc, sketchId: string, solveResults: SolveResults,
): { plan: DanglingContentPlan; keptDuplicates: keyof typeof DUPLICATES_KEPT | null } {
  const [feature, data] = [findSketch(doc, sketchId), solveResults[sketchId]]
  const plan = danglingCleanupPlan(data)
  if (feature === undefined || data === undefined) return { plan, keptDuplicates: null }
  const found = findings(doc, feature, data)
  if (found.duplicates === null) return { plan, keptDuplicates: null }
  const merged = found.refused ? 'refused' : provenMerges(doc, sketchId, found.duplicates, solveResults)
  if (typeof merged === 'string') {
    // Only a refusal is an answer. What could not be tried is offered again.
    found.refused = merged === 'refused'
    return { plan, keptDuplicates: merged }
  }
  const unused = danglingCleanupPlan({ dropped_constraints: data.dropped_constraints }).constraints
  return {
    plan: {
      projections: plan.projections,
      constraints: [...new Set([...merged.probe.superfluous, ...unused])],
      duplicates: merged.duplicates,
    },
    keptDuplicates: null,
  }
}
