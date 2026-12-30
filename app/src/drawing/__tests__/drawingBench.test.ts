// @vitest-environment node
//
// DRAWING_BENCH=1: the wasm derive and interactive render of a 10k-segment
// sheet in node. Skipped in the gate; run it deliberately and record the
// numbers in the knowledge base.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, type DrawingSession } from '../session'
import { encodeDvp, type DvpProjection } from '@/kernel/drawing/dvpCodec'

const docWasm = loadDocWasmNode()
const run = process.env.DRAWING_BENCH === '1' && docWasm ? it : it.skip
const SEGMENTS = 10_000

function sheetProjection(): Uint8Array {
  const segments = Array.from({ length: SEGMENTS }, (_, index) => {
    const x = (index % 100) * 4
    const y = Math.floor(index / 100) * 3
    return {
      cls: 1 | 2,
      sourceKind: 0 as const,
      source: 0,
      curve: 0,
      params: [x, y, x + 3.5, y + 2.5],
    }
  })
  const projection: DvpProjection = {
    unitToMm: 1,
    frame: { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] },
    bodies: [{ id: 'body_bench', instancePath: null }],
    edges: [{
      body: 0,
      query: 'bench-edge',
      geom: { kind: 'line', start: [0, 0, 0], end: [1, 1, 1] },
    }],
    vertices: [],
    faces: [],
    segments,
    depthNear: 0,
    depthFar: 0,
    hlrMs: 0,
  }
  return encodeDvp(projection)
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

describe('drawing bench', () => {
  let session: DrawingSession
  let pdf: Uint8Array
  beforeAll(() => {
    if (!process.env.DRAWING_BENCH) return
    installDrawingWasm(docWasm)
    const opened = newDrawingSession({ seed: 1 })
    if (!opened.ok) throw new Error(opened.message)
    session = opened.session
    session.execute({
      type: 'add_base_view',
      id: 'v1',
      sheet: '@s1',
      source: { doc_id: 'part-bench', kind: 'part' },
      orientation: { named: 'front' },
      at: [210, 148],
    })
    const request = session.handle.projectionRequests()[0]
    pdf = sheetProjection()
    session.handle.setProjection(request.key, 'bench', pdf)
  })
  afterAll(() => { if (session) session.dispose() })

  run('derive and interactive-render a 10k segment sheet', () => {
    const coldStart = performance.now()
    session.handle.derive()
    const groups = session.handle.render('interactive')
    const cold = performance.now() - coldStart
    expect(groups.length).toBeGreaterThan(0)

    const warm: number[] = []
    for (let i = 0; i < 20; i++) {
      const start = performance.now()
      session.handle.derive()
      session.handle.render('interactive')
      warm.push(performance.now() - start)
    }
    const warmMedian = median(warm)
    console.log(`DRAWING_BENCH 10k segments: cold ${cold.toFixed(2)} ms, warm median ${warmMedian.toFixed(2)} ms, svg ${groups.reduce((n, g) => n + g.svg.length, 0)} chars`)
    expect(cold).toBeLessThan(500)
    expect(warmMedian).toBeLessThan(100)
  })
})
