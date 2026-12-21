// @vitest-environment node
//
// A dimensioned drawing over the real OCC kernel: the box-hole plate is bound
// as a source, its hole and width are dimensioned, and a hole edit must move
// the diameter value while the stored anchor refs stay put. Suppressing the
// hole turns only that dimension red; unsuppressing it brings it back.

import { beforeAll, describe, expect, it } from 'vitest'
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
import { installProjectionKernel, oc, plateWithHole, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { Anchor } from '@/types/generated/drawing'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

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

function partText(diameter: number, suppressed = false): string {
  const spec = plateWithHole(10)
  const features = (spec.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'hole') return feature
    const hole = feature.hole as Record<string, unknown>
    return {
      ...feature,
      ...(suppressed ? { suppressed: true } : {}),
      hole: { ...hole, diameter },
    }
  })
  return stringifyYaml({ kind: 'part', features })
}

function anchorsOf(
  session: { handle: { selectAnchors: (view: string, predicate: object) => Anchor[] | { error: string } | null } },
  view: string,
  predicate: object,
): Anchor[] {
  const selection = session.handle.selectAnchors(view, predicate)
  if (selection === null) throw new Error(`the view "${view}" has no projection`)
  if (!Array.isArray(selection)) throw new Error(selection.error)
  return selection
}

function rectangleSketchAnchor(anchors: Anchor[]): Anchor {
  const anchor = anchors[0]
  if (anchor === undefined) throw new Error('the fixture has no matching anchor')
  return anchor
}

describeReal('a dimension follows its part (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('keeps its anchors and reads the new hole, and only that one goes red on suppress', async () => {
    const workspace = new MemoryWorkspace(partText(6))
    const opened = newDrawingSession('iso', { seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const execute = (mutation: unknown): void => {
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(result.message)
    }
    execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [160, 180],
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
    expect(host.state().errors.size).toBe(0)

    const hole = rectangleSketchAnchor(
      anchorsOf(session, 'v1', { source: 'circle', radius: 3 }),
    )
    const left = rectangleSketchAnchor(
      anchorsOf(session, 'v1', { source: 'edge', orientation: 'vertical', extreme: 'x_min' }),
    )
    const right = rectangleSketchAnchor(
      anchorsOf(session, 'v1', { source: 'edge', orientation: 'vertical', extreme: 'x_max' }),
    )
    host.seedAnchors('v1', [hole.ref, left.ref, right.ref])
    execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'diameter',
      a: hole, text_at: [50, 20],
    })
    execute({
      type: 'add_dimension', id: 'd2', view: '@v1', kind: 'linear', along: 'view_x',
      a: left, b: right, text_at: [20, -20],
    })
    const rows = () => session.handle.dimensions()
    const values = () => Object.fromEntries(rows().map(row => [row.id, row.value]))
    expect(values()).toEqual({ d1: 6, d2: 40 })
    expect(rows().every(row => row.status === 'ok')).toBe(true)

    const storedRefs = (): string[] => session.doc().features
      .filter(feature => feature.kind === 'dimension')
      .map(feature => feature.kind === 'dimension' ? `${feature.dimension.a.ref}|${feature.dimension.b?.ref ?? ''}` : '')
    const before = storedRefs()

    workspace.setText(partText(8))
    await host.refresh()
    expect(values()).toEqual({ d1: 8, d2: 40 })
    expect(storedRefs()).toEqual(before)

    workspace.setText(partText(8, true))
    await host.refresh()
    const lost = rows().find(row => row.id === 'd1')
    expect(lost?.status).toBe('error')
    expect(rows().find(row => row.id === 'd1')?.message).toContain('lost its reference')
    expect(rows().find(row => row.id === 'd2')?.status).toBe('ok')
    expect(values().d2).toBe(40)

    workspace.setText(partText(8))
    await host.refresh()
    expect(rows().every(row => row.status === 'ok')).toBe(true)
    expect(values()).toEqual({ d1: 8, d2: 40 })
    session.dispose()
  }, 180_000)
})
