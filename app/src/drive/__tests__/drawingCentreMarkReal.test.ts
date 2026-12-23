// @vitest-environment node
//
// An authored centre mark through the MCP operations: select answers a circle
// anchor, add_centre_mark stores it with the centre role, measure reports the
// mark's status and the SVG export draws its centre cross.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import type { Anchor } from '@/types/generated/drawing'
import { installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { exportDrawing, measureDrawing, runDrawing, selectDrawingAnchors } from '../headlessOps'
import { memoryProjectionCache } from '../headlessDrawing'
import { boxHolePart } from './drawingFixtures'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

function firstAnchor(anchors: Anchor[]): Anchor {
  const anchor = anchors[0]
  if (anchor === undefined) throw new Error('the select matched no anchor')
  return anchor
}

describeReal('drawing centre marks through the MCP operations (real OCC)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('adds an authored centre mark from a selected circle and reports its status', async () => {
    const sources = new Map([['part-1', boxHolePart()]])
    const built = await runDrawing({
      doc: null,
      steps: [{
        mutation: {
          type: 'add_base_view', id: 'v1', sheet: '@s1',
          source: { doc_id: 'part-1', kind: 'part' },
          orientation: { named: 'front' }, at: [160, 180],
        },
      }],
      sources,
      cache: memoryProjectionCache(),
    })
    expect(built.ok, built.summary).toBe(true)

    const circles = await selectDrawingAnchors(
      built.doc,
      'v1',
      { source: 'circle', radius: 4 },
      { sources, cache: memoryProjectionCache() },
    )
    expect(circles.ok, circles.error).toBe(true)
    expect(circles.anchors.length).toBeGreaterThan(0)
    const circle = firstAnchor(circles.anchors)

    const cache = memoryProjectionCache()
    const marked = await runDrawing({
      doc: built.doc,
      steps: [{
        mutation: {
          type: 'add_centre_mark', id: 'm1', view: '@v1',
          anchor: { ...circle, role: 'center' },
        },
      }],
      sources,
      cache,
    })
    expect(marked.ok, `${marked.summary} ${JSON.stringify(marked.features)}`).toBe(true)

    const measured = await measureDrawing(marked.doc, { sources, cache })
    expect(measured.ok).toBe(true)
    const row = measured.centre_marks.find(mark => mark.id === 'm1')
    expect(row?.status).toBe('ok')
    expect(row?.view).toBe('v1')

    const exported = await exportDrawing(marked.doc, { sources, cache, format: 'svg' })
    expect(exported.ok, exported.error).toBe(true)
    // The hole is centred at the view's (160, 180) with radius 4; the cross
    // arms reach 2.5 mm past it, a dash through the centre and one through the
    // circle.
    expect(exported.svg).toContain('<line x1="158" y1="180" x2="162" y2="180"')
    expect(exported.svg).toContain('<line x1="153.5" y1="180" x2="157" y2="180"')
    expect(exported.svg).toContain('<line x1="163" y1="180" x2="166.5" y2="180"')
    expect(exported.svg).toContain('<line x1="160" y1="178" x2="160" y2="182"')
    expect(exported.svg).toContain('<line x1="160" y1="173.5" x2="160" y2="177"')
    expect(exported.svg).toContain('<line x1="160" y1="183" x2="160" y2="186.5"')
  }, 180_000)
})
