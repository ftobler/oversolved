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

  it('resizes when the rim of a held centre is pulled, and the point gives way', () => {
    const ctx = prepareDragContext(feature('circle', '$Ccenter'), 'C', null)!
    expect(probeCircleDragMode(ctx)).toBe('radius')
    const frame = solveSketchDrag(ctx, [...ctx.params0], [10, 5], undefined, 'radius')!
    expect(frame.geometry.C[2]).toBeCloseTo(5, 6)
    expect(gap(frame.geometry)).toBeCloseTo(7, 3)
  })
})
