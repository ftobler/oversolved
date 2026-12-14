// @vitest-environment node
//
// The direct headless path has no workspace name to fall back on, so a missing
// source is named by its doc id rather than the generic "the source is
// missing". The host's known-name path is pinned in projectionHost.test.ts.

import { beforeAll, describe, expect, it } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import { installDrawingWasm, newDrawing } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { measureDrawing, runDrawing } from '../headlessOps'

const docWasm = loadDocWasmNode()
const describeWasm = docWasm ? describe : describe.skip

function docWithView(): DrawingDoc {
  const opened = newDrawing('iso')
  if (!opened.ok) throw new Error(opened.message)
  try {
    const doc = opened.handle.doc()
    doc.features.push({
      kind: 'base_view',
      id: 'v1',
      base_view: {
        sheet: '@s1',
        source: { doc_id: 'part-1', kind: 'part' },
        orientation: { named: 'front' },
        at: [100, 100],
      },
    })
    return doc
  } finally {
    opened.handle.dispose()
  }
}

describeWasm('missing drawing source', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
  })

  it('names the doc id on the direct path and fails the run', async () => {
    const run = await runDrawing({ doc: docWithView(), sources: new Map(), steps: [] })
    expect(run.ok).toBe(false)
    expect(run.views).toHaveLength(1)
    expect(run.views[0]!.notes.map(note => note.message)).toContain("the source 'part-1' is missing")
    expect(run.features.some(row => row.message?.includes("the source 'part-1' is missing"))).toBe(true)

    const measured = await measureDrawing(docWithView(), { sources: new Map() })
    expect(measured.ok).toBe(false)
    expect(measured.features.some(row => row.message?.includes("the source 'part-1' is missing"))).toBe(true)
  })
})
