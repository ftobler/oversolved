// @vitest-environment node

import { describe, it, expect } from 'vitest'
import { probeAimPoint, pointInPolygon } from '../sceneProbe'

/**
 * The aim point is what an outside caller presses. A point mark aims at itself,
 * a polyline at its arc-length midpoint (not its vertex mean: a sampled circle
 * has 65 vertices, one of them repeated), and a polygon at its area centroid.
 */
describe('probeAimPoint', () => {
  it('aims a point mark at its own point', () => {
    expect(probeAimPoint('point', [[12, 34]])).toEqual([12, 34])
    expect(probeAimPoint('point', [])).toBeNull()
  })

  it('aims a polyline at the arc-length midpoint, not the vertex mean', () => {
    // An L of two 10-long segments: the vertex mean is (6.67, 3.33), the
    // arc-length midpoint is the corner (10, 0).
    expect(probeAimPoint('polyline', [[0, 0], [10, 0], [10, 10]])).toEqual([10, 0])
    // Long then short: half of 120 is 60, i.e. 60 along the first segment,
    // where the vertex mean would be 36.67 across.
    expect(probeAimPoint('polyline', [[0, 0], [100, 0], [100, 20]])).toEqual([60, 0])
  })

  it('walks the closing segment of a ring', () => {
    // A closed square's perimeter is 40, so half is 20: the second corner.
    expect(probeAimPoint('polyline', [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]))
      .toEqual([10, 10])
    // A closed triangle's half perimeter (17.07) falls inside the second edge.
    const aim = probeAimPoint('polyline', [[0, 0], [10, 0], [10, 10], [0, 0]])!
    expect(aim[0]).toBeCloseTo(10, 9)
    expect(aim[1]).toBeCloseTo(7.0710678, 6)
  })

  it('falls back to the first point for a zero-length polyline', () => {
    expect(probeAimPoint('polyline', [[5, 6], [5, 6]])).toEqual([5, 6])
  })

  it('aims a polygon at its area centroid', () => {
    const square: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]]
    expect(probeAimPoint('polygon', square)).toEqual([5, 5])
    // A vertex-dense edge must not drag the centroid toward it.
    const dense: [number, number][] = [[0, 0], [2, 0], [4, 0], [10, 0], [10, 10], [0, 10]]
    const aim = probeAimPoint('polygon', dense)!
    expect(aim[0]).toBeCloseTo(5, 9)
    expect(aim[1]).toBeCloseTo(5, 9)
  })

  it('keeps a concave polygon aim inside the ring', () => {
    // An L shape: the area centroid is inside the material, which is the point
    // of aiming by area rather than by vertex mean.
    const ell: [number, number][] = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]
    const aim = probeAimPoint('polygon', ell)!
    expect(pointInPolygon(aim[0], aim[1], ell)).toBe(true)
  })

  it('falls back to the vertex mean for a degenerate ring', () => {
    expect(probeAimPoint('polygon', [[0, 0], [10, 0], [20, 0]]))
      .toEqual([10, 0])
  })
})
