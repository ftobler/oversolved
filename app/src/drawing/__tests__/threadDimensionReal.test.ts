// @vitest-environment node
//
// Dimensions on a cosmetic thread over the real kernel, picked the way the tool
// picks them. HLR draws only the drilled bore; the thread's major lines and its
// three-quarter arc are derived, and a click on one names the thread itself.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import type { DrawingAnchorResult, DrawingDimensionRow } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { circleSketch, extrude, installProjectionKernel, oc, rectSketch, solveBytes, threadedPlate } from '@/kernel/drawing/__tests__/projectTestUtils'
import { runEphemeralBuild } from '@/kernel/solveLocally'
import { dimensionPickOf, inferDrawingDimension, type DrawingDimensionPick } from '@/drawing/dimensionPlacement'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'
import type { PartResult } from '@/types/cad'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import { makeTransform } from '@/utils/transform3d'

const docWasm = loadDocWasmNode()

type Dict = Record<string, unknown>

const M6 = { nominal: 6, pitch: 1 }
const M8 = { nominal: 8, pitch: 1.25 }

/** The reported flange: M10x1.5 on an 8.5 tap drill, blind, below a 15
 *  counterbore. Its hole is drilled at (20, 15) of a 40 x 30 x 30 plate. */
function flange(): Dict[] {
  return [
    rectSketch('sk1', 40, 30),
    { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 30, direction: 'reverse', operation: 'new' } },
    (threadedPlate().features as Dict[])[2]!,
    {
      id: 'h1', kind: 'hole',
      hole: {
        sketch: '@skHole', diameter: 8.5, depth_mode: 'blind', depth: 24, direction: 'reverse', target: '@body_ex1',
        style: 'counterbore', cb_diameter: 15, cb_depth: 6,
        thread: { nominal: 10, pitch: 1.5 }, thread_depth: 20,
      },
    },
  ]
}

/** The M6 plate with another thread on its hole. */
function plateWith(thread: Dict, diameter = 5): Dict[] {
  const features = threadedPlate().features as Dict[]
  const hole = features[3]!
  return [...features.slice(0, 3), { ...hole, hole: { ...(hole.hole as Dict), thread, diameter } }]
}

/** The tapped plate mirrored in place. */
function mirroredPlate(): Dict[] {
  return [...plateWith(M6), {
    id: 'm1', kind: 'mirror',
    mirror: { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: false },
  }]
}

/** The cylindrical face of radius `radius` on `body_ex1`, as a face query. */
async function cylinderFace(features: Dict[], radius: number): Promise<string> {
  const query = await runEphemeralBuild({ features }, undefined, (built) => {
    const part = (built.response.bodies as Record<string, PartResult>).body_ex1
    const mesh = part.mesh as {
      face_data: Array<{ surface_type?: string; surface_frame?: { radius?: number } }>
      face_queries: Array<string | null>
    }
    const at = mesh.face_data.findIndex((face) =>
      face.surface_type === 'cylinderface' && Math.abs((face.surface_frame?.radius ?? -1) - radius) < 1e-6)
    return at < 0 ? '' : (mesh.face_queries[at] ?? '')
  })
  if (!query) throw new Error(`no cylinder face of radius ${radius}`)
  return query
}

/** A plate with an extrude-cut bore (radius 2.5) carrying a surface mark M6x1. */
async function markedBorePlate(): Promise<Dict[]> {
  const features: Dict[] = [
    rectSketch('sk1', 40, 30),
    extrude('sk1', 'ex1', 20),
    circleSketch('skBore', 20, 15, 5, '@builtin_plane_front'),
    extrude('skBore', 'cut1', 25, 'cut'),
  ]
  const face = await cylinderFace(features, 2.5)
  return [
    ...features,
    {
      id: 'sm1', kind: 'surface_mark',
      surface_mark: { faces: [face], mark: { type: 'thread', nominal: 6, pitch: 1 } },
    },
  ]
}

/** A 20 long, radius 5 shaft along +Y with a 10 long M10x1.5 seen thread. */
async function markedShaft(): Promise<Dict[]> {
  const features: Dict[] = [
    circleSketch('sk1', 0, 0, 10),
    extrude('sk1', 'ex1', 20),
  ]
  const face = await cylinderFace(features, 5)
  return [
    ...features,
    {
      id: 'sm1', kind: 'surface_mark',
      surface_mark: {
        faces: [face], full_length: false, length: 10,
        mark: { type: 'thread', nominal: 10, pitch: 1.5 },
      },
    },
  ]
}

class MemoryWorkspace {
  private readonly docs = new Map<string, { entry: EntryMeta; text: string }>()

  set(id: string, docKind: 'part' | 'assembly', doc: Dict): void {
    const text = JSON.stringify(doc)
    const rev = (this.docs.get(id)?.entry.rev ?? 0) + 1
    this.docs.set(id, {
      text,
      entry: { id, path: `documents/${id}.json`, kind: 'document', name: id, docKind, rev, contentHash: sha256Hex(text) },
    })
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [...this.docs.values()].map(doc => doc.entry)
  }

  async readEntry(id: string): Promise<WorkspaceEntry> {
    const doc = this.docs.get(id)
    if (doc === undefined) throw new Error(`no entry ${id}`)
    return { ...doc.entry, text: doc.text }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

/** Two placements of the plate, the second turned over: half a turn about the
 *  sheet's vertical, so its hole runs the other way. The holes sit at x 20 and 80. */
const PLACED = {
  a: makeTransform([0, 0, 0], [0, 0, 0, 1]),
  b: makeTransform([100, 0, 0], [0, 1, 0, 0]),
}

async function solveAssembly(
  _docId: string,
  parts: { handle: string; doc_id: string }[],
): Promise<CompositeSolvePayload | null> {
  const transforms: CompositeSolvePayload['transforms'] = {}
  const leaves: NonNullable<CompositeSolvePayload['leaves']> = {}
  for (const part of parts) {
    const transform = PLACED[part.handle as 'a' | 'b']
    transforms[part.handle] = transform
    leaves[part.handle] = [{ doc_id: part.doc_id, transform, visible: true }]
  }
  return {
    transforms, bodies: {}, localAnchors: {}, leaves,
    status: { verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {} },
  }
}

type Host = ReturnType<typeof createProjectionHost>

/** A drawing of `source` with its views, projected once. */
async function drawing(workspace: MemoryWorkspace, source: { doc_id: string; kind: 'part' | 'assembly' }, views: Dict[]) {
  const opened = newDrawingSession({ seed: 7 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  for (const view of views) {
    const added = session.execute(view.type === 'add_base_view' ? { sheet: '@s1', source, ...view } : view)
    if (!added.ok) throw new Error(added.message)
    if (view.type === 'add_base_view') {
      // The thread's side-view lines are hidden lines, so turn them on here.
      const hidden = session.execute({
        type: 'set_view_field', target: `@${view.id}`, field: 'hidden_lines', value: true,
      })
      if (!hidden.ok) throw new Error(hidden.message)
    }
  }
  const projector = async (job: ProjectionJob) => {
    const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale, job.source)
    return reply === null ? null : {
      projections: reply.projections, resolutions: reply.resolutions, notes: reply.notes,
    }
  }
  const host = createProjectionHost({
    engine: session.handle, workspace, projector, assemblySolve: solveAssembly,
    partRefsOf: async () => undefined, occPinTag: OCC_PIN_TAG,
  })
  await refresh(host)
  return { session, host }
}

async function refresh(host: Host): Promise<void> {
  await host.refresh()
  expect(host.state().errors.size, JSON.stringify([...host.state().errors])).toBe(0)
}

const base = (id: string, named: string, at: [number, number]): Dict =>
  ({ type: 'add_base_view', id, orientation: { named }, at })

/** The answer of every drawn line of a view whose pick starts with `prefix`. */
function answers(session: DrawingSession, prefix: string): Map<string, DrawingAnchorResult> {
  const found = new Map<string, DrawingAnchorResult>()
  for (const group of session.handle.render('interactive')) {
    for (const part of group.svg.split('data-pick="').slice(1)) {
      const pick = part.split('"')[0]!
      if (!pick.startsWith(prefix)) continue
      const answer = session.handle.anchorAt(pick, 0, 0)
      if (answer !== null) found.set(pick, answer)
    }
  }
  return found
}

/** A view's thread lines by the part they are. */
function threadLines(session: DrawingSession, view: string, instance?: string): Record<string, DrawingAnchorResult> {
  const lines: Record<string, DrawingAnchorResult> = {}
  for (const [pick, answer] of answers(session, `h:${view}:`)) {
    if (answer.anchor.instance === instance) lines[pick.split(':').pop()!] = answer
  }
  return lines
}

/** The dimension the tool hangs for these picks with the text at `cursor`. */
function dimension(
  session: DrawingSession,
  host: Host,
  picked: DrawingAnchorResult[],
  cursor: [number, number],
  id: string,
): DrawingDimensionRow {
  const picks = picked.map(dimensionPickOf).filter((pick): pick is DrawingDimensionPick => pick !== null)
  expect(picks).toHaveLength(picked.length)
  const inferred = inferDrawingDimension(picks, cursor, { axonometric: false })
  if (inferred.status !== 'hang') throw new Error(`nothing hangs: ${JSON.stringify(inferred)}`)
  const view = picked[0]!.view
  host.seedAnchors(view, picked.map(answer => ({
    query: answer.anchor.ref,
    ...(answer.anchor.instance !== undefined && { instance: answer.anchor.instance }),
  })))
  const added = session.execute({
    type: 'add_dimension', id, view: `@${view}`, ...inferred.kind,
    a: inferred.a, ...(inferred.b !== undefined && { b: inferred.b }), text_at: [0, 40],
  })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  return rowOf(session, id)
}

function rowOf(session: DrawingSession, id: string): DrawingDimensionRow {
  const row = session.handle.dimensions().find(candidate => candidate.id === id)
  if (row === undefined) throw new Error(`no dimension row ${id}`)
  expect(row.status, JSON.stringify(row)).toBe('ok')
  return row
}

function reads(row: DrawingDimensionRow, value: number, text: string): void {
  expect(row.value).toBeCloseTo(value, 6)
  expect(row.text).toBe(text)
}

const FAR: [number, number] = [400, 280]

describeReal('dimensions on cosmetic threads (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('reads M10x1.5 on every line of a counterbored blind hole, and 8.5 on its bore', async () => {
    const workspace = new MemoryWorkspace()
    workspace.set('part-1', 'part', { kind: 'part', features: flange() })
    const { session, host } = await drawing(workspace, { doc_id: 'part-1', kind: 'part' }, [
      base('v1', 'front', [100, 180]),
      base('v2', 'top', [200, 180]),
      {
        type: 'add_section_view', id: 'v3', parent: '@v1',
        line: { type: 'at', orientation: 'vertical', position: 0 }, from: 'right', offset: 200,
      },
      base('v4', 'right', [100, 80]),
    ])

    const arc = threadLines(session, 'v1')
    expect(Object.keys(arc)).toEqual(['major'])
    reads(dimension(session, host, [arc.major!], FAR, 'd1'), 10, 'M10x1.5')

    for (const view of ['v2', 'v3']) {
      const lines = threadLines(session, view)
      expect(Object.keys(lines).sort()).toEqual(['end', 'major', 'major_b'])
      reads(dimension(session, host, [lines.major!], FAR, `${view}-left`), 10, 'M10x1.5')
      reads(dimension(session, host, [lines.major_b!], FAR, `${view}-right`), 10, 'M10x1.5')
      reads(dimension(session, host, [lines.major!, lines.major_b!], FAR, `${view}-both`), 10, 'M10x1.5')
      reads(dimension(session, host, [lines.major_b!, lines.major!], FAR, `${view}-back`), 10, 'M10x1.5')
    }

    // The bore: its two outlines from the side, its own circle from the front.
    const wall = threadLines(session, 'v2').major!.anchor.ref
    const sides = new Map([...answers(session, 'o:v4:').values()]
      .filter(answer => answer.anchor.ref === wall)
      .map(answer => [JSON.stringify(answer.anchor), answer]))
    expect(sides.size).toBe(2)
    reads(dimension(session, host, [...sides.values()], FAR, 'd2'), 8.5, '\u00d88.50')
    const scale = threadLines(session, 'v1').major!.radius! / 5
    const drilled = [...answers(session, 'e:v1:').values()]
      .find(answer => answer.radius !== undefined && Math.abs(answer.radius / scale - 4.25) < 1e-6)
    expect(drilled, 'the drilled circle is drawn').toBeDefined()
    reads(dimension(session, host, [drilled!], FAR, 'd3'), 8.5, '\u00d88.50')

    // The centre mark tool reaches the bore through the thread over it.
    expect(arc.major!.centre_mark).toEqual({ ...drilled!.anchor, role: 'center' })
    expect(threadLines(session, 'v2').major!.centre_mark).toEqual({ ref: wall, role: 'axis' })
    host.dispose()
    session.dispose()
  }, 180_000)

  it('follows the model from M6 to M8 and prints in every format', async () => {
    const workspace = new MemoryWorkspace()
    workspace.set('part-1', 'part', { kind: 'part', features: plateWith(M6) })
    const { session, host } = await drawing(workspace, { doc_id: 'part-1', kind: 'part' }, [base('v1', 'front', [160, 180])])
    reads(dimension(session, host, [threadLines(session, 'v1').major!], FAR, 'd1'), 6, 'M6x1')

    workspace.set('part-1', 'part', { kind: 'part', features: plateWith(M8, 6.8) })
    await refresh(host)
    reads(rowOf(session, 'd1'), 8, 'M8x1.25')

    const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)
    expect(session.handle.exportSvg('s1')).toContain('>M8x1.25<')
    expect(text(session.handle.exportPdf())).toContain('(M8x1.25) Tj')
    expect(text(session.handle.exportDxf('s1'))).toContain('\nM8x1.25\n')
    host.dispose()
    session.dispose()
  }, 180_000)

  it('reads the thread of one assembly instance beside another', async () => {
    const workspace = new MemoryWorkspace()
    workspace.set('plate', 'part', { kind: 'part', features: plateWith(M6) })
    const instance = (id: string, handle: 'a' | 'b') => ({
      id, kind: 'part_instance',
      instance: { handle, doc_id: 'plate', doc_rev: 0, transform: PLACED[handle], fixed: true },
    })
    workspace.set('machine', 'assembly', {
      version: 7, kind: 'assembly', features: [instance('i1', 'a'), instance('i2', 'b')],
    })
    const { session, host } = await drawing(workspace, { doc_id: 'machine', kind: 'assembly' }, [base('v1', 'top', [160, 180])])
    const [first, second] = [threadLines(session, 'v1', 'a'), threadLines(session, 'v1', 'b')]
    reads(dimension(session, host, [first.major!, first.major_b!], FAR, 'd1'), 6, 'M6x1')
    reads(dimension(session, host, [second.major_b!], FAR, 'd2'), 6, 'M6x1')
    // The two major lines face each other, since the turn swaps the second's sides.
    expect(dimension(session, host, [first.major!, second.major!], FAR, 'd3').value).toBeCloseTo(60 - 6, 6)
    expect(dimension(session, host, [first.major!, second.major_b!], FAR, 'd4').value).toBeCloseTo(60, 6)
    host.dispose()
    session.dispose()
  }, 180_000)

  it('reads the thread of a part mirrored in place', async () => {
    const workspace = new MemoryWorkspace()
    workspace.set('part-1', 'part', { kind: 'part', features: mirroredPlate() })
    const { session, host } = await drawing(workspace, { doc_id: 'part-1', kind: 'part' }, [
      base('v1', 'front', [100, 180]), base('v2', 'top', [250, 180]),
    ])
    reads(dimension(session, host, [threadLines(session, 'v1').major!], FAR, 'd1'), 6, 'M6x1')
    reads(dimension(session, host, [threadLines(session, 'v2').major_b!], FAR, 'd2'), 6, 'M6x1')
    host.dispose()
    session.dispose()
  }, 180_000)

  it('draws and dimensions a surface-marked bore from an extrude cut', async () => {
    const workspace = new MemoryWorkspace()
    workspace.set('part-1', 'part', { kind: 'part', features: await markedBorePlate() })
    const { session, host } = await drawing(workspace, { doc_id: 'part-1', kind: 'part' }, [
      base('v1', 'front', [100, 180]), base('v2', 'top', [250, 180]),
    ])
    const arc = threadLines(session, 'v1')
    expect(Object.keys(arc)).toEqual(['major'])
    reads(dimension(session, host, [arc.major!], FAR, 'd1'), 6, 'M6x1')
    const side = threadLines(session, 'v2')
    expect(Object.keys(side).sort()).toEqual(['end', 'major', 'major_b'])
    reads(dimension(session, host, [side.major!, side.major_b!], FAR, 'd2'), 6, 'M6x1')
    host.dispose()
    session.dispose()
  }, 180_000)

  it('dimensions the thread end of a surface-marked shaft', async () => {
    const workspace = new MemoryWorkspace()
    workspace.set('part-1', 'part', { kind: 'part', features: await markedShaft() })
    const { session, host } = await drawing(workspace, { doc_id: 'part-1', kind: 'part' }, [
      base('v1', 'front', [100, 180]),
    ])
    const lines = threadLines(session, 'v1')
    expect(Object.keys(lines).sort()).toEqual(['end', 'major', 'major_b'])
    reads(dimension(session, host, [lines.major!], FAR, 'diameter'), 10, 'M10x1.5')
    const end = lines.end!
    const endY = (end.span![0][1] + end.span![1][1]) / 2
    const cap = [
      ...answers(session, 'o:v1:').values(),
      ...answers(session, 'e:v1:').values(),
    ].find((answer) => {
      const span = answer.span
      if (span === undefined) return false
      const horizontal = Math.abs(span[1][1] - span[0][1]) < 1e-6
      const y = (span[0][1] + span[1][1]) / 2
      return horizontal && Math.abs(y - endY) > 1
    })
    expect(cap, 'a shaft end outline beside the thread end').toBeDefined()
    const row = dimension(session, host, [end, cap!], FAR, 'thread-end')
    expect(row.value).toBeCloseTo(10, 6)
    host.dispose()
    session.dispose()
  }, 180_000)
})
