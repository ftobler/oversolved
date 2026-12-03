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
  fileURLToPath(new URL('../../../../drawing-core/tests/golden/a3-iso.svg', import.meta.url)),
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
})
