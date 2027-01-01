// @vitest-environment node
//
// The first real drawing slice end to end: a box-hole part in an in-memory
// workspace, a drawing built through the document mutation surface, every view
// projected by the real OCC kernel through the host, and the exported sheet
// compared byte for byte with step 5's A3 golden. Then the part's hole diameter
// is edited and exactly one source job must run and change the SVG.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, openDrawingSession, type DrawingSession } from '../session'
import { saveDrawingYaml } from '../persist'
import { createProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { fixtureSpecs, installProjectionKernel, oc, plateWithHole, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()
const golden = readFileSync(
  fileURLToPath(new URL('../../../../drawing-core/tests/golden/a3.svg', import.meta.url)),
  'utf8',
)


class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Bracket.yaml',
      kind: 'document',
      name: 'Bracket',
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(text),
    }
  }

  setText(text: string): void {
    this.text = text
    this.entry = { ...this.entry, contentHash: sha256Hex(text) }
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [this.entry]
  }

  async readEntry(): Promise<WorkspaceEntry> {
    return { ...this.entry, text: this.text }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

function partText(diameter: number): string {
  const spec = plateWithHole(10)
  const features = (spec.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'hole') return feature
    const hole = feature.hole as Record<string, unknown>
    return { ...feature, hole: { ...hole, diameter } }
  })
  return stringifyYaml({ kind: 'part', features })
}

function baseView(id: string, at: [number, number], named: string) {
  return {
    type: 'add_base_view',
    id,
    sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named },
    at,
  }
}

function projected(id: string, parent: string, from: string, offset: number) {
  return { type: 'add_projected_view', id, parent: `@${parent}`, from, offset }
}

describeReal('drawing editor end to end (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('exports the A3 golden and reprojects on one hole-diameter edit', async () => {
    const workspace = new MemoryWorkspace(partText(8))
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const execute = (mutation: unknown): void => {
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(result.message)
    }

    for (const [field, value] of [
      ['title', 'A&B Bracket'],
      ['number', 'DWG-001'],
      ['revision', 'A'],
      ['material', 'Steel'],
      ['drawn_by', 'AB'],
      ['checked_by', 'CD'],
      ['subtitle', 'Left hand'],
      ['surface_finish', 'Ra 3.2'],
      ['approved_by', 'EF'],
      ['tolerances', 'ISO 2768-mK'],
    ] as const) {
      execute({ type: 'set_title_block_field', target: '@s1', field, value })
    }
    execute(baseView('v1', [160, 180], 'front'))
    execute(projected('v2', 'v1', 'above', 90))
    execute(projected('v3', 'v1', 'right', 100))
    execute(baseView('v4', [330, 180], 'iso'))
    execute({ type: 'add_text', id: 'n1', attach: { view: '@v1' }, at: [-40, -30], text: 'DEBURR ALL EDGES' })
    expect(saveDrawingYaml(session.handle)).toContain('kind: drawing')

    let jobs = 0
    const projector = async (job: ProjectionJob) => {
      jobs++
      const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
      const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale)
      return reply === null ? null : {
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes,
      }
    }

    const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
    await host.refresh()
    expect(jobs).toBe(1)
    expect(host.state().errors.size).toBe(0)
    expect(session.handle.exportSvg('s1')).toBe(golden)

    jobs = 0
    workspace.setText(partText(12))
    await host.refresh()
    expect(jobs).toBe(1)
    const edited = session.handle.exportSvg('s1')
    expect(edited).not.toBe(golden)
    expect(edited).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm"')
    session.dispose()
  })

  it('draws a filleted part\'s tangent lines with no choice stored, and again after a reopen', async () => {
    const spec = (await fixtureSpecs())['fillet-block']!.spec
    const workspace = new MemoryWorkspace(stringifyYaml({ kind: 'part', ...spec }))
    const projector = async (job: ProjectionJob) => {
      const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale)
      return reply === null ? null : {
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes,
      }
    }
    const sheetOf = async (session: DrawingSession): Promise<string> => {
      const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
      await host.refresh()
      expect(host.state().errors.size).toBe(0)
      return session.handle.exportSvg('s1')
    }
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    // All six sides: the rounded edge faces at least one of them.
    for (const [index, named] of ['front', 'right', 'back', 'left', 'top', 'bottom'].entries()) {
      const result = session.execute(baseView(`v${index + 1}`, [40 + 50 * index, 180], named))
      if (!result.ok) throw new Error(result.message)
    }
    const unset = await sheetOf(session)
    const yaml = saveDrawingYaml(session.handle)
    expect(yaml).not.toContain('tangent_edges')

    const reopened = openDrawingSession(yaml)
    if (!reopened.ok) throw new Error(reopened.message)
    expect(await sheetOf(reopened.session)).toBe(unset)
    reopened.session.dispose()

    const chosen = async (value: string): Promise<string> => {
      for (let index = 1; index <= 6; index++) {
        const result = session.execute({ type: 'set_view_field', target: `@v${index}`, field: 'tangent_edges', value })
        if (!result.ok) throw new Error(result.message)
      }
      return sheetOf(session)
    }
    expect(await chosen('thin')).toBe(unset)
    const hidden = await chosen('hidden')
    expect(hidden.length).toBeLessThan(unset.length)
    session.dispose()
  })
})
