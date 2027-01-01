// @vitest-environment node
//
// The helper numbers a segment's source in the ORIGINAL shape's
// `TopExp::MapShapes` explorer order. `sourceTables.ts` maps that to the body's
// render row through the same walks naming uses; this test pins the pin: the
// canonical edge `i` a projection names must be the edge whose geometry the
// body publishes at the mapped render index, and the same for faces.
//
// Six generated fixtures plus ten corpus documents. A mismatch is a bug in
// `sourceTables.ts`, never a reason to index by position.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { SharedHarness } from '../../occ/sharedHarness'
import { canonicalEdges, canonicalFaces } from '../../occ/partNames'
import { readSolidEdges } from '../../occ/primitives'
import { projectShapes } from '../../occ/hlr'
import type { OccShape } from '../../occ/occTypes'
import type { EdgeData, PartResult } from '../../../types/cad'
import { stableJson } from '../../builderHash'
import { sourceTableForBody, type BodySourceTable } from '../sourceTables'
import type { ViewFrame } from '../types'
import { FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

/** Project a model point through a view frame. */
function projectPoint(point: readonly number[], frame: ViewFrame): [number, number] {
  const viewer = [-frame.dir[0], -frame.dir[1], -frame.dir[2]]
  const yDir = [
    viewer[1] * frame.x_dir[2] - viewer[2] * frame.x_dir[1],
    viewer[2] * frame.x_dir[0] - viewer[0] * frame.x_dir[2],
    viewer[0] * frame.x_dir[1] - viewer[1] * frame.x_dir[0],
  ]
  const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  return [dot(point, frame.x_dir), dot(point, yDir)]
}

/**
 * The segment's 2D curve really is this edge's geometry in this frame. A source
 * index off by one names a different edge and fails here: a line's projected
 * endpoints must lie on the edge's projected line, a conic's centre/radius (and
 * an ellipse's axes) must match.
 */
function assertSegmentGeometry(
  table: BodySourceTable,
  raw: ReturnType<typeof projectShapes>,
  label: string,
  algo: 'exact' | 'poly',
): void {
  const frame = FRAMES.front
  for (let i = 0; i < raw.segClass.length; i++) {
    if (raw.segSourceKind[i] !== 0) continue
    const render = table.edgeByCanon[raw.segSource[i]]
    if (render === undefined || render < 0) continue
    const edge = table.edges[render]
    const start = raw.segParamStart[i]
    const end = raw.segParamStart[i + 1]
    const p = raw.params.subarray(start, end)
    const curve = raw.segCurve[i]
    if (curve === 3) continue  // a spline piece is sampled, not the edge's own conic
    // Polygonal HLR turns every conic into chords, so a conic's 2D curve is no
    // longer its projected analytic curve. The line-edge checks still hold.
    if (algo === 'poly' && edge.kind !== 'line') continue
    assertEdgeCurve(table.bodyId, edge, curve, p, frame, `${label}/${table.bodyId}: segment ${i}`)
  }
}

function assertEdgeCurve(
  bodyId: string,
  edge: EdgeData,
  curve: number,
  params: Float64Array,
  frame: ViewFrame,
  where: string,
): void {
  // A sampled spline's polyline is not its EdgeData samples, and a straight
  // spline can come back as an ordinary line; its shape is not one conic.
  if (edge.kind === 'spline') return

  if (curve === 0 && edge.kind === 'line') {
    const [x0, y0] = projectPoint(edge.start, frame)
    const [x1, y1] = projectPoint(edge.end, frame)
    const dx = x1 - x0
    const dy = y1 - y0
    const span = Math.hypot(dx, dy)
    if (span < 1e-9) return  // edge-on; the helper emits no ordinary line piece
    for (const [x, y] of [[params[0], params[1]], [params[2], params[3]]] as const) {
      const cross = Math.abs((x - x0) * dy - (y - y0) * dx) / span
      expect(cross, `${where}: line endpoint is off ${bodyId}'s edge`).toBeLessThan(1e-6)
      const t = ((x - x0) * dx + (y - y0) * dy) / (span * span)
      expect(t, `${where}: line piece leaves the edge's extent`).toBeGreaterThanOrEqual(-1e-6)
      expect(t, `${where}: line piece leaves the edge's extent`).toBeLessThanOrEqual(1 + 1e-6)
    }
    return
  }

  if (curve === 0 && (edge.kind === 'circle' || edge.kind === 'arc' || edge.kind === 'ellipse')) {
    // A conic seen edge-on projects to a line through its projected centre.
    const [cx, cy] = projectPoint(edge.center, frame)
    const reach = edge.kind === 'ellipse' ? Math.max(edge.a, edge.b) : edge.radius
    for (const [x, y] of [[params[0], params[1]], [params[2], params[3]]] as const) {
      expect(Math.abs(y - cy), `${where}: edge-on conic leaves the diameter line`).toBeLessThan(1e-6)
      expect(Math.hypot(x - cx, y - cy), `${where}: edge-on conic endpoint exceeds its radius`).toBeLessThanOrEqual(reach + 1e-6)
    }
    return
  }

  if ((curve === 1 || curve === 2) && (edge.kind === 'circle' || edge.kind === 'arc' || edge.kind === 'ellipse')) {
    const [cx, cy] = projectPoint(edge.center, frame)
    expect(params[0], `${where}: conic centre x`).toBeCloseTo(cx, 6)
    expect(params[1], `${where}: conic centre y`).toBeCloseTo(cy, 6)
    if (edge.kind === 'ellipse') {
      expect(curve, `${where}: an ellipse projects as an ellipse`).toBe(2)
      expect(params[2], `${where}: ellipse a`).toBeCloseTo(edge.a, 6)
      expect(params[3], `${where}: ellipse b`).toBeCloseTo(edge.b, 6)
      const [ax, ay] = projectPoint(edge.x_axis, frame)
      const angle = Math.atan2(ay, ax)
      const delta = params[4] - angle
      expect(Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))), `${where}: ellipse rotation`).toBeLessThan(1e-6)
    } else {
      expect(curve, `${where}: a circle/arc projects as an arc`).toBe(1)
      expect(params[2], `${where}: circle radius`).toBeCloseTo(edge.radius, 6)
    }
    return
  }
  throw new Error(`${where}: curve ${curve} does not describe edge kind ${edge.kind}`)
}

const CORPUS = fileURLToPath(new URL('../../../wasm-kernel/regression-baseline.json', import.meta.url))
const CORPUS_LABELS = [
  'box_extrude_5x5x5',
  'box_with_cut_10x10',
  'two_bodies_new_operation',
  'revolve_360deg',
  'box_with_hole',
  'box_with_fillet',
  'box_with_chamfer',
  'boolean_union',
  'chain_extrude_cut',
  'circular_array_3copies',
]

interface StoreEntry {
  id: string
  shape: unknown
}

describeReal('canonical source order (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  function checkSpec(spec: Record<string, unknown>, label: string, algo: 'exact' | 'poly' = 'exact'): void {
    const response = h.run(spec)
    const state = response._build_state
    const last = state.feature_order[state.feature_order.length - 1]
    const store = (state.checkpoints[last]?.body_store_snapshot ?? {}) as Record<string, StoreEntry>
    const bodies = response.bodies as Record<string, PartResult>
    for (const [bodyId, body] of Object.entries(store)) {
      if (body.shape == null) continue
      const part = bodies[bodyId]
      if (part === undefined || part.mesh?.face_queries === undefined) continue
      const solid = h.table.get<OccShape>(body.shape as never)
      const scope = new DisposeScope()
      try {
        const table = sourceTableForBody(oc!, scope, solid, { ...part, id: bodyId }, 0)

        // The helper's own source index, resolved through this table, must name
        // the edge whose projected geometry the segment carries.
        const raw = projectShapes(oc!, scope, [solid], FRAMES.front, {
          algo, hidden: true, smooth: true, sewn: true, outline: true,
        })
        assertSegmentGeometry(table, raw, label, algo)

        const rows = readSolidEdges(oc!, scope, solid)
        const rowByCanon = new Map(rows.map((row) => [row.canon, row]))
        const canonEdges = canonicalEdges(oc!, scope, solid)
        expect(table.edgeByCanon.length).toBe(canonEdges.length)
        for (let canon = 0; canon < table.edgeByCanon.length; canon++) {
          const render = table.edgeByCanon[canon]
          const row = rowByCanon.get(canon)
          if (row === undefined) {
            expect(render, `${label}/${bodyId}: degenerated edge ${canon} must map to no row`).toBe(-1)
            continue
          }
          expect(render, `${label}/${bodyId}: canonical edge ${canon} has no render row`).toBeGreaterThanOrEqual(0)
          expect(stableJson(part.edges?.[render]), `${label}/${bodyId}: canonical edge ${canon}`)
            .toBe(stableJson(row.ed))
        }

        const faceCanons = canonicalFaces(oc!, scope, solid)
        expect(table.faceByCanon.length).toBe(faceCanons.length)
        for (let canon = 0; canon < table.faceByCanon.length; canon++) {
          const render = table.faceByCanon[canon]
          expect(render, `${label}/${bodyId}: canonical face ${canon} has no render row`).toBeGreaterThanOrEqual(0)
          const fact = table.faceFacts[canon]
          const face = part.mesh?.face_data?.[render]
          if (face === undefined) throw new Error(`${label}/${bodyId}: face ${canon} has no face_data row`)
          expect(face.surface_type, `${label}/${bodyId}: canonical face ${canon} type`).toBe(fact.surfaceType)
          for (let k = 0; k < 3; k++) {
            expect(face.centroid[k], `${label}/${bodyId}: canonical face ${canon} centroid[${k}]`)
              .toBeCloseTo(fact.centroid[k], 9)
          }
        }
      } finally {
        scope.dispose()
      }
    }
  }

  it('maps every canonical edge and face of the six fixtures', async () => {
    const specs = await fixtureSpecs()
    for (const [name, { spec }] of Object.entries(specs)) checkSpec(spec, name)
  }, 600_000)

  it('maps every canonical edge and face of ten corpus documents', () => {
    const entries = JSON.parse(readFileSync(CORPUS, 'utf8')) as { label: string; spec: Record<string, unknown> }[]
    const byLabel = new Map(entries.map((entry) => [entry.label, entry.spec]))
    for (const label of CORPUS_LABELS) {
      const spec = byLabel.get(label)
      expect(spec, `corpus has ${label}`).toBeDefined()
      // Polygonal: the circular-array exact run is the known helper refusal
      // (see hlrBenchReal), and this test is about the source index, not HLR
      // curve fidelity. The fixtures exercise exact.
      checkSpec(spec!, label, 'poly')
    }
  }, 600_000)
})
