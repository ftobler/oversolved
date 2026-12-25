// @vitest-environment node
//
// The Local Cut tool's own engine calls against the real kernel: a block is cut
// open to the middle of a bore that only shows as hidden lines, and the cut
// follows the bore when it moves, without asking the kernel over and over.

import { beforeAll, describe, expect, it } from 'vitest'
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
import {
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  rectSketch,
  solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import type { CutDepth } from '@/types/generated/drawing'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const VIEW_AT: [number, number] = [140, 180]
const BORE_X = 20
const BORE_TOP = 20

/** A 40 x 30 x 20 block with a blind bore of 8 mm along y, its axis `height`
 *  above the back, which the front view only shows as hidden lines. */
function block(height: number): Record<string, unknown> {
  const sketch = circleSketch('sk2', BORE_X, -height, 8, '@builtin_plane_top')
  return {
    features: [
      rectSketch('sk1', 40, 30),
      extrude('sk1', 'ex1', 20),
      {
        ...sketch,
        constraints: [
          ...(sketch.constraints as unknown[]),
          { id: 'at', kind: 'fixed', target: { entity: 'c1', point: 'center' } },
        ],
      },
      {
        id: 'ex2', kind: 'extrude',
        extrude: { sketch: '$sk2', distance: BORE_TOP, direction: 'normal', operation: 'cut', target: '@body_ex1' },
      },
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

/** The depth a click on a hidden side of the bore names. */
function clickBore(session: DrawingSession): CutDepth {
  const [ox, oy] = session.handle.viewOrigin('v1')!
  const at: [number, number] = [ox + BORE_X + 4, oy + 10]
  const svg = session.handle.render('interactive').map(group => group.svg).join('')
  for (const [, pick] of svg.matchAll(/data-pick="(o:[^"]+)"/g)) {
    const depth = session.handle.localCutDepth('v1', pick, at[0], at[1])
    if (depth !== null && depth.type !== 'none') return depth
  }
  throw new Error('no side of the bore can be clicked')
}

describeReal('the local cut tool (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('cuts to the middle of a hidden bore and follows it, one cut per change', async () => {
    const workspace = new Workspace()
    workspace.set(block(10))
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const { session } = opened
    run(session, {
      type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'block', kind: 'part' },
      orientation: { named: 'front' }, at: VIEW_AT,
    })
    run(session, { type: 'set_view_field', target: '@v1', field: 'hidden_lines', value: false })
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
    const depthsAsked = () => jobs.flatMap(job => job.frames).flatMap(frame => frame.cuts ?? []).map(cut => cut.origin[2])

    expect((await refresh()).regions ?? []).toEqual([])
    // This view leaves hidden lines out, so they are shown for the click.
    expect(() => clickBore(session)).toThrow('no side')
    session.handle.revealHidden('v1')
    const depth = clickBore(session)
    session.handle.revealHidden(null)
    expect(depth).toMatchObject({ type: 'through', anchor: { role: 'axis' } })

    const [ox, oy] = session.handle.viewOrigin('v1')!
    const drawn = session.handle.localCutBorder('v1', { rect: [[ox + 10, oy + 5], [ox + 30, oy + 25]] })!
    expect(drawn.problem).toBeUndefined()
    if (depth.type === 'through') host.seedAnchors('v1', [{ query: depth.anchor.ref }])
    run(session, { type: 'add_local_cut', id: 'c1', view: '@v1', boundary: drawn.boundary, depth })

    const cut = await refresh()
    // The hatched material goes round the bore, which is open to its middle.
    expect(cut.regions).toHaveLength(1)
    expect(depthsAsked()).toEqual([expect.closeTo(10, 6)])

    workspace.set(block(13))
    const moved = await refresh()
    expect(moved.regions).toHaveLength(1)
    expect(depthsAsked().at(-1)).toBeCloseTo(13, 6)
    // The new depth is read off the uncut view once; no request keeps coming.
    expect(jobs.length).toBeLessThanOrEqual(3)
    expect(session.handle.derive().every(row => row.status === 'ok')).toBe(true)
    await refresh()
    expect(jobs).toEqual([])

    // What shows and is noted is the cut view, never the uncut helper.
    expect(host.viewProjections().size).toBe(1)
    session.dispose()
  }, 300_000)
})
