// @vitest-environment node
//
// The section cut against real OCC: the half-space cut through the plate's hole
// axis leaves two material regions with the hole gap between them, and the
// same cut is the checked-in `box-hole-section` fixture the Rust golden reads.
// The `Through`/`At` associativity of the request is pinned in Rust
// (`render::tests`), where the projection tables are plain data.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { sourceTableForBody, type BodySourcePayload } from '@/kernel/drawing/sourceTables'
import { runEphemeralBuild } from '@/kernel/solveLocally'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import { projectViews } from '../projectViews'
import { decodeDvp, encodeDvp, type DvpProjection, type DvpRegion, type DvpRegionCurve } from '../dvpCodec'
import { DVP_VERSION, type ProjectionNote, type ViewFrame } from '../types'
import { makeTransform } from '@/utils/transform3d'
import {
  FRAMES,
  blocksAlongX,
  boxDoc,
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  plateWithHole,
  rectSketch,
  sectionProfiles,
  solveBytes,
  threadedPlate,
} from './projectTestUtils'

const docWasm = loadDocWasmNode()

const FIXTURE_DIR = fileURLToPath(new URL('../../../../../drawing-core/tests/fixtures/', import.meta.url))
const UPDATE = process.env.DVP_UPDATE === '1'

// A vertical line through the hole's axis at (20, 15): the viewer stands on
// the right, so the plane is x = 20 and the material at x > 20 is removed.
const SECTION: ViewFrame = {
  ...FRAMES.right,
  section: { origin: [20, 15, 5], normal: [1, 0, 0] },
}

/** The cut plane x = `x`, seen from +x, or from -x. */
function cutAtX(x: number, from: 'right' | 'left' = 'right'): ViewFrame {
  return from === 'right'
    ? { ...FRAMES.right, section: { origin: [x, 0, 0], normal: [1, 0, 0] } }
    : { origin: [0, 0, 0], dir: [1, 0, 0], x_dir: [0, 0, 1], section: { origin: [x, 0, 0], normal: [-1, 0, 0] } }
}

/** The cut plane z = `z`, seen from the front. */
function cutAtZ(z: number): ViewFrame {
  return { ...FRAMES.front, section: { origin: [0, 0, z], normal: [0, 0, 1] } }
}

async function cut(spec: Record<string, unknown>, frame: ViewFrame): Promise<{
  decoded: DvpProjection
  notes: ProjectionNote[]
}> {
  const result = await projectViews(spec, undefined, [frame], [], 1)
  if (result === null) throw new Error('OCC unavailable')
  return { decoded: decodeDvp(result.projections[0]!), notes: result.notes }
}

/** The body rows a view draws lines of. */
function drawnParts(decoded: DvpProjection): number[] {
  const rows = decoded.segments.map(segment => (
    segment.sourceKind === 0 ? decoded.edges[segment.source].body : decoded.faces[segment.source].body
  ))
  return [...new Set(rows)].sort((a, b) => a - b)
}

function hatchedParts(decoded: DvpProjection): number[] {
  return [...new Set((decoded.regions ?? []).map(region => region.body))].sort((a, b) => a - b)
}

type Point = [number, number]

function curveEnds(curve: DvpRegionCurve): [Point, Point] {
  const p = curve.params
  if (curve.curve === 0) return [[p[0], p[1]], [p[2], p[3]]]
  if (curve.curve === 3) return [[p[1], p[2]], [p[p.length - 2], p[p.length - 1]]]
  const at = (t: number): Point => {
    if (curve.curve === 1) return [p[0] + p[2] * Math.cos(t), p[1] + p[2] * Math.sin(t)]
    const x = p[2] * Math.cos(t)
    const y = p[3] * Math.sin(t)
    return [p[0] + x * Math.cos(p[4]) - y * Math.sin(p[4]), p[1] + x * Math.sin(p[4]) + y * Math.cos(p[4])]
  }
  return curve.curve === 1 ? [at(p[3]), at(p[4])] : [at(p[5]), at(p[6])]
}

/**
 * Walk every loop of a view. A line or polyline must start where the curve
 * before it ended; an arc is stored counter-clockwise, so it may be met at
 * either end. Returns how many arcs were walked each way.
 */
function walkLoops(decoded: DvpProjection): { loops: number; forward: number; backward: number } {
  const seen = { loops: 0, forward: 0, backward: 0 }
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6
  for (const region of decoded.regions ?? []) {
    for (const loop of region.loops) {
      seen.loops++
      const lines = loop.curves.findIndex(curve => curve.curve === 0 || curve.curve === 3)
      if (lines < 0) {
        // A closed circle or ellipse is its own loop.
        expect(loop.curves).toHaveLength(1)
        const [a, b] = curveEnds(loop.curves[0])
        expect(near(a, b), 'a lone curve closes on itself').toBe(true)
        continue
      }
      const curves = [...loop.curves.slice(lines), ...loop.curves.slice(0, lines)]
      const start = curveEnds(curves[0])[0]
      let end = start
      for (const [index, curve] of curves.entries()) {
        const [a, b] = curveEnds(curve)
        if (near(a, end)) {
          end = b
          if (curve.curve === 1 || curve.curve === 2) seen.forward++
          continue
        }
        const turned = (curve.curve === 1 || curve.curve === 2) && near(b, end)
        expect(turned, `curve ${index} (${curve.curve}) starts at ${a}, the one before ended at ${end}`).toBe(true)
        end = a
        seen.backward++
      }
      expect(near(end, start), 'the loop closes').toBe(true)
    }
  }
  return seen
}

function regionBounds(region: DvpRegion): [number, number] {
  let min = Infinity
  let max = -Infinity
  for (const loop of region.loops) {
    for (const curve of loop.curves) {
      if (curve.curve !== 0) continue
      for (let at = 0; at < curve.params.length; at += 2) {
        min = Math.min(min, curve.params[at + 1])
        max = Math.max(max, curve.params[at + 1])
      }
    }
  }
  return [min, max]
}

function gapCenter(decoded: DvpProjection): number | null {
  const spans = (decoded.regions ?? [])
    .map(regionBounds)
    .sort((a, b) => a[0] - b[0])
  if (spans.length < 2) return null
  return (spans[0][1] + spans[spans.length - 1][0]) / 2
}

/** Write or drift-check one checked-in projection and its JSON twin. */
function checkFixture(stem: string, decoded: DvpProjection): void {
  const dvp = `${FIXTURE_DIR}${stem}.dvp`
  const json = `${FIXTURE_DIR}${stem}.json`
  const normalised: DvpProjection = { ...decoded, hlrMs: 0 }
  const bytes = encodeDvp(normalised)
  const twin = `${JSON.stringify({
    version: DVP_VERSION,
    unit_to_mm: normalised.unitToMm,
    frame: normalised.frame,
    strings: normalised.strings ?? [],
    bodies: normalised.bodies.map(body => ({ id: body.id, instance_path: body.instancePath })),
    edges: normalised.edges.map(edge => ({ body: edge.body, query: edge.query, geom: edge.geom })),
    vertices: normalised.vertices.map(vertex => ({ body: vertex.body, query: vertex.query, point: vertex.point })),
    faces: normalised.faces.map(face => ({
      body: face.body, query: face.query, surface: face.surface,
      centroid: face.centroid, normal: face.normal, frame: face.frame,
    })),
    segments: normalised.segments.map(segment => ({
      class: segment.cls, source_kind: segment.sourceKind, source: segment.source,
      curve: segment.curve, params: segment.params,
    })),
    regions: normalised.regions ?? [],
    threads: normalised.threads ?? [],
    depth_near: normalised.depthNear,
    depth_far: normalised.depthFar,
    hlr_ms: normalised.hlrMs,
  }, null, 2)}\n`
  if (UPDATE) {
    writeFileSync(dvp, bytes)
    writeFileSync(json, twin)
    return
  }
  expect(existsSync(dvp), 'run just drawing-fixtures').toBe(true)
  expect(Buffer.from(bytes).equals(readFileSync(dvp)), `${stem}.dvp differs`).toBe(true)
  expect(readFileSync(json, 'utf8'), `${stem}.json differs`).toBe(twin)
}

/** The hole's cylindrical face query, for a `Through` axis line. */
async function holeAxisQuery(spec: Record<string, unknown>): Promise<string> {
  const result = await runEphemeralBuild(spec, undefined, (built) => {
    const bodyId = Object.keys(built.response.bodies)[0]
    const part = (built.response.bodies as Record<string, BodySourcePayload>)[bodyId]
    const body = built.store[bodyId]
    if (part === undefined || body.shape === null) throw new Error('the plate did not build')
    const solid = built.table.get<never>(body.shape) as never
    const table = sourceTableForBody(built.oc, built.scope, solid, { ...part, id: bodyId }, 0)
    let query = ''
    table.faceByCanon.forEach((render, canon) => {
      const fact = table.faceFacts[canon]
      if (fact?.surfaceType === 'cylinderface' && fact.surfaceFrame?.axis[2] !== undefined
        && Math.abs(fact.surfaceFrame.axis[2]) > 0.99) {
        query = table.faceQueries[render]
      }
    })
    return query
  })
  if (result === null || result === '') throw new Error('no hole axis face')
  return result
}

/** `plateWithHole` with its free point pinned, so the fixture is fully constrained. */
function constrainedPlate(): Record<string, unknown> {
  const spec = plateWithHole(10)
  const features = (spec.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'sketch' || feature.id !== 'skHole') return feature
    return {
      ...feature,
      constraints: [{ id: 'hole-fix', kind: 'fixed', target: { entity: 'hole' } }],
    }
  })
  return { ...spec, features }
}

function plateText(x: number, y: number): string {
  const spec = constrainedPlate()
  const features = (spec.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'sketch' || feature.id !== 'skHole') return feature
    const initial = feature.initial as Record<string, unknown>
    return { ...feature, initial: { ...initial, hole: [x, y] } }
  })
  return stringifyYaml({ kind: 'part', features })
}

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Plate.yaml',
      kind: 'document',
      name: 'Plate',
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

describeReal('section view (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    if (docWasm) installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('cuts through the hole axis into two hatched regions', async () => {
    const result = await projectViews(constrainedPlate(), undefined, [FRAMES.front, SECTION], [], 1)
    expect(result).not.toBeNull()
    const projections = result!.projections
    expect(projections.length).toBe(2)
    const decoded = decodeDvp(projections[1]!)
    expect(decoded.regions, 'the version 2 region table').toBeDefined()
    const regions = decoded.regions ?? []
    expect(regions.length, 'the hole splits the cap into two regions').toBe(2)
    for (const region of regions) {
      expect(region.loops.length).toBeGreaterThanOrEqual(1)
      expect(region.loops.filter(loop => loop.outer).length).toBe(1)
      for (const loop of region.loops) {
        for (const curve of loop.curves) {
          expect(curve.face).toBeLessThan(decoded.faces.length)
        }
      }
    }
    const spans = regions.map(regionBounds).sort((a, b) => a[0] - b[0])
    expect(spans[0][0]).toBeLessThan(11.001)
    expect(spans[0][1]).toBeLessThan(11.001 + 1e-6)
    expect(spans[1][0]).toBeGreaterThan(18.999)
    expect(spans[1][1]).toBeGreaterThan(29.999)
    const names = decoded.faces.map((face, index) => `${index}:${face.query}`)
    expect(names.some(name => name.includes('cylinderface')), names.join('\n')).toBe(true)

    // The checked-in fixture is the same real cut, so the Rust golden reads a
    // current buffer with the region table.
    checkFixture('box-hole-section', decoded)
  }, 300_000)

  it('keeps a body behind the plane whole, cuts the middle one and drops the one in front', async () => {
    const { decoded, notes } = await cut(blocksAlongX(0, 20, 40), cutAtX(25))
    expect(notes).toEqual([])
    expect(decoded.bodies.map(body => body.id)).toEqual(['body_ex0', 'body_ex1', 'body_ex2'])
    expect(drawnParts(decoded)).toEqual([0, 1])
    expect(hatchedParts(decoded)).toEqual([1])
    // The block behind is not cut: all of its edges and vertices are there.
    expect(decoded.edges.filter(edge => edge.body === 0)).toHaveLength(12)
    expect(decoded.vertices.filter(vertex => vertex.body === 0)).toHaveLength(8)
    expect(decoded.faces.some(face => face.body === 2)).toBe(false)
  }, 300_000)

  it('draws a body that touches the plane from behind and drops one that touches it from the front', async () => {
    const { decoded } = await cut(blocksAlongX(0, 10), cutAtX(10))
    expect(drawnParts(decoded)).toEqual([0])
    expect(decoded.regions ?? []).toEqual([])
    const turned = await cut(blocksAlongX(0, 10), cutAtX(10, 'left'))
    expect(drawnParts(turned.decoded)).toEqual([1])
    expect(turned.decoded.regions ?? []).toEqual([])
  }, 300_000)

  it('leaves a listed body whole where the plane passes through it, and ignores a path that names none', async () => {
    const frame = cutAtX(25)
    const uncut = (...paths: string[]): ViewFrame => ({ ...frame, section: { ...frame.section!, uncut: paths } })
    const middle = await cut(blocksAlongX(0, 20, 40), uncut('body_ex1', 'body_gone'))
    expect(middle.notes).toEqual([])
    expect(drawnParts(middle.decoded)).toEqual([0, 1])
    expect(hatchedParts(middle.decoded)).toEqual([])
    expect(middle.decoded.edges.filter(edge => edge.body === 1)).toHaveLength(12)

    // One wholly in front of the plane is removed like any other: it would
    // float before the section, and the list is about what the plane cuts.
    const front = await cut(blocksAlongX(0, 20, 40), uncut('body_ex2'))
    expect(drawnParts(front.decoded)).toEqual([0, 1])
    expect(hatchedParts(front.decoded)).toEqual([1])
    // One that only touches the plane from the front is in front of it too.
    const touching = await cut(blocksAlongX(0, 25), uncut('body_ex1'))
    expect(drawnParts(touching.decoded)).toEqual([0])
    // One behind it stays as it is.
    const behind = await cut(blocksAlongX(0, 20, 40), uncut('body_ex0'))
    expect(drawnParts(behind.decoded)).toEqual([0, 1])
  }, 300_000)

  it('has an empty picture when every body is in front of the plane', async () => {
    const { decoded, notes } = await cut(blocksAlongX(0, 20), cutAtX(-5))
    expect(decoded.bodies).toHaveLength(2)
    expect(decoded.segments).toEqual([])
    expect(notes).toEqual([])
  }, 300_000)

  it('hatches only the cut part of a step whose face lies in the plane', async () => {
    // A 20 high foot up to x = 10 with a 10 high toe up to x = 20: the plane
    // x = 10 cuts the toe and carries the foot's upper side face.
    const step = {
      features: [
        rectSketch('sk1', 20, 10), extrude('sk1', 'ex1', 10),
        rectSketch('sk2', 10, 10, '@builtin_plane_front', { offsetY: 10 }),
        {
          id: 'ex2', kind: 'extrude',
          extrude: { sketch: '$sk2', distance: 10, direction: 'normal', operation: 'add', target: '@body_ex1' },
        },
      ],
    }
    const { decoded } = await cut(step, cutAtX(10))
    expect(decoded.regions).toHaveLength(1)
    const [low, high] = regionBounds(decoded.regions![0])
    expect(low).toBeCloseTo(0, 6)
    expect(high).toBeCloseTo(10, 6)
  }, 300_000)

  it('chains every loop of a plate, a shelled box and a drilled cylinder end to start', async () => {
    const plate = walkLoops((await cut(constrainedPlate(), SECTION)).decoded)
    expect(plate.loops).toBe(2)
    const shelled = {
      features: [
        rectSketch('sk1', 40, 30), extrude('sk1', 'ex1', 10),
        { id: 'sh1', kind: 'shell', shell: { faces: [], thickness: 2, direction: 'inward', source_body: '@body_ex1' } },
      ],
    }
    const shell = (await cut(shelled, cutAtX(20))).decoded
    expect(walkLoops(shell).loops).toBe(2)
    expect(shell.regions).toHaveLength(1)
    const drilled = {
      features: [
        circleSketch('sk1', 0, 0, 20, '@builtin_plane_front'), extrude('sk1', 'ex1', 20),
        circleSketch('sk2', 0, -10, 6, '@builtin_plane_top'),
        {
          id: 'ex2', kind: 'extrude',
          extrude: { sketch: '$sk2', distance: 30, direction: 'symmetric', operation: 'cut', target: '@body_ex1' },
        },
      ],
    }
    const across = (await cut(drilled, cutAtZ(10))).decoded
    expect(across.regions, 'the drill splits the disc').toHaveLength(2)
    const arcs = walkLoops(across)
    expect(arcs.loops).toBe(2)
    expect(arcs.forward + arcs.backward, 'each half has its round side').toBeGreaterThanOrEqual(2)
    expect(walkLoops((await cut(drilled, cutAtX(0))).decoded).loops).toBe(2)
  }, 300_000)

  it('cuts one whole face where the plane only touches a bore, from either side', async () => {
    // The 8 mm hole spans x 16 to 24. At 16 the bore touches the plane from the
    // removed side, and the kernel splits the cut face along the contact line.
    const { decoded, notes } = await cut(constrainedPlate(), cutAtX(16))
    expect(notes).toEqual([])
    expect(decoded.regions).toHaveLength(1)
    expect(walkLoops(decoded).loops).toBe(1)
    const [low, high] = regionBounds(decoded.regions![0])
    expect([low, high]).toEqual([expect.closeTo(0, 6), expect.closeTo(30, 6)])
    // One line per wall: an anchor on a wall in two pieces would be ambiguous.
    expect(decoded.regions![0].loops[0].curves).toHaveLength(4)
    // The contact line of a blind bore ends inside the cut face, which stays in
    // one piece with one wall split.
    const plate = constrainedPlate()
    const blind = {
      ...plate,
      features: (plate.features as Array<Record<string, unknown>>).map(feature => (
        feature.kind === 'hole'
          ? { ...feature, hole: { ...(feature.hole as object), depth_mode: 'blind', depth: 5 } }
          : feature
      )),
    }
    const touched = (await cut(blind, cutAtX(16))).decoded
    expect(touched.regions).toHaveLength(1)
    expect(walkLoops(touched).loops).toBe(1)
    expect(touched.regions![0].loops[0].curves).toHaveLength(4)
    // At 24 the kept bore reaches the plane, so the contact line is an edge.
    const kept = (await cut(constrainedPlate(), cutAtX(24))).decoded
    expect(walkLoops(kept).loops).toBe(2)
    expect(hatchedParts(kept)).toEqual([0])
  }, 300_000)

  it('chains an outline whose arcs turn both ways, the fixture the hatcher is tested on', async () => {
    const top = await projectViews(sectionProfiles(), undefined, [FRAMES.top, cutAtZ(5)], [], 1)
    const decoded = decodeDvp(top!.projections[1]!)
    expect(hatchedParts(decoded)).toEqual([0, 1, 2])
    const walked = walkLoops(decoded)
    expect(walked.loops).toBe(4)
    expect(walked.forward).toBe(1)
    expect(walked.backward).toBe(1)
    checkFixture('section-profiles-top', decodeDvp(top!.projections[0]!))
    checkFixture('section-profiles-section', decoded)
  }, 300_000)

  it('gives a body the same row in every section, whatever the cut removes', async () => {
    const spec = blocksAlongX(40, 0, 20)
    const removes = (await cut(spec, cutAtX(25))).decoded
    const keeps = (await cut(spec, cutAtZ(5))).decoded
    expect(hatchedParts(removes)).toEqual([2])
    expect(hatchedParts(keeps)).toEqual([0, 1, 2])
    expect(removes.bodies).toEqual(keeps.bodies)

    const block = { ...boxDoc(10, 10, 10), id: 'part-box' }
    const parts = [40, 0, 20].map(x => ({
      path: `at${x}`, spec: block, transform: makeTransform([x, 0, 0], [0, 0, 0, 1]),
    }))
    const assembly = await projectViews({}, undefined, [cutAtX(25), cutAtZ(5)], [], 1, { kind: 'assembly', parts })
    const [a, b] = assembly!.projections.map(bytes => decodeDvp(bytes!))
    expect(hatchedParts(a)).toEqual([2])
    expect(hatchedParts(b)).toEqual([0, 1, 2])
    expect(a.bodies).toEqual(b.bodies)
    expect(a.bodies[2].instancePath).toBe('at20')
  }, 300_000)

  it('puts a tapped hole on its own body when the cut removes the body before it', async () => {
    const parts = [
      { path: 'front', spec: { ...boxDoc(10, 10, 10), id: 'part-box' }, transform: makeTransform([60, 0, 0], [0, 0, 0, 1]) },
      { path: 'tapped', spec: { ...threadedPlate(), id: 'part-tapped' }, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]) },
    ]
    const result = await projectViews({}, undefined, [cutAtX(20)], [], 1, { kind: 'assembly', parts })
    const decoded = decodeDvp(result!.projections[0]!)
    expect(decoded.bodies.map(body => body.instancePath)).toEqual(['front', 'tapped'])
    expect(drawnParts(decoded)).toEqual([1])
    expect(decoded.threads).toHaveLength(1)
    expect(decoded.faces[decoded.threads![0].face].body).toBe(1)
  }, 300_000)

  it('a Through line follows the hole and an At line stays', async () => {
    if (!docWasm) return
    const hole = await holeAxisQuery(constrainedPlate())
    const workspace = new MemoryWorkspace(plateText(20, 15))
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
      line: {
        type: 'through', orientation: 'vertical',
        anchor: { ref: hole, role: 'axis' },
      },
      from: 'right', offset: 90,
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
    const first = decodeDvp(host.viewProjections().get('v2')!)
    expect(gapCenter(first)).toBeCloseTo(15, 6)

    // Move the hole in y: the plane follows its axis, so the gap moves.
    workspace.setText(plateText(24, 20))
    await host.refresh()
    const moved = decodeDvp(host.viewProjections().get('v2')!)
    expect(gapCenter(moved)).toBeCloseTo(20, 6)

    // An At line stays at the box centre's x, so the hole at x = 24 is no
    // longer cut and the cap is one solid region.
    execute({
      type: 'set_section_field', target: '@v2', field: 'line',
      value: { type: 'at', orientation: 'vertical', position: 0 },
    })
    await host.refresh()
    const fixed = decodeDvp(host.viewProjections().get('v2')!)
    expect(fixed.regions?.length).toBe(1)
    expect(fixed.regions?.[0].loops.length).toBe(1)
    session.dispose()
  }, 300_000)
})
