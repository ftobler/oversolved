// Which solved elements count as lying on an equal one, and how a copy is
// turned against it.
import { describe, it, expect } from 'vitest'
import { TOL_TOPOLOGY_MERGE } from '../../solverConstants'
import { duplicateEntities, duplicateTurn, type SolvedEntity } from '../duplicateEntities'

const INSIDE = TOL_TOPOLOGY_MERGE * 0.6
const OUTSIDE = TOL_TOPOLOGY_MERGE * 1.5

const el = (id: string, kind: string, params: number[], extra: Partial<SolvedEntity> = {}): SolvedEntity =>
  ({ id, kind, params, ...extra })
const turn = (kind: string, a: number[], b: number[], ha?: SolvedEntity['handles'], hb?: SolvedEntity['handles']) =>
  duplicateTurn(el('a', kind, a, { handles: ha }), el('b', kind, b, { handles: hb }))

const SHAPES: Array<[string, number[], number[] | null]> = [
  ['point', [3, 4], null],
  ['line', [0, 0, 10, 5], [10, 5, 0, 0]],
  ['circle', [1, 2, 5], null],
  ['arc', [1, 2, 5, 10, 120], null],
  ['ellipse', [1, 2, 6, 3, 20], [1, 2, 6, 3, 200]],
  ['spline', [0, 0, 1, 2, 3, 2, 5, 0], [5, 0, 3, 2, 1, 2, 0, 0]],
  ['fit_spline', [0, 0, 2, 3, 5, 1], [5, 1, 2, 3, 0, 0]],
]

describe('duplicateTurn', () => {
  it.each(SHAPES)('%s: equal, reversed, inside and outside the tolerance', (kind, params, reversed) => {
    expect(turn(kind, params, params)).toBe(0)
    if (reversed !== null) {
      expect(turn(kind, params, reversed)).toBe(2)
      expect(turn(kind, reversed, params)).toBe(2)
    }
    const shifted = (by: number) => params.map((v, i) => (i === 0 ? v + by : v))
    expect(turn(kind, params, shifted(INSIDE))).toBe(0)
    expect(turn(kind, params, shifted(OUTSIDE))).toBeNull()
  })

  it('compares radii', () => {
    expect(turn('circle', [0, 0, 5], [0, 0, 5 + INSIDE])).toBe(0)
    expect(turn('circle', [0, 0, 5], [0, 0, 5 + OUTSIDE])).toBeNull()
    expect(turn('ellipse', [0, 0, 6, 3, 0], [0, 0, 6, 3 + OUTSIDE, 0])).toBeNull()
  })

  it('compares arcs by where their ends lie', () => {
    expect(turn('arc', [0, 0, 5, -90, 30], [0, 0, 5, 270, 390])).toBe(0)
    // The other way round between the same ends is another curve.
    expect(turn('arc', [0, 0, 5, 0, 90], [0, 0, 5, 90, 360])).toBeNull()
    // The same angle is a longer way on a large arc.
    const small = TOL_TOPOLOGY_MERGE * 3
    expect(turn('arc', [0, 0, 5, 0, 90], [0, 0, 5, 0, 90 + small])).toBe(0)
    expect(turn('arc', [0, 0, 5000, 0, 90], [0, 0, 5000, 0, 90 + small])).toBeNull()
  })

  it('tells a sliver from nearly a full turn', () => {
    const sliver = 1e-5
    expect(turn('arc', [0, 0, 5, 0, sliver], [0, 0, 5, sliver, 360])).toBeNull()
    expect(turn('arc', [0, 0, 5, 0, 360], [0, 0, 5, 0, 720])).toBe(0)
  })

  it('finds an ellipse of equal radii in every quarter turn', () => {
    for (const quarter of [0, 1, 2, 3]) {
      expect(turn('ellipse', [0, 0, 5, 5, 10], [0, 0, 5, 5, 10 + 90 * quarter])).toBe(quarter)
    }
    expect(turn('ellipse', [0, 0, 5, 5, 10], [0, 0, 5, 5, 55])).toBeNull()
    expect(turn('ellipse', [0, 0, 6, 3, 10], [0, 0, 6, 3, 100])).toBeNull()
  })

  it('needs the same fit points and the same handles', () => {
    const points = [0, 0, 2, 3, 5, 1]
    const back = [5, 1, 2, 3, 0, 0]
    expect(turn('fit_spline', points, [0, 0, 5, 1])).toBeNull()
    expect(turn('fit_spline', [...points, 1, 1], [...points, 1, 1], 'start', 'start')).toBe(0)
    expect(turn('fit_spline', [...points, 1, 1], [...points, 1, 1], 'start', 'end')).toBeNull()
    expect(turn('fit_spline', [...points, 1, 1], [...back, 1, 1], 'start', 'end')).toBe(2)
    expect(turn('fit_spline', [...points, 1, 1], [...points, 1, 2], 'start', 'start')).toBeNull()
    expect(turn('fit_spline', [...points, 1, 1, 4, 4], [...back, 4, 4, 1, 1], 'both', 'both')).toBe(2)
  })

  it('is no match for a part of a line or another kind', () => {
    expect(turn('line', [0, 0, 10, 0], [2, 0, 8, 0])).toBeNull()
    expect(turn('line', [0, 0, 10, 0], [0, 0, 8, 0])).toBeNull()
    expect(duplicateTurn(el('a', 'line', [0, 0, 10, 0]), el('b', 'point', [0, 0]))).toBeNull()
  })
})

describe('duplicateEntities', () => {
  const L = [0, 0, 10, 0]

  it('puts three copies into one group, turned against the first', () => {
    expect(duplicateEntities([
      el('a', 'line', L), el('x', 'line', [0, 0, 0, 10]), el('b', 'line', [10, 0, 0, 0]), el('c', 'line', L),
    ])).toEqual([[{ id: 'a', turn: 0 }, { id: 'b', turn: 2 }, { id: 'c', turn: 0 }]])
  })

  it('keeps construction and profile geometry apart', () => {
    expect(duplicateEntities([el('a', 'line', L), el('b', 'line', L, { construction: true })])).toEqual([])
    expect(duplicateEntities([
      el('a', 'line', L, { construction: true }), el('b', 'line', L, { construction: true }),
    ])).toHaveLength(1)
  })

  it('ignores a point on a line end, an overlap and a degenerate element', () => {
    expect(duplicateEntities([
      el('a', 'line', L), el('b', 'line', [5, 0, 15, 0]), el('p', 'point', [0, 0]),
      el('z1', 'line', [3, 3, 3, 3]), el('z2', 'line', [3, 3, 3, 3]),
      el('c1', 'circle', [0, 0, 0]), el('c2', 'circle', [0, 0, 0]),
      el('n1', 'point', [NaN, 0]), el('n2', 'point', [NaN, 0]),
    ])).toEqual([])
  })

  it('finds a copy on either side of a cell border', () => {
    for (let step = -12; step <= 12; step++) {
      const x = step * TOL_TOPOLOGY_MERGE * 0.25
      expect(duplicateEntities([el('a', 'point', [x, -x]), el('b', 'point', [x + INSIDE, -x - INSIDE])]), `${step}`)
        .toHaveLength(1)
    }
  })

  it('leaves a row of near elements alone that is longer than the tolerance', () => {
    const at = (id: string, x: number) => el(id, 'point', [x, 0])
    expect(duplicateEntities([at('a', 0), at('b', INSIDE), at('c', 2 * INSIDE)])).toEqual([])
  })
})
