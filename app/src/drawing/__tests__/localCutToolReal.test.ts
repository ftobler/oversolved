// @vitest-environment node
//
// The Local Cut tool's own engine calls against the real kernel: the engine
// answers a view's thickness, and a typed cut depth stays the same distance
// behind the front when the part grows towards the viewer.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, type DrawingSession } from '../session'
import { createProjectionHost, type ProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { decodeDvp, type DvpProjection } from '@/kernel/drawing/dvpCodec'
import { installProjectionKernel, oc, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()

const VIEW_AT: [number, number] = [140, 180]

function block(thickness: number): Record<string, unknown> {
  return {
    features: [
      {
        id: 'sk1', kind: 'sketch', label: 'Rectangle', plane: '@builtin_plane_front',
        entities: [
          { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
          { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
        ],
        initial: {
          bottom: [0, 0, 40, 0], right: [40, 0, 40, 30],
          top: [40, 30, 0, 30], left: [0, 30, 0, 0],
        },
        constraints: [
          { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
          { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
          { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
          { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
          { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
          { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
          { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
          { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
          { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: 40 },
          { id: 'c10', kind: 'length', target: { entity: 'left' }, value: 30 },
        ],
      },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: thickness, direction: 'normal', operation: 'new' } },
    ],
  }
}

class Workspace {
  private row!: EntryMeta & { text: string }

  set(spec: Record<string, unknown>): void {
    const loaded = loadPartDoc(spec)
    if (!loaded.ok) throw new Error(loaded.error.message)
    const text = JSON.stringify(loaded.doc)
    this.row = {
      id: 'block', path: 'documents/Block.json', kind: 'document', name: 'Block', docKind: 'part', rev: 1,
      contentHash: sha256Hex(text), text,
    }
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [this.row]
  }

  async readEntry(): Promise<WorkspaceEntry> {
    return this.row
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

function run(session: DrawingSession, mutation: unknown): void {
  const result = session.execute(mutation)
  if (!result.ok) throw new Error(result.message)
}

describeReal('the local cut tool (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('answers the thickness, cuts half way and keeps the depth behind the front', async () => {
    const workspace = new Workspace()
    workspace.set(block(20))
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const { session } = opened
    run(session, {
      type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'block', kind: 'part' },
      orientation: { named: 'front' }, at: VIEW_AT,
    })
    const jobs: ProjectionJob[] = []
    const host: ProjectionHost = createProjectionHost({
      engine: session.handle, workspace, occPinTag: OCC_PIN_TAG,
      projector: async job => {
        jobs.push(job)
        const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale, job.source)
        return reply === null ? null : reply
      },
    })
    const refresh = async (): Promise<DvpProjection> => {
      jobs.length = 0
      await host.refresh()
      expect([...host.state().errors.entries()]).toEqual([])
      return decodeDvp(host.viewProjections().get('v1')!)
    }
    const depthsAsked = () => jobs
      .flatMap(job => job.frames)
      .flatMap(frame => frame.cuts ?? [])
      .map(cut => cut.origin[2])

    const whole = await refresh()
    expect(whole.depthNear).toBe(20)
    expect(whole.depthFar).toBe(0)
    expect(session.handle.localCutThickness('v1')).toBe(20)
    expect(session.handle.localCutUnitScale('v1')).toBe(1)

    const [ox, oy] = session.handle.viewOrigin('v1')!
    const drawn = session.handle.localCutBorder('v1', [
      [ox + 10, oy + 5], [ox + 30, oy + 5], [ox + 30, oy + 25], [ox + 10, oy + 25],
    ])!
    expect(drawn.problem).toBeUndefined()
    const half = session.handle.localCutThickness('v1')! / 2
    run(session, { type: 'add_local_cut', id: 'c1', view: '@v1', boundary: drawn.boundary, depth: half })

    const cut = await refresh()
    expect(cut.regions).toHaveLength(1)
    expect(depthsAsked()).toEqual([expect.closeTo(10, 6)])

    workspace.set(block(25))
    const moved = await refresh()
    expect(moved.depthNear).toBe(25)
    expect(moved.regions).toHaveLength(1)
    expect(depthsAsked().at(-1)).toBeCloseTo(15, 6)
    expect(session.handle.derive().every(row => row.status === 'ok')).toBe(true)
    await refresh()
    expect(jobs).toEqual([])

    // What shows and is noted is the cut view, never the uncut helper.
    expect(host.viewProjections().size).toBe(1)
    session.dispose()
  }, 300_000)
})
