// @vitest-environment node
//
// The DVP arc contract against real OCC: every circle and ellipse piece runs
// counter-clockwise from its first angle to its second, and the piece drawn
// that way is the authored arc, not its complement. The HLR helper writes a
// conic whose 3D axis points away from the viewer as a clockwise pair, which
// every reader turned into the complement (the user's reversed iso arcs). The
// same sign rule applies to a section's cut-face arcs.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection, type DvpSegment } from '../dvpCodec'
import type { ViewFrame } from '../types'
import type { EdgeData } from '../../../types/cad'
import { FRAMES, extrude, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

const R = 5
const DEG = Math.PI / 180
// The arc runs 30 to 300 degrees: not symmetric about any axis OCC would pick
// as the circle's x axis, so a mirrored piece and a complement both show.
const START = 30 * DEG
const END = 300 * DEG
const MID = (START + END) / 2

function onCircle(angle: number): [number, number] {
  return [R * Math.cos(angle), R * Math.sin(angle)]
}

/** A pac-man: a 270 degree arc from 30 to 300 degrees closed through its centre. */
function pacmanSketch(id: string): Record<string, unknown> {
  return {
    id, kind: 'sketch', label: 'Pacman', plane: '@builtin_plane_front',
    entities: [{ id: 'arc', kind: 'arc' }, { id: 'a', kind: 'line' }, { id: 'b', kind: 'line' }],
    initial: {
      arc: [0, 0, R, 30, 300],
      a: [...onCircle(END), 0, 0],
      b: [0, 0, ...onCircle(START)],
    },
    constraints: [
      { id: 'd1', kind: 'diameter', target: { entity: 'arc' }, value: R * 2 },
      { id: 'f1', kind: 'fixed', target: { entity: 'a' } },
      { id: 'f2', kind: 'fixed', target: { entity: 'b' } },
      { id: 'c1', kind: 'coincident', a: { entity: 'arc', point: 'start' }, b: { entity: 'b', point: 'end' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'arc', point: 'end' }, b: { entity: 'a', point: 'start' } },
    ],
  }
}

function pacmanDoc(): Record<string, unknown> {
  return { features: [pacmanSketch('sk1'), extrude('sk1', 'ex1', 10)] }
}

const R3 = Math.sqrt(3)
const R2 = Math.sqrt(2)
// Back: the viewer stands at -Z, so sheet x is -X and sheet y is +Y.
const BACK: ViewFrame = { origin: [0, 0, 0], dir: [0, 0, 1], x_dir: [-1, 0, 0] }
// The iso seen from the opposite octant, where the cap arcs' axes face away.
const ISO_BACK: ViewFrame = {
  origin: [0, 0, 0],
  dir: [1 / R3, 1 / R3, 1 / R3],
  x_dir: [-1 / R2, 0, 1 / R2],
}

type Vec3 = [number, number, number]

function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function project(point: readonly number[], frame: ViewFrame): [number, number] {
  const y = cross([-frame.dir[0], -frame.dir[1], -frame.dir[2]], frame.x_dir)
  const d = [point[0] - frame.origin[0], point[1] - frame.origin[1], point[2] - frame.origin[2]]
  return [dot(d, frame.x_dir), dot(d, y)]
}

/** The 3D source arc sampled densely, counter-clockwise about its own axis. */
function arcSamples(edge: EdgeData): Vec3[] {
  if (edge.kind !== 'arc' && edge.kind !== 'circle') return []
  const len = Math.hypot(...edge.x_axis)
  const x = edge.x_axis.map((v) => v / len)
  const axisLen = Math.hypot(...edge.axis)
  const y = cross(edge.axis.map((v) => v / axisLen), x)
  let sweep = edge.angle_end - edge.angle_start
  if (sweep <= 0) sweep += Math.PI * 2
  const out: Vec3[] = []
  for (let i = 0; i <= 1440; i++) {
    const t = edge.angle_start + (sweep * i) / 1440
    const c = Math.cos(t) * edge.radius
    const s = Math.sin(t) * edge.radius
    out.push([edge.center[0] + c * x[0] + s * y[0], edge.center[1] + c * x[1] + s * y[1], edge.center[2] + c * x[2] + s * y[2]])
  }
  return out
}

/** The counter-clockwise midpoint of a canonical piece, read as every DVP reader does. */
function midpoint(segment: DvpSegment): [number, number] {
  const p = segment.params
  if (segment.curve === 1) {
    const [cx, cy, r, a0, a1] = p
    const mid = (a0 + a1) / 2
    return [cx + r * Math.cos(mid), cy + r * Math.sin(mid)]
  }
  const [cx, cy, a, b, rotation, t0, t1] = p
  const t = (t0 + t1) / 2
  const ax = a * Math.cos(t)
  const by = b * Math.sin(t)
  return [cx + ax * Math.cos(rotation) - by * Math.sin(rotation), cy + ax * Math.sin(rotation) + by * Math.cos(rotation)]
}

function distanceToPolyline(point: [number, number], polyline: [number, number][]): number {
  let best = Infinity
  for (const q of polyline) best = Math.min(best, Math.hypot(point[0] - q[0], point[1] - q[1]))
  return best
}

function arcSegments(projection: DvpProjection): DvpSegment[] {
  return projection.segments.filter((segment) => segment.sourceKind === 0 && (segment.curve === 1 || segment.curve === 2))
}

describeReal('arc sense of projected conics (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  const views: [string, ViewFrame][] = [['front', FRAMES.front], ['back', BACK], ['iso', FRAMES.iso], ['iso back', ISO_BACK]]
  for (const [name, frame] of views) {
    it(`draws the authored 270 degree arcs in the ${name} view`, async () => {
      const result = await projectViews(pacmanDoc(), undefined, [frame], [], 1)
      expect(result).not.toBeNull()
      const projection = decodeDvp(result!.projections[0]!)
      const arcs = arcSegments(projection).filter((segment) => {
        const geom = projection.edges[segment.source].geom
        return geom.kind === 'arc' && Math.abs(geom.radius - R) < 1e-6
      })
      expect(arcs.length, 'both cap arcs project as conic pieces').toBeGreaterThan(0)
      for (const segment of arcs) {
        const [first, second] = segment.curve === 1 ? [segment.params[3], segment.params[4]] : [segment.params[5], segment.params[6]]
        expect(second, 'a canonical piece runs counter-clockwise').toBeGreaterThanOrEqual(first)
        const geom = projection.edges[segment.source].geom
        const onSheet = arcSamples(geom).map((point) => project(point, frame))
        const mid = midpoint(segment)
        // The complement's midpoint sits inside the missing quarter, millimetres
        // off the arc in any view; dense sampling is far tighter.
        expect(distanceToPolyline(mid, onSheet), `the ${name} piece's midpoint lies on its 3D arc`).toBeLessThan(1e-2)
      }
    })
  }

  const sections: [string, ViewFrame][] = [
    ['front', { ...FRAMES.front, section: { origin: [0, 0, 5], normal: [0, 0, 1] } }],
    ['back', { ...BACK, section: { origin: [0, 0, 5], normal: [0, 0, -1] } }],
  ]
  for (const [name, frame] of sections) {
    it(`puts the cut face's arc on the authored arc in a ${name} section`, async () => {
      const result = await projectViews(pacmanDoc(), undefined, [frame], [], 1)
      expect(result).not.toBeNull()
      const projection = decodeDvp(result!.projections[0]!)
      const curves = (projection.regions ?? []).flatMap((region) => region.loops.flatMap((loop) => loop.curves))
      const arcs = curves.filter((curve) => curve.curve === 1)
      expect(arcs.length, 'the cut face is bounded by the 270 degree arc').toBe(1)
      for (const curve of arcs) {
        const [cx, cy, r, a0, a1] = curve.params
        expect(r).toBeCloseTo(R, 9)
        expect(a1, 'a region arc runs counter-clockwise like a segment').toBeGreaterThanOrEqual(a0)
        expect(a1 - a0).toBeCloseTo(END - START, 9)
        // Sheet x is model X in the front view and -X in the back view, sheet y
        // is model Y in both. A mirrored or complementary arc puts its midpoint
        // elsewhere on the circle.
        const mid = (a0 + a1) / 2
        const model = [frame.x_dir[0] * (cx + r * Math.cos(mid)), cy + r * Math.sin(mid)]
        const [ex, ey] = onCircle(MID)
        expect(Math.hypot(model[0] - ex, model[1] - ey), `the ${name} region arc is the authored arc`).toBeLessThan(1e-6)
      }
    })
  }
})
