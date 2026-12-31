// @vitest-environment node
//
// A section with ends through the whole loop, engine, host and real kernel: the
// picture stays put when an end moves, a dimension on it goes on measuring, a
// thread ends with it, and ends that leave nothing keep the last picture.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, type DrawingSession } from '../session'
import { createProjectionHost, type ProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
import {
  extrude,
  installProjectionKernel,
  oc,
  rectSketch,
  solveBytes,
  threadedPlate,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import type { Anchor, SectionEnds } from '@/types/generated/drawing'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()

/** A lug 20 deep and 15 high with a web 4 thick up to 60. */
const BED = {
  features: [
    rectSketch('sk1', 60, 60),
    extrude('sk1', 'ex1', 4),
    rectSketch('sk2', 60, 15),
    {
      id: 'ex2', kind: 'extrude',
      extrude: { sketch: '$sk2', distance: 20, direction: 'normal', operation: 'add', target: '@body_ex1' },
    },
  ],
}

function workspaceOf(spec: Record<string, unknown>) {
  const loaded = loadPartDoc(spec)
  if (!loaded.ok) throw new Error(loaded.error.message)
  const text = JSON.stringify(loaded.doc)
  const row = {
    id: 'bed', path: 'documents/Bed.json', kind: 'document', name: 'Bed', docKind: 'part', rev: 1,
    contentHash: sha256Hex(text), text,
  } as EntryMeta & { text: string }
  return {
    listEntries: async (): Promise<EntryMeta[]> => [row],
    readEntry: async (): Promise<WorkspaceEntry> => row,
    resolveFile: async () => undefined,
  }
}

const projector = async (job: ProjectionJob) => {
  const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale, job.source)
  return reply === null ? null : { projections: reply.projections, resolutions: reply.resolutions, notes: reply.notes }
}

function run(session: DrawingSession, mutation: unknown): string | undefined {
  const result = session.execute(mutation)
  if (!result.ok) throw new Error(result.message)
  return result.createdIds[0]
}

async function refresh(host: ProjectionHost): Promise<void> {
  await host.refresh()
  expect([...host.state().errors.entries()]).toEqual([])
}

/** A front view of the part, cut from top to bottom at `position` from its
 *  middle. */
async function cut(spec: Record<string, unknown>, position: number) {
  const opened = newDrawingSession({ seed: 7 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  run(session, {
    type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'bed', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 180],
  })
  run(session, {
    type: 'add_section_view', id: 'v2', parent: '@v1', from: 'right', offset: 70,
    line: { type: 'at', orientation: 'vertical', position },
  })
  const host = createProjectionHost({ engine: session.handle, workspace: workspaceOf(spec), projector, occPinTag: OCC_PIN_TAG })
  await refresh(host)
  const ends = async (value: SectionEnds | null) => {
    run(session, { type: 'set_section_field', target: '@v2', field: 'ends', value: value === null ? null : { ends: value } })
    await refresh(host)
  }
  return { session, host, ends }
}

function picksOf(session: DrawingSession, view: string): Set<string> {
  const picks = new Set<string>()
  for (const group of session.handle.render('interactive')) {
    if (group.key !== `view:${view}`) continue
    for (const match of group.svg.matchAll(/data-pick="([^"]+)"/g)) picks.add(match[1])
  }
  return picks
}

describeReal('a section with ends (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('stays put and keeps the thickness of its web while an end moves', async () => {
    const { session, host, ends } = await cut(BED, 0)
    const origin = session.handle.viewOrigin('v2')!
    // The two faces of the web in the cut, z = 0 and z = 4, above the lug and out
    // of reach of their ends and middles, which an end of the section can take away.
    const wall = (z: number): Anchor => {
      for (const pick of picksOf(session, 'v2')) {
        if (!pick.startsWith('s:')) continue
        const answer = session.handle.anchorAt(pick, origin[0] - z, origin[1] + 25)
        if (answer?.point && Math.abs(answer.point[0] - (origin[0] - z)) < 1e-6) return answer.anchor
      }
      throw new Error(`no wall at ${z}`)
    }
    const thickness = run(session, {
      type: 'add_dimension', view: '@v2', kind: 'linear', along: 'view_x', a: wall(0), b: wall(4), text_at: [0, 70],
    })
    await refresh(host)
    const measured = () => {
      const row = session.handle.dimensions().find(candidate => candidate.id === thickness)
      expect(row?.status, row?.message).toBe('ok')
      return row!.value!
    }
    expect(measured()).toBeCloseTo(4, 6)
    for (const value of [{ end: 45 }, { end: 35 }, { start: 5, end: 35 }, null]) {
      await ends(value)
      expect(measured()).toBeCloseTo(4, 6)
      const now = session.handle.viewOrigin('v2')!
      expect(now[0]).toBeCloseTo(origin[0], 9)
      expect(now[1]).toBeCloseTo(origin[1], 9)
      expect(session.handle.derive().find(row => row.id === 'v2')?.status).toBe('ok')
    }
    session.dispose()
  }, 300_000)

  it('draws no more of a thread than the section shows', async () => {
    // The bore runs along the cut at y = 15, its thread 3 to either side.
    const { session, ends } = await cut(threadedPlate(), 0)
    const threads = () => [...picksOf(session, 'v2')].filter(pick => session.handle.pickInfo(pick)?.kind === 'thread').length
    const all = threads()
    expect(all).toBe(3)
    await ends({ end: 8 })
    expect(threads()).toBe(0)
    await ends({ end: 15 })
    expect(threads()).toBe(2)
    await ends({ start: 8, end: 25 })
    expect(threads()).toBe(all)
    session.dispose()
  }, 300_000)

  it('keeps the last picture and says so when nothing is left', async () => {
    const spec = {
      features: [
        rectSketch('sk1', 20, 10), extrude('sk1', 'ex1', 10),
        rectSketch('sk2', 20, 10, '@builtin_plane_front', { offsetY: 40 }), extrude('sk2', 'ex2', 10),
      ],
    }
    const { session, host, ends } = await cut(spec, 0)
    await ends({ end: 20 })
    const picks = picksOf(session, 'v2')
    expect(picks.size).toBeGreaterThan(0)
    await ends({ start: 20, end: 30 })
    expect(decodeDvp(host.viewProjections().get('v2')!).segments).toEqual([])
    expect(picksOf(session, 'v2')).toEqual(picks)
    expect(session.handle.derive().find(row => row.id === 'v2')).toMatchObject({
      status: 'error', message: 'Nothing is left between the ends of the section line.',
    })
    session.dispose()
  }, 300_000)
})
