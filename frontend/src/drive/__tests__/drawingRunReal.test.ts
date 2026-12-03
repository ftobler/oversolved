// @vitest-environment node
//
// A headless drawing run over the real kernel: the box-hole part is bound as a
// source, the drawing is built through mutation steps, and every view's counts
// equal a direct projection of the same frames. The reply's handle is the Rust
// engine's own hash.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installDrawingWasm, openDrawing } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { projectViews } from '@/kernel/drawing/projectViews'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
import { FRAMES, installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { exportDrawing, measureDrawing, runDrawing } from '../headlessOps'
import { memoryProjectionCache } from '../headlessDrawing'
import { DocHandleStore } from '@/drive/docHandleStore'
import { drawingRunReply } from '../drawingDetail'
import { boxHolePart, goldenSteps } from './drawingFixtures'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const HLR_VISIBLE = 0x01
const HLR_SHARP = 0x02
const HLR_SMOOTH = 0x04
const HLR_SEWN = 0x08
const HLR_OUTLINE = 0x10

function counts(cls: number): { visible: number; hidden: number; thin: number } {
  const visible = (cls & HLR_VISIBLE) !== 0
  if ((cls & HLR_SMOOTH) !== 0) {
    return { visible: visible ? 1 : 0, hidden: 0, thin: 0 }
  }
  if (visible) return { visible: 1, hidden: 0, thin: 0 }
  const hidden = (cls & (HLR_SHARP | HLR_SEWN | HLR_OUTLINE)) !== 0 ? 1 : 0
  return { visible: 0, hidden, thin: 0 }
}

describeReal('headless drawing run (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('builds four projected views with the same per view counts as a direct projection', async () => {
    const part = boxHolePart()
    const result = await runDrawing({
      doc: null,
      steps: goldenSteps(),
      sources: new Map([['part-1', part]]),
    })
    expect(result.ok, result.summary).toBe(true)
    expect(result.steps.every(step => step.ok)).toBe(true)
    expect(result.features).toEqual([])
    expect(result.views.map(row => row.view)).toEqual(['v1', 'v2', 'v3', 'v4'])
    expect(result.views.every(row => row.sheet === 's1')).toBe(true)
    expect(result.views.every(row => row.scale[0] === 1 && row.scale[1] === 1)).toBe(true)

    const direct = await projectViews(
      part as unknown as Record<string, unknown>,
      undefined,
      [FRAMES.front, FRAMES.top, FRAMES.right, FRAMES.iso],
      [],
      1,
    )
    if (direct === null) throw new Error('the direct projection did not run')
    result.views.forEach((row, index) => {
      const want = { visible: 0, hidden: 0, thin: 0 }
      for (const segment of decodeDvp(direct.projections[index]!).segments) {
        const add = counts(segment.cls)
        want.visible += add.visible
        want.hidden += add.hidden
        want.thin += add.thin
      }
      expect(row.segments, row.view).toEqual(want)
      expect(row.bbox_mm, row.view).not.toBeNull()
      expect(row.algo).toBe('exact')
      expect(row.notes).toEqual([])
    })

    const reopened = openDrawing(JSON.stringify(result.doc))
    if (!reopened.ok) throw new Error(reopened.message)
    try {
      expect(result.docHash).toBe(reopened.handle.hash())
    } finally {
      reopened.handle.dispose()
    }

    const store = new DocHandleStore()
    const full = drawingRunReply(result, 'full', false, store, null)
    const summary = drawingRunReply(result, 'summary', false, store, null)
    const changed = drawingRunReply(result, 'changed', false, store, result.doc)
    expect(full.steps).toHaveLength(result.steps.length)
    expect(summary.stepsAccepted).toBe(result.steps.length)
    expect('steps' in summary).toBe(false)
    expect(summary.views).toHaveLength(4)
    // A bound source edit cannot be seen from the drawing, so changed keeps
    // every view rather than hide one whose source part moved.
    expect(changed.views).toHaveLength(4)

    // With no source binding the authored features are the only signal. A
    // reordered copy of the same document is not a changed view.
    const unbound = { ...result, sourcesBound: false }
    const reordered = reorderKeys(result.doc)
    const unchanged = drawingRunReply(unbound, 'changed', false, store, reordered)
    expect(unchanged.views).toEqual([])

    // A cold cache still projects every view for measure and export.
    const measured = await measureDrawing(result.doc, { sources: new Map([['part-1', part]]), cache: memoryProjectionCache() })
    expect(measured.ok).toBe(true)
    expect(measured.views.map(row => row.frame.n)).toEqual(measured.views.map(() => expect.any(Array)))
    const exported = await exportDrawing(result.doc, { sources: new Map([['part-1', part]]), cache: memoryProjectionCache() })
    expect(exported.ok, exported.error).toBe(true)
    expect(exported.sheet).toBe('s1')
  }, 180_000)
})

function reorderKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(entry => reorderKeys(entry)) as T
  if (typeof value !== 'object' || value === null) return value
  const record = value as Record<string, unknown>
  const reversed: Record<string, unknown> = {}
  for (const key of Object.keys(record).reverse()) reversed[key] = reorderKeys(record[key])
  return reversed as T
}
