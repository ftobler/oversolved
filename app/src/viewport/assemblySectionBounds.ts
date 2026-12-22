// The drawn assembly's extent, for the section's guide rectangle.
import type { Mesh3D } from '@/types/cad'
import type { AssemblyPartGroup } from '@/utils/assemblyRender'
import {
  computeVertexBounds, unionVertexBounds, type VertexBounds,
} from '@/utils/geometry/vertexBounds'
import { rotateVector, type Vec3 } from '@/utils/transform3d'

// A drag rebuilds the groups every tick but not the meshes, so each body is
// walked once and only its box corners move after that.
const bakedBounds = new WeakMap<Mesh3D, VertexBounds | null>()

function boundsOf(mesh: Mesh3D): VertexBounds | null {
  const known = bakedBounds.get(mesh)
  if (known !== undefined) return known
  const bounds = mesh.vertices ? computeVertexBounds(mesh.vertices) : null
  bakedBounds.set(mesh, bounds)
  return bounds
}

/**
 * The union of the drawn bodies' boxes at the pose their group is drawn in. A
 * hidden body is skipped while another is in view, the part editor's rule. Null
 * when nothing has a mesh yet.
 */
export function assemblySectionBounds(
  groups: ReadonlyArray<Pick<AssemblyPartGroup, 'position' | 'quaternion' | 'items'>>,
): VertexBounds | null {
  const anyVisible = groups.some(group => group.items.some(item => item.visible))
  let union: VertexBounds | null = null
  for (const group of groups) {
    for (const item of group.items) {
      if (anyVisible && !item.visible) continue
      const box = boundsOf(item.mesh)
      if (!box) continue
      const corners: Vec3[] = []
      for (let i = 0; i < 8; i++) {
        const turned = rotateVector(group.quaternion, [
          i & 1 ? box.max[0] : box.min[0],
          i & 2 ? box.max[1] : box.min[1],
          i & 4 ? box.max[2] : box.min[2],
        ])
        corners.push([
          turned[0] + group.position[0],
          turned[1] + group.position[1],
          turned[2] + group.position[2],
        ])
      }
      union = unionVertexBounds(union, computeVertexBounds(corners))
    }
  }
  return union
}
