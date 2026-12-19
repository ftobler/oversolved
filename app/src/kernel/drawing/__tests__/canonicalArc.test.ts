// The DVP arc contract at its producer: a clockwise piece from the HLR helper
// is swapped to counter-clockwise, everything else passes through untouched.

import { describe, expect, it } from 'vitest'
import { canonicalArcParams } from '../canonicalArc'

const TAU = Math.PI * 2

describe('canonicalArcParams', () => {
  it('swaps a clockwise circle piece', () => {
    expect(canonicalArcParams(1, [1, 2, 3, 1.5, 0.5])).toEqual([1, 2, 3, 0.5, 1.5])
  })

  it('swaps a clockwise ellipse piece', () => {
    expect(canonicalArcParams(2, [1, 2, 5, 3, 0.25, 2, -1])).toEqual([1, 2, 5, 3, 0.25, -1, 2])
  })

  it('leaves a counter-clockwise circle and ellipse intact', () => {
    const circle = [0, 0, 4, -0.5, 2]
    const ellipse = [0, 0, 5, 3, 0.1, 0, 3]
    expect(canonicalArcParams(1, circle)).toBe(circle)
    expect(canonicalArcParams(2, ellipse)).toBe(ellipse)
  })

  it('keeps a clockwise full circle a full turn', () => {
    const [, , , a0, a1] = canonicalArcParams(1, [0, 0, 1, 0.3, 0.3 - TAU])
    expect(a1 - a0).toBeCloseTo(TAU, 12)
  })

  it('does not swap the input array in place', () => {
    const params = [0, 0, 1, 2, 1]
    canonicalArcParams(1, params)
    expect(params).toEqual([0, 0, 1, 2, 1])
  })

  it('ignores lines and polylines', () => {
    const line = [5, 4, 3, 2]
    const polyline = [2, 1, 1, 0, 0]
    expect(canonicalArcParams(0, line)).toBe(line)
    expect(canonicalArcParams(3, polyline)).toBe(polyline)
  })
})
