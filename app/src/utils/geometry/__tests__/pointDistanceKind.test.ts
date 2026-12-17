import { describe, it, expect } from 'vitest'
import { pointDistanceKindAt, placedDimensionKind } from '@/utils/geometry/pointDistanceKind'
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

describe('placedDimensionKind', () => {
  const sketch = {
    PA: { x: 0, y: 10 },
    PB: { x: 15, y: 0 },
    L1: { start: [0, 0], end: [10, 0] },
  } as unknown as Sketch
  const pair = ['vertex:S1:PA:xy', 'vertex:S1:PB:xy']

  it('switches a resolved point_distance by region', () => {
    expect(placedDimensionKind('point_distance', pair, sketch, 'S1', [7, 20])).toBe('point_distance_x')
    expect(placedDimensionKind('point_distance', pair, sketch, 'S1', [-5, 5])).toBe('point_distance_y')
    expect(placedDimensionKind('point_distance', pair, sketch, 'S1', [20, 20])).toBe('point_distance')
  })

  it('keeps the resolved kind without a cursor or for other kinds', () => {
    expect(placedDimensionKind('point_distance', pair, sketch, 'S1', null)).toBe('point_distance')
    expect(placedDimensionKind('length', ['entity:S1:L1'], sketch, 'S1', [7, 20])).toBe('length')
  })
})
