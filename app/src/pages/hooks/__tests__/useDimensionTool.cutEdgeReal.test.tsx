// @vitest-environment jsdom
// Dimensions clicked together on the cut edges of a ribbed box, through the
// real kernel, the drawing engine and the tool: in a section, in a local cut of
// the same place, and in that local cut with its hidden lines drawn. The box is 60 x 30 x 20 with three pockets from
// below, so its bottom face is cut into four pieces: two walls and two ribs.

import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { act } from '@testing-library/react'
import { distanceToCurve, nearestPick, type LengthCurve, type PickedLine } from '@/components/drawing/nearestLine'
import { sha256Hex } from '@/kernel/sha256'
import { setOccFactoryImporterForTest } from '@/kernel/occ/loadOcc'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { projectViews } from '@/kernel/drawing/projectViews'
import type { PartResult } from '@/types/cad'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import { mount } from './dimensionToolFixtures'

type P = [number, number]

// The jsdom project serves modules by http URL and has a `window`; OCC's Node
// build needs neither. Node's own loader fetches it, with `window` hidden.
type OccImporter = NonNullable<Parameters<typeof setOccFactoryImporterForTest>[0]>
const nodeRequire = createRequire(join(process.cwd(), 'package.json'))
setOccFactoryImporterForTest(async path =>
  (nodeRequire(path) as { default: Awaited<ReturnType<OccImporter>> }).default)
vi.stubGlobal('window', undefined)
const { boxDoc, extrude, installProjectionKernel, oc, rectSketch, solveBytes, uninstallProjectionKernel } =
  await import('@/kernel/drawing/__tests__/projectTestUtils')
const { runEphemeralBuild } = await import('@/kernel/solveLocally')
vi.unstubAllGlobals()
setOccFactoryImporterForTest(null)

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const WIDTH = 60
const HEIGHT = 30
const WALL = 4
const POCKET = 25
// The middles of the two ribs.
const RIBS = [20, 40]

/** The box's top left edge, which runs along z. */
async function cornerEdge(): Promise<string> {
  const query = await runEphemeralBuild(boxDoc(WIDTH, HEIGHT, 20), undefined, (built) => {
    const part = (built.response.bodies as Record<string, PartResult>)['body_ex1']
    const index = (part?.edges ?? []).findIndex(edge => (
      edge.kind === 'line' && [edge.start, edge.end].every(([x, y]) => Math.abs(x) < 1e-6 && Math.abs(y - HEIGHT) < 1e-6)
    ))
    return part?.edge_queries?.[index] ?? ''
  })
  if (!query) throw new Error('the box has no corner edge')
  return query
}

function partText(rib: number, corner: string): string {
  const [left, right] = RIBS
  const pockets = [
    [WALL, left! - rib / 2], [left! + rib / 2, right! - rib / 2], [right! + rib / 2, WIDTH - WALL],
  ] as const
  const loaded = loadPartDoc({
    features: [
      rectSketch('sk1', WIDTH, HEIGHT),
      extrude('sk1', 'ex1', 20),
      // A top-plane sketch's second axis is -z.
      ...pockets.flatMap(([from, to], index) => [
        rectSketch(`skp${index}`, to - from, 10, '@builtin_plane_top', { offsetX: from, offsetY: -15 }),
        extrude(`skp${index}`, `cut${index}`, POCKET, 'cut'),
      ]),
      { id: 'f1', kind: 'fillet', edges: [corner], radius: 3 },
    ],
  }, { name: 'ribbed' })
  if (!loaded.ok) throw new Error(loaded.error.message)
  return JSON.stringify(loaded.doc)
}

const projector = async (job: ProjectionJob) => {
  const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale, job.source)
  return reply === null ? null : {
    projections: reply.projections, resolutions: reply.resolutions, notes: reply.notes,
  }
}

interface Drawn extends PickedLine { a: P; b: P }

/** A drawn line or arc as the canvas measures it; jsdom knows no geometry. */
function elementOf(length: number, at: (t: number) => P): Element {
  const curve: LengthCurve = {
    getTotalLength: () => length,
    getPointAtLength: (along) => {
      const [x, y] = at(along / length)
      return { x, y }
    },
  }
  return curve as unknown as Element
}

function lineElement(a: P, b: P): Element {
  return elementOf(Math.hypot(b[0] - a[0], b[1] - a[1]), t => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
}

/** An SVG arc of less than half a turn. */
function arcElement(a: P, b: P, radius: number, sweep: number): Element {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const chord = Math.hypot(dx, dy)
  const turn = sweep === 1 ? 1 : -1
  const height = turn * Math.sqrt(Math.max(radius * radius - (chord * chord) / 4, 0)) / chord
  const centre: P = [(a[0] + b[0]) / 2 - dy * height, (a[1] + b[1]) / 2 + dx * height]
  const start = Math.atan2(a[1] - centre[1], a[0] - centre[0])
  const angle = turn * 2 * Math.asin(chord / (2 * radius))
  return elementOf(radius * Math.abs(angle), t => [
    centre[0] + radius * Math.cos(start + t * angle), centre[1] + radius * Math.sin(start + t * angle),
  ])
}

/** Every straight line and arc of a view, from the top down as the canvas
 *  stacks them. */
function drawnIn(session: DrawingSession, view: string): Drawn[] {
  const svg = session.handle.render('interactive').find(group => group.key === `view:${view}`)!.svg
  return [...svg.matchAll(/<(line|path)\b[^>]*>/g)].flatMap(([tag, name]): Drawn[] => {
    const pick = /data-pick="([eos]:[^"]+)"/.exec(tag)?.[1]
    if (pick === undefined) return []
    if (name === 'line') {
      const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2']
        .map(key => Number(new RegExp(` ${key}="([^"]*)"`).exec(tag)?.[1])) as [number, number, number, number]
      return [{ pick, a: [x1, y1], b: [x2, y2], element: lineElement([x1, y1], [x2, y2]) }]
    }
    const arc = /d="M (\S+) (\S+) A (\S+) \S+ \S+ \S+ (\S+) (\S+) ([^\s"]+)"/.exec(tag)?.slice(1).map(Number)
    if (arc === undefined) return []
    const [x1, y1, radius, sweep, x2, y2] = arc as [number, number, number, number, number, number]
    return [{ pick, a: [x1, y1], b: [x2, y2], element: arcElement([x1, y1], [x2, y2], radius, sweep) }]
  }).reverse()
}

/** A view of the cut part, and the element the canvas gives a click at a point
 *  of the part. */
function viewOf(session: DrawingSession, view: string) {
  const lines = drawnIn(session, view)
  const ends = lines.flatMap(({ a, b }) => [a, b])
  const [left, bottom] = [Math.min(...ends.map(end => end[0])), Math.min(...ends.map(end => end[1]))]
  const scale = (Math.max(...ends.map(end => end[0])) - left) / WIDTH
  const sheet = ([x, y]: P): P => [left + x * scale, bottom + y * scale]
  const pickAt = (part: P): string => {
    const at = sheet(part)
    const reached = lines.filter(({ element }) => distanceToCurve(element as unknown as LengthCurve, at) < 1)
    const pick = nearestPick(reached, at)
    if (pick === null) throw new Error(`nothing is drawn at ${part}`)
    return pick
  }
  return { sheet, pickAt }
}

/** Clicks the elements at `points` with the dimension tool and places the text. */
function place(session: DrawingSession, view: string, points: P[], text: P) {
  const { sheet, pickAt } = viewOf(session, view)
  const undo = session.history().undo.length
  const known = new Set(session.handle.dimensions().map(row => row.id))
  const { result, reject, unmount } = mount(session)
  act(() => { result.current.start() })
  for (const point of points) act(() => result.current.onAnchorPick(pickAt(point), sheet(point)))
  act(() => result.current.onTextMove(sheet(text)))
  act(() => result.current.onPlace(sheet(text)))
  expect(reject.mock.calls).toEqual([])
  unmount()
  const row = session.handle.dimensions().find(candidate => !known.has(candidate.id))
  if (row === undefined) throw new Error('nothing was placed')
  expect(session.history().undo).toHaveLength(undo + 1)
  return row
}

/** The ribbed box as a section `cut` below its top view, and as the front views
 *  `open` and `hidden` with a local cut to the same depth over all but its right
 *  end. */
async function setup() {
  const corner = await cornerEdge()
  let row: EntryMeta & { text: string }
  const write = (rib: number) => {
    const text = partText(rib, corner)
    row = {
      id: 'ribbed', path: 'documents/Ribbed.json', kind: 'document', name: 'Ribbed', docKind: 'part',
      rev: 1, contentHash: sha256Hex(text), text,
    }
  }
  write(3)
  const workspace = {
    listEntries: async (): Promise<EntryMeta[]> => [row],
    readEntry: async (): Promise<WorkspaceEntry> => row,
    resolveFile: async () => undefined,
  }
  const opened = newDrawingSession({ seed: 5 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  const run = (mutation: unknown) => {
    const result = session.execute(mutation)
    if (!result.ok) throw new Error(result.message)
  }
  const source = { doc_id: 'ribbed', kind: 'part' }
  run({ type: 'add_base_view', id: 'open', sheet: '@s1', source, orientation: { named: 'front' }, at: [100, 220], scale: [2, 1] })
  run({ type: 'add_base_view', id: 'hidden', sheet: '@s1', source, orientation: { named: 'front' }, at: [100, 100], scale: [2, 1] })
  run({ type: 'set_view_field', target: '@hidden', field: 'hidden_lines', value: true })
  run({ type: 'add_base_view', id: 'top', sheet: '@s1', source, orientation: { named: 'top' }, at: [300, 220], scale: [2, 1] })
  run({
    type: 'add_section_view', id: 'cut', parent: '@top',
    line: { type: 'at', orientation: 'horizontal', position: 0 }, from: 'below', offset: 90,
  })
  for (const view of ['open', 'hidden']) run({
    type: 'add_local_cut', id: `c_${view}`, view: `@${view}`,
    boundary: { rect: [[-2, -2], [50, 32]] }, depth: { type: 'at', depth: 10 },
  })
  const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
  const refresh = async () => {
    await host.refresh()
    expect([...host.state().errors]).toEqual([])
  }
  await refresh()
  return { session, run, resize: async (rib: number) => { write(rib); await refresh() } }
}

describeReal.each(['cut', 'open', 'hidden'])('the cut edges of a ribbed box in the view %s (real OCC + doc-wasm)', (view) => {
  let part: Awaited<ReturnType<typeof setup>>
  beforeAll(async () => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    part = await setup()
  }, 120_000)
  afterAll(() => uninstallProjectionKernel())

  const valueOf = (id: string) => {
    const row = part.session.handle.dimensions().find(candidate => candidate.id === id)
    expect(row?.status, JSON.stringify(row)).toBe('ok')
    return row!.value
  }

  it.each([
    ['a wall', [[0, 10], [4, 10]], 4],
    ['a rib', [[18.5, 10], [21.5, 10]], 3],
    ['the gap between two ribs', [[21.5, 10], [38.5, 10]], 17],
    // The bottom face is in four pieces, and these are the two in the middle.
    ['a rib\'s foot, corner to corner', [[18.6, 0], [21.4, 0]], 3],
    ['the feet of both ribs', [[21.4, 0], [38.6, 0]], 17],
    ['a pocket\'s ceiling', [[26, 25]], 17],
  ] as [string, P[], number][])('measures %s', (_name, points, value) => {
    const row = place(part.session, view, points, [30, -8])
    expect(row.status, row.message).toBe('ok')
    expect(row.value).toBeCloseTo(value, 6)
  })

  // In the local cut the far edge of the box lies over all four pieces.
  it.each([
    ['a rib', [[18.6, 0], [20, 0], [21.4, 0]], { extreme: 'x_min', rank: 1 }],
    ['a wall', [[3.8, 0]], { extreme: 'x_min' }],
  ] as [string, P[], object][])('names the corners and the middle of %s\'s foot', (_name, points, piece) => {
    const { sheet, pickAt } = viewOf(part.session, view)
    const names = points.length === 1 ? ['end'] : ['start', 'mid', 'end']
    points.forEach((point, index) => {
      const answer = part.session.handle.anchorAt(pickAt(point), ...sheet(point))
      expect(answer?.anchor.role).toEqual({ section_edge: { ...piece, at: names[index] } })
    })
  })

  // In the local cut the pointer is on the far edge, which is drawn later.
  it('lights the cut edge its click will measure, hovered and held alike', () => {
    const { sheet, pickAt } = viewOf(part.session, view)
    const { result, unmount } = mount(part.session)
    act(() => { result.current.start() })
    const [corner, wall] = [[21.4, 0], [38.6, 0]] as [P, P]
    act(() => result.current.onAnchorHover(pickAt(corner), sheet(corner)))
    const lit = result.current.anchorHover!
    expect(lit.pick).toMatch(new RegExp(`^s:${view}:`))
    expect(part.session.handle.pickInfo(lit.pick)).toMatchObject({ kind: 'section_edge', face: lit.result.anchor.ref })
    act(() => result.current.onAnchorPick(pickAt(corner), sheet(corner)))
    act(() => result.current.onAnchorPick(pickAt(wall), sheet(wall)))
    expect(result.current.armedPicks).toEqual([lit.pick, lit.pick])
    act(() => { result.current.cancel() })
    unmount()
  })

  it('measures the round of a fillet as a radius', () => {
    const at: P = [3 - 3 * Math.SQRT1_2, 27 + 3 * Math.SQRT1_2]
    const row = place(part.session, view, [at], [-8, 36])
    expect(row.status, row.message).toBe('ok')
    expect(row.text).toBe('R3')
  })

  it('follows the ribs when they grow', async () => {
    const { session, resize } = part
    const rib = place(session, view, [[18.5, 10], [21.5, 10]], [20, -8]).id
    const foot = place(session, view, [[38.6, 0], [41.4, 0]], [40, -8]).id
    const gap = place(session, view, [[21.4, 0], [38.6, 0]], [30, -14]).id
    await resize(5)
    expect(valueOf(rib)).toBeCloseTo(5, 6)
    expect(valueOf(foot)).toBeCloseTo(5, 6)
    expect(valueOf(gap)).toBeCloseTo(15, 6)
  }, 60_000)
})
