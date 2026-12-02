// @vitest-environment node
// YAML is the store's spelling; JSON is the engine's. The pair must round trip
// without moving a byte, and a bad file must be refused by the one validator.

import { beforeAll, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm, newDrawing, openDrawing } from '../engine'
import { drawingYamlToJson, saveDrawingYaml } from '../persist'

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip

describeWasm('drawing persistence', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  const handle = () => {
    const result = newDrawing('iso')
    if (!result.ok) throw new Error(result.message)
    return result.handle
  }

  it('round-trips YAML byte for byte', () => {
    const drawing = handle()
    drawing.execute({
      type: 'add_base_view',
      id: 'v1',
      sheet: '@s1',
      source: { doc_id: 'part-demo', kind: 'part' },
      orientation: { named: 'front' },
      at: [100, 100],
    })
    const yaml = saveDrawingYaml(drawing)
    const reopened = openDrawing(yaml)
    if (!reopened.ok) throw new Error(reopened.message)
    expect(saveDrawingYaml(reopened.handle)).toBe(yaml)
    expect(reopened.handle.hash()).toBe(drawing.hash())
    reopened.handle.dispose()
    drawing.dispose()
  })

  it('keeps the document kind in the payload', () => {
    const drawing = handle()
    const yaml = saveDrawingYaml(drawing)
    expect(yaml).toContain('kind: drawing')
    expect((parseYaml(yaml) as { kind: string }).kind).toBe('drawing')
    drawing.dispose()
  })

  it('refuses an unknown field by name', () => {
    const drawing = handle()
    const doc = JSON.parse(drawing.docJson()) as Record<string, unknown>
    doc.bogus = 1
    const opened = openDrawing(stringifyYaml(doc))
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.message).toContain('bogus')
    drawing.dispose()
  })

  it('refuses a future format', () => {
    const drawing = handle()
    const doc = JSON.parse(drawing.docJson()) as Record<string, unknown>
    doc.oversolved = 2
    const opened = openDrawing(stringifyYaml(doc))
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.message).toContain('newer')
    drawing.dispose()
  })

  it('refuses a YAML list that is not a document', () => {
    const result = drawingYamlToJson('- one\n- two\n')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('must be a YAML object')
  })

  it('refuses empty text', () => {
    const opened = openDrawing('')
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.message).toContain('must be a YAML object')
  })
})
