// @vitest-environment node
// The generated mutation catalog is documentation the drive and MCP serve, so
// every row must stay executable. The examples run in order on one default
// drawing, which lets later examples name what earlier ones created.

import { readFileSync } from 'node:fs'

import { beforeAll, describe, expect, it } from 'vitest'

import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm, newDrawing } from '@/drawing/engine'
import { oc, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import { drawingCommandCatalog } from '../headlessDrawing'
import { filterDrawingCatalog } from '../drawingCatalog'
import { spawnMcp, toolPayload } from './mcpStdioClient'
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
    expect(catalog.mutations).toHaveLength(29)
    expect(Object.keys(catalog.$defs).length).toBeGreaterThan(0)
    for (const row of catalog.mutations) {
      expect(row.description.length).toBeGreaterThan(0)
      expect(typeof row.schema).toBe('object')
      expect(row.example.type).toBe(row.type)
    }
  })

  it('executes every example on a default drawing', () => {
    const result = newDrawing()
    if (!result.ok) throw new Error(result.message)
    const handle = result.handle
    for (const row of catalog.mutations) {
      const applied = handle.execute(row.example)
      expect(applied.ok, `${row.type}: ${applied.ok ? '' : applied.message}`).toBe(true)
    }
    expect(handle.doc().features).toHaveLength(12)
    expect(handle.doc().features.map(feature => feature.kind)).toEqual([
      'sheet',
      'sheet',
      'base_view',
      'projected_view',
      'section_view',
      'detail_view',
      'local_cut',
      'text',
      'dimension',
      'centre_mark',
      'base_view',
      'local_cut',
    ])
    // The duplicate copied its base view with the local cut in it, 20 mm right
    // and down of v1's moved position [150, 160].
    const copy = handle.doc().features.find(feature => feature.id === 'v5')
    expect(copy?.kind === 'base_view' && copy.base_view.at).toEqual([170, 140])
    handle.dispose()
  })

  it('reports add_base_view enabled because a drawing has source parts', () => {
    const row = drawingCommandCatalog().find(command => command.id === 'add_base_view')
    expect(row?.enabled).toBe(true)
  })

  it('serves index rows as type and summary', () => {
    const filtered = filterDrawingCatalog({ type: 'add_sheet', detail: 'index' })
    expect(filtered.ok).toBe(true)
    if (!filtered.ok) throw new Error(filtered.error)
    expect(filtered.payload).toEqual({
      mutations: [{ type: 'add_sheet', summary: expect.any(String) }],
    })
  })
})

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number)
const stripTypes = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 6)
const describeReal = wasm && oc && solveBytes && stripTypes ? describe : describe.skip

describeReal('drawing mutation catalog through MCP run', () => {
  it('runs every example green in one MCP run call through the real server', async () => {
    const client = spawnMcp()
    try {
      await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'drawingCatalog', version: '0' },
      })
      const part = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { doc: boxHolePart(), steps: [] },
      }))
      expect(part.ok).toBe(true)
      const payload = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: {
          kind: 'drawing',
          sources: { 'part-demo': part.docHash },
          steps: catalog.mutations.map(row => ({ mutation: row.example })),
        },
      }))
      expect(payload.ok).toBe(true)
      expect(payload.error).toBeUndefined()
      expect((payload.steps as Array<{ ok: boolean }>).every(step => step.ok)).toBe(true)
      expect(typeof payload.docHash).toBe('string')
      // The headless path shares the mutation: the duplicate v5 projects as a
      // view of its own (v2 is hidden by an earlier example).
      expect((payload.views as Array<{ view: string }>).map(row => row.view)).toEqual(['v1', 'v3', 'v5'])
    } finally {
      await client.close()
    }
  }, 180_000)
})
