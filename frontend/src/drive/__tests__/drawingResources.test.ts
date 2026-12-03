// @vitest-environment node
//
// The two drawing resources serve the generated files byte for byte, and the
// doc template serves a drawing under its Rust engine hash.

import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { DRAWING_MUTATION_CATALOG_URI } from '@/drive/drawingCatalog'
import { DRAWING_DOC_SCHEMA_URI } from '@/persistence/drawingDocSchema'
import { callTool, createDrawingMcpOps } from './drawingMcpOps'

const docWasm = loadDocWasmNode()
const describeWasm = docWasm ? describe : describe.skip

const schemaFile = readFileSync(new URL('../../persistence/generated/drawingDocSchema.json', import.meta.url), 'utf8')
const catalogFile = readFileSync(new URL('../generated/drawingMutations.json', import.meta.url), 'utf8')

async function readResource(
  server: ReturnType<typeof createDrawingMcpOps>['server'],
  uri: string,
): Promise<string> {
  const response = await server.handle({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri } })
  if (response === null || 'error' in response) throw new Error(JSON.stringify(response))
  const contents = (response.result as { contents: Array<{ text: string }> }).contents
  return contents[0].text
}

describeWasm('drawing MCP resources', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
  })

  it('serves both generated files byte for byte', async () => {
    const { server } = createDrawingMcpOps()
    expect(await readResource(server, DRAWING_DOC_SCHEMA_URI)).toBe(schemaFile)
    expect(await readResource(server, DRAWING_MUTATION_CATALOG_URI)).toBe(catalogFile)
  })

  it('serves a drawing under its docHash', async () => {
    const { server } = createDrawingMcpOps()
    const run = await callTool(server, 'run', { kind: 'drawing', steps: [] })
    expect(run.ok).toBe(true)
    const hash = run.docHash as string
    const text = await readResource(server, `oversolved://doc/${hash}`)
    const doc = JSON.parse(text) as { kind: string; features: Array<{ kind: string }> }
    expect(doc.kind).toBe('drawing')
    expect(doc.features.map(feature => feature.kind)).toEqual(['sheet'])
  })
})
