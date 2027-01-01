/**
 * Main-thread client for the solver Worker. Drop-in replacement for the
 * in-process `solveLocally` from `useSolver`'s view: same `(spec, options) ->
 * BuildResponse | null` shape, but the work runs off-thread so a long solve
 * never freezes the UI.
 *
 * The Worker owns the real `_build_state` (OCC handles + checkpoint cache);
 * the main thread never reads it, so responses arrive without it and this
 * client fills a deeply-frozen empty placeholder to satisfy the `BuildResponse`
 * type. The placeholder is shared by reference into every result, so it must
 * stay empty and immutable.
 *
 * Crash handling: a Worker-level error rejects every in-flight solve and drops
 * the Worker; the next solve respawns it and rebuilds from feature 0 (the
 * document lives in main-thread JS, so no user work is lost). A crash arms a
 * short cooldown that suppresses further respawns for CRASH_COOLDOWN_MS, so a
 * drag burst over a trapping doc spins at most one Worker per window; the solve
 * after the cooldown respawns normally. Solve and bundle builds are the
 * burst-driven kinds (drag solves, and the drag-driven assembly relays the
 * anchor worker fires per part) and both ride the cooldown; exports and
 * assembly exports are deliberate single clicks and bypass it, respawning at
 * once.
 *
 * Hang handling: some OCC operations (notably ShapeUpgrade_UnifySameDomain's
 * face merge on self-overlapping geometry, e.g. a circular pattern whose axis runs
 * through the source body) can spin forever inside the WASM engine rather than
 * throw. That loop is synchronous and un-interruptible from JS, so the only way
 * to recover is to kill the Worker -- and the ONLY thing that kills it is the
 * user pressing cancel (`cancelSolver`, surfaced by the solver overlay after a
 * few seconds of solving). There is deliberately no automatic ceiling: a legit
 * heavy solve and a hung one are indistinguishable from here, and every fixed
 * ceiling either kills the honest solve or waits so long it may as well not
 * exist. The user can tell them apart, so the user decides.
 *
 * The watchdog machinery is kept intact behind `solveTimeoutMs` (Infinity in
 * production, lowered by `setSolverTimeoutForTest`) so the drop-and-respawn path
 * stays covered by tests and can be re-armed by setting a ceiling -- nothing
 * else has to change to bring it back. When armed it bounds the gap between
 * the Worker's feature progress marks (featureProgress.ts), not the request,
 * and its rejection names the feature of the last mark (`solve timed out after
 * 30 s in feature ex2`), a real failure the error banner shows. The MCP kernel
 * host (drive/kernelHost.ts) arms the same rule with SOLVE_STALL_BUDGET_MS.
 */

import { noteWorkerError } from '@/recovery/crashReports'
import type { BuildResponse } from '../builder'
import type { BuildState } from '../types3d'
import type {
  SolveRequestOptions, SolveOkResponse,
  ExportRequestOptions, ExportOkResponse, WorkerRequest,
  BundleOkResponse,
  MeasureOkResponse, MeasureOp, MeasurePickRef, MeasureSet, MeasureExtra,
  MeasureAssemblyPick, MeasureAssemblyPart,
  SplitStepOkResponse, ProbeStepOkResponse,
  FlatMeshOkResponse,
  FlatDxfOkResponse,
  ProjectViewsOkResponse,
  SolverWorkerMessage,
  OccProgressMessage,
  FeatureProgressMessage,
  AssemblyExportPartSpec,
  FileBytes,
} from './solverProtocol'
import type { PartBundle } from '../partBundle'
import type { Vec3 } from '@/utils/vec3'
import { solveTimeoutMessage } from '../featureProgress'
import { applyOccLoadProgress, resetOccLoadProgress } from '../occ/loadProgress'
import { markSolverStarted, markSolverReady } from './kernelReady'
import { occLogEchoEnabled, subscribeOccLogEcho } from '../occ/occLog'
import {
  clearRunningFeature, markRunningFeature, setSolveQueued,
} from './solveProgress'

/** Minimal Worker surface used here; lets tests inject a fake. */
export interface SolverWorkerLike {
  postMessage(msg: WorkerRequest): void
  onmessage: ((e: { data: SolverWorkerMessage }) => void) | null
  onerror: ((e: unknown) => void) | null
  terminate(): void
}

// Shared by reference into every solve result, so it must stay empty and
// immutable: the nested freeze makes an accidental mutation throw in strict
// mode instead of silently corrupting every placeholder. The cast only widens
// the (shallow) `Readonly<BuildState>` type; the runtime object is frozen at
// every level.
export const EMPTY_BUILD_STATE: Readonly<BuildState> = Object.freeze({
  feature_order: Object.freeze([] as string[]),
  checkpoints: Object.freeze({}),
}) as Readonly<BuildState>

/** Successful response carrying the value to extract for an in-flight request. */
type OkResponse = SolveOkResponse | ExportOkResponse | BundleOkResponse | MeasureOkResponse | SplitStepOkResponse | ProbeStepOkResponse | FlatMeshOkResponse | FlatDxfOkResponse | ProjectViewsOkResponse

// One in-flight request. `resolve` already closes over the per-request extractor
// (solve fills `_build_state`, export pulls bytes), so the shared dispatcher in
// `onMessage` stays request-shape agnostic.
interface Pending {
  resolve: (res: OkResponse) => void
  reject: (e: unknown) => void
  timer: ReturnType<typeof setTimeout> | null
  // A live-document solve: the only lane whose queue the indicator reports.
  solve: boolean
}

// Watchdog ceiling for a single Worker request. Infinity disables the automated
// timeout, which is the production setting -- see the header on why cancelling is
// the user's call. Tests lower it via setSolverTimeoutForTest(). The Infinity
// case must skip the timer entirely rather than pass it through:
// `setTimeout(fn, Infinity)` is spec-equivalent to `setTimeout(fn, 0)`, which
// would kill every request immediately.
let solveTimeoutMs = Infinity

// Crash cooldown window: after a Worker trap, refuse to respawn for this long.
// Only a crash sets the timestamp; cancels and watchdog timeouts do not (the
// user or the per-request ceiling already made that call) and clear a cooldown
// a crash armed earlier. Solve and bundle builds ride the gate (both are burst-
// driven: drag solves, and the drag-driven assembly relays the anchor worker
// fires per part); exports and assembly exports are deliberate single clicks
// and bypass it, respawning at once. Tests lower the window via
// setSolverCrashBackoffForTest().
const CRASH_COOLDOWN_MS = 2000
let crashCooldownMs = CRASH_COOLDOWN_MS
let workerCrashAt = 0  // Date.now() of the last Worker trap; 0 = no crash yet

function defaultFactory(): SolverWorkerLike | null {
  try {
    if (typeof Worker === 'undefined') return null
    return new Worker(new URL('./solverWorker.ts', import.meta.url), {
      type: 'module',
    }) as unknown as SolverWorkerLike
  } catch {
    return null
  }
}

let workerFactory: () => SolverWorkerLike | null = defaultFactory
let worker: SolverWorkerLike | null = null
// Readiness tracking for the splash gate: OCC load finished (ready/failed) and
// the worker's sketch wasm preload finished (kernelReady broadcast).
let occFinished = false
let kernelReadyReceived = false
let nextId = 1
// Solve and export share the id counter, so an id lives in exactly one entry.
const pending = new Map<number, Pending>()
// Unsettled solve requests. More than one means a newer solve is queued behind
// the running one (the Worker's solve lane keeps only the newest), which is the
// one moment the indicator can say the user's edit is next.
let pendingSolveCount = 0

function publishSolveQueue(): void {
  setSolveQueued(pendingSolveCount > 1)
}

// File ids whose bytes the live worker has already absorbed live in
// workerFiles.ts, so callers that only need to know what still requires a
// storage read do not have to import this module.
import { clearWorkerFileIds, fileDelta, markFilesSent } from './workerFiles'

// The feature the running job last announced (featureProgress.ts), so a
// watchdog kill can say where the solve stuck. Any reply ends the job it
// belonged to, so it is cleared there: a mark never names a later solve.
let lastFeatureId: string | null = null

// Predicates rather than inline checks, so the negative branch narrows to the
// response union (a compound condition does not narrow on its own).
function isOccProgress(res: SolverWorkerMessage): res is OccProgressMessage {
  return 'kind' in res && res.kind === 'occProgress'
}
function isFeatureProgress(res: SolverWorkerMessage): res is FeatureProgressMessage {
  return 'kind' in res && res.kind === 'featureProgress'
}
function isKernelReadyMsg(res: SolverWorkerMessage): res is { kind: 'kernelReady' } {
  return 'kind' in res && res.kind === 'kernelReady'
}

// The watchdog bounds the gap between feature marks, not the whole request: a
// long document of quick features is honest work. Re-arm every in-flight timer.
function rearmWatchdogs(): void {
  for (const p of pending.values()) {
    if (p.timer === null) continue
    clearTimeout(p.timer)
    p.timer = setTimeout(onTimeout, solveTimeoutMs)
  }
}

function onMessage(e: { data: SolverWorkerMessage }): void {
  const res = e.data
  // Progress broadcasts are not replies: they carry no id and settle nothing.
  // Apply the snapshot and return before the pending lookup.
  if (isOccProgress(res)) {
    applyOccLoadProgress(res.progress)
    if (res.progress.phase === 'ready' || res.progress.phase === 'failed') {
      occFinished = true
      if (kernelReadyReceived) markSolverReady()
    }
    return
  }
  if (isKernelReadyMsg(res)) {
    kernelReadyReceived = true
    if (occFinished) markSolverReady()
    return
  }
  if (isFeatureProgress(res)) {
    lastFeatureId = res.featureId
    // The mark names the feature the running build is in, which the indicator
    // shows once it has lasted a second. A later reply clears it.
    markRunningFeature(res.featureId)
    rearmWatchdogs()
    return
  }
  lastFeatureId = null
  // Any reply ends the request that was running; its feature mark must not
  // survive into the next job.
  clearRunningFeature()
  const p = pending.get(res.id)
  if (!p) return  // stale or already-settled (e.g. after a crash drained pending)
  if (p.timer) clearTimeout(p.timer)
  pending.delete(res.id)
  if (p.solve) {
    pendingSolveCount = Math.max(0, pendingSolveCount - 1)
    publishSolveQueue()
  }
  if (!res.ok) {
    p.reject(new Error(res.error ?? 'worker returned an error response'))
    return
  }
  p.resolve(res)
}

// Fail every in-flight request and drop the Worker; the next request respawns a
// fresh one that rebuilds from feature 0 (the document lives in main-thread JS,
// so no user work is lost). Shared by the crash trap and the hang watchdog.
function dropWorker(err: Error): void {
  for (const p of pending.values()) {
    if (p.timer) clearTimeout(p.timer)
    p.reject(err)
  }
  pending.clear()
  pendingSolveCount = 0
  worker?.terminate()
  worker = null
  lastFeatureId = null
  clearRunningFeature()
  publishSolveQueue()
  // A respawned worker has no cached bytes, so the next request must resend
  // everything it needs.
  clearWorkerFileIds()
  // The dropped Worker took its OCC load state with it; a new one restarts the
  // load and reports from zero.
  resetOccLoadProgress()
  occFinished = false
  kernelReadyReceived = false
}

function onError(event: unknown): void {
  // A hard Worker trap loses the checkpoint cache. Arm the respawn cooldown so
  // a burst of reSolves over the same trapping doc does not spawn one Worker
  // per request (see the header).
  workerCrashAt = Date.now()
  // A worker trap never reaches window.onerror, so the crash report is written
  // here, carrying the live editor's doc and mutation tail when one is open.
  noteWorkerError('solver worker', event)
  dropWorker(new Error('solver worker crashed'))
}

function onTimeout(): void {
  // A request outran the watchdog: the Worker is presumed stuck in an
  // un-interruptible synchronous loop (see the file header). Killing it is the
  // only recovery. The cooldown clear below is defensive: a crash's dropWorker
  // already cleared the watchdog timers, so no timeout can fire inside a window
  // a crash armed (and production never arms the watchdog at all). It stays to
  // match the documented intent that only a crash sets the timestamp.
  dropWorker(new Error(solveTimeoutMessage(solveTimeoutMs, lastFeatureId)))
  workerCrashAt = 0
}

/** User-initiated cancel: kill the Worker so any in-flight solve is rejected. */
export function cancelSolver(): void {
  // The cooldown clear below is defensive: a backoff rejection is synchronous,
  // so while a window is armed the overlay never paints a cancel button and no
  // user cancel can land here. It stays to match the documented intent that
  // only a crash sets the timestamp (and exports pending in the window remain
  // cancellable).
  dropWorker(new Error('solve cancelled'))
  workerCrashAt = 0
}

function ensureWorker(): SolverWorkerLike | null {
  if (worker) return worker
  const w = workerFactory()
  if (!w) return null
  w.onmessage = onMessage
  w.onerror = onError
  worker = w
  // The Worker starts quiet; hand it the live toggle only when it is on, so the
  // common off path sends no message ahead of the first request.
  if (occLogEchoEnabled()) w.postMessage({ kind: 'init', occLog: true })
  return worker
}

// A live toggle after spawn must reach the Worker too: it has no store, so the
// client relays each change as the same init message. The callback rides the
// kernel's own echo subscription, keeping this client free of store imports.
subscribeOccLogEcho((enabled) => {
  if (worker) worker.postMessage({ kind: 'init', occLog: enabled })
})

/**
 * Spawn the Worker ahead of any request. The Worker starts its OCC and sketch
 * wasm load on spawn (see solverWorker's preloadWorkerWasm), so calling this at
 * app startup moves that cost off the first document open. Idempotent: a live
 * Worker is kept. A Worker dropped later respawns on the next request as usual.
 */
export function warmSolverWorker(): void {
  markSolverStarted()
  const w = ensureWorker()
  if (!w) markSolverReady()
}

/**
 * Post a request to the Worker and resolve once its reply arrives. `extract`
 * pulls the caller's value out of the successful response and must be pure (a
 * field read): it runs after the pending entry is deleted, so a throw would
 * otherwise leave the promise unsettled. Any throw is converted to a rejection.
 * Resolves `null` when no Worker can be created (caller surfaces "local solver
 * unavailable"). `bypassCrashBackoff` skips the cooldown gate: deliberate single
 * clicks (export, assembly export) must respawn at once; solve and bundle
 * builds are burst-driven and ride the drag-burst cooldown.
 * `spawnIfMissing` false is the measurement's rule: a readout is never worth a
 * Worker respawn, so a dropped Worker answers null and the next solve starts
 * one when it needs to.
 */
function sendRequest<T>(
  buildMsg: (id: number) => WorkerRequest,
  extract: (res: OkResponse) => T,
  bypassCrashBackoff = false,
  spawnIfMissing = true,
  solveLane = false,
): Promise<T | null> {
  if (!spawnIfMissing && (worker === null || (workerCrashAt !== 0 && Date.now() - workerCrashAt < crashCooldownMs))) {
    return Promise.resolve(null)
  }
  if (!bypassCrashBackoff && workerCrashAt !== 0 && Date.now() - workerCrashAt < crashCooldownMs) {
    // The last Worker trap is still inside the cooldown: spawning a fresh one
    // now just rebuilds from feature 0 and traps again. Reject instead so a
    // drag burst over a trapping doc pays one respawn per window.
    return Promise.reject(new Error('solver worker crashed (backoff)'))
  }
  const w = ensureWorker()
  if (!w) return Promise.resolve(null)
  const id = nextId++
  return new Promise<T | null>((resolve, reject) => {
    const msg = buildMsg(id)
    // Post before registering the pending entry: a throw here (a non-cloneable
    // payload, or a worker that died between ensureWorker and the post) must
    // reject the promise rather than leak an entry that can never settle. The
    // reply cannot arrive before the set below anyway - onmessage is a
    // macrotask and this code runs without yielding.
    try {
      w.postMessage(msg)
    } catch (e) {
      reject(e)
      return
    }
    // The bytes are only now known to be with the worker: commit the ids so the
    // next request in this generation may omit them. A throw above leaves them
    // unmarked, so a retry still carries them.
    if ('files' in msg) markFilesSent(msg.files)
    const timer = isFinite(solveTimeoutMs) ? setTimeout(onTimeout, solveTimeoutMs) : null
    pending.set(id, {
      resolve: (res) => {
        try {
          resolve(extract(res))
        } catch (e) {
          reject(e)
        }
      },
      reject,
      timer,
      solve: solveLane,
    })
    if (solveLane) {
      pendingSolveCount++
      publishSolveQueue()
    }
  })
}

/**
 * Solve a document on the Worker. Returns the `BuildResponse` on success, or
 * `null` when the Worker can't be created or OCC.js is unavailable inside it
 * (caller surfaces "local solver unavailable").
 */
export function solveViaWorker(
  spec: Record<string, unknown>,
  options: SolveRequestOptions = {},
  files?: FileBytes,
  derivedSources?: import('../derivedSourceTypes').DerivedSourceRequest[],
): Promise<BuildResponse | null> {
  return sendRequest(
    (id) => ({
      id, kind: 'solve', spec, options, files: fileDelta(files),
      ...(derivedSources !== undefined && derivedSources.length > 0 && { derivedSources }),
    }),
    (res) => {
      const payload = (res as SolveOkResponse).payload
      return payload === null ? null : { ...payload, _build_state: EMPTY_BUILD_STATE }
    },
    false,
    true,
    true,  // solve lane: a second one queues behind the running solve
  )
}

/**
 * Build + serialise a document to STEP/STL bytes on the Worker. Returns the
 * bytes, or `null` when the Worker can't be created, OCC.js is unavailable, or
 * the document produced no solid body (caller surfaces an error notice).
 */
export function exportViaWorker(
  spec: Record<string, unknown>,
  options: ExportRequestOptions,
  files?: FileBytes,
  derivedSources?: import('../derivedSourceTypes').DerivedSourceRequest[],
): Promise<Uint8Array | null> {
  return sendRequest(
    (id) => ({
      id, kind: 'export', spec, options, files: fileDelta(files),
      ...(derivedSources !== undefined && derivedSources.length > 0 && { derivedSources }),
    }),
    (res) => (res as ExportOkResponse).bytes,
    true,  // user-paced single click: bypass the crash cooldown (unlike solve/buildBundle)
  )
}

/**
 * Build every part of an assembly on the Worker, place each at its solved
 * transform, and serialise the compound to STEP/STL bytes. Returns `null` when
 * the Worker can't be created, OCC.js is unavailable, or no part produced a
 * solid body (caller surfaces an error notice).
 */
export function exportAssemblyViaWorker(
  parts: AssemblyExportPartSpec[],
  options: ExportRequestOptions,
  files?: FileBytes,
): Promise<Uint8Array | null> {
  return sendRequest(
    (id) => ({ id, kind: 'exportAssembly', parts, options, files: fileDelta(files) }),
    (res) => (res as ExportOkResponse).bytes,
    true,  // user-paced single click: bypass the crash cooldown (unlike solve/buildBundle)
  )
}

/**
 * Build a `PartBundle` (meshes + edges + anchors) for a part document on the OCC
 * bundle-builder worker. The anchor solver worker cannot reach OCC itself, so
 * the main thread relays its cache-miss builds through here.
 */
export function buildBundleViaWorker(
  spec: Record<string, unknown>,
  doc_id: string,
  content_hash: string,
  files?: FileBytes,
  derivedSources?: import('../derivedSourceTypes').DerivedSourceRequest[],
): Promise<PartBundle | null> {
  // Rides the crash cooldown: the anchor worker relays this per solveAssembly,
  // so a drag tick over a trapping part doc fires it in a burst like solve.
  return sendRequest(
    (id) => ({
      id, kind: 'buildBundle', spec, doc_id, content_hash, files: fileDelta(files),
      ...(derivedSources !== undefined && derivedSources.length > 0 && { derivedSources }),
    }),
    (res) => (res as BundleOkResponse).payload,
  )
}

/** One projection job's answer: the DVP buffers and the anchor resolutions. */
export interface ProjectViewsReply {
  generation: string
  projections: (Uint8Array | null)[]
  resolutions: import('../drawing/types').AnchorResolution[]
  notes: import('../drawing/types').ProjectionNote[]
  errors: import('../drawing/types').ProjectionFrameError[]
  ms: number
}

/**
 * Ask the OCC Worker to build a part once and project it into drawing views.
 * The job rides its own Worker lane, so it neither supersedes nor is superseded
 * by a solve. `frames: []` is a resolve-only job, and it shares that lane: a
 * resolve-only job submitted while a full projection is still queued supersedes
 * it. The step-6 host must therefore not queue a resolve-only job behind a
 * queued full projection; send the resolution with the projection, or wait for
 * it to settle. Resolves `null` only when no Worker can be created; a refusal
 * rejects with the Worker's sentence.
 */
export function projectViewsViaWorker(
  spec: Record<string, unknown>,
  generation: string,
  frames: import('../drawing/types').ViewFrame[],
  anchors: import('../drawing/types').RequestAnchor[],
  unitScale: number,
  files?: FileBytes,
  source?: import('../drawing/types').AssemblyProjectionSource,
  derivedSources?: import('../derivedSourceTypes').DerivedSourceRequest[],
): Promise<ProjectViewsReply | null> {
  return sendRequest(
    (id) => ({
      id, kind: 'projectViews', spec, generation, frames, anchors, unitScale, files: fileDelta(files),
      ...(source !== undefined && { source }),
      ...(derivedSources !== undefined && derivedSources.length > 0 && { derivedSources }),
    }),
    (res) => {
      const reply = res as ProjectViewsOkResponse
      return {
        generation: reply.generation,
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes ?? [],
        errors: reply.errors ?? [],
        ms: reply.ms,
      }
    },
    // A drawing projection is a deliberate request, not a drag burst: respawn
    // at once rather than suppress it behind a crash cooldown.
    true,
  )
}

/** One solid of a STEP file, written as its own STEP bytes by the Worker. */
export interface StepSplitReply {
  solids: { bytes: Uint8Array; volume: number }[]
  leftovers: number
}

/**
 * Split a STEP file into one STEP file per solid, for the B2 import. A
 * deliberate single click like an export, so it bypasses the crash cooldown and
 * may spawn the Worker: an import is worth the kernel. Resolves null only when
 * no Worker can be created.
 */
export function splitStepViaWorker(bytes: Uint8Array, scale = 1.0): Promise<StepSplitReply | null> {
  return sendRequest(
    (id) => ({ id, kind: 'splitStep', bytes, scale }),
    (res) => {
      const split = res as SplitStepOkResponse
      return { solids: split.solids, leftovers: split.leftovers }
    },
    true,
  )
}

/** The probe reply: how many material solids a STEP file holds. */
export interface StepProbeReply {
  solidCount: number
  leftovers: number
}

/** Count a STEP file's material solids without writing each solid's bytes.
 *  Resolves null when no Worker can be created. */
export function probeStepViaWorker(bytes: Uint8Array, scale = 1.0): Promise<StepProbeReply | null> {
  return sendRequest(
    (id) => ({ id, kind: 'probeStep', bytes, scale }),
    (res) => {
      const probe = res as ProbeStepOkResponse
      return { solidCount: probe.solidCount, leftovers: probe.leftovers }
    },
    true,
  )
}

/**
 * Ask the Worker for a tracked body's flat 3D mesh (spine, K7). The flat body is
 * never part of a build: it is built on this request from the solve the Worker
 * still holds and cached there. Resolves `null` when no Worker can be created; a
 * refusal rejects with the Worker's sentence, and the caller keeps the folded
 * body.
 */
export function flatMeshViaWorker(partId: string): Promise<import('../sheet/flatMesh').FlatMeshPayload | null> {
  return sendRequest(
    (id) => ({ id, kind: 'flat_mesh', bodyId: partId }),
    (res) => (res as FlatMeshOkResponse).mesh,
  )
}

/**
 * Ask the Worker for one body's flat pattern as DXF bytes (phase 5). The Worker
 * owns the solve and writes the file with the Rust writer for the tracked
 * sheet; the caller downloads the bytes and picks the name.
 */
export function flatDxfViaWorker(
  partId: string,
  opts: { partName: string; bodyName: string; unit: 'mm' | 'inch'; includeBendTable?: boolean },
): Promise<Uint8Array | null> {
  return sendRequest(
    (id) => ({ id, kind: 'flat_dxf', bodyId: partId, ...opts }),
    (res) => (res as FlatDxfOkResponse).bytes,
  )
}

/** One answer to a kernel measurement: document units, plus the witness points
 *  a later dimension line draws between. */
export interface MeasureReply {
  value: number
  extra?: MeasureExtra[]
  points?: [Vec3, Vec3]
  note?: 'overlapping' | 'touching'
}

/**
 * Ask the Worker for a measurement cell the pair table marked `kernel` (a spline
 * edge's length, a clearance, a freeform distance). The query names the solve
 * generation it was asked against, so the Worker either answers from that
 * generation's geometry or refuses by name.
 *
 * Resolves `null` when there is no live Worker: a readout never respawns one.
 * A refusal rejects, which the caller renders as no readout.
 */
export function measureViaWorker(query: {
  generation: string
  set: MeasureSet
  op: MeasureOp
  picks: MeasurePickRef[]
}): Promise<MeasureReply | null> {
  return sendRequest(
    (id) => ({ id, kind: 'measure', ...query }),
    (res) => {
      // The reply kind is fixed by the request; the union it arrives in is the
      // one this client shares with solve, export and bundle.
      if (!('value' in res)) throw new Error('measure reply without a value')
      return {
        value: res.value,
        ...(res.extra !== undefined && { extra: res.extra }),
        ...(res.points !== undefined && { points: res.points }),
        ...(res.note !== undefined && { note: res.note }),
      }
    },
    false,
    // No spawn: a readout is not worth a Worker respawn; the next solve starts
    // one, and until then a measure reads nothing.
    false,
  )
}

/**
 * Ask the OCC worker for an assembly kernel cell (a spline length, a freeform
 * area, an instance clearance). Unlike `measureViaWorker`, the request names
 * the parts and poses it needs, so the worker builds and places them; there is
 * no held assembly generation to go stale against.
 */
export function measureAssemblyViaWorker(
  parts: MeasureAssemblyPart[],
  op: MeasureOp,
  picks: MeasureAssemblyPick[],
  files?: FileBytes,
): Promise<MeasureReply | null> {
  return sendRequest(
    (id) => ({ id, kind: 'measureAssembly', parts, op, picks, files: fileDelta(files) }),
    (res) => {
      if (!('value' in res)) throw new Error('measure reply without a value')
      return {
        value: res.value,
        ...(res.extra !== undefined && { extra: res.extra }),
        ...(res.points !== undefined && { points: res.points }),
        ...(res.note !== undefined && { note: res.note }),
      }
    },
    false,
    // A readout is not worth a Worker respawn; the next solve starts one.
    false,
  )
}

/** @internal test-only: inject a fake Worker factory and reset client state. */
export function setSolverWorkerForTest(
  factory: (() => SolverWorkerLike | null) | null,
): void {
  if (worker) {
    // Detach the old worker's reply path before dropping it: nextId restarts at
    // 1 below, so a late reply from the old generation would otherwise settle
    // the NEW worker's id-1 entry. With the handler detached it is dropped.
    worker.onmessage = null
    worker.terminate()
  }
  worker = null
  for (const p of pending.values()) {
    if (p.timer) clearTimeout(p.timer)
    p.reject(new Error('worker reset by test'))
  }
  pending.clear()
  nextId = 1
  lastFeatureId = null
  pendingSolveCount = 0
  clearRunningFeature()
  publishSolveQueue()
  // The production default, so a test that says nothing about the watchdog gets
  // production behaviour. The timeout suite opts in explicitly.
  solveTimeoutMs = Infinity
  // Same for the crash cooldown: a fresh test starts with no crash recorded and
  // the production window. The backoff suite opts in via setSolverCrashBackoff.
  workerCrashAt = 0
  crashCooldownMs = CRASH_COOLDOWN_MS
  workerFactory = factory ?? defaultFactory
  // A fresh worker (or a fresh test) has no cached bytes.
  clearWorkerFileIds()
  occFinished = false
  kernelReadyReceived = false
  resetOccLoadProgress()
}

/** @internal test-only: override the watchdog ceiling (ms). */
export function setSolverTimeoutForTest(ms: number): void {
  solveTimeoutMs = ms
}

/** @internal test-only: override the crash cooldown window (ms). */
export function setSolverCrashBackoffForTest(ms: number): void {
  crashCooldownMs = ms
}

/** @internal test-only: number of in-flight (unsettled) requests. */
export function getPendingCount(): number {
  return pending.size
}
