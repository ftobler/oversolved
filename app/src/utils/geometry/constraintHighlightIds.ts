import type { Sketch } from '@/types/cad'
import { findEntitiesAtPoint } from '@/utils/geometry/drawGeometry'

/** The render fields the hover rule reads. Both a symbol tile's and a
 *  dimension's render block fit it. */
export interface HighlightRender {
  kind?: string
  at?: [number, number]
  point?: string
  entities?: string[]
  points?: string[]
}

/** The ids hovering a constraint lights, as `hoveredConstraintEntityIds` holds
 *  them: an entity id lights its whole entity, `entity:vertexKey` lights only
 *  that vertex dot. The one rule for the tile and the dimension label, so the
 *  two hover paths of the same constraint cannot answer differently.
 *
 *  - a vertex-targeted render (`fixed` on an endpoint) lights that vertex;
 *  - a render naming its operands lights every one of them;
 *  - otherwise the entities sharing the anchor point, when there is one;
 *  - last resort the owning entity `eid`. */
export function constraintHighlightIds(render: HighlightRender, sketch: Sketch, eid: string): string[] {
  if (render.point != null) return [`${eid}:${render.point}`]
  if (render.points?.length || render.entities?.length) {
    return [...(render.entities ?? []), ...(render.points ?? [])]
  }
  const atEntities = render.at ? findEntitiesAtPoint(sketch, render.at) : []
  return atEntities.length > 0 ? atEntities : [eid]
}
