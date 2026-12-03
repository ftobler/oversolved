// @vitest-environment node
//
// The drawing kind over the real MCP stdio server and its kernel worker: run a
// part and a drawing by docHash, measure it, export the Rust SVG, and read both
// drawing resources. This is the entry-script wiring the in-process suites do
// not cover.

import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { plateWithHole } from '@/kernel/drawing/__tests__/projectTestUtils'
import { errorPayload, spawnMcp, TMP_DIR, toolPayload } from './mcpStdioClient'

const OUT = path.join(TMP_DIR, 'drawing-mcp-probe')
const oc = occInstalled()
const solveBytes = loadSolver()
const [major, minor] = process.versions.node.split('.').map(Number)
const strip = major > 22 || (major === 22 && minor >= 6)

describe.skipIf(!oc || !solveBytes || !strip)('drawing over the real MCP server', () => {
  it('runs, measures, exports and serves drawing resources', async () => {
    mkdirSync(OUT, { recursive: true })
    const client = spawnMcp()
    try {
      await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'probe', version: '0' } })
      const part = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { doc: { version: 1, kind: 'part', features: plateWithHole(10).features }, steps: [] },
      }))
      expect(part.ok).toBe(true)
      const run = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: {
          kind: 'drawing',
          sources: { 'part-1': part.docHash },
          steps: [
            { mutation: { type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'iso' }, at: [150, 150] } },
          ],
        },
      }))
      expect(run.ok, JSON.stringify(run)).toBe(true)
      expect((run.views as unknown[]).length).toBe(1)
      const measure = toolPayload(await client.request('tools/call', {
        name: 'measure', arguments: { kind: 'drawing', docHash: run.docHash, sources: { 'part-1': part.docHash } },
      }))
      expect(measure.ok).toBe(true)
      expect((measure.views as Array<{ frame: unknown }>)[0].frame).toBeDefined()
      const file = path.join(OUT, 'probe.svg')
      const exported = toolPayload(await client.request('tools/call', {
        name: 'export', arguments: { kind: 'drawing', docHash: run.docHash, sources: { 'part-1': part.docHash }, format: 'svg', out: file },
      }))
      expect(exported.ok, JSON.stringify(exported)).toBe(true)
      expect(readFileSync(file, 'utf8')).toContain('<svg')
      const schema = await client.request('resources/read', { uri: 'oversolved://schema/drawing-document' })
      expect((schema.result as { contents: Array<{ text: string }> }).contents[0].text).toContain('DrawingDoc')
      const catalog = await client.request('resources/read', { uri: 'oversolved://catalog/drawing-mutations' })
      expect((catalog.result as { contents: Array<{ text: string }> }).contents[0].text).toContain('add_base_view')
      const commands = toolPayload(await client.request('tools/call', { name: 'commands', arguments: { kind: 'drawing' } }))
      expect((commands.commands as unknown[]).length).toBeGreaterThan(5)
      const mutations = toolPayload(await client.request('tools/call', { name: 'mutations', arguments: { family: 'drawing', type: 'add_sheet' } }))
      expect((mutations.mutations as Array<{ type: string }>)[0].type).toBe('add_sheet')
      const refusal = errorPayload(await client.request('tools/call', { name: 'select', arguments: { docHash: run.docHash, selector: { kind: 'edge' } } }))
      expect(refusal.error).toContain('drawing')
    } finally {
      client.close()
    }
  }, 180_000)
})
