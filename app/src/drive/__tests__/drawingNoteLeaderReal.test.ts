// @vitest-environment node
//
// A leader note authored through the MCP operations: select answers an anchor,
// add_note stores it as the leader target, measure reports its status and the
// SVG export draws it beside a free-tipped note and a plain text.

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

describeReal('drawing note leaders through the MCP operations (real OCC)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('adds a leader note from a select anchor and exports it', async () => {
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
    const hole = firstAnchor(circles.anchors)

    const cache = memoryProjectionCache()
    const noted = await runDrawing({
      doc: built.doc,
      steps: [{
        mutation: {
          type: 'add_note', id: 'n1', attach: { view: '@v1' },
          at: [80, 80], text: 'HOLE',
          leader: { anchor: hole, at: [50, 50] },
        },
      }, {
        mutation: {
          type: 'add_note', id: 'n2', attach: { sheet: '@s1' },
          at: [40, 60], text: 'LOOSE', leader: { at: [30, 40] },
        },
      }, {
        mutation: { type: 'add_text', id: 't1', attach: { sheet: '@s1' }, at: [40, 30], text: 'PLAIN' },
      }],
      sources,
      cache,
    })
    expect(noted.ok, `${noted.summary} ${JSON.stringify(noted.features)}`).toBe(true)

    const measured = await measureDrawing(noted.doc, { sources, cache })
    expect(measured.ok).toBe(true)
    const row = measured.notes.find(note => note.id === 'n1')
    expect(row?.status).toBe('ok')
    expect(row?.view).toBe('v1')
    expect(row?.leader_style).toBe('arrow')
    // A free tip has nothing to lose, and a text has no leader to report.
    const loose = measured.notes.find(note => note.id === 'n2')
    expect(loose?.status).toBe('ok')
    expect(loose?.leader_style).toBe('dot')
    expect(measured.notes.some(note => note.id === 't1')).toBe(false)

    const exported = await exportDrawing(noted.doc, { sources, cache, format: 'svg' })
    expect(exported.ok, exported.error).toBe(true)
    for (const text of ['HOLE', 'LOOSE', 'PLAIN']) expect(exported.svg).toContain(`>${text}<`)
    // The sheet note's leader starts at its free tip.
    expect(exported.svg).toMatch(/<line x1="30" y1="40"/)
    expect(exported.svg).toMatch(/<circle cx="30" cy="40" r="0.5" fill="#000000"/)
  }, 180_000)
})
