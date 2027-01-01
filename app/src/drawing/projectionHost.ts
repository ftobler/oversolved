// The TS side of the derive pipeline: turn Rust's projection requests into
// cached DVP1 bytes and resolution tables, and hand both back to the engine
// under one generation.
//
// A generation is the source's content-hash closure plus
// `PROJECTION_BUILD_FINGERPRINT`; a cache key folds in the request key, the
// generation, the DVP wire version and the OCCT pin tag. Both are pure data, so
// a cache hit is the same bytes the Worker would produce. Misses batch per
// source: one part build, one HLR run per view. A reply whose generation no
// longer matches the workspace is dropped, never applied (R10, R5).

import { sha256Hex } from '@/kernel/sha256'
import { docLoadErrorMessage, loadAssemblyDocText, loadPartDocText } from '@/persistence/docSchema'
import { closureKey, refsInSpec, workspaceDocGraph, type DocGraph } from '@/workspace/docRefs'
import { deriveEdgesOf, workspaceDeriveClosure } from '@/workspace/deriveSources'
import type { DerivedSourceRequest } from '@/kernel/derivedSourceTypes'
import { partToAssemblyScale } from '@/utils/lengthUnit'
import { partDisplayName, storedPartNames } from '@/utils/core/partDisplayName'
import { PROJECTION_BUILD_FINGERPRINT } from '@/kernel/drawing/fingerprint'
import {
  DVP_VERSION,
  type AssemblyProjectionSource,
  type ProjectionNote,
  type RequestAnchor,
  type ViewFrame,
} from '@/kernel/drawing/types'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import {
  assemblyPoses,
  type AssemblyPoseResult,
  type AssemblyPoseSource,
} from './assemblyPoses'
import { anchorKey } from './resolutionTable'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'
import { buildBundleViaWorker } from '@/kernel/worker/solverClient'
import {
  clearRelayHandlers,
  setRelayHandlers,
  solveAssemblyViaWorker,
} from '@/kernel/worker/anchorSolverClient'
import type { MateSpec } from '@/kernel/solveAssembly'
import type { PartInputSpec } from '@/kernel/worker/solverProtocol'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type {
  DrawingProjectionRequest,
  DrawingResolutionRow,
  DrawingResult,
} from './engine'
import {
  projectionCacheGet,
  projectionCachePut,
  projectionCacheTouch,
  type ProjectionCacheEntry,
  type ProjectionCacheGetOptions,
  type ProjectionCachePutOptions,
} from './projectionCache'
import { ResolutionTableSet } from './resolutionTable'
import { missingSourceMessage, type DrawingNote } from './status'

// A part document and the worker spec are untyped JSON at this boundary; one
// alias keeps the loose record out of every signature and field.
type Dict = Record<string, unknown>

/** The engine methods the host writes through. Kept structural so a fake is a
 *  handful of methods, never a whole wasm class. */
export interface ProjectionEngine {
  projectionRequests(): DrawingProjectionRequest[]
  setProjection(key: string, generation: string, bytes: Uint8Array): DrawingResult
  setResolutions(sourceDocId: string, generation: string, rows: DrawingResolutionRow[]): DrawingResult
}

/** The workspace reads a source needs. `WorkspaceSession` satisfies it. */
export interface ProjectionWorkspace {
  listEntries(opts?: { includeTrashed?: boolean }): Promise<EntryMeta[]>
  readEntry(id: string): Promise<WorkspaceEntry>
  resolveFile(id: string): Promise<Uint8Array | undefined>
}

export interface ProjectionJob {
  sourceDocId: string
  generation: string
  spec: Dict
  // Set for an assembly source; `spec` is then empty.
  source?: AssemblyProjectionSource
  files?: Record<string, Uint8Array>
  derivedSources?: DerivedSourceRequest[]
  frames: ViewFrame[]
  anchors: RequestAnchor[]
  unitScale: number
}

export interface ProjectionJobResult {
  projections: (Uint8Array | null)[]
  resolutions: DrawingResolutionRow[]
  notes: ProjectionNote[]
  errors?: import('@/kernel/drawing/types').ProjectionFrameError[]
}

export type ProjectionProjector = (job: ProjectionJob) => Promise<ProjectionJobResult | null>

/** The cache calls the host needs. The editor uses IndexedDB; a headless run
 *  injects an in-memory map so node needs no database. */
export interface ProjectionCache {
  get(cacheKey: string, options?: ProjectionCacheGetOptions): Promise<ProjectionCacheEntry | undefined>
  put(entry: ProjectionCacheEntry, options?: ProjectionCachePutOptions): Promise<void>
  // Batch recency refresh for the refresh's hits; absent means each get touches
  // recency itself.
  touch?(sources: readonly string[]): Promise<void>
}

const INDEXED_DB_CACHE: ProjectionCache = {
  get: projectionCacheGet,
  put: projectionCachePut,
  touch: projectionCacheTouch,
}

export interface ProjectionHostOptions {
  engine: ProjectionEngine
  workspace: ProjectionWorkspace | null
  // The real editor job runs in the OCC Worker; a test or headless run injects
  // an in-process one.
  projector: ProjectionProjector
  // Folded into the generation; a test flips it to prove a build change misses.
  fingerprint?: string
  // Part of the cache key: a different kernel build may name or emit the same
  // geometry differently. The browser reads the pin; a headless caller passes
  // it, so this module stays importable outside Vite.
  occPinTag: string
  cache?: ProjectionCache
  // Test seam: an in-process assembly solve instead of the anchor Worker. A
  // headless run also injects this (it owns the binding in its own worker).
  assemblySolve?: (
    docId: string,
    parts: PartInputSpec[],
    mates: MateSpec[],
    hashes: Record<string, string>,
  ) => Promise<CompositeSolvePayload | null>
  // Part manifest lookup for assembly labels and missing-part detection. The
  // browser host defaults to the shared workspace loader; a headless caller
  // injects its own.
  partRefsOf?: (docId: string) => Promise<import('@/utils/partRefs').PartRef[] | undefined>
}

export interface ProjectionHostState {
  revision: number
  errors: ReadonlyMap<string, string>
  missing: ReadonlyMap<string, string>
  notes: ReadonlyMap<string, DrawingNote>
}

export interface ProjectionHost {
  refresh(): Promise<void>
  /** Seed the resolution table for a fresh pick: its minted query is current
   *  for the last build, so the dimension resolves without a Worker trip. */
  seedAnchors(view: string, anchors: readonly (string | RequestAnchor)[]): void
  /** The name a reader knows one part of a source by: an assembly instance's
   *  label, or the part's own name. Undefined for one the source no longer has.
   *  `paths` are all the parts the source has now, in source order. */
  partName(sourceDocId: string, path: string, paths: readonly string[]): string | undefined
  subscribe(listener: () => void): () => void
  state(): ProjectionHostState
  // The DVP bytes of the last refresh, keyed by view id. A headless report
  // decodes them for its per-view counts; the editor never reads this.
  viewProjections(): ReadonlyMap<string, Uint8Array>
  dispose(): void
}

interface SourceBuild {
  generation: string
  spec: Dict
  source?: AssemblyProjectionSource
  files?: Record<string, Uint8Array>
  derivedSources?: DerivedSourceRequest[]
  unitScale: number
  // An assembly source's labels and yellow note, when one was produced.
  labels?: ReadonlyMap<string, string>
  note?: string
}

interface PendingMiss {
  request: DrawingProjectionRequest
  cacheKey: string
}

interface PendingHit {
  request: DrawingProjectionRequest
  cacheKey: string
  cached: ProjectionCacheEntry
}

function anchorKeysBySource(
  requests: readonly DrawingProjectionRequest[],
): Map<string, string[]> {
  const sets = new Map<string, Set<string>>()
  for (const request of requests) {
    const source = request.source.doc_id
    let keys = sets.get(source)
    if (keys === undefined) {
      keys = new Set()
      sets.set(source, keys)
    }
    for (const anchor of request.anchors) keys.add(anchorKey(anchor))
  }
  const out = new Map<string, string[]>()
  for (const [source, keys] of sets) out.set(source, [...keys].sort())
  return out
}

function sameAnchorSnapshot(
  snapshot: ReadonlyMap<string, string[]>,
  current: ReadonlyMap<string, string[]>,
): boolean {
  if (snapshot.size !== current.size) return false
  for (const [source, keys] of snapshot) {
    const other = current.get(source)
    if (other === undefined || other.length !== keys.length) return false
    for (let index = 0; index < keys.length; index++) {
      if (keys[index] !== other[index]) return false
    }
  }
  return true
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error)
}

export function createProjectionHost(options: ProjectionHostOptions): ProjectionHost {
  const {
    engine,
    workspace,
    projector,
    fingerprint = PROJECTION_BUILD_FINGERPRINT,
    occPinTag,
    cache = INDEXED_DB_CACHE,
    assemblySolve,
  } = options

  const listeners = new Set<() => void>()
  const resolutions = new ResolutionTableSet()
  // The build each view's projection was last applied under, for a fresh
  // pick's identity row.
  const applied = new Map<string, { source: string; generation: string }>()
  let viewProjections = new Map<string, Uint8Array>()
  // The last name a source was seen under. A deleted entry leaves only its id in
  // the drawing, so the edit card and tree tooltip keep naming the part by the
  // name the user last saw rather than by a uuid.
  const knownNames = new Map<string, string>()
  // The last display label each assembly instance path resolved to, so a
  // deleted instance's anchors still read "Bracket (2)" rather than a handle.
  const knownInstanceLabels = new Map<string, string>()
  // The part names each part document stores, by its doc id.
  const storedNames = new Map<string, Record<string, string>>()
  let errors = new Map<string, string>()
  let missing = new Map<string, string>()
  let notes = new Map<string, DrawingNote>()
  let revision = 0
  let pending = false
  let running: Promise<void> | null = null
  let disposed = false

  const notify = () => {
    if (disposed) return
    revision++
    for (const listener of listeners) listener()
  }

  const state = (): ProjectionHostState => ({ revision, errors, missing, notes })

  const graphFor = (entries: readonly EntryMeta[]): DocGraph =>
    workspaceDocGraph(entries, id => workspace!.readEntry(id))

  async function partBuild(
    entry: EntryMeta,
    entries: readonly EntryMeta[],
  ): Promise<{
    spec: PartDoc & { id: string }
    files?: Record<string, Uint8Array>
    derivedSources?: DerivedSourceRequest[]
  }> {
    const record = await workspace!.readEntry(entry.id)
    const loaded = loadPartDocText(record.text ?? '', { name: record.name })
    if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
    const spec = { ...loaded.doc, id: entry.id }
    const closure = deriveEdgesOf(spec).length > 0
      ? await workspaceDeriveClosure(spec, entry.id, entry.name, entries, id => workspace!.readEntry(id))
      : null
    const fileIds = [...new Set([...refsInSpec(spec).files, ...(closure?.fileIds ?? [])])]
    const files: Record<string, Uint8Array> = {}
    for (const id of fileIds) {
      const fileEntry = entries.find(row => row.id === id)
      if (!fileEntry?.contentHash) {
        const fileName = fileEntry?.name ?? 'a referenced file'
        throw new Error(`the source '${entry.name}' is missing its file '${fileName}'`)
      }
      const bytes = await workspace!.resolveFile(id)
      if (!bytes) throw new Error(`the source '${entry.name}' is missing its file '${fileEntry.name}'`)
      files[id] = bytes
    }
    return {
      spec,
      files: fileIds.length > 0 ? files : undefined,
      ...(closure !== null && closure.sources.length > 0 && { derivedSources: closure.sources }),
    }
  }

  /** The relay the anchor Worker needs while a drawing solves an assembly. The
   *  drawing page owns this client slot (an assembly editor is a different
   *  page), so the handlers live for the duration of the pose walk. */
  async function withRelay<T>(entries: readonly EntryMeta[], fn: () => Promise<T>): Promise<T> {
    setRelayHandlers({
      partDocContent: async (docId) => {
        const entry = entries.find(row => row.id === docId)
        if (!entry) throw new Error(`the part '${docId}' is not in the workspace`)
        const record = await workspace!.readEntry(docId)
        const loaded = loadPartDocText(record.text ?? '', { name: record.name })
        if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
        return loaded.doc
      },
      buildBundle: async (docId, contentHash, spec) => {
        const closure = deriveEdgesOf(spec).length > 0
          ? await workspaceDeriveClosure(
            spec, docId, entries.find(row => row.id === docId)?.name ?? docId, entries,
            id => workspace!.readEntry(id),
          )
          : null
        const ids = [...new Set([...refsInSpec(spec).files, ...(closure?.fileIds ?? [])])]
        let files: Record<string, Uint8Array> | undefined
        if (ids.length > 0) {
          files = {}
          for (const id of ids) {
            const bytes = await workspace!.resolveFile(id)
            if (bytes) files[id] = bytes
          }
        }
        return closure !== null && closure.sources.length > 0
          ? buildBundleViaWorker({ ...spec, id: docId }, docId, contentHash, files, closure.sources)
          : buildBundleViaWorker({ ...spec, id: docId }, docId, contentHash, files)
      },
    })
    try {
      return await fn()
    } finally {
      clearRelayHandlers()
    }
  }

  interface AssemblyInput {
    doc: AssemblyDoc
    source: AssemblyPoseSource
    partBuilds: Map<string, { spec: PartDoc & { id: string }; files?: Record<string, Uint8Array> }>
  }

  async function loadAssemblyInput(
    entry: EntryMeta,
    entries: readonly EntryMeta[],
  ): Promise<AssemblyInput> {
    const record = await workspace!.readEntry(entry.id)
    const loaded = loadAssemblyDocText(record.text ?? '', { name: record.name })
    if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
    const doc = loaded.doc
    const partDocs = new Map<string, PartDoc>()
    const childDocs = new Map<string, AssemblyDoc>()
    const partBuilds = new Map<string, { spec: PartDoc & { id: string }; files?: Record<string, Uint8Array> }>()
    const graph = graphFor(entries)

    const source: AssemblyPoseSource = {
      entry: docId => graph.entry(docId),
      spec: docId => graph.spec(docId),
      readAssembly: async (docId) => {
        if (childDocs.has(docId)) return childDocs.get(docId) ?? null
        const row = entries.find(candidate => candidate.id === docId)
        if (!row || row.docKind !== 'assembly') return null
        try {
          const text = await workspace!.readEntry(docId)
          const child = loadAssemblyDocText(text.text ?? '', { name: text.name })
          const parsed = child.ok ? child.doc : null
          if (parsed) childDocs.set(docId, parsed)
          return parsed
        } catch {
          return null
        }
      },
      partDoc: (docId) => partDocs.get(docId),
      partRefsOf: async (docId) => {
        if (options.partRefsOf !== undefined) return options.partRefsOf(docId)
        if (workspace === null) return undefined
        const loaded = await import('@/workspace/partBundleLookup')
        return loaded.loadPartRefs(docId, workspace)
      },
      nameOf: (docId) => entries.find(candidate => candidate.id === docId)?.name ?? docId,
    }

    // Read every part doc the walk will ask for before solving, so the relay
    // and the pose source answer from one consistent snapshot. A nested
    // sub-assembly is read once and its own instances walked here.
    const loadTree = async (current: AssemblyDoc, depth: number): Promise<void> => {
      if (depth > 32) throw new Error('the assembly nests deeper than the solve ceiling')
      for (const inst of (current.features ?? []).flatMap((feature) => (
        feature.kind === 'part_instance' && feature.instance ? [feature.instance] : []
      ))) {
        const row = entries.find(candidate => candidate.id === inst.doc_id)
        if (!row) continue
        if (row.docKind === 'assembly') {
          if (childDocs.has(inst.doc_id)) continue
          const child = await source.readAssembly(inst.doc_id)
          if (child) await loadTree(child, depth + 1)
          continue
        }
        if (partDocs.has(inst.doc_id)) continue
        const build = await partBuild(row, entries)
        partBuilds.set(inst.doc_id, build)
        partDocs.set(inst.doc_id, build.spec)
      }
    }
    await loadTree(doc, 0)
    return { doc, source, partBuilds }
  }

  async function readAssemblySource(entry: EntryMeta, entries: readonly EntryMeta[]): Promise<SourceBuild> {
    const { doc, source, partBuilds } = await loadAssemblyInput(entry, entries)
    const solve = assemblySolve ?? (async (docId, parts, mates, hashes) => {
      const answer = await solveAssemblyViaWorker(docId, parts, hashes, mates, false, Object.keys(hashes))
      return answer ? answer.payload as CompositeSolvePayload : null
    })
    const run = () => assemblyPoses(entry.id, doc, { source, solve })
    const poses: AssemblyPoseResult = assemblySolve
      ? await run()
      : await withRelay(entries, run)

    for (const [path, label] of poses.labels) knownInstanceLabels.set(path, label)
    const closure = await closureKey(source, entry.id)
    if (closure === undefined) {
      throw new Error(`the assembly '${entry.name}' references an entry whose content cannot be resolved`)
    }
    const files: Record<string, Uint8Array> = {}
    for (const build of partBuilds.values()) Object.assign(files, build.files ?? {})
    knownNames.set(entry.id, entry.name)
    return {
      generation: sha256Hex([closure, fingerprint].join('|')),
      spec: {},
      source: { kind: 'assembly', parts: poses.parts },
      files: Object.keys(files).length > 0 ? files : undefined,
      unitScale: 1,
      labels: poses.labels,
      ...(poses.note !== undefined && { note: poses.note }),
    }
  }

  async function readSource(sourceDocId: string, entries: readonly EntryMeta[]): Promise<SourceBuild> {
    const entry = entries.find(row => row.id === sourceDocId)
    // A source this host never saw has no display name; the doc id is the only
    // honest label, and an empty one made a direct/CLI reply read as the generic
    // missing-source sentence.
    if (!entry) throw new SourceMissing(knownNames.get(sourceDocId) ?? sourceDocId)
    if (entry.kind !== 'document') throw new Error(`the source '${entry.name}' is not a document`)
    if (!entry.contentHash) throw new Error(`the source '${entry.name}' has no content hash`)
    if (entry.docKind === 'assembly') return readAssemblySource(entry, entries)
    if (entry.docKind !== 'part') throw new Error(`the source '${entry.name}' is not a part`)
    const built = await partBuild(entry, entries)
    const closure = await closureKey(graphFor(entries), sourceDocId)
    if (closure === undefined) {
      throw new Error(`the source '${entry.name}' references an entry whose content cannot be resolved`)
    }
    knownNames.set(sourceDocId, entry.name)
    storedNames.set(sourceDocId, storedPartNames(built.spec))
    return {
      generation: sha256Hex([closure, fingerprint].join('|')),
      spec: built.spec,
      files: built.files,
      ...(built.derivedSources !== undefined && { derivedSources: built.derivedSources }),
      unitScale: partToAssemblyScale(built.spec),
    }
  }

  /** The current generation of a source without solving it. A race check after
   *  a job needs only the closure key, so an assembly is not solved twice. */
  async function sourceGeneration(sourceDocId: string, entries: readonly EntryMeta[]): Promise<string> {
    const entry = entries.find(row => row.id === sourceDocId)
    if (!entry) throw new SourceMissing(knownNames.get(sourceDocId) ?? sourceDocId)
    if (entry.kind !== 'document' || !entry.contentHash) {
      throw new Error(`the source '${entry.name}' is not a document with a content hash`)
    }
    const closure = await closureKey(graphFor(entries), sourceDocId)
    if (closure === undefined) {
      throw new Error(`the source '${entry.name}' references an entry whose content cannot be resolved`)
    }
    return sha256Hex([closure, fingerprint].join('|'))
  }

  function cacheKeyFor(request: DrawingProjectionRequest, generation: string): string {
    return sha256Hex([request.key, generation, `DVP${DVP_VERSION}`, occPinTag].join('|'))
  }

  async function runOnce(): Promise<void> {
    const requests = engine.projectionRequests()
    const asked = new Set(requests.map(request => request.key))
    const anchorSnapshot = anchorKeysBySource(requests)
    errors = new Map()
    missing = new Map()
    notes = new Map()
    // A view that stopped asking (hidden, deleted) must not answer with the
    // previous refresh's bytes.
    viewProjections = new Map()
    applied.clear()
    if (requests.length === 0) {
      notify()
      return
    }
    if (!workspace) {
      for (const request of requests) errors.set(request.view, 'no workspace is open')
      notify()
      return
    }

    let entries: EntryMeta[]
    try {
      entries = await workspace.listEntries()
    } catch (error) {
      for (const request of requests) errors.set(request.view, errorText(error))
      notify()
      return
    }

    const bySource = new Map<string, DrawingProjectionRequest[]>()
    for (const request of requests) {
      const list = bySource.get(request.source.doc_id) ?? []
      list.push(request)
      bySource.set(request.source.doc_id, list)
    }
    // Every source this refresh reads is pinned against eviction for its puts,
    // so a working set larger than the cap never evicts a source another view
    // is about to read. Hits refresh recency in one batch at the end.
    const workingSet = new Set(bySource.keys())
    const touchedSources = new Set<string>()
    const batchTouch = cache.touch !== undefined

    for (const [sourceDocId, sourceRequests] of bySource) {
      let build: SourceBuild
      try {
        build = await readSource(sourceDocId, entries)
      } catch (error) {
        if (error instanceof SourceMissing) {
          for (const request of sourceRequests) missing.set(request.view, error.sourceName)
        } else {
          for (const request of sourceRequests) errors.set(request.view, errorText(error))
        }
        continue
      }

      if (build.note !== undefined) {
        for (const request of sourceRequests) {
          notes.set(request.view, { code: 'assembly-unsolved', message: build.note })
        }
      }
      const misses: PendingMiss[] = []
      const hits: PendingHit[] = []
      const anchorMap = new Map<string, RequestAnchor>()
      for (const request of sourceRequests) {
        for (const anchor of request.anchors) anchorMap.set(anchorKey(anchor), anchor)
      }
      // An anchor whose instance is no longer in the solved assembly is answered
      // here, where the host still knows the label it last saw.
      const lostRows: DrawingResolutionRow[] = []
      const anchors: RequestAnchor[] = []
      for (const anchor of anchorMap.values()) {
        if (anchor.instance !== undefined && build.labels !== undefined && !build.labels.has(anchor.instance)) {
          lostRows.push({
            query: anchor.query,
            instance: anchor.instance,
            status: 'unresolved',
            message: knownInstanceLabels.get(anchor.instance) ?? anchor.instance,
          })
          continue
        }
        anchors.push(anchor)
      }
      if (lostRows.length > 0) resolutions.merge(sourceDocId, build.generation, lostRows)

      for (const request of sourceRequests) {
        if (request.waiting) continue
        const cacheKey = cacheKeyFor(request, build.generation)
        // The cache is a derived artefact: a blocked or unavailable database
        // is a miss, never a stuck projection (the Worker still draws it).
        let cached: ProjectionCacheEntry | undefined
        try {
          cached = await (batchTouch ? cache.get(cacheKey, { touch: false }) : cache.get(cacheKey))
        } catch {
          cached = undefined
        }
        if (cached === undefined || cached.generation !== build.generation) {
          misses.push({ request, cacheKey })
          continue
        }
        hits.push({ request, cacheKey, cached })
        // Name the view's build now, not after the generation re-check below: a
        // pick made while that check is in flight seeds against this generation,
        // and a re-check that finds the source moved queues a fresh pass that
        // overwrites it before any stale seed can be applied.
        applied.set(request.view, { source: sourceDocId, generation: build.generation })
      }

      // A source edited while the cache reads were in flight must not have its
      // old-generation bytes applied: check the batch once, after every read,
      // and queue a fresh pass under the new generation instead of applying any.
      if (hits.length > 0) {
        if (disposed) continue
        let currentGeneration: string
        try {
          const nowEntries = await workspace.listEntries()
          currentGeneration = await sourceGeneration(sourceDocId, nowEntries)
        } catch {
          pending = true
          continue
        }
        if (disposed) continue
        if (currentGeneration !== build.generation) {
          pending = true
          continue
        }
        for (const hit of hits) {
          const { request, cached } = hit
          touchedSources.add(sourceDocId)
          if (cached.note && !request.measure_only) notes.set(request.view, cached.note)
          resolutions.merge(sourceDocId, build.generation, cached.resolutions)
          if (lostRows.length > 0) resolutions.merge(sourceDocId, build.generation, lostRows)
          const rows = resolutions.rows(sourceDocId, build.generation)
          const resolutionResult = engine.setResolutions(sourceDocId, build.generation, rows)
          if (!resolutionResult.ok) {
            errors.set(request.view, resolutionResult.message)
            continue
          }
          const result = engine.setProjection(request.key, build.generation, cached.bytes)
          if (!result.ok) {
            errors.set(request.view, result.message)
            continue
          }
          if (request.measure_only) continue
          viewProjections.set(request.view, cached.bytes)
          applied.set(request.view, { source: sourceDocId, generation: build.generation })
        }
      }

      if (misses.length > 0) {
        try {
          const reply = await projector({
            sourceDocId,
            generation: build.generation,
            spec: build.spec,
            ...(build.source !== undefined && { source: build.source }),
            files: build.files,
            ...(build.derivedSources !== undefined && { derivedSources: build.derivedSources }),
            frames: misses.map(miss => ({
              ...miss.request.frame,
              ...(miss.request.bodies !== undefined ? { bodies: miss.request.bodies } : {}),
              ...(miss.request.instances !== undefined ? { instances: miss.request.instances } : {}),
              ...(miss.request.options.algo === 'poly' ? { algo: 'poly' as const } : {}),
              ...(miss.request.section ? { section: miss.request.section } : {}),
              ...(miss.request.cuts
                ? { cuts: miss.request.cuts.map(({ depth_origin, ...cut }) => ({ origin: depth_origin, ...cut })) }
                : {}),
            })),
            anchors,
            unitScale: build.unitScale,
          })
          if (reply === null) throw new Error('the projection worker is unavailable')
          if (disposed) continue
          // A source edited while the job ran must never be applied under the
          // old generation: the view would show geometry the workspace no
          // longer holds and its anchors would answer against stale naming.
          let currentGeneration: string
          try {
            const nowEntries = await workspace.listEntries()
            currentGeneration = await sourceGeneration(sourceDocId, nowEntries)
          } catch {
            continue
          }
          if (currentGeneration !== build.generation) continue
          if (reply.projections.length !== misses.length) {
            throw new Error(`the projection returned ${reply.projections.length} views for ${misses.length}`)
          }
          resolutions.merge(sourceDocId, build.generation, reply.resolutions)
          const rows = lostRows.length > 0
            ? resolutions.merge(sourceDocId, build.generation, lostRows)
            : resolutions.rows(sourceDocId, build.generation)
          const resolutionResult = engine.setResolutions(sourceDocId, build.generation, rows)
          if (!resolutionResult.ok) throw new Error(resolutionResult.message)
          const noteByFrame = new Map(reply.notes.map(note => [note.frame, note]))
          const errorByFrame = new Map((reply.errors ?? []).map(error => [error.frame, error]))
          for (let index = 0; index < misses.length; index++) {
            const miss = misses[index]
            const failure = errorByFrame.get(index)
            if (failure !== undefined) {
              errors.set(miss.request.view, failure.message)
              continue
            }
            const bytes = reply.projections[index]
            if (bytes === null) {
              errors.set(miss.request.view, `view ${index}: the projection produced no geometry`)
              continue
            }
            const result = engine.setProjection(miss.request.key, build.generation, bytes)
            if (!result.ok) {
              errors.set(miss.request.view, result.message)
              continue
            }
            if (!miss.request.measure_only) {
              viewProjections.set(miss.request.view, bytes)
              applied.set(miss.request.view, { source: sourceDocId, generation: build.generation })
            }
            // The note is part of the cached view: reopening a polygonal
            // fallback or a lost silhouette must keep saying so.
            const note = noteByFrame.get(index)
            const drawingNote = note ? { code: note.code, message: note.message } : undefined
            if (drawingNote && !miss.request.measure_only) notes.set(miss.request.view, drawingNote)
            // A host disposed while the previous entry was being written must
            // not keep writing: the cache connection is shared, and a late
            // put would land in the next editor's fresh database.
            if (disposed) break
            try {
              await cache.put({
                cacheKey: miss.cacheKey,
                source: sourceDocId,
                generation: build.generation,
                bytes,
                resolutions: rows,
                ...(drawingNote ? { note: drawingNote } : {}),
              }, { pinned: workingSet })
            } catch {
              // Losing the derived bytes costs a re-projection, never a view.
            }
          }
        } catch (error) {
          for (const miss of misses) errors.set(miss.request.view, errorText(error))
        }
      } else {
        const awaiting = resolutions.missing(sourceDocId, build.generation, anchors)
        // Every view came from the cache or waits for its cut line; only the new
        // anchors need the part.
        // A resolve-only job shares the projection Worker lane, and the host
        // serialises its passes, so it is never queued behind a full job.
        if (awaiting.length > 0) {
          try {
            const reply = await projector({
              sourceDocId,
              generation: build.generation,
              spec: build.spec,
              ...(build.source !== undefined && { source: build.source }),
              files: build.files,
              ...(build.derivedSources !== undefined && { derivedSources: build.derivedSources }),
              frames: [],
              anchors: awaiting,
              unitScale: build.unitScale,
            })
            if (reply === null) throw new Error('the projection worker is unavailable')
            if (disposed) continue
            let currentGeneration: string
            try {
              const nowEntries = await workspace.listEntries()
              currentGeneration = await sourceGeneration(sourceDocId, nowEntries)
            } catch {
              continue
            }
            if (currentGeneration !== build.generation) continue
            resolutions.merge(sourceDocId, build.generation, reply.resolutions)
            const rows = lostRows.length > 0
              ? resolutions.merge(sourceDocId, build.generation, lostRows)
              : resolutions.rows(sourceDocId, build.generation)
            const resolutionResult = engine.setResolutions(sourceDocId, build.generation, rows)
            if (!resolutionResult.ok) throw new Error(resolutionResult.message)
            for (const hit of hits) {
              if (disposed) break
              try {
                const cached = await (batchTouch ? cache.get(hit.cacheKey, { touch: false }) : cache.get(hit.cacheKey))
                if (cached === undefined || disposed) continue
                await cache.put({ ...cached, resolutions: rows }, { pinned: workingSet })
              } catch {
                // The resolutions still reached the engine; only the stored
                // copy is lost.
              }
            }
          } catch (error) {
            for (const hit of hits) errors.set(hit.request.view, errorText(error))
          }
        }
      }
    }
    if (!disposed && touchedSources.size > 0 && cache.touch) {
      try {
        await cache.touch([...touchedSources])
      } catch {
        // A failed recency write only costs an earlier eviction later.
      }
    }
    // A section's cut plane is resolved from its parent's projection, and a
    // local cut's depth from its view's uncut one, so such a request only
    // appears after those bytes are stored. One more pass in the same refresh
    // keeps a headless run from leaving the view pending; a request that keeps
    // appearing would mean a moving key, which the `asked` guard stops from
    // spinning.
    if (!disposed) {
      const next = engine.projectionRequests()
      if (
        next.some(request => !asked.has(request.key))
        || !sameAnchorSnapshot(anchorSnapshot, anchorKeysBySource(next))
      ) {
        pending = true
      }
    }
    notify()
  }

  async function drain(): Promise<void> {
    while (pending && !disposed) {
      pending = false
      await runOnce()
    }
  }

  return {
    seedAnchors(view, anchors) {
      const build = applied.get(view)
      if (build === undefined || anchors.length === 0) return
      const rows = anchors.map((anchor) => {
        const request = typeof anchor === 'string' ? { query: anchor } : anchor
        return {
          query: request.query,
          ...(request.instance !== undefined && { instance: request.instance }),
          status: 'resolved' as const,
          minted: request.query,
        }
      })
      const merged = resolutions.merge(build.source, build.generation, rows)
      engine.setResolutions(build.source, build.generation, merged)
    },
    refresh() {
      pending = true
      if (running === null) {
        running = drain().finally(() => { running = null })
      }
      return running
    },
    partName(sourceDocId, path, paths) {
      const names = storedNames.get(sourceDocId)
      if (names === undefined) return knownInstanceLabels.get(path)
      return paths.includes(path) || names[path] !== undefined ? partDisplayName(path, names, paths) : undefined
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    state,
    viewProjections: () => viewProjections,
    dispose() {
      disposed = true
      listeners.clear()
    },
  }
}

/** A source the workspace no longer holds. Carries the last name seen. */
class SourceMissing extends Error {
  readonly sourceName: string

  constructor(name: string) {
    super(missingSourceMessage(name))
    this.name = 'SourceMissing'
    this.sourceName = name
  }
}
