import { describe, it, expect } from 'vitest'
import { builtinPlaneTransform } from '@/utils/geometry/partSnapProjection'
import { planeRotationFromTransform, planeRotation } from '@/components/Geometry3D/utils'

// The builtin frames and the Euler rotations the reference-plane display draws
// must agree; they are two spellings of the same orientation. The sketch render
// path itself no longer reads planeRotation (sketchFrame owns the frame rule and
// a non-builtin query yields no frame at all), but the plane display still does.
describe('builtin plane Euler consistency', () => {
  const planes = [
    '@builtin_plane_front',
    '@builtin_plane_top',
    '@builtin_plane_right',
  ]

  for (const plane of planes) {
    it(`planeRotationFromTransform(builtinPlaneTransform(${plane})) equals planeRotation(${plane})`, () => {
      const pt = builtinPlaneTransform(plane)
      expect(pt).not.toBeNull()
      const fromTransform = planeRotationFromTransform(pt!)
      const fromQuery = planeRotation(plane)
      expect(fromTransform[0]).toBeCloseTo(fromQuery[0], 4)
      expect(fromTransform[1]).toBeCloseTo(fromQuery[1], 4)
      expect(fromTransform[2]).toBeCloseTo(fromQuery[2], 4)
    })
  }
})
