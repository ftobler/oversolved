// @vitest-environment node
//
// A distance to a circle's rim moves things before it resizes them, in the live
// drag as in the hard solve: pulling the circle or the measured point keeps the
// radius, and only pulling the rim itself changes it. The production drag path
// on the real solver WASM.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  prepareDragContext, probeCircleDragMode, solveSketchDrag, setSketchSolver, resetSketchSolver,
} from '../sketch'
import { decodeOutput, encodeInput } from '@/wasm-kernel/codec'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { lowerSketch } from '@/wasm-kernel/lowerSketch'
import { partDocToSketches } from '@/wasm-kernel/partDocToSketches'
import type { SketchFeature } from '@/types/cad'

const bytes = loadSolver()
type Point = [number, number]

/** A point at the origin and a curve of radius 3 at [10, 0], 7 apart. */
function feature(curve: 'circle' | 'arc', held?: string): SketchFeature {
  return {
    id: 'S', kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'P', kind: 'point' }, { id: 'C', kind: curve }],
    initial: { P: [0, 0], C: curve === 'arc' ? [10, 0, 3, 90, 270] : [10, 0, 3] },
    constraints: [
      { id: 'd', kind: 'point_distance', a: '$P', b: '$C', value: 7, sign: 1 },
      ...(held ? [{ id: 'f', kind: 'fixed', target: held }] : []),
    ],
  } as unknown as SketchFeature
}

const gap = (g: Record<string, number[]>) => Math.hypot(g.C[0] - g.P[0], g.C[1] - g.P[1]) - g.C[2]

function hardSolve(drawn: SketchFeature, initial: Record<string, number[]>) {
  const { sketches } = partDocToSketches([{ ...drawn, initial } as SketchFeature])
  expect(sketches[0].droppedConstraints).toEqual([])
  const { input, layout } = lowerSketch(sketches[0].sketch)
  const out = decodeOutput(bytes!(encodeInput(input)))
  return Object.fromEntries(layout.map(l => [l.id, [...out.paramsSolved.slice(l.offset, l.offset + l.size)]]))
}

describe.skipIf(!bytes)('dragging with a rim distance', () => {
  beforeAll(() => { resetSketchSolver(); setSketchSolver(bytes) })
  afterAll(() => { resetSketchSolver() })

  it.each<[string, SketchFeature, string, string, Point, Point]>([
    ['a circle centre round a held point', feature('circle', '$P'), 'C', 'center', [10, 0], [-6, 14]],
    ['an arc centre round a held point', feature('arc', '$P'), 'C', 'center', [10, 0], [-6, 14]],
    ['the point round a held centre', feature('circle', '$Ccenter'), 'P', 'xy', [0, 0], [16, 12]],
    ['the point with nothing held', feature('circle'), 'P', 'xy', [0, 0], [2, 15]],
  ])('keeps the radius while pulling %s', (_name, drawn, entity, vertex, from, to) => {
    const ctx = prepareDragContext(drawn, entity, vertex)!
    expect(ctx).not.toBeNull()
    let params = [...ctx.params0]
    let frame = null as ReturnType<typeof solveSketchDrag>
    for (let i = 1; i <= 12; i++) {
      const at = (k: 0 | 1) => from[k] + ((to[k] - from[k]) * i) / 12
      frame = solveSketchDrag(ctx, params, [at(0), at(1)])!
      expect(frame.status).toBe('underconstrained')
      expect(frame.geometry.C[2]).toBeCloseTo(3, 6)
      expect(gap(frame.geometry)).toBeCloseTo(7, 3)
      params = frame.params
    }
    // The release solves from the last frame and must not resize it either.
    const released = hardSolve(drawn, frame!.geometry)
    expect(released.C[2]).toBeCloseTo(3, 6)
    expect(gap(released)).toBeCloseTo(7, 6)
  })

  it('keeps the radius while the whole circle is pulled', () => {
    const ctx = prepareDragContext(feature('circle', '$P'), 'C', null)!
    expect(probeCircleDragMode(ctx)).toBe('translate')
    const frame = solveSketchDrag(ctx, [...ctx.params0], [0, 0], [5, 8], 'translate')!
    expect(frame.geometry.C[2]).toBeCloseTo(3, 6)
    expect(gap(frame.geometry)).toBeCloseTo(7, 3)
  })

  // An arc over a held line, its top end free, joined to a line, or joined to a
  // line with its centre held (then the measured line gives way).
  const over = (rows: object[], entities: object[] = [], initial: object = {}) => ({
    id: 'S', kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'L', kind: 'line' }, { id: 'C', kind: 'arc' }, ...entities],
    initial: { L: [-20, 0, 20, 0], C: [0, 8, 3, 0, 90], ...initial },
    constraints: [{ id: 'd', kind: 'line_distance', a: '$L', b: '$C', value: 5, sign: 1 }, ...rows],
  }) as unknown as SketchFeature
  const joined = { id: 'j', kind: 'coincident', a: '$Jstart', b: '$Cend' }
  const line = [[{ id: 'J', kind: 'line' }], { J: [0, 11, -9, 14] }] as const
  const onRim = {
    ...feature('circle', '$Ccenter'),
    entities: [{ id: 'P', kind: 'point' }, { id: 'C', kind: 'circle' }, { id: 'Q', kind: 'point' }],
    initial: { P: [0, 0], C: [10, 0, 3], Q: [10, 3] },
  } as unknown as SketchFeature
  onRim.constraints!.push({ id: 'q', kind: 'coincident', a: '$Q', b: '$C' } as never)

  it.each<[string, SketchFeature, string, string, Point[], number]>([
    ['an arc end', over([{ id: 'f', kind: 'fixed', target: '$L' }]), 'C', 'end',
      [11, 12, 13, 13.6, 13.7, 14.4, 14.5].map(y => [0, y]), 4.75],
    ['a line end joined to an arc', over([{ id: 'f', kind: 'fixed', target: '$L' }, joined], [...line[0]], line[1]), 'J', 'start',
      [11.4, 12, 12.1, 13].map(y => [0, y]), 4],
    ['a line end joined to an arc with a held centre', over([{ id: 'f', kind: 'fixed', target: '$Ccenter' }, joined], [...line[0]], line[1]), 'J', 'start',
      [11.4, 12, 12.1, 13].map(y => [0, y]), 5],
    ['a point on the rim', onRim, 'Q', 'xy', [3.5, 5, 5.1, 8].map(y => [10, y]), 8],
  ])('resizes with %s, evenly and without flicker', (_name, drawn, entity, vertex, cursors, radius) => {
    const ctx = prepareDragContext(drawn, entity, vertex)!
    let params = [...ctx.params0]
    let last = 3
    // The cursor then rests: the frames go on and must settle.
    const rest = Array.from({ length: 15 }, () => cursors.at(-1)!)
    for (const cursor of [...cursors, ...rest]) {
      const frame = solveSketchDrag(ctx, params, cursor)!
      expect(frame.status).toBe('underconstrained')
      expect(frame.geometry.C[2]).toBeGreaterThan(last - 1e-3)
      last = frame.geometry.C[2]
      params = frame.params
    }
    expect(last).toBeCloseTo(radius, 1)
    expect(solveSketchDrag(ctx, params, cursors.at(-1)!)!.geometry.C[2]).toBeCloseTo(last, 3)
  })

  it('resizes when the rim of a held centre is pulled, and the point gives way', () => {
    const ctx = prepareDragContext(feature('circle', '$Ccenter'), 'C', null)!
    expect(probeCircleDragMode(ctx)).toBe('radius')
    const frame = solveSketchDrag(ctx, [...ctx.params0], [10, 5], undefined, 'radius')!
    // The radius is what the cursor asks for, so it is pulled, not held.
    expect(frame.geometry.C[2]).toBeCloseTo(5, 2)
    expect(gap(frame.geometry)).toBeCloseTo(7, 3)
  })
})
