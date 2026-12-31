// @vitest-environment node
//
// A 0.5 mm groove enlarged ten times, in a plain view and in a section, against
// the real kernel: the dimension in the detail reads the groove's true width.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, type DrawingSession } from '../session'
import { createProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import {
  extrude,
  installProjectionKernel,
  oc,
  rectSketch,
  solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import type { Anchor } from '@/types/generated/drawing'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()

const FRONT = '@builtin_plane_front'
const WIDTH = 0.5
const DEPTH = 2
const SCALE = 10
// The left wall of the groove, across the whole height of the plate.
const GROOVE_X = 25

function workspaceWith(spec: Record<string, unknown>) {
  const loaded = loadPartDoc(spec)
  if (!loaded.ok) throw new Error(loaded.error.message)
  const text = JSON.stringify(loaded.doc)
  const row: EntryMeta & { text: string } = {
    id: 'plate', path: 'documents/Plate.json', kind: 'document', name: 'Plate', docKind: 'part',
    rev: 1, contentHash: sha256Hex(text), text,
  }
  return {
    listEntries: async (): Promise<EntryMeta[]> => [row],
    readEntry: async (): Promise<WorkspaceEntry> => row,
    resolveFile: async () => undefined,
  }
}

const projector = async (job: ProjectionJob) => {
  const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale, job.source)
  return reply === null ? null : {
    projections: reply.projections,
    resolutions: reply.resolutions,
    notes: reply.notes,
  }
}

function run(session: DrawingSession, mutation: unknown): string {
  const result = session.execute(mutation)
  if (!result.ok) throw new Error(result.message)
  return result.createdIds[0]
}

/** The anchor of the line of `view` that passes through a sheet point. */
function lineAt(session: DrawingSession, view: string, sheet: [number, number]): Anchor | null {
  const picks = new Set<string>()
  for (const group of session.handle.render('interactive')) {
    if (group.key !== `view:${view}`) continue
    for (const match of group.svg.matchAll(/data-pick="([^"]+)"/g)) picks.add(match[1])
  }
  for (const pick of picks) {
    const answer = session.handle.anchorAt(pick, sheet[0], sheet[1])
    if (answer?.point === undefined) continue
    if (Math.hypot(answer.point[0] - sheet[0], answer.point[1] - sheet[1]) < 1e-6) return answer.anchor
  }
  return null
}

describeReal('a detail of a small groove (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('reads the true width at 10:1 in a plain view and in a section', async () => {
    const workspace = workspaceWith({
      features: [
        rectSketch('sk1', 40, 30, FRONT),
        extrude('sk1', 'ex1', 10),
        rectSketch('sk2', WIDTH, 30, FRONT, { offsetX: GROOVE_X }),
        extrude('sk2', 'cut1', DEPTH, 'cut'),
      ],
    })
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const { session } = opened
    // The groove is sunk into the sketch plane, so it is seen from the back,
    // where the part's x runs to the left.
    run(session, {
      type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'plate', kind: 'part' },
      orientation: { named: 'back' }, at: [100, 200],
    })
    run(session, {
      type: 'add_section_view', id: 'v2', parent: '@v1',
      line: { type: 'at', orientation: 'horizontal', position: 0 }, from: 'below', offset: 80,
    })
    const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
    await host.refresh()
    expect([...host.state().errors.entries()]).toEqual([])
    const requested = session.handle.projectionRequests().map(row => row.key)

    // Where the middle of the groove is on the sheet: both walls are there.
    const grooveIn = (view: string, heights: number[]): [number, number] => {
      const [ox, oy] = session.handle.viewOrigin(view)!
      const x = ox - GROOVE_X - WIDTH / 2
      const height = heights.find(y => [-1, 1].every(
        side => lineAt(session, view, [x + (side * WIDTH) / 2, oy + y]) !== null,
      ))
      if (height === undefined) throw new Error(`no groove in ${view}`)
      return [x, oy + height]
    }
    const places = [
      ['v1', grooveIn('v1', [15]), [300, 220]],
      // The cut shows the groove's depth to one side of the sketch plane.
      ['v2', grooveIn('v2', [DEPTH / 2, -DEPTH / 2]), [300, 90]],
    ] as const

    const dimensions = places.map(([parent, middle, at]) => {
      const spot = session.handle.detailSpotAt(parent, middle[0], middle[1])!
      const detail = run(session, {
        type: 'add_detail_view', parent: `@${parent}`, center: spot.center,
        radius: 1.5 / spot.mm_per_unit, scale: [SCALE, 1], sheet: '@s1', at,
      })
      const [a, b] = [-1, 1].map(side => lineAt(session, detail, [at[0] + (side * WIDTH * SCALE) / 2, at[1]]))
      expect([a, b]).not.toContain(null)
      return run(session, {
        type: 'add_dimension', view: `@${detail}`, kind: 'linear', along: 'view_x', a, b, text_at: [0, 5],
      })
    })
    // An enlarged picture is the parent's own, so it costs no projection.
    expect(session.handle.projectionRequests().map(row => row.key)).toEqual(requested)
    await host.refresh()
    for (const id of dimensions) {
      const row = session.handle.dimensions().find(candidate => candidate.id === id)
      expect(row?.status, row?.message).toBe('ok')
      expect(row?.value).toBeCloseTo(WIDTH, 6)
    }
    session.dispose()
  }, 300_000)
})
