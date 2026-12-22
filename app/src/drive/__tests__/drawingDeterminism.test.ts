// @vitest-environment node
//
// One drawing script run twice, and run as one call versus split in two, must
// mint the same ids and land on the same Rust document hash. The per-step seed
// is derived from the authored drawing before the step, so chunking cannot
// change the sequence.

import { beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { runDrawing } from '../headlessOps'
import type { DrawingScriptStep } from '../headlessDrawing'

const docWasm = loadDocWasmNode()
const describeWasm = docWasm ? describe : describe.skip

const STEPS: DrawingScriptStep[] = [
  { mutation: { type: 'add_sheet', size: 'A4', orientation: 'portrait', scale: [1, 1] } },
  { mutation: { type: 'add_note', attach: { sheet: '@s1' }, at: [10, 10], text: 'FIRST', leader: { at: [0, 0] } } },
  { mutation: { type: 'set_title_block_field', target: '@s1', field: 'title', value: 'Bracket' } },
  { mutation: { type: 'add_sheet', size: 'A4', orientation: 'portrait', scale: [1, 1] } },
  { mutation: { type: 'add_note', attach: { sheet: '@s1' }, at: [20, 20], text: 'SECOND', leader: { at: [0, 0] } } },
]

const SOURCES = new Map()

describeWasm('drawing determinism', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
  })

  it('repeats the same docHash and minted ids', async () => {
    const first = await runDrawing({ doc: null, steps: STEPS, sources: SOURCES })
    const second = await runDrawing({ doc: null, steps: STEPS, sources: SOURCES })
    expect(first.ok, JSON.stringify(first.steps)).toBe(true)
    expect(second.ok).toBe(true)
    expect(second.docHash).toBe(first.docHash)
    expect(second.steps.map(step => step.createdIds)).toEqual(first.steps.map(step => step.createdIds))
    expect(first.steps[0].createdIds).toHaveLength(1)
    expect(first.steps[1].createdIds).toHaveLength(1)
    expect(first.steps[0].createdIds[0]).not.toBe(first.steps[1].createdIds[0])
  })

  it('refuses a note without a leader and one with a height', async () => {
    const note = { type: 'add_note', attach: { sheet: '@s1' }, at: [10, 10], text: 'NOTE' }
    for (const [mutation, reason] of [
      [note, 'missing field `leader`'],
      [{ ...note, leader: { at: [0, 0] }, height: 5 }, 'unknown field `height`'],
    ] as const) {
      const run = await runDrawing({ doc: null, steps: [{ mutation }], sources: SOURCES })
      expect(run.ok).toBe(false)
      expect(run.steps[0].error?.message).toContain(reason)
    }
  })

  it('mints the same ids when the script is split across two calls', async () => {
    const whole = await runDrawing({ doc: null, steps: STEPS, sources: SOURCES })
    const head = await runDrawing({ doc: null, steps: STEPS.slice(0, 2), sources: SOURCES })
    const tail = await runDrawing({ doc: head.doc, steps: STEPS.slice(2), sources: SOURCES })
    expect(tail.ok).toBe(true)
    expect(tail.docHash).toBe(whole.docHash)
    expect(tail.steps.map(step => step.createdIds)).toEqual(whole.steps.slice(2).map(step => step.createdIds))
    expect(head.steps.map(step => step.createdIds)).toEqual(whole.steps.slice(0, 2).map(step => step.createdIds))
  })
})
