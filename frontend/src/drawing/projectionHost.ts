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
import { partBundleKey } from '@/workspace/contentHash'
import { docLoadErrorMessage, loadPartDocText } from '@/persistence/docSchema'
import { fileIdsInSpec } from '@/persistence/fileRegistry/resolve'
import { partToAssemblyScale } from '@/utils/lengthUnit'
import { PROJECTION_BUILD_FINGERPRINT } from '@/kernel/drawing/fingerprint'
import { DVP_VERSION, type ProjectionNote, type ViewFrame } from '@/kernel/drawing/types'
import { projectViewsViaWorker } from '@/kernel/worker/solverClient'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type {
  DrawingProjectionRequest,
  DrawingResolutionRow,
  DrawingResult,
} from './engine'
import { OCC_PIN_TAG } from './occPin'
import { projectionCacheGet, projectionCachePut } from './projectionCache'
import { ResolutionTableSet } from './resolutionTable'
import type { DrawingNote } from './status'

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
  files?: Record<string, Uint8Array>
  frames: ViewFrame[]
  anchors: string[]
  unitScale: number
}

export interface ProjectionJobResult {
  projections: Uint8Array[]
  resolutions: DrawingResolutionRow[]
  notes: ProjectionNote[]
}

export type ProjectionProjector = (job: ProjectionJob) => Promise<ProjectionJobResult | null>

export interface ProjectionHostOptions {
  engine: ProjectionEngine
  workspace: ProjectionWorkspace | null
  // The real job runs in the OCC Worker; a test injects an in-process one.
  projector?: ProjectionProjector
  // Folded into the generation; a test flips it to prove a build change misses.
  fingerprint?: string
  occPinTag?: string
}

export interface ProjectionHostState {
  revision: number
  errors: ReadonlyMap<string, string>
  missing: ReadonlyMap<string, string>
  notes: ReadonlyMap<string, DrawingNote>
}

export interface ProjectionHost {
  refresh(): Promise<void>
  subscribe(listener: () => void): () => void
  state(): ProjectionHostState
  dispose(): void
}

interface SourceBuild {
  generation: string
  spec: Dict
  files?: Record<string, Uint8Array>
  unitScale: number
  name: string
}

interface PendingMiss {
  request: DrawingProjectionRequest
  cacheKey: string
}

interface PendingHit {
  request: DrawingProjectionRequest
  cacheKey: string
}

function workerProjector(job: ProjectionJob): Promise<ProjectionJobResult | null> {
  return projectViewsViaWorker(
    job.spec,
    job.generation,
    job.frames,
    job.anchors,
    job.unitScale,
    job.files,
  ).then(reply => reply === null ? null : {
    projections: reply.projections,
    resolutions: reply.resolutions,
    notes: reply.notes,
  })
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error)
}

export function createProjectionHost(options: ProjectionHostOptions): ProjectionHost {
  const {
    engine,
    workspace,
    projector = workerProjector,
    fingerprint = PROJECTION_BUILD_FINGERPRINT,
    occPinTag = OCC_PIN_TAG,
  } = options

  const listeners = new Set<() => void>()
  const resolutions = new ResolutionTableSet()
  const inFlightSources = new Set<string>()
  const inFlightKeys = new Set<string>()
  // The last name a source was seen under. A deleted entry leaves only its id in
  // the drawing, so the status card keeps naming the part by the name the user
  // last saw rather than by a uuid.
  const knownNames = new Map<string, string>()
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

  async function readSource(sourceDocId: string, entries: readonly EntryMeta[]): Promise<SourceBuild> {
    const entry = entries.find(row => row.id === sourceDocId)
    if (!entry) throw new SourceMissing(knownNames.get(sourceDocId) ?? '')
    if (entry.kind !== 'document') throw new Error(`the source '${entry.name}' is not a document`)
    if (entry.docKind !== 'part') throw new Error(`the source '${entry.name}' is not a part`)
    if (!entry.contentHash) throw new Error(`the source '${entry.name}' has no content hash`)
    const record = await workspace!.readEntry(sourceDocId)
    const loaded = loadPartDocText(record.text ?? '', { name: record.name })
    if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
    const spec: Dict = { ...loaded.doc, id: sourceDocId }
    const fileIds = fileIdsInSpec(spec).sort()
    const fileHashes: string[] = []
    const files: Record<string, Uint8Array> = {}
    for (const id of fileIds) {
      const fileEntry = entries.find(row => row.id === id)
      if (!fileEntry?.contentHash) throw new Error(`the source '${entry.name}' is missing its file '${id}'`)
      const bytes = await workspace!.resolveFile(id)
      if (!bytes) throw new Error(`the source '${entry.name}' is missing its file '${fileEntry.name}'`)
      fileHashes.push(fileEntry.contentHash)
      files[id] = bytes
    }
    const closure = partBundleKey(entry.contentHash, fileHashes)
    knownNames.set(sourceDocId, entry.name)
    return {
      generation: sha256Hex([closure, fingerprint].join('|')),
      spec,
      files: fileIds.length > 0 ? files : undefined,
      unitScale: partToAssemblyScale(loaded.doc),
      name: entry.name,
    }
  }

  function cacheKeyFor(request: DrawingProjectionRequest, generation: string): string {
    return sha256Hex([request.key, generation, `DVP${DVP_VERSION}`, occPinTag].join('|'))
  }

  async function runOnce(): Promise<void> {
    const requests = engine.projectionRequests()
    errors = new Map()
    missing = new Map()
    notes = new Map()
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

      const misses: PendingMiss[] = []
      const hits: PendingHit[] = []
      const allAnchors = new Set<string>()
      for (const request of sourceRequests) {
        for (const anchor of request.anchors) allAnchors.add(anchor)
        const cacheKey = cacheKeyFor(request, build.generation)
        // The cache is a derived artefact: a blocked or unavailable database
        // is a miss, never a stuck projection (the Worker still draws it).
        let cached: Awaited<ReturnType<typeof projectionCacheGet>>
        try {
          cached = await projectionCacheGet(cacheKey)
        } catch {
          cached = undefined
        }
        if (cached === undefined) {
          misses.push({ request, cacheKey })
          continue
        }
        hits.push({ request, cacheKey })
        resolutions.merge(sourceDocId, build.generation, cached.resolutions)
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
      }

      const anchors = [...allAnchors]
      if (misses.length > 0) {
        if (inFlightSources.has(sourceDocId)) continue
        if (misses.some(miss => inFlightKeys.has(miss.cacheKey))) continue
        inFlightSources.add(sourceDocId)
        for (const miss of misses) inFlightKeys.add(miss.cacheKey)
        try {
          const reply = await projector({
            sourceDocId,
            generation: build.generation,
            spec: build.spec,
            files: build.files,
            frames: misses.map(miss => ({
              ...miss.request.frame,
              ...(miss.request.options.algo === 'poly' ? { algo: 'poly' as const } : {}),
            })),
            anchors,
            unitScale: build.unitScale,
          })
          if (reply === null) throw new Error('the projection worker is unavailable')
          if (disposed) continue
          // A source edited while the job ran must never be applied under the
          // old generation: the view would show geometry the workspace no
          // longer holds and its anchors would answer against stale naming.
          let current: SourceBuild
          try {
            const nowEntries = await workspace.listEntries()
            current = await readSource(sourceDocId, nowEntries)
          } catch {
            continue
          }
          if (current.generation !== build.generation) continue
          if (reply.projections.length !== misses.length) {
            throw new Error(`the projection returned ${reply.projections.length} views for ${misses.length}`)
          }
          const rows = resolutions.merge(sourceDocId, build.generation, reply.resolutions)
          const resolutionResult = engine.setResolutions(sourceDocId, build.generation, rows)
          if (!resolutionResult.ok) throw new Error(resolutionResult.message)
          for (let index = 0; index < misses.length; index++) {
            const miss = misses[index]
            const result = engine.setProjection(miss.request.key, build.generation, reply.projections[index])
            if (!result.ok) {
              errors.set(miss.request.view, result.message)
              continue
            }
            try {
              await projectionCachePut({
                cacheKey: miss.cacheKey,
                source: sourceDocId,
                generation: build.generation,
                bytes: reply.projections[index],
                resolutions: rows,
              })
            } catch {
              // Losing the derived bytes costs a re-projection, never a view.
            }
          }
          for (const note of reply.notes) {
            const request = misses[note.frame]
            if (request) notes.set(request.request.view, { code: note.code, message: note.message })
          }
        } catch (error) {
          for (const miss of misses) errors.set(miss.request.view, errorText(error))
        } finally {
          inFlightSources.delete(sourceDocId)
          for (const miss of misses) inFlightKeys.delete(miss.cacheKey)
        }
      } else if (hits.length > 0) {
        const awaiting = resolutions.missing(sourceDocId, build.generation, anchors)
        // A resolve-only job shares the projection Worker lane with a queued
        // full projection, and the older queued job would be superseded. A
        // source with a job in flight waits; its reply already carries anchors.
        if (awaiting.length > 0 && !inFlightSources.has(sourceDocId)) {
          inFlightSources.add(sourceDocId)
          try {
            const reply = await projector({
              sourceDocId,
              generation: build.generation,
              spec: build.spec,
              files: build.files,
              frames: [],
              anchors: awaiting,
              unitScale: build.unitScale,
            })
            if (reply === null) throw new Error('the projection worker is unavailable')
            if (disposed) continue
            let current: SourceBuild
            try {
              const nowEntries = await workspace.listEntries()
              current = await readSource(sourceDocId, nowEntries)
            } catch {
              continue
            }
            if (current.generation !== build.generation) continue
            const rows = resolutions.merge(sourceDocId, build.generation, reply.resolutions)
            const resolutionResult = engine.setResolutions(sourceDocId, build.generation, rows)
            if (!resolutionResult.ok) throw new Error(resolutionResult.message)
            for (const hit of hits) {
              try {
                const cached = await projectionCacheGet(hit.cacheKey)
                if (cached === undefined) continue
                await projectionCachePut({ ...cached, resolutions: rows })
              } catch {
                // The resolutions still reached the engine; only the stored
                // copy is lost.
              }
            }
          } catch (error) {
            for (const hit of hits) errors.set(hit.request.view, errorText(error))
          } finally {
            inFlightSources.delete(sourceDocId)
          }
        } else if (awaiting.length > 0) {
          // Seeded without a Worker: a fresh pick is self-resolving. The
          // resolve-only job above stays the path for a stale stored query.
          const rows = resolutions.merge(
            sourceDocId,
            build.generation,
            resolutions.seedFreshPick(awaiting),
          )
          engine.setResolutions(sourceDocId, build.generation, rows)
        }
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
    refresh() {
      pending = true
      if (running === null) {
        running = drain().finally(() => { running = null })
      }
      return running
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    state,
    dispose() {
      disposed = true
      listeners.clear()
    },
  }
}

/** A source part the workspace no longer holds. Carries the last name seen. */
class SourceMissing extends Error {
  readonly sourceName: string

  constructor(name: string) {
    super(name === '' ? 'the source part is missing' : `the part '${name}' is missing`)
    this.name = 'SourceMissing'
    this.sourceName = name
  }
}
