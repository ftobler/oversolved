import { describe, it, expect } from 'vitest'
import { sketchBoundsInPlane, sketchPlaneRect } from '@/components/Viewport/viewportPlaneSizing'
import { builtinPlaneTransform } from '@/utils/geometry/partSnapProjection'
import { BUILTIN_PLANE_ROTATIONS } from '@/utils/builtinPlanes'
import type { Sketch } from '@/types/cad'
import * as THREE from 'three'

const SQUARE = { minX: -50, maxX: 50, minY: -50, maxY: 50 }

describe('sketchPlaneRect', () => {
  it('an empty sketch keeps the 100 square', () => {
    expect(sketchPlaneRect(null, 'mm')).toEqual(SQUARE)
  })

  it('a small sketch at the origin never shrinks the square', () => {
    expect(sketchPlaneRect({ minX: -11, maxX: 11, minY: -9, maxY: 9 }, 'mm')).toEqual(SQUARE)
  })

  it('geometry past +x grows only that side, by 10 % of the larger side', () => {
    // Bounds 0..200 x 0..20: the larger side is 200, so the margin is 20.
    const rect = sketchPlaneRect({ minX: 0, maxX: 200, minY: 0, maxY: 20 }, 'mm')
    expect(rect).toEqual({ minX: -50, maxX: 220, minY: -50, maxY: 50 })
  })

  it('geometry toward negative x and y grows only those sides', () => {
    const rect = sketchPlaneRect({ minX: -120, maxX: 0, minY: -100, maxY: 0 }, 'mm')
    expect(rect).toEqual({ minX: -132, maxX: 50, minY: -112, maxY: 50 })
  })

  it('a sliver at the edge gets the 5 mm margin floor', () => {
    const rect = sketchPlaneRect({ minX: 60, maxX: 61, minY: 0, maxY: 1 }, 'mm')
    expect(rect.maxX).toBe(66)
    expect(rect.minY).toBe(-50)
  })

  it('an inch document keeps the same physical minimum and floor', () => {
    const rect = sketchPlaneRect(null, 'inch')
    expect(rect.maxX - rect.minX).toBeCloseTo(100 / 25.4)
    const sliver = sketchPlaneRect({ minX: 3, maxX: 3.01, minY: 0, maxY: 0.01 }, 'inch')
    expect(sliver.maxX).toBeCloseTo(3.01 + 5 / 25.4)
  })
})

describe('sketchBoundsInPlane', () => {
  const sketch: Sketch = {
    l1: { start: [10, 5], end: [30, 25] },
    c1: { center: [-20, 0], radius: 4 },
  } as unknown as Sketch

  it('returns null for an empty sketch', () => {
    const quad = builtinPlaneTransform('@builtin_plane_front')!
    expect(sketchBoundsInPlane({}, quad, quad)).toBeNull()
  })

  it.each(['builtin_plane_front', 'builtin_plane_top', 'builtin_plane_right'])(
    'a sketch drawn in the plane frame on %s keeps its own box',
    (plane) => {
      const quad = builtinPlaneTransform(`@${plane}`)!
      const box = sketchBoundsInPlane(sketch, quad, quad)!
      expect(box.minX).toBeCloseTo(-24); expect(box.maxX).toBeCloseTo(30)
      expect(box.minY).toBeCloseTo(-4); expect(box.maxY).toBeCloseTo(25)
    },
  )

  it.each(['builtin_plane_front', 'builtin_plane_top', 'builtin_plane_right'])(
    'a sketch frame rotated 90 degrees in plane on %s maps into the quad axes',
    (plane) => {
      const quad = builtinPlaneTransform(`@${plane}`)!
      const r = quad.rotation
      // Sketch x = plane y, sketch y = -plane x, origin shifted by 5 along plane x.
      const frame = {
        rotation: [r[3], r[4], r[5], -r[0], -r[1], -r[2], r[6], r[7], r[8]],
        origin: [5 * r[0], 5 * r[1], 5 * r[2]],
      }
      const line = { l: { start: [0, 0], end: [10, 20] } } as unknown as Sketch
      // Sketch (u, v) lands at plane (5 - v, u): x in [-15, 5], y in [0, 10].
      const box = sketchBoundsInPlane(line, frame, quad)!
      expect(box.minX).toBeCloseTo(-15); expect(box.maxX).toBeCloseTo(5)
      expect(box.minY).toBeCloseTo(0); expect(box.maxY).toBeCloseTo(10)
    },
  )

  it.each(Object.keys(BUILTIN_PLANE_ROTATIONS))(
    'the quad transform of %s agrees with the rotation the quad is drawn at',
    (plane) => {
      // The quad group uses the Euler triple; the bounds use the transform rows.
      // A quad-local (x, y) must reach the same world point both ways.
      const [rx, ry, rz] = BUILTIN_PLANE_ROTATIONS[plane]
      const world = new THREE.Vector3(7, 3, 0).applyEuler(new THREE.Euler(rx, ry, rz))
      const r = builtinPlaneTransform(`@${plane}`)!.rotation
      expect(world.x).toBeCloseTo(7 * r[0] + 3 * r[3])
      expect(world.y).toBeCloseTo(7 * r[1] + 3 * r[4])
      expect(world.z).toBeCloseTo(7 * r[2] + 3 * r[5])
    },
  )
})
