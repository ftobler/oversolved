// @vitest-environment node
//
// The run reply's segment counts follow the view's tangent-edge option. The
// real OCC fixtures emit no smooth class, so an injected projector supplies
// the DVP bytes with one visible smooth, one hidden smooth and one visible
// sharp piece; thin counts the tangent, hidden drops it.

import { beforeAll, describe, expect, it } from 'vitest'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm, newDrawing } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { plateWithHole } from '@/kernel/drawing/__tests__/projectTestUtils'
import { encodeDvp, type DvpProjection } from '@/kernel/drawing/dvpCodec'
import type { EdgeData } from '@/types/cad'
import type { ProjectionJob } from '@/drawing/projectionHost'
import { runDrawing } from '../headlessOps'
import { memoryProjectionCache } from '../headlessDrawing'

const docWasm = loadDocWasmNode()
const describeWasm = docWasm ? describe : describe.skip

const EDGE: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }

function projectionFor(job: ProjectionJob, frameIndex: number): Uint8Array {
  const frame = job.frames[frameIndex]!
  const projection: DvpProjection = {
    unitToMm: 1,
    frame: { origin: frame.origin, dir: frame.dir, x_dir: frame.x_dir },
    bodies: [{ id: 'body_ex1', instancePath: null }],
    edges: [{ body: 0, query: 'e1', geom: EDGE }],
    vertices: [],
    faces: [],
    segments: [
      { cls: 0x05, sourceKind: 0, source: 0, curve: 0, params: [0, 0, 1, 0] },
      { cls: 0x04, sourceKind: 0, source: 0, curve: 0, params: [0, 1, 1, 1] },
      { cls: 0x03, sourceKind: 0, source: 0, curve: 0, params: [0, 2, 1, 2] },
    ],
    depthNear: 0,
    depthFar: 0,
    hlrMs: 0,
  }
  return encodeDvp(projection)
}

function drawingDoc() {
  const opened = newDrawing()
  if (!opened.ok) throw new Error(opened.message)
  try {
    const doc = opened.handle.doc()
    for (const id of ['v1', 'v2', 'v3']) {
      doc.features.push({
        kind: 'base_view',
        id,
        base_view: {
          sheet: '@s1',
          source: { doc_id: 'part-1', kind: 'part' },
          orientation: { named: 'front' },
          at: [100, 100],
        },
      })
    }
    return doc
  } finally {
    opened.handle.dispose()
  }
}

describeWasm('drawing segment counts', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
  })

  it('counts tangent edges as thin unless the view hides them', async () => {
    const loaded = loadPartDoc(plateWithHole(10), { name: 'box-hole' })
    if (!loaded.ok) throw new Error(loaded.error.message)
    const projector = async (job: ProjectionJob) => ({
      projections: job.frames.map((_, index) => projectionFor(job, index)),
      resolutions: [],
      notes: [],
    })
    const run = await runDrawing({
      doc: drawingDoc(),
      sources: new Map([['part-1', loaded.doc]]),
      projector,
      steps: [
        { mutation: { type: 'set_view_field', target: '@v1', field: 'tangent_edges', value: 'thin' } },
        { mutation: { type: 'set_view_field', target: '@v2', field: 'tangent_edges', value: 'hidden' } },
      ],
    })
    const byId = new Map(run.views.map(row => [row.view, row]))
    expect(byId.get('v1')!.segments).toEqual({ visible: 1, hidden: 0, thin: 1 })
    expect(byId.get('v2')!.segments).toEqual({ visible: 1, hidden: 0, thin: 0 })
    // A view that never chose draws them thin.
    expect(byId.get('v3')!.segments).toEqual({ visible: 1, hidden: 0, thin: 1 })
    // The dropped tangent edge is the view's own tangent option at work, not a
    // lost line; it must not raise the render-drop warning.
    expect(run.features).toEqual([])
  })

  it('counts a visible break segment as thin and drops a hidden break', async () => {
    const loaded = loadPartDoc(plateWithHole(10), { name: 'box-hole' })
    if (!loaded.ok) throw new Error(loaded.error.message)
    const projector = async (job: ProjectionJob) => ({
      projections: job.frames.map((frame) => {
        const projection: DvpProjection = {
          unitToMm: 1,
          frame: { origin: frame.origin, dir: frame.dir, x_dir: frame.x_dir },
          bodies: [{ id: 'body_ex1', instancePath: null }],
          edges: [{ body: 0, query: 'e1', geom: EDGE }],
          vertices: [],
          faces: [],
          segments: [
            // HLR_VISIBLE | HLR_BREAK: the producer's break line.
            { cls: 0x21, sourceKind: 0, source: 0, curve: 0, params: [0, 0, 1, 0] },
            // HLR_BREAK alone: a hidden break is dropped.
            { cls: 0x20, sourceKind: 0, source: 0, curve: 0, params: [0, 1, 1, 1] },
            // HLR_VISIBLE | HLR_SEWN | HLR_BREAK: break is checked first.
            { cls: 0x29, sourceKind: 0, source: 0, curve: 0, params: [0, 2, 1, 2] },
          ],
          depthNear: 0,
          depthFar: 0,
          hlrMs: 0,
        }
        return encodeDvp(projection)
      }),
      resolutions: [],
      notes: [],
    })
    const run = await runDrawing({
      doc: drawingDoc(),
      sources: new Map([['part-1', loaded.doc]]),
      projector,
      cache: memoryProjectionCache(),
      steps: [],
    })
    for (const view of ['v1', 'v2', 'v3']) {
      expect(run.views.find(row => row.view === view)!.segments).toEqual({ visible: 0, hidden: 0, thin: 2 })
    }
  })
})
