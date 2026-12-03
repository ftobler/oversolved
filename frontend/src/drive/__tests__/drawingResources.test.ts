// @vitest-environment node
//
// The two drawing resources serve the generated files byte for byte, and the
// doc template serves a drawing under its Rust engine hash. The real stdio
// server is used so the op guards and resource routing are the shipped ones.

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { DRAWING_MUTATION_CATALOG_URI } from '@/drive/drawingCatalog'
import { DRAWING_DOC_SCHEMA_URI } from '@/persistence/drawingDocSchema'
import { spawnMcp, toolPayload } from './mcpStdioClient'

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number)
const stripTypes = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 6)
const docWasm = loadDocWasmNode()

const schemaFile = readFileSync(new URL('../../persistence/generated/drawingDocSchema.json', import.meta.url), 'utf8')
const catalogFile = readFileSync(new URL('../generated/drawingMutations.json', import.meta.url), 'utf8')

async function readResource(client: ReturnType<typeof spawnMcp>, uri: string): Promise<string> {
  const response = await client.request('resources/read', { uri })
  if (response.error !== undefined) throw new Error(response.error.message)
  const contents = (response.result as { contents: Array<{ text: string }> }).contents
  return contents[0].text
}

describe.skipIf(!stripTypes || !docWasm)('drawing MCP resources (real server)', () => {
  it('serves both generated files and a drawing by docHash', async () => {
    const client = spawnMcp()
    try {
      await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'drawingResources', version: '0' },
      })
      expect(await readResource(client, DRAWING_DOC_SCHEMA_URI)).toBe(schemaFile)
      expect(await readResource(client, DRAWING_MUTATION_CATALOG_URI)).toBe(catalogFile)
      const run = toolPayload(await client.request('tools/call', {
        name: 'run', arguments: { kind: 'drawing', steps: [] },
      }))
      expect(run.ok).toBe(true)
      const text = await readResource(client, `oversolved://doc/${String(run.docHash)}`)
      const doc = JSON.parse(text) as { kind: string; features: Array<{ kind: string }> }
      expect(doc.kind).toBe('drawing')
      expect(doc.features.map(feature => feature.kind)).toEqual(['sheet'])
    } finally {
      await client.close()
    }
  }, 120_000)
})
