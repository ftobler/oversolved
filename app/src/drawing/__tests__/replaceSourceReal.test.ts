// @vitest-environment node
//
// Replacing the part a dimensioned view draws, over the real OCC kernel: the
// drawing twin of assemblyPartRebindReal. A copy of a part keeps its feature
// ids, so its dimensions carry over and read the copy; an unrelated part has
// none of them, so the dimensions stay drawn as last measured, in error.

import { beforeAll, beforeEach, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { projectViews } from '@/kernel/drawing/projectViews'
import {
  extrude, installProjectionKernel, oc, plateWithHole, rectSketch, solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { Anchor } from '@/types/generated/drawing'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, type DrawingSession } from '../session'
import { createProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'

const docWasm = loadDocWasmNode()

/** The 40 x 30 plate with its hole, or a copy of it at another width. */
function plate(width: number): string {
  const features = (plateWithHole(10).features as Array<Record<string, unknown>>)
    .map(feature => feature.id === 'sk1' ? rectSketch('sk1', width, 30) : feature)
  return stringifyYaml({ kind: 'part', features })
}

const TEXTS: Record<string, string> = {
  original: plate(40),
  copy: plate(50),
  // The same outline under other feature ids: what carries a dimension over is
  // the lineage, never matching geometry. It also keeps the view's centre, so
  // the last measured drawing can be compared as it stands.
  unrelated: stringifyYaml({
    kind: 'part', features: [rectSketch('other_sketch', 40, 30), extrude('other_sketch', 'other_extrude', 10)],
  }),
}

const entryOf = (id: string): EntryMeta => ({
  id, path: `documents/${id}.yaml`, kind: 'document', name: id, docKind: 'part', rev: 1,
  contentHash: sha256Hex(TEXTS[id]!),
})

const workspace = {
  listEntries: async (): Promise<EntryMeta[]> => Object.keys(TEXTS).map(entryOf),
  readEntry: async (id: string): Promise<WorkspaceEntry> => ({ ...entryOf(id), text: TEXTS[id]! }),
  resolveFile: async (): Promise<Uint8Array | undefined> => undefined,
}

const projector = async (job: ProjectionJob) => {
  const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
  const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale)
  return reply === null ? null : {
    projections: reply.projections, resolutions: reply.resolutions, notes: reply.notes,
  }
}

function execute(session: DrawingSession, mutation: unknown): void {
  const result = session.execute(mutation)
  if (!result.ok) throw new Error(result.message)
}

function firstAnchor(session: DrawingSession, predicate: object): Anchor {
  const anchors = session.handle.selectAnchors('v1', predicate)
  if (!Array.isArray(anchors) || anchors[0] === undefined) throw new Error(`no anchor: ${JSON.stringify(anchors)}`)
  return anchors[0]
}

/** A front view of the original with its width and its hole dimensioned. */
async function dimensionedDrawing() {
  const opened = newDrawingSession({ seed: 7 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  execute(session, {
    type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'original', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
  await host.refresh()
  const left = firstAnchor(session, { source: 'edge', orientation: 'vertical', extreme: 'x_min' })
  const right = firstAnchor(session, { source: 'edge', orientation: 'vertical', extreme: 'x_max' })
  const hole = firstAnchor(session, { source: 'circle', radius: 4 })
  host.seedAnchors('v1', [left.ref, right.ref, hole.ref])
  execute(session, {
    type: 'add_dimension', id: 'width', view: '@v1', kind: 'linear', along: 'view_x',
    a: left, b: right, text_at: [20, -20],
  })
  execute(session, { type: 'add_dimension', id: 'bore', view: '@v1', kind: 'diameter', a: hole, text_at: [50, 20] })
  const replaceWith = async (docId: string) => {
    execute(session, {
      type: 'set_view_field', target: '@v1', field: 'source', value: { doc_id: docId, kind: 'part' },
    })
    await host.refresh()
    expect(host.state().errors.size).toBe(0)
  }
  const rows = () => Object.fromEntries(
    session.handle.dimensions().map(row => [row.id, { status: row.status, value: row.value }]),
  )
  // The text and the arrows. Extension lines are left out: a lost edge has no
  // near end any more, so they reach to the measured point instead.
  const drawn = (id: string): string => {
    const group = session.handle.render('interactive').find(candidate => candidate.key === 'dimensions:v1')
    return [...(group?.svg ?? '').matchAll(new RegExp(`<(?:text|polygon)[^>]*data-pick="d:${id}"[^>]*>[^<]*`, 'g'))]
      .map(match => match[0]).join('\n')
  }
  return { session, replaceWith, rows, drawn }
}

describeReal('replacing the part of a dimensioned view (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('keeps the dimensions on a copy and shows its changed length', async () => {
    const { session, replaceWith, rows } = await dimensionedDrawing()
    expect(rows()).toEqual({ width: { status: 'ok', value: 40 }, bore: { status: 'ok', value: 8 } })
    await replaceWith('copy')
    expect(rows()).toEqual({ width: { status: 'ok', value: 50 }, bore: { status: 'ok', value: 8 } })
    session.dispose()
  }, 180_000)

  it('keeps the dimensions drawn as last measured, in error, on an unrelated part', async () => {
    const { session, replaceWith, rows, drawn } = await dimensionedDrawing()
    const before = { width: drawn('width'), bore: drawn('bore') }
    expect(before.width).toContain('40')
    await replaceWith('unrelated')
    expect(rows()).toEqual({
      width: { status: 'error', value: undefined }, bore: { status: 'error', value: undefined },
    })
    expect({ width: drawn('width'), bore: drawn('bore') }).toEqual(before)

    // Replacing it back repairs them: nothing was rewritten or dropped.
    await replaceWith('original')
    expect(rows()).toEqual({ width: { status: 'ok', value: 40 }, bore: { status: 'ok', value: 8 } })
    session.dispose()
  }, 180_000)
})
