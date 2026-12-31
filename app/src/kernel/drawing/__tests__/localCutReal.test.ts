// @vitest-environment node
//
// The local cut against real OCC: an area of a view is cut open down to a
// depth, the rest of the view stays what it was. How the depth follows its
// target is pinned in Rust, where the projection tables are plain data, and the
// whole loop through the host in `drawing/__tests__/localCutToolReal.test.ts`.

import { afterEach, beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import type { DvpProjection } from '../dvpCodec'
import { HLR_BREAK, HLR_VISIBLE } from '../types'
import { front, isBreak, openAt, pointsOf, polygon, rect, regionArea, type P } from './localCutTestUtils'
import {
  blocksAlongX,
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  rectSketch,
  solveBytes,
} from './projectTestUtils'

/** A 40 x 30 x 20 block (z 0..20) with a hole of 8 mm along y through its
 *  middle, axis at x = 20, z = 10, open at the bottom and blind at y = 20. */
function blockWithBlindHole(): Record<string, unknown> {
  return {
    features: [
      rectSketch('sk1', 40, 30),
      extrude('sk1', 'ex1', 20),
      circleSketch('sk2', 20, -10, 8, '@builtin_plane_top'),
      {
        id: 'ex2', kind: 'extrude',
        extrude: { sketch: '$sk2', distance: 20, direction: 'normal', operation: 'cut', target: '@body_ex1' },
      },
    ],
  }
}

/** Every line that is not a break line, by query, class and course. */
function outlines(view: DvpProjection): string[] {
  return view.segments.filter(segment => !isBreak(segment)).map((segment) => {
    const name = segment.sourceKind === 0 ? view.edges[segment.source].query : view.faces[segment.source].query
    return `${name} ${segment.cls} ${segment.params.map(value => value.toFixed(6)).join(',')}`
  }).sort()
}


describeReal('a local cut', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => installProjectionKernel())
  afterEach(() => yieldToEventLoop())

  it('opens a blind hole down to its axis inside a rectangle', async () => {
    const { view, notes } = await front(blockWithBlindHole(), openAt(10, rect([10, 5], [30, 25])))
    expect(notes).toEqual([])
    // The hole reaches y = 20: the material is the rectangle less 8 x 15.
    expect(view.regions).toHaveLength(1)
    expect(regionArea(view)).toBeCloseTo(20 * 20 - 8 * 15, 6)
    const curves = view.regions![0].loops.flatMap(({ curves }) => curves)
    const walls = curves.filter(curve => curve.face !== null).map(curve => view.faces[curve.face!].query)
    expect(walls).toHaveLength(3)

    // The border is drawn where it crosses material, and nowhere in the hole.
    const lines = view.segments.filter(isBreak)
    expect(lines.every(({ cls, sourceKind, source }) => (
      cls === (HLR_BREAK | HLR_VISIBLE) && sourceKind === 2 && source === 0
    ))).toBe(true)
    const length = lines.reduce((sum, { params: p }) => sum + Math.hypot(p[2] - p[0], p[3] - p[1]), 0)
    expect(length).toBeGreaterThan(80 - 1e-6)
    expect(length).toBeLessThan(80 + 1e-6)
  }, 60_000)

  it('leaves everything outside the border as it was, names included', async () => {
    const whole = await front(blockWithBlindHole())
    await yieldToEventLoop()
    const { view } = await front(blockWithBlindHole(), openAt(10, rect([10, 5], [30, 25])))
    const outside = (lines: string[]) => lines.filter(line => !line.includes('@sk2'))
    // The block's own twelve edges are not touched by this border.
    expect(outside(outlines(view))).toEqual(outside(outlines(whole.view)))
    expect(view.edges.filter(edge => !edge.query.includes('sk2')))
      .toEqual(whole.view.edges.filter(edge => !edge.query.includes('sk2')))
    expect(view.vertices.length).toBe(whole.view.vertices.length)
  }, 60_000)

  it('keeps the name and the full length of an edge the border trims', async () => {
    const whole = await front(blockWithBlindHole())
    await yieldToEventLoop()
    // The border runs over the top of the block, so it takes the middle of the
    // front top edge away. That edge is drawn in two pieces now.
    const { view, notes } = await front(blockWithBlindHole(), openAt(10, rect([15, 15], [25, 40])))
    expect(notes).toEqual([])
    const top = whole.view.edges.find(({ geom }) => (
      geom.kind === 'line' && geom.start[1] === 30 && geom.end[1] === 30 && geom.start[2] === 20 && geom.end[2] === 20
    ))!
    const row = view.edges.findIndex(edge => edge.query === top.query)
    expect(view.edges[row].geom).toEqual(top.geom)
    expect(view.edges.filter(edge => edge.query === top.query)).toHaveLength(1)
    const pieces = view.segments.filter(segment => (
      segment.sourceKind === 0 && segment.source === row && (segment.cls & HLR_VISIBLE) !== 0
    ))
    const spans = pieces.map(({ params: p }) => [p[0], p[2]].sort((a, b) => a - b)).sort((a, b) => a[0] - b[0])
    expect(spans).toHaveLength(2)
    expect(spans[0]).toEqual([expect.closeTo(0, 6), expect.closeTo(15, 6)])
    expect(spans[1]).toEqual([expect.closeTo(25, 6), expect.closeTo(40, 6)])
    // No break line in the air above the block.
    const highest = Math.max(...view.segments.filter(isBreak).flatMap(({ curve, params }) => (
      pointsOf(curve, params).map(([, y]) => y)
    )))
    expect(highest).toBeCloseTo(30, 6)
  }, 60_000)

  it('ends the hatching at a jagged border and draws it thin', async () => {
    const points: P[] = [[10, 15], [20, 8], [30, 15], [27, 25], [14, 26]]
    const { view, notes } = await front(blockWithBlindHole(), openAt(10, polygon(points)))
    expect(notes).toEqual([])
    const border = view.regions!.flatMap(({ loops }) => loops)
      .flatMap(({ curves }) => curves).filter(curve => curve.face === null)
    expect(border.length).toBeGreaterThanOrEqual(5)
    const lines = view.segments.filter(isBreak)
    // Each border point lies on a break line, but the one the hole is open at:
    // there the cut face starts at the wall behind.
    const drawn = lines.flatMap(({ curve, params }) => pointsOf(curve, params))
    for (const [x, y] of points) {
      expect(Math.min(...drawn.map(point => Math.hypot(point[0] - x, point[1] - y)))).toBeLessThan(1e-6)
    }
    // No thick line has the course of the border.
    for (const segment of view.segments.filter(one => !isBreak(one))) {
      expect(segment.sourceKind).not.toBe(2)
    }
  }, 60_000)

  it('cuts a jagged concave border on a box with straight break lines', async () => {
    const points: P[] = [[10, 5], [35, 5], [35, 16], [22, 16], [22, 25], [10, 25]]
    const { view, notes } = await front(blockWithBlindHole(), openAt(5, polygon(points)))
    expect(notes).toEqual([])
    expect(view.regions).toHaveLength(1)
    expect(regionArea(view)).toBeGreaterThan(0)
    const lines = view.segments.filter(isBreak)
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line.curve).toBe(0)
  }, 60_000)

  it('makes two cuts in one view, the second in what the first left', async () => {
    const first = openAt(10, rect([5, 5], [20, 25]))
    const deeper = openAt(5, rect([15, 10], [35, 20]))
    const { view, notes } = await front(blockWithBlindHole(), first, deeper)
    expect(notes).toEqual([])
    // The first cut face lost what the deeper one took: the hole's half of it
    // is 4 wide, from x = 16 to 20.
    const shallow = 15 * 20 - 4 * 15 - 1 * 10
    // At z = 5 the hole (z 6..14) is not reached any more.
    expect(regionArea(view)).toBeCloseTo(shallow + 20 * 10, 6)
    await yieldToEventLoop()
    const swapped = await front(blockWithBlindHole(), deeper, first)
    expect(regionArea(swapped.view)).toBeCloseTo(shallow + 20 * 10, 6)
  }, 60_000)

  it('joins two overlapping cuts of one depth into one cut face', async () => {
    const { view } = await front(
      blockWithBlindHole(),
      openAt(5, rect([5, 5], [20, 15])),
      openAt(5, rect([10, 10], [30, 25])),
    )
    expect(regionArea(view)).toBeCloseTo(15 * 10 + 20 * 15 - 10 * 5, 6)
    expect(view.regions).toHaveLength(1)
  }, 60_000)

  it('changes nothing where the cut misses the part or stays above it', async () => {
    const whole = await front(blockWithBlindHole())
    for (const cut of [openAt(10, rect([50, 5], [60, 25])), openAt(25, rect([10, 5], [30, 25]))]) {
      await yieldToEventLoop()
      const { view, notes } = await front(blockWithBlindHole(), cut)
      expect(notes).toEqual([])
      expect({ ...view, hlrMs: 0 }).toEqual({ ...whole.view, hlrMs: 0 })
    }
  }, 60_000)

  it('leaves a listed body whole only where the cut passes through it', async () => {
    const blocks = blocksAlongX(0, 20)
    const over = rect([-5, -5], [40, 20])
    const through = await front(blocks, openAt(5, over, ['body_ex0']))
    expect(through.view.regions!.map(region => region.body)).toEqual([1])
    await yieldToEventLoop()
    // Down to the back of both blocks all of them is taken, listed or not.
    const gone = await front(blocks, openAt(-1, over, ['body_ex0']))
    expect(gone.view.segments).toEqual([])
    expect(gone.view.bodies.map(body => body.id)).toEqual(['body_ex0', 'body_ex1'])
    await yieldToEventLoop()
    // A border inside the listed body cuts through it at any depth.
    const inside = await front(blocks, openAt(-1, rect([2, 2], [8, 8]), ['body_ex0']))
    expect(inside.view.segments.some(isBreak)).toBe(false)
    expect(inside.view.segments.length).toBeGreaterThan(0)
  }, 60_000)
})
