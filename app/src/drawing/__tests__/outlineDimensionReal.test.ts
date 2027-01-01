// @vitest-environment node
//
// Dimensions on drawn outlines and centre marks over the real kernel, clicked
// the way the tool clicks them. A slot plate seen from the top shows each
// rounded end as one line that is no edge of the part: a half cylinder has a
// single silhouette.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import type { DrawingAnchorResult, DrawingDimensionRow } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import {
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  rectSketch,
  solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import { dimensionPickOf, inferDrawingDimension, type DrawingDimensionPick } from '@/drawing/dimensionPlacement'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()

const HALF = 20
const RADIUS = 10
const THICK = 20
const THIN = 10

/** A plate with round ends of R10 at x = -20 and x = 20, 20 thick along z. */
function slotPlate(): Record<string, unknown>[] {
  return [
    {
      id: 'slot',
      kind: 'sketch',
      label: 'Slot',
      plane: '@builtin_plane_front',
      entities: [
        { id: 'bottom', kind: 'line' },
        { id: 'right', kind: 'arc' },
        { id: 'top', kind: 'line' },
        { id: 'left', kind: 'arc' },
      ],
      initial: {
        bottom: [-HALF, -RADIUS, HALF, -RADIUS],
        right: [HALF, 0, RADIUS, -90, 90],
        top: [HALF, RADIUS, -HALF, RADIUS],
        left: [-HALF, 0, RADIUS, 90, 270],
      },
      constraints: [
        { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
        { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
        { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
        { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
        { id: 'c5', kind: 'fixed', target: { entity: 'bottom' } },
        { id: 'c6', kind: 'fixed', target: { entity: 'top' } },
        { id: 'c7', kind: 'fixed', target: { entity: 'right', point: 'center' } },
        { id: 'c8', kind: 'fixed', target: { entity: 'left', point: 'center' } },
      ],
    },
    extrude('slot', 'plate', THICK),
  ]
}

/** A 60 x 30 plate, 10 thick along z, with 8 mm through holes at x = 20 and
 *  x = 40, both 15 above its bottom edge. */
function twoHolePlate(): Record<string, unknown>[] {
  return [
    rectSketch('sk1', 60, 30),
    extrude('sk1', 'plate', THIN),
    {
      id: 'skHoles', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }],
      initial: { p1: [20, 15], p2: [40, 15] },
      constraints: [
        { id: 'c1', kind: 'fixed', target: { entity: 'p1' } },
        { id: 'c2', kind: 'fixed', target: { entity: 'p2' } },
      ],
    },
    {
      id: 'holes', kind: 'hole',
      hole: { sketch: '@skHoles', diameter: 8, depth_mode: 'through_all', direction: 'normal', target: '@body_plate' },
    },
  ]
}

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Part.yaml',
      kind: 'document',
      name: 'Part',
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(text),
    }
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

/** A drawing holding one projected view `v1` of a part. */
async function drawingOf(features: Record<string, unknown>[], named: 'front' | 'top') {
  const opened = newDrawingSession({ seed: 7 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  const view = session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named }, at: [160, 180],
  })
  if (!view.ok) throw new Error(view.message)
  const projector = async (job: ProjectionJob) => {
    const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
    const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale)
    return reply === null ? null : {
      projections: reply.projections,
      resolutions: reply.resolutions,
      notes: reply.notes,
    }
  }
  const workspace = new MemoryWorkspace(stringifyYaml({ kind: 'part', features }))
  const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
  await host.refresh()
  expect(host.state().errors.size, JSON.stringify([...host.state().errors])).toBe(0)
  return { session, host }
}

/** Every element of the view whose drawn pick starts with `prefix`, each piece
 *  clicked, sorted from the left. */
function clicked(session: DrawingSession, prefix: string): DrawingAnchorResult[] {
  const found = new Map<string, DrawingAnchorResult>()
  for (const group of session.handle.render('interactive')) {
    for (const part of group.svg.split('data-pick="').slice(1)) {
      const pick = part.split('"')[0] ?? ''
      if (!pick.startsWith(prefix)) continue
      const answer = session.handle.anchorAt(pick, 160, 180)
      if (answer !== null) found.set(JSON.stringify(answer.anchor), answer)
    }
  }
  const x = (answer: DrawingAnchorResult) => answer.point?.[0] ?? answer.span?.[0][0] ?? 0
  return [...found.values()].sort((a, b) => x(a) - x(b))
}

const outlines = (session: DrawingSession) => clicked(session, 'o:v1:')

/** Put a centre mark on every element the centre mark tool would accept, one
 *  per place on the sheet, and click the drawn marks. */
function markAll(
  session: DrawingSession,
  host: { seedAnchors: (view: string, queries: string[]) => void },
  prefix: string,
): DrawingAnchorResult[] {
  const places = new Set<string>()
  for (const answer of clicked(session, prefix)) {
    if (answer.centre_mark === undefined) continue
    const place = answer.centre_mark.role === 'axis' ? answer.centre_mark.ref : JSON.stringify(answer.point)
    if (places.has(place)) continue
    places.add(place)
    host.seedAnchors('v1', [answer.centre_mark.ref])
    const added = session.execute({ type: 'add_centre_mark', view: '@v1', anchor: answer.centre_mark })
    expect(added.ok, JSON.stringify(added)).toBe(true)
  }
  return clicked(session, 'm:')
}

/** The upright straight edge furthest left. */
function leftEdge(session: DrawingSession): DrawingAnchorResult {
  const upright = clicked(session, 'e:v1:').find(answer =>
    answer.span !== undefined && Math.abs(answer.span[0][0] - answer.span[1][0]) < 1e-6)
  if (upright === undefined) throw new Error('no upright edge')
  return upright
}

function deleteMarks(session: DrawingSession): void {
  for (const mark of session.handle.centreMarks()) {
    expect(session.execute({ type: 'delete_feature', target: `@${mark.id}`, cascade: false }).ok).toBe(true)
  }
  expect(session.handle.centreMarks()).toEqual([])
}

/** The dimension the tool hangs for these picks with the text at `cursor`. */
function dimension(
  session: DrawingSession,
  host: { seedAnchors: (view: string, queries: string[]) => void },
  answers: DrawingAnchorResult[],
  cursor: [number, number],
): DrawingDimensionRow {
  const picks = answers.map(dimensionPickOf).filter((pick): pick is DrawingDimensionPick => pick !== null)
  expect(picks).toHaveLength(answers.length)
  const inferred = inferDrawingDimension(picks, cursor, { axonometric: false })
  if (inferred.status !== 'hang') throw new Error(`nothing hangs: ${JSON.stringify(inferred)}`)
  host.seedAnchors('v1', answers.map(answer => answer.anchor.ref))
  const before = session.handle.dimensions().length
  const added = session.execute({
    type: 'add_dimension', view: '@v1', ...inferred.kind,
    a: inferred.a, ...(inferred.b !== undefined && { b: inferred.b }), text_at: [0, 40],
  })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  const row = session.handle.dimensions()[before]
  if (row === undefined) throw new Error('no dimension row')
  expect(row.status, JSON.stringify(row)).toBe('ok')
  return row
}

describeReal('dimensions on drawn outlines (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('reads a slot plate over its rounded ends and one end along its thickness', async () => {
    const { session, host } = await drawingOf(slotPlate(), 'top')
    const ends = outlines(session)
    expect(ends.map(end => end.anchor.role)).toEqual([
      { outline: { extreme: 'x_min' } },
      { outline: { extreme: 'x_max' } },
    ])
    expect(dimension(session, host, ends, [160, 260]).value).toBeCloseTo(2 * (HALF + RADIUS), 6)
    // Beside the end, the box rule reads along the outline.
    const right = ends[1]!
    expect(dimension(session, host, [right], [right.point![0] + 15, right.point![1]]).value).toBeCloseTo(THICK, 6)
    host.dispose()
    session.dispose()
  }, 180_000)

  it('reads the diameter over the two sides of one cylinder', async () => {
    const { session, host } = await drawingOf([circleSketch('base', 0, 0, 30), extrude('base', 'pin', 50)], 'front')
    const sides = outlines(session)
    expect(sides).toHaveLength(2)
    const row = dimension(session, host, sides, [160, 260])
    expect(row.value).toBeCloseTo(30, 6)
    expect(row.text).toBe('\u00d830')
    host.dispose()
    session.dispose()
  }, 180_000)

  it('reads the hole spacing and the edge distance from centre marks, also after they are deleted', async () => {
    const { session, host } = await drawingOf(twoHolePlate(), 'front')
    const marks = markAll(session, host, 'e:v1:')
    expect(marks.map(mark => [mark.anchor.role, mark.shape])).toEqual([['center', 'point'], ['center', 'point']])
    const above: [number, number] = [160, 260]
    expect(dimension(session, host, marks, above).value).toBeCloseTo(20, 6)
    expect(dimension(session, host, [marks[0]!, leftEdge(session)], above).value).toBeCloseTo(20, 6)
    expect(dimension(session, host, [leftEdge(session), marks[1]!], above).value).toBeCloseTo(40, 6)

    deleteMarks(session)
    expect(session.handle.dimensions().map(row => [row.status, row.value])).toEqual([
      ['ok', expect.closeTo(20, 6)], ['ok', expect.closeTo(20, 6)], ['ok', expect.closeTo(40, 6)],
    ])
    host.dispose()
    session.dispose()
  }, 180_000)

  it('reads the hole spacing and the edge distance from centre lines', async () => {
    const { session, host } = await drawingOf(twoHolePlate(), 'top')
    expect(session.execute({ type: 'set_view_field', target: '@v1', field: 'hidden_lines', value: true }).ok).toBe(true)
    await host.refresh()
    const lines = markAll(session, host, 'o:v1:')
    expect(lines.map(line => [line.anchor.role, line.shape])).toEqual([['axis', 'axis'], ['axis', 'axis']])
    const above: [number, number] = [160, 260]
    expect(dimension(session, host, lines, above).value).toBeCloseTo(20, 6)
    expect(dimension(session, host, [lines[0]!, leftEdge(session)], above).value).toBeCloseTo(20, 6)
    // One hole's own side stands a radius off its centre line.
    expect(dimension(session, host, [lines[0]!, outlines(session)[0]!], above).value).toBeCloseTo(4, 6)

    deleteMarks(session)
    expect(session.handle.dimensions().every(row => row.status === 'ok')).toBe(true)
    host.dispose()
    session.dispose()
  }, 180_000)
})
