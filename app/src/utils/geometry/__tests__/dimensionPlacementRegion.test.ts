import { describe, it, expect } from 'vitest'
import {
  boxRegionAt, circleDiameterAxisAt, pointDistanceKindAt, placedDimensionStyle, placedDimensionTargets,
} from '@/utils/geometry/dimensionPlacementRegion'
import type { Sketch } from '@/types/cad'

// A top left, B bottom right: the box spans x 0..15, y 0..10.
const A: [number, number] = [0, 10]
const B: [number, number] = [15, 0]

describe('pointDistanceKindAt', () => {
  it('above and below the box measure horizontally', () => {
    expect(pointDistanceKindAt(A, B, [7, 20])).toBe('point_distance_x')
    expect(pointDistanceKindAt(A, B, [7, -5])).toBe('point_distance_x')
  })

  it('left and right of the box measure vertically', () => {
    expect(pointDistanceKindAt(A, B, [-5, 5])).toBe('point_distance_y')
    expect(pointDistanceKindAt(A, B, [20, 5])).toBe('point_distance_y')
  })

  it('inside the box is the direct distance', () => {
    expect(pointDistanceKindAt(A, B, [7, 5])).toBe('point_distance')
  })

  it('the four diagonal corners are the direct distance', () => {
    for (const c of [[-5, 20], [20, 20], [-5, -5], [20, -5]] as const) {
      expect(pointDistanceKindAt(A, B, c)).toBe('point_distance')
    }
  })

  it('the box edge counts as the strip', () => {
    expect(pointDistanceKindAt(A, B, [0, 20])).toBe('point_distance_x')
    expect(pointDistanceKindAt(A, B, [15, -5])).toBe('point_distance_x')
    expect(pointDistanceKindAt(A, B, [-5, 10])).toBe('point_distance_y')
  })

  it('does not depend on pick order', () => {
    expect(pointDistanceKindAt(B, A, [7, 20])).toBe('point_distance_x')
    expect(pointDistanceKindAt(B, A, [20, 5])).toBe('point_distance_y')
    expect(pointDistanceKindAt(B, A, [20, 20])).toBe('point_distance')
  })

  it('a vertical pair has a vertical strip only, the rest is direct', () => {
    const p: [number, number] = [0, 0]
    const q: [number, number] = [0, 10]
    expect(pointDistanceKindAt(p, q, [5, 5])).toBe('point_distance_y')
    expect(pointDistanceKindAt(p, q, [-5, 5])).toBe('point_distance_y')
    expect(pointDistanceKindAt(p, q, [5, 20])).toBe('point_distance')
  })

  it('a horizontal pair has a horizontal strip only, the rest is direct', () => {
    const p: [number, number] = [0, 0]
    const q: [number, number] = [10, 0]
    expect(pointDistanceKindAt(p, q, [5, 5])).toBe('point_distance_x')
    expect(pointDistanceKindAt(p, q, [20, 5])).toBe('point_distance')
  })
})

describe('boxRegionAt over a circle box', () => {
  // Centre (0, 0), radius 5: the box spans -5..5 on both axes.
  const box = { minX: -5, maxX: 5, minY: -5, maxY: 5 }

  it('names the strips and everything else', () => {
    expect(boxRegionAt(box, [0, 9])).toBe('above_below')
    expect(boxRegionAt(box, [0, -9])).toBe('above_below')
    expect(boxRegionAt(box, [9, 0])).toBe('left_right')
    expect(boxRegionAt(box, [-9, 0])).toBe('left_right')
    expect(boxRegionAt(box, [0, 0])).toBe('other')
    expect(boxRegionAt(box, [9, 9])).toBe('other')
    expect(boxRegionAt(box, [-9, -9])).toBe('other')
  })

  it('the strip edge counts as the strip', () => {
    expect(boxRegionAt(box, [5, 9])).toBe('above_below')
  })
})

describe('circleDiameterAxisAt', () => {
  it('above or below is horizontal, left or right vertical, else radial', () => {
    expect(circleDiameterAxisAt([0, 0], 5, [0, 9])).toBe('x')
    expect(circleDiameterAxisAt([0, 0], 5, [9, 0])).toBe('y')
    expect(circleDiameterAxisAt([0, 0], 5, [9, 9])).toBeUndefined()
    expect(circleDiameterAxisAt([0, 0], 5, [1, 1])).toBeUndefined()
  })
})

describe('placedDimensionStyle', () => {
  const sketch = {
    PA: { x: 0, y: 10 },
    PB: { x: 15, y: 0 },
    L1: { start: [0, 0], end: [10, 0] },
    C1: { center: [20, 0], radius: 5 },
  } as unknown as Sketch
  const pair = ['vertex:S1:PA:xy', 'vertex:S1:PB:xy']
  const circle = ['entity:S1:C1']

  it('switches a resolved point_distance by region', () => {
    expect(placedDimensionStyle('point_distance', pair, sketch, 'S1', [7, 20])).toEqual({ kind: 'point_distance_x' })
    expect(placedDimensionStyle('point_distance', pair, sketch, 'S1', [-5, 5])).toEqual({ kind: 'point_distance_y' })
    expect(placedDimensionStyle('point_distance', pair, sketch, 'S1', [20, 20])).toEqual({ kind: 'point_distance' })
  })

  it('gives a diameter a linear axis by region of the circle box', () => {
    expect(placedDimensionStyle('diameter', circle, sketch, 'S1', [20, 9])).toEqual({ kind: 'diameter', linearAxis: 'x' })
    expect(placedDimensionStyle('diameter', circle, sketch, 'S1', [29, 0])).toEqual({ kind: 'diameter', linearAxis: 'y' })
    expect(placedDimensionStyle('diameter', circle, sketch, 'S1', [29, 9])).toEqual({ kind: 'diameter' })
    expect(placedDimensionStyle('diameter', circle, sketch, 'S1', [20, 0])).toEqual({ kind: 'diameter' })
  })

  it('keeps the resolved kind without a cursor or for other kinds', () => {
    expect(placedDimensionStyle('point_distance', pair, sketch, 'S1', null)).toEqual({ kind: 'point_distance' })
    expect(placedDimensionStyle('diameter', circle, sketch, 'S1', null)).toEqual({ kind: 'diameter' })
    expect(placedDimensionStyle('length', ['entity:S1:L1'], sketch, 'S1', [7, 20])).toEqual({ kind: 'length' })
    expect(placedDimensionStyle('radius', circle, sketch, 'S1', [20, 9])).toEqual({ kind: 'radius' })
  })
})

describe('placedDimensionTargets', () => {
  const line = { isVertex: false, target: 'entity:S1:L1', entityKind: 'line' }
  const other = { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' }
  const corner = { isVertex: true, target: 'vertex:S1:L2:start' }

  it('puts the line of a line_distance first in either pick order', () => {
    const stored = [line.target, corner.target]
    expect(placedDimensionTargets('line_distance', [corner, line])).toEqual(stored)
    expect(placedDimensionTargets('line_distance', [line, corner])).toEqual(stored)
  })

  it('keeps the pick order of two lines, for an angle and for a distance', () => {
    for (const kind of ['angle', 'line_distance']) {
      expect(placedDimensionTargets(kind, [line, other])).toEqual([line.target, other.target])
      expect(placedDimensionTargets(kind, [other, line])).toEqual([other.target, line.target])
    }
  })

  it.each(['circle', 'arc', 'ellipse'])('names the centre of a %s in a point distance, in pick order', entityKind => {
    const round = { isVertex: false, target: 'entity:S1:C1', entityKind }
    const centre = 'vertex:S1:C1:center'
    expect(placedDimensionTargets('point_distance', [corner, round])).toEqual([corner.target, centre])
    expect(placedDimensionTargets('point_distance', [round, corner])).toEqual([centre, corner.target])
    // Beside a line the row names the whole curve, as it always has.
    expect(placedDimensionTargets('line_distance', [round, line])).toEqual([line.target, round.target])
  })

  it('reads an entity picked twice as one target', () => {
    expect(placedDimensionTargets('length', [line, line])).toEqual([line.target])
  })
})
