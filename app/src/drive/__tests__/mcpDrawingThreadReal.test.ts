// @vitest-environment node
//
// The headless drawing drive projects a tapped part the same way the app does,
// so its DXF export carries the thread representation: the front view looks into
// the bore, and ISO draws the major diameter as a thin three-quarter arc. An
// isometric view shows that arc as an ellipse on every mouth it can see.

import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { extrude, rectSketch, threadedPlate } from '@/kernel/drawing/__tests__/projectTestUtils'
import { spawnMcp, TMP_DIR, toolPayload } from './mcpStdioClient'

const OUT = path.join(TMP_DIR, 'drawing-thread')
const oc = occInstalled()
const solveBytes = loadSolver()
const [major, minor] = process.versions.node.split('.').map(Number)
const strip = major > 22 || (major === 22 && minor >= 6)

type Dict = Record<string, unknown>

/** The DXF of one base view of a part, exported over MCP. */
async function viewDxf(features: Dict[], named: 'front' | 'iso'): Promise<string> {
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
      arguments: { doc: { version: 1, kind: 'part', features }, steps: [] },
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
            orientation: { named }, at: [160, 180],
          },
        }],
      },
    }))
    expect(run.ok, JSON.stringify(run)).toBe(true)
    const file = path.join(OUT, `${named}.dxf`)
    const exported = toolPayload(await client.request('tools/call', {
      name: 'export',
      arguments: {
        kind: 'drawing', docHash: run.docHash, sources: { 'part-1': part.docHash },
        format: 'dxf', sheet: 's1', out: file,
      },
    }))
    expect(exported.ok, JSON.stringify(exported)).toBe(true)
    return readFileSync(file, 'utf8')
  } finally {
    await client.close()
  }
}

/** Two walls 10 thick and 40 apart along z on a spine at the left, each tapped
 *  through by one hole and its mirror, on one axis. */
function tappedBracket(): Dict[] {
  const hole = (threadedPlate().features as Dict[])[3]!
  return [
    rectSketch('sk1', 40, 30),
    { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 60, direction: 'reverse', operation: 'new' } },
    // A top-plane sketch's v is -z.
    rectSketch('skGap', 36, 40, '@builtin_plane_top', { offsetX: 5, offsetY: 10 }),
    extrude('skGap', 'ex2', 30, 'cut'),
    (threadedPlate().features as Dict[])[2]!,
    { ...hole, hole: { ...(hole.hole as Dict), thread_depth: undefined } },
    { id: 'pl', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: -30 } },
    { id: 'm1', kind: 'mirror', mirror: { subject: 'feature', source_features: ['@h1'], plane: '@pl' } },
  ]
}

const thin = (dxf: string, entity: string): number =>
  [...dxf.matchAll(new RegExp(`\\n0\\n${entity}\\n(?:.*\\n){0,12}?8\\nTHIN\\n`, 'g'))].length

describe.skipIf(!oc || !solveBytes || !strip)('drawing thread representation over MCP', () => {
  it('exports the thread arc on the THIN layer', async () => {
    expect(thin(await viewDxf(threadedPlate().features as Dict[], 'front'), 'ARC')).toBe(1)
  }, 120_000)

  it('draws the thread of both walls of a bracket in an isometric view', async () => {
    expect(thin(await viewDxf(tappedBracket(), 'iso'), 'ELLIPSE')).toBe(2)
  }, 120_000)
})
