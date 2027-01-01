// The checkerball sites the part viewport offers while an instance pattern's
// Points or Reference field is the active pick. A body contributes its point
// sites (vertex origins, straight-edge midpoints, circular edge centres,
// cylinder/cone free-end axial points, flat faces with one outline point); the
// origin is always offered as its own site. Each site carries the stored pick
// ref and the point that ref resolves to, so clicking an orb can toggle that
// ref through the normal pick arrival path.
//
// Visibility and pick-layer rules follow the parts the viewport actually makes
// pickable: a hidden body offers nothing, a face site needs faces shown, and an
// edge site needs edges shown, matching Part3D's ID-buffer registration.

import type { PartRenderItem } from '@/utils/partRender'
import type { PartResult } from '@/types/cad'
import { partPointSites } from '@/kernel/features/shared/partPointSites'
import { deriveAnchorFrame } from '@/utils/anchorGizmos'
import type { Vec3 } from '@/utils/transform3d'

export interface InstancePatternSite {
  key: string
  ref: string
  point: Vec3
  axes: [Vec3, Vec3, Vec3]
  kind: 'vertex' | 'edge' | 'face' | 'origin'
}

function partResultOf(item: PartRenderItem): PartResult {
  return {
    id: item.partId,
    created_by: item.featureId,
    modified_by: [],
    mesh: item.mesh,
    edges: item.edges,
    edge_queries: item.edgeQueries,
    vertices: item.vertices,
    vertex_queries: item.vertexQueries,
    hidden_edges: item.hiddenEdges,
    hidden_vertices: item.hiddenVertices,
  }
}

const WORLD_AXES: [Vec3, Vec3, Vec3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

/** The sites for the bodies in the current pick layer plus the origin. */
export function instancePatternSites(
  items: readonly PartRenderItem[],
  options: { showFaces: boolean; showEdges: boolean },
): InstancePatternSite[] {
  const out: InstancePatternSite[] = []
  for (const item of items) {
    if (!item.visible) continue
    const part = partResultOf(item)
    for (const site of partPointSites(part)) {
      if (site.kind === 'face' && !options.showFaces) continue
      if (site.kind === 'edge' && !options.showEdges) continue
      out.push({
        key: `${item.partId}:${site.ref}`,
        ref: site.ref,
        point: site.point,
        axes: site.normal === null ? WORLD_AXES : deriveAnchorFrame(site.normal),
        kind: site.kind,
      })
    }
  }
  out.push({
    key: '@builtin_origin',
    ref: '@builtin_origin',
    point: [0, 0, 0],
    axes: WORLD_AXES,
    kind: 'origin',
  })
  return out
}
