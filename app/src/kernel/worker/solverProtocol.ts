/**
 * Wire types for the solver Worker. Kept dependency-free so the main-thread
 * client can import them without pulling the Worker engine (OCC.js, builder)
 * into the main bundle.
 *
 * The Worker hosts the solve engine and its un-serializable state (OCC module,
 * HandleTable, last BuildState). Only plain, structured-cloneable data crosses
 * `postMessage`: the request payload in, and the BuildResponse *minus*
 * `_build_state` out. `_build_state` holds OCC handle indices that mean nothing
 * on the main thread; it stays Worker-side as the cross-solve checkpoint cache.
 */

import type { RebuildValidation } from '../builder'
import type { BundleSheet, PartBundle } from '../partBundle'
import type { TessellationPreset } from '../tessellationPresets'
import type { PartResult, Transform3D, MateAnchorDescriptor } from '../../types/cad'
import type { Vec3 } from '../../utils/vec3'
import type { LiveDrag, MateSpec, AssemblySolveStatus, MeshPayload, AnchorPose } from '../solveAssembly'
import type { AssemblyLeaf } from '../assemblyBundle'
import type { OccLoadProgress } from '../occ/loadProgress'
import type { DerivedSourceRequest } from '../derivedSourceTypes'

/**
 * Import file bytes by registry id. The main thread resolves ids to bytes; the
 * Worker copies them (they are not transferred) into a per-generation cache and
 * hands them to the kernel. Never carried through the anchor solver worker:
 * that worker holds references only, and the main thread resolves at the point
 * it relays a bundle build to the OCC worker.
 */
export type FileBytes = Record<string, Uint8Array>

/** Solve options that survive a structured clone (the OCC-free subset). */
export interface SolveRequestOptions {
  pickBoundary?: number | null
  rollbackPosition?: number | null
  validate?: boolean
  bypassCache?: boolean
  /** Debug parity oracle (`BuildOptions.verifyMeshReuse`): re-tessellate every
   *  reused body and fail the solve on a difference. The dev build asks for it
   *  on every solve, so a stale reuse surfaces at the moment it is served. */
  verifyMeshReuse?: boolean
}

export interface SolveRequest {
  id: number
  kind?: 'solve'
  spec: Record<string, unknown>
  options: SolveRequestOptions
  // The host's derive source closure, in dependency order (C before B). Files
  // for every source ride in the normal `files` map.
  derivedSources?: DerivedSourceRequest[]
  files?: FileBytes
}

/**
 * Error reported for a solve request that a newer solve made obsolete: flushed
 * out of the Worker queue before it ever ran, or stopped at a feature boundary
 * while running. Not a document failure: its result was already obsolete, so
 * the UI drops it silently instead of showing it.
 */
export const SUPERSEDED_ERROR = 'solve superseded'

/** Build a PartBundle from a PartDoc spec Worker-side. */
export interface BundleRequest {
  id: number
  kind: 'buildBundle'
  spec: Record<string, unknown>
  doc_id: string
  content_hash: string
  derivedSources?: DerivedSourceRequest[]
  files?: FileBytes
}

/** Export options that survive a structured clone. */
export interface ExportRequestOptions {
  format: 'step' | 'stl'
  // Export this one body; null/omitted exports the whole document.
  bodyId?: string | null
  // Export a chosen subset of bodies (the document's selected parts). A
  // non-empty list takes precedence over `bodyId`, and the bodies are
  // compounded into one file so a consolidated export still holds them all.
  bodyIds?: string[] | null
  // STL only: the mesh quality the dialog chose. The worker resolves the name
  // through tessellationPresets; STEP ignores it.
  tessellation?: TessellationPreset
}

/** Build a document Worker-side and serialise it to STEP/STL bytes. */
export interface ExportRequest {
  id: number
  kind: 'export'
  spec: Record<string, unknown>
  options: ExportRequestOptions
  derivedSources?: DerivedSourceRequest[]
  files?: FileBytes
}

/** One part instance of an assembly export: its PartDoc spec + solved placement. */
export interface AssemblyExportPartSpec {
  spec: Record<string, unknown>
  transform: Transform3D
  /** The part (body id) inside the spec's document to export; absent is a
   *  legacy whole-document request (a multi-part document refuses by name). */
  partId?: string
}

/**
 * Build every part of an assembly Worker-side, place it, and serialise the
 * union. Routed to the OCC bundle-builder worker because the anchor solver holds
 * meshes only and cannot rehydrate B-rep. The body filters are meaningless here
 * and ignored: each request carries only the instances it should export.
 */
export interface ExportAssemblyRequest {
  id: number
  kind: 'exportAssembly'
  parts: AssemblyExportPartSpec[]
  options: ExportRequestOptions
  // Shared across every part: one file referenced by N instances crosses once.
  files?: FileBytes
}

export interface MeasureAssemblyPart {
  handle: string
  // The same untyped PartDoc JSON the solve and bundle requests carry.
  spec: SolveRequest['spec']
  transform: Transform3D
  partId?: string
}

export interface MeasureAssemblyRequest {
  id: number
  kind: 'measureAssembly'
  // The instances the picks name. Only the ones a pick references need to be
  // here, but sending every instance lets the worker answer a whole-instance
  // clearance from one request.
  parts: MeasureAssemblyPart[]
  op: MeasureOp
  picks: MeasureAssemblyPick[]
  files?: FileBytes
}

/**
 * Project a part into drawing views (step 3 of the drawings series). The part
 * is built once in the Worker, every frame runs HLR against it, and the reply
 * carries one `DVP1` buffer per frame plus the built part's anchor resolutions.
 * `frames: []` is the resolve-only job: one part build, no projection. The
 * request is deliberately one job per source, so the part never builds twice
 * for the views of one drawing.
 */
export interface ProjectViewsRequest {
  id: number
  kind: 'projectViews'
  spec: Record<string, unknown>
  // An assembly source carries its placed parts; `spec` is then empty.
  source?: import('../drawing/types').AssemblyProjectionSource
  // The source generation the host stamps this reply with: its content-hash
  // closure plus `PROJECTION_BUILD_FINGERPRINT`. The host folds the fingerprint
  // in when the projection cache lands (step 6).
  generation: string
  frames: import('../drawing/types').ViewFrame[]
  anchors: import('../drawing/types').RequestAnchor[]
  unitScale: number
  derivedSources?: DerivedSourceRequest[]
  files?: FileBytes
}

export interface ProjectViewsOkResponse {
  id: number
  ok: true
  // Echoed so the host can never stamp a reply against a newer source build.
  generation: string
  // One DVP1 buffer per requested frame, in request order (transferred); null
  // for a frame named in `errors`.
  projections: (Uint8Array | null)[]
  resolutions: import('../drawing/types').AnchorResolution[]
  // Per-view findings: a polygonal fallback, or a seam-only silhouette.
  notes?: import('../drawing/types').ProjectionNote[]
  // Per-frame failures; present only when a frame failed while others ran.
  errors?: import('../drawing/types').ProjectionFrameError[]
  // HLR time spent, summed over the frames.
  ms: number
}

export type ProjectViewsResponse = ProjectViewsOkResponse | WorkerErrResponse

/** A projection a newer projection (or a dropped Worker) will never answer. */
export const PROJECTION_SUPERSEDED = 'projection superseded'

/**
 * Bootstrap setting for the Worker's OCCT log sink. The Worker has no dev
 * settings store, so the client hands it the echo flag this way; it carries no
 * id and expects no reply.
 */
export interface WorkerInitRequest {
  kind: 'init'
  occLog: boolean
}

/** Either request the Worker can receive; discriminated by `kind`. */
export type WorkerRequest = SolveRequest | ExportRequest | BundleRequest | ExportAssemblyRequest | MeasureRequest | MeasureAssemblyRequest | SplitStepRequest | ProbeStepRequest | FlatMeshRequest | FlatDxfRequest | ProjectViewsRequest | WorkerInitRequest

// ─── sheet flat view (the lazy flat 3D body) ───
// The flat body is never a build product (spine, K7): the main thread asks for
// it when a body's `sheet_view` is flat, and the Worker builds it from the body
// store of the solve it still holds. The reply carries the folded body's face
// and edge order, not UUIDs, because the pick path indexes that order.

export interface FlatMeshRequest {
  id: number
  kind: 'flat_mesh'
  // The body's id in the last solve's final body store.
  bodyId: string
}

export interface FlatMeshOkResponse {
  id: number
  ok: true
  mesh: import('../sheet/flatMesh').FlatMeshPayload
}

/**
 * A flat mesh the Worker could not build: no solved document, no such body, no
 * recognized tracked sheet, or a kernel failure. The body stays folded.
 */
export type FlatMeshResponse = FlatMeshOkResponse | WorkerErrResponse

/** One flat pattern as a DXF file (phase 5). The worker holds the solved
 *  document, so the request names the body and the words the file prints; the
 *  unit is the document's, already in `$INSUNITS` terms. */
export interface FlatDxfRequest {
  id: number
  kind: 'flat_dxf'
  bodyId: string
  partName: string
  bodyName: string
  unit: 'mm' | 'inch'
  includeBendTable?: boolean
}

export interface FlatDxfOkResponse {
  id: number
  ok: true
  bytes: Uint8Array
}

export type FlatDxfResponse = FlatDxfOkResponse | WorkerErrResponse

// ─── STEP split (the B2 import's kernel half) ───
// One STEP file in, one STEP file per solid out. The import asks before it
// writes any part, so a file with no solids is refused without a workspace
// write; each solid is then imported by its own part through the ordinary leaf.

/** One solid of a STEP file, written back as its own standalone STEP file. */
export interface SplitStepSolid {
  bytes: Uint8Array
  // The solid's volume in the file's units, so the caller can report what
  // landed without re-reading the bytes.
  volume: number
}

export interface SplitStepRequest {
  id: number
  kind: 'splitStep'
  bytes: Uint8Array
  // The uniform scale the parts will import with, applied before splitting.
  scale?: number
}

export interface SplitStepOkResponse {
  id: number
  ok: true
  // In imported-solid STEP identity order: the order a multi-solid import's
  // bodies are minted.
  solids: SplitStepSolid[]
  // Shells and faces outside every solid, the shapes a surfaces-only file has
  // instead of solids.
  leftovers: number
}

export type SplitStepResponse = SplitStepOkResponse | WorkerErrResponse

/** Count a STEP file's material solids without writing each solid's bytes. */
export interface ProbeStepRequest {
  id: number
  kind: 'probeStep'
  bytes: Uint8Array
  scale?: number
}

export interface ProbeStepOkResponse {
  id: number
  ok: true
  solidCount: number
  leftovers: number
}

export type ProbeStepResponse = ProbeStepOkResponse | WorkerErrResponse

// ─── measurement (measure-auto-readout's kernel cells) ───
// A readout is view state, not a document write: the request names the solve
// generation it was asked against, so a reply can never describe geometry the
// pick was not made on.

/** One pick a measure request names: a body element by its render index, or a
 *  whole body. The id keys the body store of the set the request names. */
export type MeasurePickRef =
  | { bodyId: string; kind: 'face' | 'edge' | 'vertex'; index: number }
  | { bodyId: string; kind: 'body' }

export type MeasureOp = 'length' | 'distance' | 'clearance' | 'area' | 'volume'

/**
 * One assembly measurement pick. A body element is named by its instance
 * handle and its body's position in the solved payload; a whole-instance pick
 * (the tree's part subject) names just the handle and `kind: 'body'`, which the
 * worker reads as every body of that instance. A composite's whole-instance
 * pick is resolved into a group over its visible leaf handles, which the worker
 * compounds into one shape before measuring.
 */
export interface MeasureAssemblyElementPick {
  handle: string
  partIndex?: number
  kind: 'face' | 'edge' | 'vertex' | 'body'
  index?: number
}

export interface MeasureAssemblyGroupPick {
  kind: 'group'
  handles: string[]
}

export type MeasureAssemblyPick = MeasureAssemblyElementPick | MeasureAssemblyGroupPick

/** One secondary readout a kernel reply carries beside its primary value: a
 *  body volume's surface area. Same shape the analytic extras use, so the HUD
 *  formats both through one function. */
export interface MeasureExtra {
  kind: 'length' | 'distance' | 'angle' | 'diameter' | 'radius' | 'area' | 'volume'
  value: number
  label: string
}

/** Which body set of the solve a pick was made against: the final bodies, or
 *  the pick-boundary checkpoint an open feature edit renders. */
export type MeasureSet = 'final' | 'pick'

export interface MeasureRequest {
  id: number
  kind: 'measure'
  // The solve that produced the picks (`<bootId>:<n>`), refused when it is not
  // the generation the Worker still holds.
  generation: string
  set: MeasureSet
  op: MeasureOp
  // One pick for `length`, two otherwise.
  picks: MeasurePickRef[]
}

export interface MeasureOkResponse {
  id: number
  ok: true
  // Document units, the same units the shapes are in.
  value: number
  // Secondary readouts, in the order the caller should render them.
  extra?: MeasureExtra[]
  // The witness points for a distance or a clearance, in world coordinates.
  points?: [Vec3, Vec3]
  // Why a clearance reads 0: the bodies overlap, or they share a face.
  note?: 'overlapping' | 'touching'
}

export type MeasureResponse = MeasureOkResponse | WorkerErrResponse

/** A measure a newer measure or a new solve flushed out of the queue. */
export const MEASURE_SUPERSEDED = 'measure superseded'
/** The named generation is not the one the Worker holds any more. */
export const MEASURE_STALE = 'measure stale'
/** The body or the element index does not resolve in the named set. */
export const MEASURE_UNRESOLVED = 'measure unresolved'

/** Shared error arm for every Worker response (solve and export alike). */
export interface WorkerErrResponse {
  id: number
  ok: false
  error: string
}

export interface ExportOkResponse {
  id: number
  ok: true
  // `null` mirrors exportLocally returning null (OCC.js absent / no body).
  bytes: Uint8Array | null
}

export type ExportResponse = ExportOkResponse | WorkerErrResponse

/** Bundle response carries the mesh + edge payloads. Anchors are populated
 *  deterministically from entity descriptor tokens; the dict is empty only when
 *  no entity carries a token. */
export interface BundleOkResponse {
  id: number
  ok: true
  payload: PartBundle
}

export type BundleResponse = BundleOkResponse | WorkerErrResponse

/** A BuildResponse with the Worker-only `_build_state` removed. */
export interface SolvePayload {
  solve_ms: number
  result: Record<string, unknown>
  // The packed `PartResult` per body, including its render token `mesh_rev`
  // (kernel/meshRev.ts): equal tokens mean the same mesh object a previous
  // reply already sent, which is what lets the main thread keep its previous
  // body instead of rebuilding every GPU buffer (hooks/carryPartObjects.ts).
  // Partial because the wire carries only the fields the engine produced.
  bodies: Record<string, Partial<PartResult>>
  pick_bodies?: Record<string, Partial<PartResult>>
  _validation?: RebuildValidation
  /** The Worker's solve generation (`<bootId>:<n>`): the token a measure
   *  request names. Optional only so a payload from before the field existed
   *  still types; the Worker always stamps it. */
  generation?: string
  // Per tracked body: its UUID-keyed sheet model, flat, role maps and notes,
  // built from the final store on every build (spine, K7). Never on the
  // tessellated body result and never in the mesh-reuse stamp.
  sheets?: Record<string, import('../sheet/sheetState').SheetResult>
}

export interface SolveOkResponse {
  id: number
  ok: true
  // `null` mirrors solveLocally returning null (OCC.js unavailable).
  payload: SolvePayload | null
}

export type SolveResponse = SolveOkResponse | WorkerErrResponse

/**
 * An OCC load progress update from the Worker. Carries no request id: it is
 * not a reply, it is a state broadcast, and the main thread applies it to the
 * same [[OccLoadProgress]] store the loaders write.
 */
export interface OccProgressMessage {
  kind: 'occProgress'
  progress: OccLoadProgress
}

/**
 * The running build is about to solve `featureId` (featureProgress.ts). Like
 * OccProgressMessage it is a broadcast, not a reply: the Actor runs one job at
 * a time, so a mark always belongs to the job in flight, and the client keeps
 * the last one to name the feature if it has to give up on the solve.
 */
export interface FeatureProgressMessage {
  kind: 'featureProgress'
  featureId: string
}

/**
 * Broadcast once the solver worker has finished preloading its wasm (OCC + the
 * sketch solver). Carries no request id: it is a state broadcast, not a reply.
 */
export interface KernelReadyMessage {
  kind: 'kernelReady'
}

/** Every id-keyed reply the solver Worker sends to the main thread. */
export type SolverReply =
  | SolveResponse | ExportResponse | BundleResponse | MeasureResponse | SplitStepResponse | ProbeStepResponse | FlatMeshResponse
  | ProjectViewsResponse

/** Every message the solver Worker sends to the main thread. */
export type SolverWorkerMessage =
  | SolverReply
  | OccProgressMessage | FeatureProgressMessage | KernelReadyMessage

// ─── assembly protocol ───
// Messages between the main thread and the Rust-only anchor solver worker.
// The anchor solver sees no OCC, no solveLocally, no HandleTable; it solves
// over anchors extracted from PartBundles. The main thread relays bundle
// build requests to the OCC bundle-builder worker and fetches PartDoc
// content from the document store.

/** A single part reference in a solveAssembly request. */
export interface PartInputSpec {
  handle: string
  doc_id: string
  /** One body inside the bound part document. Absent for an assembly target or
   *  a legacy whole-document binding. */
  part_id?: string
  transform: Transform3D
  /** The instance-level fixed flag, not a fixed mate: the transform is pinned
   *  and excluded from the LM state. */
  fixed?: boolean
  /** Instance visibility. A hidden instance still solves (its anchors must
   *  resolve for a mate), but its leaves are marked hidden for the render and
   *  export flatteners. */
  visible?: boolean
  /**
   * A prebuilt rigid bundle for a sub-assembly composite. When present the
   * worker uses it directly instead of the bundle cache or a relayed build; the
   * composite already holds the child's solved meshes and path-prefixed anchors.
   */
  bundle?: PartBundle
}

/** Sent from the main thread to the anchor solver worker to solve an assembly. */
export interface SolveAssemblyRequest {
  id: number
  kind: 'solveAssembly'
  assemblyId: string
  parts: PartInputSpec[]
  /** Per part doc_id, the content hash the bundle cache keys on. A missing
   *  entry bypasses the cache for that part. */
  hashes: Record<string, string>
  /** The solve's closure document ids, pinned in the bundle cache so a put
   *  during this solve never evicts a document the solve reads or will read. */
  workingSet?: string[]
  mates: MateSpec[]
  /** True for a live drag tick. The worker routes it to the live WASM entry
   *  point, which skips the dense rank/dof SVD the drag path discards. */
  live?: boolean
  // What the drag in progress asks of one part on this live tick.
  drag?: LiveDrag
}

/** Successful assembly solve response from the anchor solver worker. */
export interface AssemblySolveOkResponse {
  id: number
  kind: 'solveAssembly'
  ok: true
  payload: {
    transforms: Record<string, Transform3D>
    /** Handles whose pose the solve moved from its seed. Optional only so
     *  test doubles and older reply shapes can omit it; the current worker
     *  always sets it. */
    movedParts?: string[]
    bodies: Record<string, MeshPayload[]>
    // Part-frame anchors, never posed: see AssemblyBuildResponse.localAnchors.
    localAnchors: Record<string, Record<string, AnchorPose>>
    /** Part handle -> the flat leaf list behind it, at world poses. A plain part
     *  contributes one leaf; a sub-assembly contributes every leaf its own solve
     *  flattened, so export can name each underlying document and pose. */
    leaves?: Record<string, AssemblyLeaf[]>
    /** Part handle -> each body's flat payload, aligned with the handle's body
     *  order (an entry is absent for a body with no flat), in the assembly's
     *  millimetre frame. Optional so test doubles and older replies still type;
     *  the current solve sets it when a sheet body is present. */
    sheets?: Record<string, (BundleSheet | undefined)[]>
    /** Authoring-only: part handle -> anchor id -> the raw descriptor that id
     *  was minted from, so a pick can stamp a durable MateRef.anchor_descriptor.
     *  Optional only so test doubles and older reply shapes can omit it. */
    anchorDescriptors?: Record<string, Record<string, MateAnchorDescriptor>>
    /** The whole solve verdict: overall status plus per-mate and per-part marks.
     *  Optional only so test doubles and older reply shapes can omit it; the
     *  current worker always sets it. */
    status?: AssemblySolveStatus
  }
}

export interface AssemblySolveErrResponse {
  id: number
  kind: 'solveAssembly'
  ok: false
  error: string
}

export type AssemblySolveResponse = AssemblySolveOkResponse | AssemblySolveErrResponse

/**
 * The service the anchor solver worker uses to reach the main thread's document
 * store and the OCC bundle-builder worker. Defined here beside the relay wire
 * types rather than in the worker entry, so the kernel's `solveAssembly` can
 * name the relay without importing the module that hosts the WASM engine.
 */
export interface RelayService {
  requestPartDoc(doc_id: string): Promise<object>
  requestBuildBundle(doc_id: string, content_hash: string, spec: object): Promise<unknown>
}

/** The anchor solver worker requests a relayed service from the main thread. */
export interface AnchorRelayRequest {
  kind: 'asr_relay'
  requestId: number
  subKind: 'partDocContent' | 'buildBundle'
  doc_id: string
  content_hash?: string
  spec?: Record<string, unknown>
}

/** The main thread's relay response back to the anchor solver worker. */
export interface AnchorRelayOkResponse {
  kind: 'asr_relayRes'
  requestId: number
  ok: true
  payload: unknown
}

export interface AnchorRelayErrResponse {
  kind: 'asr_relayRes'
  requestId: number
  ok: false
  error: string
}

export type AnchorRelayResponse = AnchorRelayOkResponse | AnchorRelayErrResponse

/** Every message the anchor solver worker receives from the main thread. */
export type AssemblyWorkerRequest = SolveAssemblyRequest | AnchorRelayOkResponse | AnchorRelayErrResponse

/**
 * Broadcast once the anchor worker has finished `initAnchorSolver` (success or
 * failure). Carries no request id: it is a state broadcast, not a reply.
 */
export interface AnchorReadyMessage {
  kind: 'anchorReady'
}

/** Every message the anchor solver worker sends to the main thread. */
export type AssemblyWorkerResponse = AssemblySolveResponse | AnchorRelayRequest | AnchorReadyMessage
