// @vitest-environment node
//
// Dimension values are model-space quantities. The user's wedge block (30
// wide, 21.96 tall at its left end, 10 deep, its top sloping 8.045 down to the
// right) is drawn in an isometric view, where no edge lies in the sheet plane:
// every edge dimension must still read its true length, through the MCP
// select, run and measure operations, and report that it measured in 3D.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { loadPartDoc } from '@/persistence/docSchema'
import type { PartDoc } from '@/types/cad'
import { extrude, installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { measureDrawing, runDrawing, selectDrawingAnchors } from '../headlessOps'
import { memoryProjectionCache } from '../headlessDrawing'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const RIGHT_HEIGHT = 21.96 - 8.045
const SLOPE = Math.hypot(30, 8.045)
// Every edge of the extruded wedge is one of these lengths.
const EDGE_LENGTHS = [30, 21.96, RIGHT_HEIGHT, SLOPE, 10]

/** The wedge profile on the front plane, its corners pinned; extruded 10
 *  toward the viewer of a front view. The fixture is the subject's geometry,
 *  not a sketch under test, so it is fixed rather than dimensioned. */
function wedgePart(): PartDoc {
  const loaded = loadPartDoc({
    features: [
      {
        id: 'sk1', kind: 'sketch', label: 'Wedge', plane: '@builtin_plane_front',
        entities: [
          { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
          { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
        ],
        initial: {
          bottom: [0, 0, 30, 0],
          right: [30, 0, 30, RIGHT_HEIGHT],
          top: [30, RIGHT_HEIGHT, 0, 21.96],
          left: [0, 21.96, 0, 0],
        },
        constraints: [
          { id: 'f1', kind: 'fixed', target: { entity: 'bottom' } },
          { id: 'f2', kind: 'fixed', target: { entity: 'right' } },
          { id: 'f3', kind: 'fixed', target: { entity: 'top' } },
          { id: 'f4', kind: 'fixed', target: { entity: 'left' } },
        ],
      },
      extrude('sk1', 'ex1', 10),
    ],
  }, { name: 'wedge' })
  if (!loaded.ok) throw new Error(loaded.error.message)
  return loaded.doc
}

describeReal('the wedge in an isometric view (real OCC, MCP operations)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('reads every edge at its true length and measures in 3D', async () => {
    const sources = new Map([['part-1', wedgePart()]])
    const built = await runDrawing({
      doc: null,
      steps: [{
        mutation: {
          type: 'add_base_view', id: 'v1', sheet: '@s1',
          source: { doc_id: 'part-1', kind: 'part' },
          orientation: { named: 'iso' }, at: [200, 150],
        },
      }],
      sources,
      cache: memoryProjectionCache(),
    })
    expect(built.ok, built.summary).toBe(true)

    const edges = await selectDrawingAnchors(
      built.doc,
      'v1',
      { source: 'edge' },
      { sources, cache: memoryProjectionCache() },
    )
    expect(edges.ok, edges.error).toBe(true)
    // Twelve edges: two wedge faces of four, and four depth edges.
    expect(edges.anchors).toHaveLength(12)

    const dimensioned = await runDrawing({
      doc: built.doc,
      steps: edges.anchors.map((anchor, index) => ({
        mutation: {
          type: 'add_dimension', id: `d${index}`, view: '@v1', kind: 'aligned',
          a: anchor, text_at: [40, -30 - 6 * index],
        },
      })),
      sources,
      cache: memoryProjectionCache(),
    })
    expect(dimensioned.ok, dimensioned.summary).toBe(true)

    const measured = await measureDrawing(dimensioned.doc, { sources, cache: memoryProjectionCache() })
    expect(measured.ok).toBe(true)
    expect(measured.dimensions).toHaveLength(12)
    for (const row of measured.dimensions) {
      expect(row.status, row.message).toBe('ok')
      expect(row.space).toBe('3d')
      expect(row.space_default).toBe('3d')
      const value = row.value ?? Number.NaN
      const nearest = Math.min(...EDGE_LENGTHS.map(length => Math.abs(length - value)))
      expect(nearest, `${row.id} read ${value}`).toBeLessThan(1e-6)
    }
    // Each length shows up: four depth edges of 10, two of every other.
    const count = (length: number) => measured.dimensions
      .filter(row => Math.abs((row.value ?? Number.NaN) - length) < 1e-6).length
    expect(EDGE_LENGTHS.map(count)).toEqual([2, 2, 2, 2, 4])
    const texts = new Set(measured.dimensions.map(row => row.text))
    // 21.96 - 8.045 is 13.91499... in binary, so it rounds down.
    expect([...texts].sort()).toEqual(['10', '13.91', '21.96', '30', '31.06'])

    // The same slope forced to 2D reads its foreshortened picture instead.
    const slope = measured.dimensions.find(row => Math.abs((row.value ?? 0) - SLOPE) < 1e-6)
    if (slope === undefined) throw new Error('no slope dimension')
    const flattened = await runDrawing({
      doc: dimensioned.doc,
      steps: [{ mutation: { type: 'set_dimension_field', target: `@${slope.id}`, field: 'space', value: '2d' } }],
      sources,
      cache: memoryProjectionCache(),
    })
    expect(flattened.ok, flattened.summary).toBe(true)
    const remeasured = await measureDrawing(flattened.doc, { sources, cache: memoryProjectionCache() })
    const row = remeasured.dimensions.find(candidate => candidate.id === slope.id)
    expect(row?.space).toBe('2d')
    expect(row?.space_default).toBe('3d')
    expect(row?.value ?? SLOPE).toBeLessThan(SLOPE - 1)
  }, 180_000)
})
