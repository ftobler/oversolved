// @vitest-environment node
//
// A refused drawing step reports the Rust message verbatim and leaves the
// document hash where it was: an unknown field is a parse refusal and a
// projected view naming no parent is a reducer refusal.

import { beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { runDrawing } from '../headlessOps'
import type { DrawingScriptStep } from '../headlessDrawing'

const docWasm = loadDocWasmNode()
const describeWasm = docWasm ? describe : describe.skip

const BASE: DrawingScriptStep[] = [
  { mutation: { type: 'set_title_block_field', target: '@s1', field: 'title', value: 'Bracket' } },
]

describeWasm('drawing refusal', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
  })

  it('refuses an unknown field with the Rust parse message', async () => {
    const base = await runDrawing({ doc: null, steps: BASE, sources: new Map() })
    const refused = await runDrawing({
      doc: base.doc,
      sources: new Map(),
      steps: [{
        mutation: { type: 'add_sheet', size: 'A4', orientation: 'portrait', scale: [1, 1], bogus: 1 },
      }],
    })
    expect(refused.ok).toBe(false)
    expect(refused.steps[0]!.ok).toBe(false)
    expect(refused.steps[0]!.error?.code).toBe('unknown-mutation')
    expect(refused.steps[0]!.error?.message).toContain('the mutation cannot be read')
    expect(refused.steps[0]!.error?.message).toContain('bogus')
    expect(refused.docHash).toBe(base.docHash)
  })

  it('refuses a projected view with no parent and keeps the hash', async () => {
    const base = await runDrawing({ doc: null, steps: BASE, sources: new Map() })
    const refused = await runDrawing({
      doc: base.doc,
      sources: new Map(),
      steps: [{ mutation: { type: 'add_projected_view', parent: '@nope', from: 'above', offset: 10 } }],
    })
    expect(refused.ok).toBe(false)
    expect(refused.steps[0]!.ok).toBe(false)
    expect(refused.steps[0]!.error?.message).toBe('the parent view is not in the drawing')
    expect(refused.docHash).toBe(base.docHash)
  })

  it('refuses a projected view projected from a projected view with the Rust message', async () => {
    const base = await runDrawing({
      doc: null,
      sources: new Map(),
      steps: [
        ...BASE,
        {
          mutation: {
            type: 'add_base_view', id: 'v1', sheet: '@s1',
            source: { doc_id: 'part-demo', kind: 'part' },
            orientation: { named: 'front' }, at: [100, 100],
          },
        },
        { mutation: { type: 'add_projected_view', id: 'v2', parent: '@v1', from: 'above', offset: 60 } },
      ],
    })
    const refused = await runDrawing({
      doc: base.doc,
      sources: new Map(),
      steps: [{ mutation: { type: 'add_projected_view', parent: '@v2', from: 'right', offset: 60 } }],
    })
    expect(refused.ok).toBe(false)
    expect(refused.steps[0]!.error?.message)
      .toBe('a projected view projects from a base view; projected view 1 is a projected view')
    expect(refused.docHash).toBe(base.docHash)
  })

  it('refuses edit-session steps as unsupported without touching the drawing', async () => {
    const base = await runDrawing({ doc: null, steps: BASE, sources: new Map() })
    for (const [step, id] of [
      [{ edit: 'open', featureId: 'f1' }, 'open_edit'],
      [{ edit: 'close' }, 'close_edit'],
      [{ edit: 'other' }, 'invalid-step'],
    ] as const) {
      const refused = await runDrawing({
        doc: base.doc,
        sources: new Map(),
        steps: [step as unknown as DrawingScriptStep],
      })
      expect(refused.ok).toBe(false)
      expect(refused.steps).toHaveLength(1)
      expect(refused.steps[0]).toMatchObject({
        kind: 'edit',
        id,
        ok: false,
        error: { code: 'unsupported' },
      })
      expect(refused.docHash).toBe(base.docHash)
    }
  })
})
