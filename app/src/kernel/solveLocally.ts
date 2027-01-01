/**
 * Live TS kernel solve pipeline.
 *
 * ``solveLocally`` loads OCC.js lazily, wires the builder deps (feature solver
 * adapter, tessellation, repository), calls ``build()``, and returns a
 * ``BuildResponse`` compatible with the existing ``applySolveResult`` path.
 * When OCC.js is unavailable it returns ``null``.
 */

import { build, buildAbortable, NEVER_ABORT, RESTORE_OWNER, type BuildDeps, type BuildResponse, type BuildSpec } from './builder'
import { MeshReuseMismatchError } from './builderMeshReuse'
import { featuresWithImportDigests, type ImportFeatureShape } from './importFileBytes'
import { isDevBuild } from './isDevBuild'
import { ExportSelectionError, extractErrorMessage, isKernelTrap, KernelFault, SolveSuperseded } from './errors'
import { initGlobalRepo, type Repository } from './query'
import { repoFromSnapshot } from './builderSnapshot'
import { createFeatureSolver } from './solverRegistry'
import { initSketchSolver, consumeSketchTrap, isSketchSolverReady, isSketchTopologyReady, resetSketchSolverAfterTrap } from './features/sketch'
import { postRegister } from './features/postRegister'
import { loadOccWeb, resetOccWeb } from './occ/loadOccWeb'
import { memoizedLoad } from './occ/memoizedLoad'
import { DisposeScope } from './occ/disposeScope'
import { HandleTable } from './occ/handleTable'
import { nextMeshRev } from './meshRev'
import { solidToMesh, solidToEdges, solidToVertices, solidFaceEdgeData, readShapeFaceMetadata } from './occ/tessellation'
import type { TessMesh } from './occ/tessellation'
import { timePhase } from './occ/phaseTimer'
import { readFaceFacts } from './occ/faceFacts'
import { WARM_UP_STEPS, type WarmUpState } from './occ/warmUp'
import { indexModifierDiffs, newIndexSets } from './occ/modifierAttribution'
import { copyShape, makeScaleTrsf, makeRigidTrsf, transformCopy } from './occ/transforms'
import { stepShapeToBytes, shapeToStlBytes } from './occ/stepIo'
import { probeStepSolids, splitStepSolids } from './occ/stepSplit'
import { resolveTessellation, type TessellationPreset } from './tessellationPresets'
import { measureParts, type Bbox6, type MeasureRecord } from './occ/measure'
import { surfaceAreaOf, volumeForMeasure } from './occ/volume'
import { shapeBbox } from './occ/faceBounds'
import { canonicalFaces, pickableEdgeCount } from './occ/partNames'
import { shapesIntersect } from './occ/booleans'
import { edgeLength, minDistance } from './occ/measureExtrema'
import { resolveMeasurePick } from './measurePick'
import { flattenPart, resolveSheetFixedFace } from './sheet/flatReply'
import { previousIdMap, sheetsOfStore, type RecognizedSheetState } from './sheet/sheetState'
import { buildFlatSolid } from './sheet/flatSolid'
import { refusalText } from './sheet/sheetMessages'
import { flatDxfBytes } from './sheet/flatDxf'
import { flatSeed, recognizeBody } from './sheet/recognizeBody'
import { DEFAULT_K_FACTOR } from './sheet/defaultKFactor'
import type { SheetRecognition, SheetSeed } from './sheet/sheetTypes'
import { buildFlatMesh, type FlatMeshPayload } from './sheet/flatMesh'
import { isEndedSheetMetal, type SheetFeatureLike } from '@/utils/sheetMetalPart'
import { FlatMeshCache, flatMeshKey } from './sheet/flatMeshCache'
import { stableJson } from './builderHash'
import { AssemblyMeasureBuildCache, liveMeasureSolids, type CachedAssemblyBuild } from './assemblyMeasureCache'
import { refsInSpec } from '@/workspace/docRefs'
import { docHashOf } from '@/drive/docHash'
import { sha256HexBytes } from './sha256'
import { measureSelectionResolved } from '@/utils/measure/measureSelection'
import { OCC_CONFUSION } from './solverConstants'
import { MEASURE_STALE, MEASURE_UNRESOLVED, type MeasureOp, type MeasurePickRef, type MeasureAssemblyElementPick, type MeasureAssemblyPick, type MeasureAssemblyPart } from './worker/solverProtocol'
import { MM_PER_LENGTH_UNIT, lengthUnitOf, partToAssemblyScale } from '@/utils/lengthUnit'
import type { OccHandle } from './occ/handleTable'
import type { OccModule, OccShape, OccTrsf } from './occ/occTypes'
import type { PartSolid, BuildState } from './types3d'
import type { KernelPrecision } from './precision'
import type { PartResult, LengthUnit, SketchData, ThreadSiteData, Transform3D } from '../types/cad'
import { markSitesAfter } from './markSites'
import type { Vec3 } from '@/utils/vec3'
import type { DerivedSourceLookup, DerivedSourceRequest, ResolvedDerivedSource } from './derivedSourceTypes'
import { featuresWithDeriveSourceKeys, lookupOfSources } from './derivedSourceTypes'
import {
  derivedCacheGet, derivedCacheKey, derivedCacheOwner, derivedCachePut, derivedSourceTable,
  resetDerivedSourceCache,
} from './derivedSourceCache'
import { bundlePartIds } from './partBundle'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { featureDisplayName } from '@/utils/core/displayNames'
import { NEEDS_PICK_STATUS, NEEDS_PICK_WARNING, SKETCH_NEEDS_PLANE_STATUS, SKETCH_NEEDS_PLANE_WARNING } from '@/utils/core/sketchStatus'

// ─── cross-solve checkpoint cache ───
// The checkpoint cache is not a side table: it IS the OCC handles in this
// HandleTable plus the BuildState that points at them. The table must outlive a
// single solve so the clean-prefix bodies' OCC shapes survive into the next
// build() (mirroring the SharedHarness pattern proven by checkpointMeshReal.test).
// A fresh table per solve (the old behaviour) left every prior handle dangling,
// so findFirstDirty could never reuse a checkpoint and every edit rebuilt the
// whole stack. Keyed by doc id; switching documents discards the old table.
let persistentTable: HandleTable | null = null
let lastBuildState: BuildState | null = null
let lastDocId: string | null = null
// The flat view's lazy meshes (spine, K7): never a build product, so they live
// beside the build state and die with the build that supersedes them.
const flatMeshCache = new FlatMeshCache()
// Assembly kernel measurements reuse built part solids across requests. This
// cache has its own long-lived handle tables, so it survives the open editor's
// cross-solve cache resets and drops on a trap.
const assemblyMeasureCache = new AssemblyMeasureBuildCache()
let assemblyMeasureBuildCount = 0

// ─── solve generation ───
// The token a measurement request names, so the worker can refuse a request
// asked against geometry it no longer holds. A per-boot id because the whole
// cache dies with the Worker (a bare counter would repeat after a respawn),
// plus a counter that moves whenever `lastBuildState` is replaced or cleared.
const bootId = Math.floor(Math.random() * 0x7fffffff).toString(36)
let generationCount = 0
let generation = `${bootId}:0`

function bumpGeneration(): void {
  generationCount += 1
  generation = `${bootId}:${generationCount}`
}

/** The generation of the geometry the cache currently holds. */
export function currentGeneration(): string {
  return generation
}

// The body store a pick made during an open feature edit was made against: the
// pick-boundary checkpoint's snapshot, resolved here at solve time because this
// module is the one place that knows both the boundary and the build state.
let lastPickPartStore: Record<string, PartSolid> | null = null

// Reentrancy guard for the shared state above. `persistentTable`,
// `lastBuildState` and `lastDocId` are single-writer: a second solve entering
// while the first is between its awaits would swap the doc id (or reset the
// table) under a build that is still running, freeing the OCC handles the
// checkpoints point at. Production serializes solves in the WorkerActor, but
// that is out of this module's scope, so the invariant is enforced here rather
// than assumed.
let solveInFlight = false
// Set when the sketch module (solver + topology, one wasm package) trapped.
// The retry must then find a fresh module: a degraded build that reports a
// sketch "exception" would hide the dead kernel behind ok:true in the drive
// reply.
let sketchReloadRequired = false

/** Drop the cross-solve cache (handles + state). Called on doc switch. */
function resetLocalSolveCache(): void {
  const table = persistentTable
  persistentTable = null
  lastBuildState = null
  lastDocId = null
  lastPickPartStore = null
  flatMeshCache.clear()
  // Whatever a measurement was asked against is gone with the cache.
  bumpGeneration()
  if (!table) return
  try {
    table.disposeAll()
  } catch (e) {
    // A delete that traps proves the heap was already undefined; recovery has
    // to drop every other handle without touching it again.
    if (isKernelTrap(e)) recoverTrap(e)
    throw e
  }
}

// Loader seam. Default is loadOccWeb (main-thread DOM loader); the Worker
// bootstrap installs the DOM-free loadOccWorker; tests inject the node
// MEMFS-backed module to drive the real production entry off-thread.
let occLoaderOverride: (() => Promise<OccModule | null>) | null = null
// The loader's own memo reset. `occCell.reset()` forgets the module this module
// holds, but every loader memoizes the instantiated module too, so without this
// the next load would hand back the same corrupt instance after a trap.
let occLoaderReset: (() => void) | null = null

// The OCC module cell, memoized per successful result. The null/rejection
// eviction matters here: the Worker preloads the kernel at spawn, so that one
// load is the only early attempt a session gets, and pinning a failure would
// read as "OCC unavailable" for the Worker's whole lifetime. The loaders below
// this cell already evict their own failed promises so the next call retries.
const occCell = memoizedLoad(async (): Promise<OccModule | null> => {
  const loader = occLoaderOverride ?? loadOccWeb
  return loader()
})

/**
 * Install the OCC loader. The Worker bootstrap calls this with the DOM-free
 * worker loader; without it the main-thread loadOccWeb is used. `reset` drops
 * the loader's own module memo, which trap recovery needs to instantiate a
 * fresh module; without it the loader would replay the trapped one. Resetting
 * the cell drops whatever a previous loader had cached.
 */
export function setOccLoader(
  loader: (() => Promise<OccModule | null>) | null,
  reset: (() => void) | null = null,
): void {
  occLoaderOverride = loader
  occLoaderReset = reset
  occCell.reset()
}

/**
 * Discard everything that points into the trapped module. Deliberately does NOT
 * call `disposeAll()`: every handle's `.delete()` would run C++ on the corrupt
 * heap, which can trap again. The module is going away, so its allocations go
 * with it; dropping the references is the safe cleanup.
 *
 * Returns whether every module the trap killed has a live replacement. False
 * only for a sketch-package trap whose loader produced no module: the next
 * build would still find the dead instance, so the fault must not claim a
 * reload (and the MCP host drops the worker instead).
 */
function recoverLocalKernel(): boolean {
  // The sketch solver is a separate wasm instance with its own heap, so an OCC
  // trap cannot have damaged it; only discard it when the trap came out of it.
  // A byte-injected sketch module has no loader to re-run, so dropping it for
  // an OCC fault would degrade every later sketch.
  const sketchFault = consumeSketchTrap()
  persistentTable = null
  lastBuildState = null
  lastDocId = null
  lastPickPartStore = null
  // The measurement builds and cached source shapes point into the dead module too.
  assemblyMeasureCache.clear(false)
  resetDerivedSourceCache({ dispose: false })
  // The trapped heap is gone, so nothing a measurement named survives.
  bumpGeneration()
  if (occLoaderReset) occLoaderReset()
  // The default main-thread loader memoizes its own module; an injected test
  // loader owns whatever cache it has, so only the default path is reset here.
  else if (occLoaderOverride === null) resetOccWeb()
  occCell.reset()
  if (!sketchFault) return true
  sketchReloadRequired = true
  return resetSketchSolverAfterTrap()
}

/** A trap that escaped the build is not a document verdict: recover, then
 *  report it as a typed fault so the drive boundary can surface a failed
 *  kernel rather than a feature error. */
function recoverTrap(e: unknown): never {
  const detail = extractErrorMessage(e)
  const reloaded = recoverLocalKernel()
  throw new KernelFault(detail, reloaded)
}

/**
 * Whether a sketch-package trap left the kernel without a replacement: the
 * reload latch is set and the module it needs is still missing.
 *
 * A headless worker asks this after every op. A `run` reports its kernel fault
 * as `solve.lastError` rather than as a thrown error (the reply must keep its
 * checkpoint and step outcomes), so an unrecovered fault would never reach the
 * host's error path; this is the state the host restarts the worker on.
 */
export function kernelReloadRequired(): boolean {
  return sketchReloadRequired && (!isSketchSolverReady() || !isSketchTopologyReady())
}

/** Run kernel cleanup, converting a disposal trap into the same reload path.
 *  Kept as a function so a trap can fail the solve from a finally block without
 *  a throw statement there (`no-unsafe-finally`). */
function cleanupKernel(cleanup: () => void): void {
  try {
    cleanup()
  } catch (e) {
    if (isKernelTrap(e)) recoverTrap(e)
    throw e
  }
}

/** @internal test-only: inject an OCC loader and reset all cached state. */
export function setSolveLocalsForTest(
  loader: (() => Promise<OccModule | null>) | null,
  reset: (() => void) | null = null,
): void {
  assemblyMeasureCache.clear()
  setOccLoader(loader, reset)
  resetLocalSolveCache()
  resetDerivedSourceCache({ dispose: true })
  solveInFlight = false
  sketchReloadRequired = false
}

/** @internal test-only: drop the assembly measure build cache and its handles. */
export function clearAssemblyMeasureCacheForTest(): void {
  assemblyMeasureCache.clear()
}

/** @internal test-only: how many assembly measure part builds have run. */
export function assemblyMeasureBuildCountForTest(): number {
  return assemblyMeasureBuildCount
}

/** @internal test-only: reset the assembly measure build counter. */
export function resetAssemblyMeasureBuildCountForTest(): void {
  assemblyMeasureBuildCount = 0
}

/** @internal test-only: total live handles held by the assembly measure cache. */
export function assemblyMeasureCacheLiveHandlesForTest(): number {
  return assemblyMeasureCache.liveHandleCount()
}

/** @internal test-only: the persistent cross-solve HandleTable, so leak-gate
 *  tests can assert its live handle count stays bounded across solves. */
export function persistentTableForTest(): HandleTable | null {
  return persistentTable
}

/** @internal test-only: the state the next solve takes as prevState, so tests
 *  can inspect the partial state a stopped build left. */
export function lastBuildStateForTest(): BuildState | null {
  return lastBuildState
}

/** Load (or return the already-loaded) OCC module; a failed load retries on the
 *  next call instead of pinning "unavailable". */
function ensureOcc(): Promise<OccModule | null> {
  return occCell.load()
}

/**
 * Start the OCC load without solving anything, so the first document open
 * finds the kernel already compiled. Shares ensureOcc's cell: a solve that
 * arrives mid-load awaits the same promise instead of starting a second one.
 */
export function preloadOcc(): Promise<OccModule | null> {
  return ensureOcc()
}

/**
 * Tessellate every body in the store and return per-body mesh/edge/vertex
 * data. Used as ``BuildDeps.tessellateParts``.
 */
export function tessellateParts(
  oc: OccModule,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const [bodyId, body] of Object.entries(partStore)) {
    if (body.shape == null) continue
    try {
      const shape = body.shape
      // Read once for the two passes below that both sort the faces by them.
      const faceFacts = timePhase('render.faceFacts', () => readFaceFacts(oc, table.get(shape)))
      const mesh = timePhase('render.mesh', () => solidToMesh(oc, table, shape, {
        faceFacts,
        createdBy: body.created_by || '',
        partId: body.id,
        faceAncestry: body.face_ancestry ?? null,
        faceCapAncestry: body.face_cap_ancestry ?? null,
        faceUuids: body.face_uuids ?? null,
        faceOwner: body.face_owner ?? null,
        profileQueries: body.profile_queries ?? [],
        newElements: newIndexSets(body.brep_new, shape),
        modifiedBy: body.modified_by,
      }))
      const edgeResult = timePhase('render.edges', () => solidToEdges(oc, table, shape, {
        createdBy: body.created_by || '',
        partId: body.id,
        profileQueries: body.profile_queries ?? [],
        edgeAncestry: body.edge_ancestry ?? null,
        edgeUuids: body.edge_uuids ?? null,
        edgeOwner: body.edge_owner ?? null,
        faceNames: body,
        newElements: newIndexSets(body.brep_new, shape),
        modifiedBy: body.modified_by,
        // The final render pass owns the class; the mesh-free metadata pass
        // below deliberately leaves it out.
        computeConvexity: true,
      }))
      const vertexResult = timePhase('render.vertices', () => solidToVertices(oc, table, shape, {
        createdBy: body.created_by || '',
        partId: body.id,
        profileQueries: body.profile_queries ?? [],
        faceUuids: body.face_uuids ?? null,
        edgeUuids: body.edge_uuids ?? null,
        newElements: newIndexSets(body.brep_new, shape),
        modifiedBy: body.modified_by,
      }))
      // One face-edge walk feeds both lists below (solidFaceEdgeData).
      const faceEdgeData = timePhase('render.faceEdges', () =>
        solidFaceEdgeData(oc, table, shape, edgeResult.edge_queries, faceFacts))
      // Per-face boundary edge queries: a face pick projects as a closed wire.
      mesh.face_edge_queries = faceEdgeData.face_edge_queries
      // The edges each face meets twice, so the selector can tell a seam from
      // an open shell's free edge (both are listed by one face only).
      mesh.face_seam_queries = faceEdgeData.face_seam_queries
      out[bodyId] = {
        // The token the main thread carries a body object by: it is minted
        // exactly when this body is tessellated here (kernel/meshRev.ts), so a
        // body the mesh reuse served keeps the token of the build that meshed it.
        mesh_rev: nextMeshRev(),
        mesh,
        edges: edgeResult.edges,
        edge_queries: edgeResult.edge_queries,
        edge_vertices: edgeResult.edge_vertices,
        edge_uuids: edgeResult.edge_uuids,
        edge_created_by: edgeResult.edge_created_by,
        ...(edgeResult.edge_ends && { edge_ends: edgeResult.edge_ends }),
        vertices: vertexResult.vertices,
        vertex_queries: vertexResult.vertex_queries,
        vertex_uuids: vertexResult.vertex_uuids,
        vertex_created_by: vertexResult.vertex_created_by,
        // The same walk, kept as sparse display indices: the viewport skips
        // these seams and the vertices that end no visible open edge. The arrays
        // above are untouched, so every name and query stays byte-identical.
        hidden_edges: faceEdgeData.hidden_edges,
        hidden_vertices: faceEdgeData.hidden_vertices,
        created_by: body.created_by ?? '',
        modified_by: body.modified_by ?? [],
        ...(body.import_color ? { import_color: body.import_color } : {}),
      }
    } catch (e) {
      // A trap is not this body's problem: the module is unusable, so the whole
      // build must abort and reload rather than record a per-body log and go on
      // reading a corrupt heap.
      if (isKernelTrap(e)) throw e
      // Non-fatal: a body that fails to tessellate still has valid topology, so
      // the rest of the document still solves. Reported in every build: dropping
      // the only body of a STEP import leaves a document that solved "ok" and
      // renders nothing, and this log is the sole way to tell that from an empty
      // file (that is exactly how the assembly-sized `bodyFrame` overflow hid).
      console.error(`[kernel] body ${bodyId} failed to tessellate; it will not render`, e)
    }
  }
  return out
}

/**
 * Mesh-free B-rep identification for every body in the store: face
 * centroid/normal/surface_type/classifiers + face/edge/vertex ancestry queries,
 * with NO triangulation. Used as ``BuildDeps.extractBrepMetadata`` so the
 * feature loop registers ancestry off the B-rep alone; the expensive
 * ``solidToMesh`` runs once post-loop for rendering. The returned shape matches
 * ``tessellateParts`` (a ``mesh`` with empty geometry arrays but populated
 * ``face_data``/``face_queries``) so the builder's registration path is
 * identical whether it is handed metadata or a full mesh.
 */
export function extractBrepMetadata(
  oc: OccModule,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const [bodyId, body] of Object.entries(partStore)) {
    if (body.shape == null) continue
    const scope = new DisposeScope()
    try {
      const solid = table.get<OccShape>(body.shape)
      const shape = body.shape
      const { face_data, face_queries, face_uuids, face_created_by } = timePhase('meta.faces', () =>
        readShapeFaceMetadata(oc, scope, solid, {
          createdBy: body.created_by || '',
          partId: body.id,
          faceAncestry: body.face_ancestry ?? null,
          faceCapAncestry: body.face_cap_ancestry ?? null,
          faceUuids: body.face_uuids ?? null,
          faceOwner: body.face_owner ?? null,
          profileQueries: body.profile_queries ?? [],
          newElements: newIndexSets(body.brep_new, shape),
          modifiedBy: body.modified_by,
        }))
      const mesh: TessMesh = {
        vertices: [],
        faces: [],
        face_data,
        triangle_to_face: [],
        face_queries,
        face_uuids,
        face_created_by,
        is_fallback: false,
      }
      const edgeResult = timePhase('meta.edges', () => solidToEdges(oc, table, shape, {
        createdBy: body.created_by || '',
        partId: body.id,
        profileQueries: body.profile_queries ?? [],
        edgeAncestry: body.edge_ancestry ?? null,
        edgeUuids: body.edge_uuids ?? null,
        edgeOwner: body.edge_owner ?? null,
        faceNames: body,
        newElements: newIndexSets(body.brep_new, shape),
        modifiedBy: body.modified_by,
      }))
      const vertexResult = timePhase('meta.vertices', () => solidToVertices(oc, table, shape, {
        createdBy: body.created_by || '',
        partId: body.id,
        profileQueries: body.profile_queries ?? [],
        faceUuids: body.face_uuids ?? null,
        edgeUuids: body.edge_uuids ?? null,
        newElements: newIndexSets(body.brep_new, shape),
        modifiedBy: body.modified_by,
      }))
      out[bodyId] = {
        mesh,
        edges: edgeResult.edges,
        edge_queries: edgeResult.edge_queries,
        edge_vertices: edgeResult.edge_vertices,
        edge_uuids: edgeResult.edge_uuids,
        edge_created_by: edgeResult.edge_created_by,
        ...(edgeResult.edge_ends && { edge_ends: edgeResult.edge_ends }),
        vertices: vertexResult.vertices,
        vertex_queries: vertexResult.vertex_queries,
        vertex_uuids: vertexResult.vertex_uuids,
        vertex_created_by: vertexResult.vertex_created_by,
        created_by: body.created_by ?? '',
        modified_by: body.modified_by ?? [],
      }
    } catch (e) {
      if (isKernelTrap(e)) throw e
      // Non-fatal: a body whose B-rep cannot be read just lacks ancestry, as in
      // the tessellation path -- and reported in every build for the same reason.
      console.error(`[kernel] body ${bodyId} failed B-rep identification; it loses its ancestry`, e)
    } finally {
      scope.dispose()
    }
  }
  return out
}

/**
 * Wire the builder dependencies for a given OCC module / scope / handle table.
 * Shared by ``solveLocally`` (persistent cross-solve table) and ``exportLocally``
 * (ephemeral table) so both build a document through the identical pipeline.
 */
/** Per-build context the leaf solvers read beside the document spec. */
export interface KernelFeatureContext {
  derivedSources?: DerivedSourceLookup
  lengthUnit?: LengthUnit
}

function buildDeps(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  files?: ReadonlyMap<string, Uint8Array>,
  context: KernelFeatureContext = {},
): BuildDeps {
  return {
    trySolveFeature: createFeatureSolver(oc, scope, table, files, context),
    // Registers solved sketch plane/topology (_pt_/_topo_) so downstream
    // features resolve the profile; the builder handles brep ancestry
    // separately after tessellation.
    postRegister,
    // Seed builtin planes/origin so queries like `@builtin_plane_right`
    // (mirror plane resolution) resolve as repo elements.
    initGlobalRepo,
    tessellateParts: (partStore, _repo) => tessellateParts(oc, table, partStore),
    extractBrepMetadata: (partStore, _repo) => extractBrepMetadata(oc, table, partStore),
    indexModifierDiffs: (partStore) => indexModifierDiffs(oc, table, partStore),
    // Cross-solve checkpoint cache: retain each checkpoint's shape so it
    // survives a downstream consume/free and into the next build; copy it on
    // restore so the rebuilt tail consumes an independent shape (registered
    // under RESTORE_OWNER so the copy dies with its build); evict a discarded
    // checkpoint's retained shapes by owner. The eviction drops BOTH remaining
    // owners of the outgoing generation: the checkpoint retain, and the base
    // body registration -- which partSplit tags with the PRODUCING feature id,
    // covering shapes the fid created AND replacements it made while modifying
    // another feature's body. Without the second release every superseded
    // shape strands forever: the retain alone leaves rc>=1, and for a modifier
    // edit the leftover ref sits under a still-clean creator.
    retainCheckpointShape: (h, owner) => table.retain(h, owner),
    copyPartShape: (h, owner) => table.register(copyShape(oc, scope, table.get<OccShape>(h)), owner),
    releaseCheckpoint: (fid) => {
      table.releaseOwner('cp:' + fid)
      table.releaseOwner(fid)
    },
    releaseRestoreCopies: () => table.releaseOwner(RESTORE_OWNER),
    // The _validate comparison build gets throwaway wiring (the exportLocally
    // pattern): its BuildState is discarded the moment validation ends, so on
    // the persistent table every inner shape would strand under cp:<fid> /
    // <fid> owners no later eviction can name -- one full solid generation
    // per validated solve. A fresh scope + table, both disposed after,
    // contain that generation completely and cannot disturb outer accounting.
    isolatedValidationDeps: () => {
      const isoScope = new DisposeScope()
      const isoTable = new HandleTable()
      return {
        deps: buildDeps(oc, isoScope, isoTable, files, context),
        dispose: () => {
          isoScope.dispose()
          isoTable.disposeAll()
        },
      }
    },
  }
}

interface SolveLocalOptions {
  prevState?: BuildResponse['_build_state'] | null
  pickBoundary?: number | null
  rollbackPosition?: number | null
  validate?: boolean
  bypassCache?: boolean
  // Test-only parity oracle for reused meshes (BuildOptions.verifyMeshReuse).
  verifyMeshReuse?: boolean
  // Import file bytes by registry id, resolved on the main thread. Kept off the
  // wire options so runtime buffers never ride in a structured-cloneable option.
  files?: ReadonlyMap<string, Uint8Array>
  // The host's derived source closure, already resolved to cached solids by
  // `resolveDerivedSources` (worker) or the headless drive.
  derivedSources?: DerivedSourceLookup
  // Asked at each feature boundary (the Worker: "a newer solve was submitted").
  // When given, the build yields a macrotask per feature so that request can
  // land; a true answer stops it, keeps the finished checkpoints as the next
  // solve's prevState, and throws `SolveSuperseded`. Absent, the build is one
  // synchronous call as before.
  shouldAbort?: () => boolean
}

/**
 * Solve a document locally through the TS/WASM kernel.
 *
 * Returns the ``BuildResponse`` on success, or ``null`` when OCC.js is not
 * available (will return null).
 *
 * Not reentrant: an overlapping call throws rather than interleave two builds
 * over the shared cross-solve cache.
 */
export async function solveLocally(
  spec: Record<string, unknown>,
  options: SolveLocalOptions = {},
): Promise<BuildResponse | null> {
  // Refuse rather than corrupt: the shared build state below has no locking, so
  // an overlapping solve is a caller bug (solves must be serialized) and a loud
  // rejection is recoverable, while a silently interleaved build is not.
  if (solveInFlight) {
    throw new Error(
      '[solveLocally] a solve is already in flight; the cross-solve checkpoint cache ' +
      'is single-writer, serialize solves (the WorkerActor does) instead of overlapping them',
    )
  }
  solveInFlight = true
  try {
    try {
      return await solveLocallyGuarded(spec, options)
    } catch (e) {
      if (!(e instanceof KernelFault)) throw e
      // A trap is not a property of the document until it repeats. The first
      // one already discarded the module and cache, so this attempt starts from
      // a fresh instance and a full build (the caller's prevState pointed into
      // the dead cache and must not be reused).
      return await solveLocallyGuarded(spec, { ...options, prevState: null, bypassCache: false })
    }
  } finally {
    solveInFlight = false
  }
}

/** Load OCC and the Rust sketch modules for a build. A trap during the load is
 *  already a dead kernel; a sketch module that trapped earlier must be present,
 *  or the build would degrade into per-sketch feature exceptions. */
async function loadKernelForBuild(): Promise<OccModule | null> {
  let oc: OccModule | null
  let sketch: Awaited<ReturnType<typeof initSketchSolver>>
  try {
    const [loaded, sketchLoaded] = await Promise.all([ensureOcc(), initSketchSolver()])
    oc = loaded
    sketch = sketchLoaded
  } catch (e) {
    if (isKernelTrap(e)) recoverTrap(e)
    throw e
  }
  // A sketch-package trap cannot be recovered by building without the module:
  // that turns every sketch into a feature exception, which the drive reply
  // reads as ok. Keep the latch until a reload actually succeeds.
  if (sketchReloadRequired && (sketch === null || !isSketchTopologyReady())) {
    throw new KernelFault('the sketch solver could not be reloaded after a trap', false)
  }
  sketchReloadRequired = false
  return oc
}

/** The solve proper. Only ever called with the reentrancy guard held. */
async function solveLocallyGuarded(
  spec: Record<string, unknown>,
  options: SolveLocalOptions,
): Promise<BuildResponse | null> {
  // OCC and the Rust sketch solver must both be ready before build() runs;
  // loadKernelForBuild awaits both in parallel and enforces the post-trap
  // reload requirement. A null result (wasm absent) is fine: sketch features
  // then throw and the builder records them.
  const oc = await loadKernelForBuild()
  if (!oc) {
    // Dev-only diagnostics: this runs on every solve in the hot path, so prod
    // builds stay silent (same gate as handleTable/loadOccWeb).
    if (isDevBuild()) console.log('[solveLocally] OCC.js not available, returning null')
    return null
  }

  // A document switch invalidates every cached checkpoint handle: drop them
  // before solving the new doc so its handles do not pile up behind the old.
  // This cache belongs to the open editor's document; a one-off build of
  // another document (a bundle, projection or any derivable artifact) must go
  // through runEphemeralBuild instead of switching the cache's document.
  const docId = typeof spec.id === 'string' ? spec.id : null
  if (docId !== lastDocId) {
    resetLocalSolveCache()
    lastDocId = docId
  }

  const scope = new DisposeScope()
  const table = (persistentTable ??= new HandleTable())
  // Caller override (tests) wins; otherwise feed the prior solve's state so the
  // builder restores the clean prefix and rebuilds only the dirty tail.
  // When bypassCache is set the previous cache is ignored, the solve builds
  // every feature from scratch (used by the explicit re-solve button).
  const prevState = options.bypassCache
    ? null
    : (options.prevState !== undefined ? options.prevState : lastBuildState)

  let faulted = false
  try {
    const deps = buildDeps(oc, scope, table, options.files, {
      derivedSources: options.derivedSources,
      lengthUnit: lengthUnitOf(spec.length_unit),
    })

    // bypassCache discards the whole previous build, so the builder sees no
    // prevState and its eviction loop never runs: every checkpoint retain,
    // base body registration and restore copy of the outgoing generation would
    // strand in the persistent table. Release them here, where that cache
    // lives, through the same wiring a normal incremental build uses.
    if (options.bypassCache && lastBuildState) {
      for (const fid of lastBuildState.feature_order) deps.releaseCheckpoint?.(fid)
      deps.releaseRestoreCopies?.()
    }

    // An import's spec carries its file id, never its bytes, so a replaced file
    // would leave the feature clean and the restored checkpoint would serve the
    // old geometry and colour. Fold the digested bytes into the spec the dirty
    // check compares; this is the only place that sees both the document and
    // the file map, so every path through the cache gets it.
    const digestedFeatures = Array.isArray(spec.features)
      ? featuresWithImportDigests(
        spec.features as ImportFeatureShape[],
        options.files,
        options.rollbackPosition ?? spec.features.length,
      )
      : null
    const digested = digestedFeatures === null || digestedFeatures === spec.features
      ? spec
      : { ...spec, features: digestedFeatures }
    // A derive's source closure key (or its refusal state) is part of what
    // makes that feature dirty, the same way an import's file digest does.
    const keyedFeatures = Array.isArray(digested.features)
      ? featuresWithDeriveSourceKeys(
        digested.features as Array<{ kind?: unknown; derive_part?: { source?: unknown } | null }>,
        options.derivedSources,
        options.rollbackPosition ?? digested.features.length,
      )
      : digested.features
    const keyed = keyedFeatures === digested.features
      ? digested
      : { ...digested, features: keyedFeatures }
    const specForBuild = options.validate
      ? { ...keyed, _validate: true }
      : keyed

    const buildOptions = {
      prevState,
      pickBoundary: options.pickBoundary ?? null,
      rollbackPosition: options.rollbackPosition ?? null,
      verifyMeshReuse: options.verifyMeshReuse === true,
    }
    const outcome = options.shouldAbort
      ? await buildAbortable(specForBuild, buildOptions, deps, options.shouldAbort)
      : build(specForBuild, buildOptions, deps)
    if ('aborted' in outcome) {
      // The partial state is the cache now: the previous generation's tail was
      // released at build start, so nothing a measurement named survives, and
      // there is no pick world.
      lastBuildState = outcome.state
      bumpGeneration()
      lastPickPartStore = null
      throw new SolveSuperseded()
    }
    const response = outcome
    // Remember the state (and the live handles it points at) for the next solve.
    lastBuildState = response._build_state
    // The flat mesh depends on this build's mesh revisions and sheet state; a
    // cached one from the previous generation could name a face that moved.
    flatMeshCache.clear()
    attachSheetResults(response)
    // The token moves with the state: the previous generation's geometry is now
    // a clean prefix of this build's, and only this state's snapshots are live.
    bumpGeneration()
    response.generation = generation
    lastPickPartStore = pickPartStoreOf(spec, response._build_state, options)
    return response
  } catch (e) {
    if (isKernelTrap(e)) {
      // The transient scope must not be disposed on the corrupt heap; recoverTrap
      // drops the module the allocations belong to.
      faulted = true
      recoverTrap(e)
    } else if (e instanceof MeshReuseMismatchError) {
      // build() already released the outgoing generation's tail before the
      // oracle threw, so the kept state names freed handles. Start cold, or the
      // mismatch is buried under "handle not live" errors on the next solve.
      resetLocalSolveCache()
    }
    throw e
  } finally {
    // Only the transient scope is dropped. The HandleTable persists across
    // builds: build()'s per-checkpoint retain/releaseOwner manages its handles,
    // and the clean-prefix shapes must stay live for the next incremental solve.
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
      })
    }
  }
}

// ─── local STEP/STL export ───

export interface LocalExportOptions {
  // Output format.
  format: 'step' | 'stl'
  // Export this single body; omitted/null exports the whole assembly. The drive
  // CLI and the worker share this spelling, so it stays the wire one.
  bodyId?: string | null
  // Export a chosen subset of bodies. A non-empty list takes precedence over
  // `bodyId`; the bodies are compounded so one file can hold all of them.
  bodyIds?: string[] | null
  // STL only: the mesh quality preset from the export dialog. STEP ignores it.
  tessellation?: TessellationPreset
}

/**
 * Resolve the TopoDS shape to export from a completed build. With a ``bodyId``
 * or a non-empty ``bodyIds`` it returns that body's solid / a compound of those
 * solids; otherwise it returns the lone body's solid, or a compound of every
 * body's solid for a multi-body assembly. A compound, not a boolean fuse, so
 * disjoint parts export cleanly.
 */
function resolveExportShape(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  state: BuildState,
  partId: string | null,
  partIds: readonly string[] | null,
): OccShape | null {
  const order = state.feature_order
  const chosen = partIds && partIds.length > 0
    ? [...new Set(partIds)]
    : partId ? [partId] : null
  const refuseMissing = (id: string, live: readonly string[]): never => {
    // Name the live ids in the refusal: the caller picked the id, so the
    // answer has to be the set it can pick from.
    throw new ExportSelectionError(
      `export: part '${id}' not found; live parts: ${live.join(', ') || 'none'}`,
    )
  }
  if (!order.length) {
    if (chosen) refuseMissing(chosen[0], [])
    return null
  }
  // Parts accumulate across the feature stack, so the last feature's snapshot
  // is the final body set (deletions already removed). Its shape handles are
  // retained in `table` until disposeAll, so they are safe to dereference here.
  const lastCp = state.checkpoints[order[order.length - 1]]
  if (!lastCp) {
    if (chosen) refuseMissing(chosen[0], [])
    return null
  }
  const parts = lastCp.body_store_snapshot
  if (chosen) {
    const live = Object.keys(parts).filter(id => parts[id].shape != null)
    const solids = chosen.map((id) => {
      const part = parts[id]
      if (!part || part.shape == null) return refuseMissing(id, live)
      return table.get<OccShape>(part.shape)
    })
    return compoundOf(oc, scope, solids)
  }
  const solids = Object.values(parts).filter((b) => b.shape != null)
  if (solids.length === 0) return null
  return compoundOf(oc, scope, solids.map((b) => table.get<OccShape>(b.shape!)))
}

/**
 * A compound of `shapes`, or the lone shape when there is only one. Disjoint
 * solids assemble (never boolean-fuse): overlapping parts of an assembly are a
 * modelling fact to export, not an error to resolve.
 */
function compoundOf(oc: OccModule, scope: DisposeScope, shapes: OccShape[]): OccShape | null {
  if (shapes.length === 0) return null
  if (shapes.length === 1) return shapes[0]
  const builder = scope.track(new oc.BRep_Builder())
  const compound = scope.track(new oc.TopoDS_Compound())
  builder.MakeCompound(compound)
  for (const shape of shapes) builder.Add(compound, shape)
  return compound
}

/** The authored spec an export build takes (the solve payload plus its
 *  rollback position). Kept named so the inspect and bytes-only entries share
 *  one shape. */
type ExportSpec = Record<string, unknown>

/** What an export build left behind: the bytes and the build they came from.
 *  The response is what lets a reply report the features the file was made
 *  from, so a partial or failed feature is visible beside the file. */
export interface LocalExportOutcome {
  bytes: Uint8Array | null
  response: BuildResponse
}

/**
 * Build a document and serialise the result to STEP or STL bytes, entirely in
 * the WASM kernel (no backend round-trip). Returns ``null`` when OCC.js is
 * unavailable; the bytes are null when the document produced no solid body.
 *
 * Runs a fresh full build on an ephemeral handle table so it never disturbs
 * ``solveLocally``'s persistent cross-solve cache.
 */
export async function exportLocallyInspect(
  spec: ExportSpec,
  opts: LocalExportOptions,
  files?: ReadonlyMap<string, Uint8Array>,
  context: KernelFeatureContext = {},
): Promise<LocalExportOutcome | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null

  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    const response = build(spec, { prevState: null }, buildDeps(oc, scope, table, files, {
      ...context,
      lengthUnit: context.lengthUnit ?? lengthUnitOf(spec.length_unit),
    }))
    const shape = resolveExportShape(oc, scope, table, response._build_state, opts.bodyId ?? null, opts.bodyIds ?? null)
    const unitScale = MM_PER_LENGTH_UNIT[lengthUnitOf(spec.length_unit)]
    return { bytes: shape ? serialiseShape(oc, scope, shape, opts, unitScale) : null, response }
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    // A trapped module must not be touched again: both the scope and the table
    // would run delete() on the undefined heap.
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}

const ENDED_SHEET_FLAT_REFUSAL = 'this part is not a sheet metal part: its sheet has ended; convert it again to flatten'

/** Refuse the on-request flat paths on a document whose last Convert was ended:
 *  the ended body keeps no sheet, and the generic untracked flatten is for
 *  parts that were never sheet metal. */
function refuseEndedSheetFlat(spec: { features?: unknown; rollback_position?: unknown }): void {
  const all = Array.isArray(spec.features) ? spec.features as SheetFeatureLike[] : []
  // The build solves only the rollback prefix; an End parked past the bar is
  // not applied, so the sheet is still tracked there.
  const limit = typeof spec.rollback_position === 'number'
    ? Math.max(0, Math.min(Math.trunc(spec.rollback_position), all.length))
    : all.length
  if (isEndedSheetMetal(all.slice(0, limit))) throw new Error(ENDED_SHEET_FLAT_REFUSAL)
}

// One selected part's sheet state after a build: the body store is authoritative
// for a tracked sheet; the feature results say whether an End closed it.
function partSheetState(
  response: BuildResponse,
  spec: { features?: unknown; rollback_position?: unknown },
  partId: string,
  parts: Record<string, PartSolid>,
): 'tracked' | 'ended' | 'none' {
  if (parts[partId]?.sheet !== undefined) return 'tracked'
  const all = Array.isArray(spec.features) ? spec.features as (SheetFeatureLike & { id?: string })[] : []
  const limit = typeof spec.rollback_position === 'number'
    ? Math.max(0, Math.min(Math.trunc(spec.rollback_position), all.length))
    : all.length
  let touched: 'tracked' | 'ended' | 'none' = 'none'
  for (const feature of all.slice(0, limit)) {
    if (feature.kind !== 'sheet_metal_start' && feature.kind !== 'sheet_metal_end') continue
    const result = response.result[String(feature.id ?? '')] as
      | { body_id?: unknown; body_ids?: unknown }
      | undefined
    if (result === undefined) continue
    const partIds = Array.isArray(result.body_ids)
      ? result.body_ids.filter((id): id is string => typeof id === 'string')
      : typeof result.body_id === 'string' ? [result.body_id] : []
    if (!partIds.includes(partId)) continue
    touched = feature.kind === 'sheet_metal_end' ? 'ended' : 'tracked'
  }
  return touched
}

/** A flat export request: the sheet body, or a fixed face on an untracked one. */
export interface LocalFlatExportOptions {
  bodyId?: string | null
  face?: string
  k?: number
  thickness?: number
  partName?: string
  bodyName?: string
  includeBendTable?: boolean
}

interface FlatExportBuild {
  oc: OccModule
  scope: DisposeScope
  table: HandleTable
  response: BuildResponse
  partId: string
  shape: OccShape
  sheet: RecognizedSheetState
}

function recognizedSheetState(
  start: string,
  seed: SheetSeed,
  result: SheetRecognition,
): RecognizedSheetState {
  return {
    start,
    seed: { ...seed, previous: previousIdMap(result.model) },
    model: result.model,
    flat: result.flat,
    notes: result.notes,
    roles: result.roles,
    face_uuids: result.face_uuids,
    edge_uuids: result.edge_uuids,
  }
}

/** The one sheet a flat export resolves: the tracked body the id names, or
 *  the body a fixed face names, recognized on request with a default seed. */
function flatExportBuild(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  response: BuildResponse,
  opts: LocalFlatExportOptions,
): FlatExportBuild {
  const store = finalPartStoreOf(response._build_state) ?? {}
  if (opts.face !== undefined) {
    const found = resolveSheetFixedFace(
      oc, scope, table, store, opts.face, finalRepoOf(response._build_state),
    )
    if (found === null) throw new Error('the flat face no longer exists')
    if (found.faceUuid === null) throw new Error('this face has no stable name; pick another')
    const tracked = found.part.sheet
    if (tracked !== undefined) {
      return {
        oc, scope, table, response,
        partId: found.partId, shape: found.shape, sheet: tracked,
      }
    }
    const seed = flatSeed(found.faceUuid, opts.k ?? DEFAULT_K_FACTOR, opts.thickness)
    const result = recognizeBody(oc, scope, { solid: found.part, shape: found.shape }, seed)
    if (!result.ok) throw new Error(refusalText(result.refusal))
    return {
      oc, scope, table, response,
      partId: found.partId, shape: found.shape,
      sheet: recognizedSheetState('', seed, result),
    }
  }
  const ids = Object.keys(store).filter((id) => store[id].shape !== null)
  const partId = opts.bodyId ?? (ids.length === 1 ? ids[0] : undefined)
  if (partId === undefined || store[partId] === undefined) {
    throw new Error(opts.bodyId === undefined || opts.bodyId === null
      ? 'the document has several bodies; name the sheet body to export'
      : `no body "${opts.bodyId}" in the solved document`)
  }
  const part = store[partId]
  if (part.shape === null) throw new Error(`body "${partId}" has no solid`)
  const initial = part.sheet
  if (initial === undefined) throw new Error('the body is not a sheet; convert it or pass `face`')
  const shape = table.get<OccShape>(part.shape)
  return { oc, scope, table, response, partId, shape, sheet: initial }
}

/** One flat pattern as DXF bytes, from a fresh build of a document. The same
 *  path MCP `export dxf_flat` runs; the caller owns the written file. */
export async function exportFlatDxfLocally(
  spec: ExportSpec,
  opts: LocalFlatExportOptions,
  files?: ReadonlyMap<string, Uint8Array>,
  context: KernelFeatureContext = {},
): Promise<LocalExportOutcome | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null
  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    refuseEndedSheetFlat(spec)
    const response = build(spec, { prevState: null }, buildDeps(oc, scope, table, files, {
      ...context,
      lengthUnit: context.lengthUnit ?? lengthUnitOf(spec.length_unit),
    }))
    const built = flatExportBuild(oc, scope, table, response, opts)
    const bytes = flatDxfBytes({
      sheet: built.sheet,
      partName: opts.partName ?? 'part',
      bodyName: opts.bodyName ?? built.partId,
      unit: lengthUnitOf(spec.length_unit),
      ...(opts.includeBendTable !== undefined && { includeBendTable: opts.includeBendTable }),
    })
    return { bytes, response }
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}

/** The flat solid as STEP bytes, from a fresh build. Laser shops take a STEP
 *  flat as readily as a DXF; the solid is the same pattern, extruded by t. */
export async function exportFlatStepLocally(
  spec: ExportSpec,
  opts: LocalFlatExportOptions & Pick<LocalExportOptions, 'tessellation'>,
  files?: ReadonlyMap<string, Uint8Array>,
  context: KernelFeatureContext = {},
): Promise<LocalExportOutcome | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null
  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    refuseEndedSheetFlat(spec)
    const response = build(spec, { prevState: null }, buildDeps(oc, scope, table, files, {
      ...context,
      lengthUnit: context.lengthUnit ?? lengthUnitOf(spec.length_unit),
    }))
    const built = flatExportBuild(oc, scope, table, response, opts)
    const solid = buildFlatSolid(oc, scope, { sheet: built.sheet, foldedShape: built.shape })
    const unitScale = MM_PER_LENGTH_UNIT[lengthUnitOf(spec.length_unit)]
    const bytes = serialiseShape(
      oc, scope, solid.shape,
      { format: 'step', tessellation: opts.tessellation },
      unitScale,
    )
    return { bytes, response }
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}

/** The bytes only, for callers that do not report the build. */
export async function exportLocally(
  spec: ExportSpec,
  opts: LocalExportOptions,
  files?: ReadonlyMap<string, Uint8Array>,
  context: KernelFeatureContext = {},
): Promise<Uint8Array | null> {
  const outcome = await exportLocallyInspect(spec, opts, files, context)
  return outcome?.bytes ?? null
}

// ─── local STEP split ───

/** One solid of a STEP file, written out as its own STEP bytes. */
export interface LocalStepSplit {
  solids: { bytes: Uint8Array; volume: number }[]
  leftovers: number
}

/**
 * Split one STEP file into one STEP file per solid, for the B2 import. A
 * deliberate single import, not a burst request: it loads OCC if it has not
 * been loaded yet and it never touches the cross-solve cache.
 *
 * Returns null when OCC.js is unavailable; the caller refuses the split import
 * rather than falling back to a mode the user did not pick.
 */
export async function splitStepLocally(bytes: Uint8Array, scale = 1.0): Promise<LocalStepSplit | null> {
  const oc = await ensureOcc()
  if (!oc) return null
  const scope = new DisposeScope()
  let faulted = false
  try {
    return splitStepSolids(oc, scope, bytes, scale)
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) cleanupKernel(() => { scope.dispose() })
  }
}

export interface LocalStepProbe {
  solidCount: number
  leftovers: number
}

/** Count a STEP file's material solids without serialising each solid. */
export async function probeStepLocally(bytes: Uint8Array, scale = 1.0): Promise<LocalStepProbe | null> {
  const oc = await ensureOcc()
  if (!oc) return null
  const scope = new DisposeScope()
  let faulted = false
  try {
    return probeStepSolids(oc, scope, bytes, scale)
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) cleanupKernel(() => { scope.dispose() })
  }
}

/**
 * Run warm-up step `index` (occ/warmUp.ts) on the kernel. Never touches the
 * cross-solve cache or the persistent handle table. The Worker schedules it only
 * after the OCC preload produced a module, so this reads the memoized one rather
 * than starting a load. A trap discards the module the way a split import's does
 * (`recoverLocalKernel`), so the next real solve meets a fresh one, but it is not
 * thrown: nothing waits on the warm-up, and the actor would swallow the fault
 * unlogged. Every failure is logged here and ends the warm-up (returns false);
 * true means the step ran clean.
 */
export async function warmUpLocally(index: number, state: WarmUpState): Promise<boolean> {
  const step = WARM_UP_STEPS[index]
  if (!step) return false
  const oc = await ensureOcc()
  if (!oc) return false
  try {
    step(oc, state)
    return true
  } catch (e) {
    const trapped = isKernelTrap(e)
    console.warn(`[kernel] warm-up step ${index} ${trapped ? 'trapped; the kernel reloads' : 'failed'}; `
      + 'the first import runs cold', e)
    if (trapped) recoverLocalKernel()
    return false
  }
}

// ─── ephemeral build for derivable artifacts ───

/** What an ephemeral build leaves live for its callback. */
export interface EphemeralBuild {
  oc: OccModule
  scope: DisposeScope
  table: HandleTable
  response: BuildResponse
  // The final checkpoint's body store: the set an export writes.
  store: Record<string, PartSolid>
}

/**
 * Build a document once on a throwaway handle table and hand the live shapes to
 * `fn`, then discard the whole generation. This is the export and measure
 * pattern (`exportLocallyInspect` / `buildAndMeasureLocally`) named once, so a
 * derivable artifact (the drawing projection) can read shapes inside the build
 * without disturbing the cross-solve cache.
 *
 * `fn` runs synchronously while the handles are alive and must return plain
 * data. A kernel trap recovers the module and the throwaway generation the same
 * way a live solve does (retrying once on the fresh module, which may rerun
 * `fn`), and the trapped generation is never disposed on the corrupt heap.
 */
export async function runEphemeralBuild<T>(
  spec: Record<string, unknown>,
  files: ReadonlyMap<string, Uint8Array> | undefined,
  fn: (built: EphemeralBuild) => T,
  context: KernelFeatureContext = {},
): Promise<T | null> {
  try {
    return await runEphemeralBuildOnce(spec, files, fn, context)
  } catch (e) {
    if (!(e instanceof KernelFault)) throw e
    // The trap discarded the module and the throwaway generation. One retry on
    // the fresh module matches solveLocally's recovery (and may rerun `fn`).
    return await runEphemeralBuildOnce(spec, files, fn, context)
  }
}

async function runEphemeralBuildOnce<T>(
  spec: BuildSpec,
  files: ReadonlyMap<string, Uint8Array> | undefined,
  fn: (built: EphemeralBuild) => T,
  context: KernelFeatureContext,
): Promise<T | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null

  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    const builtSpec = partBuildSpec(spec)
    const response = attachSheetResults(build(builtSpec, { prevState: null }, buildDeps(oc, scope, table, files, {
      ...context,
      lengthUnit: context.lengthUnit ?? lengthUnitOf(builtSpec.length_unit),
    })))
    const store = finalPartStoreOf(response._build_state) ?? {}
    return fn({ oc, scope, table, response, store })
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}

// ─── derived source cache resolution ───

interface FeatureVerdict {
  status?: unknown
  exception?: unknown
  solver_warning?: unknown
}

type FeatureVerdictTable = { [id: string]: FeatureVerdict | undefined }

interface SourceFeatureRow {
  id?: unknown
  kind?: unknown
  label?: unknown
}

// Builtin display features (Origin and the three reference planes) are never
// solved; every ephemeral build path strips them the same way the editor's
// solve and export payloads do.
function partBuildSpec(spec: BuildSpec): BuildSpec {
  const features = Array.isArray(spec.features) ? spec.features as unknown[] : []
  const kept = features.filter(feature => {
    if (typeof feature !== 'object' || feature === null) return true
    const id = (feature as { id?: unknown }).id
    return typeof id !== 'string' || !BUILTIN_FEATURE_IDS.has(id)
  })
  return kept.length === features.length ? spec : { ...spec, features: kept }
}

function sourceFailure(spec: BuildSpec, response: BuildResponse): string | null {
  const rawFeatures = (spec as { features?: unknown }).features
  const features = Array.isArray(rawFeatures) ? rawFeatures as SourceFeatureRow[] : []
  const rows = features.map(feature => ({
    id: typeof feature.id === 'string' ? feature.id : '',
    kind: typeof feature.kind === 'string' ? feature.kind : '',
    label: typeof feature.label === 'string' ? feature.label : '',
  }))
  const result = response.result as FeatureVerdictTable
  for (let i = 0; i < features.length; i++) {
    const id = rows[i].id
    const entry = id === '' ? undefined : result[id]
    if (entry === undefined || entry === null) continue
    const status = typeof entry.status === 'string' ? entry.status : ''
    if (status !== 'exception' && status !== NEEDS_PICK_STATUS && status !== SKETCH_NEEDS_PLANE_STATUS) {
      continue
    }
    const name = featureDisplayName(rows[i], rows)
    const detail = typeof entry.exception === 'string'
      ? entry.exception
      : typeof entry.solver_warning === 'string' && entry.solver_warning !== ''
        ? entry.solver_warning
        : status === NEEDS_PICK_STATUS
          ? NEEDS_PICK_WARNING
          : status === SKETCH_NEEDS_PLANE_STATUS
            ? SKETCH_NEEDS_PLANE_WARNING
            : status
    return `${name}: ${detail}`
  }
  return null
}

function cloneDerivedPartSolid(part: PartSolid, shape: OccHandle): PartSolid {
  const cloneStringArrayMap = (map: Record<string, string[]>): Record<string, string[]> =>
    Object.fromEntries(Object.entries(map).map(([key, value]) => [key, [...value]]))
  return {
    id: part.id,
    created_by: part.created_by,
    modified_by: [...part.modified_by],
    shape,
    sketch_id: part.sketch_id,
    brep_diff: null,
    profile_queries: [...part.profile_queries],
    ...(part.face_uuids && { face_uuids: [...part.face_uuids] }),
    ...(part.edge_uuids && { edge_uuids: [...part.edge_uuids] }),
    ...(part.face_ancestry && { face_ancestry: cloneStringArrayMap(part.face_ancestry) }),
    ...(part.edge_ancestry && { edge_ancestry: cloneStringArrayMap(part.edge_ancestry) }),
    ...(part.face_cap_ancestry && { face_cap_ancestry: cloneStringArrayMap(part.face_cap_ancestry) }),
    ...(part.face_owner && { face_owner: { ...part.face_owner } }),
    ...(part.edge_owner && { edge_owner: { ...part.edge_owner } }),
    ...(part.imported && { imported: true }),
    ...(part.import_color && { import_color: part.import_color }),
    ...(part.precision && { precision: { ...part.precision } }),
  }
}

/**
 * Resolve the host's derive source closure in dependency order (children
 * before parents). A cached source (same closure key and build fingerprint)
 * is served from the worker LRU; a miss builds through `runEphemeralBuild`
 * and copies its shaped solids into the cache's long-lived table, keeping each
 * body's construction names. A source failure is recorded by name so the
 * derive feature goes red with it; a missing source carries no key and is told
 * apart from a failed build.
 */
export async function resolveDerivedSources(
  requests: readonly DerivedSourceRequest[],
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<Map<string, ResolvedDerivedSource>> {
  const resolved = new Map<string, ResolvedDerivedSource>()
  const pinned = requests
    .map(request => request.key)
    .filter((key): key is string => typeof key === 'string' && key !== '')
  for (const request of requests) {
    const name = request.name !== undefined && request.name !== '' ? request.name : request.docId
    const lengthUnit = lengthUnitOf(request.spec?.length_unit)
    if (request.error !== undefined) {
      resolved.set(request.docId, {
        docId: request.docId,
        key: request.key ?? '',
        name,
        lengthUnit,
        solids: null,
        table: null,
        error: request.error,
      })
      continue
    }
    if (typeof request.key !== 'string' || request.key === '' || request.spec === undefined) {
      resolved.set(request.docId, {
        docId: request.docId,
        key: request.key ?? '',
        name,
        lengthUnit,
        solids: null,
        table: null,
        missing: true,
      })
      continue
    }
    const cached = derivedCacheGet(request.key, request.docId, name)
    if (cached !== undefined) {
      resolved.set(request.docId, cached)
      continue
    }
    const sourceSpec = request.spec
    const lookup = lookupOfSources(resolved)
    const cacheKey = derivedCacheKey(request.key)
    let outcome: { failure: string } | { solids: Record<string, PartSolid>; marks: ThreadSiteData[] } | null = null
    try {
      outcome = await runEphemeralBuild(sourceSpec, files, (built) => {
        const failure = sourceFailure(sourceSpec, built.response)
        if (failure !== null) return { failure }
        const table = derivedSourceTable()
        const owner = derivedCacheOwner(cacheKey)
        const solids: Record<string, PartSolid> = {}
        try {
          for (const id of bundlePartIds(built.store)) {
            const part = built.store[id]
            const shape = built.table.get<OccShape>(part.shape as OccHandle)
            const copied = copyShape(built.oc, built.scope, shape)
            const handle = table.register(copied, owner)
            solids[id] = cloneDerivedPartSolid(part, handle)
          }
        } catch (error) {
          try {
            table.releaseOwner(owner)
          } catch {
            // A trapping copy leaves the table dead until trap recovery resets it.
          }
          throw error
        }
        const results = built.response.result as Record<string, SketchData>
        return { solids, marks: markSitesAfter(Object.keys(results).map(id => ({ id })), results) }
      }, { derivedSources: lookup, lengthUnit })
    } catch (e) {
      if (e instanceof KernelFault) throw e
      outcome = { failure: extractErrorMessage(e) }
    }
    if (outcome === null) {
      resolved.set(request.docId, {
        docId: request.docId,
        key: request.key,
        name,
        lengthUnit,
        solids: null,
        table: null,
        failure: 'the kernel is unavailable',
      })
      continue
    }
    if ('failure' in outcome) {
      resolved.set(request.docId, {
        docId: request.docId,
        key: request.key,
        name,
        lengthUnit,
        solids: null,
        table: null,
        failure: outcome.failure,
      })
      continue
    }
    const stored = derivedCachePut(request.key, request.docId, lengthUnit, outcome.solids, outcome.marks, pinned)
    resolved.set(request.docId, { ...stored, name })
  }
  return resolved
}

// ─── local measure ───

export interface LocalBuildAndMeasure {
  response: BuildResponse
  measures: MeasureRecord
  // The on-request flatten, when the caller asked for one.
  flat?: import('./sheet/flatReply').FlatReply
}

/**
 * The ids of the bodies the solve holds with a shape, from the last feature
 * checkpoint's body store: the same set `buildAndMeasureLocally` measures, so a
 * reply and a measure cannot name different live sets. The response's `bodies`
 * map is the render tessellation, which omits a body whose tessellation failed
 * while the solve still holds and measures it. Null when the response carries no
 * build state at all (no solve ran); an empty list is a solved document with no
 * bodies.
 */
export function finalLivePartIds(response: { _build_state?: unknown }): string[] | null {
  const state = response._build_state as BuildState | undefined
  if (state === undefined || state === null) return null
  const store = finalPartStoreOf(state) ?? {}
  return Object.entries(store)
    .filter(([, body]) => body.shape != null)
    .map(([id]) => id)
}

/** The repository after the last feature, for a pick resolved on a finished
 *  build: only the document's own can say what a renamed cap is called now. */
export function finalRepoOf(state: BuildState): Repository | null {
  const last = state.feature_order.at(-1)
  const snapshot = last === undefined ? undefined : state.checkpoints[last]?.repo_snapshot
  return snapshot == null ? null : repoFromSnapshot(snapshot)
}

/** The final body set of a build: the last feature checkpoint's snapshot, the
 *  same one an export writes and a measure reports. */
function finalPartStoreOf(state: BuildState): Record<string, PartSolid> | null {
  const last = state.feature_order[state.feature_order.length - 1]
  if (last === undefined) return {}
  return state.checkpoints[last]?.body_store_snapshot ?? {}
}

/** Attach the post-build per-body sheet summaries. Shared by the live solve,
 *  the measurement build and the ephemeral build so every response carries the
 *  same `sheets` map (the bundle and drawing consumers read it). */
function attachSheetResults(response: BuildResponse): BuildResponse {
  response.sheets = sheetsOfStore(finalPartStoreOf(response._build_state) ?? {})
  return response
}

/** The final render results of a build, the bodies the pick path indexes. */
function finalPartResultsOf(state: BuildState): Record<string, Partial<PartResult>> {
  const last = state.feature_order[state.feature_order.length - 1]
  if (last === undefined) return {}
  return (state.checkpoints[last]?.bodies_snapshot ?? {}) as Record<string, Partial<PartResult>>
}

/**
 * Build (or reuse) one body's flat mesh from the solve the worker still holds
 * (spine, K7). This is the only producer of a flat 3D body: no build calls it,
 * and it never enters the body store. A tracked body carries its recognized
 * state; an ended or plain body is not a sheet.
 */
export async function flatMeshLocally(partId: string): Promise<FlatMeshPayload> {
  const state = lastBuildState
  if (state === null) throw new Error('the flat view needs a solved document')
  const table = persistentTable
  if (table === null) throw new Error('the flat view needs the solved geometry')
  const store = finalPartStoreOf(state) ?? {}
  const part = store[partId]
  if (part === undefined || part.shape === null) throw new Error('the flat view names no body of the last solve')
  const sheet = part.sheet
  if (sheet === undefined) throw new Error('the body is not a sheet; convert it first')
  const folded = finalPartResultsOf(state)[partId] ?? {}
  const oc = await ensureOcc()
  if (oc === null) throw new Error('the flat view needs the OCC kernel')
  const shape = table.get<OccShape>(part.shape as OccHandle)
  const key = flatMeshKey({
    meshRev: String(folded.mesh_rev ?? ''),
    seed: stableJson(sheet.seed),
    model: stableJson(sheet.model),
  })
  return flatMeshCache.resolve(partId, key, () => {
    const scope = new DisposeScope()
    try {
      const solid = buildFlatSolid(oc, scope, { sheet, foldedShape: shape })
      // The folded render order lives inside the mesh (the pick path's order):
      // the flat triangles index it by UUID through `face_uuids`.
      return buildFlatMesh(oc, scope, solid, sheet, {
        face_uuids: folded.mesh?.face_uuids,
        edge_uuids: folded.edge_uuids,
      })
    } finally {
      scope.dispose()
    }
  })
}

/**
 * One flat pattern as DXF bytes from the solve the Worker still holds. The file
 * is pure data, so no OCC handle outlives this call.
 */
export async function flatDxfLocally(
  partId: string,
  opts: { partName: string; bodyName: string; unit: LengthUnit; includeBendTable?: boolean },
): Promise<Uint8Array> {
  const state = lastBuildState
  if (state === null) throw new Error('the flat export needs a solved document')
  const table = persistentTable
  if (table === null) throw new Error('the flat export needs the solved geometry')
  const store = finalPartStoreOf(state) ?? {}
  const part = store[partId]
  if (part === undefined || part.shape === null) throw new Error('the flat export names no body of the last solve')
  const sheet = part.sheet
  if (sheet === undefined) throw new Error('the body is not a sheet; convert it first')
  const oc = await ensureOcc()
  if (oc === null) throw new Error('the flat export needs the OCC kernel')
  return flatDxfBytes({
    sheet,
    partName: opts.partName,
    bodyName: opts.bodyName,
    unit: opts.unit,
    ...(opts.includeBendTable !== undefined && { includeBendTable: opts.includeBendTable }),
  })
}

/** @internal test-only: drop the flat mesh cache. */
export function clearFlatMeshCacheForTest(): void {
  flatMeshCache.clear()
}

/** The authored solve spec: the PartDoc plus the rollback fields, as
 *  `solveLocally` takes it. Named so the measurement entries below do not each
 *  spell a loose record (the feature-union ratchet counts those). */
type PartSolveSpec = Record<string, unknown>

/**
 * The body store a pick made during an open feature edit was made against: the
 * checkpoint of the feature before the edited one, exactly the one `build()`
 * tessellated for `pick_bodies`. Null when the solve carried no pick boundary
 * (no edit was open), which the measure reports as unresolved rather than
 * quietly measuring the final bodies.
 */
function pickPartStoreOf(
  spec: PartSolveSpec,
  state: BuildState,
  options: SolveLocalOptions,
): Record<string, PartSolid> | null {
  const boundary = options.pickBoundary
  if (boundary == null || boundary < 0) return null
  if (boundary === 0) return {}
  const features = spec.features
  const all: readonly { id?: unknown }[] = Array.isArray(features) ? features : []
  const rolled = options.rollbackPosition != null ? all.slice(0, options.rollbackPosition) : all
  const fid = String(rolled[boundary - 1]?.id ?? '')
  if (fid === '') return null
  return state.checkpoints[fid]?.body_store_snapshot ?? null
}

/** One answered measurement row for the headless MCP `measure between` call. */
export interface LocalPickMeasure {
  /** The readout kind the core named (`length`, `distance`, `angle`, `area`,
   *  `volume`) or the kernel op that answered it (`clearance`). */
  kind: string
  /** The label the HUD would print: `pitch`, `axial distance`, `center
   *  distance` and the rest of the one vocabulary; a kernel op states its own
   *  name. */
  label?: string
  value: number
  // Every secondary readout the row carries, mirroring the HUD's lines.
  extra?: { kind: string; value: number; label: string }[]
  points?: [Vec3, Vec3]
  note?: 'overlapping' | 'touching'
}

/**
 * Build a document once and answer a pick or a pick pair against the build,
 * through the same pure core the viewport uses. The analytic cells are answered
 * by the pair table with no OCC read at all; a cell the table marks `kernel` is
 * answered from the same build's bodies, exactly as the Worker answers a
 * viewport pick.
 *
 * The build is ephemeral (its own handle table), so nothing here disturbs the
 * live cross-solve cache. `null` when OCC is unavailable; a pick that does not
 * resolve throws, because an MCP caller asked for one specific measurement.
 */
export async function measurePicksLocally(
  spec: PartSolveSpec,
  picks: readonly string[],
  opts: { unit?: LengthUnit; files?: ReadonlyMap<string, Uint8Array>; derivedSources?: DerivedSourceLookup } = {},
): Promise<LocalPickMeasure | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null

  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    const response = build(spec, { prevState: null }, buildDeps(oc, scope, table, opts.files, {
      ...(opts.derivedSources !== undefined && { derivedSources: opts.derivedSources }),
      lengthUnit: lengthUnitOf(spec.length_unit),
    }))
    const parts = response.bodies as Record<string, PartResult>
    const { readout, ask } = measureSelectionResolved(new Set(picks), { parts: parts, unit: opts.unit })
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
    const store = finalPartStoreOf(response._build_state) ?? {}
    const answered = measurePicksOnStore(oc, table, store, ask.op, ask.picks)
    if (!answered.ok) throw new Error(`measure: ${answered.error}`)
    return {
      kind: ask.op,
      label: ask.op,
      value: answered.value,
      ...(answered.extra !== undefined && { extra: answered.extra }),
      ...(answered.points !== undefined && { points: answered.points }),
      ...(answered.note !== undefined && { note: answered.note }),
    }
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}

// ─── kernel measurement against the live cache ───

/** A measurement the Worker answers from the solve it still holds: never a
 *  build, never a document write. */
export interface MeasureQuery {
  // The solve generation the picks were made on. A mismatch is refused.
  generation: string
  // The final bodies, or the pick-boundary checkpoint an edit renders.
  set: 'final' | 'pick'
  op: MeasureOp
  picks: MeasurePickRef[]
}

export type MeasureQueryResult =
  | {
    ok: true
    value: number
    // A body volume's surface area, the one secondary a kernel cell states.
    extra?: { kind: 'area'; value: number; label: string }[]
    points?: [Vec3, Vec3]
    // A clearance reads 0 for these; a plain distance states neither.
    note?: 'overlapping' | 'touching'
  }
  | { ok: false; error: string }

/**
 * Answer a measurement from the geometry the cross-solve cache holds, or refuse
 * by name. The request names its generation, so a reply can never describe
 * geometry the pick was not made against; a body or an element index that does
 * not resolve in the named set is refused rather than measured off a neighbour.
 *
 * Read-only: the proxies live in a local DisposeScope, and no handle the build
 * owns is touched. A trap recovers the module the same way the solve path does.
 */
export async function measureGeneration(query: MeasureQuery): Promise<MeasureQueryResult> {
  // Checked before the cache: a stale request must not read a live handle that
  // belongs to a newer generation.
  if (query.generation !== generation) return { ok: false, error: MEASURE_STALE }
  const oc = await ensureOcc()
  // The await yields, so the generation is re-read rather than assumed: it is
  // the token that makes a reply trustworthy, not a lock.
  if (query.generation !== generation) return { ok: false, error: MEASURE_STALE }
  const store = query.set === 'pick' ? lastPickPartStore : (lastBuildState === null ? null : finalPartStoreOf(lastBuildState))
  if (store === null) return { ok: false, error: MEASURE_UNRESOLVED }
  const table = persistentTable
  if (!table || !oc) return { ok: false, error: MEASURE_UNRESOLVED }
  return measurePicksOnStore(oc, table, store, query.op, query.picks)
}

/**
 * Run one measurement op over picks named in a body store. The caller owns the
 * table and the store: the live path hands over the cross-solve cache, and the
 * headless MCP path hands over the build it just made.
 */
function measurePicksOnStore(
  oc: OccModule,
  table: HandleTable,
  store: Record<string, PartSolid>,
  op: MeasureOp,
  picks: readonly MeasurePickRef[],
): MeasureQueryResult {
  const scope = new DisposeScope()
  let faulted = false
  try {
    const shapes: OccShape[] = []
    for (const pick of picks) {
      const shape = resolveMeasurePick(oc, scope, table, store, pick)
      if (!shape) return { ok: false, error: MEASURE_UNRESOLVED }
      shapes.push(shape)
    }
    return answerMeasureShapes(oc, scope, shapes, op)
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    // A read that cannot run is not a measurement: state nothing.
    return { ok: false, error: MEASURE_UNRESOLVED }
  } finally {
    if (!faulted) cleanupKernel(() => { scope.dispose() })
  }
}

/**
 * Answer one measurement from shapes the caller has already resolved and
 * placed. Shared by the part path (a body store the solve holds) and the
 * assembly path (a part rebuilt and placed per request), so an op means the same
 * thing in both editors. Throws on a kernel trap; the caller owns the scope and
 * the recovery.
 */
function answerMeasureShapes(
  oc: OccModule,
  scope: DisposeScope,
  shapes: OccShape[],
  op: MeasureOp,
): MeasureQueryResult {
  if (op === 'length') {
    if (shapes.length !== 1) return { ok: false, error: MEASURE_UNRESOLVED }
    return { ok: true, value: edgeLength(oc, shapes[0]) }
  }
  if (op === 'area') {
    if (shapes.length !== 1) return { ok: false, error: MEASURE_UNRESOLVED }
    return { ok: true, value: surfaceAreaOf(oc, scope, shapes[0]) }
  }
  if (op === 'volume') {
    if (shapes.length !== 1) return { ok: false, error: MEASURE_UNRESOLVED }
    return {
      ok: true,
      value: volumeForMeasure(oc, scope, shapes[0]),
      // The body's own surface area is the one extra Möbius shows for a whole
      // part beside its volume, and it costs one more GProp pass on a shape
      // the caller already asked about.
      extra: [{ kind: 'area', value: surfaceAreaOf(oc, scope, shapes[0]), label: 'area' }],
    }
  }
  if (shapes.length !== 2) return { ok: false, error: MEASURE_UNRESOLVED }
  const read = minDistance(oc, shapes[0], shapes[1])
  if (read === null) return { ok: false, error: MEASURE_UNRESOLVED }
  if (op === 'clearance') {
    // DistShapeShape measures boundaries, and a body wholly inside another
    // reads a positive gap. The overlap probe is what makes a clearance 0
    // mean "they meet" rather than "their boundaries nearly miss".
    if (shapesIntersect(oc, shapes[0], shapes[1])) {
      return { ok: true, value: 0, points: [read.p1, read.p2], note: 'overlapping' }
    }
    if (read.value <= OCC_CONFUSION) {
      return { ok: true, value: 0, points: [read.p1, read.p2], note: 'touching' }
    }
  }
  return { ok: true, value: read.value, points: [read.p1, read.p2] }
}

/**
 * Build a document once and return both the solve response and the final body
 * set's measures. The body set is the last feature checkpoint's snapshot,
 * exactly the one `resolveExportShape` reads, so the measurement describes what
 * an export would contain. One build, not two: the regression corpus needs the
 * per-feature statuses from the response and the measures from the same bodies.
 *
 * The build runs on an ephemeral handle table, so the response's shape handles
 * are dead once this returns; its plain data (result, tessellated bodies) stays
 * valid. Callers that need live shapes (the oracle's STEP round trip) use the
 * persistent path in `src/oracle/run.ts` instead.
 */
export async function buildAndMeasureLocally(
  spec: Record<string, unknown>,
  files?: ReadonlyMap<string, Uint8Array>,
  flatArgs?: import('./sheet/flatReply').FlatArgs,
  context: KernelFeatureContext = {},
): Promise<LocalBuildAndMeasure | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null

  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    // A selected part's sheet state is checked after its own build; only the
    // whole-document legacy path refuses from the authored features up front.
    if (flatArgs !== undefined && flatArgs.partId === undefined) refuseEndedSheetFlat(spec)
    // The stepper yields a macrotask between features, so a heavy document does
    // not hold this thread for the whole build (a long kernel call is one
    // feature; everything around it can breathe). The result is the
    // same state a synchronous build produces, and this path never aborts.
    const built = await buildAbortable(spec, { prevState: null }, buildDeps(oc, scope, table, files, {
      ...context,
      lengthUnit: context.lengthUnit ?? lengthUnitOf(spec.length_unit),
    }), NEVER_ABORT)
    if ('aborted' in built) throw new Error('buildAndMeasureLocally: the build aborted without being asked to')
    const response = attachSheetResults(built)
    const order = response._build_state.feature_order
    const lastCp = order.length > 0 ? response._build_state.checkpoints[order[order.length - 1]] : undefined
    const parts = lastCp?.body_store_snapshot ?? {}
    if (flatArgs?.partId !== undefined) {
      const chosen = parts[flatArgs.partId]
      if (chosen === undefined || chosen.shape == null) {
        throw new Error('The chosen part is no longer in this part document.')
      }
      const state = partSheetState(response, spec, flatArgs.partId, parts)
      if (state === 'ended') {
        throw new Error('this part is not a tracked sheet: its sheet has ended; convert it again to flatten')
      }
      if (state === 'none' && flatArgs.face === '') {
        throw new Error('this part is not a tracked sheet; pass flat.face')
      }
    }
    // Keep ids parallel to shapes so the record can carry one entry per body;
    // the map iteration order is the body set's own order.
    const shapes: OccShape[] = []
    const partIds: string[] = []
    for (const [id, body] of Object.entries(parts)) {
      if (body.shape == null) continue
      partIds.push(id)
      shapes.push(table.get<OccShape>(body.shape))
    }
    const flat = flatArgs === undefined
      ? undefined
      : flattenPart(
          oc,
          scope,
          table,
          parts,
          response.bodies as Record<string, import('@/types/cad').PartResult>,
          flatArgs,
          finalRepoOf(response._build_state),
        ) ?? undefined
    return { response, measures: measureParts(oc, scope, shapes, partIds), ...(flat !== undefined && { flat }) }
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}

/** One live body's own measure at a feature checkpoint. */
export interface FeatureMeasurePart {
  volume: number
  // The canonical face count and the pickable edge count `measure` reports.
  // A fillet that adds and removes the same volume still moves these, so the
  // delta row can see a shape change the volume cannot.
  faces: number
  edges: number
  // Present while the body is a tracked sheet: the summary a feature row
  // carries so a Convert or a checked edit reads back without a measure call.
  sheet?: { bends: number; flat_bbox: [[number, number], [number, number]]; area: number }
}

/** The volume and bbox a feature checkpoint's body set carried. */
export interface FeatureMeasure {
  id: string
  volume: number
  bbox: Bbox6 | null
  // Each live body's own measure at this checkpoint, so a delta row can name
  // the body a feature changed beside the all-bodies total.
  parts?: Record<string, FeatureMeasurePart>
}

function unionBbox(a: Bbox6 | null, b: Bbox6): Bbox6 {
  if (a === null) return [...b] as Bbox6
  return [
    Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]),
    Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5]),
  ]
}

// One measurement per unique shape, not per checkpoint: a checkpoint body set
// mostly shares handles with its neighbours, so sketches and untouched bodies
// cost nothing after the feature that minted them. The topology counts are part
// of the measure because a shape change can leave the volume and bbox alone
// (a fillet over a bend moves material both ways).
function measureFeatureCheckpoints(
  oc: OccModule,
  state: BuildState,
  table: HandleTable,
): FeatureMeasure[] {
  const scope = new DisposeScope()
  const cache = new Map<OccHandle, FeatureMeasurePart & { bbox: Bbox6 }>()
  let faulted = false
  try {
    const out: FeatureMeasure[] = []
    for (const id of state.feature_order) {
      const checkpoint = state.checkpoints[id]
      if (!checkpoint) continue
      let volume = 0
      let bbox: Bbox6 | null = null
      const parts: Record<string, FeatureMeasurePart> = {}
      for (const [bodyId, body] of Object.entries(checkpoint.body_store_snapshot)) {
        if (body.shape == null) continue
        let measured = cache.get(body.shape)
        if (measured === undefined) {
          const shape = table.get<OccShape>(body.shape)
          measured = {
            volume: volumeForMeasure(oc, scope, shape),
            bbox: shapeBbox(oc, scope, shape),
            faces: canonicalFaces(oc, scope, shape).length,
            edges: pickableEdgeCount(oc, scope, shape),
          }
          cache.set(body.shape, measured)
        }
        volume += measured.volume
        bbox = unionBbox(bbox, measured.bbox)
        const sheet = body.sheet
        const sheetDetail = sheet !== undefined
          ? {
              sheet: {
                bends: sheet.model.bends.length,
                flat_bbox: sheet.flat.bbox,
                area: sheet.flat.area,
              },
            }
          : {}
        parts[bodyId] = {
          volume: measured.volume,
          faces: measured.faces,
          edges: measured.edges,
          ...sheetDetail,
        }
      }
      out.push({ id, volume, bbox, parts })
    }
    return out
  } catch (e) {
    if (isKernelTrap(e)) faulted = true
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
      })
    }
  }
}

/**
 * Per-feature volume and bbox of the last `solveLocally` build, or null when
 * the kernel is absent or the response is not the current cached build. The
 * checkpoint snapshots are still live in the persistent handle table, so this
 * reads the geometry the solve actually built without a second build.
 */
export async function measureSolveFeatures(response: BuildResponse): Promise<FeatureMeasure[] | null> {
  const state = response._build_state as BuildState | undefined
  if (!state || !Array.isArray(state.feature_order) || lastBuildState !== state || !persistentTable) return null
  const oc = await ensureOcc()
  if (!oc) return null
  try {
    return measureFeatureCheckpoints(oc, state, persistentTable)
  } catch (e) {
    // A cleanup trap is already a KernelFault carrying the reload; let it out
    // instead of turning it into "no deltas".
    if (e instanceof KernelFault) throw e
    if (isKernelTrap(e)) recoverTrap(e)
    // A missing handle here means the measurement cannot be trusted; an absent
    // delta list is honest, a partial or invented one would not be.
    return null
  }
}

/**
 * Build a document and report its final bodies' measures. Returns null when
 * OCC.js is unavailable.
 */
export async function measureLocally(
  spec: Record<string, unknown>,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<MeasureRecord | null> {
  const built = await buildAndMeasureLocally(spec, files)
  return built === null ? null : built.measures
}

// ─── assembly export ───

/** One part instance to export: its PartDoc spec and its solved world placement. */
export interface AssemblyExportPart {
  spec: Record<string, unknown>
  transform: Transform3D
  partId?: string
}

/** The named refusal for a part selection that cannot be satisfied by a build. */
export class AssemblyPartSelectionError extends Error {}

function selectBuiltParts<T extends { partId: string }>(
  parts: readonly T[],
  partId: string | undefined,
  label: string,
): T[] {
  if (partId !== undefined) {
    const selected = parts.filter(part => part.partId === partId)
    if (selected.length === 0) {
      throw new AssemblyPartSelectionError(`The chosen part is no longer in ${label}.`)
    }
    return selected
  }
  if (parts.length > 1) {
    throw new AssemblyPartSelectionError(
      `This part document has ${parts.length} parts; replace this instance with one part.`,
    )
  }
  return [...parts]
}

/** One placed body: the instance handle it belongs to and its world shape. */
export interface AssemblyPlacedPart {
  handle: string
  partId: string
  shape: OccShape
  // The part-local body and the build response it came from, for callers that
  // need the local queries behind the placed geometry (the drawing projection).
  source: OccShape
  response: BuildResponse
  // The realised precision of the local body, for cuts made on the placed copy.
  precision?: KernelPrecision
}

// A test-only count of how many part specs placeAssemblyParts actually built.
// R3's dedupe assertion reads it: two instances of one doc must build once.
let assemblyBuildCount = 0

/** @internal test-only: how many builds the assembly placement path ran. */
export function assemblyBuildCountForTest(): number {
  return assemblyBuildCount
}

/** @internal test-only: reset the placement build counter. */
export function resetAssemblyBuildCountForTest(): void {
  assemblyBuildCount = 0
}

/**
 * Build every distinct part doc once, then place a transformed copy per
 * instance. One shared handle table owns both the source B-reps and the copies,
 * because `BRepBuilderAPI_Transform` hands back a shape that still shares its
 * source TShape (the reason `copyShape` exists): freeing a per-part table would
 * pull the geometry out from under the compound.
 *
 * The dedupe is keyed on `spec.id`, which the drive's partSolvePayload stamps
 * with the part's doc_id. A spec without an id is built per instance.
 */
export function placeAssemblyParts(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  instances: readonly { handle: string; spec: Record<string, unknown>; transform: Transform3D; partId?: string }[],
  files?: ReadonlyMap<string, Uint8Array>,
): AssemblyPlacedPart[] {
  const built = new Map<string, { partId: string; shape: OccShape; response: BuildResponse; precision?: KernelPrecision }[]>()
  const placed: AssemblyPlacedPart[] = []
  for (const instance of instances) {
    const key = typeof instance.spec.id === 'string' ? instance.spec.id : null
    let parts = key === null ? undefined : built.get(key)
    if (!parts) {
      assemblyBuildCount++
      const response = build(instance.spec, { prevState: null }, buildDeps(oc, scope, table, files, {
        lengthUnit: lengthUnitOf(instance.spec.length_unit),
      }))
      const order = response._build_state.feature_order
      const lastCp = order.length > 0 ? response._build_state.checkpoints[order[order.length - 1]] : undefined
      parts = []
      for (const [bodyId, body] of Object.entries(lastCp?.body_store_snapshot ?? {})) {
        if (body.shape == null) continue
        parts.push({
          partId: bodyId,
          shape: table.get<OccShape>(body.shape),
          response,
          ...(body.precision !== undefined && { precision: body.precision }),
        })
      }
      if (key !== null) built.set(key, parts)
    }
    // The assembly frame is millimetres, so an inch part's B-rep is scaled to
    // millimetres before the rigid placement. The scale is the right factor,
    // so it acts on the local point first (see makeRigidTrsf's multiply order).
    const placement = makeRigidTrsf(oc, scope, instance.transform)
    const unitScale = partToAssemblyScale(instance.spec)
    if (unitScale !== 1) placement.Multiply(makeScaleTrsf(oc, scope, [0, 0, 0], unitScale))
    const selected = selectBuiltParts(parts, instance.partId, 'this part document')
    for (const part of selected) {
      placed.push({
        handle: instance.handle,
        partId: part.partId,
        shape: scope.track(transformCopy(oc, scope, part.shape, placement)),
        source: part.shape,
        response: part.response,
        ...(part.precision !== undefined && { precision: part.precision }),
      })
    }
  }
  return placed
}

/** One part instance to measure: its spec, its solved placement and the handle
 *  the per-body ids are prefixed with. */
export interface AssemblyMeasurePart extends AssemblyExportPart {
  handle: string
}

/**
 * Measure an assembly's placed bodies. Each distinct part doc is built once and
 * copied per instance, and the per-body ids are `<handle>/<bodyId>` so a
 * compare against a CadQuery assembly can name the instance.
 */
export async function measureAssemblyLocally(
  parts: readonly AssemblyMeasurePart[],
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<MeasureRecord | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null

  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    const placed = placeAssemblyParts(oc, scope, table, parts, files)
    if (placed.length === 0) return null
    return measureParts(
      oc,
      scope,
      placed.map(part => part.shape),
      placed.map(part => `${part.handle}/${part.partId}`),
    )
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}

/**
 * Answer one assembly measurement by rebuilding each named part and placing it
 * at its solved pose. The anchor solver holds meshes only, so a kernel cell
 * (a spline length, a freeform area, an instance clearance) has no B-rep to
 * measure there; this is the same rebuild the assembly export pays, narrowed to
 * one readout.
 *
 * A pick names an element by the index in the SOLVE's render arrays, exactly as
 * a part pick does, so the resolver is the shared `resolveMeasurePick`. The
 * bundle and this build come from the same deterministic spec, which is what
 * makes the index mean the same body and element in both.
 */
export async function measureAssemblyPicksLocally(
  parts: readonly MeasureAssemblyPart[],
  op: MeasureOp,
  picks: readonly MeasureAssemblyPick[],
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<MeasureQueryResult> {
  const oc = await loadKernelForBuild()
  if (!oc) return { ok: false, error: MEASURE_UNRESOLVED }

  const scope = new DisposeScope()
  let faulted = false
  try {
    const instances = buildPlacedAssemblyParts(oc, scope, parts, files)
    const shapes: OccShape[] = []
    for (const pick of picks) {
      if (pick.kind === 'group') {
        const members: OccShape[] = []
        const seen = new Set<string>()
        for (const handle of pick.handles) {
          if (seen.has(handle)) continue
          seen.add(handle)
          const instance = instances.get(handle)
          if (!instance) return { ok: false, error: MEASURE_UNRESOLVED }
          const pickedParts = instancePickShapes(oc, scope, instance, { handle, kind: 'body' })
          if (pickedParts === null || pickedParts.length === 0) return { ok: false, error: MEASURE_UNRESOLVED }
          members.push(...pickedParts)
        }
        if (members.length === 0) return { ok: false, error: MEASURE_UNRESOLVED }
        const shape = members.length === 1 ? members[0] : compoundOf(oc, scope, members)
        if (!shape) return { ok: false, error: MEASURE_UNRESOLVED }
        shapes.push(shape)
        continue
      }
      const instance = instances.get(pick.handle)
      if (!instance) return { ok: false, error: MEASURE_UNRESOLVED }
      const picked = instancePickShapes(oc, scope, instance, pick)
      if (picked === null || picked.length === 0) return { ok: false, error: MEASURE_UNRESOLVED }
      // A whole instance with several bodies is one compound, so a volume or a
      // clearance answers for the instance, not for whichever body came first.
      const shape = picked.length === 1 ? picked[0] : compoundOf(oc, scope, picked)
      if (!shape) return { ok: false, error: MEASURE_UNRESOLVED }
      shapes.push(shape)
    }
    return answerMeasureShapes(oc, scope, shapes, op)
  } catch (e) {
    // An explicit part selection refusal is a named answer, not a swallowed
    // generic unresolved failure.
    if (e instanceof AssemblyPartSelectionError) return { ok: false, error: e.message }
    if (isKernelTrap(e)) {
      faulted = true
      // The module is gone; drop the cache without disposing dead handles.
      assemblyMeasureCache.clear(false)
      recoverTrap(e)
    }
    return { ok: false, error: MEASURE_UNRESOLVED }
  } finally {
    if (!faulted) cleanupKernel(() => {
      scope.dispose()
      assemblyMeasureCache.trim()
    })
  }
}

/** One instance's solids in solve order, plus the placement that puts them in assembly space. */
interface PlacedInstance {
  solids: CachedAssemblyBuild['solids']
  // The long-lived table owning the cached part's solid handles. Placement and
  // pick sub-shapes go in the per-call scope instead.
  table: HandleTable
  placement: OccTrsf
}

/** A byte digest cached per file buffer, so a repeat ask hashes no STEP bytes twice. */
const fileDigestCache = new WeakMap<Uint8Array, string>()

function fileDigest(bytes: Uint8Array): string {
  let digest = fileDigestCache.get(bytes)
  if (digest === undefined) {
    digest = sha256HexBytes(bytes)
    fileDigestCache.set(bytes, digest)
  }
  return digest
}

/** Content key: the part spec's canonical hash plus the file bytes it references. */
function measureBuildKey(
  spec: BuildSpec,
  files?: ReadonlyMap<string, Uint8Array>,
): string {
  const refs = refsInSpec(spec).files
  const filesKey = refs.map((id) => {
    const bytes = files?.get(id)
    return bytes === undefined ? `${id}:missing` : `${id}:${fileDigest(bytes)}`
  }).join(',')
  return `${docHashOf(spec)}|${filesKey}`
}

/** Build one part into a fresh long-lived table, disposing its build scope. */
function buildMeasuredPart(
  oc: OccModule,
  spec: BuildSpec,
  files?: ReadonlyMap<string, Uint8Array>,
): CachedAssemblyBuild {
  assemblyMeasureBuildCount++
  const table = new HandleTable()
  const buildScope = new DisposeScope()
  let faulted = false
  try {
    let built: CachedAssemblyBuild
    try {
      const response = build(spec, { prevState: null }, buildDeps(oc, buildScope, table, files, {
        lengthUnit: lengthUnitOf(spec.length_unit),
      }))
      const store = finalPartStoreOf(response._build_state) ?? {}
      const solids = liveMeasureSolids(store)
      const kept = new Set<OccHandle>()
      for (const { solid } of solids) {
        if (solid.shape != null) kept.add(solid.shape)
      }
      // The build's checkpoints hold intermediate generations in this table;
      // keep only the final solids the cache will measure.
      table.retainOnly(kept)
      built = { table, solids }
    } catch (e) {
      if (isKernelTrap(e)) {
        faulted = true
        throw e
      }
      cleanupKernel(() => table.disposeAll())
      throw e
    }
    return built
  } finally {
    if (!faulted) cleanupKernel(() => buildScope.dispose())
  }
}

/**
 * Borrow or build every distinct part spec once and give every instance its own
 * placement transform. The cache key is the spec's content hash plus its
 * referenced file bytes, so an unchanged part answers from the long-lived table
 * and an edit rebuilds it. An entry with no shape is skipped by `liveMeasureSolids`,
 * matching the rendered bodies order `partIndex` names.
 */
function buildPlacedAssemblyParts(
  oc: OccModule,
  scope: DisposeScope,
  parts: readonly MeasureAssemblyPart[],
  files?: ReadonlyMap<string, Uint8Array>,
): Map<string, PlacedInstance> {
  const instances = new Map<string, PlacedInstance>()
  const keys = parts.map(part => measureBuildKey(part.spec, files))
  // Pin every key this request names: eviction may not dispose a table another
  // pick in the same request still resolves against. `trim` after the request.
  const pinned = new Set(keys)
  parts.forEach((part, index) => {
    const key = keys[index]
    const entry = assemblyMeasureCache.getOrBuild(
      key,
      () => buildMeasuredPart(oc, part.spec, files),
      pinned,
    )
    // The assembly frame is millimetres: an inch part is scaled before the rigid
    // placement, the same order `placeAssemblyParts` uses.
    const placement = makeRigidTrsf(oc, scope, part.transform)
    const unitScale = partToAssemblyScale(part.spec)
    if (unitScale !== 1) placement.Multiply(makeScaleTrsf(oc, scope, [0, 0, 0], unitScale))
    const solids = selectBuiltParts(entry.solids, part.partId, 'this part document')
    instances.set(part.handle, { solids, table: entry.table, placement })
  })
  return instances
}

/**
 * The world shapes one assembly pick names, or null when it does not resolve.
 * An element resolves in its solid's LOCAL frame and is placed afterwards; a
 * `body` pick returns every solid of the instance.
 */
function instancePickShapes(
  oc: OccModule,
  scope: DisposeScope,
  instance: PlacedInstance,
  pick: MeasureAssemblyElementPick,
): OccShape[] | null {
  const placed = (shape: OccShape): OccShape =>
    scope.track(transformCopy(oc, scope, shape, instance.placement))

  if (pick.kind === 'body') {
    const shapes: OccShape[] = []
    for (const entry of instance.solids) {
      if (entry.solid.shape == null) continue
      const shape = resolveMeasurePick(oc, scope, instance.table, { [entry.partId]: entry.solid }, {
        bodyId: entry.partId,
        kind: 'body',
      })
      if (shape) shapes.push(placed(shape))
    }
    return shapes
  }

  // A scoped instance's solids were already narrowed to its selected part, so
  // its render body order starts at index 0; the legacy whole-document path
  // keeps addressing the original build order by partIndex.
  const entry = pick.partIndex === undefined ? undefined : instance.solids[pick.partIndex]
  if (!entry || entry.solid.shape == null || pick.index === undefined) return null
  const shape = resolveMeasurePick(oc, scope, instance.table, { [entry.partId]: entry.solid }, {
    bodyId: entry.partId,
    kind: pick.kind,
    index: pick.index,
  })
  return shape ? [placed(shape)] : null
}

function serialiseShape(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  opts: Pick<LocalExportOptions, 'format' | 'tessellation'>,
  // Millimetres per stored unit. STEP and STL are written in millimetres, so an
  // inch document's 0.5 leaves the file as 12.7 rather than as a 0.5 mm feature.
  unitScale = 1,
): Uint8Array {
  const out = unitScale === 1
    ? shape
    : scope.track(transformCopy(oc, scope, shape, makeScaleTrsf(oc, scope, [0, 0, 0], unitScale)))
  if (opts.format === 'step') return stepShapeToBytes(oc, scope, out)
  // STL deflection params come from the shared preset table; `normal` resolves
  // to the pair the old slider default produced, so a default export is stable.
  const { linearDeflection, angularDeflection } = resolveTessellation(opts.tessellation)
  return shapeToStlBytes(oc, scope, out, linearDeflection, angularDeflection)
}

/**
 * Build every part of an assembly, move it to its solved placement, and
 * serialise the union as one STEP/STL file. Returns ``null`` when OCC.js is
 * unavailable or no part produced a solid body.
 *
 * This is the heavy path: the anchor solver holds only meshes, so analytic
 * output has to rehydrate each part's B-rep by re-running its feature stack.
 * Exports are rare, so the cost is paid here rather than kept warm in a cache.
 * The mesh-only alternative (`utils/assemblyExport.ts`) needs no OCC at all.
 *
 * Every part shares one ``HandleTable``: a part placed at identity gets an
 * identity ``gp_Trsf``, and ``BRepBuilderAPI_Transform`` then hands back a shape
 * that still shares its source TShape (the reason ``copyShape`` exists). Freeing
 * a per-part table would pull that geometry out from under the compound.
 */
export async function exportAssemblyLocally(
  parts: AssemblyExportPart[],
  opts: LocalExportOptions,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<Uint8Array | null> {
  const oc = await loadKernelForBuild()
  if (!oc) return null

  const scope = new DisposeScope()
  const table = new HandleTable()
  let faulted = false
  try {
    const placed = placeAssemblyParts(
      oc,
      scope,
      table,
      parts.map((part, index) => ({
        handle: String(index),
        spec: part.spec,
        transform: part.transform,
        ...(part.partId !== undefined && { partId: part.partId }),
      })),
      files,
    )
    const compound = compoundOf(oc, scope, placed.map(part => part.shape))
    if (!compound) return null
    return serialiseShape(oc, scope, compound, opts)
  } catch (e) {
    if (isKernelTrap(e)) {
      faulted = true
      recoverTrap(e)
    }
    throw e
  } finally {
    if (!faulted) {
      cleanupKernel(() => {
        scope.dispose()
        table.disposeAll()
      })
    }
  }
}
