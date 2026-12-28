// @vitest-environment jsdom
// An angle dimension on the user's wedge (30 wide, its top falling 15 degrees
// to the right) through the real kernel and drawing engine: the bottom and the top
// meet at 15 degrees far right of the part. While it hangs the cursor reaches
// 15 and 165; once placed, no drag of the text changes it.

import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { act } from '@testing-library/react'
import { sha256Hex } from '@/kernel/sha256'
import { setOccFactoryImporterForTest } from '@/kernel/occ/loadOcc'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { projectViews } from '@/kernel/drawing/projectViews'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { DimensionDef } from '@/types/generated/drawing'
import { mount } from './dimensionToolFixtures'

type P = [number, number]
interface Edge { pick: string; a: P; b: P }

// The jsdom project serves modules by http URL and has a `window`; OCC's Node
// build needs neither. Node's own loader fetches it, with `window` hidden.
type OccImporter = NonNullable<Parameters<typeof setOccFactoryImporterForTest>[0]>
const nodeRequire = createRequire(join(process.cwd(), 'package.json'))
setOccFactoryImporterForTest(async path =>
  (nodeRequire(path) as { default: Awaited<ReturnType<OccImporter>> }).default)
vi.stubGlobal('window', undefined)
const { extrude, installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } =
  await import('@/kernel/drawing/__tests__/projectTestUtils')
vi.unstubAllGlobals()
setOccFactoryImporterForTest(null)

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const TALL = 21.96
const SHORT = TALL - 30 * Math.tan(Math.PI / 12)

function workspace() {
  const loaded = loadPartDoc({
    features: [
      {
        // The profile is the angle's geometry, not a sketch under test, so it
        // is pinned rather than dimensioned.
        id: 'sk1', kind: 'sketch', label: 'Wedge', plane: '@builtin_plane_front',
        entities: ['bottom', 'right', 'top', 'left'].map(id => ({ id, kind: 'line' })),
        initial: {
          bottom: [0, 0, 30, 0], right: [30, 0, 30, SHORT], top: [30, SHORT, 0, TALL], left: [0, TALL, 0, 0],
        },
        constraints: ['bottom', 'right', 'top', 'left']
          .map(entity => ({ id: `fix_${entity}`, kind: 'fixed', target: { entity } })),
      },
      extrude('sk1', 'ex1', 10),
    ],
  }, { name: 'wedge' })
  if (!loaded.ok) throw new Error(loaded.error.message)
  const text = JSON.stringify(loaded.doc)
  const row: EntryMeta & { text: string } = {
    id: 'wedge', path: 'documents/Wedge.json', kind: 'document', name: 'Wedge', docKind: 'part',
    rev: 1, contentHash: sha256Hex(text), text,
  }
  return {
    listEntries: async (): Promise<EntryMeta[]> => [row],
    readEntry: async (): Promise<WorkspaceEntry> => row,
    resolveFile: async () => undefined,
  }
}

const projector = async (job: ProjectionJob) => {
  const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale, job.source)
  return reply === null ? null : {
    projections: reply.projections, resolutions: reply.resolutions, notes: reply.notes,
  }
}

function edgesOf(session: DrawingSession): Edge[] {
  const svg = session.handle.render('interactive').find(group => group.key === 'view:v1')!.svg
  return [...svg.matchAll(/<line\b[^>]*>/g)].flatMap(([tag]) => {
    const pick = /data-pick="(e:[^"]+)"/.exec(tag)?.[1]
    const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2']
      .map(key => Number(new RegExp(` ${key}="([^"]*)"`).exec(tag)?.[1]))
    return pick === undefined ? [] : [{ pick, a: [x1!, y1!] as P, b: [x2!, y2!] as P }]
  })
}

/** The point a quarter along an edge, where a click means the whole line. */
const on = ({ a, b }: Edge): P => [a[0] + (b[0] - a[0]) * 0.25, a[1] + (b[1] - a[1]) * 0.25]

/** The wedge in a front view, and points about where its two lines meet. */
async function setup() {
  const opened = newDrawingSession({ seed: 5 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  const added = session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'wedge', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  if (!added.ok) throw new Error(added.message)
  const host = createProjectionHost({
    engine: session.handle, workspace: workspace(), projector, occPinTag: OCC_PIN_TAG,
  })
  await host.refresh()
  expect(host.state().errors.size).toBe(0)
  const edges = edgesOf(session)
  const level = edges.filter(({ a, b }) => Math.abs(a[1] - b[1]) < 1e-6)
  const bottom = level.sort((p, q) => p.a[1] - q.a[1])[0]!
  const slope = edges.find(({ a, b }) => Math.abs(a[0] - b[0]) > 1e-6 && Math.abs(a[1] - b[1]) > 1e-6)!
  const fall = (slope.b[1] - slope.a[1]) / (slope.b[0] - slope.a[0])
  const vertex: P = [slope.a[0] + (bottom.a[1] - slope.a[1]) / fall, bottom.a[1]]
  // A sheet point at `degrees` about the vertex: the part lies from 165 to 180.
  const about = (degrees: number, radius = 60): P => {
    const turn = degrees * Math.PI / 180
    return [vertex[0] + radius * Math.cos(turn), vertex[1] + radius * Math.sin(turn)]
  }
  return { session, bottom, slope, about }
}

type Setup = Awaited<ReturnType<typeof setup>>

function angle(session: DrawingSession): DimensionDef & { id: string } {
  const feature = session.doc().features.find(candidate => candidate.kind === 'dimension')
  if (feature?.kind !== 'dimension') throw new Error('no dimension')
  return { ...feature.dimension, id: feature.id }
}

const text = (session: DrawingSession) => session.handle.dimensions()[0]?.text

/** The middles of the four wedges and what each reads while it is free. */
const WEDGES = [[172.5, '15°'], [352.5, '15°'], [82.5, '165°'], [262.5, '165°']] as const

/** Drags the text over `points` and lets go there. A press that did not move, or
 *  an Escape, ends the drag as not kept. */
function drag(
  { session }: Setup, points: P[], seen: (at: P) => void = () => {}, kept = points.length > 0,
) {
  const { result, reject, unmount } = mount(session)
  const { id, text_at } = angle(session)
  const origin = session.handle.viewOrigin('v1')!
  act(() => result.current.onDragStart(id, [origin[0] + text_at[0], origin[1] + text_at[1]]))
  for (const at of points) {
    act(() => result.current.onDragMove(at, { alt: false, mmPerPx: 0.1 }))
    seen(at)
  }
  act(() => result.current.onDragEnd(kept))
  expect(reject).not.toHaveBeenCalled()
  unmount()
}

/** An angle as a script adds it: it follows its text. */
function scripted({ session, bottom, slope, about }: Setup) {
  const whole = (edge: Edge) => ({ ...session.handle.anchorAt(edge.pick, ...on(edge))!.anchor, role: 'whole' })
  const origin = session.handle.viewOrigin('v1')!
  const at = about(172.5)
  const added = session.execute({
    type: 'add_dimension', view: '@v1', kind: 'angle', a: whole(bottom), b: whole(slope),
    text_at: [at[0] - origin[0], at[1] - origin[1]],
  })
  if (!added.ok) throw new Error(added.message)
}

describeReal('an angle dimension on the wedge (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
  })
  afterAll(() => uninstallProjectionKernel())

  it.each(WEDGES)('reaches every wedge while it hangs and keeps the one it is placed in, at %s', async (place, value) => {
    const wedge = await setup()
    const { session, bottom, slope, about } = wedge
    const undo = session.history().undo.length
    const { result, reject, unmount } = mount(session)
    act(() => { result.current.start() })
    act(() => result.current.onAnchorPick(bottom.pick, on(bottom)))
    act(() => result.current.onAnchorPick(slope.pick, on(slope)))
    for (const [degrees, reads] of WEDGES) {
      act(() => result.current.onTextMove(about(degrees)))
      expect(text(session)).toBe(reads)
      expect(angle(session).rays).toBeUndefined()
    }
    act(() => result.current.onPlace(about(place)))
    expect(reject).not.toHaveBeenCalled()
    unmount()
    expect(text(session)).toBe(value)
    expect(angle(session).rays).toHaveLength(2)
    expect(session.history().undo).toHaveLength(undo + 1)

    const placed = angle(session)
    const ring = Array.from({ length: 24 }, (_, step) => about(place + step * 15 + 5))
    drag(wedge, ring, at => expect(text(session), `text at ${at}`).toBe(value))
    expect(angle(session)).toEqual({ ...placed, text_at: angle(session).text_at })
    expect(angle(session).text_at).not.toEqual(placed.text_at)
    expect(session.history().undo).toHaveLength(undo + 2)
    session.handle.undo()
    expect(angle(session)).toEqual(placed)
  }, 60_000)

  it('stays at 15 when it is dragged below the bottom edge', async () => {
    const wedge = await setup()
    const { session, about } = wedge
    scripted(wedge)
    const undo = session.history().undo.length
    const before = angle(session)
    drag(wedge, [about(190), about(205)])
    expect(text(session)).toBe('15°')
    // The first drag of an angle that followed its text holds it, in one step.
    expect(before.rays).toBeUndefined()
    expect(angle(session).rays).toHaveLength(2)
    expect(session.history().undo).toHaveLength(undo + 1)
    session.handle.undo()
    expect(angle(session)).toEqual(before)
  }, 60_000)

  it('leaves text and rays as they were when Escape ends a drag', async () => {
    const wedge = await setup()
    const { session, about } = wedge
    scripted(wedge)
    const before = angle(session)
    const hash = session.handle.hash()
    const undo = session.history().undo.length
    // The canvas answers Escape by ending the drag as one that never moved.
    drag(wedge, [about(200), about(260)], () => expect(angle(session).rays).toHaveLength(2), false)
    expect(angle(session)).toEqual(before)
    expect(before.rays).toBeUndefined()
    expect(session.handle.hash()).toBe(hash)
    expect(session.history().undo).toHaveLength(undo)
    expect(session.inPreview()).toBe(false)
    expect(text(session)).toBe('15°')
  }, 60_000)

  it('writes the rays once per drag, and nothing for a press that does not move', async () => {
    const wedge = await setup()
    const { session, about } = wedge
    scripted(wedge)
    const hash = session.handle.hash()
    const undo = session.history().undo.length
    drag(wedge, [])
    expect(session.handle.hash()).toBe(hash)
    expect(session.history().undo).toHaveLength(undo)
    expect(session.inPreview()).toBe(false)

    const preview = vi.spyOn(session, 'preview')
    const writes = () => preview.mock.calls
      .filter(([mutation]) => (mutation as { type: string }).type === 'set_dimension_field').length
    drag(wedge, [about(200), about(210), about(220)])
    expect(writes()).toBe(1)
    drag(wedge, [about(100)])
    expect(writes()).toBe(1)
    expect(text(session)).toBe('15°')
  }, 60_000)
})
