// @vitest-environment node
//
// A torus seam that is the outline of its view, against real OCC. The exact line
// removal calls the whole seam visible or hidden after one place on it, so its
// pieces are judged in `tubeOutline.ts`. The polygonal line removal has no such
// fault, which makes it the measure here: both must draw the same visible lines.

import { afterEach, beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import { HLR_BREAK, HLR_VISIBLE, type LocalCutFrame, type ViewFrame } from '../types'
import type { DvpSegment } from '../dvpCodec'
import { FRAMES, axisSketch, circleSketch, extrude, installProjectionKernel, oc, rectSketch, revolve, solveBytes } from './projectTestUtils'
import { cutIn, distanceTo, openAt, pointsOf, project, rect, type P, type Picture } from './localCutTestUtils'

type Feature = Record<string, unknown>
type Line = [number, number, number, number]

const FRONT = '@builtin_plane_front'
const UP: Line = [0, -10, 0, 10]
const SIDEWAYS: Line = [-10, 0, 10, 0]
const BACK: ViewFrame = { origin: [0, 0, 0], dir: [0, 0, 1], x_dir: [-1, 0, 0] }

/** A tube of radius `r` round `axis`, its circle drawn at (cx, cy) in the front plane. */
function ring(cx: number, cy: number, r: number, axis: Line = UP, id = 'ring'): Feature[] {
  const line = axisSketch(`${id}_ax`)
  return [
    circleSketch(`${id}_sk`, cx, cy, 2 * r, FRONT),
    { ...line, initial: { ax: axis } },
    revolve(`${id}_sk`, `${id}_ax`, id),
  ]
}

/** A block over x and z, from y = 0 up, so it can stand clear of a ring. */
function block([x0, x1]: P, [z0, z1]: P, height: number, operation = 'new'): Feature[] {
  return [
    rectSketch('bar_sk', x1 - x0, z1 - z0, '@builtin_plane_top', { offsetX: x0, offsetY: -z1 }),
    extrude('bar_sk', 'bar', height, operation),
  ]
}

const visible = (segments: readonly DvpSegment[]) =>
  segments.filter(({ cls }) => (cls & HLR_VISIBLE) !== 0 && (cls & HLR_BREAK) === 0)
const hidden = (segments: readonly DvpSegment[]) => segments.filter(({ cls }) => (cls & HLR_VISIBLE) === 0)

/** The points along the drawn pieces, short of their ends: where a line stops,
 *  the two ways to remove hidden lines differ by their sampling. */
function course(segments: readonly DvpSegment[]): P[] {
  return segments.flatMap(({ curve, params }) => {
    const points = curve === 0
      ? Array.from({ length: 21 }, (_, i): P => [0, 1].map(k => params[k] + ((params[k + 2] - params[k]) * i) / 20) as P)
      : pointsOf(curve, params, 40)
    return points.slice(1, -1)
  })
}

/** Holds the exact lines to the polygonal ones where `asked`. A sampled line of
 *  the exact removal may leave its curve by 0.1, and stop further off beside a
 *  slanted one. */
async function expectAsPolygonal(
  features: Feature[],
  frame: ViewFrame,
  cuts: LocalCutFrame[] = [],
  asked: (point: P) => boolean = () => true,
): Promise<Picture> {
  const tolerance = 0.2
  const exact = await project({ features }, frame, cuts)
  await yieldToEventLoop()
  const poly = await project({ features }, { ...frame, algo: 'poly' }, cuts)
  const [drawn, right] = [visible(exact.view.segments), visible(poly.view.segments)]
  for (const point of course(drawn).filter(asked)) {
    expect(distanceTo(right, point), `drawn at ${point}, where nothing is seen`).toBeLessThan(tolerance)
  }
  for (const point of course(right).filter(asked)) {
    expect(distanceTo(drawn, point), `missing at ${point}`).toBeLessThan(tolerance)
  }
  return exact
}

/** Whether a point is on the seam circle of the ring (5, 0, 2), clear of the
 *  straight outline that touches it above and below. */
const onSeam = ([x, y]: P) => Math.abs(Math.hypot(x - 5, y) - 2) < 0.02 && Math.abs(x - 5) > 0.7

describeReal('a torus seam that is the outline (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => installProjectionKernel())
  afterEach(() => yieldToEventLoop())

  it('draws the outer half of a ring and keeps the inner half hidden', async () => {
    const { view, notes } = await expectAsPolygonal(ring(5, 0, 2), FRAMES.front)
    expect(notes).toEqual([])
    const [seen, behind] = [visible(view.segments), hidden(view.segments)].map(all => all.filter(one => one.curve === 1))
    expect(seen).toHaveLength(1)
    expect(behind).toHaveLength(1)
    // Both are half circles, met in the middle at x = 7 and x = 3.
    for (const [{ params }, x] of [[seen[0], 7], [behind[0], 3]] as const) {
      const [cx, cy, r, from, to] = params
      ;[cx, cy, r, to - from].forEach((value, i) => expect(value).toBeCloseTo([5, 0, 2, Math.PI][i], 9))
      expect(cx + r * Math.cos((from + to) / 2)).toBeCloseTo(x, 9)
    }
  }, 60_000)

  const tilted: Line = [-3, -4, 3, 4]
  it.each<[string, Feature[], ViewFrame]>([
    ['from the back', ring(5, 0, 2), BACK],
    ['from above, where the seam is a radial line', ring(5, 0, 2), FRAMES.top],
    // Here the seam round the axis is an outline too, the line at x = 2.
    ['round the x axis', ring(0, 5, 2, SIDEWAYS), FRAMES.front],
    ['round the x axis, from the back', ring(0, 5, 2, SIDEWAYS), BACK],
    ['round the x axis behind a bar', [...ring(0, 5, 2, SIDEWAYS), ...block([1, 3], [8, 10], 2)], FRAMES.front],
    ['round the x axis with a slot in it', [...ring(0, 5, 2, SIDEWAYS), ...block([1, 3], [-8, 8], 1, 'cut')], FRAMES.front],
    ['round a tilted axis', ring(8, 0, 2, tilted), FRAMES.front],
    ['off centre', ring(35, 12, 3, [20, 0, 20, 10]), FRAMES.front],
    ['with the seam left of the axis', ring(-5, 0, 2), FRAMES.front],
    ['with the seam left of the axis, from above', ring(-5, 0, 2), FRAMES.top],
    ['behind a bar', [...ring(5, 0, 2), ...block([5.5, 8.5], [8, 10], 1)], FRAMES.front],
    ['behind a plate', [...ring(5, 0, 2), ...block([-9, 9], [8, 10], 9)], FRAMES.front],
    ['grown together with a bar', [...ring(5, 0, 2), ...block([5.5, 8.5], [-1, 6], 1, 'union')], FRAMES.front],
    ['with a slot in it', [...ring(5, 0, 2), ...block([6, 9], [-1, 3], 1, 'cut')], FRAMES.front],
    ['behind a round post', [...ring(5, 0, 2), circleSketch('post_sk', 6.3, -10, 1), extrude('post_sk', 'post', 1.2)], FRAMES.front],
    ['beside another ring', [...ring(5, 0, 2), ...ring(12, 0, 2, [18, 0, 18, 10], 'other')], FRAMES.front],
  ])('draws a ring %s', async (_name, features, frame) => {
    const { notes } = await expectAsPolygonal(features, frame)
    expect(notes).toEqual([])
  }, 60_000)

  // Only the ring is asked for: the exact removal draws the bar behind it through
  // the seam side of the ring, a fault of its own.
  it('draws the outline whole in front of a bar and round one', async () => {
    const before = await project({ features: [...ring(5, 0, 2), ...block([5.5, 8.5], [8, 10], 1)] }, BACK, [])
    for (const y of [-1.9, -1, 0, 0.5, 1, 1.9]) {
      expect(distanceTo(visible(before.view.segments), [-5 - Math.sqrt(4 - y * y), y])).toBeLessThan(1e-4)
    }
    await yieldToEventLoop()
    const round = await project({ features: [...ring(0, 5, 2, SIDEWAYS), ...block([1, 3], [-2, 2], 1)] }, FRAMES.front, [])
    for (const y of [-4.9, -1, 0.5, 4.9]) {
      expect(distanceTo(visible(round.view.segments), [2, y])).toBeLessThan(1e-6)
    }
  }, 60_000)

  it('draws a ring in a view with its own origin', async () => {
    const { view } = await project({ features: ring(5, 0, 2) }, { ...FRAMES.front, origin: [3, 1, 2] }, [])
    expect(distanceTo(visible(view.segments), [4, -1])).toBeLessThan(1e-6)
    expect(distanceTo(visible(view.segments), [0, -1])).toBeGreaterThan(1)
  }, 60_000)

  it('draws a round groove in a shaft', async () => {
    const shaft = [circleSketch('sh_sk', 0, 0, 12), extrude('sh_sk', 'sh', 10)]
    const groove = ring(6, 4, 1.5).map(feature => feature.kind === 'revolve'
      ? { ...feature, revolve: { ...(feature.revolve as Feature), operation: 'cut' } }
      : feature)
    const { view, notes } = await expectAsPolygonal([...shaft, ...groove], FRAMES.front)
    expect(notes).toEqual([])
    expect(distanceTo(visible(view.segments), [4.5, 4])).toBeLessThan(1e-6)
  }, 60_000)

  it.each([0.001, 0.05, 40, 1000])('does so at %d times the size', async (scale) => {
    const { view } = await project({ features: ring(5 * scale, 0, 2 * scale) }, FRAMES.front, [])
    const seen = visible(view.segments)
    expect(distanceTo(seen, [7 * scale, 0])).toBeLessThan(1e-4 * scale)
    expect(distanceTo(seen, [3 * scale, 0])).toBeGreaterThan(scale)
  }, 60_000)

  it('keeps the outline of a ring a section cuts behind', async () => {
    const section = { origin: [0, 0, 1] as [number, number, number], normal: [0, 0, 1] as [number, number, number] }
    const { view } = await project({ features: ring(5, 0, 2) }, { ...FRAMES.front, section }, [])
    expect(distanceTo(visible(view.segments), [7, 0])).toBeLessThan(1e-6)
    // The plane trims this ring's seam round the axis and leaves its back half.
    const trimmed = await project({ features: ring(0, 5, 2, SIDEWAYS) }, { ...FRAMES.front, section }, [])
    expect(distanceTo(visible(trimmed.view.segments), [2, 4.5])).toBeLessThan(1e-6)
  }, 60_000)

  it('draws no inner half in a cut view', async () => {
    const cut = openAt(-5.8789, rect([-5.8729, -1.2137], [6.2009, 0.0304]))
    const { view, notes } = await expectAsPolygonal(ring(5, 0, 2), FRAMES.front, [cut])
    expect(notes).toEqual([])
    expect(distanceTo(visible(view.segments), [3.01, 0.2])).toBeGreaterThan(0.1)
    expect(distanceTo(visible(view.segments), [5 + 2 * Math.SQRT1_2, Math.SQRT2])).toBeLessThan(1e-6)
  }, 60_000)

  it('draws what is seen in every random cut', async () => {
    let state = 7
    const random = (low: number, high: number) => {
      state = (state * 48271) % 2147483647
      return low + ((high - low) * state) / 2147483647
    }
    for (let round = 0; round < 24; round++) {
      const from: P = [random(-8, 4), random(-3, 1)]
      const to: P = [random(from[0] + 1, 8), random(from[1] + 0.5, 3)]
      const cut = cutIn(FRAMES.front, random(-6.5, 6.5), rect(from, to))
      await expectAsPolygonal(ring(5, 0, 2), FRAMES.front, [cut], onSeam)
      await yieldToEventLoop()
    }
  }, 240_000)
})
