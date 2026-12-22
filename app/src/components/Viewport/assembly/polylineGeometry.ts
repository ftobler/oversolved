// Polylines as a `<lineSegments>` buffer. Consecutive-pair segments, not a line
// strip: `<lineSegments>` stays type-safe against the SVG `line` element
// react-three-fiber's own `<line>` intrinsic collides with, and several
// separate polylines fit one draw.

import * as THREE from 'three'
import type { Vec3 } from '@/utils/transform3d'

export function polylineGeometry(polylines: readonly (readonly Vec3[])[]): THREE.BufferGeometry {
  const coords: number[] = []
  for (const points of polylines) {
    for (let i = 0; i + 1 < points.length; i++) coords.push(...points[i], ...points[i + 1])
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(coords), 3))
  return geometry
}
