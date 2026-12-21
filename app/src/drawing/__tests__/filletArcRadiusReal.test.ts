// @vitest-environment node
//
// The reported fillet case over the real kernel: a filleted box seen from the
// front, the fillet arc picked through the dimension tool's path. The arc arms
// a radius (not a diameter) and the derive writes R3 for the r3 fillet.

import { beforeAll, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { fixtureSpecs, installProjectionKernel, oc, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import { dimensionPickOf, inferDrawingDimension } from '@/drawing/dimensionPlacement'
import type { DrawingAnchorResult } from '@/drawing/engine'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/FilletBlock.yaml',
      kind: 'document',
      name: 'Fillet block',
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(text),
    }
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [this.entry]
  }

  async readEntry(): Promise<WorkspaceEntry> {
    return { ...this.entry, text: this.text }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

function arcPick(session: DrawingSession): DrawingAnchorResult {
  for (const group of session.handle.render('interactive')) {
    for (const part of group.svg.split('data-pick="').slice(1)) {
      const pick = part.split('"')[0] ?? ''
      if (!pick.startsWith('e:v1:')) continue
      const answer = session.handle.anchorAt(pick, 0, 0)
      if (answer?.shape === 'arc') return answer
    }
  }
  throw new Error('no fillet arc pick was rendered')
}

describeReal('fillet arc radius through the dimension tool (real OCC + doc-wasm)', () => {
  let spec: Record<string, unknown>

  beforeAll(async () => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
    spec = (await fixtureSpecs())['fillet-block'].spec
  })

  it('dimensions the fillet arc as a radius and derives R3', async () => {
    const workspace = new MemoryWorkspace(stringifyYaml({ kind: 'part', features: spec.features }))
    const opened = newDrawingSession('iso', { seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const execute = (mutation: unknown): void => {
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(result.message)
    }
    execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [160, 180],
    })
    const projector = async (job: ProjectionJob) => {
      const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
      const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale)
      return reply === null ? null : {
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes,
      }
    }
    const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
    await host.refresh()
    expect(host.state().errors.size).toBe(0)

    const answer = arcPick(session)
    expect(answer.shape).toBe('arc')
    const pick = dimensionPickOf(answer)
    if (pick === null) throw new Error('the arc is not a dimension pick')
    const inferred = inferDrawingDimension([pick], [40, 20], { axonometric: false })
    expect(inferred).toEqual({ status: 'hang', kind: { kind: 'radius' }, a: answer.anchor })
    if (inferred.status !== 'hang') return

    // The tool's exact calls after the first pick and the text placement.
    host.seedAnchors('v1', [answer.anchor.ref])
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) throw new Error('no preview')
    const added = session.preview({
      type: 'add_dimension', view: '@v1', kind: inferred.kind.kind,
      a: answer.anchor, text_at: [40, 20],
    })
    expect(added.ok, JSON.stringify(added)).toBe(true)
    expect(session.commitPreview(started.id, 'add dimension').ok).toBe(true)

    const rows = session.handle.dimensions()
    expect(rows, JSON.stringify(rows)).toHaveLength(1)
    expect(rows[0]?.status, JSON.stringify(rows)).toBe('ok')
    expect(rows[0]?.value).toBeCloseTo(3, 6)
    expect(rows[0]?.text).toBe('R3')
    session.dispose()
  }, 180_000)
})
