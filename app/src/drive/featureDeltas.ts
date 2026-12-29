// The per-feature volume/bbox delta in a run reply. A total volume answers
// "what does the part weigh", not "what did this additive step contribute";
// the checkpoint measures the kernel already holds answer the second question
// without a second build. A failed or partial feature has no row: its
// checkpoint may hold half-applied geometry, so any delta printed for it would
// be a number the solver never stood behind. A feature that built but warned
// does get a row, carrying the kernel's `warning`, so the volume of a partial
// tool list is readable without a second `measure` call.
//
// A chained call must not repeat the whole history: an untouched plane or
// sketch did not change because a later call added one feature. The reply
// keeps a row when the feature's checkpoint differs from the input document's
// solve, or when the steps touched it: a solid feature (so an edit that
// happens to leave the same volume still shows its zero contribution), the
// sketch or plane the step touched or authored (so its remaining dof or verdict
// reads back without a second call), or a touched feature that built with a
// warning (so its warning text stays on the row). `mode: 'all'` is the
// inspection opt-in that restores the whole history.

import type { PartDoc } from '@/types/cad'
import type { FeatureMeasure, FeatureMeasurePart } from '@/kernel/solveLocally'
import { isBuiltOutcome, type FeatureOutcome, type ProjectionErrorReport } from '@/drive/featureOutcome'
import { parseSketchTarget } from '@/drive/mutationValues'

export interface FeatureDelta {
  id: string
  kind: string
  status: string
  // The kernel's own note when the feature built but fell back or skipped
  // something, e.g. "circular pattern 1 has 5 instances, the boolean uses 4".
  warning?: string
  // Cumulative volume and bbox of ALL the live bodies after this feature, not
  // the volume of the body it touched (ppp0105 read it as one body's).
  volume: number
  bbox: number[] | null
  // Change from the previous checkpoint. The first body starts from zero, so
  // its bbox delta is its bbox; a zero baseline is the honest "from nothing".
  volumeDelta: number
  bboxDelta: number[] | null
  // A hole's drill side as the kernel resolved it (FeatureOutcome.direction).
  direction?: 'normal' | 'reverse'
  // A sketch's remaining degrees of freedom, so an author sees the count shrink
  // as constraints land without a separate measure. Only a sketch result has it.
  dof?: number
  // A sketch's at-extreme constraint ids (its warning names them by kind and
  // free entities; this list is what a machine acts on).
  extreme?: string[]
  // A sketch's unresolved projections, split into the rows that kept their last
  // position and the rows that never had one.
  projectionErrors?: ProjectionErrorReport
  // A body this feature changed and that body's own volume after it. The name
  // is the feature's own reported body when that one changed, otherwise the
  // one body whose measure moved; a rigid transform or mirror still names its
  // body though the volume comparison cannot see it. When several changed and
  // the reported body is not one of them, this stays off and the row carries
  // changedBodyCount, so a disjoint array does not single out its source.
  body?: string
  bodyVolume?: number
  // A sheet summary when this feature is a sheet kind or the transaction
  // recognized the body it changed (spine, "MCP surface"). The body names which
  // tracked body it belongs to.
  sheet?: { bends: number; flat_bbox: [[number, number], [number, number]]; area: number }
  // How many live bodies changed, set only when more than one did. Not the
  // model's live-body count, which `run` reports as the summary's `bodies`.
  changedBodyCount?: number
}

export interface FeatureDeltaOptions {
  // The input document's solve, when it could be measured. A feature whose
  // checkpoint matches it was not changed by this run.
  baseline?: readonly FeatureMeasure[] | null
  // Feature ids the steps created or named. Solid-producing entries and the
  // touched sketch or plane get a row even when their measure did not move, so
  // a no-op edit is visible and a sketch's dof reads back.
  touched?: ReadonlySet<string>
  // 'all' lists every built feature (the inspection opt-in); 'changed' keeps
  // only what this run changed or touched. Omitting the whole options object
  // keeps the historical all-rows behaviour; runHeadless always states one.
  mode?: 'changed' | 'all'
}

const ZERO_BBOX = [0, 0, 0, 0, 0, 0]

// A feature that only authors reference geometry. Everything else puts a body
// in the checkpoint or changes one, and a touched one is worth reporting.
const NON_SOLID_KINDS: ReadonlySet<string> = new Set<string>(['origin', 'sketch', 'plane', 'variable', 'helix', 'surface_mark'])

// The non-solid kinds a touched row answers for: a sketch carries its
// remaining dof and a plane its solve verdict, so a step that touched one
// reads back even with no measure change. An unwarned touched variable, origin
// or helix carries nothing this row has a field for, so the zero rule drops
// it; a warned one is still admitted by the warning rule in the loop.
const REFERENCE_KINDS: ReadonlySet<string> = new Set<string>(['sketch', 'plane'])

export function isSolidProducingKind(kind: string): boolean {
  return !NON_SOLID_KINDS.has(kind)
}

function subtractBbox(after: number[] | null, before: number[] | null): number[] | null {
  if (after === null) return null
  const from = before ?? ZERO_BBOX
  return after.map((value, index) => value - from[index])
}

function closeNumber(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}

function sameMeasure(after: FeatureMeasure, before: FeatureMeasure): boolean {
  if (!closeNumber(after.volume, before.volume)) return false
  if (after.bbox === null || before.bbox === null) return after.bbox === before.bbox
  return after.bbox.every((value, index) => closeNumber(value, before.bbox![index]))
}

// True when the body's own measure moved: volume within the close rule, the
// face and edge counts exactly. Counting topology as well is what sees a
// fillet whose additive and subtractive material cancel.
function partChanged(after: FeatureMeasurePart, before: FeatureMeasurePart): boolean {
  return !closeNumber(after.volume, before.volume)
    || after.faces !== before.faces
    || after.edges !== before.edges
}

// Live bodies whose own measure moved, a new id counting as changed. A body the
// feature removed is not live and is not counted: the row describes what the
// checkpoint still holds.
function changedPartIds(
  parts: Record<string, FeatureMeasurePart>,
  previousParts: Record<string, FeatureMeasurePart>,
): string[] {
  const changed: string[] = []
  for (const [id, measure] of Object.entries(parts)) {
    const before = previousParts[id]
    if (before === undefined || partChanged(measure, before)) changed.push(id)
  }
  return changed
}

// The body fields a row can carry, chosen from the measured change rather than
// from the kernel's identity anchor. `body_id` stays a feature's stable anchor
// (a disjoint array deliberately keeps the source's id), so it only names the
// row when that body itself changed.
function sheetSummary(
  measure: FeatureMeasure,
  partId: string | undefined,
): { body: string; sheet: NonNullable<FeatureMeasurePart['sheet']> } | null {
  const parts = measure.parts
  // The row's own body is the only one it may claim: falling back to the sole
  // tracked body would put a sheet delta on a feature that edited a different,
  // untracked body.
  if (parts === undefined || partId === undefined) return null
  const part = parts[partId]
  return part?.sheet === undefined
    ? null
    : { body: partId, sheet: part.sheet as NonNullable<FeatureMeasurePart['sheet']> }
}

function partFields(
  kind: string,
  partId: string | undefined,
  parts: Record<string, FeatureMeasurePart> | undefined,
  changed: readonly string[],
): Pick<FeatureDelta, 'body' | 'bodyVolume' | 'changedBodyCount'> {
  if (parts === undefined) return {}
  const count = changed.length > 1 ? { changedBodyCount: changed.length } : {}
  if (partId !== undefined && changed.includes(partId)) {
    const measure = parts[partId]
    if (measure !== undefined) return { body: partId, bodyVolume: measure.volume, ...count }
  }
  if (changed.length === 1) {
    const only = changed[0]
    const measure = parts[only]
    if (measure !== undefined) return { body: only, bodyVolume: measure.volume }
  }
  if (changed.length > 1) return count
  // A rigid move replaces a body's shape or placement without necessarily
  // changing its volume, so the comparison above cannot see it. This exception
  // is what keeps a transform or mirror described.
  if ((kind === 'transform' || kind === 'mirror') && partId !== undefined) {
    const measure = parts[partId]
    if (measure !== undefined) return { body: partId, bodyVolume: measure.volume }
  }
  return {}
}

/**
 * Zip the checkpoint measures with the document's feature order and the solve
 * verdicts. Only a feature the kernel built gets a row; a problem feature's
 * checkpoint is still the baseline for the next built one, so later deltas
 * describe the real geometry rather than pretending the failure left nothing
 * behind. A warning is carried on the row it belongs to, not used to drop it.
 */
export function featureDeltaRows(
  doc: PartDoc,
  measures: readonly FeatureMeasure[],
  outcomes: Record<string, FeatureOutcome>,
  opts: FeatureDeltaOptions = {},
): FeatureDelta[] {
  const byId = new Map(measures.map(measure => [measure.id, measure]))
  const baseline = opts.baseline === undefined || opts.baseline === null
    ? null
    : new Map(opts.baseline.map(measure => [measure.id, measure]))
  const mode = opts.mode ?? 'all'
  const touched = opts.touched ?? new Set<string>()
  const rows: FeatureDelta[] = []
  let previousVolume = 0
  let previousBbox: number[] | null = null
  // The previous checkpoint's body map moves with the volume and bbox above,
  // including past a failed feature: its half-applied bodies are the baseline
  // the next clean row is measured from.
  let previousParts: Record<string, FeatureMeasurePart> = {}
  for (const feature of doc.features ?? []) {
    const id = typeof feature.id === 'string' ? feature.id : ''
    if (id === '') continue
    const measure = byId.get(id)
    if (measure === undefined) continue
    const outcome = outcomes[id]
    const built = outcome !== undefined && isBuiltOutcome(outcome)
    if (built) {
      const kind = typeof feature.kind === 'string' ? feature.kind : 'unknown'
      const volumeDelta = measure.volume - previousVolume
      const bboxDelta = subtractBbox(measure.bbox, previousBbox)
      // A reference feature the steps touched is worth a row even though it has
      // no volume: an author who just projected an edge into a sketch, or moved
      // a plane, reads its remaining dof or verdict without a second call. A
      // warned touched feature of any other kind keeps the row it always had,
      // and a solid keeps its own touched rule inside includeRow.
      const referenceTouched = touched.has(id) && REFERENCE_KINDS.has(kind)
      const warnedTouched = outcome.warning !== undefined && touched.has(id)
      if (mode === 'all' || referenceTouched || warnedTouched
        || includeRow(id, kind, measure, volumeDelta, bboxDelta)) {
        const solid = isSolidProducingKind(kind)
        const partId = solid ? outcome.bodyId : undefined
        const changed = solid && measure.parts !== undefined
          ? changedPartIds(measure.parts, previousParts)
          : []
        // Any row whose own body carries a sheet gets the summary, including a
        // downstream row a later upstream change re-recognized without this run
        // touching it; the row's body is still the tracked one.
        const sheet = solid ? sheetSummary(measure, partId) : null
        rows.push({
          id,
          kind,
          status: outcome.status,
          volume: measure.volume,
          bbox: measure.bbox,
          volumeDelta,
          bboxDelta,
          ...(outcome.warning !== undefined && { warning: outcome.warning }),
          ...(outcome.direction !== undefined && { direction: outcome.direction }),
          ...(outcome.dof !== undefined && { dof: outcome.dof }),
          ...(outcome.extreme !== undefined && { extreme: outcome.extreme }),
          ...(outcome.projectionErrors !== undefined && { projectionErrors: outcome.projectionErrors }),
          ...(solid ? partFields(kind, partId, measure.parts, changed) : {}),
          ...(sheet !== null && { body: sheet.body, sheet: sheet.sheet }),
        })
      }
    }
    previousVolume = measure.volume
    previousBbox = measure.bbox
    // A checkpoint that carries no body map leaves the last known one in place
    // rather than making the next row treat every live body as new.
    previousParts = measure.parts ?? previousParts
  }
  return rows

  // A missing baseline means the run could not measure the input document, so
  // it cannot call anything unchanged; showing every built row is the honest
  // fallback. Otherwise a feature is included when its checkpoint moved, when
  // it was added (no baseline row), or when the steps touched a solid feature.
  // An untouched reference feature (sketch, plane) whose own delta is zero is
  // left out: its cumulative checkpoint moves with every upstream edit, so a
  // variable edit listed each downstream sketch as a zero row (bearing notes).
  // A touched one is admitted above; a newly added one keeps its row here.
  function includeRow(
    id: string,
    kind: string,
    measure: FeatureMeasure,
    volumeDelta: number,
    bboxDelta: number[] | null,
  ): boolean {
    if (baseline === null) return true
    const before = baseline.get(id)
    if (before === undefined) return true
    if (!isSolidProducingKind(kind) && closeNumber(volumeDelta, 0)
      && (bboxDelta === null || bboxDelta.every(value => closeNumber(value, 0)))) return false
    if (!sameMeasure(measure, before)) return true
    return touched.has(id) && isSolidProducingKind(kind)
  }
}

/** The feature ids the steps authored or created: a mutation's `featureId`, a
 *  copy-mode pattern's `targetFeatureId` (its source sketch is read-only), the
 *  sketch a delete or construction toggle names in its wire refs, and every id
 *  a handler reports it created. */
export function touchedFeatureIds(steps: readonly unknown[], outcomeSteps: readonly unknown[]): Set<string> {
  const ids = new Set<string>()
  for (const step of steps) {
    if (typeof step !== 'object' || step === null) continue
    const mutation = (step as { mutation?: unknown }).mutation
    if (typeof mutation !== 'object' || mutation === null) continue
    const type = (mutation as { type?: unknown }).type
    const featureId = (mutation as { featureId?: unknown }).featureId
    // A copy-mode pattern writes into targetFeatureId; featureId then names the
    // read-only source sketch. Any other mutation carrying the key still names
    // its own featureId.
    const writeTarget = type === 'pattern_entities'
      ? (mutation as { targetFeatureId?: unknown }).targetFeatureId
      : undefined
    const authored = typeof writeTarget === 'string' && writeTarget.length > 0 ? writeTarget : featureId
    if (typeof authored === 'string' && authored.length > 0) ids.add(authored)
    // A delete or construction toggle has no featureId: its targets name the
    // sketch in each wire ref.
    if (type === 'delete' || type === 'toggle_construction') {
      const targets = (mutation as { targets?: unknown }).targets
      if (Array.isArray(targets)) {
        for (const target of targets) {
          const parsed = parseSketchTarget(target)
          if (parsed !== null) ids.add(parsed.featureId)
        }
      }
    }
  }
  for (const outcome of outcomeSteps) {
    if (typeof outcome !== 'object' || outcome === null) continue
    const created = (outcome as { createdIds?: unknown }).createdIds
    if (!Array.isArray(created)) continue
    for (const id of created) if (typeof id === 'string' && id.length > 0) ids.add(id)
  }
  return ids
}
