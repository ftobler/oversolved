// @vitest-environment node
//
// The border line of a local cut on paper, against real OCC: drawn once, on its
// straight sides in any unit, and round the right parts of an assembly.

import { afterEach, beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import { makeTransform } from '@/utils/transform3d'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { HLR_VISIBLE, type LocalCutFrame } from '../types'
import {
  FRAMES,
  boxDoc,
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  plateWithHole,
  rectSketch,
  solveBytes,
} from './projectTestUtils'
import {
  cutIn,
  distanceTo,
  front,
  isBreak,
  lengthOf,
  openAt,
  pieceAt,
  pointsOf,
  polygon,
  project,
  rect,
  regionArea,
  wavy,
  type P,
} from './localCutTestUtils'

/** Points close together on the border itself. */
function course(boundary: LocalCutFrame['boundary']): P[] {
  return boundary.flatMap(piece => Array.from({ length: 400 }, (_, i) => pieceAt(piece, i / 400)))
}

function lengthAlong(points: readonly P[]): number {
  return points.reduce((sum, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length]
    return sum + Math.hypot(nx - x, ny - y)
  }, 0)
}


describeReal('the border of a local cut', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => installProjectionKernel())
  afterEach(() => yieldToEventLoop())

  it.each([
    ['rectangle', rect([10, 5], [30, 25])],
    ['jagged', polygon(wavy([20, 15], 9, 7))],
  ])('is drawn once where the cut goes right through, %s', async (_name, boundary) => {
    const { view, notes } = await front(boxDoc(40, 30, 20), openAt(-1, boundary))
    expect(notes).toEqual([])
    expect(view.regions ?? []).toEqual([])
    const lines = view.segments.filter(isBreak)
    const points = course(boundary)
    for (const point of points) expect(distanceTo(lines, point)).toBeLessThan(0.02)
    expect(lengthOf(lines) / lengthAlong(points)).toBeCloseTo(1, 2)
  }, 60_000)

  it('is drawn once where it crosses two walls behind each other', async () => {
    // A tunnel of 20 along y runs through the block, so the border has a rim on
    // the front wall and one on the back wall, which the cut enters by half.
    const tunnel = {
      features: [
        rectSketch('sk1', 40, 30),
        extrude('sk1', 'ex1', 20),
        rectSketch('sk2', 20, 10, '@builtin_plane_top', { offsetX: 10, offsetY: -15 }),
        {
          id: 'ex2', kind: 'extrude',
          extrude: { sketch: '$sk2', distance: 30, direction: 'normal', operation: 'cut', target: '@body_ex1' },
        },
      ],
    }
    const { view, notes } = await front(tunnel, openAt(2, rect([12, 5], [28, 25])))
    expect(notes).toEqual([])
    expect(regionArea(view)).toBeCloseTo(16 * 20, 6)
    expect(lengthOf(view.segments.filter(isBreak))).toBeCloseTo(2 * (16 + 20), 6)
  }, 60_000)

  it.each<[string, P[]]>([
    ['a regular zigzag', [
      [15, 40], [25, 45], [35, 40], [45, 45], [55, 40], [65, 45], [75, 40], [85, 45], [85, 85], [15, 85],
    ]],
    ['a hand-drawn one', [
      [14, 38], [23, 46.5], [36.2, 39.1], [44, 47.3], [57.5, 41], [63.1, 48.2], [77, 37.4], [88, 46], [82, 83], [19, 87],
    ]],
  ])('follows every straight corner, %s', async (_name, points) => {
    const boundary = polygon(points)
    const { view, notes } = await front(boxDoc(100, 100, 20), openAt(10, boundary))
    expect(notes).toEqual([])
    const lines = view.segments.filter(isBreak)
    const border = course(boundary)
    for (const point of border) expect(distanceTo(lines, point)).toBeLessThan(0.02)
    const exact = [{ ...lines[0], curve: 3, params: [border.length, ...border.flat()] }]
    for (const { curve, params } of lines) {
      for (const point of pointsOf(curve, params)) expect(distanceTo(exact, point)).toBeLessThan(0.02)
    }
    // Every drawn piece is straight: a break line lies on one border side.
    for (const { curve } of lines) expect(curve).toBe(0)
  }, 60_000)

  it('is as fine on an inch part as on a millimetre one, and its hatching meets it', async () => {
    const mm = 1 / 25.4
    const boundary = polygon(wavy([2, 1.5], 0.9, 7))
    const cut = openAt(0.25, boundary)
    const spec = { length_unit: 'inch', ...boxDoc(4, 3, 0.5) }
    const { view, notes } = await project(spec, FRAMES.front, [cut], 25.4)
    expect(notes).toEqual([])
    const lines = view.segments.filter(isBreak)
    for (const point of course(boundary)) expect(distanceTo(lines, point)).toBeLessThan(0.02 * mm)
    const hatched = view.regions!.flatMap(({ loops }) => loops).flatMap(({ curves }) => curves)
    expect(hatched.length).toBeGreaterThan(0)
    for (const { curve, params } of hatched) {
      for (const point of pointsOf(curve, params)) expect(distanceTo(lines, point)).toBeLessThan(0.02 * mm)
    }
  }, 60_000)

  it('goes round a bolt that is left whole, by its nested path', async () => {
    const at = makeTransform([0, 0, 0], [0, 0, 0, 1])
    const parts = [
      { path: 'sub/plate', spec: { ...plateWithHole(10), id: 'part-plate' }, transform: at },
      {
        path: 'sub/bolts/bolt',
        spec: { features: [circleSketch('sk1', 20, 15, 8, '@builtin_plane_front'), extrude('sk1', 'ex1', 14)], id: 'part-bolt' },
        transform: makeTransform([0, 0, -2], [0, 0, 0, 1]),
      },
    ]
    const cutTo = async (uncut?: string[]) => {
      // From above, x to the right and -z up, down to the axis of the hole.
      const frame = { ...FRAMES.top, cuts: [cutIn(FRAMES.top, 15, rect([10, -14], [30, 4]), uncut)] }
      const result = await projectViews({}, undefined, [frame], [], 1, { kind: 'assembly', parts })
      expect(result!.notes).toEqual([])
      return decodeDvp(result!.projections[0]!)
    }
    const all = await cutTo()
    expect(all.bodies.map(body => body.instancePath)).toEqual(['sub/plate', 'sub/bolts/bolt'])
    expect(regionArea(all, 0)).toBeCloseTo((20 - 8) * 10, 6)
    expect(regionArea(all, 1)).toBeCloseTo(8 * 14, 6)
    await yieldToEventLoop()
    const view = await cutTo(['sub/bolts/bolt'])
    expect(regionArea(view, 0)).toBeCloseTo((20 - 8) * 10, 6)
    expect(regionArea(view, 1)).toBe(0)
    // The bolt is in the open now and keeps its full length.
    const bolt = view.segments.filter(segment => (
      !isBreak(segment) && (segment.cls & HLR_VISIBLE) !== 0
      && (segment.sourceKind === 0 ? view.edges : view.faces)[segment.source].body === 1
    ))
    for (const x of [16, 24]) for (const y of [-11.5, -5, 1.5]) expect(distanceTo(bolt, [x, y])).toBeLessThan(1e-6)
    // The border crosses the plate alone: left and right of the bolt.
    expect(lengthOf(view.segments.filter(isBreak))).toBeCloseTo(2 * 10, 6)
  }, 60_000)
})
