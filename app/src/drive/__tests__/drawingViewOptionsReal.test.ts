// @vitest-environment node
//
// The run reply must follow the view's authored options: hidden lines off by
// default and on when chosen, a non-1:1 view scale, and an inch source whose
// geometry is reported in model millimetres. Tangent-edge counting is covered
// by drawingSegments.test.ts, because the real OCC fixtures emit no smooth
// class.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadPartDoc } from '@/persistence/docSchema'
import type { PartDoc } from '@/types/cad'
import { installDrawingWasm } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { fixtureSpecs, installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { runDrawing } from '../headlessOps'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

function part(spec: Record<string, unknown>, name: string): PartDoc {
  const loaded = loadPartDoc(spec, { name })
  if (!loaded.ok) throw new Error(loaded.error.message)
  return loaded.doc
}

function view(id: string, docId: string, extra: Record<string, unknown> = {}) {
  return {
    mutation: {
      type: 'add_base_view',
      id,
      sheet: '@s1',
      source: { doc_id: docId, kind: 'part' },
      orientation: { named: 'iso' },
      at: [100, 100],
      ...extra,
    },
  }
}

describeReal('drawing view options (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('reports hidden lines, tangent edges, scale and inch millimetres', async () => {
    const specs = await fixtureSpecs()
    const box = part(specs['box-hole']!.spec, 'box-hole')
    const inch = part(specs['inch-plate']!.spec, 'inch-plate')
    const run = await runDrawing({
      doc: null,
      sources: new Map([['part-box', box], ['part-inch', inch]]),
      steps: [
        view('v1', 'part-box'),
        view('v2', 'part-box'),
        view('v3', 'part-box', { scale: [1, 2] }),
        view('v6', 'part-inch', { orientation: { named: 'front' } }),
        { mutation: { type: 'set_view_field', target: '@v2', field: 'hidden_lines', value: true } },
      ],
    })
    expect(run.ok, run.summary).toBe(true)
    const byId = new Map(run.views.map(row => [row.view, row]))
    expect(byId.get('v1')!.segments.hidden).toBe(0)
    expect(byId.get('v2')!.segments.hidden).toBeGreaterThan(0)
    expect(byId.get('v3')!.scale).toEqual([1, 2])
    const inchBox = byId.get('v6')!.bbox_mm!
    expect(inchBox[2] - inchBox[0]).toBeCloseTo(4 * 25.4, 3)
    expect(inchBox[3] - inchBox[1]).toBeCloseTo(3 * 25.4, 3)
  }, 300_000)
})
