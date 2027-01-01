// The drag shapes shared by the geometry leaves and the editor stores. They
// live beside the rest of the model types so the pure drag math does not have
// to reach into a UI store for a shape it only reads.
import type { GizmoAxisName } from '@/utils/gizmoPickGeometry'

/** One moved element of a group drag: the whole entity (`vertexKey: 'edge'`)
 *  or a single point of it. The member list is built once at pointer-down from
 *  the selection and never changes mid-gesture. */
export interface DragMember {
  entityId: string
  vertexKey: string  // a vertex key, or 'edge' for the whole entity
}

/** Dragging a geometry vertex or whole edge. `group` is absent for a single
 *  drag; when present (length > 1) every member follows the cursor delta and
 *  the release is one `move_sketch_group` mutation. */
export interface VertexOrEdgeDrag {
  type: 'vertex' | 'edge'
  vertexId: string  // full composite ID (entity ID for edge drags)
  featureId: string
  entityId: string
  vertexKey: string  // "start" | "end" | "center" | "xy" | "edge"
  startWorld: [number, number]
  currentWorld: [number, number]
  startClient: [number, number]  // screen coordinates at pointer-down (for click-vs-drag distinction)
  group?: DragMember[]
  /** Every writable member of the pressed point's coordinate point group (the
   *  anchor included when writable). This is a vertex gesture with a member
   *  list, distinct from `group`'s multi-selection translation. */
  pointMembers?: DragMember[]
  /** Every real member of the pressed point's coordinate group, including
   *  held/projected members omitted from `pointMembers`. Used for snap skips
   *  and the drag preview so the solver still sees held members in the group. */
  pointGroupMembers?: DragMember[]
}

/**
 * The triad gesture in progress, published for the renderer. The gesture itself
 * lives in a closure inside the pointer adapter, which React cannot see, so the
 * triad learns which handle is grabbed (and, for a ring, how far it has swung)
 * from here. `axis` is the part-local axis name, not a world vector, so the
 * renderer matches it against GIZMO_AXES without inverse-rotating anything.
 */
export type GizmoDragState =
  | { kind: 'axis'; axis: GizmoAxisName }
  | { kind: 'plane'; axis: GizmoAxisName }
  /**
   * `swing` is the SNAPPED angle the part receives, which is what the dial draws.
   * `snapped` is this frame's outcome; `snapArmed` records whether snapping
   * could happen at all, which the cursor's distance from the ring decides. The
   * snap law feeds `snapArmed` back as hysteresis; the dial itself no longer
   * changes its ticks with it.
   */
  | {
      kind: 'ring'
      axis: GizmoAxisName
      datum: number
      swing: number
      snapped: boolean
      snapArmed: boolean
    }
