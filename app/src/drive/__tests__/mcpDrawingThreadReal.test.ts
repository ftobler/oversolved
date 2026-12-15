// @vitest-environment node
//
// The headless drawing drive projects a tapped part the same way the app does,
// so its DXF export carries the thread representation: the front view looks into
// the bore, and ISO draws the major diameter as a thin three-quarter arc.

import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { threadedPlate } from '@/kernel/drawing/__tests__/projectTestUtils'
import { spawnMcp, TMP_DIR, toolPayload } from './mcpStdioClient'

const OUT = path.join(TMP_DIR, 'drawing-thread')
const oc = occInstalled()
const solveBytes = loadSolver()
const [major, minor] = process.versions.node.split('.').map(Number)
const strip = major > 22 || (major === 22 && minor >= 6)

describe.skipIf(!oc || !solveBytes || !strip)('drawing thread representation over MCP', () => {
  it('exports the thread arc on the THIN layer', async () => {
    mkdirSync(OUT, { recursive: true })
    const client = spawnMcp()
    try {
      await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'probe', version: '0' },
      })
      const part = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { doc: { version: 1, kind: 'part', features: threadedPlate().features }, steps: [] },
      }))
      expect(part.ok, JSON.stringify(part)).toBe(true)
      const run = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: {
          kind: 'drawing',
          returnDoc: true,
          sources: { 'part-1': part.docHash },
          steps: [{
            mutation: {
              type: 'add_base_view', id: 'v1', sheet: '@s1',
              source: { doc_id: 'part-1', kind: 'part' },
              orientation: { named: 'front' }, at: [160, 180],
            },
          }],
        },
      }))
      expect(run.ok, JSON.stringify(run)).toBe(true)
      const file = path.join(OUT, 'probe.dxf')
      const exported = toolPayload(await client.request('tools/call', {
        name: 'export',
        arguments: {
          kind: 'drawing', docHash: run.docHash, sources: { 'part-1': part.docHash },
          format: 'dxf', sheet: 's1', out: file,
        },
      }))
      expect(exported.ok, JSON.stringify(exported)).toBe(true)
      const text = readFileSync(file, 'utf8')
      expect(text).toMatch(/0\nARC\n(?:.*\n){0,12}?8\nTHIN\n/)
    } finally {
      await client.close()
    }
  }, 120_000)
})
