// The pure placement-kind rule the drawing dimension tool reads from the final
// text point.

import { describe, expect, it } from 'vitest'
import { kindForPlacement, radialKindForAnchorShape } from '../dimensionPlacement'

describe('kindForPlacement', () => {
  it('reads a horizontal pair as linear_h on a perpendicular drag and aligned on a diagonal one', () => {
    const a: [number, number] = [0, 0]
    const b: [number, number] = [10, 0]
    expect(kindForPlacement(a, b, [5, 8])).toBe('linear_h')
    expect(kindForPlacement(a, b, [14, 3])).toBe('aligned')
  })

  it('reads a vertical pair as linear_v on a perpendicular drag and aligned on a diagonal one', () => {
    const a: [number, number] = [0, 0]
    const b: [number, number] = [0, 10]
    expect(kindForPlacement(a, b, [8, 5])).toBe('linear_v')
    expect(kindForPlacement(a, b, [3, 14])).toBe('aligned')
  })

  it('falls back to aligned when either anchor point is missing', () => {
    expect(kindForPlacement(undefined, [4, 4], [8, 8])).toBe('aligned')
    expect(kindForPlacement([4, 4], undefined, [8, 8])).toBe('aligned')
    expect(kindForPlacement(undefined, undefined, [8, 8])).toBe('aligned')
  })
})

describe('radialKindForAnchorShape', () => {
  it('arms radius for an arc, diameter for a full circle and nothing else', () => {
    expect(radialKindForAnchorShape('arc')).toBe('radius')
    expect(radialKindForAnchorShape('circle')).toBe('diameter')
    expect(radialKindForAnchorShape('line')).toBeNull()
    expect(radialKindForAnchorShape('ellipse')).toBeNull()
    expect(radialKindForAnchorShape(undefined)).toBeNull()
  })
})
