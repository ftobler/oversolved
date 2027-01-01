// The headless operations the non-browser drivers share: build a document by
// running a script through one DocSession, measure it and export it. The node
// CLI and the MCP server call these, so the two external surfaces cannot
// drift; the caller bootstraps the kernel first (setOccLoader, then the sketch
// module as a loader via setSketchSolverLoader) and owns the file paths, which
// is the only place the two differ.
//
// Each call here is a fresh part and therefore a fresh session. That is the
// same one-session-per-operation shape the CLI has always had (one process per
// invocation); a driver that keeps the process alive (MCP) must serialize its
// calls, which its stdio loop does by construction.

import type { PartDoc, PartResult, AssemblyDoc, Transform3D } from '@/types/cad'
import type { BoundDoc } from '@/drive/boundDoc'
import { isAssemblyDoc } from '@/drive/boundDoc'
import { flattenExportLeaves } from '@/utils/assemblyExport'
import type { SolveSchedulerState } from '@/session/SolveScheduler'
import { exportLocallyInspect, exportFlatDxfLocally, exportFlatStepLocally, solveLocally, buildAndMeasureLocally, measurePicksLocally, measureSolveFeatures, measureAssemblyLocally, measureAssemblyPicksLocally, exportAssemblyLocally, type FeatureMeasure, type LocalExportOptions, type LocalFlatExportOptions, type LocalPickMeasure } from '@/kernel/solveLocally'
import { MM_PER_LENGTH_UNIT, lengthUnitOf } from '@/utils/lengthUnit'
import { KernelFault } from '@/kernel/errors'
import { NEVER_ABORT } from '@/kernel/builder'
import { nextMacrotask } from '@/kernel/nextMacrotask'
import { compareFlatMeasures, compareMeasures, scaledMeasures, type FlatCompareValue, type MeasureRow } from '@/kernel/occ/measureTolerance'
import type { MeasureRecord } from '@/kernel/occ/measure'
import type { TranslationReference } from '@/translations/corpus'
import { selectByPredicate, validateSelector, type SelectResult } from '@/kernel/select'
import { BUILTIN_FEATURE_DEFAULTS } from '@/utils/builtins'
import { CURRENT_DOC_VERSION } from '@/persistence/docSchema'
import { createHeadlessPart, type HeadlessCheckpoint, type HeadlessPart } from '@/drive/headlessPart'
import { resolveHeadlessDerivedSources } from '@/drive/headlessDerive'
import type { RebuildValidation } from '@/kernel/builderTypes'
import { featureProblems, featureNotes, readSolveOutcomes, blocksExport, MISSING_VERDICT_STATUS, type FeatureNote, type FeatureProblem } from '@/drive/featureOutcome'
import { featureDeltaRows, touchedFeatureIds, type FeatureDelta } from '@/drive/featureDeltas'
import { featureFrames, frameConflicts, type FeatureFrameMap } from '@/drive/featureFrames'
import { featureCurves, type FeatureCurveMap } from '@/drive/featureCurves'
import { sheetMeasureRows } from '@/kernel/sheet/sheetState'
import { partSolvePayload } from '@/drive/solveWriteBack'
import { hasSheetMetal, isEndedSheetMetal } from '@/utils/sheetMetalPart'
import { docHashOf } from '@/drive/docHash'
import { assemblyHandleOf } from '@/drive/docHandleStore'
import type { AssemblyJournal, CommandJournal } from '@/drive/journal'
import type { ScriptRunOutcome, ScriptStep } from '@/drive/scriptRunner'
import { createHeadlessAssembly, type AssemblyScriptStep, type InjectedBundle } from '@/drive/headlessAssembly'
import { partInstances } from '@/utils/assemblyMutations'
import { assemblySelectionResolved } from '@/utils/assemblyMeasurements'
import { planLeafPicks, type CompositeLeafIdentity } from '@/utils/assemblyLeafPicks'
import { buildEntityMateRefs, buildEntityRevealRefs, toEntityFacts } from '@/utils/assemblyBodies'
import { buildAnchorTable } from '@/utils/anchorGizmos'
import { solvedAnchors } from '@/kernel/anchorPose'
import type { AssemblyBuildResponse, AssemblySolveStatus } from '@/kernel/solveAssembly'
import {
  instancePoses,
  mateFrames,
  mateProblems,
  partProblems,
  solveFailed,
  summarizeAssembly,
  type AssemblyPartProblem,
  type InstancePose,
  type MateFrame,
  type MateProblem,
} from '@/drive/assemblyOutcome'
import { createHeadlessDrawing, memoryProjectionCache, type DrawingExportResult, type DrawingMeasureResult, type DrawingRunResult, type DrawingScriptStep } from '@/drive/headlessDrawing'
import type { DrawingAnchorPredicate } from '@/drawing/engine'
import type { Anchor } from '@/types/generated/drawing'
import type { DrawingDoc } from '@/types/generated/drawing'
import type { ProjectionCache, ProjectionProjector } from '@/drawing/projectionHost'

// The app seeds a fresh document with the builtin features (useDocumentState);
// the headless drivers mirror that so commands that toggle plane/sketch
// visibility operate on the same document shape the browser does.
export function seedBuiltins(doc: PartDoc): PartDoc {
  if (!Array.isArray(doc.features) || doc.features.length === 0) {
    doc.features = BUILTIN_FEATURE_DEFAULTS.map(f => ({ ...f }))
  }
  return doc
}

/**
 * The empty document a headless driver starts from. It is stamped with the
 * loader's ladder version: the drive writes current documents, and a stamp
 * of 1 sent every reply back through the migration ladder on reload, which
 * rewrote the `$sk1` sketch refs to `@sk1` and moved a YAML round-tripped
 * docHash (din_clip F5, ANC101 F1).
 */
export function emptyDriveDoc(): PartDoc {
  return seedBuiltins({ version: CURRENT_DOC_VERSION, kind: 'part', features: [] })
}

export interface HeadlessRunOptions {
  doc: PartDoc
  steps: readonly ScriptStep[]
  // The solve cache key; stable per document so incremental rebuilds apply.
  docId?: string
  // The solve file map for docs with import_step (file_id -> STEP bytes), and
  // the ids an import_dxf `file` step may name (file id -> DXF text).
  files?: ReadonlyMap<string, Uint8Array>
  // Bound derive source docs by doc_id (the drive's `sources` binding).
  sources?: ReadonlyMap<string, PartDoc>
  // When given, every session mutation is journaled into it.
  journal?: CommandJournal
  // 'all' restores the whole feature history in featureDeltas; the default
  // reports only what this call changed. The inspection opt-in.
  featureDeltas?: 'all'
  // 'all' restores every resolved frame in `frames`; the default reports only
  // the sketches and planes this call touched or moved.
  frames?: 'all'
  // Forwards the state each settled step left behind; the kernel worker uses it
  // to report a stalled solve without losing the accepted prefix.
  onStepSettled?: (checkpoint: HeadlessCheckpoint) => void
  // Ask every solve for its incremental validation comparison; off by default.
  validate?: boolean
}

export interface HeadlessRunResult {
  ok: boolean
  // Whether a settle ran for the document this reply describes: set when the
  // solve starts, reset per run. A script that lands no mutation still settles
  // the input document, so its existing warnings reach `features`; false means
  // no solve was attempted at all (a script whose steps never edit anything).
  solved: boolean
  outcome: ScriptRunOutcome
  doc: PartDoc | null
  docHash: string | null
  solve: SolveSchedulerState
  // The live body ids of the last settle; null when no settle ran or the last
  // one left no response (a faulted kernel), in which case the reply falls back
  // to the document's part_style keys only when no step stopped the script.
  bodies: readonly string[] | null
  // The features the solve did not finish cleanly, in feature log order. This
  // is always present: an empty list is the clean-build answer, and a run that
  // never settled has no verdicts to report, so it is empty there too.
  features: FeatureProblem[]
  // The informational notes of the final solve: a built feature's own text
  // (the tangent chain a blend ran along, a warning a later feature resolved)
  // plus a same-query frame conflict the drive derived. Never a problem and
  // never a delta exclusion; always present, empty for a clean build.
  notes: FeatureNote[]
  // Volume and bbox for the features this run changed or touched, with the
  // change from the previous checkpoint. Null when the final solve exposed no
  // measurable checkpoints (no kernel); a failed or partial feature has no row,
  // but its checkpoint still sets the baseline for the next built one.
  featureDeltas: FeatureDelta[] | null
  // The resolved {origin, x_axis, y_axis, normal} of the sketch and add_plane
  // features this reply needs: the ones this call touched or moved, or every
  // one under `frames: 'all'`. Null when no solve ran; a feature whose solve
  // threw or that was suppressed has no frame.
  frames: FeatureFrameMap | null
  // The placement of every helix the final solve resolved, keyed by feature id;
  // the whole map, not filtered to what this call touched, because the sweep
  // that reads it is a later call. Null when no solve ran.
  curves: FeatureCurveMap | null
  // The incremental validation verdict of the final solve when `validate` was
  // requested; null otherwise or when no solve ran.
  validation: RebuildValidation | null
  // The live part, for a caller that wants the session (the CLI records a
  // repro from its journal; most callers only read the fields above).
  part: HeadlessPart
}

/**
 * Run a script through one headless session and report the end state. An empty
 * script still solves the starting document, so it is the "inspect this
 * document" call.
 */
export async function runHeadless(opts: HeadlessRunOptions): Promise<HeadlessRunResult> {
  // The delta and frame filters compare the final solve against the document
  // the run started on. Measuring it through the same kernel keeps the
  // comparison real (a raw, un-baked doc measures its authored features, not its
  // stale `initial`); the solve is the one the first step's build restores from,
  // so a chain by docHash is not a second full build. Only when both opt-ins ask
  // for everything is there nothing to compare against: one 'all' must not
  // silently switch the other filter off.
  let baseline: BaselineSolve | null = null
  let baselineFault: string | null = null
  if (!(opts.featureDeltas === 'all' && opts.frames === 'all')) {
    try {
      baseline = await measureBaselineFeatures(opts)
    } catch (e) {
      // A trap is not a baseline that failed to measure. solveLocally has
      // already replaced the module, so the script below can still run, but the
      // reply must carry the fault: a run that hides it answered ok:true and
      // left the caller to meet the dead kernel on its next call.
      if (!(e instanceof KernelFault)) throw e
      baselineFault = e.message
    }
  }
  // Hand the event loop a turn after the baseline phase before the script runs.
  await nextMacrotask()
  const part = createHeadlessPart({
    doc: opts.doc,
    docId: opts.docId,
    files: opts.files,
    ...(opts.sources !== undefined && { sources: opts.sources }),
    journal: opts.journal,
    ...(opts.onStepSettled && { onStepSettled: opts.onStepSettled }),
    ...(opts.validate === true && { validate: true }),
  })
  let outcome: ScriptRunOutcome
  let runFault: string | null = null
  try {
    outcome = await part.run(opts.steps)
  } catch (e) {
    // A trap that escaped the step loop (a step's own settle, the final flush)
    // is the run's verdict too. The scheduler usually records it first; this
    // catch keeps the reply structured instead of rejecting the call.
    if (!(e instanceof KernelFault)) throw e
    runFault = e.message
    outcome = { ok: false, steps: [] }
  }
  // The run's final flush is one build; give the host a turn before replies read
  // the kernel and take per-feature measures.
  await nextMacrotask()
  // A script that lands no mutation requests no solve, yet a caller whose step
  // was just refused needs the document's verdict most: the refusal is often
  // why an underconstrained sketch still has free DOF. Settle the input
  // document so `features` lists its warning rows instead of reading as a clean
  // build beside `solved: false`. The explicit request is what keeps this from
  // being the deferred scheduler's job: flush alone never forces a solve.
  if (!part.solveAttempted() && outcome.steps.some(step => !step.ok)) {
    part.session.refreshSolve()
    await part.idle()
  }
  const solved = part.solveAttempted()
  const doc = part.getDoc()
  const schedulerState = part.solve.state()
  let measures: Awaited<ReturnType<HeadlessPart['featureMeasures']>> = null
  let measureFault: string | null = null
  if (part.bodyIds() !== null) {
    try {
      measures = await part.featureMeasures()
    } catch (e) {
      // The solve itself succeeded, but measuring its checkpoints reads the same
      // kernel. A trap there is the same failed-kernel answer, not an internal
      // error that loses the rest of the reply.
      if (!(e instanceof KernelFault)) throw e
      measureFault = e.message
    }
  }
  const features = doc !== null && solved ? featureProblems(doc, part.solveOutcomes()) : []
  // The conflict check reads the FULL frames map, before the reply's
  // changed-only filter drops entries: the two sketches need not be touched by
  // this call to be inconsistent.
  const allFrames = part.featureFrames()
  const settleNote = part.settleNote()
  // A step caveat joins the reply's own notes, so a caller reading the top-level
  // list sees a delete that left dependent projections behind without scanning
  // the steps. Steps without an id cannot be sorted into the feature order and
  // stay on the step outcome.
  const stepNotes = outcome.steps.flatMap((step): FeatureNote[] =>
    step.note !== undefined && step.noteIds !== undefined && step.noteIds.length > 0
      ? [{ ids: [...step.noteIds], text: step.note }]
      : [])
  const notes = doc !== null && solved
    ? featureNotes(doc, part.solveOutcomes(), [
        ...(settleNote === null ? [] : [settleNote]),
        ...part.removalNotes(),
        ...stepNotes,
        ...(allFrames === null ? [] : frameConflicts(doc, allFrames)),
      ])
    : []
  // A missing verdict means the settle did not answer for a feature at all;
  // that is a failed run, unlike a feature that answered `exception` (data the
  // caller reads from `features`). Without this the wedged-kernel reply was
  // ok:true with an empty result. Only a settle that ran can have missing
  // verdicts: a script that never edited anything may leave `solved` false and
  // then has no verdicts to miss.
  const missingVerdict = features.some(problem => problem.status === MISSING_VERDICT_STATUS)
  // One fault per reply, from the innermost source: a measuring trap describes
  // the reply's own deltas, the scheduler holds the settle's, and the last two
  // are faults the scheduler never saw (a baseline solve, a step's settle).
  const lastError = measureFault ?? schedulerState.lastError ?? runFault ?? baselineFault
  return {
    ok: outcome.ok && lastError === null && !missingVerdict,
    solved,
    outcome,
    doc,
    docHash: doc ? part.session.docHash() ?? docHashOf(doc) : null,
    solve: lastError === null ? schedulerState : { ...schedulerState, lastError },
    bodies: part.bodyIds(),
    features,
    notes,
    featureDeltas: doc !== null && measures !== null
      ? featureDeltaRows(doc, measures, part.solveOutcomes(), {
          baseline: baseline?.measures ?? null,
          touched: touchedFeatureIds(opts.steps, outcome.steps),
          mode: opts.featureDeltas === 'all' ? 'all' : 'changed',
        })
      : null,
    frames: part.featureFrames({
      baseline: baseline?.frames ?? null,
      touched: touchedFeatureIds(opts.steps, outcome.steps),
      mode: opts.frames === 'all' ? 'all' : 'changed',
    }),
    curves: part.featureCurves(),
    validation: part.validation(),
    part,
  }
}

/** The starting document's checkpoints and frames, from one solve. Both filters
 *  read it, so the extra build is paid once. */
interface BaselineSolve {
  measures: FeatureMeasure[] | null
  frames: FeatureFrameMap
}

// The input document's per-feature checkpoints and frames, measured without
// writing the solve back: the baseline measurement reads the document it was
// handed. The run itself settles (and bakes) the doc once before its first step
// when that step names a selector, so the journal's baseline hash is that
// settled doc in that case; replay is unaffected because each entry carries its
// seed.
async function measureBaselineFeatures(opts: HeadlessRunOptions): Promise<BaselineSolve | null> {
  try {
    const docId = opts.docId ?? 'headless'
    const payload = partSolvePayload(opts.doc, docId)
    const derivedSources = await resolveHeadlessDerivedSources(payload, docId, opts.sources, opts.files)
    const response = await solveLocally(payload, {
      rollbackPosition: payload.rollback_position,
      shouldAbort: NEVER_ABORT,
      ...(opts.files ? { files: opts.files } : {}),
      ...(derivedSources !== undefined ? { derivedSources } : {}),
    })
    if (response === null) return null
    return {
      measures: await measureSolveFeatures(response),
      frames: featureFrames(opts.doc, response.result),
    }
  } catch (e) {
    // A document the kernel refuses is a baseline of "nothing to compare"; a
    // trap is a dead-kernel verdict and must not disappear here (the run
    // reports it, then continues on the reloaded module).
    if (e instanceof KernelFault) throw e
    return null
  }
}

export interface HeadlessMeasureOptions {
  docId?: string
  files?: ReadonlyMap<string, Uint8Array>
  // Bound derive source docs by doc_id.
  sources?: ReadonlyMap<string, PartDoc>
  // The on-request flatten (spine, "MCP surface").
  flat?: import('@/kernel/sheet/flatReply').FlatArgs
}

export interface HeadlessMeasure {
  // False when the settle left a feature without a verdict, the same condition
  // that makes a `run` reply ok:false.
  ok: boolean
  measures: MeasureRecord
  // The same problem list a `run` reply carries: measuring builds every
  // feature, so a bore that cut nothing is already known here.
  features: FeatureProblem[]
  // The same informational notes a `run` reply carries, the frame conflict
  // included: measuring resolves every sketch, so a pair that drifted is
  // visible without rebuilding.
  notes: FeatureNote[]
  // The resolved frames of every sketch and add_plane feature, the same map a
  // `frames: "all"` run reply carries.
  frames: FeatureFrameMap
  // The placement of every resolved helix, the same whole map a run reply
  // carries (it is never filtered).
  curves: FeatureCurveMap
  // Present only when the caller passed `flat`.
  flat?: import('@/kernel/sheet/flatReply').FlatReply
  // Every tracked body's sheet summary, built from the build response's
  // `sheets` map without asking. Absent when no body is tracked.
  sheets?: import('@/kernel/sheet/sheetState').SheetMeasureRow[]
}

/** Measure a document through the local kernel; null when OCC is unavailable. */
export async function measureHeadless(doc: PartDoc, opts: HeadlessMeasureOptions = {}): Promise<HeadlessMeasure | null> {
  const docId = opts.docId ?? 'headless'
  const payload = partSolvePayload(doc, docId)
  const derivedSources = await resolveHeadlessDerivedSources(payload, docId, opts.sources, opts.files)
  const built = await buildAndMeasureLocally(
    payload,
    opts.files,
    opts.flat,
    derivedSources !== undefined ? { derivedSources } : {},
  )
  if (built === null) return null
  const outcomes = readSolveOutcomes(built.response.result)
  const features = featureProblems(doc, outcomes)
  const frames = featureFrames(doc, built.response.result)
  const sheets = built.response.sheets === undefined ? undefined : sheetMeasureRows(built.response.sheets)
  return {
    ok: !features.some(problem => problem.status === MISSING_VERDICT_STATUS),
    measures: built.measures,
    features,
    notes: featureNotes(doc, outcomes, frameConflicts(doc, frames)),
    frames,
    curves: featureCurves(doc, built.response.result),
    ...(built.flat !== undefined && { flat: built.flat }),
    ...(sheets !== undefined && sheets.length > 0 && { sheets }),
  }
}

/**
 * Answer one pick or pick pair against a fresh build of the document: the MCP
 * `measure between` call. The core resolves the picks to world primitives, the
 * pair table answers an analytic cell with no OCC read, and a `kernel` cell is
 * answered from the same build. Null when the local kernel is unavailable; a
 * pick that does not resolve throws (the caller asked for one measurement).
 */
export async function measureBetweenHeadless(
  doc: PartDoc,
  between: readonly string[],
  opts: HeadlessMeasureOptions = {},
): Promise<LocalPickMeasure | null> {
  const docId = opts.docId ?? 'headless'
  const payload = partSolvePayload(doc, docId)
  const derivedSources = await resolveHeadlessDerivedSources(payload, docId, opts.sources, opts.files)
  return measurePicksLocally(payload, between, {
    unit: lengthUnitOf(doc.length_unit),
    ...(opts.files !== undefined && { files: opts.files }),
    ...(derivedSources !== undefined && { derivedSources }),
  })
}

export interface HeadlessCompareResult {
  ok: boolean
  pass: boolean
  rows: MeasureRow[]
  measures: MeasureRecord | null
  // The unit the rows are stated in. A reference is millimetres by
  // construction, so an inch document is measured in its own numbers and the
  // measured copy is scaled for the comparison; `measures` stays the document's
  // own record, labelled by the reply's `length_unit`.
  compared_in: 'mm'
  error?: string
}

/**
 * Measure a document and compare it against a reference at the reference's
 * tolerance and topology mode. `ok: false` only means the kernel is
 * unavailable or the document did not build (what `measureHeadless` reports
 * as null or throws); a failing row is data: `ok: true, pass: false`, so an
 * agent loop can read which measure diverged.
 *
 * A reference is millimetres: every corpus source and exporter is, and the
 * reference format has no unit field. The measured record is scaled to
 * millimetres before the comparison (lengths by 25.4, area by 25.4^2, volume by
 * 25.4^3), so an inch document compares correctly instead of failing every row
 * by the unit factor. Nothing stored is converted.
 */
/**
 * A flat reply in the comparison frame. A reference states millimetres; an inch
 * document's flat numbers are its own, so the linear lengths scale once and the
 * area twice, exactly like the solid measures. Angles and counts never scale.
 */
function scaledFlat(flat: FlatCompareValue | null, factor: number): FlatCompareValue | null {
  if (flat === null || factor === 1 || flat.ok !== true) return flat
  return {
    ...flat,
    ...(flat.area !== undefined && { area: flat.area * factor * factor }),
    ...(flat.bbox !== undefined && {
      bbox: [
        [flat.bbox[0][0] * factor, flat.bbox[0][1] * factor],
        [flat.bbox[1][0] * factor, flat.bbox[1][1] * factor],
      ],
    }),
    ...(flat.thickness !== undefined && { thickness: flat.thickness * factor }),
  }
}

export async function compareHeadless(
  doc: PartDoc,
  reference: TranslationReference,
  opts: HeadlessMeasureOptions = {},
): Promise<HeadlessCompareResult> {
  let measured: HeadlessMeasure | null
  try {
    measured = await measureHeadless(doc, opts)
  } catch (e) {
    return {
      ok: false,
      pass: false,
      rows: [],
      measures: null,
      compared_in: 'mm',
      error: e instanceof Error ? e.message : String(e),
    }
  }
  if (!measured) {
    return {
      ok: false,
      pass: false,
      rows: [],
      measures: null,
      compared_in: 'mm',
      error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)',
    }
  }
  if (!measured.ok) {
    // A settle that answered nothing must not flow into a comparison: an empty
    // measure can look like a perfect match against an empty reference.
    const missing = measured.features
      .filter(problem => problem.status === MISSING_VERDICT_STATUS)
      .map(problem => problem.id)
      .join(', ')
    return {
      ok: false,
      pass: false,
      rows: [],
      measures: measured.measures,
      compared_in: 'mm',
      error: missing === '' ? 'the solve did not finish cleanly' : `no verdict from the solve for: ${missing}`,
    }
  }
  const measures = measured.measures
  const unit = lengthUnitOf(doc.length_unit)
  const compared = unit === 'mm' ? measures : scaledMeasures(measures, MM_PER_LENGTH_UNIT[unit])
  const { pass, rows } = compareMeasures(compared, reference, {
    tolerance: reference.tolerance,
    topology: reference.topology,
  })
  const flatStated = reference.flat_area !== undefined
    || reference.flat_bbox !== undefined
    || reference.bend_count !== undefined
    || reference.bend_angles !== undefined
    || reference.thickness !== undefined
  if (!flatStated) return { ok: true, pass, rows, measures, compared_in: 'mm' }

  // A flat reference names no body, so a document with several sheets cannot be
  // guessed at. One sheet is the ordinary case; an untracked body is recognized
  // on this request by `flattenPart`, which is the same on-request path the
  // DXF uses.
  let flat: FlatCompareValue | null = measured.flat === undefined ? null : measured.flat
  const sheets = measured.sheets ?? []
  let error: string | undefined
  if (flat === null && sheets.length === 1) {
    const sheet = sheets[0]
    const start = (doc.features ?? []).find(feature => feature.id === sheet.start)
    const face = start?.kind === 'sheet_metal_start' ? start.sheet_metal_start.fixed_face : ''
    if (face !== '') {
      const withFlat = await measureHeadless(doc, { ...opts, flat: { face } })
      flat = withFlat?.flat ?? null
    }
    if (flat === null) error = `no flat for body ${sheet.body}: the sheet has no recognized flat`
  } else if (flat === null && sheets.length === 0) {
    error = 'the document has no sheet body to compare a flat against'
  } else if (flat === null) {
    error = `the document has ${sheets.length} sheet bodies; compare a flat needs one`
  }
  const flatRows = compareFlatMeasures(scaledFlat(flat, MM_PER_LENGTH_UNIT[unit]), reference, reference.tolerance)
  if (flat !== null && !flat.ok) {
    return {
      ok: true,
      pass: false,
      rows: [...rows, ...flatRows],
      measures,
      compared_in: 'mm',
      error: `flat: ${flat.refusal?.text ?? 'not recognized'}`,
    }
  }
  return {
    ok: true,
    pass: pass && flatRows.every(row => !row.enforced || row.within) && error === undefined,
    rows: [...rows, ...flatRows],
    measures,
    compared_in: 'mm',
    ...(error !== undefined && { error }),
  }
}

export interface HeadlessExportOptions extends LocalExportOptions {
  docId?: string
  files?: ReadonlyMap<string, Uint8Array>
  sources?: ReadonlyMap<string, PartDoc>
}

export interface HeadlessExport {
  // Null when the build left no solid to serialise.
  bytes: Uint8Array | null
  // The features the export build did not finish cleanly, in feature log
  // order; the same list a run or measure reply carries.
  features: FeatureProblem[]
  // The same informational notes a run or measure reply carries. Notes do not
  // enter `ok`: they describe geometry the file holds, so a chain note leaves
  // the export clean.
  notes: FeatureNote[]
  // An export's ok is stricter than a run's: the file is the answer, so a
  // failed, partial or warned feature makes it a different model than the
  // document describes. The underconstrained-sketch warning is the one
  // carve-out: the file is sound. It stays separate from the file itself: the
  // caller still gets the bytes, and the reply says they are not the whole story.
  ok: boolean
}

/** Export a flat pattern as DXF through the local kernel; null when the kernel
 *  is unavailable. The body may be a tracked sheet or an untracked one named by
 *  `face`, which is recognized on request. */
export async function exportFlatDxfHeadless(
  doc: PartDoc,
  opts: LocalFlatExportOptions & {
    docId?: string
    files?: ReadonlyMap<string, Uint8Array>
    sources?: ReadonlyMap<string, PartDoc>
  },
): Promise<HeadlessExport | null> {
  const { docId, files, sources, ...flatOpts } = opts
  const hostId = docId ?? 'headless'
  const payload = partSolvePayload(doc, hostId)
  const derivedSources = await resolveHeadlessDerivedSources(payload, hostId, sources, files)
  const outcome = await exportFlatDxfLocally(
    payload,
    { ...flatOpts, partName: flatOpts.partName ?? 'part' },
    files,
    derivedSources !== undefined ? { derivedSources } : {},
  )
  if (outcome === null) return null
  const outcomes = readSolveOutcomes(outcome.response.result)
  const features = featureProblems(doc, outcomes)
  const frames = featureFrames(doc, outcome.response.result)
  return {
    bytes: outcome.bytes,
    features,
    notes: featureNotes(doc, outcomes, frameConflicts(doc, frames)),
    ok: outcome.bytes !== null && !features.some(blocksExport),
  }
}

/** Export the flat solid as STEP (blanks, laser shops). Same verdict contract
 *  as every export. */
export async function exportFlatStepHeadless(
  doc: PartDoc,
  opts: LocalFlatExportOptions & LocalExportOptions & {
    docId?: string
    files?: ReadonlyMap<string, Uint8Array>
    sources?: ReadonlyMap<string, PartDoc>
  },
): Promise<HeadlessExport | null> {
  const { docId, files, sources, ...flatOpts } = opts
  const hostId = docId ?? 'headless'
  const payload = partSolvePayload(doc, hostId)
  const derivedSources = await resolveHeadlessDerivedSources(payload, hostId, sources, files)
  const outcome = await exportFlatStepLocally(
    payload,
    flatOpts,
    files,
    derivedSources !== undefined ? { derivedSources } : {},
  )
  if (outcome === null) return null
  const outcomes = readSolveOutcomes(outcome.response.result)
  const features = featureProblems(doc, outcomes)
  const frames = featureFrames(doc, outcome.response.result)
  return {
    bytes: outcome.bytes,
    features,
    notes: featureNotes(doc, outcomes, frameConflicts(doc, frames)),
    ok: outcome.bytes !== null && !features.some(blocksExport),
  }
}

/** Export a document through the local kernel; null when the kernel is unavailable. */
export async function exportHeadless(doc: PartDoc, opts: HeadlessExportOptions): Promise<HeadlessExport | null> {
  const { docId, files, sources, ...exportOpts } = opts
  const hostId = docId ?? 'headless'
  const payload = partSolvePayload(doc, hostId)
  const derivedSources = await resolveHeadlessDerivedSources(payload, hostId, sources, files)
  const outcome = await exportLocallyInspect(
    payload,
    exportOpts,
    files,
    derivedSources !== undefined ? { derivedSources } : {},
  )
  if (outcome === null) return null
  const outcomes = readSolveOutcomes(outcome.response.result)
  const features = featureProblems(doc, outcomes)
  const frames = featureFrames(doc, outcome.response.result)
  // No file is not a successful export: ok names the outcome the caller acts
  // on, and callers keep their own bytes guard for the message. A sketch build
  // warning and a built shell's corner substitution are the tolerated rows
  // (see blocksExport): their warnings are reported, but they do not turn a
  // sound file into a failed one.
  return {
    bytes: outcome.bytes,
    features,
    notes: featureNotes(doc, outcomes, frameConflicts(doc, frames)),
    ok: outcome.bytes !== null && !features.some(blocksExport),
  }
}

export interface HeadlessSelectOptions {
  docId?: string
  files?: ReadonlyMap<string, Uint8Array>
  sources?: ReadonlyMap<string, PartDoc>
}

/**
 * Select faces or edges by predicate over a document's solve output, returning
 * the query strings a click would have stored. Null when the kernel is
 * unavailable; throws SelectorError on an invalid expression or an empty match
 * (the caller surfaces that as `{ ok: false, error }`). The selector is
 * validated here, at the headless boundary, so every caller gets the same
 * grammar and the letter axis sugar even when it skipped the MCP check.
 */
export async function selectHeadless(
  doc: PartDoc,
  selectorRaw: unknown,
  opts: HeadlessSelectOptions = {},
): Promise<SelectResult | null> {
  const selector = validateSelector(selectorRaw)
  const docId = opts.docId ?? 'headless'
  const payload = partSolvePayload(doc, docId)
  const derivedSources = await resolveHeadlessDerivedSources(payload, docId, opts.sources, opts.files)
  const response = await solveLocally(payload, {
    shouldAbort: NEVER_ABORT,
    ...(opts.files ? { files: opts.files } : {}),
    ...(derivedSources !== undefined ? { derivedSources } : {}),
  })
  if (!response) return null
  return selectByPredicate(selector, response.bodies as Record<string, PartResult>, response.sheets)
}

// ─── assembly ───

/** The state every assembly reply shares: the solve, its problem lists and the
 *  solved poses. */
/** One flattenable instance row: the flat size of every sheet body behind it. */
export interface AssemblySheetRow {
  instance: string
  body: number
  thickness: number
  k: number
  area: number
  bbox: [[number, number], [number, number]]
  bends: number
}

export interface AssemblyState {
  solve: AssemblySolveStatus
  mates: MateProblem[]
  parts: AssemblyPartProblem[]
  instances: InstancePose[]
  mateFrames: Record<string, MateFrame>
  summary: string
  // Instances whose bundle carries a flat. A tracked part body is flattenable
  // without asking; an ended or untracked one is not.
  sheets?: AssemblySheetRow[]
}

function assemblyState(
  doc: AssemblyDoc,
  response: AssemblyBuildResponse,
  outcomes: Record<string, { features: FeatureProblem[]; error?: string }>,
  docHashes: ReadonlyMap<string, string>,
  binding: ReadonlyMap<string, BoundDoc> | Record<string, BoundDoc>,
): AssemblyState {
  const mates = mateProblems(doc, response.status)
  const parts = partProblems(doc, outcomes, docHashes, { binding, status: response.status })
  const sheets: AssemblySheetRow[] = []
  for (const [instance, bodies] of Object.entries(response.sheets ?? {})) {
    bodies.forEach((sheet, part) => {
      if (sheet === undefined) return
      sheets.push({
        instance,
        body: part,
        thickness: sheet.thickness,
        k: sheet.k,
        area: sheet.flat.area,
        bbox: sheet.flat.bbox,
        bends: sheet.bend_table.length,
      })
    })
  }
  return {
    solve: response.status,
    mates,
    parts,
    instances: instancePoses(doc, response.transforms, { binding, leaves: response.leaves }),
    mateFrames: mateFrames(doc, response),
    summary: summarizeAssembly(doc, response.status, mates, parts),
    ...(sheets.length > 0 && { sheets }),
  }
}

/** The flattened leaf parts at their composed world poses, the shape
 *  measure/export need. Handles are the full leaf paths so per-body ids name
 *  which sub-assembly instance each leaf came from. */
function assemblyLeafSpecs(
  doc: AssemblyDoc,
  parts: ReadonlyMap<string, BoundDoc>,
  response: AssemblyBuildResponse,
): { handle: string; spec: Record<string, unknown>; transform: Transform3D; partId?: string }[] {
  const instances = partInstances(doc)
  const flat = flattenExportLeaves(instances, response.leaves ?? {}, response.transforms)
  const leafHandles: string[] = []
  for (const instance of instances) {
    if (instance.visible === false) continue
    const solved = response.leaves?.[instance.handle]
    if (!solved || solved.length === 0) {
      leafHandles.push(instance.handle)
      continue
    }
    for (const leaf of solved) {
      if (leaf.visible === false) continue
      leafHandles.push(leaf.path === undefined ? instance.handle : `${instance.handle}/${leaf.path}`)
    }
  }
  const specs: { handle: string; spec: Record<string, unknown>; transform: Transform3D; partId?: string }[] = []
  flat.forEach((leaf, index) => {
    const doc = parts.get(leaf.doc_id)
    // An unresolved or empty sub-assembly falls back to its own assembly doc_id
    // here; it has no leaf geometry to place, and its error row carries why.
    if (doc !== undefined && isAssemblyDoc(doc)) return
    if (doc === undefined) throw new Error(`part "${leaf.doc_id}" is not bound`)
    specs.push({
      handle: leafHandles[index] ?? `${leaf.doc_id}_${index}`,
      spec: partSolvePayload(doc, leaf.doc_id),
      transform: leaf.transform,
      ...(leaf.part_id !== undefined && { partId: leaf.part_id }),
    })
  })
  return specs
}

function docHashesOf(binding: ReadonlyMap<string, BoundDoc> | Record<string, BoundDoc>): Map<string, string> {
  const entries = typeof (binding as ReadonlyMap<string, BoundDoc>).get === 'function'
    ? [...(binding as ReadonlyMap<string, BoundDoc>).entries()]
    : Object.entries(binding as Record<string, BoundDoc>)
  const record = Object.fromEntries(entries)
  return new Map(entries.map(([docId, doc]) => [
    docId,
    isAssemblyDoc(doc) ? assemblyHandleOf(doc, record) : docHashOf(doc),
  ]))
}

export interface HeadlessAssemblyRunOptions {
  doc: AssemblyDoc
  parts: ReadonlyMap<string, BoundDoc>
  steps: readonly AssemblyScriptStep[]
  files?: ReadonlyMap<string, Uint8Array>
  // Solve the starting document in a throwaway session so the reply can list
  // only the poses the script moved. A separate session, because a pre-solve on
  // the run's own session would change what a later fixed toggle bakes.
  baseline?: boolean
  // Test seam, never set across the kernel worker boundary: build a part bundle
  // without OCC.
  bundleSource?: (docId: string, partDoc: PartDoc) => Promise<InjectedBundle | null>
  // Record the run's applies into this journal (the replay gate).
  journal?: AssemblyJournal
}

export interface HeadlessAssemblyRunResult extends AssemblyState {
  ok: boolean
  // The starting document's solved poses; null unless `baseline` was asked.
  baselineInstances: InstancePose[] | null
  outcome: ScriptRunOutcome
  doc: AssemblyDoc
  // The binding after the run. A STEP import grows it, so the reply's composite
  // handle and the part problem hashes must read this, not the input map.
  binding: Record<string, BoundDoc>
  session: ReturnType<typeof createHeadlessAssembly>
}

/**
 * Run an assembly script through one headless session and report the end state.
 * `ok` means every step applied and the final solve ran; a stale mate, a part
 * build problem or an overconstrained verdict are data in `mates`/`parts` and
 * the summary (D12).
 */
export async function runAssemblyHeadless(opts: HeadlessAssemblyRunOptions): Promise<HeadlessAssemblyRunResult> {
  let baselineInstances: InstancePose[] | null = null
  if (opts.baseline === true) {
    // A starting document that does not solve (a stale mate the script repairs)
    // has no baseline; the run itself still reports its own solve.
    let start: ReturnType<typeof createHeadlessAssembly> | null = null
    try {
      start = createHeadlessAssembly({
        doc: opts.doc,
        parts: opts.parts,
        ...(opts.files && { files: opts.files }),
        ...(opts.bundleSource && { bundleSource: opts.bundleSource }),
      })
      const response = await start.solve()
      baselineInstances = instancePoses(opts.doc, response.transforms, { binding: opts.parts, leaves: response.leaves })
    } catch {
      baselineInstances = null
    } finally {
      start?.dispose()
    }
  }
  const session = createHeadlessAssembly({
    doc: opts.doc,
    parts: opts.parts,
    ...(opts.files && { files: opts.files }),
    ...(opts.bundleSource && { bundleSource: opts.bundleSource }),
    ...(opts.journal && { journal: opts.journal }),
  })
  const outcome = await session.run(opts.steps)
  const doc = session.getDoc()
  const response = session.lastSolve()
  if (response === null) throw new Error('the assembly run did not solve')
  const binding = session.boundParts()
  const state = assemblyState(doc, response, session.partOutcomes(), docHashesOf(binding), binding)
  return {
    ok: outcome.ok && !solveFailed(response.status),
    outcome,
    doc,
    binding,
    session,
    baselineInstances,
    ...state,
  }
}

export interface HeadlessAssemblyMeasure {
  ok: boolean
  measures: MeasureRecord
  state: AssemblyState
}

/**
 * Solve and measure an assembly. Each distinct part doc is built once and
 * placed per instance, and the per-body ids are `<handle>/<bodyId>`.
 */
export async function measureAssemblyHeadless(
  doc: AssemblyDoc,
  parts: ReadonlyMap<string, BoundDoc>,
  opts: { files?: ReadonlyMap<string, Uint8Array> } = {},
): Promise<HeadlessAssemblyMeasure | null> {
  const session = createHeadlessAssembly({ doc, parts, ...(opts.files && { files: opts.files }) })
  const response = await session.solve()
  const state = assemblyState(doc, response, session.partOutcomes(), docHashesOf(parts), parts)
  session.dispose()
  const specs = assemblyLeafSpecs(doc, parts, response)
  if (specs.length === 0 && partInstances(doc).length > 0) {
    // Every instance was an unresolved or empty sub-assembly: there is no leaf
    // geometry to place, but the reply still carries the state that says why.
    return {
      ok: !solveFailed(response.status),
      measures: {
        bodies: 0, volume: 0, area: 0, centroid: null, bbox: null,
        faces: 0, edges: 0, vertices: 0, perBody: [],
      },
      state,
    }
  }
  const measures = await measureAssemblyLocally(specs, opts.files)
  if (measures === null) return null
  return {
    ok: !solveFailed(response.status),
    measures,
    state,
  }
}

export interface AssemblyFlatMeasure {
  ok: boolean
  // The instance the request named.
  instance: string
  // The part document behind it (a bound part, or the synthesized one an
  // add_step_part made).
  part: string
  flat: import('@/kernel/sheet/flatReply').FlatReply
}

/**
 * Flatten one assembly instance on request. A tracked sheet uses its own fixed
 * face; an untracked imported body passes `face` and is recognized with a
 * default seed, exactly as the part-level `measure flat` does. The result is
 * display/measure data only: nothing is written to the assembly or the part.
 */
export async function measureAssemblyFlatHeadless(
  doc: AssemblyDoc,
  parts: ReadonlyMap<string, BoundDoc>,
  request: { instance: string; face?: string; k?: number; thickness?: number; outline?: boolean; partId?: string },
  opts: { files?: ReadonlyMap<string, Uint8Array> } = {},
): Promise<AssemblyFlatMeasure | null> {
  const instance = (doc.features ?? [])
    .flatMap(feature => (feature.kind === 'part_instance' && feature.instance ? [feature.instance] : []))
    .find(candidate => candidate.handle === request.instance)
  if (instance === undefined) {
    throw new Error(`no instance "${request.instance}"; instances: ${
      (doc.features ?? [])
        .flatMap(feature => (feature.kind === 'part_instance' && feature.instance ? [feature.instance.handle] : []))
        .join(', ') || 'none'}`)
  }
  const boundDoc = parts.get(instance.doc_id)
  if (boundDoc === undefined) throw new Error(`instance "${request.instance}" names no bound part document`)
  if (isAssemblyDoc(boundDoc)) {
    throw new Error('flat applies to a part instance; name a part instance')
  }
  const partDoc = boundDoc
  const allFeatures = partDoc.features ?? []
  // The bound part builds only its rollback prefix; an End parked past it is
  // not applied, so the instance still has its tracked sheet.
  const rollback = typeof partDoc.rollback === 'number'
    ? Math.max(0, Math.min(Math.trunc(partDoc.rollback), allFeatures.length))
    : allFeatures.length
  const features = allFeatures.slice(0, rollback)
  const selectedPartId = request.partId ?? instance.part_id
  let face = request.face
  if (selectedPartId === undefined) {
    // Legacy whole-document path: the authored feature log decides.
    if (isEndedSheetMetal(features)) {
      throw new Error(`instance "${request.instance}" is not a tracked sheet: its sheet has ended`)
    }
    if (request.face === undefined && !hasSheetMetal(features)) {
      throw new Error(`instance "${request.instance}" is not a tracked sheet; pass flat.face`)
    }
    const start = features.find(feature => feature.kind === 'sheet_metal_start')
    const sheetFace = start?.kind === 'sheet_metal_start' ? start.sheet_metal_start.fixed_face : ''
    face = request.face ?? (sheetFace !== '' ? sheetFace : undefined)
    if (face === undefined) {
      throw new Error(`instance "${request.instance}" is not a tracked sheet; pass flat.face`)
    }
  }
  const measured = await measureHeadless(partDoc, {
    docId: instance.doc_id,
    ...(opts.files !== undefined && { files: opts.files }),
    flat: {
      // A selected part without a face query lets the build's own sheet state
      // answer for that part only.
      face: face ?? '',
      ...(selectedPartId !== undefined && { partId: selectedPartId }),
      ...(request.k !== undefined && { k: request.k }),
      ...(request.thickness !== undefined && { thickness: request.thickness }),
      ...(request.outline === true && { outline: true }),
    },
  })
  if (measured === null) return null
  if (measured.flat === undefined) {
    throw new Error(`instance "${request.instance}" produced no flat`)
  }
  return {
    ok: measured.flat.ok,
    instance: request.instance,
    part: instance.doc_id,
    flat: measured.flat,
  }
}

/**
 * Answer one assembly pick or pick pair, the headless twin of the viewport HUD.
 *
 * The picks are the editor's entity keys (`handle|partIndex|kind|index`, or a
 * `__builtin|<id>` frame key), resolved against the solved bundles through the
 * same pure core the HUD uses. An analytic cell answers with no OCC read; a
 * kernel cell rebuilds and places only the instances it names.
 */
export async function measureAssemblyBetweenHeadless(
  doc: AssemblyDoc,
  parts: ReadonlyMap<string, BoundDoc>,
  between: readonly string[],
  opts: { files?: ReadonlyMap<string, Uint8Array> } = {},
): Promise<LocalPickMeasure | null> {
  const session = createHeadlessAssembly({ doc, parts, ...(opts.files && { files: opts.files }) })
  const response = await session.solve()
  session.dispose()
  const { readout, ask } = assemblySelectionResolved(new Set(between), {
    shapeFacts: toEntityFacts(response.bodies),
    anchors: buildAnchorTable(solvedAnchors(response)),
    entityMateRefs: buildEntityMateRefs(response.bodies, response.anchorDescriptors),
    entityRevealRefs: buildEntityRevealRefs(response.bodies, response.anchorDescriptors),
  })
  if (readout !== null) {
    const extra = (readout.extra ?? []).map((row) => ({ kind: row.kind, value: row.value, label: row.label }))
    return {
      kind: readout.kind,
      label: readout.label,
      value: readout.value,
      ...(extra.length > 0 && { extra }),
    }
  }
  if (ask === null) throw new Error('measure: the pick or pick pair states no measurement')
  const leafIdentities: Record<string, CompositeLeafIdentity> = {}
  for (const [handle, meshes] of Object.entries(response.bodies)) {
    meshes.forEach((mesh, index) => {
      if (mesh.leafPath === undefined && mesh.leafBody === undefined && mesh.partId === undefined) return
      leafIdentities[`${handle}:body_${index}`] = {
        ...(mesh.leafPath !== undefined && { leafPath: mesh.leafPath }),
        ...(mesh.leafBody !== undefined && { leafBody: mesh.leafBody }),
        ...(mesh.partId !== undefined && { leafPartId: mesh.partId }),
      }
    })
  }
  const plan = planLeafPicks(ask.picks, {
    transforms: response.transforms,
    leaves: response.leaves ?? {},
    identities: leafIdentities,
  })
  if (plan === null) throw new Error('measure: unresolved leaf pick')
  const leafSpecs = plan.parts.map((leaf) => {
    const partDoc = parts.get(leaf.doc_id)
    if (!partDoc || isAssemblyDoc(partDoc)) throw new Error(`cannot read ${leaf.doc_id}`)
    return {
      handle: leaf.handle,
      spec: partSolvePayload(partDoc, leaf.doc_id),
      transform: leaf.transform,
      ...(leaf.part_id !== undefined && { partId: leaf.part_id }),
    }
  })
  const measured = await measureAssemblyPicksLocally(
    leafSpecs,
    ask.op,
    plan.picks,
    opts.files,
  )
  if (!measured.ok) throw new Error(`measure: ${measured.error}`)
  return {
    kind: ask.op,
    label: ask.op,
    value: measured.value,
    ...(measured.extra !== undefined && { extra: measured.extra }),
    ...(measured.points !== undefined && { points: measured.points }),
    ...(measured.note !== undefined && { note: measured.note }),
  }
}

export interface HeadlessAssemblyCompare {
  ok: boolean
  pass: boolean
  rows: MeasureRow[]
  measures: MeasureRecord | null
  state: AssemblyState | null
  error?: string
}

/** Measure an assembly and compare it at the reference's tolerance. A failing
 *  row is data; only an unavailable or unsolved kernel is `ok: false`. */
export async function compareAssemblyHeadless(
  doc: AssemblyDoc,
  parts: ReadonlyMap<string, BoundDoc>,
  reference: TranslationReference,
  opts: { files?: ReadonlyMap<string, Uint8Array> } = {},
): Promise<HeadlessAssemblyCompare> {
  let measured: HeadlessAssemblyMeasure | null
  try {
    measured = await measureAssemblyHeadless(doc, parts, opts)
  } catch (e) {
    return { ok: false, pass: false, rows: [], measures: null, state: null, error: e instanceof Error ? e.message : String(e) }
  }
  if (!measured) {
    return {
      ok: false, pass: false, rows: [], measures: null, state: null,
      error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)',
    }
  }
  if (!measured.ok) {
    return {
      ok: false, pass: false, rows: [], measures: measured.measures, state: measured.state,
      error: measured.state.solve.error ?? 'the assembly solve did not run',
    }
  }
  const { pass, rows } = compareMeasures(measured.measures, reference, {
    tolerance: reference.tolerance,
    topology: reference.topology,
  })
  return { ok: true, pass, rows, measures: measured.measures, state: measured.state }
}

export interface HeadlessAssemblyExportOptions extends LocalExportOptions {
  files?: ReadonlyMap<string, Uint8Array>
}

export interface HeadlessAssemblyExport extends AssemblyState {
  // Null when the placed parts produced no solid.
  bytes: Uint8Array | null
  // False when the solve did not run, or when a mate or a bound part reported
  // a problem: the file then holds seed or best-effort poses, not the solved
  // assembly the reply describes. The bytes are still returned.
  ok: boolean
}

/**
 * Export an assembly's placed compound through OCC. Null when the kernel is
 * unavailable. The reply carries the same solve, mate and part verdicts a
 * measure reply does, so a failed solve is never reported as a clean file.
 */
export async function exportAssemblyHeadless(
  doc: AssemblyDoc,
  parts: ReadonlyMap<string, BoundDoc>,
  opts: HeadlessAssemblyExportOptions,
): Promise<HeadlessAssemblyExport | null> {
  const session = createHeadlessAssembly({ doc, parts, ...(opts.files && { files: opts.files }) })
  const response = await session.solve()
  const state = assemblyState(doc, response, session.partOutcomes(), docHashesOf(parts), parts)
  session.dispose()
  const { files, ...exportOpts } = opts
  const specs = assemblyLeafSpecs(doc, parts, response)
  const bytes = specs.length === 0 && partInstances(doc).length > 0
    ? null
    : await exportAssemblyLocally(specs, exportOpts, files)
  return {
    bytes,
    // A part's underconstrained sketch or ignored through_all distance is a
    // warning row in `parts` but the file is sound, so only a part error or a
    // blocking feature row fails the export (the same carve-out a part export
    // makes).
    ok: bytes !== null
      && !solveFailed(response.status)
      && state.mates.length === 0
      && !state.parts.some(part => part.error !== undefined || part.features.some(blocksExport)),
    ...state,
  }
}

// ─── drawing ───

/** One projection cache per process. The host keys it by request, source
 *  generation and pin, so chained drawing calls share projections without a
 *  document ever being served from another build. */
const drawingProjectionCache = memoryProjectionCache()

export interface HeadlessDrawingRunOptions {
  doc: DrawingDoc | null
  steps: readonly DrawingScriptStep[]
  sources: ReadonlyMap<string, import('./headlessDrawing').DrawingSourceDoc>
  seed?: number
  cache?: ProjectionCache
  occPinTag?: string
  // Test seam, never set across the kernel worker boundary.
  projector?: ProjectionProjector
}

/** Run a drawing script through the Rust engine and the real projection host. */
export async function runDrawing(opts: HeadlessDrawingRunOptions): Promise<DrawingRunResult> {
  const session = createHeadlessDrawing({
    doc: opts.doc,
    sources: opts.sources,
    ...(opts.seed !== undefined && { seed: opts.seed }),
    ...(opts.occPinTag !== undefined && { occPinTag: opts.occPinTag }),
    ...(opts.projector !== undefined && { projector: opts.projector }),
    cache: opts.cache ?? drawingProjectionCache,
  })
  try {
    return await session.run(opts.steps)
  } finally {
    session.dispose()
  }
}

export interface HeadlessDrawingSelectResult {
  ok: boolean
  doc: import('@/types/generated/drawing').DrawingDoc
  docHash: string
  view: string
  anchors: Anchor[]
  error?: string
}

// The four feature kinds the engine plans selectors for: base, projected,
// section and detail. Every other kind, and a missing id, is not a view.
function isViewKind(kind: string): boolean {
  return kind === 'base_view' || kind === 'projected_view' || kind === 'section_view' || kind === 'detail_view'
}

/** The anchors a predicate matches in one view of a drawing: MCP `select` on a
 *  drawing, ready for `add_dimension` or a note leader. `add_centre_mark`
 *  requires role `center` or `axis`, so a selected circle anchor's `whole` role
 *  or outline anchor's outline role must be changed before that mutation. */
export async function selectDrawingAnchors(
  doc: import('@/types/generated/drawing').DrawingDoc,
  view: string,
  predicate: DrawingAnchorPredicate,
  opts: HeadlessDrawingMeasureOptions,
): Promise<HeadlessDrawingSelectResult> {
  const session = createHeadlessDrawing({
    doc,
    sources: opts.sources,
    ...(opts.occPinTag !== undefined && { occPinTag: opts.occPinTag }),
    ...(opts.projector !== undefined && { projector: opts.projector }),
    cache: opts.cache ?? drawingProjectionCache,
  })
  try {
    const known = session.doc().features.some(feature =>
      feature.id === view && isViewKind(feature.kind))
    if (!known) {
      return {
        ok: false,
        doc: session.doc(),
        docHash: session.hash(),
        view,
        anchors: [],
        error: `the drawing has no view "${view}"`,
      }
    }
    const anchors = await session.selectAnchors(view, predicate)
    return { ok: true, doc: session.doc(), docHash: session.hash(), view, anchors }
  } finally {
    session.dispose()
  }
}

export interface HeadlessDrawingMeasureOptions {
  sources: ReadonlyMap<string, import('./headlessDrawing').DrawingSourceDoc>
  cache?: ProjectionCache
  occPinTag?: string
  // Test seam, never set across the kernel worker boundary.
  projector?: ProjectionProjector
}

/** Measure a drawing: the per-view rows plus each view's frame. */
export async function measureDrawing(
  doc: DrawingDoc,
  opts: HeadlessDrawingMeasureOptions,
): Promise<DrawingMeasureResult> {
  const session = createHeadlessDrawing({
    doc,
    sources: opts.sources,
    ...(opts.occPinTag !== undefined && { occPinTag: opts.occPinTag }),
    ...(opts.projector !== undefined && { projector: opts.projector }),
    cache: opts.cache ?? drawingProjectionCache,
  })
  try {
    return await session.measure()
  } finally {
    session.dispose()
  }
}

export interface HeadlessDrawingExportOptions {
  sources: ReadonlyMap<string, import('./headlessDrawing').DrawingSourceDoc>
  sheet?: string
  // `svg` (default), `pdf` (all sheets) or `dxf` (one sheet).
  format?: 'svg' | 'pdf' | 'dxf'
  // DXF only: keep just these layers.
  layers?: readonly string[]
  cache?: ProjectionCache
  occPinTag?: string
}

/** Export a drawing through Rust's SVG, PDF or DXF writer. */
export async function exportDrawing(
  doc: DrawingDoc,
  opts: HeadlessDrawingExportOptions,
): Promise<DrawingExportResult> {
  const session = createHeadlessDrawing({
    doc,
    sources: opts.sources,
    ...(opts.occPinTag !== undefined && { occPinTag: opts.occPinTag }),
    cache: opts.cache ?? drawingProjectionCache,
  })
  try {
    switch (opts.format ?? 'svg') {
      case 'pdf':
        return await session.exportPdf()
      case 'dxf':
        return await session.exportDxf(opts.sheet, opts.layers)
      case 'svg':
        return await session.exportSvg(opts.sheet)
    }
  } finally {
    session.dispose()
  }
}
