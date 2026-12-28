// @vitest-environment node
//
// A chamfer or fillet exactly as wide as the face beside its edge (bug report
// "full chamfer": 0.5 on a shaft step 0.5 wide). OCC's blend builder cannot make
// a neighbouring face disappear, so the value was refused while anything just
// below it built. The kernel cuts the corner away itself there, on straight
// edges and on whole circles, for all three chamfer kinds.
//
// Volumes are the closed-form limit of the values just below, so a cut that
// leaves a sliver or takes too much fails on the number.
//
// Real kernel, gated like the other Real suites.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/volume'
import { countSolids } from '../../occ/booleans'
import { exploreFaces, isValidShape } from '../../occ/edgeModifier'
import { faceArea, faceSurfaceType } from '../../occ/primitives'
import { partAt } from './enclosureFixture'
import type { OccShape } from '../../occ/occTypes'
import type { EdgeData } from '@/types/cad'

type Dict = Record<string, unknown>
type Point = [number, number]
type Spec = { features: Dict[] }

const oc = await loadOcc()
const solveBytes = loadSolver()

/** One sketch holding closed loops of straight lines. The profile is not the
 *  subject here, so it stays unconstrained. */
function loopsSketch(id: string, loops: Point[][]): Dict {
  const entities: Dict[] = []
  const initial: Record<string, number[]> = {}
  const constraints: Dict[] = []
  loops.forEach((points, l) => points.forEach((p, i) => {
    const next = (i + 1) % points.length
    const line = `l${l}_${i}`
    entities.push({ id: line, kind: 'line' })
    initial[line] = [...p, ...points[next]]
    constraints.push({
      id: `c${l}_${i}`, kind: 'coincident',
      a: { entity: line, point: 'end' }, b: { entity: `l${l}_${next}`, point: 'start' },
    })
  }))
  return { id, kind: 'sketch', plane: '@builtin_plane_front', entities, initial, constraints }
}

const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

const AXIS_SKETCH: Dict = {
  id: 'skax', kind: 'sketch', plane: '@builtin_plane_front',
  entities: [{ id: 'ax', kind: 'line' }], initial: { ax: [0, 0, 0, 1] }, constraints: [],
}

const revolved = (loops: Point[][]): Spec => ({ features: [
  AXIS_SKETCH,
  loopsSketch('sk1', loops),
  { id: 'b1', kind: 'revolve', sketch: '$sk1', angle: 360, axis: '@skax/ax', operation: 'new' },
] })

const extruded = (points: Point[], length: number): Spec => ({ features: [
  loopsSketch('sk1', [points]),
  { id: 'b1', kind: 'extrude', sketch: '$sk1', distance: length, direction: 'normal', operation: 'new' },
] })

/** The reported shaft: head, shank and tip, three rectangles from the axis. */
const shaft = (step = 0.5): Spec => revolved([
  rect(0, 0, 7, 10), rect(0, -30, 3, 0), rect(0, -35, 3 - step, -30),
])
/** The straight step: an L profile whose ledge is 0.5 wide, 8 long. */
const STEP: Point[] = [[0, 0], [10, 0], [10, 5], [9.5, 5], [9.5, 10], [0, 10]]
const STEP_VOLUME = (10 * 5 + 9.5 * 5) * 8

const circleAt = (y: number, radius: number) => (e: EdgeData): boolean =>
  e.kind === 'circle' && Math.abs(e.center[1] - y) < 1e-6 && Math.abs(e.radius - radius) < 1e-6

/** A line along the extrusion through the profile point (x, y). */
const lineAt = (x: number, y: number) => (e: EdgeData): boolean =>
  e.kind === 'line' && [e.start, e.end].every((p) => Math.abs(p[0] - x) < 1e-6 && Math.abs(p[1] - y) < 1e-6)

/** The volume a revolved right triangle takes: corner radius `r`, `radial` leg
 *  on the flat face (negative towards the axis), `axial` leg on the cylinder. */
const triangleRing = (r: number, radial: number, axial: number): number =>
  2 * Math.PI * (r + radial / 3) * (Math.abs(radial) * axial / 2)

describe.skipIf(!oc || !solveBytes)('a blend that uses up the face beside its edge (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)
  beforeAll(() => {
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  function pick(spec: Spec, where: (e: EdgeData) => boolean): string {
    const part = h.part(h.run(spec), 'body_b1')
    const hits = (part.edges as EdgeData[]).flatMap((e, i) => where(e) ? [(part.edge_queries as string[])[i]] : [])
    expect(hits).toHaveLength(1)
    return hits[0]
  }

  const blend = (id: string, kind: 'fillet' | 'chamfer', edges: string[], params: Dict): Dict => ({
    id, kind, [kind]: { edges, ...(kind === 'chamfer' ? { kind: 'distance', angle: 45 } : {}), ...params },
  })
  const withFeature = (spec: Spec, ...features: Dict[]): Spec => ({ features: [...spec.features, ...features] })

  // What a build left: the feature's result and facts about the valid body.
  function built(spec: Spec, featureId: string) {
    const result = h.run(spec)
    const res = h.res(result, featureId)
    expect(res.exception).toBeUndefined()
    expect(res.status).toBe('ok')
    const part = partAt(result, featureId, 'body_b1')
    const scope = new DisposeScope()
    try {
      const shape = h.table.get<OccShape>(part.shape!)
      expect(isValidShape(oc!, scope, shape)).toBe(true)
      expect(countSolids(oc!, scope, shape)).toBe(1)
      const faces = exploreFaces(oc!, scope, shape).map((f) => ({
        kind: faceSurfaceType(oc!, scope, f) as string, area: faceArea(oc!, scope, f),
      }))
      const uuids = (part.face_uuids ?? []).filter((u): u is string => u !== null)
      // An unnamed face would leave later picks on it to guesswork.
      expect(uuids).toHaveLength(faces.length)
      return { result, res, faces, uuids, volume: volumeOf(oc!, scope, shape) }
    } finally {
      scope.dispose()
    }
  }

  function refusal(spec: Spec, featureId: string): string {
    const res = h.res(h.run(spec), featureId)
    expect(res.status).toBe('exception')
    return String(res.exception)
  }

  // The reported part up to the failing chamfer: rounded head, bevelled tip.
  function reportedPart(step = 0.5): Spec {
    let spec = shaft(step)
    const rims = [pick(spec, circleAt(10, 7)), pick(spec, circleAt(0, 7))]
    spec = withFeature(spec, blend('fi1', 'fillet', rims, { radius: 1 }))
    return withFeature(spec, blend('ch0', 'chamfer', [pick(spec, circleAt(-35, 3 - step))], { distance: 0.5 }))
  }

  it('builds the reported chamfer: 0.5 on a step 0.5 wide', () => {
    const spec = reportedPart()
    const out = built(withFeature(spec, blend('ch1', 'chamfer', [pick(spec, circleAt(-30, 3))], { distance: 0.5 })), 'ch1')
    expect(out.volume).toBeCloseTo(2463.4523, 3)
    expect(out.faces).toHaveLength(10)
    expect(out.res.solver_note).toBe(
      'chamfer: edges[0] cut to shape because the blend uses up a whole face next to it',
    )
  }, 240_000)

  it('keeps the pick when the sketch changes the step and the chamfer follows', () => {
    const edge = pick(reportedPart(), circleAt(-30, 3))
    const changed = withFeature(reportedPart(0.4), blend('ch1', 'chamfer', [edge], { distance: 0.4 }))
    expect(built(changed, 'ch1').faces).toHaveLength(10)
  }, 240_000)

  it('builds a fillet as wide as the round step', () => {
    const spec = shaft()
    const base = built(spec, 'b1')
    const edge = pick(spec, circleAt(-30, 3))
    const out = built(withFeature(spec, blend('fi1', 'fillet', [edge], { radius: 0.5 })), 'fi1')
    // The corner square minus its quarter disc, each about its own centroid.
    const removed = 2 * Math.PI * (0.25 * 2.75 - (Math.PI / 16) * (2.5 + 2 / (3 * Math.PI)))
    expect(out.volume).toBeCloseTo(base.volume - removed, 5)
    expect(out.faces).toHaveLength(base.faces.length)
    expect(out.faces.filter((f) => f.kind === 'torusface')).toHaveLength(1)
  }, 240_000)

  it.each([
    ['chamfer', { distance: 0.5 }, 0.125],
    ['fillet', { radius: 0.5 }, 0.25 * (1 - Math.PI / 4)],
  ] as const)('builds a %s as wide as the straight step', (kind, params, area) => {
    const spec = extruded(STEP, 8)
    const edge = pick(spec, lineAt(10, 5))
    const out = built(withFeature(spec, blend('m1', kind, [edge], params)), 'm1')
    expect(out.volume).toBeCloseTo(STEP_VOLUME - area * 8, 6)
    expect(out.faces).toHaveLength(8)
  }, 240_000)

  it('builds a chamfer as deep as the plate and a fillet likewise', () => {
    const spec = extruded(rect(0, 0, 20, 2), 8)
    const edge = pick(spec, lineAt(20, 2))
    const chamfer = built(withFeature(spec, blend('m1', 'chamfer', [edge], { distance: 2 })), 'm1')
    expect(chamfer.volume).toBeCloseTo((40 - 2) * 8, 6)
    expect(chamfer.faces).toHaveLength(6)
    const fillet = built(withFeature(spec, blend('m1', 'fillet', [edge], { radius: 2 })), 'm1')
    expect(fillet.volume).toBeCloseTo((40 - 4 * (1 - Math.PI / 4)) * 8, 6)
  }, 240_000)

  it('builds a chamfer as deep as a round flange', () => {
    const spec = revolved([rect(0, 0, 10, 2)])
    const edge = pick(spec, circleAt(2, 10))
    const out = built(withFeature(spec, blend('m1', 'chamfer', [edge], { distance: 2 })), 'm1')
    expect(out.volume).toBeCloseTo(200 * Math.PI - triangleRing(10, -2, 2), 5)
    expect(out.faces).toHaveLength(3)
  }, 240_000)

  it('builds a chamfer on a bore mouth as wide as its ledge', () => {
    // A counterbore: bore radius 3 up to y 6, then radius 3.5, so the ledge is
    // 0.5 wide and its rim is the inside circle.
    const spec = revolved([[[3, 0], [10, 0], [10, 10], [3.5, 10], [3.5, 6], [3, 6]]])
    const base = built(spec, 'b1')
    const edge = pick(spec, circleAt(6, 3))
    const out = built(withFeature(spec, blend('m1', 'chamfer', [edge], { distance: 0.5 })), 'm1')
    expect(out.volume).toBeCloseTo(base.volume - triangleRing(3, 0.5, 0.5), 5)
    expect(out.faces).toHaveLength(base.faces.length)
  }, 240_000)

  it('still refuses a value past the step, and the inner corner of the ring', () => {
    const spec = shaft()
    const rim = pick(spec, circleAt(-30, 3))
    expect(refusal(withFeature(spec, blend('ch1', 'chamfer', [rim], { distance: 0.6 })), 'ch1'))
      .toBe('chamfer: body_b1: could not be built with distance 0.6 on the picked edge(s)')
    const inner = pick(spec, circleAt(-30, 2.5))
    expect(refusal(withFeature(spec, blend('ch1', 'chamfer', [inner], { distance: 0.5 })), 'ch1'))
      .toBe('chamfer: body_b1: could not be built with distance 0.5 on the picked edge(s)')
  }, 240_000)

  it('puts each leg of the asymmetric kinds on its own face', () => {
    const spec = shaft()
    const edge = pick(spec, circleAt(-30, 3))
    const shankLeft = (area: number, leg: number): boolean => Math.abs(area - 2 * Math.PI * 3 * (30 - leg)) < 1e-5
    // The side `distance` lands on is the kernel's own rule, so it is read off a
    // chamfer the normal builder makes: 0.2 against 0.4 fits either way round.
    const probe = built(withFeature(spec, blend('ch1', 'chamfer', [edge], {
      kind: 'two_distance', distance: 0.2, distance2: 0.4,
    })), 'ch1')
    expect(probe.res.solver_note).toBeUndefined()
    const firstOnShank = probe.faces.some((f) => shankLeft(f.area, 0.2))
    const ringFirst = firstOnShank  // `reverse` that puts `distance` on the ring

    const cases: [Dict, number, number][] = [
      [{ kind: 'two_distance', distance: 0.5, distance2: 2, reverse: ringFirst }, 0.5, 2],
      [{ kind: 'two_distance', distance: 2, distance2: 0.5, reverse: !ringFirst }, 0.5, 2],
      [{ kind: 'two_distance', distance: 0.5, distance2: 0.3, reverse: !ringFirst }, 0.3, 0.5],
      [{ kind: 'angle_distance', distance: 0.5, angle: 60, reverse: ringFirst }, 0.5, 0.5 * Math.tan(Math.PI / 3)],
    ]
    const base = built(spec, 'b1')
    for (const [params, ring, shank] of cases) {
      const out = built(withFeature(spec, blend('ch1', 'chamfer', [edge], params)), 'ch1')
      expect(out.volume).toBeCloseTo(base.volume - triangleRing(3, -ring, shank), 4)
      expect(out.faces.filter((f) => shankLeft(f.area, shank))).toHaveLength(1)
      const ringArea = Math.PI * ((3 - ring) ** 2 - 2.5 ** 2)
      expect(out.faces.filter((f) => f.kind === 'flatface' && Math.abs(f.area - ringArea) < 1e-5))
        .toHaveLength(ring === 0.5 ? 0 : 1)
    }
  }, 240_000)

  it('names the chamfer face alike on both builders, so a pick on it survives', () => {
    const spec = shaft()
    const edge = pick(spec, circleAt(-30, 3))
    const at = (distance: number): Spec => withFeature(spec, blend('ch1', 'chamfer', [edge], { distance }))
    const normal = built(at(0.4), 'ch1')
    const cut = built(at(0.5), 'ch1')
    expect(normal.res.solver_note).toBeUndefined()
    expect(cut.res.solver_note).toBeDefined()
    // Every face of the cut has the name the normal chamfer gives it; the ring is
    // the one that is gone.
    expect(cut.uuids.filter((u) => !normal.uuids.includes(u))).toEqual([])
    expect(normal.uuids.filter((u) => !cut.uuids.includes(u))).toHaveLength(1)

    const picks: [number, number][] = [[0.4, 0.5], [0.5, 0.4]]
    for (const [from, to] of picks) {
      const onChamfer = pick(at(from), circleAt(-30 + from, 3))
      built(withFeature(at(to), blend('fi9', 'fillet', [onChamfer], { radius: 0.1 })), 'fi9')
    }
  }, 240_000)

  it('builds the step rim beside an ordinary edge in one feature', () => {
    const spec = shaft()
    const edges = [pick(spec, circleAt(-35, 2.5)), pick(spec, circleAt(-30, 3))]
    const base = built(spec, 'b1')
    const out = built(withFeature(spec, blend('ch1', 'chamfer', edges, { distance: 0.5 })), 'ch1')
    expect(out.volume).toBeCloseTo(base.volume - triangleRing(3, -0.5, 0.5) - triangleRing(2.5, -0.5, 0.5), 5)
    expect(out.res.solver_note).toContain('edges[1] cut to shape')
  }, 240_000)

  it('does not cut picks that meet at a corner: a cut per edge gives no mitre', () => {
    const spec = extruded(rect(0, 0, 20, 2), 8)
    const long = pick(spec, lineAt(20, 2))
    const across = pick(spec, (e) => e.kind === 'line' && [e.start, e.end].every((p) => p[1] === 2 && Math.abs(p[2] - e.start[2]) < 1e-6)
      && Math.max(e.start[2], e.end[2]) > 1)
    expect(refusal(withFeature(spec, blend('m1', 'chamfer', [long, across], { distance: 2 })), 'm1'))
      .toContain('could not be built with distance 2')
  }, 240_000)

  it('refuses two picks that would use up one face together', () => {
    const spec = extruded(rect(0, 0, 20, 2), 8)
    const edges = [pick(spec, lineAt(20, 2)), pick(spec, lineAt(20, 0))]
    expect(refusal(withFeature(spec, blend('m1', 'chamfer', edges, { distance: 2 })), 'm1'))
      .toContain('could not be built with distance 2')
  }, 240_000)

  it('refuses a ledge that is not an even strip along the edge', () => {
    // A slab with a block on it whose wall is slanted, so the ledge beside the
    // slab's rim narrows from 1 to 0.5 and no single value uses it up.
    const spec = withFeature(
      extruded(rect(0, 0, 10, 8), 2),
      loopsSketch('sk2', [[[0, 0], [9, 0], [9.5, 8], [0, 8]]]),
      { id: 'up', kind: 'extrude', sketch: '$sk2', distance: 4, direction: 'normal', operation: 'add', merge_target: 'body_b1' },
    )
    const rim = pick(spec, (e) => e.kind === 'line' && Math.abs(Math.abs(e.start[2]) - 2) < 1e-6 &&
      [e.start, e.end].every((p) => Math.abs(p[0] - 10) < 1e-6 && Math.abs(p[2] - e.start[2]) < 1e-6))
    // The full width at the wide end, where the normal builder gives up too.
    expect(refusal(withFeature(spec, blend('m1', 'chamfer', [rim], { distance: 1 })), 'm1'))
      .toContain('could not be built with distance 1')
  }, 240_000)

  it('refuses a round step with a cross hole inside the corner to cut', () => {
    // A cross hole through the shank just above the step: the cut would open it.
    const spec = withFeature(shaft(), {
      id: 'sk3', kind: 'sketch', plane: '@builtin_plane_front', constraints: [],
      entities: [{ id: 'c', kind: 'circle' }], initial: { c: [0, -29.4, 0.3] },
    }, { id: 'x', kind: 'extrude', sketch: '$sk3', distance: 20, direction: 'symmetric', operation: 'cut', merge_target: 'body_b1' })
    built(spec, 'x')
    const rim = pick(spec, circleAt(-30, 3))
    expect(refusal(withFeature(spec, blend('ch1', 'chamfer', [rim], { distance: 0.5 })), 'ch1'))
      .toContain('could not be built with distance 0.5')
  }, 240_000)

  it('refuses a ring undercut from behind, where the corner is not solid', () => {
    // The ring is an even 0.5 strip and the shank is long enough, but the body
    // turns back behind the ring at a flatter angle than the chamfer.
    const spec = revolved([[[3, 0], [0, 0], [0, -28], [2.8, -29.85], [2.5, -30], [3, -30]]])
    built(spec, 'b1')
    const rim = pick(spec, circleAt(-30, 3))
    expect(refusal(withFeature(spec, blend('ch1', 'chamfer', [rim], { distance: 0.5 })), 'ch1'))
      .toContain('could not be built with distance 0.5')
  }, 240_000)

  it('turns a pin as long as its radius into a cone and a dome', () => {
    // The flat end is a disc, so its width is the radius. The cylinder is used up
    // with it, which the normal builder cannot do.
    const spec = revolved([rect(0, 0, 3, 3)])
    const edge = pick(spec, circleAt(3, 3))
    const cone = built(withFeature(spec, blend('m1', 'chamfer', [edge], { distance: 3 })), 'm1')
    expect(cone.res.solver_note).toContain('edges[0] cut to shape')
    expect(cone.volume).toBeCloseTo(Math.PI * 9, 5)
    expect(cone.faces).toHaveLength(2)
    const dome = built(withFeature(spec, blend('m1', 'fillet', [edge], { radius: 3 })), 'm1')
    expect(dome.res.solver_note).toContain('edges[0] cut to shape')
    expect(dome.volume).toBeCloseTo((2 / 3) * Math.PI * 27, 5)
    expect(dome.faces).toHaveLength(2)
  }, 240_000)
})
