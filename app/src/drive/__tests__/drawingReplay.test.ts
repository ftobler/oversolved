// @vitest-environment node
//
// A recorded drawing run replays through a fresh Rust engine: every entry's
// before and after hash is checked, and a tampered after hash is reported at
// the entry it diverges.

import { beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm, openDrawing } from '@/drawing/engine'
import { runDrawing } from '../headlessOps'
import { replayDrawingJournal } from '../replay'
import type { DrawingScriptStep } from '../headlessDrawing'
import type { DrawingReproPayload } from '../journal'

const docWasm = loadDocWasmNode()
const describeWasm = docWasm ? describe : describe.skip

const STEPS: DrawingScriptStep[] = [
  { mutation: { type: 'add_sheet', size: 'A4', orientation: 'portrait', scale: [1, 1] } },
  { mutation: { type: 'set_title_block_field', target: '@s1', field: 'title', value: 'Bracket' } },
  { mutation: { type: 'add_note', attach: { sheet: '@s1' }, at: [10, 10], text: 'NOTE', leader: { at: [0, 0] } } },
]

describeWasm('drawing replay', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
  })

  it('replays every entry against its recorded hashes', async () => {
    const run = await runDrawing({ doc: null, steps: STEPS, sources: new Map() })
    expect(run.repro).not.toBeNull()
    const opened = openDrawing(JSON.stringify(run.repro!.doc))
    if (!opened.ok) throw new Error(opened.message)
    try {
      const replay = replayDrawingJournal(run.repro!, opened.handle)
      expect(replay.ok).toBe(true)
      expect(replay.baselineHash).toBe(run.repro!.docHash)
      expect(replay.steps).toHaveLength(STEPS.length)
      expect(replay.steps.every(step => step.ok)).toBe(true)
      expect(replay.finalHash).toBe(run.docHash)
    } finally {
      opened.handle.dispose()
    }
  })

  it('reports the entry whose recorded hash was tampered with', async () => {
    const run = await runDrawing({ doc: null, steps: STEPS, sources: new Map() })
    const repro = JSON.parse(JSON.stringify(run.repro)) as DrawingReproPayload
    repro.journal[1]!.docHashAfter = 'not-the-recorded-hash'
    const opened = openDrawing(JSON.stringify(repro.doc))
    if (!opened.ok) throw new Error(opened.message)
    try {
      const replay = replayDrawingJournal(repro, opened.handle)
      expect(replay.ok).toBe(false)
      expect(replay.steps.map(step => step.ok)).toEqual([true, false])
    } finally {
      opened.handle.dispose()
    }
  })

  it('refuses a seed outside the uint32 space', async () => {
    const run = await runDrawing({ doc: null, steps: STEPS, sources: new Map() })
    const repro = JSON.parse(JSON.stringify(run.repro)) as DrawingReproPayload
    repro.journal[0]!.seed = 0x1_0000_0000
    const opened = openDrawing(JSON.stringify(repro.doc))
    if (!opened.ok) throw new Error(opened.message)
    try {
      const replay = replayDrawingJournal(repro, opened.handle)
      expect(replay.ok).toBe(false)
      expect(replay.steps[0]!.error?.code).toBe('invalid-seed')
    } finally {
      opened.handle.dispose()
    }
  })

  it('checks the before and after id cursor', async () => {
    const run = await runDrawing({ doc: null, steps: STEPS, sources: new Map() })
    const badBefore = JSON.parse(JSON.stringify(run.repro)) as DrawingReproPayload
    badBefore.journal[0]!.id_cursor = 5
    const badAfter = JSON.parse(JSON.stringify(run.repro)) as DrawingReproPayload
    badAfter.journal[0]!.id_cursor_after = 5
    for (const [repro, code] of [[badBefore, 'invalid-cursor'], [badAfter, 'invalid-cursor-after']] as const) {
      const opened = openDrawing(JSON.stringify(repro.doc))
      if (!opened.ok) throw new Error(opened.message)
      try {
        const replay = replayDrawingJournal(repro, opened.handle)
        expect(replay.ok).toBe(false)
        expect(replay.steps[0]!.error?.code).toBe(code)
      } finally {
        opened.handle.dispose()
      }
    }
  })
})
