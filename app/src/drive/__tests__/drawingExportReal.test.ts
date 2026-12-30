// @vitest-environment node
//
// The headless drawing export is Rust's SVG writer: the box-hole drawing built
// through mutation steps and projected through the real kernel equals step 5's
// A3 golden byte for byte.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { installDrawingWasm } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { exportDrawing, runDrawing } from '../headlessOps'
import { goldenSources, goldenSteps } from './drawingFixtures'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const golden = readFileSync(
  fileURLToPath(new URL('../../../../drawing-core/tests/golden/a3.svg', import.meta.url)),
  'utf8',
)

describeReal('headless drawing export (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('exports the A3 golden', async () => {
    const sources = goldenSources()
    const run = await runDrawing({ doc: null, steps: goldenSteps(), sources })
    expect(run.ok, run.summary).toBe(true)
    const exported = await exportDrawing(run.doc, { sources })
    expect(exported.ok, exported.error).toBe(true)
    expect(exported.sheet).toBe('s1')
    expect(exported.svg).toBe(golden)
  }, 180_000)

  it('exports a DXF filtered to one layer, with the sheet paper in the layout', async () => {
    const sources = goldenSources()
    const run = await runDrawing({ doc: null, steps: goldenSteps(), sources })
    expect(run.ok, run.summary).toBe(true)
    const exported = await exportDrawing(run.doc, {
      sources,
      format: 'dxf',
      layers: ['visible'],
    })
    expect(exported.ok, exported.error).toBe(true)
    expect(exported.format).toBe('dxf')
    const text = new TextDecoder().decode(exported.bytes)
    // Only the VISIBLE layer survives, in entities and in the layer table.
    expect(text).toContain('2\nVISIBLE\n')
    expect(text).not.toContain('2\nHIDDEN\n')
    expect(text).not.toContain('2\nTEXT\n')
    expect(text).not.toContain('2\nDIM\n')
    const entities = text.split('0\nSECTION\n2\nENTITIES\n')[1] ?? ''
    expect(entities).not.toContain('8\nHIDDEN\n')
    expect(entities).not.toContain('8\nTEXT\n')
    // The golden sheet is A3 landscape: the VPORT centre and the LAYOUT
    // paper codes carry the sheet's paper, not a hard-coded window.
    expect(text).toContain('ISO_A3_(420.00_x_297.00_MM)')
    expect(text).toContain('\n12\n210\n22\n148.5\n')
    expect(text).toContain('\n44\n420\n45\n297\n')
  }, 180_000)
})
