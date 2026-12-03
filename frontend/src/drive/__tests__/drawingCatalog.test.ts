// @vitest-environment node
// The generated mutation catalog is documentation the drive and MCP serve, so
// every row must stay executable. The examples run in order on one default
// drawing, which lets later examples name what earlier ones created.

import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm, newDrawing } from '@/drawing/engine'
import { installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { callTool, createDrawingMcpOps } from './drawingMcpOps'
import { boxHolePart } from './drawingFixtures'

interface CatalogRow {
  type: string
  description: string
  schema: Record<string, unknown>
  example: Record<string, unknown>
}

interface Catalog {
  format: number
  $defs: Record<string, unknown>
  mutations: CatalogRow[]
}

const catalog = JSON.parse(
  readFileSync(new URL('../generated/drawingMutations.json', import.meta.url), 'utf8'),
) as Catalog

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip

describeWasm('drawing mutation catalog', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('has one documented, schematised row per mutation', () => {
    expect(catalog.format).toBe(1)
    expect(catalog.mutations).toHaveLength(14)
    expect(Object.keys(catalog.$defs).length).toBeGreaterThan(0)
    for (const row of catalog.mutations) {
      expect(row.description.length).toBeGreaterThan(0)
      expect(typeof row.schema).toBe('object')
      expect(row.example.type).toBe(row.type)
    }
  })

  it('executes every example on a default drawing', () => {
    const result = newDrawing('iso')
    if (!result.ok) throw new Error(result.message)
    const handle = result.handle
    for (const row of catalog.mutations) {
      const applied = handle.execute(row.example)
      expect(applied.ok, `${row.type}: ${applied.ok ? '' : applied.message}`).toBe(true)
    }
    expect(handle.doc().features).toHaveLength(4)
    expect(handle.doc().features.map(feature => feature.kind)).toEqual([
      'sheet',
      'sheet',
      'base_view',
      'projected_view',
    ])
    handle.dispose()
  })
})

const describeReal = wasm && oc && solveBytes ? describe : describe.skip

describeReal('drawing mutation catalog through MCP run', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('runs every example green in one MCP run call', async () => {
    const { documents, server } = createDrawingMcpOps()
    const partHash = documents.put(boxHolePart())
    const payload = await callTool(server, 'run', {
      kind: 'drawing',
      sources: { 'part-demo': partHash },
      steps: catalog.mutations.map(row => ({ mutation: row.example })),
    })
    expect(payload.ok).toBe(true)
    expect(payload.error).toBeUndefined()
    expect((payload.steps as Array<{ ok: boolean }>).every(step => step.ok)).toBe(true)
    expect(typeof payload.docHash).toBe('string')
    expect(payload.views).toHaveLength(1)
  }, 180_000)
})
