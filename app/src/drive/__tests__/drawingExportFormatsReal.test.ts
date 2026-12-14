// @vitest-environment node
//
// The MCP export's PDF and DXF paths write real files over the stdio server.
// The bytes must carry their format's signature: a PDF starts `%PDF-1.4`, a
// DXF is AC1015. The drawing is built from the same plate-with-hole part as the
// rest of the drawing suite.

import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { plateWithHole } from '@/kernel/drawing/__tests__/projectTestUtils'
import { spawnMcp, TMP_DIR, toolPayload } from './mcpStdioClient'

const OUT = path.join(TMP_DIR, 'drawing-export-formats')
const oc = occInstalled()
const solveBytes = loadSolver()
const [major, minor] = process.versions.node.split('.').map(Number)
const strip = major > 22 || (major === 22 && minor >= 6)

describe.skipIf(!oc || !solveBytes || !strip)('drawing export formats over MCP', () => {
  it('writes a PDF 1.4 and an AC1015 DXF', async () => {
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
            {
              mutation: {
                type: 'add_base_view', id: 'v1', sheet: '@s1',
                source: { doc_id: 'part-1', kind: 'part' },
                orientation: { named: 'front' }, at: [160, 180],
              },
            },
            {
              mutation: { type: 'add_sheet', size: 'A4', orientation: 'portrait', scale: [1, 1] },
            },
          ],
        },
      }))
      expect(run.ok, JSON.stringify(run)).toBe(true)

      const pdfFile = path.join(OUT, 'probe.pdf')
      const pdf = toolPayload(await client.request('tools/call', {
        name: 'export',
        arguments: {
          kind: 'drawing', docHash: run.docHash, sources: { 'part-1': part.docHash },
          format: 'pdf', out: pdfFile,
        },
      }))
      expect(pdf.ok, JSON.stringify(pdf)).toBe(true)
      expect(pdf.format).toBe('pdf')
      expect(pdf.file_unit).toBe('pt')
      const pdfBytes = readFileSync(pdfFile)
      expect(pdfBytes.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4')
      const pdfText = pdfBytes.toString('latin1')
      expect(pdfText).toContain('/Count 2')
      expect(pdfText.match(/\/Type \/Page /g)).toHaveLength(2)

      const dxfFile = path.join(OUT, 'probe.dxf')
      const dxf = toolPayload(await client.request('tools/call', {
        name: 'export',
        arguments: {
          kind: 'drawing', docHash: run.docHash, sources: { 'part-1': part.docHash },
          format: 'dxf', sheet: 's1', out: dxfFile,
        },
      }))
      expect(dxf.ok, JSON.stringify(dxf)).toBe(true)
      expect(dxf.format).toBe('dxf')
      expect(dxf.sheet).toBe('s1')
      expect(dxf.file_unit).toBe('mm')
      const text = readFileSync(dxfFile, 'utf8')
      expect(text).toContain('$ACADVER\n1\nAC1015\n')
      expect(text).toContain('2\nVISIBLE\n')
    } finally {
      await client.close()
    }
  }, 180_000)
})
