// The shared reference point patterns use as the origin of their drag arrows.
// It is the bounding-box centre of the solids the pattern copies, in their
// source position before any instance transform. It never enters geometry or a
// solve: it only rides the handle descriptor as a grab point.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import { shapeBndBox, type Vec3 } from '../occ/primitives'

/** Union bounding-box centre of the source subject solids, or null when none
 *  resolved (the feature is already red and gets no arrow). */
export function subjectReferenceCentre(
  oc: OccModule,
  scope: DisposeScope,
  shapes: readonly OccShape[],
): Vec3 | null {
  // A unit test may drive the pattern with a null OCC double; no real shape
  // exists there to measure, so the arrow is simply absent.
  if (!oc || shapes.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const shape of shapes) {
    const box = shapeBndBox(oc, scope, shape)
    minX = Math.min(minX, box.min[0])
    minY = Math.min(minY, box.min[1])
    minZ = Math.min(minZ, box.min[2])
    maxX = Math.max(maxX, box.max[0])
    maxY = Math.max(maxY, box.max[1])
    maxZ = Math.max(maxZ, box.max[2])
  }
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) return null
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
}
