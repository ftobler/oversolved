// The pure placement-kind rule the drawing dimension tool falls back to when
// the engine cannot judge a text point, and the radial kind a first pick arms.

import { describe, expect, it } from 'vitest'
import {
  kindForPlacement,
  obliqueRadialReject,
  radialKindForAnchorShape,
  samePlacementKind,
} from '../dimensionPlacement'

describe('kindForPlacement', () => {
  it('reads a horizontal pair as linear along view x on a perpendicular drag and aligned on a diagonal one', () => {
    const a: [number, number] = [0, 0]
    const b: [number, number] = [10, 0]
    expect(kindForPlacement(a, b, [5, 8])).toEqual({ kind: 'linear', along: 'view_x' })
    expect(kindForPlacement(a, b, [14, 3])).toEqual({ kind: 'aligned' })
  })

  it('reads a vertical pair as linear along view y on a perpendicular drag and aligned on a diagonal one', () => {
    const a: [number, number] = [0, 0]
    const b: [number, number] = [0, 10]
    expect(kindForPlacement(a, b, [8, 5])).toEqual({ kind: 'linear', along: 'view_y' })
    expect(kindForPlacement(a, b, [3, 14])).toEqual({ kind: 'aligned' })
  })

  it('falls back to aligned when either anchor point is missing', () => {
    expect(kindForPlacement(undefined, [4, 4], [8, 8])).toEqual({ kind: 'aligned' })
    expect(kindForPlacement([4, 4], undefined, [8, 8])).toEqual({ kind: 'aligned' })
    expect(kindForPlacement(undefined, undefined, [8, 8])).toEqual({ kind: 'aligned' })
  })
})

describe('samePlacementKind', () => {
  it('compares kind and direction, names and vectors alike', () => {
    expect(samePlacementKind({ kind: 'aligned' }, { kind: 'aligned' })).toBe(true)
    expect(samePlacementKind({ kind: 'aligned' }, { kind: 'linear', along: 'view_x' })).toBe(false)
    expect(samePlacementKind({ kind: 'linear', along: 'view_x' }, { kind: 'linear', along: 'view_y' })).toBe(false)
    expect(samePlacementKind({ kind: 'linear', along: [1, 0, 0] }, { kind: 'linear', along: [1, 0, 0] })).toBe(true)
    expect(samePlacementKind({ kind: 'linear', along: [1, 0, 0] }, { kind: 'linear', along: [0, 1, 0] })).toBe(false)
    expect(samePlacementKind({ kind: 'linear', along: [1, 0, 0] }, { kind: 'linear', along: 'x' })).toBe(false)
  })
})

describe('radialKindForAnchorShape', () => {
  it('arms radius for an arc and diameter for a full circle in either space', () => {
    expect(radialKindForAnchorShape('arc')).toBe('radius')
    expect(radialKindForAnchorShape('arc', '2d')).toBe('radius')
    expect(radialKindForAnchorShape('circle')).toBe('diameter')
    expect(radialKindForAnchorShape('circle', '2d')).toBe('diameter')
    expect(radialKindForAnchorShape('line')).toBeNull()
    expect(radialKindForAnchorShape(undefined)).toBeNull()
  })

  it('arms an oblique circle or arc only when the view measures in 3D', () => {
    expect(radialKindForAnchorShape('ellipse', '3d')).toBe('diameter')
    expect(radialKindForAnchorShape('ellipse', '2d')).toBeNull()
    expect(radialKindForAnchorShape('ellipse_arc', '3d')).toBe('radius')
    expect(radialKindForAnchorShape('ellipse_arc', '2d')).toBeNull()
  })
})

describe('obliqueRadialReject', () => {
  it('names the refused radial kind for an oblique circle or arc and nothing else', () => {
    expect(obliqueRadialReject('ellipse')).toBe('Diameter needs the circle seen face on in this view')
    expect(obliqueRadialReject('ellipse_arc')).toBe('Radius needs the circle seen face on in this view')
    expect(obliqueRadialReject('circle')).toBeNull()
    expect(obliqueRadialReject('arc')).toBeNull()
    expect(obliqueRadialReject('line')).toBeNull()
    expect(obliqueRadialReject(undefined)).toBeNull()
  })
})
