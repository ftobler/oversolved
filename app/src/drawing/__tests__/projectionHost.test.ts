// @vitest-environment node
// The derive host: requests to one generation-keyed job per source, cache hits
// that restore both bytes and resolutions, and a stale reply that is dropped.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type {
  DrawingProjectionRequest,
  DrawingResolutionRow,
  DrawingResult,
} from '../engine'
import {
  createProjectionHost,
  type ProjectionCache,
  type ProjectionJob,
  type ProjectionWorkspace,
} from '../projectionHost'
import { resetProjectionCacheConnection, type ProjectionCacheEntry } from '../projectionCache'

const PART_TEXT = 'kind: part\nfeatures: []\n'
const PART_TEXT_2 = 'kind: part\nfeatures: []\n# edited\n'
const FINGERPRINT = 'projection-test-1'
const PIN = 'test-pin'

function request(view: string, anchors: string[] = []): DrawingProjectionRequest {
  return {
    key: `key-${view}`,
    view,
    source: { doc_id: 'part-1', kind: 'part' },
    frame: { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] },
    options: { hidden: true, smooth: true, algo: 'exact' },
    anchors: anchors.map(query => ({ query })),
  }
}

interface ProjectionCall {
  key: string
  generation: string
  bytes: number[]
}

interface ResolutionCall {
  source: string
  generation: string
  rows: DrawingResolutionRow[]
}

class FakeEngine {
  requests: DrawingProjectionRequest[]
  projections: ProjectionCall[] = []
  resolutions: ResolutionCall[] = []

  constructor(requests: DrawingProjectionRequest[]) {
    this.requests = requests
  }

  projectionRequests(): DrawingProjectionRequest[] {
    return this.requests
  }

  setProjection(key: string, generation: string, bytes: Uint8Array): DrawingResult {
    this.projections.push({ key, generation, bytes: [...bytes] })
    return { ok: true, created: [], touched: [] }
  }

  setResolutions(source: string, generation: string, rows: DrawingResolutionRow[]): DrawingResult {
    this.resolutions.push({ source, generation, rows })
    return { ok: true, created: [], touched: [] }
  }
}

class FakeWorkspace implements ProjectionWorkspace {
  entry: EntryMeta
  text = PART_TEXT
  present = true

  constructor() {
    this.entry = {
      id: 'part-1',
      path: 'documents/Bracket.yaml',
      kind: 'document',
      name: 'Bracket',
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(PART_TEXT),
    }
  }

  setText(text: string): void {
    this.text = text
    this.entry = { ...this.entry, contentHash: sha256Hex(text) }
  }

  async listEntries(): Promise<EntryMeta[]> {
    return this.present ? [this.entry] : []
  }

  async readEntry(): Promise<WorkspaceEntry> {
    return { ...this.entry, text: this.text }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

function bytesFor(job: ProjectionJob): Uint8Array[] {
  return job.frames.map((_, index) => Uint8Array.from([job.frames.length, index]))
}

function projector(): ReturnType<typeof vi.fn> {
  return vi.fn(async (job: ProjectionJob) => ({
    projections: bytesFor(job),
    resolutions: job.anchors.map(anchor => ({
      ...(anchor.instance !== undefined && { instance: anchor.instance }),
      query: anchor.query,
      status: 'resolved' as const,
      minted: anchor.query,
    })),
    notes: [],
  }))
}

function freshCache(): void {
  globalThis.indexedDB = new IDBFactory()
  resetProjectionCacheConnection()
}

function memoryCache(): { cache: ProjectionCache; entries: Map<string, ProjectionCacheEntry> } {
  const entries = new Map<string, ProjectionCacheEntry>()
  return {
    entries,
    cache: {
      async get(cacheKey) {
        return entries.get(cacheKey)
      },
      async put(entry) {
        entries.set(entry.cacheKey, entry)
      },
    },
  }
}

describe('projection host', () => {
  beforeEach(freshCache)

  it('batches every view of one source into one job', async () => {
    const engine = new FakeEngine([request('v1'), request('v2')])
    const project = projector()
    const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(project).toHaveBeenCalledTimes(1)
    expect(project.mock.calls[0][0].frames).toHaveLength(2)
    expect(engine.projections.map(call => call.key)).toEqual(['key-v1', 'key-v2'])
  })

  it('sends every view of the source anchors on that one job', async () => {
    const engine = new FakeEngine([request('v1', ['a1', 'shared']), request('v2', ['a2', 'shared'])])
    const project = projector()
    const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    const anchors = project.mock.calls[0][0].anchors.map((anchor: { query: string }) => anchor.query)
    expect(new Set(anchors)).toEqual(new Set(['a1', 'a2', 'shared']))
    expect(anchors.filter((anchor: string) => anchor === 'shared')).toHaveLength(1)
  })

  it('serves a cache hit with no job and restores the stored resolutions', async () => {
    const workspace = new FakeWorkspace()
    const firstEngine = new FakeEngine([request('v1', ['a1']), request('v2', ['a2'])])
    const first = createProjectionHost({ engine: firstEngine, workspace, projector: projector(), fingerprint: FINGERPRINT, occPinTag: PIN })
    await first.refresh()
    expect(firstEngine.projections).toHaveLength(2)

    const secondEngine = new FakeEngine([request('v1', ['a1']), request('v2', ['a2'])])
    const project = projector()
    const second = createProjectionHost({ engine: secondEngine, workspace, projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await second.refresh()
    expect(project).not.toHaveBeenCalled()
    expect(secondEngine.projections).toHaveLength(2)
    const rows = secondEngine.resolutions.flatMap(call => call.rows)
    expect(rows.some(row => row.query === 'a1' && row.minted === 'a1')).toBe(true)
    expect(rows.some(row => row.query === 'a2' && row.minted === 'a2')).toBe(true)
  })

  it('misses the cache when the projection build fingerprint changes', async () => {
    const workspace = new FakeWorkspace()
    const first = createProjectionHost({ engine: new FakeEngine([request('v1')]), workspace, projector: projector(), fingerprint: 'one', occPinTag: PIN })
    await first.refresh()
    const project = projector()
    const second = createProjectionHost({ engine: new FakeEngine([request('v1')]), workspace, projector: project, fingerprint: 'two', occPinTag: PIN })
    await second.refresh()
    expect(project).toHaveBeenCalledTimes(1)
  })

  it('stamps projections and resolutions with the same generation', async () => {
    const engine = new FakeEngine([request('v1')])
    const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: projector(), fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(engine.projections).toHaveLength(1)
    expect(engine.resolutions.length).toBeGreaterThan(0)
    const generation = engine.projections[0].generation
    expect(engine.resolutions.every(call => call.generation === generation)).toBe(true)
  })

  it('replaces a view projection under the same request key when the part content changes', async () => {
    const workspace = new FakeWorkspace()
    const engine = new FakeEngine([request('v1')])
    const project = projector()
    const host = createProjectionHost({ engine, workspace, projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    workspace.setText(PART_TEXT_2)
    await host.refresh()
    expect(project).toHaveBeenCalledTimes(2)
    const keys = engine.projections.map(call => call.key)
    expect(keys).toEqual(['key-v1', 'key-v1'])
    expect(engine.projections[1].generation).not.toBe(engine.projections[0].generation)
  })

  it('drops a reply whose source changed while the job ran', async () => {
    const workspace = new FakeWorkspace()
    const engine = new FakeEngine([request('v1')])
    const project = vi.fn(async (job: ProjectionJob) => {
      workspace.setText(PART_TEXT_2)
      return {
        projections: bytesFor(job),
        resolutions: [],
        notes: [],
      }
    })
    const host = createProjectionHost({ engine, workspace, projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(engine.projections).toHaveLength(0)
    // The next pass sees the new generation and projects it.
    await host.refresh()
    expect(engine.projections).toHaveLength(1)
  })

  it('drops the whole cache-hit batch when the source changes during a cache read', async () => {
    const workspace = new FakeWorkspace()
    const shared = memoryCache()
    const firstEngine = new FakeEngine([request('v1'), request('v2')])
    const first = createProjectionHost({
      engine: firstEngine,
      workspace,
      projector: projector(),
      fingerprint: FINGERPRINT,
      occPinTag: PIN,
      cache: shared.cache,
    })
    await first.refresh()
    const oldGeneration = firstEngine.projections[0].generation
    expect(firstEngine.projections).toHaveLength(2)

    // Edit on the second lookup: an earlier hit has already been read but must
    // still be dropped because the batch is checked only once at the end.
    let gets = 0
    const racingCache: ProjectionCache = {
      async get(cacheKey, options) {
        const entry = await shared.cache.get(cacheKey, options)
        gets++
        if (gets === 2) workspace.setText(PART_TEXT_2)
        return entry
      },
      async put(entry, options) {
        await shared.cache.put(entry, options)
      },
    }
    const secondEngine = new FakeEngine([request('v1'), request('v2')])
    const secondProject = projector()
    const second = createProjectionHost({
      engine: secondEngine,
      workspace,
      projector: secondProject,
      fingerprint: FINGERPRINT,
      occPinTag: PIN,
      cache: racingCache,
    })
    await second.refresh()
    expect(secondProject).toHaveBeenCalledTimes(1)
    expect(secondProject.mock.calls[0][0].generation).not.toBe(oldGeneration)
    expect(secondEngine.projections).toHaveLength(2)
    expect(secondEngine.projections.every(call => call.generation !== oldGeneration)).toBe(true)
    expect(secondEngine.projections.every(call => call.generation === secondProject.mock.calls[0][0].generation)).toBe(true)
  })

  it('runs one more pass when the anchor set changes under the same request key', async () => {
    class AnchorChangingEngine extends FakeEngine {
      calls = 0

      projectionRequests(): DrawingProjectionRequest[] {
        this.calls++
        return this.calls === 1 ? [request('v1', ['a1'])] : [request('v1', ['a1', 'a2'])]
      }
    }
    const engine = new AnchorChangingEngine([request('v1', ['a1'])])
    const project = projector()
    const host = createProjectionHost({
      engine,
      workspace: new FakeWorkspace(),
      projector: project,
      fingerprint: FINGERPRINT,
      occPinTag: PIN,
    })
    await host.refresh()
    expect(project).toHaveBeenCalledTimes(2)
    expect(project.mock.calls[0][0].anchors).toEqual([{ query: 'a1' }])
    expect(project.mock.calls[1][0].frames).toEqual([])
    expect(project.mock.calls[1][0].anchors).toEqual([{ query: 'a2' }])
    const rows = engine.resolutions.flatMap(call => call.rows)
    expect(rows.some(row => row.query === 'a2' && row.minted === 'a2')).toBe(true)
  })

  it('seeds a fresh pick while a cache-hit refresh re-checks its generation', async () => {
    const inner = new FakeWorkspace()
    const shared = memoryCache()
    await createProjectionHost({
      engine: new FakeEngine([request('v1')]),
      workspace: inner,
      projector: projector(),
      fingerprint: FINGERPRINT,
      occPinTag: PIN,
      cache: shared.cache,
    }).refresh()

    // Hold the generation re-check (the second listEntries) until the pick is
    // seeded, so the pick lands in the window the hit batch used to leave
    // `applied` empty.
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let listings = 0
    const gated: ProjectionWorkspace = {
      async listEntries() {
        listings++
        if (listings === 2) await gate
        return inner.listEntries()
      },
      readEntry: () => inner.readEntry(),
      resolveFile: () => inner.resolveFile(),
    }
    const engine = new FakeEngine([request('v1')])
    const host = createProjectionHost({
      engine,
      workspace: gated,
      projector: projector(),
      fingerprint: FINGERPRINT,
      occPinTag: PIN,
      cache: shared.cache,
    })
    const refresh = host.refresh()
    while (listings < 2) await Promise.resolve()
    host.seedAnchors('v1', [{ query: 'seeded' }])
    release()
    await refresh
    const rows = engine.resolutions.flatMap(call => call.rows)
    expect(rows.some(row => row.query === 'seeded' && row.minted === 'seeded')).toBe(true)
  })

  it('turns a failed job into the view error with the kernel message', async () => {
    const engine = new FakeEngine([request('v1')])
    const project = vi.fn(async () => { throw new Error('HLR exploded') })
    const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(host.state().errors.get('v1')).toBe('HLR exploded')
    expect(engine.projections).toHaveLength(0)
  })

  it('applies successful frames and sets the error only for the failed view', async () => {
    const engine = new FakeEngine([request('v1', ['a1']), request('v2', ['a2'])])
    const project = vi.fn(async (job: ProjectionJob) => ({
      projections: [Uint8Array.from([7, 8]), null],
      resolutions: job.anchors.map(anchor => ({
        ...(anchor.instance !== undefined && { instance: anchor.instance }),
        query: anchor.query,
        status: 'resolved' as const,
        minted: anchor.query,
      })),
      notes: [],
      errors: [{ frame: 1, code: 'projection-failed' as const, message: 'view 1: bad frame' }],
    }))
    const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(engine.projections.map(call => call.key)).toEqual(['key-v1'])
    expect(host.state().errors.get('v2')).toBe('view 1: bad frame')
    expect(host.state().errors.has('v1')).toBe(false)
    expect([...host.viewProjections().keys()]).toEqual(['v1'])
    const rows = engine.resolutions.flatMap(call => call.rows)
    expect(rows.some(row => row.query === 'a1' && row.minted === 'a1')).toBe(true)
    expect(rows.some(row => row.query === 'a2' && row.minted === 'a2')).toBe(true)
  })

  it('projects when the projection cache is unavailable', async () => {
    const saved = globalThis.indexedDB
    // @ts-expect-error -- a browser with storage blocked has no usable factory.
    globalThis.indexedDB = undefined
    try {
      const engine = new FakeEngine([request('v1')])
      const project = projector()
      const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
      await host.refresh()
      expect(project).toHaveBeenCalledTimes(1)
      expect(engine.projections).toHaveLength(1)
      expect(host.state().errors.size).toBe(0)
    } finally {
      globalThis.indexedDB = saved
      resetProjectionCacheConnection()
    }
  })

  it('keeps a projection note on a cache hit', async () => {
    const workspace = new FakeWorkspace()
    const note = { frame: 0, code: 'hidden-approximated' as const, message: 'view 0: exact hidden-line removal failed' }
    const firstProject = vi.fn(async (job: ProjectionJob) => ({
      projections: bytesFor(job),
      resolutions: [],
      notes: [note],
    }))
    const first = createProjectionHost({ engine: new FakeEngine([request('v1')]), workspace, projector: firstProject, fingerprint: FINGERPRINT, occPinTag: PIN })
    await first.refresh()
    expect(first.state().notes.get('v1')?.code).toBe('hidden-approximated')

    const secondProject = projector()
    const second = createProjectionHost({ engine: new FakeEngine([request('v1')]), workspace, projector: secondProject, fingerprint: FINGERPRINT, occPinTag: PIN })
    await second.refresh()
    expect(secondProject).not.toHaveBeenCalled()
    expect(second.state().notes.get('v1')).toEqual({
      code: 'hidden-approximated',
      message: note.message,
    })
  })

  it('names a never-seen missing source by its doc id', async () => {
    const workspace = new FakeWorkspace()
    workspace.present = false
    const engine = new FakeEngine([request('v1')])
    const host = createProjectionHost({ engine, workspace, projector: projector(), fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(host.state().missing.get('v1')).toBe('part-1')
  })

  it('keeps the friendly source name once the host has seen it', async () => {
    const workspace = new FakeWorkspace()
    const engine = new FakeEngine([request('v1')])
    const host = createProjectionHost({ engine, workspace, projector: projector(), fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    workspace.present = false
    await host.refresh()
    expect(host.state().missing.get('v1')).toBe('Bracket')
  })

  it('names a missing referenced file instead of echoing its id', async () => {
    const workspace = new FakeWorkspace()
    workspace.setText('kind: part\nfeatures:\n  - id: imp1\n    kind: import_step\n    file_id: file-uuid\n')
    const engine = new FakeEngine([request('v1')])
    const project = projector()
    const host = createProjectionHost({ engine, workspace, projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(project).not.toHaveBeenCalled()
    const message = host.state().errors.get('v1') ?? ''
    expect(message).toContain('a referenced file')
    expect(message).not.toContain('file-uuid')
  })

  it('runs a resolve-only job only when every view is cached', async () => {
    const workspace = new FakeWorkspace()
    const seeded = createProjectionHost({
      engine: new FakeEngine([request('v1', ['a1'])]),
      workspace,
      projector: projector(),
      fingerprint: FINGERPRINT,
      occPinTag: PIN,
    })
    await seeded.refresh()

    // Reopen without the anchor: the cache has the bytes but no answer.
    const engine = new FakeEngine([request('v1', ['stale'])])
    const project = projector()
    const host = createProjectionHost({ engine, workspace, projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(project).toHaveBeenCalledTimes(1)
    expect(project.mock.calls[0][0].frames).toEqual([])
    expect(project.mock.calls[0][0].anchors).toEqual([{ query: 'stale' }])
    expect(host.state().errors.size).toBe(0)
  })

  it('resolves the anchors of a waiting section and does not project it', async () => {
    const engine = new FakeEngine([{ ...request('v2', ['hole']), waiting: true }])
    const project = projector()
    const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
    await host.refresh()
    expect(project).toHaveBeenCalledTimes(1)
    expect(project.mock.calls[0][0].frames).toEqual([])
    expect(project.mock.calls[0][0].anchors).toEqual([{ query: 'hole' }])
    expect(engine.projections).toEqual([])
  })

  it('hands the cuts of a view on, and shows nothing of its uncut helper', async () => {
    const engine = new FakeEngine([
      { ...request('v1'), cuts: [{ depth_origin: [0, 0, 4], normal: [0, 0, 1], boundary: [], uncut: ['b1'] }] },
      { ...request('v2'), key: 'helper', measure_only: true },
    ])
    for (const pass of ['kernel', 'cache']) {
      const project = projector()
      const host = createProjectionHost({ engine, workspace: new FakeWorkspace(), projector: project, fingerprint: FINGERPRINT, occPinTag: PIN })
      engine.projections.length = 0
      await host.refresh()
      expect(project).toHaveBeenCalledTimes(pass === 'kernel' ? 1 : 0)
      if (pass === 'kernel') {
        expect(project.mock.calls[0][0].frames[0].cuts).toEqual([
          { origin: [0, 0, 4], normal: [0, 0, 1], boundary: [], uncut: ['b1'] },
        ])
      }
      expect(engine.projections.map(call => call.key)).toContain('helper')
      expect([...host.viewProjections().keys()]).toEqual(['v1'])
      host.dispose()
    }
  })

  it('keeps a 40-source working set warm across refreshes and rebuilds only an edited source', async () => {
    const entries: EntryMeta[] = Array.from({ length: 40 }, (_, index) => ({
      id: `source-${index}`,
      path: `documents/source-${index}.yaml`,
      kind: 'document',
      name: `Source ${index}`,
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(PART_TEXT),
    }))
    const texts = new Map(entries.map(entry => [entry.id, PART_TEXT]))
    const workspace: ProjectionWorkspace = {
      async listEntries() {
        return entries.map(entry => ({ ...entry }))
      },
      async readEntry(id: string) {
        const entry = entries.find(row => row.id === id)
        if (!entry) throw new Error(`missing ${id}`)
        return { ...entry, text: texts.get(id) ?? '' }
      },
      async resolveFile() {
        return undefined
      },
    }
    const requests: DrawingProjectionRequest[] = entries.map((entry, index) => ({
      key: `key-${index}`,
      view: `view-${index}`,
      source: { doc_id: entry.id, kind: 'part' },
      frame: { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] },
      options: { hidden: true, smooth: true, algo: 'exact' },
      anchors: [],
    }))
    const project = vi.fn(async (job: ProjectionJob) => ({
      projections: job.frames.map(() => Uint8Array.from([1, 2, 3])),
      resolutions: [],
      notes: [],
    }))
    const host = createProjectionHost({
      engine: new FakeEngine(requests),
      workspace,
      projector: project,
      fingerprint: FINGERPRINT,
      occPinTag: PIN,
    })
    await host.refresh()
    expect(project).toHaveBeenCalledTimes(40)
    project.mockClear()
    await host.refresh()
    expect(project).not.toHaveBeenCalled()
    await host.refresh()
    expect(project).not.toHaveBeenCalled()

    const edited = entries[7]
    texts.set(edited.id, PART_TEXT_2)
    edited.contentHash = sha256Hex(PART_TEXT_2)
    project.mockClear()
    await host.refresh()
    expect(project).toHaveBeenCalledTimes(1)
    expect(project.mock.calls[0][0].sourceDocId).toBe(edited.id)
  })
})
