// @vitest-environment node
//
// The exact HLR path throws on the circular array corpus case; the projection
// falls back to polygonal and carries the hidden-approximated note. The headless
// view row must name the algorithm that produced the bytes, not the documented
// one.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { runDrawing } from '../headlessOps'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip
const CORPUS = fileURLToPath(new URL('../../wasm-kernel/regression-baseline.json', import.meta.url))

describeReal('drawing fallback row (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('reports algo poly for a view whose exact run fell back', async () => {
    const entries = JSON.parse(readFileSync(CORPUS, 'utf8')) as { label: string; spec: Record<string, unknown> }[]
    const spec = entries.find(entry => entry.label === 'circular_array_3copies')?.spec
    expect(spec, 'the corpus keeps the circular array case').toBeDefined()
    const loaded = loadPartDoc(spec, { name: 'circular-array' })
    if (!loaded.ok) throw new Error(loaded.error.message)
    const run = await runDrawing({
      doc: null,
      sources: new Map([['part-1', loaded.doc]]),
      steps: [{
        mutation: {
          type: 'add_base_view', id: 'v1', sheet: '@s1',
          source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'iso' }, at: [150, 150],
        },
      }],
    })
    expect(run.views).toHaveLength(1)
    expect(run.views[0]!.algo).toBe('poly')
    expect(run.views[0]!.notes.some(note => note.code === 'hidden-approximated')).toBe(true)
  }, 600_000)
})
