// @vitest-environment node
//
// The reported case: a diameter on a hole rim in an assembly drawing whose
// mate-solved pose is a tiny angle off face on. The rim looks face on, the
// tool arms a diameter, and the derive must measure it.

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
import { plateWithHole, installProjectionKernel, oc, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import { loadPartDoc } from '@/persistence/docSchema'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { AssemblyDoc, AssemblyFeature, PartDoc } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'
import type { DrawingAnchorResult } from '@/drawing/engine'
import { makeTransform, quatFromAxisAngle, quatMultiply } from '@/utils/transform3d'

const docWasm = loadDocWasmNode()

const PLATE_LOADED = loadPartDoc(plateWithHole(10))
if (!PLATE_LOADED.ok) throw new Error(PLATE_LOADED.error.message)
const PLATE: PartDoc = PLATE_LOADED.doc

const POSE_TILT_RAD = 1e-8
// A mate-solved pose: twisted a little about its hole axis and tilted a
// hair off the front view's normal, like a solved assembly placement.
const POSE = makeTransform(
  [10, -5, 0],
  quatMultiply(
    quatFromAxisAngle([0, 0, 1], 0.7),
    quatFromAxisAngle([1, 0, 0], POSE_TILT_RAD),
  ),
)

const STATUS: AssemblySolveStatus = {
  verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
}

function assembly(): AssemblyDoc {
  const feature = {
    id: 'i1',
    kind: 'part_instance',
    instance: {
      handle: 'a',
      doc_id: 'part-a',
      doc_rev: 0,
      transform: POSE,
      fixed: true,
    },
  } as AssemblyFeature
  return { version: 7, kind: 'assembly', features: [feature] }
}

function solved(): (
  docId: string,
  parts: { handle: string; doc_id: string }[],
) => Promise<CompositeSolvePayload | null> {
  return async (docId, parts) => {
    if (docId !== 'machine') return null
    const transforms: Record<string, ReturnType<typeof makeTransform>> = {}
    const leaves: NonNullable<CompositeSolvePayload['leaves']> = {}
    for (const part of parts) {
      transforms[part.handle] = POSE
      leaves[part.handle] = [{ doc_id: part.doc_id, transform: POSE, visible: true }]
    }
    return { transforms, bodies: {}, localAnchors: {}, leaves, status: STATUS }
  }
}

class Workspace {
  private readonly text = new Map<string, string>()
  private readonly entries = new Map<string, EntryMeta>()

  constructor(docs: Array<{ id: string; name: string; docKind: 'part' | 'assembly'; doc: unknown }>) {
    for (const doc of docs) {
      const text = JSON.stringify(doc.doc)
      this.text.set(doc.id, text)
      this.entries.set(doc.id, {
        id: doc.id,
        path: `documents/${doc.name}.json`,
        kind: 'document',
        name: doc.name,
        docKind: doc.docKind,
        rev: 1,
        contentHash: sha256Hex(text),
      })
    }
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

describeReal('assembly diameter on a nearly face-on rim (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('measures the hole diameter when the rim is 1e-8 rad off the view normal', async () => {
    const workspace = new Workspace([
      { id: 'part-a', name: 'Plate', docKind: 'part', doc: PLATE },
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
      assemblySolve: solved(),
      partRefsOf: async () => undefined,
      occPinTag: OCC_PIN_TAG,
    })
    await host.refresh()
    expect([...host.state().errors.entries()]).toEqual([])
    expect(host.state().missing.size).toBe(0)

    let circlePick = ''
    let circle: DrawingAnchorResult | null = null
    for (const group of session.handle.render('interactive')) {
      for (const part of group.svg.split('data-pick="').slice(1)) {
        const pick = part.split('"')[0] ?? ''
        if (!pick.startsWith('e:v1:') || circle !== null) continue
        const answer = session.handle.anchorAt(pick, 0, 0)
        if (answer?.shape === 'circle' && answer.anchor.instance === 'a') {
          circlePick = pick
          circle = answer
        }
      }
    }
    expect(circlePick).not.toBe('')
    expect(circle).not.toBeNull()
    if (circle === null) return
    host.seedAnchors('v1', [{
      query: circle.anchor.ref,
      ...(circle.anchor.instance !== undefined && { instance: circle.anchor.instance }),
    }])

    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) throw new Error('no preview')
    const added = session.preview({
      type: 'add_dimension', view: '@v1', kind: 'diameter',
      a: circle.anchor, text_at: [50, 20],
    })
    expect(added.ok, JSON.stringify(added)).toBe(true)
    const committed = session.commitPreview(started.id, 'add dimension')
    expect(committed.ok, JSON.stringify(committed)).toBe(true)

    const rows = session.handle.dimensions()
    expect(rows, JSON.stringify(rows)).toHaveLength(1)
    expect(rows[0]?.status, JSON.stringify(rows)).toBe('ok')
    expect(rows[0]?.value).toBeCloseTo(8, 6)
    session.dispose()
  }, 180_000)
})
