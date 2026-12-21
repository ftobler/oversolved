// @vitest-environment node
//
// The MCP drawing path: select answers anchors, add_dimension stores them, and
// measure reports each dimension's value and text. A later run that rebinds the
// source to an edited part reports the new values, not the old ones.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import type { Anchor, DrawingDoc } from '@/types/generated/drawing'
import type { PartDoc } from '@/types/cad'
import { installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { measureDrawing, runDrawing, selectDrawingAnchors } from '../headlessOps'
import { memoryProjectionCache } from '../headlessDrawing'
import { boxHolePart } from './drawingFixtures'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

function editedHole(part: PartDoc, diameter: number): PartDoc {
  const features = (part.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'hole') return feature
    const hole = feature.hole as Record<string, unknown>
    return { ...feature, hole: { ...hole, diameter } }
  })
  return { ...part, features } as PartDoc
}

function firstAnchor(anchors: Anchor[]): Anchor {
  const anchor = anchors[0]
  if (anchor === undefined) throw new Error('the select matched no anchor')
  return anchor
}

describeReal('drawing dimensions through the MCP operations (real OCC)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('selects anchors, adds dimensions and reports the re-bound values', async () => {
    const part = boxHolePart()
    const sources = new Map([['part-1', part]])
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
    const left = await selectDrawingAnchors(
      built.doc,
      'v1',
      { source: 'edge', orientation: 'vertical', extreme: 'x_min' },
      { sources, cache: memoryProjectionCache() },
    )
    const right = await selectDrawingAnchors(
      built.doc,
      'v1',
      { source: 'edge', orientation: 'vertical', extreme: 'x_max' },
      { sources, cache: memoryProjectionCache() },
    )
    expect(left.anchors.length).toBeGreaterThan(0)
    expect(right.anchors.length).toBeGreaterThan(0)
    const hole = firstAnchor(circles.anchors)
    expect(hole.role).toBe('whole')

    const dimensioned = await runDrawing({
      doc: built.doc,
      steps: [
        {
          mutation: {
            type: 'add_dimension', id: 'd1', view: '@v1', kind: 'diameter',
            a: hole, text_at: [50, 20],
          },
        },
        {
          mutation: {
            type: 'add_dimension', id: 'd2', view: '@v1', kind: 'linear', along: 'view_x',
            a: firstAnchor(left.anchors), b: firstAnchor(right.anchors), text_at: [20, -20],
          },
        },
      ],
      sources,
      cache: memoryProjectionCache(),
    })
    expect(dimensioned.ok, dimensioned.summary).toBe(true)

    const measured = await measureDrawing(dimensioned.doc, {
      sources,
      cache: memoryProjectionCache(),
    })
    expect(measured.ok).toBe(true)
    const byId = Object.fromEntries(measured.dimensions.map(row => [row.id, row]))
    expect(byId.d1?.status).toBe('ok')
    expect(byId.d1?.value).toBe(8)
    expect(byId.d1?.text).toBe('\u00d88')
    expect(byId.d2?.value).toBe(40)
    expect(byId.d2?.text).toBe('40')

    // A run that rebinds the source to the edited part reads the new diameter
    // while the width is unchanged.
    const editedSources = new Map([['part-1', editedHole(part, 10)]])
    const rebound = await runDrawing({
      doc: dimensioned.doc as DrawingDoc,
      steps: [],
      sources: editedSources,
      cache: memoryProjectionCache(),
    })
    expect(rebound.ok, rebound.summary).toBe(true)
    const remeasured = await measureDrawing(rebound.doc, {
      sources: editedSources,
      cache: memoryProjectionCache(),
    })
    const values = Object.fromEntries(remeasured.dimensions.map(row => [row.id, row.value]))
    expect(values).toEqual({ d1: 10, d2: 40 })
  }, 180_000)
})
