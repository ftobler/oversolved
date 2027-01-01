// @vitest-environment node
//
// A dimension spanning two instances of one assembly: the value follows the
// solved pose, the stored anchors keep their refs and instance paths, and
// deleting an instance turns its already-placed anchor red with the label the
// assembly last showed.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { boxDoc, installProjectionKernel, oc, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import { loadPartDoc } from '@/persistence/docSchema'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { AssemblyDoc, AssemblyFeature, PartDoc } from '@/types/cad'
import { makeTransform } from '@/utils/transform3d'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'

const docWasm = loadDocWasmNode()

const PART_LOADED = loadPartDoc(boxDoc(20, 20, 20))
if (!PART_LOADED.ok) throw new Error(PART_LOADED.error.message)
const PART: PartDoc = PART_LOADED.doc
const STATUS: AssemblySolveStatus = { verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {} }

function instance(id: string, handle: string, tx: number): AssemblyFeature {
  return {
    id,
    kind: 'part_instance',
    instance: {
      handle,
      doc_id: 'part-a',
      doc_rev: 0,
      transform: makeTransform([tx, 0, 0], [0, 0, 0, 1]),
      fixed: true,
    },
  } as AssemblyFeature
}

class AssemblyWorkspace {
  private readonly text = new Map<string, string>()
  private readonly entries = new Map<string, EntryMeta>()
  private assembly: AssemblyDoc

  constructor(assembly: AssemblyDoc) {
    this.assembly = assembly
    this.set('part-a', 'Bracket', 'part', PART as unknown)
    this.set('machine', 'Machine', 'assembly', assembly)
  }

  set(id: string, name: string, docKind: 'part' | 'assembly', doc: unknown): void {
    const text = JSON.stringify(doc)
    this.text.set(id, text)
    this.entries.set(id, {
      id,
      path: `documents/${name}.json`,
      kind: 'document',
      name,
      docKind,
      rev: 1,
      contentHash: sha256Hex(text),
    })
  }

  setAssembly(assembly: AssemblyDoc): void {
    this.assembly = assembly
    this.set('machine', 'Machine', 'assembly', assembly)
  }

  currentAssembly(): AssemblyDoc {
    return this.assembly
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [...this.entries.values()]
  }

  async readEntry(id: string): Promise<WorkspaceEntry> {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`no entry ${id}`)
    return { ...entry, text: this.text.get(id) ?? '' }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

describeReal('assembly instance identity (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('keeps anchors across a pose change and names a deleted instance', async () => {
    const workspace = new AssemblyWorkspace({
      version: 7,
      kind: 'assembly',
      features: [instance('i1', 'a', 0), instance('i2', 'b', 40)],
    })
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const execute = (mutation: unknown): void => {
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(result.message)
    }
    execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'machine', kind: 'assembly' },
      orientation: { named: 'front' }, at: [160, 180],
    })

    let offset = 40
    const solve = async (docId: string, parts: { handle: string; doc_id: string }[]): Promise<CompositeSolvePayload | null> => {
      if (docId !== 'machine') return null
      const transforms: Record<string, ReturnType<typeof makeTransform>> = {}
      const leaves: NonNullable<CompositeSolvePayload['leaves']> = {}
      for (const part of parts) {
        const tx = part.handle === 'b' ? offset : 0
        const transform = makeTransform([tx, 0, 0], [0, 0, 0, 1])
        transforms[part.handle] = transform
        leaves[part.handle] = [{ doc_id: part.doc_id, transform, visible: true }]
      }
      return { transforms, bodies: {}, localAnchors: {}, leaves, status: STATUS }
    }
    const projector = async (job: ProjectionJob) => {
      const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
      const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale, job.source)
      return reply === null ? null : {
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes,
      }
    }
    const host = createProjectionHost({
      engine: session.handle,
      workspace,
      projector,
      assemblySolve: solve,
      partRefsOf: async () => undefined,
      occPinTag: OCC_PIN_TAG,
    })
    await host.refresh()
    expect([...host.state().errors.entries()]).toEqual([])
    expect(host.state().notes.size).toBe(0)

    const select = (predicate: object) => {
      const selection = session.handle.selectAnchors('v1', predicate)
      if (!Array.isArray(selection) || selection.length === 0) throw new Error('no anchor')
      return selection[0]
    }
    const a = select({ source: 'edge', orientation: 'vertical', extreme: 'x_max', instance: 'a' })
    const b = select({ source: 'edge', orientation: 'vertical', extreme: 'x_min', instance: 'b' })
    expect(a.instance).toBe('a')
    expect(b.instance).toBe('b')
    host.seedAnchors('v1', [{ query: a.ref, instance: 'a' }, { query: b.ref, instance: 'b' }])
    execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a, b, text_at: [20, -20],
    })
    const rows = () => session.handle.dimensions()
    expect(rows()[0].status).toBe('ok')
    expect(rows()[0].value).toBeCloseTo(20, 6)
    const stored = () => session.doc().features.find(feature => feature.id === 'd1')
    const before = JSON.stringify(stored())

    // The mate offset moves the second instance: a new assembly content, a new
    // solve pose, the same stored anchors.
    offset = 50
    workspace.setAssembly({
      version: 7,
      kind: 'assembly',
      features: [instance('i1', 'a', 0), instance('i2', 'b', 50)],
    })
    await host.refresh()
    expect(rows()[0].status).toBe('ok')
    expect(rows()[0].value).toBeCloseTo(30, 6)
    expect(JSON.stringify(stored())).toBe(before)

    // Deleting the second instance makes the dimension red, naming the label the
    // assembly last showed for that placement.
    workspace.setAssembly({
      version: 7,
      kind: 'assembly',
      features: [instance('i1', 'a', 0)],
    })
    await host.refresh()
    const lost = rows()[0]
    expect(lost.status).toBe('error')
    expect(lost.message).toContain('Bracket (2)')
    session.dispose()
  }, 240_000)
})
