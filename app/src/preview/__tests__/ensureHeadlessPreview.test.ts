import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'

const h = vi.hoisted(() => ({
  get: vi.fn(),
  putIfAbsent: vi.fn(),
  buildPart: vi.fn(),
  buildAssembly: vi.fn(),
  listEntries: vi.fn(),
}))

vi.mock('@/persistence/previewStore', () => ({
  getPreviewStore: () => ({ get: h.get, putIfAbsent: h.putIfAbsent }),
}))
vi.mock('@/preview/buildPartThumbnail', () => ({ buildPartThumbnail: h.buildPart }))
vi.mock('@/preview/buildAssemblyThumbnail', () => ({ buildAssemblyThumbnail: h.buildAssembly }))

import {
  ensureHeadlessPreview,
  ensureHeadlessPreviews,
  bumpHeadlessPreviewGeneration,
  resetHeadlessPreviewQueueForTest,
} from '@/preview/ensureHeadlessPreview'

function meta(id: string, extra: Partial<EntryMeta> = {}): EntryMeta {
  return {
    id,
    path: `documents/${id}.yaml`,
    kind: 'document',
    name: id,
    docKind: 'part',
    ...extra,
  }
}

function makeSession(list: EntryMeta[] = []): WorkspaceSession {
  h.listEntries.mockResolvedValue(list)
  return {
    workspace: 'ws',
    listEntries: h.listEntries,
    savedRevs: vi.fn(),
    readEntry: vi.fn(),
    writeEntry: vi.fn(),
    resolveFile: vi.fn(),
    referencesOf: vi.fn(),
    referenceEdges: vi.fn(),
  } as unknown as WorkspaceSession
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('ensureHeadlessPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetHeadlessPreviewQueueForTest()
    h.get.mockResolvedValue(undefined)
    h.putIfAbsent.mockResolvedValue(undefined)
    h.buildPart.mockResolvedValue('data:image/png;base64,TkVX')
    h.buildAssembly.mockResolvedValue('data:image/png;base64,QVNN')
  })

  it('short-circuits when a preview already exists', async () => {
    h.get.mockResolvedValue('T0xE')
    const session = makeSession()
    const entry = meta('p1')

    await ensureHeadlessPreview('ws', entry, session)

    expect(h.get).toHaveBeenCalledWith('ws', 'p1')
    expect(h.buildPart).not.toHaveBeenCalled()
    expect(h.putIfAbsent).not.toHaveBeenCalled()
  })

  it('short-circuits when reading the preview store throws', async () => {
    h.get.mockRejectedValue(new Error('database blocked'))
    const session = makeSession()

    await ensureHeadlessPreview('ws', meta('p1'), session)

    expect(h.buildPart).not.toHaveBeenCalled()
    expect(h.putIfAbsent).not.toHaveBeenCalled()
  })

  it('builds a missing part preview and writes its base64 payload without the data prefix', async () => {
    const entry = meta('p1')
    const entries = [entry]
    const session = makeSession(entries)

    await ensureHeadlessPreview('ws', entry, session)

    expect(h.buildPart).toHaveBeenCalledWith(session, entry, entries)
    expect(h.putIfAbsent).toHaveBeenCalledWith('ws', 'p1', 'TkVX')
  })

  it('builds a missing assembly preview', async () => {
    const session = makeSession()
    const entry = meta('a1', { docKind: 'assembly', name: 'Assembly' })

    await ensureHeadlessPreview('ws', entry, session)

    expect(h.buildAssembly).toHaveBeenCalledWith(session, entry)
    expect(h.putIfAbsent).toHaveBeenCalledWith('ws', 'a1', 'QVNN')
  })

  it('leaves drawings and files alone', async () => {
    const session = makeSession()

    await ensureHeadlessPreview('ws', meta('d1', { docKind: 'drawing' }), session)
    await ensureHeadlessPreview('ws', meta('f1', { kind: 'file', docKind: undefined }), session)

    expect(h.buildPart).not.toHaveBeenCalled()
    expect(h.buildAssembly).not.toHaveBeenCalled()
    expect(h.putIfAbsent).not.toHaveBeenCalled()
  })

  it('writes nothing and throws nothing when a build misses or fails', async () => {
    const session = makeSession()

    h.buildPart.mockResolvedValueOnce(null)
    await ensureHeadlessPreview('ws', meta('p1'), session)

    h.buildPart.mockRejectedValueOnce(new Error('worker crashed'))
    await expect(ensureHeadlessPreview('ws', meta('p2'), session)).resolves.toBeUndefined()

    h.putIfAbsent.mockRejectedValueOnce(new Error('database blocked'))
    await expect(ensureHeadlessPreview('ws', meta('p3'), session)).resolves.toBeUndefined()

    expect(h.putIfAbsent).toHaveBeenCalledTimes(1)
    expect(h.putIfAbsent).toHaveBeenCalledWith('ws', 'p3', 'TkVX')
  })
})

describe('ensureHeadlessPreviews queue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetHeadlessPreviewQueueForTest()
    h.get.mockResolvedValue(undefined)
    h.putIfAbsent.mockResolvedValue(undefined)
    h.buildPart.mockImplementation(async (_session, entry: EntryMeta) => `data:image/png;base64,${entry.id}`)
    h.buildAssembly.mockImplementation(async (_session, entry: EntryMeta) => `data:image/png;base64,${entry.id}`)
  })

  it('processes entries serially in order', async () => {
    const session = makeSession()
    const started: string[] = []
    const gates: Record<string, () => void> = {}
    h.buildPart.mockImplementation((_session, entry: EntryMeta) => {
      started.push(entry.id)
      return new Promise(resolve => {
        gates[entry.id] = () => resolve(`data:image/png;base64,${entry.id}`)
      })
    })

    const run = ensureHeadlessPreviews('ws', [meta('p1'), meta('p2'), meta('p3')], session)
    await flush()
    expect(started).toEqual(['p1'])
    gates.p1()
    await flush()
    expect(started).toEqual(['p1', 'p2'])
    gates.p2()
    await flush()
    expect(started).toEqual(['p1', 'p2', 'p3'])
    gates.p3()
    await run
    expect(h.putIfAbsent.mock.calls.map(call => call[1])).toEqual(['p1', 'p2', 'p3'])
  })

  it('filters trashed, non-document and out-of-scope entries and dedupes duplicates', async () => {
    const session = makeSession()
    const entries = [
      meta('p1'),
      meta('p1'),
      meta('a1', { docKind: 'assembly' }),
      meta('d1', { docKind: 'drawing' }),
      meta('f1', { kind: 'file', docKind: undefined }),
      meta('p2', { trashed: true }),
    ]

    await ensureHeadlessPreviews('ws', entries, session)

    expect(h.buildPart.mock.calls.map(call => call[1].id)).toEqual(['p1'])
    expect(h.buildAssembly.mock.calls.map(call => call[1].id)).toEqual(['a1'])
    expect(h.putIfAbsent.mock.calls.map(call => call[1])).toEqual(['p1', 'a1'])
  })

  it('skips an entry already in flight when a newer batch arrives', async () => {
    const session = makeSession()
    const started: string[] = []
    const gates: Record<string, () => void> = {}
    h.buildPart.mockImplementation((_session, entry: EntryMeta) => {
      started.push(entry.id)
      return new Promise(resolve => {
        gates[entry.id] = () => resolve(`data:image/png;base64,${entry.id}`)
      })
    })

    const first = ensureHeadlessPreviews('ws', [meta('p1')], session)
    await flush()
    expect(started).toEqual(['p1'])

    const second = ensureHeadlessPreviews('ws', [meta('p1'), meta('p2')], session)
    gates.p1()
    await flush()
    expect(started).toEqual(['p1', 'p2'])
    gates.p2()
    await Promise.all([first, second])
    expect(h.buildPart.mock.calls.filter(call => call[1].id === 'p1')).toHaveLength(1)
    expect(h.putIfAbsent.mock.calls.map(call => call[1])).toEqual(['p1', 'p2'])
  })

  it('stops older queued entries when a newer batch starts but lets the in-flight one finish', async () => {
    const session = makeSession()
    const started: string[] = []
    const gates: Record<string, () => void> = {}
    h.buildPart.mockImplementation((_session, entry: EntryMeta) => {
      started.push(entry.id)
      return new Promise(resolve => {
        gates[entry.id] = () => resolve(`data:image/png;base64,${entry.id}`)
      })
    })

    const older = ensureHeadlessPreviews('ws', [meta('p1'), meta('p2')], session)
    await flush()
    expect(started).toEqual(['p1'])

    const newer = ensureHeadlessPreviews('ws', [meta('p3')], session)
    gates.p1()
    await flush()
    expect(started).toEqual(['p1', 'p3'])
    expect(gates.p2).toBeUndefined()
    gates.p3()
    await Promise.all([older, newer])
    expect(h.putIfAbsent.mock.calls.map(call => call[1])).toEqual(['p1', 'p3'])
  })

  it('checks the generation at dequeue when the queue is cancelled', async () => {
    const session = makeSession()
    const started: string[] = []
    const gates: Record<string, () => void> = {}
    h.buildPart.mockImplementation((_session, entry: EntryMeta) => {
      started.push(entry.id)
      return new Promise(resolve => {
        gates[entry.id] = () => resolve(`data:image/png;base64,${entry.id}`)
      })
    })

    const run = ensureHeadlessPreviews('ws', [meta('p1'), meta('p2')], session)
    await flush()
    bumpHeadlessPreviewGeneration('ws')
    gates.p1()
    await run
    expect(started).toEqual(['p1'])
    expect(h.buildPart).toHaveBeenCalledTimes(1)
  })

  it('runs a different workspace without waiting behind a gated one', async () => {
    const session = makeSession()
    let releaseA!: () => void
    h.buildPart.mockImplementation((_session, entry: EntryMeta) => {
      if (entry.id === 'a1') {
        return new Promise(resolve => {
          releaseA = () => resolve('data:image/png;base64,QQ==')
        })
      }
      return Promise.resolve(`data:image/png;base64,${entry.id}`)
    })

    const a = ensureHeadlessPreviews('ws-a', [meta('a1')], session)
    const b = ensureHeadlessPreviews('ws-b', [meta('b1')], session)
    await b
    expect(h.putIfAbsent).toHaveBeenCalledWith('ws-b', 'b1', 'b1')
    releaseA()
    await a
  })
})
