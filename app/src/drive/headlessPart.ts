// The headless part session: one DocSession wired to the real in-process
// kernel, the part command table and (optionally) the mutation journal. The
// node CLI runs scripts and replays journals through this; one session per
// process is the v1 contract, because solveLocally's cross-solve checkpoint
// cache is single-writer module state (see the reentrancy guard there). Two
// sessions in one process would interleave their caches; split into two
// processes instead of isolating the globals.
//
// A `run` defers its solves: every mutation requests one through the deferred
// scheduler, and the run spends it at the flush points (a selector step, a
// command step, the end) instead of after every step. The browser adapter keeps
// its immediate scheduler; only this drive surface wraps one.

import type { PartDoc, Mutation, SketchData, PartResult, BuildResponse } from '@/types/cad'
import {
  faceBoundaryFromParts, freezeRowsForDelete, isFaceProjectionSource,
  projectionDependentsReport, projectionNotFrozenMessage, projectionsFreezingNothing,
  type FaceBoundaryPartLike, type ProjectionMemberEntity,
} from '@/kernel/features/projectionMembers'
import { NEVER_ABORT, repoFromSnapshot } from '@/kernel/builder'
import { nextMacrotask } from '@/kernel/nextMacrotask'
import type { BuildState } from '@/kernel/types3d'
import type { PlaneFrame } from '@/kernel/features/projectionLowering'
import { projectSourceQuery } from '@/kernel/features/sketch'
import { frameFromPlaneTransform } from '@/kernel/types3d'
import { builtinPlaneTransform } from '@/utils/geometry/partSnapProjection'
import { classifyBrepOperand } from '@/tools/operandProjection'
import { expandBrepConstraintOperands } from '@/drive/constraintOperands'
import { createDocSession, clampRollbackPosition, type DocSession } from '@/session/DocSession'
import type { SolveOptions, SolveSchedulerState } from '@/session/SolveScheduler'
import { cloneDocForUndo } from '@/utils/yamlMutations/undoSnapshot'
import { MutationRefusal } from '@/utils/yamlMutations/helpers'
import { projectionTargetRef } from '@/utils/yamlMutations/freezeProjection'
import { errorResult, okResult } from '@/session/result'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import type { RebuildValidation } from '@/kernel/builderTypes'
import { createWorkerSolveScheduler, type ReSolveFn } from '@/session/workerSolveScheduler'
import { createDeferredSolveScheduler, type DeferredSolveScheduler } from '@/drive/deferredSolveScheduler'
import { finalLivePartIds, finalRepoOf, measureSolveFeatures, solveLocally, type FeatureMeasure } from '@/kernel/solveLocally'
import { CommandRegistry } from '@/utils/core/commandSpec'
import type { CommandName } from '@/utils/core/commandNames'
import { PART_COMMAND_SPECS, type PartCommandContext } from '@/session/partCommandSpecs'
import { createHeadlessCommandState } from '@/drive/headlessCommandState'
import { partSolvePayload, applySolveToDoc, type PartSolveEditorState } from '@/drive/solveWriteBack'
import {
  mergeRemovals, removedProjectionsNotice, type EmptyProjectionRemoval,
} from '@/utils/yamlMutations/emptyProjections'
import { resolveHeadlessDerivedSources } from '@/drive/headlessDerive'
import { journalSink, type CommandJournal } from '@/drive/journal'
import { runScript, type ScriptRunOutcome, type ScriptStep, type ScriptStepOutcome } from '@/drive/scriptRunner'
import { validateMutation } from '@/drive/mutationCatalog'
import { instanceSketchAliasNote, patternAliasNote } from '@/drive/patternAlias'
import { throughAllDistanceNote } from '@/drive/throughAllNote'
import { readSolveOutcomes, type FeatureNote, type FeatureOutcome } from '@/drive/featureOutcome'
import { featureFrames, type FeatureFrameMap, type FeatureFrameOptions } from '@/drive/featureFrames'
import { featureCurves, type FeatureCurveMap } from '@/drive/featureCurves'
import { authoredHashOf } from '@/drive/docHash'
import { seededIdSource, stepSeedFor } from '@/drive/seededIds'
import { resolveSelectionAids, usesSelectionAid } from '@/drive/selectionAids'
import { expandTrimSugar, solvedSketchOf, trimStepNote } from '@/drive/trimSugar'
import { expandExtendSugar, extendStepNote } from '@/drive/extendSugar'
import { usesSettledSketchGeometry } from '@/drive/solveDependencies'
import { DxfImportError, dxfImportReply, parseDxfProfile, type DxfImportReply, type DxfProfile } from '@/utils/dxfImport'
import { lengthUnitOf } from '@/utils/lengthUnit'
import { hasSheetMetal } from '@/utils/sheetMetalPart'
import { setIdSource } from '@/utils/yamlMutations'
import type { SolveResultsByFeature } from '@/kernel/features/variable'

/** The most solves one headless flush may spend on the settle: the first on the
 *  requested document, then one per pass whose write-back installed fresh
 *  sketch geometry. The write-back now keeps a move only when it is at least
 *  half a storage step (the solver's own report), so an underconstrained sketch
 *  whose stored seed is a few grid steps off its solve advances by one step per
 *  pass instead of being swallowed whole by a float envelope; the closed outline
 *  fixture needs five. A cap hit is a precision caveat reported as a note,
 *  never a failed step. */
export const SETTLE_PASSES = 5

export interface HeadlessPartOptions {
  doc: PartDoc
  // The solve cache key; stable per document so incremental rebuilds apply.
  docId?: string
  // When given, every session mutation is journaled into it (and `run` can
  // hand back a repro); otherwise the session runs without a sink.
  journal?: CommandJournal
  // The solve file map for documents with import_step (file_id -> STEP bytes),
  // and the ids an import_dxf `file` step may name (file id -> DXF text).
  // Read-only for the session's lifetime, like the browser's file registry
  // snapshot is for one solve.
  files?: ReadonlyMap<string, Uint8Array>
  // Bound derive source documents by doc_id (the drive's `sources` binding).
  // Sources may themselves derive; each solve resolves the closure in-process.
  sources?: ReadonlyMap<string, PartDoc>
  // Called after every settled step with the state that step left behind. A
  // worker host forwards this as a checkpoint: a solve that stalls in the next
  // step is terminated with the state in hand, so the accepted prefix is
  // reported instead of lost.
  onStepSettled?: (checkpoint: HeadlessCheckpoint) => void
  // Ask every solve to run the incremental validation comparison. Off by
  // default because it doubles the build; a drive test or inspection opts in.
  validate?: boolean
}

// The editor's sketch/plane rule: those features have no pre-feature bodies to
// pick against, so their pick boundary is absent. Other edits pick against the
// non-builtin features before the edited one.
const NO_PICK_BOUNDARY_KINDS = new Set(['sketch', 'plane'])

function computeEditPickBoundary(doc: PartDoc, featureId: string): number | null {
  const features = doc.features ?? []
  const feature = features.find(candidate => candidate.id === featureId)
  if (!feature || NO_PICK_BOUNDARY_KINDS.has(feature.kind)) return null
  const nonBuiltins = features.filter(candidate => !BUILTIN_FEATURE_IDS.has(candidate.id))
  const index = nonBuiltins.findIndex(candidate => candidate.id === featureId)
  return index >= 0 ? index : null
}

/** The state one step left, the unit a stalled solve can report. The solve may
 *  still be owed (a deferred run flushes at the end), so `bodies` and `solve`
 *  describe the last flush and only the document and outcomes are this step's. */
export interface HeadlessCheckpoint {
  doc: PartDoc
  // The live body ids of the last settle, before the next step's solve.
  bodies: readonly string[] | null
  solve: SolveSchedulerState
  // The step outcomes recorded so far, the refused tail included.
  steps: readonly ScriptStepOutcome[]
}

/**
 * Turn an `import_dxf` step into the mutation the session applies: a `file` id
 * becomes the text it names, and either spelling is parsed with its layer
 * filter so a bad file or an unknown layer is a named step failure with the
 * document untouched. The mutation the session applies carries `content`, never
 * `file`: undo and journal replay then need no file map. The parse also yields
 * the layer rows the step replies with.
 */
function resolveDxfFile(
  mutation: Mutation,
  files: ReadonlyMap<string, Uint8Array> | undefined,
  doc: PartDoc | null,
): { ok: true; mutation: Mutation; reply: DxfImportReply | null } | { ok: false; code: string; message: string } {
  if (mutation.type !== 'import_dxf') return { ok: true, mutation, reply: null }
  const fileId = mutation.file
  let content = mutation.content ?? ''
  if (fileId !== undefined) {
    const bytes = files?.get(fileId)
    if (bytes === undefined) {
      const available = [...(files?.keys() ?? [])].sort()
      return {
        ok: false,
        code: 'unknown-target',
        message: `file ${JSON.stringify(fileId)} is not in this call's files map; available: `
          + `${available.join(', ') || 'none'}. Pass its bytes with the run call's \`files\` argument.`,
      }
    }
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return {
        ok: false,
        code: 'invalid-mutation',
        message: `file ${JSON.stringify(fileId)} is not UTF-8 text; a DXF profile must be UTF-8 encoded`,
      }
    }
  }
  let profile: DxfProfile
  try {
    profile = parseDxfProfile(content, lengthUnitOf(doc?.length_unit), {
      layers: mutation.layers,
    })
  } catch (e) {
    if (e instanceof DxfImportError) return { ok: false, code: 'invalid-mutation', message: e.message }
    throw e
  }
  const { file: _file, ...rest } = mutation
  return { ok: true, mutation: { ...rest, content }, reply: dxfImportReply(profile) }
}

export interface HeadlessPart {
  session: DocSession
  registry: CommandRegistry<PartCommandContext>
  // Deferred for the run: `request` records the solve owed, `flush` spends it.
  solve: DeferredSolveScheduler<PartDoc>
  getDoc(): PartDoc | null
  // The body ids the last solve holds with a shape, from its last feature
  // checkpoint's body store, in solve order; null until a solve has run (an
  // empty script has no live set of its own to report). Not the response's
  // render map: a body whose tessellation failed is still solved and measured,
  // and the two replies must name the same live set. The document itself cannot
  // answer this either: part_style keeps an entry for a body a boolean or join
  // consumed (it only reconciles new ids in), so a summary built from it lists
  // dead bodies.
  bodyIds(): readonly string[] | null
  // The per-feature outcome of the last settle (status plus the kernel's own
  // exception/warning text). The CLI and MCP report every problem in here.
  solveOutcomes(): Record<string, FeatureOutcome>
  // Whether a settle was attempted for the document this session now holds.
  // Set when reSolve is entered, not when it completes: a faulted settle still
  // answered nothing for its features, which is a problem to report. Reset at
  // the start of every run; a refused-only run leaves it false, because the run
  // loop itself never forces a solve (runHeadless asks for the input document's
  // verdict after such a script).
  solveAttempted(): boolean
  // The resolved frame of every sketch and plane feature in the last solve,
  // keyed by feature id. Null when no solve has run yet. The options filter the
  // map the way a run reply does; without them every resolved frame is listed.
  featureFrames(opts?: FeatureFrameOptions): FeatureFrameMap | null
  // The resolved start, end and climb axis of every helix, keyed by feature id.
  // Null when the last settle produced no response (no kernel).
  featureCurves(): FeatureCurveMap | null
  // The status-only view of solveOutcomes, for the repro test's sidecar
  // expectations.
  solveStatuses(): Record<string, string>
  // A note to add to the reply when the last solve never settled: the sketches
  // whose write-back kept moving through the pass cap. Null when the last solve
  // settled (the normal case) or no solve ran.
  settleNote(): FeatureNote | null
  // One note per solve of the last run that removed projections without
  // geometry, naming them; empty in the normal case.
  removalNotes(): readonly FeatureNote[]
  // The incremental validation verdict of the last solve when `validate` was
  // requested; null otherwise or before the first solve.
  validation(): RebuildValidation | null
  // Per-feature volume and bbox of the last solve's checkpoints, in feature
  // order. Null when the last solve never produced a measurable state (no
  // kernel, or nothing solved yet).
  featureMeasures(): Promise<FeatureMeasure[] | null>
  idle(): Promise<void>
  run(steps: readonly ScriptStep[]): Promise<ScriptRunOutcome>
}

/** An `add_constraint` naming a body edge or vertex needs the last solve's edge
 *  geometry (its projected kind and end-on test) and the sketch frame, so it
 *  settles before the step the same way a selector pick does. */
function hasBrepConstraintTarget(mutation: unknown): boolean {
  if (typeof mutation !== 'object' || mutation === null) return false
  const step = mutation as { type?: unknown; targets?: unknown }
  return step.type === 'add_constraint' && Array.isArray(step.targets)
    && step.targets.some(target => typeof target === 'string' && classifyBrepOperand(target) !== null)
}

/** A face projection is the one add whose input lives in the last solved body. */
function isFaceProjectionStep(mutation: unknown): boolean {
  if (typeof mutation !== 'object' || mutation === null) return false
  const step = mutation as { type?: unknown; source?: unknown }
  // A freeze reads the last settle for a face projection's member rows (and the
  // drive flushes first by contract), so it joins the body-query step here even
  // when the target turns out to be a single-entity projection.
  if (step.type === 'freeze_projection') return true
  return step.type === 'add_projected_entity'
    && typeof step.source === 'string'
    && isFaceProjectionSource(step.source)
}

/**
 * The body-query projection check the drive injects: a `?...` source resolves
 * only through the repository of the last settle, the same `projectSourceQuery`
 * the solve lowering uses. A document-only source (a sketch ref, a `$` chain,
 * the builtin origin) is judged by the applier's own classifier, so this
 * answers ok and costs nothing.
 *
 * The repository is restored from the target sketch's checkpoint, which holds
 * every upstream feature's registration exactly as the last solve left it. The
 * drive flushes an owed solve before such a step, so the checkpoint exists; a
 * refused answer means the source is gone from the current document.
 */
function partProjectionResolveCheck(
  getResponse: () => Awaited<ReturnType<typeof solveLocally>>,
): (source: string, featureId: string) => { ok: true } | { ok: false; reason: string } {
  return (source, featureId) => {
    if (!source.startsWith('?')) return { ok: true }
    const state = getResponse()?._build_state as Readonly<BuildState> | undefined
    if (state === undefined) {
      return {
        ok: false,
        reason: `projection source ${source} did not resolve; the document has not been solved yet`,
      }
    }
    const order = state.feature_order
    const at = order.indexOf(featureId)
    const candidates = at >= 0 ? order.slice(0, at + 1) : order
    const checkpoint = [...candidates].reverse()
      .map(id => state.checkpoints[id])
      .find(held => held !== undefined)
    if (checkpoint === undefined) {
      return {
        ok: false,
        reason: `projection source ${source} did not resolve; no solved feature precedes '${featureId}'`,
      }
    }
    const repo = repoFromSnapshot(checkpoint.repo_snapshot)
    const plane = repo.elements.get('_pt_' + featureId) as PlaneFrame | undefined
    if (plane === undefined) {
      return {
        ok: false,
        reason: `projection source ${source} did not resolve; sketch '${featureId}' has no solved frame`,
      }
    }
    let projected: ReturnType<typeof projectSourceQuery>
    try {
      projected = projectSourceQuery(source, plane, repo, false)
    } catch {
      return { ok: false, reason: `projection source ${source} did not resolve against the last solve` }
    }
    if (projected === null) {
      return { ok: false, reason: `projection source ${source} did not resolve against the last solve` }
    }
    return { ok: true }
  }
}


/** Fill a drive `delete` of a face projection with the member rows the last
 *  solve derived, the headless twin of the editor's freeze payload. Without it a
 *  script that deletes the constraint silently discards the wire. */
function withProjectionFreeze(
  mutation: Mutation,
  doc: PartDoc | null,
  result: BuildResponse['result'] | undefined,
): { mutation: Mutation; frozenNothing?: string[] } {
  if (mutation.type !== 'delete' || mutation.materialize !== undefined || doc === null) {
    // An explicit payload wins: a caller (or a recorded journal entry) that
    // already says what to materialize owns those bytes.
    return { mutation }
  }
  const features = new Set<string>()
  for (const target of mutation.targets) {
    if (!target.startsWith('constraint:')) continue
    const parts = target.split(':')
    if (parts[1] !== undefined && parts[2] !== undefined) features.add(parts[1])
  }
  const rows: ProjectionMemberEntity[] = []
  const empty: string[] = []
  for (const featureId of features) {
    const feature = (doc.features ?? []).find(candidate => candidate.id === featureId)
    if (feature?.kind !== 'sketch') continue
    const reports = (result?.[featureId] as {
      projection_members?: Record<string, { entities: ProjectionMemberEntity[]; orphans?: string[] }>
    } | undefined)?.projection_members
    const found = freezeRowsForDelete(featureId, feature, mutation.targets, reports)
    if (found !== undefined) rows.push(...found)
    empty.push(...projectionsFreezingNothing(featureId, feature, mutation.targets, reports))
  }
  const frozen = rows.length > 0 ? { ...mutation, materialize: rows } : mutation
  return empty.length > 0 ? { mutation: frozen, frozenNothing: empty } : { mutation: frozen }
}

/** Fill a drive `freeze_projection` of a face projection with the member rows
 *  the last solve derived, the headless twin of the editor's published-solve
 *  payload. A single-entity projection needs no rows; an unresolved face keeps
 *  the mutation bare so the applier's named refusal is what the step reports. */
function withFreezeMaterialize(
  mutation: Mutation,
  doc: PartDoc | null,
  result: BuildResponse['result'] | undefined,
): Mutation {
  if (mutation.type !== 'freeze_projection' || mutation.materialize !== undefined || doc === null) {
    return mutation
  }
  const feature = (doc.features ?? []).find(candidate => candidate.id === mutation.featureId)
  if (feature?.kind !== 'sketch') return mutation
  const constraints = feature.constraints ?? []
  const target = mutation.target
  const constraint = constraints.find(c => c.id === target && c.kind === 'projection')
    ?? constraints.find(c => c.kind === 'projection' && c.target === projectionTargetRef(target))
    ?? constraints.find(c => c.kind === 'projection' && c.target === undefined
      && Object.values(c.members ?? {}).includes(target))
  if (constraint === undefined || constraint.target !== undefined) return mutation
  const reports = (result?.[feature.id] as {
    projection_members?: Record<string, { entities: ProjectionMemberEntity[]; orphans?: string[] }>
  } | undefined)?.projection_members
  const rows = freezeRowsForDelete(feature.id, feature, [`constraint:${feature.id}:${constraint.id}`], reports)
  return rows === undefined ? mutation : { ...mutation, materialize: rows }
}

export function createHeadlessPart(opts: HeadlessPartOptions): HeadlessPart {
  const docId = opts.docId ?? 'headless'
  // The ids this call's files map supplies, fixed for the session's lifetime
  // like the bytes themselves: an import_dxf `file` step may only name one.
  const fileIds = opts.files === undefined ? null : new Set(opts.files.keys())
  // The session owns the working copy; the caller's document stays the
  // baseline it passed (the old session also applied to clones).
  const docBox: { current: PartDoc | null } = { current: structuredClone(opts.doc) }
  const solveResultsBox: { current: Record<string, SketchData> } = { current: {} }
  // What the last settle published per feature, by id: the browser adapter
  // fills the session's SketchData map here, and headlessly the kernel's own
  // answer is what a caller checking a document against the user's view needs,
  // so it is kept whole instead of reduced to a result object. Cleared before
  // each solve so a failed rebuild cannot leave the previous outcome standing
  // as if it described the current document.
  const outcomesBox: { current: Record<string, FeatureOutcome> } = { current: {} }
  const partsBox: { current: string[] | null } = { current: null }
  const responseBox: { current: Awaited<ReturnType<typeof solveLocally>> } = { current: null }
  const settleNoteBox: { current: FeatureNote | null } = { current: null }
  // Kept per run, not per solve: a run solves several times, and a removal at
  // an early flush is still news when the reply is written.
  const removalNotesBox: { current: FeatureNote[] } = { current: [] }
  const validationBox: { current: RebuildValidation | null } = { current: null }
  const solvedBox = { current: false }
  // The edit-session facts the browser editor would keep in editorState. An
  // open edit pins the solve rollback at the edited feature and carries its
  // pick boundary; closing it restores the parked document rollback.
  const editorFacts: {
    editingFeatureId: string | null
    rollbackPosition: number | null
    pickBoundary: number | null
  } = { editingFeatureId: null, rollbackPosition: null, pickBoundary: null }
  // A run that uses edit steps models the browser's edit-session solves: one
  // build per request, applied once, never the headless settle loop. Otherwise
  // the headless reply would hide a first-pass edit-exit defect the user sees.
  let singlePassSolve = false
  const dirtyFacts = { dirty: false, saves: 0, savedHash: null as number | null }
  // The session is created after this closure (it is the solve scheduler's
  // owner), but `reSolve` only runs after it exists.
  const sessionRef: { current: DocSession | null } = { current: null }

  const reSolve: ReSolveFn = async (doc, solveOpts?: SolveOptions) => {
    // The engine version this solve is based on. The write-back is a typed,
    // non-recording apply and refuses to overwrite a document edited since.
    const baseVersion = sessionRef.current?.docVersion() ?? 0
    // Before the call, not after: a faulted or stalled solve still attempted an
    // answer for this document, and the cutoff decides whether the reply may
    // name the missing verdicts at all.
    solvedBox.current = true
    outcomesBox.current = {}
    settleNoteBox.current = null
    // The body set belongs to the response being replaced: a faulted re-solve
    // must not leave the previous document's live set to be reported as this
    // one's.
    partsBox.current = null
    // A failed or faulted solve must not leave the previous response standing:
    // featureMeasures and featureFrames read it against the CURRENT document, so
    // pairing the old frames with a document edited since would report a plane
    // that solve never reached.
    responseBox.current = null
    validationBox.current = null
    // The solve payload and the write-back see one snapshot of the editor FSM
    // for the whole request, as the browser reSolve does at request time.
    const editor: PartSolveEditorState = {
      editingFeatureId: editorFacts.editingFeatureId,
      rollbackPosition: editorFacts.rollbackPosition,
      pickBoundary: editorFacts.pickBoundary,
    }
    const validate = opts.validate === true || solveOpts?.validate === true
    // The reply must describe the document its docHash names, and the write-back
    // can install the solve rounded to the 1e-6 document grid. A sketch solved
    // from that stored seed can land elsewhere (underconstrained, it keeps the
    // grid offset), so the first pass's numbers would describe a document that
    // no longer exists. Settle: solve, write back, and while the write-back
    // installed fresh sketch geometry, solve the written document again. The
    // passes are one scheduler request, so the kernel worker's stall budget
    // covers them exactly as it covers a single solve: a stall is reported by
    // the host as a solve-timeout with the last settled-step checkpoint, not as
    // a refused step. Only the last pass is published. A run using edit steps
    // mirrors the browser's single-pass solve instead.
    let current = doc
    let response: NonNullable<Awaited<ReturnType<typeof solveLocally>>> | null = null
    let stillMoving: string[] = []
    // Not on a drag's solve either, as in the browser: the next solve decides.
    const emptyPolicy = editor.pickBoundary === null && solveOpts?.dragAnchor === undefined
      ? sessionRef.current?.emptyProjectionPolicy() ?? 'leave'
      : 'leave'
    let removal: EmptyProjectionRemoval | null = null
    let passes = singlePassSolve ? 1 : SETTLE_PASSES
    for (let pass = 0; pass < passes; pass++) {
      const payload = partSolvePayload(current, docId, editor)
      const derivedSources = await resolveHeadlessDerivedSources(payload, docId, opts.sources, opts.files)
      const solved = await solveLocally(payload, {
        rollbackPosition: payload.rollback_position,
        pickBoundary: editor.pickBoundary ?? null,
        // The headless drive never supersedes a solve; the abortable driver still
        // yields a macrotask between features so a long build cannot hold the thread.
        shouldAbort: NEVER_ABORT,
        ...(opts.files ? { files: opts.files } : {}),
        ...(derivedSources !== undefined ? { derivedSources } : {}),
        // Only the first pass discards the cache; every settle pass is the
        // incremental build the moved sketch triggers, restoring everything
        // upstream of it from the checkpoint.
        ...(pass === 0 && solveOpts?.bypassCache ? { bypassCache: true } : {}),
        ...(validate ? { validate: true } : {}),
      })
      if (!solved) throw new Error('Local solver unavailable (OCC.js failed to load)')
      response = solved
      // The same write-back the browser adapter applies: bake solved geometry
      // and reconcile part_style. The journal ignores it: its hashes were taken
      // synchronously around the apply, before this write-back landed.
      const written = applySolveToDoc(
        current, solved, editor.editingFeatureId ?? null,
        emptyPolicy === 'leave' ? 'leave' : sessionRef.current?.emptyProjectionPolicy(),
      )
      current = written.doc
      stillMoving = written.movedFeatureIds
      removal = mergeRemovals(removal, written.removal)
      // The browser follows a removal with one more solve, so the single-pass
      // mode that mirrors it does too.
      if (singlePassSolve && written.removal !== null && pass + 1 < SETTLE_PASSES) passes = pass + 2
      if (!written.geometryMoved) break
    }
    if (response === null) throw new Error('Local solver unavailable (OCC.js failed to load)')
    validationBox.current = response._validation ?? null
    // The write-back is the one non-recording doc write. The headless path
    // prunes part_style entries for consumed bodies, so it says so; the engine
    // records the derived document without an undo entry.
    // A false answer is a stale write-back: the live document moved after the
    // solve was requested, so the derived document is dropped whole. Only a
    // host with no session (a unit double) installs it directly.
    const applied = sessionRef.current?.applyDerived(current, baseVersion, true, removal?.mutation ?? null)
    if (applied === undefined) docBox.current = current
    if (applied === true && removal !== null) {
      removalNotesBox.current.push({
        ids: Object.keys(removal.mutation.features),
        text: removedProjectionsNotice(removal.removed),
      })
    }
    outcomesBox.current = readSolveOutcomes(response.result)
    responseBox.current = response
    // The live body set of this solve, recorded before any later feature or
    // write-back: this is what the reply summary reports, not the accumulated
    // part_style keys and not the render map (which drops a body whose
    // tessellation failed while the solve still holds it).
    partsBox.current = finalLivePartIds(response)
    if (!singlePassSolve && stillMoving.length > 0) {
      // The cap was hit with the write-back still installing geometry. Report
      // the sketches in feature order; the note alone acknowledges the gap.
      const order = new Map((current.features ?? []).map((feature, index) => [feature.id, index]))
      settleNoteBox.current = {
        ids: [...stillMoving].sort((a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1)),
        text: `solved sketch geometry did not settle on the document grid after ${SETTLE_PASSES} passes; `
          + 'this reply may differ from a re-solve of its docHash at the 1e-6 level',
      }
    }
  }

  const solve = createDeferredSolveScheduler(createWorkerSolveScheduler(() => reSolve))

  const session = createDocSession({
    cloneDoc: cloneDocForUndo,
    doc: {
      get: () => docBox.current,
      set: next => { docBox.current = next },
    },
    solve,
    solveResults: {
      get: () => solveResultsBox.current,
      set: next => { solveResultsBox.current = next },
    },
    editorFacts: () => ({
      editingFeatureId: editorFacts.editingFeatureId,
      rollbackPosition: editorFacts.rollbackPosition,
    }),
    dirtyFacts: () => dirtyFacts,
    docId,
    // A face projection is added with the members the last solve derived from
    // the solved bodies; the headless host answers from its own response box.
    projectionBoundary: faceBoundaryFromParts(
      () => responseBox.current?.bodies as Record<string, FaceBoundaryPartLike> | undefined,
      query => {
        const state = responseBox.current?._build_state
        return (state == null ? null : finalRepoOf(state))?.liveCapQuery(query) ?? query
      },
    ),
    projectionResolves: partProjectionResolveCheck(() => responseBox.current),
    ...(opts.journal && { journal: journalSink(opts.journal) }),
  })
  sessionRef.current = session

  // Command-driven adds take the first free `${kind}_<n>` in the live document,
  // not a counter that restarts with each `run` call: a script split across
  // calls can then never mint `extrude_1` twice. Scripts that need exact ids
  // use explicit mutation steps instead.
  const nextFeatureId = (kind: string): { id: string; label: string } => {
    const held = new Set((docBox.current?.features ?? []).map(f => f.id))
    let n = 1
    while (held.has(`${kind}_${n}`)) n++
    return { id: `${kind}_${n}`, label: `${kind} ${n}` }
  }

  const commandState = createHeadlessCommandState()
  const context: PartCommandContext = {
    editor: 'part',
    session,
    state: () => commandState,
    undo: () => { session.undo() },
    redo: () => { session.redo() },
    deleteSelectedFeatures: () => {
      // The page handler folds a mixed sketch and 3D selection through several
      // stores; v1 has no headless equivalent, so it refuses rather than
      // silently reporting an ok that deleted nothing.
      return { ok: false, code: 'unsupported', message: 'delete_selected is not supported headlessly yet; use mutation steps' }
    },
    toggleSketchPlaneVisibility: () => { session.execute({ type: 'toggle_sketch_plane_visibility' }) },
    togglePlaneVisibility: () => { session.execute({ type: 'toggle_plane_visibility' }) },
    // No camera headlessly, so Home has nothing to frame; the drawing fit_sheet
    // context does the same.
    homeView: () => {},
    toggleSheetView: () => {
      const doc = session.getDoc()
      const starts = (doc?.features ?? []).filter(f => f.kind === 'sheet_metal_start')
      if (starts.length !== 1) {
        return { ok: false, code: 'unsupported', message: 'no single sheet to toggle flat view' }
      }
      const start = starts[0] as { id: string; sheet_view?: string }
      session.execute({
        type: 'set_sheet_view', featureId: start.id, view: start.sheet_view === 'flat' ? 'folded' : 'flat',
      })
    },
    hasSheetMetal: () => hasSheetMetal(session.getDoc()?.features ?? []),
    projectSelection: () => false,
    openDerivePicker: () => {},
    addFeature: (kind, extra) => {
      const next = nextFeatureId(kind)
      return session.execute({
        type: `add_${kind}`,
        featureId: next.id,
        label: next.label,
        ...extra,
      } as Mutation)
    },
    showMessage: (payload) => {
      console.error(`[drive] ${payload.title}: ${payload.message}`)
    },
    reject: (message) => {
      console.error(`[drive] ${message}`)
    },
  }

  const registry = new CommandRegistry<PartCommandContext>(() => context)
  for (const spec of PART_COMMAND_SPECS) registry.register(spec)

  const openEdit = async (featureId: string): Promise<ReturnType<typeof okResult> | ReturnType<typeof errorResult>> => {
    const doc = docBox.current
    if (!doc) return errorResult('no-document', 'no document is open to edit')
    if (editorFacts.editingFeatureId !== null) {
      return errorResult(
        'edit-already-open',
        `an edit is already open for '${editorFacts.editingFeatureId}'; close it before opening another`,
      )
    }
    const features = doc.features ?? []
    const index = features.findIndex(feature => feature.id === featureId)
    if (index < 0) return errorResult('refused', `no feature '${featureId}' to edit`)
    const feature = features[index]
    if (feature.suppressed === true) {
      return errorResult('refused', `${feature.label || 'This feature'} is suppressed. Unsuppress it to edit.`)
    }
    if (solve.owed()) await solve.flush()
    editorFacts.editingFeatureId = featureId
    editorFacts.rollbackPosition = index + 1
    editorFacts.pickBoundary = computeEditPickBoundary(doc, featureId)
    singlePassSolve = true
    session.refreshSolve()
    await solve.flush()
    return okResult()
  }

  const closeEdit = async (): Promise<ReturnType<typeof okResult> | ReturnType<typeof errorResult>> => {
    if (editorFacts.editingFeatureId === null) {
      return errorResult('refused', 'no edit is open to close')
    }
    // The edit-time solve still carries the open edit's rollback and pick
    // boundary; spend it before restoring the parked document rollback.
    if (solve.owed()) await solve.flush()
    editorFacts.editingFeatureId = null
    editorFacts.pickBoundary = null
    const doc = docBox.current
    editorFacts.rollbackPosition = doc && typeof doc.rollback === 'number'
      ? clampRollbackPosition(doc)
      : null
    session.refreshSolve()
    return okResult()
  }

  const run = async (steps: readonly ScriptStep[]): Promise<ScriptRunOutcome> => {
    // This call's own answer, not the session's history: a previous call that
    // solved must not make a refused-only script look solved.
    solvedBox.current = false
    removalNotesBox.current = []
    // Any run carrying edit-session steps mirrors the browser's single-pass
    // solve from its first request, not only after an open succeeds.
    singlePassSolve = steps.some(step => typeof step === 'object' && step !== null && 'edit' in step)
    if (steps.length === 0) {
      // An empty script is the "inspect this document" call: without a request
      // the reply carried generation 0 and no verdicts, so a passed document
      // was never actually solved. `refreshSolve` queues it and `flush` spends
      // it through the base scheduler.
      session.refreshSolve()
      await solve.flush()
      return { ok: true, steps: [] }
    }
    try {
      return await runScript(
        steps,
        async step => {
          if ('edit' in step) {
            return step.edit === 'open' ? openEdit(step.featureId) : closeEdit()
          }
          // Seed each step from the authored document before it and the step
          // itself, and install the source before any handler runs, so internal
          // mints (add_rect, add_ngon, constraint ids) and every apply a command
          // dispatches follow the step. The authored hash ignores the solve
          // write-back, so the seed cannot tell a deferred document from a
          // settled one: the same step mints the same ids under any chunking.
          const seed = stepSeedFor(
            session.authoredHash() ?? authoredHashOf(docBox.current ?? opts.doc),
            step,
          )
          if (opts.journal) opts.journal.beginStep(seed)
          else setIdSource(seededIdSource(seed))
          if ('command' in step) {
            // A command is registry code, not a validated mutation: it may read
            // solved bodies or ask for a solve itself, so it starts from the
            // settled document. Narrowing this needs a test per command family.
            if (solve.owed()) await solve.flush()
            return registry.execute(step.command as CommandName, step.params)
          }
          // A selector pick names geometry the last solve produced, and some
          // mutation handlers read the solved `initial` (a mirror, an offset, a
          // relative move, a dock). Both resolve against the settled document:
          // a solve still owed is spent first, and a run that starts from an
          // unsolved document (a fresh doc, or a chained docHash whose reply
          // carried no bodies) solves once before its first selector step.
          let parts = responseBox.current?.bodies as Record<string, PartResult> | undefined
          // A face projection needs the last solve's body mesh to derive its
          // member ids, and a body-query projection resolves only against that
          // same solve. A delete of a face projection needs the settled face too,
          // so its freeze rows are the current members, not the previous solve's.
          const needsParts = usesSelectionAid(step.mutation) || isFaceProjectionStep(step.mutation)
            || hasBrepConstraintTarget(step.mutation)
          const needsSettled = usesSettledSketchGeometry(step.mutation, docBox.current)
          if (needsParts || needsSettled) {
            if (solve.owed()) {
              await solve.flush()
            } else if ((needsParts || needsSettled) && responseBox.current === null) {
              session.refreshSolve()
              await solve.flush()
            }
            parts = responseBox.current?.bodies as Record<string, PartResult> | undefined
          }
          const aided = resolveSelectionAids(
            step.mutation, parts ?? null,
            responseBox.current?.sheets as Record<string, import('@/kernel/sheet/sheetState').SheetResult> | undefined,
          )
          if (!aided.ok) return { ok: false, code: aided.code, message: aided.message }
          // The trim `at` and extend `end` sugars run their queries on the
          // settled sketch and store the explicit geometry, so the journal
          // never needs WASM.
          const trimmedAid = expandTrimSugar(
            aided.mutation,
            docBox.current,
            featureId => responseBox.current?.result?.[featureId] as Parameters<typeof solvedSketchOf>[1],
          )
          if (!trimmedAid.ok) return { ok: false, code: trimmedAid.code, message: trimmedAid.message }
          const resolved = expandExtendSugar(
            trimmedAid.mutation,
            docBox.current,
            featureId => responseBox.current?.result?.[featureId] as Parameters<typeof solvedSketchOf>[1],
          )
          if (!resolved.ok) return { ok: false, code: resolved.code, message: resolved.message }
          // The script carries untyped JSON; validate before the cast so a typo
          // is a named step failure and the doc stays as it was. The live doc lets
          // the value rules refuse a duplicate id or a delete target that names
          // nothing instead of reporting an ok that changed nothing.
          const validated = validateMutation(resolved.mutation, {
            doc: docBox.current,
            fileIds,
            ...(responseBox.current !== null && {
              solveResults: responseBox.current.result as SolveResultsByFeature,
            }),
          })
          if (!validated.ok) return { ok: false, code: validated.error.code, message: validated.error.message }
          // A `file` is resolved after the boundary checked the id against this
          // call's map, and before the session: the journal and undo see the same
          // content an inline step would have carried. The same parse supplies
          // the layer rows the step reply reports.
          const importable = resolveDxfFile(validated.mutation, opts.files, docBox.current)
          if (!importable.ok) return { ok: false, code: importable.code, message: importable.message }
          // A body operand of add_constraint expands into the projection the
          // editor plans and the row over it, in one execution (one undo entry).
          const operands = expandBrepConstraintOperands(
            importable.mutation, docBox.current, parts ?? null,
            featureId => {
              const result = responseBox.current?.result?.[featureId] as
                { plane_transform?: { rotation: number[]; origin: number[] } } | undefined
              if (result?.plane_transform !== undefined) return frameFromPlaneTransform(result.plane_transform)
              const feature = docBox.current?.features?.find(candidate => candidate.id === featureId)
              const builtin = feature?.kind === 'sketch' && feature.plane
                ? builtinPlaneTransform(feature.plane)
                : null
              return builtin === null ? null : frameFromPlaneTransform(builtin)
            },
          )
          if (!operands.ok) return errorResult('refused', operands.message)
          if (operands.mutations.length > 1) {
            try {
              return session.executeGroup(operands.mutations)
            } catch (e) {
              if (!(e instanceof MutationRefusal)) throw e
              return errorResult('refused', e.message)
            }
          }
          const projected = withProjectionFreeze(operands.mutations[0], docBox.current, responseBox.current?.result)
          // A face freeze records the member rows from the settle the step
          // flushed above, so a journal replay writes the same bytes without a
          // live solve.
          const mutation = projected.mutation.type === 'freeze_projection'
            ? withFreezeMaterialize(projected.mutation, docBox.current, responseBox.current?.result)
            : projected.mutation
          // The downstream-projection note reads the rows before the delete:
          // afterwards the source is gone and the note has nothing to name.
          const dependents = mutation.type === 'delete' && docBox.current !== null
            ? projectionDependentsReport(docBox.current, mutation.targets)
            : null
          const beforeApply = docBox.current
          let applied
          try {
            applied = session.execute(mutation)
          } catch (e) {
            // The applier's named refusal is a step failure, not a thrown
            // crash: a script learns which target could not freeze.
            if (!(e instanceof MutationRefusal)) throw e
            return errorResult('refused', e.message)
          }
          const noteParts: string[] = []
          const noteIds: string[] = []
          const alias = patternAliasNote(mutation) ?? instanceSketchAliasNote(mutation)
          if (alias !== null && applied.ok && 'featureId' in mutation) {
            noteParts.push(alias)
            if (!noteIds.includes(mutation.featureId)) noteIds.push(mutation.featureId)
          }
          const throughAll = applied.ok ? throughAllDistanceNote(mutation, docBox.current) : null
          if (throughAll !== null) {
            noteParts.push(throughAll)
            if ('featureId' in mutation && !noteIds.includes(mutation.featureId)) noteIds.push(mutation.featureId)
          }
          if (projected.frozenNothing !== undefined && applied.ok) {
            noteParts.push(projectionNotFrozenMessage(projected.frozenNothing))
            for (const target of mutation.type === 'delete' ? mutation.targets : []) {
              const [kind, featureId] = target.split(':')
              if (kind === 'constraint' && featureId !== undefined && !noteIds.includes(featureId)) {
                noteIds.push(featureId)
              }
            }
          }
          if (dependents !== null && applied.ok) {
            noteParts.push(dependents.text)
            for (const id of dependents.ids) if (!noteIds.includes(id)) noteIds.push(id)
          }
          const trimmed = applied.ok ? trimStepNote(mutation, beforeApply, docBox.current) : null
          if (trimmed !== null && 'featureId' in mutation) {
            noteParts.push(trimmed)
            if (!noteIds.includes(mutation.featureId)) noteIds.push(mutation.featureId)
          }
          const extended = applied.ok ? extendStepNote(mutation, beforeApply, docBox.current) : null
          if (extended !== null && 'featureId' in mutation) {
            noteParts.push(extended)
            if (!noteIds.includes(mutation.featureId)) noteIds.push(mutation.featureId)
          }
          const noted = noteParts.length > 0
            ? { ...applied, note: noteParts.join(' '), noteIds }
            : applied
          // A refused filter is a no-op: the step says no-change instead of
          // reporting layer rows for an import that did not happen.
          return importable.reply !== null && noted.ok && noted.noOp !== true
            ? { ...noted, ...importable.reply }
            : noted
        },
        async (outcomes: readonly ScriptStepOutcome[]) => {
          // A deferred request is not pending yet, so this only drains a solve
          // the step flushed itself; the checkpoint describes the document the
          // step left, and a stall in the next step reports that prefix.
          await solve.idle()
          const doc = docBox.current
          if (doc === null) return
          opts.onStepSettled?.({
            doc,
            bodies: partsBox.current,
            solve: solve.state(),
            // A snapshot: the runner keeps pushing onto its own array, and a
            // consumer that holds this checkpoint must not see later steps.
            steps: [...outcomes],
          })
          // Hand the event loop one turn between drive steps so a script cannot
          // hold the thread (and the host's stall budget) across the whole run.
          await nextMacrotask()
        },
      )
    } finally {
      // Every reply is built from a settled document; a solve still owed would
      // report the authored state. A refused-only script owes nothing, so this
      // is a no-op there; the run caller decides whether to ask for the input
      // document's verdict (runHeadless does).
      if (solve.owed()) await solve.flush()
    }
  }

  return {
    session,
    registry,
    solve,
    getDoc: () => docBox.current,
    bodyIds: () => partsBox.current,
    solveOutcomes: () => outcomesBox.current,
    solveAttempted: () => solvedBox.current,
    featureFrames: opts => responseBox.current === null
      ? null
      : featureFrames(docBox.current, responseBox.current.result, opts),
    featureCurves: () => responseBox.current === null
      ? null
      : featureCurves(docBox.current, responseBox.current.result),
    // Derived rather than stored: the status view and the outcome view cannot
    // disagree about which features the last settle reached.
    solveStatuses: () => Object.fromEntries(
      Object.entries(outcomesBox.current).map(([id, outcome]) => [id, outcome.status]),
    ),
    settleNote: () => settleNoteBox.current,
    removalNotes: () => removalNotesBox.current,
    validation: () => validationBox.current,
    featureMeasures: () => responseBox.current === null
      ? Promise.resolve(null)
      : measureSolveFeatures(responseBox.current),
    // The headless settle: replay calls this between entries and expects the
    // document baked for the next one, so it spends an owed solve first. The
    // run loop awaits `solve.idle` directly and keeps its deferral.
    idle: async () => {
      await solve.flush()
      await solve.idle()
    },
    run,
  }
}

// Re-exported so the CLI imports one module for the whole headless story.
export { applySolveToDoc, partSolvePayload } from '@/drive/solveWriteBack'
export { getCommandJournal } from '@/drive/journal'
