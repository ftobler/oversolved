// @vitest-environment node
//
// A dimension drawn through the editor's own pick path on both a part-sourced
// and an assembly-sourced base view: the assembly case pins that anchorAt keeps
// each anchor's instance, seedAnchors stores it, and the preview transaction
// resolves the value, including from a cold reopened session.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, openDrawingSession } from '@/drawing/session'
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
import type { Anchor } from '@/types/generated/drawing'
import { saveDrawingYaml } from '@/drawing/persist'

const docWasm = loadDocWasmNode()

const PART_LOADED = loadPartDoc(boxDoc(20, 20, 20))
if (!PART_LOADED.ok) throw new Error(PART_LOADED.error.message)
const PART: PartDoc = PART_LOADED.doc
const OTHER_LOADED = loadPartDoc(boxDoc(10, 10, 10))
if (!OTHER_LOADED.ok) throw new Error(OTHER_LOADED.error.message)
const OTHER: PartDoc = OTHER_LOADED.doc
const STATUS: AssemblySolveStatus = {
  verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
}

function instance(id: string, handle: string, docId: string, tx: number): AssemblyFeature {
  return {
    id,
    kind: 'part_instance',
    instance: {
      handle,
      doc_id: docId,
      doc_rev: 0,
      transform: makeTransform([tx, 0, 0], [0, 0, 0, 1]),
      fixed: true,
    },
  } as AssemblyFeature
}

class Workspace {
  private readonly text = new Map<string, string>()
  private readonly entries = new Map<string, EntryMeta>()

  constructor(docs: Array<{ id: string; name: string; docKind: 'part' | 'assembly'; doc: unknown }>) {
    for (const doc of docs) this.set(doc.id, doc.name, doc.docKind, doc.doc)
  }

  private set(id: string, name: string, docKind: 'part' | 'assembly', doc: unknown): void {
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

function assembly(): AssemblyDoc {
  return {
    version: 7,
    kind: 'assembly',
    features: [instance('i1', 'a', 'part-a', 0), instance('i2', 'b', 'part-b', 40)],
  }
}

function solved(offset: number): (
  docId: string,
  parts: { handle: string; doc_id: string }[],
) => Promise<CompositeSolvePayload | null> {
  return async (docId, parts) => {
    if (docId !== 'machine') return null
    const transforms: Record<string, ReturnType<typeof makeTransform>> = {}
    const leaves: NonNullable<CompositeSolvePayload['leaves']> = {}
    for (const part of parts) {
      const transform = makeTransform([part.handle === 'a' ? offset : 40, 0, 0], [0, 0, 0, 1])
      transforms[part.handle] = transform
      leaves[part.handle] = [{ doc_id: part.doc_id, transform, visible: true }]
    }
    return { transforms, bodies: {}, localAnchors: {}, leaves, status: STATUS }
  }
}

interface PickRow {
  pick: string
  anchor: Anchor
  point: [number, number]
}

function edgePicksWithAnchors(
  session: { handle: { render: (mode: 'interactive') => { svg: string }[]; anchorAt: (pick: string, x: number, y: number) => { anchor: Anchor; point?: [number, number] } | null } },
): PickRow[] {
  const picks = new Set<string>()
  for (const group of session.handle.render('interactive')) {
    for (const part of group.svg.split('data-pick="').slice(1)) {
      const pick = part.split('"')[0] ?? ''
      if (pick.startsWith('e:v1:')) picks.add(pick)
    }
  }
  const rows: PickRow[] = []
  for (const pick of picks) {
    // A click far from the line's ends or midpoint names the whole edge, whose
    // geometry point is the midpoint.
    const answer = session.handle.anchorAt(pick, 0, 0)
    if (answer === null || answer.point === undefined) continue
    rows.push({ pick, anchor: answer.anchor, point: answer.point })
  }
  return rows
}

function leftAndRight(rows: PickRow[]): { left: PickRow; right: PickRow } {
  let left = rows[0]
  let right = rows[0]
  for (const row of rows) {
    if (left === undefined || row.point[0] < left.point[0]) left = row
    if (right === undefined || row.point[0] > right.point[0]) right = row
  }
  if (left === undefined || right === undefined) throw new Error('no edge picks were rendered')
  return { left, right }
}

describeReal('assembly dimension through the editor pick path (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('resolves a dimension between two edges of one assembly instance', async () => {
    const workspace = new Workspace([
      { id: 'part-a', name: 'Bracket', docKind: 'part', doc: PART },
      { id: 'part-b', name: 'Block', docKind: 'part', doc: OTHER },
      { id: 'machine', name: 'Machine', docKind: 'assembly', doc: assembly() },
    ])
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
      assemblySolve: solved(0),
      partRefsOf: async () => undefined,
      occPinTag: OCC_PIN_TAG,
    })
    await host.refresh()
    expect([...host.state().errors.entries()]).toEqual([])
    expect(host.state().missing.size).toBe(0)

    const rows = edgePicksWithAnchors(session)
    const instanceRows = rows.filter(row => row.anchor.instance === 'a')
    expect(instanceRows.length).toBeGreaterThan(1)
    expect(rows.filter(row => row.anchor.instance === 'b').length).toBeGreaterThan(1)
    expect(rows.every(row => row.anchor.instance === 'a' || row.anchor.instance === 'b')).toBe(true)
    const { left, right } = leftAndRight(instanceRows)
    expect(right.point[0] - left.point[0]).toBeCloseTo(20, 6)

    // The editor's exact calls after each click, then one preview transaction.
    host.seedAnchors('v1', [{
      query: left.anchor.ref,
      ...(left.anchor.instance !== undefined && { instance: left.anchor.instance }),
    }])
    host.seedAnchors('v1', [{
      query: right.anchor.ref,
      ...(right.anchor.instance !== undefined && { instance: right.anchor.instance }),
    }])
    const started = session.beginPreview()
    expect(started.ok).toBe(true)
    if (!started.ok || started.id === undefined) throw new Error('no preview')
    const added = session.preview({
      type: 'add_dimension', view: '@v1', kind: 'linear', along: 'view_x',
      a: left.anchor, b: right.anchor, text_at: [20, -20],
    })
    expect(added.ok).toBe(true)
    expect(session.commitPreview(started.id, 'add dimension').ok).toBe(true)

    const before = session.handle.dimensions()
    expect(before).toHaveLength(1)
    expect(before[0]?.status).toBe('ok')
    expect(before[0]?.value).toBeCloseTo(20, 6)
    await host.refresh()
    const after = session.handle.dimensions()
    expect(after).toHaveLength(1)
    expect(after[0]?.status).toBe('ok')
    expect(after[0]?.value).toBeCloseTo(20, 6)

    // A cold reopen has no seeded table: the reload derives from the stored
    // anchors through the Worker's resolve pass.
    const saved = saveDrawingYaml(session.handle)
    const reopened = openDrawingSession(saved, { seed: 7 })
    if (!reopened.ok) throw new Error(reopened.message)
    const host2 = createProjectionHost({
      engine: reopened.session.handle,
      workspace,
      projector,
      assemblySolve: solved(0),
      partRefsOf: async () => undefined,
      occPinTag: OCC_PIN_TAG,
    })
    await host2.refresh()
    const cold = reopened.session.handle.dimensions()
    expect(cold).toHaveLength(1)
    expect(cold[0]?.status).toBe('ok')
    expect(cold[0]?.value).toBeCloseTo(20, 6)
    reopened.session.dispose()
    session.dispose()
  }, 180_000)

  it('resolves the same dimension on a part-sourced view as a control', async () => {
    const workspace = new Workspace([
      { id: 'part-a', name: 'Bracket', docKind: 'part', doc: PART },
    ])
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const execute = (mutation: unknown): void => {
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(result.message)
    }
    execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-a', kind: 'part' },
      orientation: { named: 'front' }, at: [160, 180],
    })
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
      occPinTag: OCC_PIN_TAG,
    })
    await host.refresh()
    expect([...host.state().errors.entries()]).toEqual([])

    const rows = edgePicksWithAnchors(session)
    expect(rows.length).toBeGreaterThan(1)
    expect(rows.every(row => row.anchor.instance === undefined)).toBe(true)
    const { left, right } = leftAndRight(rows)
    expect(right.point[0] - left.point[0]).toBeCloseTo(20, 6)
    host.seedAnchors('v1', [left.anchor.ref, right.anchor.ref])
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) throw new Error('no preview')
    const added = session.preview({
      type: 'add_dimension', view: '@v1', kind: 'linear', along: 'view_x',
      a: left.anchor, b: right.anchor, text_at: [20, -20],
    })
    expect(added.ok).toBe(true)
    expect(session.commitPreview(started.id, 'add dimension').ok).toBe(true)

    const dimensionRows = session.handle.dimensions()
    expect(dimensionRows).toHaveLength(1)
    expect(dimensionRows[0]?.status).toBe('ok')
    expect(dimensionRows[0]?.value).toBeCloseTo(20, 6)
    session.dispose()
  }, 180_000)
})
