// @vitest-environment node
//
// The drawing's DXF round trip through the project's own importer. The importer
// refuses SOLID and a partial ELLIPSE, and a real drawing carries both (filled
// arrowheads and ellipse arcs on the annotation layer), so the writer's layer
// filter exports only the VISIBLE profile layer. That layer of the box-hole
// front view is lines and full circles, which the importer reads back without a
// lossy conversion.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installDrawingWasm } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import {
  installProjectionKernel,
  oc,
  plateWithHole,
  solveBytes,
  uninstallProjectionKernel,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import { loadPartDoc } from '@/persistence/docSchema'
import type { PartDoc } from '@/types/cad'
import { parseDxfProfile } from '@/utils/dxfImport'
import { createHeadlessDrawing, memoryProjectionCache } from '@/drive/headlessDrawing'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

function boxHolePart(): PartDoc {
  const loaded = loadPartDoc(plateWithHole(10), { name: 'box-hole' })
  if (!loaded.ok) throw new Error(loaded.error.message)
  return loaded.doc
}

describeReal('drawing DXF round trip (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })

  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('imports the VISIBLE layer as its lines and full circles', async () => {
    const sources = new Map([['part-1', boxHolePart()]])
    const session = createHeadlessDrawing({
      doc: null,
      standard: 'iso',
      sources,
      cache: memoryProjectionCache(),
    })
    try {
      const run = await session.run([
        {
          mutation: {
            type: 'add_base_view', id: 'v1', sheet: '@s1',
            source: { doc_id: 'part-1', kind: 'part' },
            orientation: { named: 'front' }, at: [160, 180],
          },
        },
      ])
      expect(run.ok, run.summary).toBe(true)

      await session.refresh()
      const svg = session.handle.render('interactive').map(group => group.svg).join('\n')
      const lines = (svg.match(/<line[^>]*class="visible"/g) ?? []).length
      const circles = (svg.match(/<circle[^>]*class="visible"/g) ?? []).length
      expect(lines + circles).toBeGreaterThan(0)

      const exported = await session.exportDxf('s1', ['VISIBLE'])
      expect(exported.ok, exported.error).toBe(true)
      expect(exported.format).toBe('dxf')
      const text = new TextDecoder().decode(exported.bytes)
      const profile = parseDxfProfile(text, 'mm')

      expect(profile.entities).toHaveLength(lines + circles)
      expect(profile.entities.every(entity => entity.kind === 'line' || entity.kind === 'circle')).toBe(true)
      expect(profile.layers).toEqual({ VISIBLE: lines + circles })
      expect(profile.skipped['SOLID']).toBeUndefined()
      expect(profile.skipped['ELLIPSE']).toBeUndefined()
    } finally {
      session.dispose()
    }
  }, 180_000)
})
