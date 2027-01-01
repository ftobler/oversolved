import type { Tool, ToolContext, ToolHandlers } from '@/registry/toolRegistry'
import type { Point, SketchFeature } from '@/types/cad'
import type { DragState, DragPendingState } from '@/stores/sketchEditorStore'
import { getSketchCallback } from '@/stores/sketchEditorStore'
import type { DragMember } from '@/types/drag'
import { shouldActivateDrag, computeDragMutations } from '@/utils/geometry/dragLogic'
import type { RecordedProjection } from '@/tools/operandProjection'
import { randomId } from '@/utils/yamlMutations'
import { groupDragMembers } from '@/utils/geometry/groupDragMembers'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'
import { heldEntityIds } from '@/kernel/features/projectionMembers'
import { getLastDragSolve } from '@/utils/geometry/dragSolveRegistry'
import type { SnapTarget } from '@/utils/geometry/snapDetection'
import { toolModeHandlers } from '@/tools/toolMode'

export interface DragToolContext extends ToolContext {
  drag: { type: 'vertex' | 'edge'; vertexId: string; featureId: string; entityId: string; vertexKey: string; startWorld: Point; currentWorld: Point; startClient: [number, number]; group?: DragMember[]; pointMembers?: DragMember[]; pointGroupMembers?: DragMember[] } | null
  dragPending: { type: 'vertex' | 'edge'; vertexId: string; featureId: string; entityId: string; vertexKey: string; startWorld: Point; group?: DragMember[]; pointMembers?: DragMember[]; pointGroupMembers?: DragMember[] } | null
  dragSnap: SnapTarget | null
  setDrag: (drag: DragToolContext['drag'], committed?: boolean) => void
  setDragPending: (pending: DragToolContext['dragPending']) => void
  setDragSnap: (snap: SnapTarget | null) => void
  startClient: [number, number] | null
  // The sketch's recorded projections, so a body snap reuses a projection this
  // sketch already holds instead of stacking a duplicate.
  projectedSources?: readonly RecordedProjection[] | null
}

/**
 * The store fields a drag context is assembled from. The sketch editor's state
 * is structurally assignable, so this module needs no store import.
 */
export interface DragContextSource {
  normalSelection: Set<string>
  hoveredSelectionId: string | null
  isPointerDown: boolean
  activeFeatureId: string | null
  hoveredVertexId: string | null
  hoveredVertexPosition: [number, number] | null
  hoveredSnapKind: string | null
  drag: DragState | null
  dragPending: DragPendingState | null
  dragSnap: SnapTarget | null
  dragStartClient: [number, number] | null
}

export interface DragContextHandlers {
  onMutation: ToolContext['onMutation']
  onMutationBatch?: ToolContext['onMutationBatch']
  projectedSources?: readonly RecordedProjection[] | null
  setDrag: DragToolContext['setDrag']
  setDragPending: DragToolContext['setDragPending']
  setDragSnap: DragToolContext['setDragSnap']
}

/**
 * The fields a caller overrides. The activation and commit frames override the
 * hover with their own grab facts; the pointer-down id dispatch overrides the
 * store reads it has just written, which the snapshot it passes predates.
 */
export interface DragContextOverrides {
  hoveredSelectionId?: string | null
  isPointerDown?: boolean
  hoveredVertexId?: string | null
  hoveredVertexPosition?: [number, number] | null
  drag?: DragToolContext['drag']
  dragPending?: DragToolContext['dragPending']
  startClient?: [number, number] | null
}

/** DragTool only ever sees a sketch vertex/edge drag: a dimension label or a
 *  feature handle is another owner's gesture. Narrowing here rather than at each
 *  call site keeps the tool's context type honest. */
function asToolDrag(drag: DragState | null): DragToolContext['drag'] {
  return drag && (drag.type === 'vertex' || drag.type === 'edge') ? drag : null
}

function asToolPending(pending: DragPendingState | null): DragToolContext['dragPending'] {
  return pending && (pending.type === 'vertex' || pending.type === 'edge') ? pending : null
}

/**
 * Build the context handed to DragTool's handlers. Every producer goes through
 * this one builder -- the activation frame, the commit frame and the id-buffer
 * pointer-down dispatch: they used to spell the same literal out separately and
 * could drift on any field ToolContext grows.
 */
export function buildDragToolContext(
  source: DragContextSource,
  handlers: DragContextHandlers,
  overrides: DragContextOverrides = {},
): DragToolContext {
  return {
    normalSelection: source.normalSelection,
    hoveredSelectionId: overrides.hoveredSelectionId !== undefined
      ? overrides.hoveredSelectionId
      : source.hoveredSelectionId,
    isPointerDown: overrides.isPointerDown !== undefined ? overrides.isPointerDown : source.isPointerDown,
    activeFeatureId: source.activeFeatureId,
    hoveredVertexId: overrides.hoveredVertexId !== undefined ? overrides.hoveredVertexId : source.hoveredVertexId,
    hoveredVertexPosition: overrides.hoveredVertexPosition !== undefined
      ? overrides.hoveredVertexPosition
      : source.hoveredVertexPosition,
    hoveredSnapKind: source.hoveredSnapKind,
    onMutation: handlers.onMutation,
    ...(handlers.onMutationBatch !== undefined && { onMutationBatch: handlers.onMutationBatch }),
    ...(handlers.projectedSources !== undefined && { projectedSources: handlers.projectedSources }),
    drag: overrides.drag !== undefined ? overrides.drag : asToolDrag(source.drag),
    dragPending: overrides.dragPending !== undefined ? overrides.dragPending : asToolPending(source.dragPending),
    dragSnap: source.dragSnap,
    setDrag: handlers.setDrag,
    setDragPending: handlers.setDragPending,
    setDragSnap: handlers.setDragSnap,
    startClient: overrides.startClient !== undefined ? overrides.startClient : source.dragStartClient,
    // Store-owned mode stack: the drag context never pushes or pops.
    pushMode: () => {},
    popMode: () => {},
  }
}

export interface DragTool extends Tool {
  readonly category: 'drag'
  readonly dragModes: ('vertex' | 'edge' | 'dim_label')[]
}

export function createDragTool(): DragTool {
  const handlers: ToolHandlers<DragToolContext> = {
    onPointerDown: (_e, worldPt, context) => {
      const hoveredId = context.hoveredVertexId
      if (!hoveredId || !context.activeFeatureId) return null

      if (hoveredId.startsWith('vertex:')) {
        const parts = hoveredId.split(':')
        const featureId = parts[1]
        const entityId = parts.slice(2, -1).join(':')
        const vertexKey = parts[parts.length - 1]
        const sketch = getSketchCallback('getSketch')?.(featureId)
        const pointGroups = sketch ? sketchPointGroups(featureId, sketch) : undefined
        const group = groupDragMembers(context.normalSelection, featureId, {
          type: 'vertex', entityId, vertexKey,
        }, pointGroups)
        const pointGroup = pointGroups?.groupOf(hoveredId)
        let pointMembers: DragMember[] | undefined
        let pointGroupMembers: DragMember[] | undefined
        if (pointGroup) {
          const feature = getSketchCallback('getDoc')?.()?.features?.find(f => f.id === featureId)
          const held = feature ? heldEntityIds(feature as SketchFeature) : undefined
          const realMembers = pointGroup.members.filter(m => !m.inferred)
          const full = realMembers.map(m => ({ entityId: m.entityId, vertexKey: m.vertexKey }))
          const writable = realMembers
            .filter(m => !held?.has(m.entityId))
            .map(m => ({ entityId: m.entityId, vertexKey: m.vertexKey }))
          if (full.length > 0) pointGroupMembers = full
          // A single all-held point keeps the historical single-vertex gesture;
          // a group with free members hands only those to the commit while the
          // full group rides along for skips and the drag preview.
          if (writable.length > 0 || realMembers.length > 1) pointMembers = writable
        }
        const pending: DragToolContext['dragPending'] = {
          type: 'vertex',
          vertexId: hoveredId,
          featureId,
          entityId,
          vertexKey,
          startWorld: worldPt,
          ...(group ? { group } : {}),
          ...(pointMembers ? { pointMembers } : {}),
          ...(pointGroupMembers ? { pointGroupMembers } : {}),
        }
        context.setDragPending(pending)
      } else if (hoveredId.startsWith('entity:')) {
        const parts = hoveredId.split(':')
        const featureId = parts[1]
        const entityId = parts.slice(2).join(':')
        const group = groupDragMembers(context.normalSelection, featureId, {
          type: 'edge', entityId, vertexKey: '',
        })
        const pending: DragToolContext['dragPending'] = {
          type: 'edge',
          vertexId: hoveredId,
          featureId,
          entityId,
          vertexKey: '',
          startWorld: [0, 0],
          ...(group ? { group } : {}),
        }
        context.setDragPending(pending)
      }
      return null
    },

    onPointerMove: (_e, worldPt, _drag, context) => {
      const pending = context.dragPending
      if (!pending) return

      if (!context.drag && context.startClient) {
        if (!shouldActivateDrag(context.startClient, [_e.clientX, _e.clientY])) return

        // For edge drags: resolve startWorld at activation time. The cursor was
        // over the entity when pointerdown fired, so worldPt (the cursor position
        // at activation) is a reasonable reference point for computing deltas.
        // A group drag translates from the same point even when it was pressed
        // on a vertex, so its first frame does not jump by the press-to-threshold
        // distance.
        const resolvedStartWorld = pending.type === 'edge' || pending.group ? worldPt : pending.startWorld

        // A gesture starts uncommitted: only pointer-up knows whether a
        // mutation (and so a solve) will actually come out of it. The verdict
        // rides on the same write as the drag so a render can never see the two
        // disagree (see setDrag in stores/editorState).
        context.setDrag({
          type: pending.type,
          vertexId: pending.vertexId,
          featureId: pending.featureId,
          entityId: pending.entityId,
          vertexKey: pending.vertexKey,
          startWorld: resolvedStartWorld,
          currentWorld: worldPt,
          startClient: context.startClient,
          ...(pending.group ? { group: pending.group } : {}),
          ...(pending.pointMembers ? { pointMembers: pending.pointMembers } : {}),
          ...(pending.pointGroupMembers ? { pointGroupMembers: pending.pointGroupMembers } : {}),
        }, false)
      }
      // No live-drag update here: the caller passes drag: null while activating,
      // and once a drag is live the view owns per-move updates itself. A branch
      // updating context.drag would be unreachable in production.
    },

    onPointerUp: (_e, _worldPt, _drag, context) => {
      const pending = context.dragPending
      if (!pending) return

      context.setDragPending(null)

      if (!context.drag || !context.startClient) return

      const endClient: [number, number] = [_e.clientX, _e.clientY]
      // The last WASM drag-frame solve rides along so the commit hard solve
      // seeds from the on-screen state (no basin jump on release). Read here,
      // synchronously in the pointer-up handler -- the rAF loop's cleanup
      // clears the registry only after the store update re-renders.
      const mutations = computeDragMutations(
        endClient, context.drag, context.dragSnap ?? null, getLastDragSolve(),
        {
          recorded: context.projectedSources ?? undefined,
          newEntityId: () => randomId(12),
        },
      )
      // A locked circle (fully constrained) or a radius drag with no solved
      // radius emits nothing: there is no mutation and no re-solve, so the
      // viewport must not freeze this preview waiting for a solve that will
      // never arrive. Report the outcome on the SAME write that clears the
      // drag: the held-preview tracker must see both together, because a render
      // in between would read the old verdict with the cleared drag.
      if (mutations.length > 1 && context.onMutationBatch) {
        context.onMutationBatch(mutations)
      } else {
        for (const mutation of mutations) context.onMutation?.(mutation)
      }
      const committed = mutations.length > 0 && (context.onMutation != null || context.onMutationBatch != null)
      context.setDrag(null, committed)
      context.setDragSnap(null)
    },
  }

  return {
    id: 'drag',
    label: 'Drag',
    category: 'drag' as const,
    dragModes: ['vertex', 'edge', 'dim_label'],

    ...toolModeHandlers('drag'),

    handlers,
  }
}
