// @vitest-environment node
//
// A section that stops along its line, against real OCC: what lies past an end
// is gone, and one thin wavy line closes the section where it ran through
// material. All views look from the right: x is -z of the part, y is y.

import { afterEach, beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import { makeTransform } from '@/utils/transform3d'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection } from '../dvpCodec'
import { HLR_VISIBLE, type BorderPiece, type SectionEndsFrame, type SectionFrame, type ViewFrame } from '../types'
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
import { distanceTo, isBreak, lengthOf, pieceAt, pointsOf, regionArea, type P, type Picture } from './localCutTestUtils'

// The engine's own wave at 1:1 (`section_ends.rs`): crests and troughs of
// (along, out), one regular period 7 mm long and 1 mm high.
const CRESTS: P[] = [[0, 0.5], [3.5, -0.5], [7, 0.5]]
const PERIOD = 7

function waveAt(scale: number): BorderPiece[] {
  return CRESTS.slice(1).map((to, i): BorderPiece => {
    const from = CRESTS[i]
    const third = (to[0] - from[0]) / 3
    const poles: P[] = [from, [from[0] + third, from[1]], [to[0] - third, to[1]], to]
    return poles.map(([along, out]): P => [along * scale, out * scale])
  })
}

/** Points of the line that closes an end at `place`, for x from `from` to `to`. */
function course(place: number, from: number, to: number, scale = 1, steps = 100): P[] {
  const out: P[] = []
  const period = PERIOD * scale
  const first = Math.floor(from / period) - 1
  const last = Math.ceil(to / period) + 1
  for (let turn = first; turn <= last; turn++) {
    for (const piece of waveAt(scale)) {
      for (let i = 0; i < steps; i++) {
        const [along, swing] = pieceAt(piece, i / steps)
        const x = along + turn * period
        if (x >= from && x <= to) out.push([x, place + swing])
      }
    }
  }
  return out
}

/** How long that line is. */
function courseLength(place: number, from: number, to: number): number {
  const points = course(place, from, to, 1, 5000)
  return points.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - points[i][0], y - points[i][1]), 0)
}

function cutAt(x: number, ends: Omit<SectionEndsFrame, 'axis' | 'wave'>, more: Partial<SectionFrame> = {}): ViewFrame {
  return {
    ...FRAMES.right,
    section: { origin: [x, 0, 0], normal: [1, 0, 0], ends: { axis: 1, wave: waveAt(1), ...ends }, ...more },
  }
}

async function section(spec: Record<string, unknown>, frame: ViewFrame, unitScale = 1): Promise<Picture> {
  const result = await projectViews(spec, undefined, [frame], [], unitScale)
  if (result === null) throw new Error('OCC unavailable')
  return { view: decodeDvp(result.projections[0]!), notes: result.notes }
}

const visible = (view: DvpProjection) => view.segments.filter(segment => !isBreak(segment) && (segment.cls & HLR_VISIBLE) !== 0)
const breaks = (view: DvpProjection) => view.segments.filter(isBreak)

/** Every point the picture draws, hatched outlines included. */
function heights(view: DvpProjection): number[] {
  const curves = (view.regions ?? []).flatMap(({ loops }) => loops).flatMap(({ curves }) => curves)
  return [...view.segments, ...curves].flatMap(({ curve, params }) => pointsOf(curve, params).map(([, y]) => y))
}

/** Every hatched outline ends where it began, with no gap on the way. */
function expectClosed(view: DvpProjection): void {
  for (const { curves } of view.regions!.flatMap(({ loops }) => loops)) {
    const runs = curves.map(({ curve, params }) => pointsOf(curve, params))
    runs.forEach((run, i) => {
      const [x, y] = run[run.length - 1]
      const [nx, ny] = runs[(i + 1) % runs.length][0]
      expect(Math.hypot(nx - x, ny - y)).toBeLessThan(1e-4)
    })
  }
}

/** A bed 60 long: a lug 20 deep and 15 high, and on it a web 4 thick that goes
 *  up to 60. */
function bed(): Record<string, unknown> {
  return {
    features: [
      rectSketch('sk1', 60, 60),
      extrude('sk1', 'ex1', 4),
      rectSketch('sk2', 60, 15),
      {
        id: 'ex2', kind: 'extrude',
        extrude: { sketch: '$sk2', distance: 20, direction: 'normal', operation: 'add', target: '@body_ex1' },
      },
    ],
  }
}


describeReal('a section with ends', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => installProjectionKernel())
  afterEach(() => yieldToEventLoop())

  it('stops in the web and leaves the lug complete', async () => {
    const { view, notes } = await section(bed(), cutAt(30, { end: 40 }))
    expect(notes).toEqual([])
    expect(view.regions).toHaveLength(1)
    expect(Math.abs(regionArea(view) - (20 * 15 + 4 * 25))).toBeLessThan(4 * 0.5)
    expectClosed(view)
    expect(Math.max(...heights(view))).toBeLessThan(40.5 + 1e-6)
    // One line across the web, exactly as wide as it is, and thin alone.
    const line = course(40, -4, 0)
    const lines = breaks(view)
    for (const point of line) expect(distanceTo(lines, point)).toBeLessThan(0.02)
    expect(lengthOf(lines) / courseLength(40, -4, 0)).toBeCloseTo(1, 2)
    const xs = lines.flatMap(({ curve, params }) => pointsOf(curve, params).map(([x]) => x))
    expect(Math.min(...xs)).toBeCloseTo(-4, 6)
    expect(Math.max(...xs)).toBeCloseTo(0, 6)
    for (const point of line.slice(5, -5)) expect(distanceTo(visible(view), point)).toBeGreaterThan(0.02)
    // The lug is all there, with what stands behind the cut.
    for (const point of [[-20, 0], [-20, 15], [-12, 15], [0, 0]] as P[]) {
      const outline = view.regions!.flatMap(({ loops }) => loops).flatMap(({ curves }) => curves)
        .map(curve => ({ ...lines[0], curve: curve.curve, params: curve.params }))
      expect(distanceTo(outline, point)).toBeLessThan(1e-6)
    }
  }, 60_000)

  it('keeps the names of the web and its thickness when an end moves', async () => {
    const wallsAt = async (end?: number) => {
      const frame = cutAt(30, { end })
      if (end === undefined) delete frame.section!.ends
      const { view } = await section(bed(), frame)
      await yieldToEventLoop()
      return view.regions![0].loops.flatMap(({ curves }) => curves)
        .filter(({ face, curve, params }) => face !== null && curve === 0 && Math.abs(params[0] - params[2]) < 1e-9)
        .map(({ face, params }) => `${view.faces[face!].query} ${params[0].toFixed(6)}`).sort()
    }
    const whole = await wallsAt()
    expect(whole.length).toBeGreaterThanOrEqual(3)
    expect(await wallsAt(40)).toEqual(whole)
    expect(await wallsAt(25)).toEqual(whole)
  }, 60_000)

  it('stops at both ends', async () => {
    const { view, notes } = await section(bed(), cutAt(30, { start: 20, end: 40 }))
    expect(notes).toEqual([])
    expect(Math.abs(regionArea(view) - 4 * 20)).toBeLessThan(4)
    expectClosed(view)
    const lines = [...course(20, -4, 0), ...course(40, -4, 0)]
    for (const point of lines) expect(distanceTo(breaks(view), point)).toBeLessThan(0.02)
    expect(lengthOf(breaks(view)) / (2 * courseLength(40, -4, 0))).toBeCloseTo(1, 2)
    expect(Math.min(...heights(view))).toBeGreaterThan(19.5 - 1e-6)
  }, 60_000)

  it('stops inside a hole and draws the line on the wall behind', async () => {
    // The hole opens from y = 10 to 20 in the plane of the cut, so the hatching
    // ends before the end does, and only the far half of the hole meets it.
    const whole = await section(plateWithHole(10), cutAt(20, { end: 200 }))
    await yieldToEventLoop()
    const { view, notes } = await section(plateWithHole(10), cutAt(20, { end: 15 }))
    expect(notes).toEqual([])
    expect(regionArea(view)).toBeCloseTo(regionArea(whole.view) / 2, 6)
    const line = course(15, -10, 0)
    for (const point of line) expect(distanceTo(breaks(view), point)).toBeLessThan(0.02)
    expect(lengthOf(breaks(view)) / courseLength(15, -10, 0)).toBeCloseTo(1, 2)
    expect(Math.max(...heights(view))).toBeLessThan(15.5 + 1e-6)
  }, 60_000)

  // Two bodies 10 deep: one in the cut, one behind it that is taller.
  // The block lives at this scope so several tests can share it.
  const behind = {
    features: [
      rectSketch('sk1', 20, 10, '@builtin_plane_front', { offsetX: 20 }),
      extrude('sk1', 'ex1', 10),
      rectSketch('sk2', 10, 30),
      extrude('sk2', 'ex2', 10),
    ],
  }

  it('ends a part behind the cut without touching the cut face', async () => {
    const { view, notes } = await section(behind, cutAt(30, { end: 20 }))
    expect(notes).toEqual([])
    expect(regionArea(view)).toBeCloseTo(100, 6)
    for (const point of course(20, -10, 0)) expect(distanceTo(breaks(view), point)).toBeLessThan(0.02)
    expect(view.regions!.flatMap(({ loops }) => loops).flatMap(({ curves }) => curves).every(({ face }) => face !== null)).toBe(true)
  }, 60_000)

  it('leaves out a body wholly past an end, with its row kept', async () => {
    const { view, notes } = await section(behind, cutAt(30, { start: 12 }))
    expect(notes).toEqual([])
    expect(view.bodies).toHaveLength(2)
    expect(view.regions ?? []).toEqual([])
    expect(view.edges.every(({ body }) => body === 1)).toBe(true)
    const none = await section(behind, cutAt(30, { start: 32 }))
    expect(none.view.segments).toEqual([])
    expect(none.view.regions ?? []).toEqual([])
  }, 60_000)

  it('ends a shaft that is not cut like any other part, unhatched', async () => {
    const parts = [
      { path: 'plate', spec: { ...boxDoc(40, 10, 30), id: 'part-plate' }, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]) },
      {
        // Upright through the plate, y from -10 to 40, 8 thick.
        path: 'shaft',
        spec: { features: [circleSketch('sk1', 20, -15, 8), extrude('sk1', 'ex1', 50)], id: 'part-shaft' },
        transform: makeTransform([0, -10, 0], [0, 0, 0, 1]),
      },
    ]
    const cut = async (ends: { start?: number; end?: number }) => {
      const frame = cutAt(20, ends, { uncut: ['shaft'] })
      const result = await projectViews({}, undefined, [frame], [], 1, { kind: 'assembly', parts })
      expect(result!.notes).toEqual([])
      return decodeDvp(result!.projections[0]!)
    }
    const view = await cut({ end: 25 })
    expect(regionArea(view, 1)).toBe(0)
    expect(regionArea(view, 0)).toBeGreaterThan(0)
    const line = course(25, -19, -11)
    for (const point of line) expect(distanceTo(breaks(view), point)).toBeLessThan(0.02)
    expect(lengthOf(breaks(view)) / courseLength(25, -19, -11)).toBeCloseTo(1, 2)
    expect(Math.max(...heights(view))).toBeLessThan(25.5 + 1e-6)
    await yieldToEventLoop()
    const gone = await cut({ start: 45 })
    expect(gone.segments).toEqual([])
  }, 60_000)

  it.each<[string, number, number]>([
    // Along the wave: the whole width of the part is a fraction of one swing.
    ['a web narrower than a swing', 0.5, 40],
    // Across it: a sheet that lies within the height of the wave.
    ['a sheet inside the wave', 60, 0.6],
  ])('closes %s cleanly', async (_name, depth, high) => {
    const spec = { features: [rectSketch('sk1', 40, high), extrude('sk1', 'ex1', depth)] }
    const end = high / 2
    const { view, notes } = await section(spec, cutAt(20, { end }))
    expect(notes).toEqual([])
    expect(view.regions!.length).toBeGreaterThan(0)
    expectClosed(view)
    const inside = course(end, -depth, 0).filter(([, y]) => y > 0 && y < high)
    for (const point of inside) expect(distanceTo(breaks(view), point)).toBeLessThan(0.02)
    const line = course(end, -depth, 0)
    for (const { curve, params } of breaks(view)) {
      const exact = [{ ...breaks(view)[0], curve: 3, params: [line.length, ...line.flat()] }]
      for (const point of pointsOf(curve, params)) expect(distanceTo(exact, point)).toBeLessThan(0.03)
    }
  }, 60_000)

  it('mirrors the wave about the middle of the part', async () => {
    const spec = {
      features: [
        rectSketch('sk1', 40, 20),
        {
          id: 'ex1', kind: 'extrude',
          extrude: { sketch: '$sk1', distance: 14, direction: 'symmetric', operation: 'new' },
        },
      ],
    }
    const { view, notes } = await section(spec, cutAt(20, { end: 10 }))
    expect(notes).toEqual([])
    const lines = breaks(view)
    const points = lines.flatMap(({ curve, params }) => pointsOf(curve, params, 16))
    const left = points.filter(([x]) => x < -1e-6)
    const right = points.filter(([x]) => x > 1e-6)
    expect(left.length).toBeGreaterThan(1)
    expect(right.length).toBeGreaterThan(1)
    for (const [x, y] of left) expect(distanceTo(lines, [-x, y])).toBeLessThan(0.02)
    for (const [x, y] of right) expect(distanceTo(lines, [-x, y])).toBeLessThan(0.02)
    expect(Math.min(...points.map(([x]) => x))).toBeCloseTo(-7, 6)
    expect(Math.max(...points.map(([x]) => x))).toBeCloseTo(7, 6)
  }, 60_000)

  it('puts a crest on an edge of the part', async () => {
    const spec = { features: [rectSketch('sk1', 40, 20), extrude('sk1', 'ex1', 4)] }
    const { view, notes } = await section(spec, cutAt(20, { end: 10 }))
    expect(notes).toEqual([])
    const lines = breaks(view)
    const points = lines.flatMap(({ curve, params }) => pointsOf(curve, params, 64))
    const top = points.reduce((highest, point) => point[1] > highest[1] ? point : highest)
    expect(top[0]).toBeCloseTo(0, 6)
    expect(top[1]).toBeCloseTo(10.5, 6)
    expect(distanceTo(lines, [0, 10.5])).toBeLessThan(0.02)
  }, 60_000)

  it('is as fine on an inch part, its wave a millimetre high there too', async () => {
    const mm = 1 / 25.4
    const spec = { length_unit: 'inch', ...boxDoc(4, 3, 0.5) }
    const { view, notes } = await section(spec, cutAt(2, { end: 1.5 }), 25.4)
    expect(notes).toEqual([])
    const line = course(1.5, -0.5, 0, mm)
    expect(line.length).toBeGreaterThan(50)
    for (const point of line) expect(distanceTo(breaks(view), point)).toBeLessThan(0.02 * mm)
    expectClosed(view)
    const hatched = view.regions!.flatMap(({ loops }) => loops).flatMap(({ curves }) => curves).filter(({ face }) => face === null)
    expect(hatched.length).toBeGreaterThan(0)
    for (const { curve, params } of hatched) {
      for (const point of pointsOf(curve, params)) expect(distanceTo(breaks(view), point)).toBeLessThan(0.02 * mm)
    }
  }, 60_000)

  it('refuses an end that is no number', async () => {
    await expect(section(boxDoc(), cutAt(5, { end: Number.NaN }))).rejects.toThrow('not finite')
  }, 60_000)
})
