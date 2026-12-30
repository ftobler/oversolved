// @vitest-environment node
//
// selectDrawingAnchors accepts every view kind the engine plans selectors
// for, not only base and projected views: a section and a detail view go
// through the same gate and answer against the engine's projection. Every
// other feature kind, and a missing id, stays the "no view" refusal.

import { beforeAll, describe, expect, it } from 'vitest'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm, newDrawing } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { plateWithHole } from '@/kernel/drawing/__tests__/projectTestUtils'
import { encodeDvp, type DvpProjection } from '@/kernel/drawing/dvpCodec'
import type { EdgeData } from '@/types/cad'
import type { ProjectionJob } from '@/drawing/projectionHost'
import type { DrawingDoc } from '@/types/generated/drawing'
import { selectDrawingAnchors } from '../headlessOps'
import { memoryProjectionCache } from '../headlessDrawing'

const docWasm = loadDocWasmNode()
const describeWasm = docWasm ? describe : describe.skip

const EDGE: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }

function drawingDoc(): DrawingDoc {
  const opened = newDrawing()
  if (!opened.ok) throw new Error(opened.message)
  try {
    const doc = opened.handle.doc()
    doc.features.push({
      kind: 'base_view', id: 'v1',
      base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] },
    })
    doc.features.push({
      kind: 'projected_view', id: 'p1',
      projected_view: { parent: '@v1', from: 'right', offset: 60 },
    })
    doc.features.push({
      kind: 'section_view', id: 'sec1',
      section_view: {
        parent: '@v1',
        line: { type: 'at', orientation: 'vertical', position: 0 },
        from: 'left', offset: 60,
      },
    })
    doc.features.push({
      kind: 'detail_view', id: 'd1',
      detail_view: { parent: '@v1', center: [0, 0], radius: 10, scale: [2, 1], sheet: '@s1', at: [200, 200] },
    })
    doc.features.push({
      kind: 'local_cut', id: 'c1',
      local_cut: { view: '@v1', boundary: [[0, 0], [10, 0], [10, 10], [0, 10]], depth: 1 },
    })
    doc.features.push({
      kind: 'note', id: 'n1',
      note: { attach: { sheet: '@s1' }, at: [10, 10], text: 'NOTE', leader: { at: [0, 0] } },
    })
    doc.features.push({
      kind: 'text', id: 't1',
      text: { attach: { sheet: '@s1' }, at: [10, 10], text: 'TEXT' },
    })
    doc.features.push({
      kind: 'dimension', id: 'dim1',
      dimension: {
        view: '@v1', kind: 'linear', along: [1, 0, 0],
        a: { ref: 'a', role: 'mid' }, b: { ref: 'b', role: 'mid' }, text_at: [0, 0],
      },
    })
    doc.features.push({
      kind: 'centre_mark', id: 'm1',
      centre_mark: { view: '@v1', anchor: { ref: 'q1', role: 'center' } },
    })
    return doc
  } finally {
    opened.handle.dispose()
  }
}

function projectorFor(job: ProjectionJob): Uint8Array[] {
  return job.frames.map(frame => {
    const projection: DvpProjection = {
      unitToMm: 1,
      frame: { origin: frame.origin, dir: frame.dir, x_dir: frame.x_dir },
      bodies: [{ id: 'body_ex1', instancePath: null }],
      edges: [{ body: 0, query: 'e1', geom: EDGE }],
      vertices: [],
      faces: [],
      segments: [{ cls: 0x03, sourceKind: 0, source: 0, curve: 0, params: [0, 0, 1, 0] }],
      depthNear: 0,
      depthFar: 0,
      hlrMs: 0,
    }
    return encodeDvp(projection)
  })
}

describeWasm('headless drawing select', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
  })

  it('selects on base, projected, section and detail views', async () => {
    const loaded = loadPartDoc(plateWithHole(10), { name: 'box-hole' })
    if (!loaded.ok) throw new Error(loaded.error.message)
    const sources = new Map([['part-1', loaded.doc]])
    const projector = async (job: ProjectionJob) => ({
      projections: projectorFor(job),
      resolutions: [],
      notes: [],
    })
    for (const view of ['v1', 'p1', 'sec1', 'd1']) {
      const result = await selectDrawingAnchors(drawingDoc(), view, { source: 'edge' }, {
        sources,
        cache: memoryProjectionCache(),
        projector,
      })
      expect(result.ok, `${view}: ${result.error}`).toBe(true)
      expect(result.view).toBe(view)
      expect(result.anchors).toHaveLength(1)
      expect(result.anchors[0]).toMatchObject({ ref: 'e1', role: 'whole' })
    }
  })

  it('throws no current projection for a valid view the engine has not placed', async () => {
    const doc = drawingDoc()
    const base = doc.features.find(feature => feature.id === 'v1')
    if (base?.kind === 'base_view') base.visible = false
    await expect(selectDrawingAnchors(doc, 'v1', { source: 'edge' }, {
      sources: new Map(),
      cache: memoryProjectionCache(),
    })).rejects.toThrow('no current projection')
  })

  it('refuses every non-view kind and a missing id as no view', async () => {
    // The gate answers before any projection, so no source is bound.
    for (const id of ['s1', 'c1', 'n1', 't1', 'dim1', 'm1', 'missing']) {
      const result = await selectDrawingAnchors(drawingDoc(), id, { source: 'edge' }, {
        sources: new Map(),
        cache: memoryProjectionCache(),
      })
      expect(result.ok).toBe(false)
      expect(result.anchors).toEqual([])
      expect(result.error).toBe(`the drawing has no view "${id}"`)
    }
  })
})
