// @vitest-environment node
//
// A dimension anchored to two section cut curves: the outer top face and the
// hollow's inner top face of a shelled box. The value is the wall thickness and
// it follows a shell thickness edit, because a `SectionEdge` names the source
// face and reads that face's cut curve from the region table.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '../engine'
import { newDrawingSession } from '../session'
import { createProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { sourceTableForBody, type BodySourcePayload } from '@/kernel/drawing/sourceTables'
import { runEphemeralBuild } from '@/kernel/solveLocally'
import {
  installProjectionKernel,
  oc,
  rectSketch,
  extrude,
  solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()

function shellSpec(thickness: number): Record<string, unknown> {
  return {
    features: [
      rectSketch('sk1', 40, 30),
      extrude('sk1', 'ex1', 10),
      {
        id: 'sh1',
        kind: 'shell',
        shell: { faces: [], thickness, direction: 'inward', source_body: '@body_ex1' },
      },
    ],
  }
}

/** The outer top face and the hollow ceiling's face query, from real OCC. */
async function wallFaces(thickness: number): Promise<{ outer: string; inner: string }> {
  const result = await runEphemeralBuild(shellSpec(thickness), undefined, (built) => {
    const partId = Object.keys(built.response.bodies)[0]
    const part = (built.response.bodies as Record<string, BodySourcePayload>)[partId]
    const solved = built.store[partId]
    if (part === undefined || solved.shape === null) throw new Error('the shell body did not build')
    const solid = built.table.get<never>(solved.shape) as never
    const table = sourceTableForBody(built.oc, built.scope, solid, { ...part, id: partId }, 0)
    let outer = ''
    let inner = ''
    table.faceByCanon.forEach((render, canon) => {
      const fact = table.faceFacts[canon]
      if (fact === undefined || fact.surfaceType !== 'flatface' || fact.normal === null) return
      const [x, y] = fact.centroid
      const query = table.faceQueries[render]
      if (x > 19 && x < 21 && Math.abs(y - 30) < 0.01 && fact.normal[1] > 0.99) outer = query
      if (x > 19 && x < 21 && Math.abs(y - 28) < 0.01 && fact.normal[1] < -0.99) inner = query
    })
    return { outer, inner }
  })
  if (result === null) throw new Error('OCC unavailable')
  if (result.outer === '' || result.inner === '') {
    throw new Error(`the shell wall faces were not found: ${JSON.stringify(result)}`)
  }
  return result
}

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Shell.yaml',
      kind: 'document',
      name: 'Shell',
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

function partText(thickness: number): string {
  const spec = shellSpec(thickness)
  return stringifyYaml({ kind: 'part', features: spec.features })
}

describeReal('section anchors (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('reads the wall thickness across the cut and follows a shell edit', async () => {
    const faces = await wallFaces(2)
    const workspace = new MemoryWorkspace(partText(2))
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const execute = (mutation: unknown): void => {
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(result.message)
    }
    execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [140, 180],
    })
    execute({
      type: 'add_section_view', id: 'v2', parent: '@v1',
      line: { type: 'at', orientation: 'vertical', position: 0 },
      from: 'right', offset: 90,
    })
    execute({
      type: 'add_dimension', id: 'd1', view: '@v2', kind: 'linear', along: 'view_y',
      a: { ref: faces.outer, role: { section_edge: {} } },
      b: { ref: faces.inner, role: { section_edge: {} } },
      text_at: [20, 20],
    })

    const projector = async (job: ProjectionJob) => {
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
    expect(host.state().errors.size, JSON.stringify([...host.state().errors])).toBe(0)
    const rows = session.handle.dimensions()
    const row = rows.find(candidate => candidate.id === 'd1')
    expect(row?.status, JSON.stringify(rows)).toBe('ok')
    expect(row?.value).toBeCloseTo(2, 6)

    workspace.setText(partText(3))
    await host.refresh()
    const edited = session.handle.dimensions().find(candidate => candidate.id === 'd1')
    expect(edited?.status, JSON.stringify(session.handle.dimensions())).toBe('ok')
    expect(edited?.value).toBeCloseTo(3, 6)
    session.dispose()
  }, 300_000)
})
