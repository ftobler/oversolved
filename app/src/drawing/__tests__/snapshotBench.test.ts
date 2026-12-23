// @vitest-environment node
// A drawing snapshot is parsed once per version. This bench proves whole-doc
// parsing stays cheap for the largest drawing the editor expects, so the design
// (one JSON.parse per version, React identity per version) needs no diffing.
//
// It is opt-in because a timing assertion on a shared runner is noise; the gate
// runs the rest of the drawing tests. `DRAWING_BENCH=1 npx vitest run
// src/drawing/__tests__/snapshotBench.test.ts` records the median.

import { beforeAll, describe, expect, it } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'

import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm, openDrawing } from '../engine'

const wasm = loadDocWasmNode()
const enabled = process.env.DRAWING_BENCH === '1'
const describeBench = wasm && enabled ? describe : describe.skip

const FEATURE_COUNT = 200

function largeDrawingYaml(): string {
  const features: unknown[] = [{
    kind: 'sheet',
    id: 's1',
    sheet: {
      size: 'A3',
      orientation: 'landscape',
      scale: [1, 1],
      title_block: {
        title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '',
        surface_finish: '', drawn_by: '', checked_by: '', approved_by: '',
      },
    },
  }]
  for (let index = 0; index < FEATURE_COUNT - 1; index++) {
    features.push({
      kind: 'note',
      id: `n${index}`,
      note: {
        attach: { sheet: '@s1' },
        at: [index, index],
        text: `Note ${index}`,
        leader: { at: [0, 0] },
      },
    })
  }
  return stringifyYaml({
    oversolved: 1,
    kind: 'drawing',
    features,
  })
}

describeBench('drawing snapshot bench', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it(`parses a ${FEATURE_COUNT}-feature drawing under 1 ms`, () => {
    const opened = openDrawing(largeDrawingYaml())
    if (!opened.ok) throw new Error(opened.message)
    const handle = opened.handle
    expect(handle.doc().features).toHaveLength(FEATURE_COUNT)

    const samples: number[] = []
    for (let index = 0; index < 55; index++) {
      const start = performance.now()
      JSON.parse(handle.docJson())
      samples.push(performance.now() - start)
    }
    samples.sort((a, b) => a - b)
    const median = samples[Math.floor(samples.length / 2)]
    console.log(`drawing snapshot median ${median.toFixed(3)} ms over ${samples.length} runs`)
    expect(median).toBeLessThan(1)
    handle.dispose()
  })
})
