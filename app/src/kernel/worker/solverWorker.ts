/**
 * The solver Worker entry: the single dedicated Worker that hosts the TS/WASM
 * kernel off the main thread, so a long solve never freezes the UI.
 *
 * The substance is [[handleSolveRequest]], a pure async function that takes the
 * solve engine as a dependency, so it is unit-tested with a fake engine; the
 * `self` bootstrap at the bottom is the only part that needs a real Worker.
 *
 * The engine ([[solveLocally]]) owns all the un-serializable state (OCC module,
 * HandleTable, last BuildState, cross-solve checkpoint cache) and lives here in
 * the Worker. Only the BuildResponse *minus* `_build_state` crosses back.
 *
 * Crash recovery: on a hard WASM trap the host discards this Worker and
 * respawns it, replaying the document, which lives in main-thread JS. Nothing
 * here persists state the host cannot rebuild from it.
 */

import { solveLocally, exportLocally, exportAssemblyLocally, setOccLoader, preloadOcc, measureGeneration, measureAssemblyPicksLocally, splitStepLocally, probeStepLocally, warmUpLocally, flatMeshLocally, flatDxfLocally, runEphemeralBuild, resolveDerivedSources, type EphemeralBuild, type KernelFeatureContext } from '../solveLocally'
import { lookupOfSources } from '../derivedSourceTypes'
import { projectViews } from '../drawing/projectViews'
import type { WarmUpState } from '../occ/warmUp'
import { loadSolverWasm } from '../../wasm-kernel/solverWasm'
import { isDevBuild } from '../isDevBuild'
import { extractErrorMessage, SolveSuperseded } from '../errors'
import { nextMacrotask } from '../nextMacrotask'
import { inWorker } from '../inWorker'
import { loadOccWorker, resetOccWorker } from '../occ/loadOccWorker'
import { setOccLogEcho } from '../occ/occLog'
import { timePhase } from '../occ/phaseTimer'
import { subscribeOccLoadProgress } from '../occ/loadProgress'
import type {
  SolveRequest, SolveResponse, SolvePayload,
  ExportRequest, ExportResponse, WorkerRequest,
  BundleRequest, BundleResponse,
  ExportAssemblyRequest,
  FileBytes,
  MeasureRequest, MeasureResponse,
  MeasureAssemblyRequest,
  SplitStepRequest, SplitStepResponse, ProbeStepRequest, ProbeStepResponse,
  FlatMeshRequest, FlatMeshResponse,
  FlatDxfRequest, FlatDxfResponse,
  ProjectViewsRequest, ProjectViewsResponse, SolverReply,
  OccProgressMessage,
  FeatureProgressMessage,
  SolverWorkerMessage,
} from './solverProtocol'
import { onFeatureStart } from '../featureProgress'
import { MEASURE_SUPERSEDED, PROJECTION_SUPERSEDED, SUPERSEDED_ERROR } from './solverProtocol'
import { scaleBundleToMillimetres, toPartBundle, type PartBundle } from '../partBundle'
import { lengthUnitOf, partToAssemblyScale } from '@/utils/lengthUnit'
import type { PartResult, PartStyleEntry, SketchData } from '../../types/cad'

// The worker's per-generation import byte cache. The client sends each id's
// bytes once (fileDelta in solverClient); every request this generation then
// sees them here. The cache dies with the worker, which is exactly the lifetime
// the crash contract needs. Never populated from the anchor worker: the anchor
// relay resolves bytes on the main thread and posts them straight to this
// worker's BundleRequest.
const fileCache = new Map<string, Uint8Array>()

function absorbFiles(files: FileBytes | undefined): void {
  if (!files) return
  for (const [id, bytes] of Object.entries(files)) fileCache.set(id, bytes)
}

/** @internal test-only: run one message's files through the cache. */
export function absorbFilesForTest(files: FileBytes | undefined): void {
  absorbFiles(files)
}

/** @internal test-only: the live byte cache, so tests can assert what a
 *  generation has absorbed. */
export function fileCacheForTest(): ReadonlyMap<string, Uint8Array> {
  return fileCache
}

/** @internal test-only: empty the byte cache so tests start from a fresh generation. */
export function clearFileCacheForTest(): void {
  fileCache.clear()
}

/** The engine signature [[handleSolveRequest]] depends on (production: solveLocally). */
type SolveEngine = typeof solveLocally
/** The engine signature [[handleExportRequest]] depends on (production: exportLocally). */
type ExportEngine = typeof exportLocally

export async function handleSolveRequest(
  req: SolveRequest,
  solve: SolveEngine,
  files?: ReadonlyMap<string, Uint8Array>,
  shouldAbort?: () => boolean,
): Promise<SolveResponse> {
  try {
    // Resolve the host's derive source closure in dependency order before the
    // host build starts, in this same serialized job: B's source build finds C
    // already in the worker LRU, and nothing overlaps the host's cache.
    const resolvedSources = req.derivedSources !== undefined && req.derivedSources.length > 0
      ? lookupOfSources(await resolveDerivedSources(req.derivedSources, files))
      : undefined
    const options = {
      ...req.options,
      ...(files ? { files } : {}),
      ...(resolvedSources !== undefined ? { derivedSources: resolvedSources } : {}),
      ...(shouldAbort ? { shouldAbort } : {}),
    }
    const response = await solve(req.spec, options)
    if (!response) {
      // OCC.js unavailable; main thread surfaces "local solver unavailable".
      return { id: req.id, ok: true, payload: null }
    }
    // Strip the Worker-only handle state; it stays here as the checkpoint cache.
    // `pick_bodies` is destructured too, so the spread cannot carry the untyped
    // wire shape past the packed, typed one below.
    const { _build_state, pick_bodies: pickParts, ...rest } = response
    void _build_state
    // The pick world packs only when the solve carried one; both halves are the
    // wire cost the main thread never sees as worker work.
    const payload: SolvePayload = {
      ...rest,
      // `generation` rides through from the engine, which stamps it after the
      // build: everything a measurement may later name is scoped to it.
      bodies: timePhase('wire.pack', () => packParts(rest.bodies)),
      ...(pickParts
        ? { pick_bodies: timePhase('wire.pack', () => packParts(pickParts)) }
        : {}),
    }
    return { id: req.id, ok: true, payload }
  } catch (e) {
    // Stopped for a newer solve: the same benign reply a queued drop gets.
    if (e instanceof SolveSuperseded) return { id: req.id, ok: false, error: SUPERSEDED_ERROR }
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/**
 * Build + serialise a document to STEP/STL bytes Worker-side. The bytes are the
 * only payload; their backing buffer is transferred (zero-copy) back. A `null`
 * result (OCC.js absent or no body) crosses as `bytes: null`.
 */
export async function handleExportRequest(
  req: ExportRequest,
  exportFn: ExportEngine,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<ExportResponse> {
  try {
    const derivedSources = req.derivedSources !== undefined && req.derivedSources.length > 0
      ? lookupOfSources(await resolveDerivedSources(req.derivedSources, files))
      : undefined
    const bytes = derivedSources !== undefined
      ? await exportFn(req.spec, req.options, files, { derivedSources })
      : await exportFn(req.spec, req.options, files)
    return { id: req.id, ok: true, bytes }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The engine signature [[handleMeasureRequest]] depends on (production:
 *  solveLocally.measureGeneration). */
type MeasureEngine = typeof measureGeneration

/**
 * Answer one measurement from the solve the engine still holds. A refusal names
 * why (`measure stale`, `measure unresolved`) and reads nothing on the main
 * thread; it is not a document failure.
 */
export async function handleMeasureRequest(
  req: MeasureRequest,
  measure: MeasureEngine,
): Promise<MeasureResponse> {
  try {
    const result = await measure({
      generation: req.generation,
      set: req.set,
      op: req.op,
      picks: req.picks,
    })
    if (!result.ok) return { id: req.id, ok: false, error: result.error }
    return {
      id: req.id,
      ok: true,
      value: result.value,
      ...(result.extra !== undefined && { extra: result.extra }),
      ...(result.points !== undefined && { points: result.points }),
      ...(result.note !== undefined && { note: result.note }),
    }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The engine signature [[handleMeasureAssemblyRequest]] depends on. */
type MeasureAssemblyEngine = typeof measureAssemblyPicksLocally

/**
 * Answer one assembly kernel cell: the parts are rebuilt and placed per request,
 * because the anchor solver that holds the assembly's meshes has no OCC. The
 * request names its own geometry, so there is no cross-request generation to go
 * stale; the client's selection key drops a reply the user has moved past, and
 * the measure lane drops a queued request a newer one supersedes.
 */
export async function handleMeasureAssemblyRequest(
  req: MeasureAssemblyRequest,
  measure: MeasureAssemblyEngine,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<MeasureResponse> {
  try {
    const result = await measure(req.parts, req.op, req.picks, files)
    if (!result.ok) return { id: req.id, ok: false, error: result.error }
    return {
      id: req.id,
      ok: true,
      value: result.value,
      ...(result.extra !== undefined && { extra: result.extra }),
      ...(result.points !== undefined && { points: result.points }),
      ...(result.note !== undefined && { note: result.note }),
    }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The transferable buffers in an export response (for postMessage's transfer arg). */
export function exportTransferables(res: ExportResponse): Transferable[] {
  return res.ok && res.bytes ? [res.bytes.buffer] : []
}

/** The engine signature [[handleFlatMeshRequest]] depends on (production:
 *  solveLocally.flatMeshLocally). */
type FlatMeshEngine = typeof flatMeshLocally

/**
 * Answer one flat-view request from the solve the Worker still holds. The flat
 * body is built lazily here, never during the build (spine, K7); a refusal is
 * the worker's ordinary error arm, so the main thread keeps the folded body and
 * the sheet card can show why.
 */
export async function handleFlatMeshRequest(
  req: FlatMeshRequest,
  flat: FlatMeshEngine,
): Promise<FlatMeshResponse> {
  try {
    return { id: req.id, ok: true, mesh: await flat(req.bodyId) }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The engine signature [[handleFlatDxfRequest]] depends on (production:
 *  solveLocally.flatDxfLocally). */
type FlatDxfEngine = typeof flatDxfLocally

/**
 * Answer one flat DXF request from the solve the Worker still holds. A tracked
 * body's sheet is read directly; a refusal is the ordinary error arm, so the
 * dialog shows the sentence and keeps the document untouched.
 */
export async function handleFlatDxfRequest(
  req: FlatDxfRequest,
  write: FlatDxfEngine,
): Promise<FlatDxfResponse> {
  try {
    const bytes = await write(req.bodyId, {
      partName: req.partName,
      bodyName: req.bodyName,
      unit: req.unit,
      ...(req.includeBendTable !== undefined && { includeBendTable: req.includeBendTable }),
    })
    return { id: req.id, ok: true, bytes }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The engine signature [[handleSplitStepRequest]] depends on (production:
 *  solveLocally.splitStepLocally). */
type SplitStepEngine = typeof splitStepLocally

/**
 * Split one STEP file into per-solid STEP files for the B2 import. A kernel that
 * is not loaded answers with an error tied to the request id: the import then
 * refuses the split instead of silently importing the whole file as one part.
 */
export async function handleSplitStepRequest(
  req: SplitStepRequest,
  splitFn: SplitStepEngine,
): Promise<SplitStepResponse> {
  try {
    const result = await splitFn(req.bytes, req.scale)
    if (!result) {
      return { id: req.id, ok: false, error: 'local solver unavailable (OCC.js is not provisioned)' }
    }
    return { id: req.id, ok: true, solids: result.solids, leftovers: result.leftovers }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** Every solid's bytes cross by transfer: they were just encoded in the Worker. */
export function splitStepTransferables(res: SplitStepResponse): Transferable[] {
  if (!res.ok || !('solids' in res)) return []
  return res.solids.map(solid => solid.bytes.buffer)
}

export async function handleProbeStepRequest(
  req: ProbeStepRequest,
  probeFn: typeof probeStepLocally,
): Promise<ProbeStepResponse> {
  try {
    const result = await probeFn(req.bytes, req.scale)
    if (!result) {
      return { id: req.id, ok: false, error: 'local solver unavailable (OCC.js is not provisioned)' }
    }
    return { id: req.id, ok: true, solidCount: result.solidCount, leftovers: result.leftovers }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The engine signature [[handleExportAssemblyRequest]] depends on. */
type ExportAssemblyEngine = typeof exportAssemblyLocally

/**
 * Rebuild every part of an assembly, place it at its solved transform, and
 * serialise the compound. Shares the export response shape (and so the
 * zero-copy byte transfer) with the single-part export.
 */
export async function handleExportAssemblyRequest(
  req: ExportAssemblyRequest,
  exportFn: ExportAssemblyEngine,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<ExportResponse> {
  try {
    const bytes = await exportFn(req.parts, req.options, files)
    return { id: req.id, ok: true, bytes }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

// ─── bundle builder ───
// Builds a PartBundle from a PartDoc spec on a throwaway handle table
// (runEphemeralBuild), so an assembly's or drawing's part build never evicts
// the open editor's cross-solve checkpoint cache.

/** The engine signature [[handleBundleRequest]] depends on (production:
 *  solveLocally.runEphemeralBuild), narrowed to the one artifact type it builds. */
type BundleBuildEngine = (
  spec: BundleRequest['spec'],
  files: ReadonlyMap<string, Uint8Array> | undefined,
  fn: (built: EphemeralBuild) => PartBundle,
  context?: KernelFeatureContext,
) => Promise<PartBundle | null>

export async function handleBundleRequest(
  req: BundleRequest,
  buildEphemeral: BundleBuildEngine,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<BundleResponse> {
  try {
    const derivedSources = req.derivedSources !== undefined && req.derivedSources.length > 0
      ? lookupOfSources(await resolveDerivedSources(req.derivedSources, files))
      : undefined
    const build = (built: EphemeralBuild): PartBundle => {
      const response = built.response
      return scaleBundleToMillimetres(
        toPartBundle(
          req.doc_id,
          req.content_hash,
          response.bodies as Record<string, PartResult>,
          // The spec is the whole part document, so its body colours ride along.
          (req.spec as { part_style?: Record<string, PartStyleEntry> }).part_style,
          response.sheets,
          response.result as Record<string, SketchData>,
          lengthUnitOf((req.spec as { length_unit?: unknown }).length_unit),
        ),
        partToAssemblyScale(req.spec),
      )
    }
    const bundle = derivedSources !== undefined
      ? await buildEphemeral(req.spec, files, build, { derivedSources })
      : await buildEphemeral(req.spec, files, build)
    if (!bundle) {
      return { id: req.id, ok: false, error: 'OCC.js unavailable' }
    }
    return { id: req.id, ok: true, payload: bundle }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The engine signature [[handleProjectViewsRequest]] depends on. */
type ProjectViewsEngine = typeof projectViews

/**
 * Build one part and answer its drawing projection and anchor resolutions. The
 * engine owns the build's scope; only DVP bytes and plain resolution rows cross
 * back. `null` means OCC is unavailable, which the caller surfaces as a kernel
 * refusal rather than a stale empty projection.
 */
export async function handleProjectViewsRequest(
  req: ProjectViewsRequest,
  project: ProjectViewsEngine,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<ProjectViewsResponse> {
  try {
    const derivedSources = req.derivedSources !== undefined && req.derivedSources.length > 0
      ? lookupOfSources(await resolveDerivedSources(req.derivedSources, files))
      : undefined
    const result = derivedSources !== undefined
      ? await project(
        req.spec, files, req.frames, req.anchors, req.unitScale, req.source, derivedSources,
      )
      : await project(req.spec, files, req.frames, req.anchors, req.unitScale, req.source)
    if (result === null) {
      return { id: req.id, ok: false, error: 'OCC.js unavailable' }
    }
    return {
      id: req.id,
      ok: true,
      generation: req.generation,
      projections: result.projections,
      resolutions: result.resolutions,
      ...(result.notes.length > 0 && { notes: result.notes }),
      ...(result.errors.length > 0 && { errors: result.errors }),
      ms: result.ms,
    }
  } catch (e) {
    return { id: req.id, ok: false, error: extractErrorMessage(e) }
  }
}

/** The transferable DVP buffers in a projection response. */
export function projectViewsTransferables(res: ProjectViewsResponse): Transferable[] {
  return res.ok
    ? res.projections.flatMap((bytes) => bytes === null ? [] : [bytes.buffer])
    : []
}

/** The transferable ArrayBuffers in a bundle response (for postMessage's transfer arg). */
export function bundleTransferables(res: BundleResponse): Transferable[] {
  if (!res.ok) return []
  const out: Transferable[] = []
  for (const part of res.payload.bodies) {
    const m = part.mesh
    if (m.vertices instanceof Float32Array) out.push(m.vertices.buffer)
    if (m.indices instanceof Uint32Array) out.push(m.indices.buffer)
    if (m.faceIdsPerTriangle instanceof Uint32Array) out.push(m.faceIdsPerTriangle.buffer)
  }
  return out
}

// ─── mesh transfer ───
// The kernel emits each body mesh as nested tuple arrays (`[x,y,z][]` verts,
// `[a,b,c][]` triangles). Across postMessage those structured-clone into a deep
// copy of thousands of tiny arrays. Convert the two heavy arrays to flat typed
// arrays so the clone is one contiguous buffer that we then *transfer*
// (zero-copy); the main-thread `partGeometry` zero-copy branch consumes them
// straight as GPU buffers, skipping its tuple validate-and-rebuild loop.
//
// Non-mutating by construction: the builder shares each mesh object with its
// cross-solve tess cache + checkpoint snapshots, so we shallow-clone the body
// and mesh and build *fresh* typed arrays. The cached tuple meshes are never
// touched, and only the throwaway wire buffers are neutered by the transfer.
//
// What gets transferred is derived from what packBody freshly packed, never
// from the array type alone: packBody stamps every mesh it creates with
// PACKED_FRESH, and the collectors transfer only stamped meshes. A producer
// that hands the worker a typed mesh it still owns can therefore never have its
// buffer detached behind its back.

type MeshVerts = [number, number, number][] | Float32Array
type MeshFaces = [number, number, number][] | Uint32Array

/**
 * Stamp packBody puts on the throwaway mesh object it creates. A symbol key so
 * structured clone drops it at the wire: the main thread never sees it, and a
 * clone of a packed response cannot pick the mark up by accident.
 */
const PACKED_FRESH = Symbol('packed_fresh')

function flattenVerts(verts: MeshVerts): Float32Array {
  if (verts instanceof Float32Array) return new Float32Array(verts)
  const out = new Float32Array(verts.length * 3)
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i]
    out[i * 3] = v[0]; out[i * 3 + 1] = v[1]; out[i * 3 + 2] = v[2]
  }
  return out
}

function flattenFaces(faces: MeshFaces): Uint32Array {
  if (faces instanceof Uint32Array) return new Uint32Array(faces)
  const out = new Uint32Array(faces.length * 3)
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]
    out[i * 3] = f[0]; out[i * 3 + 1] = f[1]; out[i * 3 + 2] = f[2]
  }
  return out
}

function packPart(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const part = raw as Record<string, unknown>
  const mesh = part.mesh as Record<string, unknown> | undefined
  if (!mesh) return raw
  const { vertices, faces } = mesh
  // A mesh with no geometry arrays (the empty-mesh case) passes through
  // untouched; anything with data is flattened to fresh typed arrays whether
  // the producer emitted tuples or typed arrays, so the buffers we transfer
  // are always freshly created here.
  const hasVerts = vertices instanceof Float32Array || Array.isArray(vertices)
  const hasFaces = faces instanceof Uint32Array || Array.isArray(faces)
  if (!hasVerts || !hasFaces) return raw
  const packedMesh = {
    ...mesh,
    vertices: flattenVerts(vertices as MeshVerts),
    faces: flattenFaces(faces as MeshFaces),
  }
  Object.defineProperty(packedMesh, PACKED_FRESH, { value: true })
  return { ...part, mesh: packedMesh }
}

function packParts(parts: Record<string, unknown>): Record<string, Partial<PartResult>> {
  const out: Record<string, Partial<PartResult>> = {}
  // A body is a plain PartResult record at this point; the assertion names the
  // wire type the payload declares for it (SolvePayload.bodies).
  for (const [bid, body] of Object.entries(parts)) out[bid] = packPart(body) as Partial<PartResult>
  return out
}

/** The transferable ArrayBuffers from a single body-dict (for postMessage's transfer arg). */
function collectPartBuffers(parts: Record<string, unknown> | undefined): Transferable[] {
  if (!parts) return []
  const out: Transferable[] = []
  for (const part of Object.values(parts)) {
    const mesh = (part as { mesh?: Record<PropertyKey, unknown> })?.mesh
    if (!mesh) continue
    const fresh = mesh[PACKED_FRESH] === true
    if (!fresh && (mesh.vertices instanceof Float32Array || mesh.faces instanceof Uint32Array)) {
      // A typed mesh with no fresh mark reached the transfer list: a producer
      // handed the worker an engine-owned mesh packBody never packed. Skip the
      // transfer (a silent detach would corrupt the producer's cached copy) and
      // make the regression loud.
      if (isDevBuild()) console.warn('mesh transfer: typed mesh was not freshly packed; skipping its buffers', mesh)
    }
    if (!fresh) continue
    if (mesh.vertices instanceof Float32Array) out.push(mesh.vertices.buffer)
    if (mesh.faces instanceof Uint32Array) out.push(mesh.faces.buffer)
  }
  return out
}

/** The transferable ArrayBuffers in a packed response (for postMessage's transfer arg). */
export function collectTransferables(res: SolveResponse): Transferable[] {
  if (!res.ok || !res.payload) return []
  return [
    ...collectPartBuffers(res.payload.bodies),
    ...collectPartBuffers(res.payload.pick_bodies),
  ]
}

// ─── Actor pattern: serializes solve + measure + export requests ───
// The engine (solveLocally) owns mutable cross-solve state (HandleTable +
// last BuildState), and both solve and export touch the single-threaded OCC
// module. Concurrent requests would race on these shared resources. The Actor
// guarantees sequential access by running one job at a time.
//
// Queue policy is per LANE. Only the newest solve is ever wanted: a burst of
// solves (a sketch drag fires one per pointer move) would otherwise each be
// built in full, and the main thread throws all but the last away on arrival.
// A readout is the same: the user sweeps the cursor over faces and only the
// selection they stop on is worth answering. So a submit drops the jobs still
// waiting in ITS OWN lane, and a solve also drops the queued measures, because
// the solve generation those requests name is about to die.
//
// A measure NEVER drops a solve: the measurement is view state and the solve is
// the document. Exports are distinct one-shot actions and are never dropped by
// anything, and they never drop anything either. A projection is its own lane:
// it builds an ephemeral part, so it neither obsoletes nor is obsoleted by the
// live solve, and only a newer projection replaces a queued one.
//
// The job already running cannot be dropped, but a running solve can be asked
// to stop: a newer solve marks its context superseded, and the build checks the
// flag at each feature boundary (`buildAbortable`), keeps the checkpoints it
// finished as the next solve's prevState, and answers SUPERSEDED_ERROR. Inside
// one feature it is still a synchronous WASM call; the only way out of that is
// terminating the whole Worker (the cancel button, `cancelSolver`), which costs
// the checkpoint cache. Exports and bundle builds are never asked to stop.

/** The lanes a queued job can wait in, or null for a one-shot job. `warmup`
 *  only fills idle time: every other submit drops it, and it drops nothing.
 *  `projection` is its own lane: a projection builds an ephemeral part and
 *  never moves the live solve generation, so neither kind may supersede the
 *  other; a newer projection replaces an older queued one. */
export type ActorLane = 'solve' | 'measure' | 'projection' | 'warmup'

/** What the Actor tells a running job. `superseded` turns true once a newer job
 *  of the same lane was submitted; a solve reads it at each feature boundary. */
export interface ActorJobContext {
  readonly superseded: boolean
}

/** One unit of Worker work: queued, then run in isolation. */
export interface ActorJob {
  // The queue lane. A submit drops the queued jobs of its own lane; a solve
  // also drops the queued measures. Null is a one-shot job (an export, a
  // bundle build): never dropped, and it drops nothing.
  lane: ActorLane | null
  run: (ctx: ActorJobContext) => Promise<void>
  // Sends the reply a dropped job will now never produce itself.
  onSuperseded?: () => void
}

export class WorkerActor {
  private queue: ActorJob[] = []
  private draining = false
  // The job `drain` is awaiting and the context it was handed, so a newer
  // submit in the same lane can ask it to stop at its next yield point.
  private running: { job: ActorJob; ctx: { superseded: boolean } } | null = null
  // Real (non-warm-up) jobs submitted so far: the warm-up stops for good once
  // this moves, since the first real request has already paid the cold path.
  private realSubmits = 0

  // How many real jobs have been submitted; see `scheduleWarmUp`.
  get realJobCount(): number {
    return this.realSubmits
  }

  submit(job: ActorJob): void {
    if (job.lane !== 'warmup') {
      this.realSubmits++
      this.queue = this.queue.filter((queued) => queued.lane !== 'warmup')
    }
    if (job.lane !== null && job.lane !== 'warmup') {
      const kept: ActorJob[] = []
      for (const queued of this.queue) {
        // A solve kills both lanes waiting behind it: the measure requests were
        // asked against the generation this solve is about to replace.
        const droppable = queued.lane === job.lane || (job.lane === 'solve' && queued.lane === 'measure')
        if (!droppable) {
          kept.push(queued)
          continue
        }
        // The reply must not be able to lose the new job or leave the dropped
        // one queued to run after its superseded reply was sent.
        try { queued.onSuperseded?.() } catch (e) {
          if (isDevBuild()) console.warn('superseded reply failed to post', e)
        }
      }
      this.queue = kept
      // The running job of the same lane is obsolete too. It cannot be dropped,
      // only asked: a solve checks the flag between features and stops there.
      if (this.running && this.running.job.lane === job.lane) this.running.ctx.superseded = true
    }
    this.queue.push(job)
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.length > 0) {
        await nextMacrotask()
        const job = this.queue.shift()
        if (!job) break
        const ctx = { superseded: false }
        this.running = { job, ctx }
        try {
          await job.run(ctx)
        } catch {
          // The handlers already turn engine failures into error responses, so
          // a throw here can only come from the reply itself (a payload that
          // will not clone). Swallow it: letting it escape would leave every
          // job queued behind it unrun and wedge the Worker for good.
        } finally {
          this.running = null
        }
      }
    } finally {
      this.draining = false
    }
  }
}

/**
 * Queue the kernel warm-up (occ/warmUp.ts) one step at a time on an idle actor.
 * Nothing is warmed once any real request has been submitted, ever: that request
 * already paid (or is paying) the cold path. Each step queues the next only when
 * it ran clean and still no real request came; a real request also drops a step
 * still queued. So a request waits behind at most the one step already running.
 * Exported with an injectable runner so tests can drive it without OCC.
 */
export function scheduleWarmUp(
  actor: WorkerActor,
  run: (index: number, state: WarmUpState) => Promise<boolean> = warmUpLocally,
): void {
  if (actor.realJobCount > 0) return
  const state: WarmUpState = {}
  const step = (index: number): ActorJob => ({
    lane: 'warmup',
    run: async () => {
      if (actor.realJobCount > 0) return
      if (await run(index, state) && actor.realJobCount === 0) actor.submit(step(index + 1))
    },
  })
  actor.submit(step(0))
}

/**
 * How long the Worker stays idle after OCC is up before it warms. The app
 * mounts on `kernelReady` and may open the last document at once; a solve that
 * lands in this window means the warm-up never starts, instead of that first
 * solve queuing behind a running step.
 */
export const WARM_UP_IDLE_MS = 1500

/** An un-droppable job (export, bundle build): run it, then post its reply. */
function oneShot<T>(job: () => Promise<T>, respond: (res: T) => void): ActorJob {
  return { lane: null, run: async () => { respond(await job()) } }
}

// ─── Worker bootstrap (skipped on the main thread / in tests) ───

interface WorkerCtx {
  postMessage(message: SolverWorkerMessage, transfer: Transferable[]): void
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null
}

/**
 * Dispatch one Worker message to its handler. Exported so tests can drive the
 * dispatcher without a real Worker (the bootstrap below only runs in a Worker).
 * The solve branch is reached only through an explicit kind check: a malformed
 * message must not be mistaken for a solve. An unknown kind is warned on and,
 * when it carries a numeric id, answered with an error so the client settles; a
 * message with no numeric id names no slot and is only warned on.
 */
export function handleWorkerMessage(
  msg: WorkerRequest,
  post: (message: SolverReply, transfer: Transferable[]) => void,
  actor: WorkerActor,
): void {
  // Quiet by default; the client's init message carries the dev toggle. Handle
  // it with no job and no reply, before the file absorption below.
  if (msg.kind === 'init') {
    setOccLogEcho(msg.occLog)
    return
  }
  // Most request shapes may carry file bytes; absorb them first so every
  // handler below sees the union of every file this generation has seen. A part
  // measure names geometry the Worker already holds, so it carries none; an
  // assembly measure carries the files its part specs reference.
  if ('files' in msg) absorbFiles(msg.files)
  if (msg.kind === 'export') {
    actor.submit(oneShot(
      () => handleExportRequest(msg, exportLocally, fileCache),
      (res) => { post(res, exportTransferables(res)) },
    ))
  } else if (msg.kind === 'splitStep') {
    // An import click, not a burst: it neither replaces an in-flight solve nor
    // gets replaced by one, so it lands in the one-shot lane.
    actor.submit(oneShot(
      () => handleSplitStepRequest(msg, splitStepLocally),
      (res) => { post(res, splitStepTransferables(res)) },
    ))
  } else if (msg.kind === 'probeStep') {
    actor.submit(oneShot(
      () => handleProbeStepRequest(msg, probeStepLocally),
      (res) => { post(res, []) },
    ))
  } else if (msg.kind === 'exportAssembly') {
    actor.submit(oneShot(
      () => handleExportAssemblyRequest(msg, exportAssemblyLocally, fileCache),
      (res) => { post(res, exportTransferables(res)) },
    ))
  } else if (msg.kind === 'buildBundle') {
    actor.submit(oneShot(
      () => handleBundleRequest(msg, runEphemeralBuild, fileCache),
      (res) => { post(res, bundleTransferables(res)) },
    ))
  } else if (msg.kind === 'projectViews') {
    // Its own lane: the projection is a derivable artifact of the part, not the
    // live solve. A solve landing behind it does not obsolete it, and it does
    // not obsolete a queued solve or measure.
    actor.submit({
      lane: 'projection',
      run: async () => {
        // A copy, for the same reason a solve takes one: the build yields, and
        // an import's bytes may be replaced under the same id mid-build.
        const res = await handleProjectViewsRequest(msg, projectViews, new Map(fileCache))
        post(res, projectViewsTransferables(res))
      },
      onSuperseded: () => {
        post({ id: msg.id, ok: false, error: PROJECTION_SUPERSEDED }, [])
      },
    })
  } else if (msg.kind === 'solve') {
    actor.submit({
      lane: 'solve',
      run: async (ctx) => {
        // A copy, because the build yields between features: a message landing
        // in that gap may replace an import's bytes under the same id, and the
        // digests this solve folded in at its start must keep matching the bytes
        // its later import features read.
        const res = await handleSolveRequest(msg, solveLocally, new Map(fileCache), () => ctx.superseded)
        post(res, collectTransferables(res))
      },
      onSuperseded: () => {
        post({ id: msg.id, ok: false, error: SUPERSEDED_ERROR }, [])
      },
    })
  } else if (msg.kind === 'measure') {
    actor.submit({
      lane: 'measure',
      run: async () => {
        post(await handleMeasureRequest(msg, measureGeneration), [])
      },
      onSuperseded: () => {
        post({ id: msg.id, ok: false, error: MEASURE_SUPERSEDED }, [])
      },
    })
  } else if (msg.kind === 'measureAssembly') {
    actor.submit({
      lane: 'measure',
      run: async () => {
        post(await handleMeasureAssemblyRequest(msg, measureAssemblyPicksLocally, fileCache), [])
      },
      onSuperseded: () => {
        post({ id: msg.id, ok: false, error: MEASURE_SUPERSEDED }, [])
      },
    })
  } else if (msg.kind === 'flat_dxf') {
    // A deliberate single click, like an export: it bypasses the crash cooldown
    // and is never replaced by a solve queued behind it.
    actor.submit(oneShot(
      () => handleFlatDxfRequest(msg, flatDxfLocally),
      (res) => { post(res, []) },
    ))
  } else if (msg.kind === 'flat_mesh') {
    // A view request, not document work: one-shot, so it neither replaces a
    // solve nor is replaced by one, and the cache makes a repeat free. The
    // reply is structured-cloned rather than transferred: the cache owns the
    // same typed arrays, and a transfer would detach them under the next hit.
    actor.submit(oneShot(
      () => handleFlatMeshRequest(msg, flatMeshLocally),
      (res) => { post(res, []) },
    ))
  } else {
    // A message this dispatcher does not recognize can never be answered by a
    // handler, so reply with an error tied to its id: without a reply the
    // client's pending entry never settles and its promise hangs forever (the
    // production solve watchdog is Infinity, so nothing else would break it). A
    // message with no numeric id names no slot to settle, so it is only warned
    // on. The kind is read off the raw value because TS has already narrowed
    // `msg` to the kind-less solve shape here.
    const kind = (msg as { kind?: unknown }).kind
    if (isDevBuild()) console.warn('[solverWorker] unknown message kind', kind)
    if (typeof msg.id === 'number') {
      post({ id: msg.id, ok: false, error: `unknown message kind: ${String(kind)}` }, [])
    }
  }
}

/**
 * Relay this thread's OCC load progress to the main thread. The load happens
 * in the Worker, so the overlay learns about it by postMessage: a state
 * broadcast, independent of the id-keyed request/reply traffic the actor
 * serializes, and carrying no transferables. Exported so tests can drive the
 * relay without a real Worker (the bootstrap below only runs in one).
 */
export function relayOccLoadProgress(
  post: (message: OccProgressMessage, transfer: Transferable[]) => void,
): () => void {
  return subscribeOccLoadProgress((progress) => {
    post({ kind: 'occProgress', progress }, [])
  })
}

/**
 * Relay each feature start of this thread's builds to the main thread, so a
 * client that kills a stuck Worker can name the feature it stuck in. The post
 * leaves while the build runs on: postMessage does not wait for this thread's
 * event loop, so the mark lands even when the feature then never returns.
 */
export function relayFeatureProgress(
  post: (message: FeatureProgressMessage, transfer: Transferable[]) => void,
): () => void {
  return onFeatureStart((featureId) => {
    post({ kind: 'featureProgress', featureId }, [])
  })
}

/**
 * Begin loading every wasm this Worker solves with (OCC and the sketch package,
 * which also carries topology) the moment it spawns, not on the first request.
 * The loaders are memoized, so a request that lands mid-load awaits the same
 * promise. Fire-and-forget: each loader already reports its own failure and
 * returns null, and a later request retries through the same path. Exported
 * with injectable loaders so tests can drive it without a real Worker.
 */
export function preloadWorkerWasm(
  loaders: { occ: () => Promise<unknown>; sketch: () => Promise<unknown> } = { occ: preloadOcc, sketch: loadSolverWasm },
): Promise<{ occReady: boolean }> {
  // The catch guards an unexpected rejection only; the loaders resolve null on
  // failure. Without it a throw would surface as an unhandled rejection. We
  // settle only after both loaders have settled (success or failure) so the
  // caller can post the kernelReady broadcast at the right moment. `occReady`
  // says whether OCC came up, which is what the warm-up needs to know.
  const occP = loaders.occ().then(
    (module) => module != null,
    (e: unknown) => { console.error('[solverWorker] OCC preload failed:', e); return false },
  )
  const sketchP = loaders.sketch().catch((e: unknown) => { console.error('[solverWorker] sketch wasm preload failed:', e) })
  return Promise.all([occP, sketchP]).then(([occReady]) => ({ occReady }))
}

export function bootstrapSolverWorker(ctx: WorkerCtx): void {
  // Install the DOM-free OCC loader: the main-thread loadOccWeb uses
  // document/window, which do not exist here.
  setOccLoader(loadOccWorker, resetOccWorker)
  const actor = new WorkerActor()
  // Subscribe before the preload starts so the main thread sees the download
  // from its first byte.
  relayOccLoadProgress((message, transfer) => { ctx.postMessage(message, transfer) })
  relayFeatureProgress((message, transfer) => { ctx.postMessage(message, transfer) })
  // Post the kernelReady broadcast only once both wasm loaders have settled,
  // so a failure still counts as "finished" and the splash can resolve.
  preloadWorkerWasm().then(({ occReady }) => {
    ctx.postMessage({ kind: 'kernelReady' }, [])
    // Warm only a kernel that came up; a failed load is retried by the next
    // real request, not by idle warm-up. Wait out the app's first request
    // (WARM_UP_IDLE_MS); scheduleWarmUp does nothing if one came.
    if (occReady) setTimeout(() => { scheduleWarmUp(actor) }, WARM_UP_IDLE_MS)
  })
  ctx.onmessage = (e) => {
    handleWorkerMessage(e.data, (res, transfer) => { ctx.postMessage(res, transfer) }, actor)
  }
}

if (inWorker()) {
  const ctx = globalThis as unknown as WorkerCtx
  bootstrapSolverWorker(ctx)
}
