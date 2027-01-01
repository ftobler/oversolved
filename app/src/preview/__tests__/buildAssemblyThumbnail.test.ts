import { describe, it, expect, beforeEach, vi } from 'vitest'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import type { EdgeCurve } from '@/kernel/partBundle'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import type { MeshPayload } from '@/kernel/solveAssembly'

const h = vi.hoisted(() => ({
  solve: vi.fn(),
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
  assemblySolveInputs: vi.fn(),
  render: vi.fn(),
  buildBundle: vi.fn(),
  readEntry: vi.fn(),
  listEntries: vi.fn(),
  resolveFile: vi.fn(),
}))

vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: h.solve,
  setRelayHandlers: h.setRelayHandlers,
  clearRelayHandlers: h.clearRelayHandlers,
}))
vi.mock('@/utils/assemblySolveInputs', () => ({ assemblySolveInputs: h.assemblySolveInputs }))
vi.mock('@/preview/headlessRender', () => ({ renderHeadlessBodies: h.render }))
vi.mock('@/kernel/worker/solverClient', () => ({ buildBundleViaWorker: h.buildBundle }))

import { buildAssemblyThumbnail } from '@/preview/buildAssemblyThumbnail'
import {
  bumpHeadlessPreviewGeneration,
  resetHeadlessPreviewQueueForTest,
} from '@/preview/ensureHeadlessPreview'
import type { AssemblySolveOkResponse } from '@/kernel/worker/solverProtocol'

const ENTRY: EntryMeta = {
  id: 'a1',
  path: 'documents/Assembly.yaml',
  kind: 'document',
  name: 'Assembly',
  docKind: 'assembly',
  contentHash: 'asm-hash',
}

function assemblyText(instances: Array<{ handle: string; docId: string; visible?: boolean }>): string {
  const lines = ['kind: assembly', 'features:']
  instances.forEach((inst, index) => {
    lines.push(
      `  - id: f${index}`,
      '    kind: part_instance',
      '    instance:',
      `      handle: ${inst.handle}`,
      `      doc_id: ${inst.docId}`,
      '      doc_rev: 0',
      '      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
    )
    if (inst.visible !== undefined) lines.push(`      visible: ${inst.visible}`)
  })
  lines.push('')
  return lines.join('\n')
}

const TWO_INSTANCES = assemblyText([
  { handle: 'p1', docId: 'doc-p1', visible: true },
  { handle: 'p2', docId: 'doc-p2', visible: false },
])

function assemblyRecord(text = TWO_INSTANCES): WorkspaceEntry {
  return { id: 'a1', kind: 'document', name: 'Assembly', docKind: 'assembly', text }
}

function partRecord(id = 'doc-p1'): WorkspaceEntry {
  return { id, kind: 'document', name: id, docKind: 'part', text: 'kind: part\nfeatures: []\n' }
}

function makeSession(): WorkspaceSession {
  return {
    workspace: 'ws',
    listEntries: h.listEntries,
    readEntry: h.readEntry,
    resolveFile: h.resolveFile,
    savedRevs: vi.fn(),
    writeEntry: vi.fn(),
    referencesOf: vi.fn(),
    referenceEdges: vi.fn(),
  } as unknown as WorkspaceSession
}

function mesh(handle: string): MeshPayload {
  const edge: EdgeCurve = {
    id: `${handle}-edge`,
    kind: 'line',
    point: [0, 0, 0],
    endpoints: [[0, 0, 0], [1, 0, 0]],
  }
  return {
    vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    faceIdsPerTriangle: new Uint32Array([0]),
    edges: [edge],
    hiddenEdges: [0],
    look: { color: handle === 'p1' ? '#112233' : '#445566' },
  }
}

function solveResponse(overrides: Partial<AssemblySolveOkResponse['payload']> = {}): AssemblySolveOkResponse {
  return {
    id: 1,
    kind: 'solveAssembly',
    ok: true,
    payload: {
      transforms: {},
      bodies: { p1: [mesh('p1')], p2: [mesh('p2')] },
      localAnchors: {},
      anchorDescriptors: {},
      status: {
        verdict: 'fully_constrained',
        residualNorm: 0,
        rank: 0,
        dof: 0,
        iters: 1,
        mates: {},
        parts: {},
      },
      ...overrides,
    },
  }
}

describe('buildAssemblyThumbnail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetHeadlessPreviewQueueForTest()
    h.render.mockResolvedValue('data:image/png;base64,QVNN')
    h.solve.mockResolvedValue(solveResponse())
    h.assemblySolveInputs.mockResolvedValue({
      parts: [
        { handle: 'p1', doc_id: 'doc-p1', transform: IDENTITY_TRANSFORM, visible: true },
        { handle: 'p2', doc_id: 'doc-p2', transform: IDENTITY_TRANSFORM, visible: false },
      ],
      hashes: { 'doc-p1': 'h1' },
      mates: [],
      docIds: ['doc-p1'],
    })
    h.readEntry.mockImplementation(async (id: string) => (
      id === 'a1' ? assemblyRecord() : partRecord(id)
    ))
    h.listEntries.mockResolvedValue([])
    h.resolveFile.mockResolvedValue(undefined)
    h.buildBundle.mockResolvedValue(null)
  })

  it('registers relay handlers before the solve and clears them after, before rendering', async () => {
    const events: string[] = []
    h.setRelayHandlers.mockImplementation(() => { events.push('register') })
    const inputs = {
      parts: [
        { handle: 'p1', doc_id: 'doc-p1', transform: IDENTITY_TRANSFORM },
      ],
      hashes: {},
      mates: [],
      docIds: [],
    }
    h.assemblySolveInputs.mockImplementation(async () => {
      events.push('inputs')
      return inputs
    })
    h.solve.mockImplementation(async () => {
      events.push('solve')
      return solveResponse()
    })
    h.clearRelayHandlers.mockImplementation(() => { events.push('clear') })
    h.render.mockImplementation(async () => {
      events.push('render')
      return 'data:image/png;base64,QVNN'
    })

    const result = await buildAssemblyThumbnail(makeSession(), ENTRY)

    expect(result).toBe('data:image/png;base64,QVNN')
    expect(events).toEqual(['register', 'inputs', 'solve', 'clear', 'render'])
  })

  it('clears relay handlers in a finally when the solve throws', async () => {
    h.solve.mockRejectedValueOnce(new Error('worker crashed'))

    await expect(buildAssemblyThumbnail(makeSession(), ENTRY)).resolves.toBeNull()

    expect(h.setRelayHandlers).toHaveBeenCalledTimes(1)
    expect(h.clearRelayHandlers).toHaveBeenCalledTimes(1)
    expect(h.render).not.toHaveBeenCalled()
  })

  it('does not register relay handlers when the generation changed before registration', async () => {
    h.readEntry.mockImplementationOnce(async () => {
      bumpHeadlessPreviewGeneration('ws')
      return assemblyRecord()
    })

    const result = await buildAssemblyThumbnail(makeSession(), ENTRY)

    expect(result).toBeNull()
    expect(h.setRelayHandlers).not.toHaveBeenCalled()
    expect(h.solve).not.toHaveBeenCalled()
    expect(h.render).not.toHaveBeenCalled()
  })

  it('renders only the bodies of visible instances, flattened from the solved payload', async () => {
    const result = await buildAssemblyThumbnail(makeSession(), ENTRY)

    expect(result).toBe('data:image/png;base64,QVNN')
    expect(h.render).toHaveBeenCalledTimes(1)
    const bodies = h.render.mock.calls[0][0]
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      vertices: mesh('p1').vertices,
      indices: mesh('p1').indices,
      faceIdsPerTriangle: mesh('p1').faceIdsPerTriangle,
      edges: mesh('p1').edges,
      hiddenEdges: [0],
      look: { color: '#112233' },
    })
  })

  it('returns null without rendering on a null response or a failed solve status', async () => {
    h.solve.mockResolvedValueOnce(null)
    expect(await buildAssemblyThumbnail(makeSession(), ENTRY)).toBeNull()

    const failed = solveResponse()
    failed.payload.status = { ...failed.payload.status!, verdict: 'failed', error: 'boom' }
    h.solve.mockResolvedValueOnce(failed)
    expect(await buildAssemblyThumbnail(makeSession(), ENTRY)).toBeNull()

    const unavailable = solveResponse()
    unavailable.payload.status = { ...unavailable.payload.status!, verdict: 'unavailable' }
    h.solve.mockResolvedValueOnce(unavailable)
    expect(await buildAssemblyThumbnail(makeSession(), ENTRY)).toBeNull()

    expect(h.render).not.toHaveBeenCalled()
    expect(h.clearRelayHandlers).toHaveBeenCalledTimes(3)
  })

  it('wires the relay handlers through the session', async () => {
    await buildAssemblyThumbnail(makeSession(), ENTRY)
    const handlers = h.setRelayHandlers.mock.calls[0][0]

    const doc = await handlers.partDocContent('doc-p1')
    expect(doc).toMatchObject({ kind: 'part' })

    await handlers.buildBundle('doc-p1', 'hash-1', { kind: 'part', features: [] })
    expect(h.buildBundle).toHaveBeenCalledWith(
      { kind: 'part', features: [], id: 'doc-p1' }, 'doc-p1', 'hash-1', undefined,
    )
  })
})
