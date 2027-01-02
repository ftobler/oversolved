import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { hashRecord } from '@/workspace/contentHash'
import { clearWorkerFileIds, markFilesSent } from '@/kernel/worker/workerFiles'
import type { PartBundle } from '@/kernel/partBundle'

const h = vi.hoisted(() => ({
  buildBundle: vi.fn(),
  render: vi.fn(),
  deriveClosure: vi.fn(),
  registryBytes: vi.fn(),
}))

vi.mock('@/kernel/worker/solverClient', () => ({ buildBundleViaWorker: h.buildBundle }))
vi.mock('@/preview/headlessRender', () => ({ renderHeadlessMeshes: h.render }))
vi.mock('@/persistence/fileRegistry', () => ({
  getFileRegistry: () => ({ getBytes: h.registryBytes }),
}))
vi.mock('@/workspace/deriveSources', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/workspace/deriveSources')>()
  return { ...actual, workspaceDeriveClosure: h.deriveClosure }
})

import { buildPartThumbnail } from '@/preview/buildPartThumbnail'

const PART_TEXT = 'kind: part\nfeatures: []\n'
const PART_WITH_FILES = [
  'kind: part',
  'features:',
  '  - id: is1',
  '    kind: import_step',
  '    file_id: f1',
  '  - id: is2',
  '    kind: import_step',
  '    file_id: f2',
  '',
].join('\n')
const PART_WITH_DERIVE = [
  'kind: part',
  'features:',
  '  - id: d1',
  '    kind: derive_part',
  '    derive_part:',
  '      source: src-1',
  '',
].join('\n')

function meta(id: string, extra: Partial<EntryMeta> = {}): EntryMeta {
  return {
    id,
    path: `documents/${id}.yaml`,
    kind: 'document',
    name: id,
    docKind: 'part',
    contentHash: `ch-${id}`,
    ...extra,
  }
}

const ENTRY = meta('p1', { name: 'Part' })

function record(text = PART_TEXT, extra: Partial<WorkspaceEntry> = {}): WorkspaceEntry {
  return { id: 'p1', kind: 'document', name: 'Part', docKind: 'part', text, ...extra }
}

function fakeSession(overrides: Partial<{
  readEntry: (id: string) => Promise<WorkspaceEntry>
  resolveFile: (id: string) => Promise<Uint8Array | undefined>
}> = {}) {
  const session = {
    workspace: 'ws',
    listEntries: vi.fn(async () => []),
    readEntry: vi.fn(overrides.readEntry ?? (async (id: string) => (
      id === 'p1' ? record() : record(PART_TEXT, { id, name: id })
    ))),
    resolveFile: vi.fn(overrides.resolveFile ?? (async () => undefined)),
    writeEntry: vi.fn(),
    savedRevs: vi.fn(),
    referencesOf: vi.fn(),
    referenceEdges: vi.fn(),
  }
  return session as unknown as WorkspaceSession & typeof session
}

function bundleOf(overrides: Partial<PartBundle> = {}): PartBundle {
  return {
    doc_id: 'p1',
    content_hash: 'bundle-hash',
    schema: 13,
    bodies: [{
      mesh: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
        faceIdsPerTriangle: new Uint32Array([0]),
      },
      edges: [],
    }],
    anchors: {},
    ...overrides,
  }
}

describe('buildPartThumbnail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearWorkerFileIds()
    h.render.mockResolvedValue('data:image/png;base64,SU1H')
    h.buildBundle.mockResolvedValue(bundleOf())
    h.deriveClosure.mockResolvedValue({ sources: [], fileIds: [] })
    h.registryBytes.mockResolvedValue(undefined)
  })

  it('loads the part, builds the bundle with the record hash and resolves file ids tolerantly', async () => {
    const f1 = new Uint8Array([1, 2, 3])
    const session = fakeSession({
      readEntry: async (id) => (
        id === 'p1' ? record(PART_WITH_FILES) : record(PART_TEXT, { id, name: id })
      ),
      resolveFile: async (id) => (id === 'f1' ? f1 : undefined),
    })

    const result = await buildPartThumbnail(session, ENTRY, [ENTRY])

    expect(result).toBe('data:image/png;base64,SU1H')
    expect(session.readEntry).toHaveBeenCalledWith('p1')
    const expectedHash = hashRecord({ kind: 'document', text: PART_WITH_FILES })
    expect(h.buildBundle).toHaveBeenCalledTimes(1)
    const [spec, docId, hash, files, derived] = h.buildBundle.mock.calls[0]
    expect(spec).toMatchObject({ kind: 'part', id: 'p1' })
    expect(docId).toBe('p1')
    expect(hash).toBe(expectedHash)
    expect(hash).not.toBe('ch-p1')
    // f1 resolved, f2 missing and omitted rather than thrown.
    expect(files).toEqual({ f1 })
    expect(derived).toBeUndefined()
    expect(h.buildBundle.mock.calls[0]).toHaveLength(4)
    expect(h.deriveClosure).not.toHaveBeenCalled()

    expect(h.render).toHaveBeenCalledTimes(1)
    const mesh = h.render.mock.calls[0][0][0]
    expect(mesh.vertices).toEqual(bundleOf().bodies[0].mesh.vertices)
    expect(mesh.indices).toEqual(bundleOf().bodies[0].mesh.indices)
    expect(mesh.faceIdsPerTriangle).toEqual(bundleOf().bodies[0].mesh.faceIdsPerTriangle)
  })

  it('falls back to the flat file registry when session.resolveFile has no bytes', async () => {
    const bytes = new Uint8Array([9, 8, 7])
    const session = fakeSession({
      readEntry: async (id) => (
        id === 'p1' ? record(PART_WITH_FILES) : record(PART_TEXT, { id, name: id })
      ),
    })
    h.registryBytes.mockImplementation(async (id: string) => (id === 'f2' ? bytes : undefined))

    await buildPartThumbnail(session, ENTRY, [ENTRY])

    expect(h.registryBytes).toHaveBeenCalledWith('f1')
    expect(h.registryBytes).toHaveBeenCalledWith('f2')
    expect(h.buildBundle.mock.calls[0][3]).toEqual({ f2: bytes })
  })

  it('leaves out file ids the worker already holds', async () => {
    markFilesSent({ f1: new Uint8Array([1]) })
    const session = fakeSession({
      readEntry: async (id) => (
        id === 'p1' ? record(PART_WITH_FILES) : record(PART_TEXT, { id, name: id })
      ),
    })

    await buildPartThumbnail(session, ENTRY, [ENTRY])

    expect(session.resolveFile).not.toHaveBeenCalledWith('f1')
    expect(session.resolveFile).toHaveBeenCalledWith('f2')
  })

  it('resolves a derive closure only when the spec has derive edges', async () => {
    const entries = [ENTRY, meta('src-1', { name: 'Source' })]
    const session = fakeSession({
      readEntry: async (id) => (
        id === 'p1' ? record(PART_WITH_DERIVE) : record(PART_TEXT, { id, name: id })
      ),
      resolveFile: async (id) => (id === 'src-file' ? new Uint8Array([4]) : undefined),
    })
    const sources = [{ docId: 'src-1', name: 'Source', key: 'k', spec: { kind: 'part', features: [] } }]
    h.deriveClosure.mockResolvedValue({ sources, fileIds: ['src-file'] })

    await buildPartThumbnail(session, ENTRY, entries)

    expect(h.deriveClosure).toHaveBeenCalledTimes(1)
    expect(h.deriveClosure.mock.calls[0].slice(0, 4)).toEqual([
      expect.objectContaining({ kind: 'part', id: 'p1' }),
      'p1',
      'Part',
      entries,
    ])
    expect(typeof h.deriveClosure.mock.calls[0][4]).toBe('function')
    expect(h.buildBundle).toHaveBeenCalledTimes(1)
    expect(h.buildBundle.mock.calls[0]).toHaveLength(5)
    expect(h.buildBundle.mock.calls[0][3]).toEqual({ 'src-file': new Uint8Array([4]) })
    expect(h.buildBundle.mock.calls[0][4]).toEqual(sources)
  })

  it('passes a body look through to the renderer', async () => {
    const look = { color: '#123456', roughness: 0.2 }
    h.buildBundle.mockResolvedValue(bundleOf({
      bodies: [{ ...bundleOf().bodies[0], look }],
    }))
    const session = fakeSession()

    await buildPartThumbnail(session, ENTRY, [ENTRY])

    expect(h.render.mock.calls[0][0][0].look).toEqual(look)
  })

  it('returns null on a null bundle, empty bodies, a load failure or a rejected bundle call', async () => {
    const session = fakeSession()

    h.buildBundle.mockResolvedValueOnce(null)
    expect(await buildPartThumbnail(session, ENTRY, [ENTRY])).toBeNull()

    h.buildBundle.mockResolvedValueOnce(bundleOf({ bodies: [] }))
    expect(await buildPartThumbnail(session, ENTRY, [ENTRY])).toBeNull()

    const badSession = fakeSession({
      readEntry: async () => record('kind: part\nfeatures: 42\n'),
    })
    expect(await buildPartThumbnail(badSession, ENTRY, [ENTRY])).toBeNull()

    h.buildBundle.mockRejectedValueOnce(new Error('crash cooldown'))
    expect(await buildPartThumbnail(session, ENTRY, [ENTRY])).toBeNull()

    expect(h.render).not.toHaveBeenCalled()
  })

  it('returns null when the render misses and never throws on a read failure', async () => {
    h.render.mockResolvedValueOnce(null)
    const session = fakeSession()
    expect(await buildPartThumbnail(session, ENTRY, [ENTRY])).toBeNull()

    const rejecting = fakeSession({
      readEntry: async () => { throw new Error('missing entry') },
    })
    expect(await buildPartThumbnail(rejecting, ENTRY, [ENTRY])).toBeNull()
  })
})
