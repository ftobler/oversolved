import * as THREE from 'three'

// Three-object helpers for the sketch scene. The pure sampling and bounds math
// stays in utils/geometry/sketchHelpers; only what needs a THREE.Camera or
// THREE.Shape lives here, on the UI side of the boundary.

// Lives with the picking core's other pixel sizes, because the ID layers scale
// their screen-sized parts by it and may not import from the UI tree.
export { p2w } from '@/picking/screenSpaceScale'

// Pre-built unit arrow shape: tip at origin, pointing +X, base at x=-1
export const ARROW_SHAPE = (() => {
  const s = new THREE.Shape()
  s.moveTo(0, 0)
  s.lineTo(-1, 0.4)
  s.lineTo(-1, -0.4)
  s.closePath()
  return s
})()
