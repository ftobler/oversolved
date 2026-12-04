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
import type { DrawingDoc } from '@/types/generated/drawing'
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
          returnDoc: true,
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
      const index = toolPayload(await client.request('tools/call', {
        name: 'mutations', arguments: { family: 'drawing', type: 'add_sheet', detail: 'index' },
      }))
      expect((index.mutations as Array<Record<string, unknown>>)[0]).toEqual({
        type: 'add_sheet',
        summary: expect.any(String),
      })
      const refusal = errorPayload(await client.request('tools/call', { name: 'select', arguments: { docHash: run.docHash, selector: { kind: 'edge' } } }))
      expect(refusal.error).toContain('drawing')

      const withDetail = errorPayload(await client.request('tools/call', {
        name: 'measure', arguments: { kind: 'drawing', docHash: run.docHash, detail: 'summary', sources: { 'part-1': part.docHash } },
      }))
      expect(withDetail.error).toContain('detail applies')
      const withFiles = errorPayload(await client.request('tools/call', {
        name: 'run', arguments: { kind: 'drawing', steps: [], files: [{ id: 'f', path: 'tmp/nope.step' }] },
      }))
      expect(withFiles.error).toContain('field "files"')
      const withZip = errorPayload(await client.request('tools/call', {
        name: 'run', arguments: { kind: 'drawing', steps: [], out: path.join(OUT, 'drawing.zip') },
      }))
      expect(withZip.error).toContain('workspace zip needs an assembly')

      const unknown = errorPayload(await client.request('tools/call', {
        name: 'run', arguments: { kind: 'drawing', steps: [], sources: { 'part-1': 'deadbeef' } },
      }))
      expect(unknown.error).toContain('sources.part-1')
      const drawingSource = errorPayload(await client.request('tools/call', {
        name: 'run', arguments: { kind: 'drawing', steps: [], sources: { 'part-1': run.docHash } },
      }))
      expect(drawingSource.error).toContain('drawing cannot be a part source')
      const assembly = toolPayload(await client.request('tools/call', {
        name: 'run', arguments: {
          kind: 'assembly',
          parts: { 'part-1': part.docHash },
          steps: [{ mutation: { type: 'add_part', handle: 'top', part: 'part-1', fixed: true } }],
        },
      }))
      expect(assembly.ok, JSON.stringify(assembly)).toBe(true)
      const withAssembly = structuredClone(run.doc) as DrawingDoc
      withAssembly.features.push({
        kind: 'base_view', id: 'v2',
        base_view: {
          sheet: '@s1', source: { doc_id: 'asm-1', kind: 'assembly' },
          orientation: { named: 'front' }, at: [260, 150],
        },
      })
      const assemblyDrawing = toolPayload(await client.request('tools/call', {
        name: 'run', arguments: {
          doc: withAssembly,
          steps: [],
          sources: { 'part-1': part.docHash, 'asm-1': assembly.docHash },
        },
      }))
      expect(assemblyDrawing.ok, JSON.stringify(assemblyDrawing)).toBe(true)
      expect((assemblyDrawing.views as unknown[]).length).toBe(2)
      const assemblyAsPart = errorPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { doc: run.doc, steps: [], sources: { 'part-1': assembly.docHash } },
      }))
      expect(assemblyAsPart.error).toContain('assembly, but the view projects a part')
      const orphan = structuredClone(run.doc) as { features: Array<Record<string, unknown>> }
      orphan.features.push({
        kind: 'base_view', id: 'v2',
        base_view: {
          sheet: '@s1', source: { doc_id: 'missing', kind: 'part' },
          orientation: { named: 'front' }, at: [100, 100],
        },
      })
      const unbound = errorPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { doc: orphan, steps: [], sources: { 'part-1': part.docHash } },
      }))
      expect(unbound.error).toContain('unbound source')
      expect(unbound.error).toContain('missing')
    } finally {
      await client.close()
    }
  }, 180_000)
})
