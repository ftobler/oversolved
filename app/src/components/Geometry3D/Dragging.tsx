import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useThree } from '@react-three/fiber'
import type { Sketch } from '@/types/cad'
import { useSketchEditorStore, getSketchCallback } from '@/stores/sketchEditorStore'
import { toolRegistry } from '@/registry/toolRegistry'
import { Dot } from '@/components/Geometry3D/VertexDots'
import { p2w } from '@/components/Geometry3D/sketchSceneHelpers'
import { COLOR_SNAP } from '@/components/Geometry3D/constants'
import { sanitizePointerEvent } from '@/components/Geometry3D/pointerAbstractionAdapters'
import { computeDragMove, shouldActivateDrag, dragSnapSkips, dragIsHeld } from '@/utils/geometry/dragLogic'
import type { PartConstraint, Topology } from '@/types/cad'
import { buildDragToolContext } from '@/tools/DragTool'
import { dimLabelCommitOffset } from '@/utils/geometry/dimLabelDrag'
import { dragSnapCandidates } from '@/utils/geometry/snapDetection'
import { projectCursorToSketchPlane } from '@/components/Geometry3D/dragMathPlane'

// Sketch dragging is the prime consumer of the camera-drag block: the
// drag/dragPending state this component sets and clears is what disables
// the turntable (see deriveOrbitEnabled in orbitEnabled.ts). Camera orbit is
// suppressed while a sketch element is being dragged so the two gestures do not
// fight. Because that block is keyed on this state, any path that sets it must
// also clear it on release; a lost release (e.g. a load race that unmounts this
// DragPlane mid-gesture) is recovered by the pointer-up gating in
// deriveOrbitEnabled rather than relying solely on the handlers here.
export function DragPlane({ featureId, sketch, sketchGroupRef, otherSketches, constraints, heldIds, topology }: {
  featureId: string
  sketch?: Sketch
  sketchGroupRef?: React.RefObject<THREE.Group | null>
  otherSketches?: Record<string, Sketch>
  constraints?: PartConstraint[]
  /** Entities the document holds still (projected or fixed). A release that
   *  would move only these commits nothing. */
  heldIds?: ReadonlySet<string>
  topology?: Topology
}) {
  const drag = useSketchEditorStore(s => s.drag)
  const dragPending = useSketchEditorStore(s => s.dragPending)
  const setDrag = useSketchEditorStore(s => s.setDrag)
  const setDragPending = useSketchEditorStore(s => s.setDragPending)
  const setDragStartClient = useSketchEditorStore(s => s.setDragStartClient)
  const setDragSnap = useSketchEditorStore(s => s.setDragSnap)
  const setAlignmentSnap = useSketchEditorStore(s => s.setAlignmentSnap)
  const onMutation = getSketchCallback('onMutation')
  const { camera, gl } = useThree()

  const resolvedGroupRef: React.RefObject<THREE.Object3D | null> = sketchGroupRef ?? { current: null }

  // Window-level pointermove: bypasses R3F event bubbling so scene geometry (Part3D, Surfaces)
  // can never block drag events. The handler ref is updated every render so the closure always
  // captures fresh props/derived values without listing them as useEffect dependencies.
  const handleMoveRef = useRef<((e: PointerEvent) => void) | null>(null)

  // The snap set only changes with the sketch data, its constraints, the
  // topology or the other sketches. Building it inside the move handler walked
  // every vertex and body edge in the scene on every pointer move, the drag
  // loop's largest per-frame garbage. During a drag the parent hands DragPlane
  // the live preview sketch, which is a new object once per solve frame, so the
  // set is rebuilt per solve frame rather than per pointer move.
  const snapCandidates = useMemo(
    () => dragSnapCandidates(sketch, featureId, constraints, topology, otherSketches),
    [sketch, featureId, constraints, topology, otherSketches],
  )

  const moveImpl = (e: PointerEvent) => {
    const group = resolvedGroupRef.current
    if (!group) return

    // Read from store imperatively to see the latest drag state, including any update
    // that setDrag() makes mid-handler (lazy drag initiation below).
    const { drag, dragPending, dragStartClient, isPointerDown } = useSketchEditorStore.getState()
    if (!drag && !dragPending) return
    // Feature editing handles are 3D-axis drags owned by the FeatureHandles
    // component, never by a sketch DragPlane.
    if (drag?.type === 'feature_handle' || (!drag && dragPending?.type === 'feature_handle')) return
    // Only the DragPlane whose featureId matches the active drag processes this event.
    if (drag && drag.featureId !== featureId) return
    if (!drag && dragPending && dragPending.featureId !== featureId) return

    // Live canvas bounds: not cached so sidebar resizes are reflected immediately.
    const rect = gl.domElement.getBoundingClientRect()
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1
    const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1

    // Math-plane projection -- no scene mesh involved, so no other geometry
    // can block the raycast. Replaces the former DragPlane mesh at z=-0.001
    // (#266 audit).
    const worldPt = projectCursorToSketchPlane(camera, group, { x: ndcX, y: ndcY })
    if (!worldPt) return
    const sanitized = sanitizePointerEvent({ point: worldPt, clientX: e.clientX, clientY: e.clientY }, resolvedGroupRef)
    if (!sanitized) return
    const localPoint = sanitized.localPoint

    // Lazy drag initiation: activate when movement exceeds the click threshold.
    // Dim_label drags handled inline; vertex/edge drags delegate to DragTool
    // so it can resolve startWorld for edge drags.
    if (!drag && dragPending && dragStartClient && isPointerDown) {
      if (shouldActivateDrag(dragStartClient, [e.clientX, e.clientY])) {
        if (dragPending.type === 'dim_label') {
          setDrag({
            type: 'dim_label',
            constraintId: dragPending.constraintId,
            featureId: dragPending.featureId,
            anchorWorld: dragPending.anchorWorld,
            startWorld: dragPending.startWorld,
            currentWorld: dragPending.startWorld,
          })
        } else if (dragPending.type !== 'feature_handle') {
          const dragTool = toolRegistry.get('drag')
          if (dragTool) {
            const state = useSketchEditorStore.getState()
            const ctx = buildDragToolContext(
              state,
              { onMutation: getSketchCallback('onMutation'), setDrag, setDragPending, setDragSnap },
              {
                hoveredVertexId: dragPending.vertexId,
                // A pending vertex drag carries no hovered position. startWorld
                // is the per-drag-type placeholder (the document origin for
                // vertex drags), not a real hover; for edge drags it is the
                // cursor at activation instead.
                hoveredVertexPosition: [dragPending.startWorld[0], dragPending.startWorld[1]],
                drag: null,
              },
            )
            // Pass localPoint (math-plane projected cursor) as worldPt so DragTool
            // can resolve startWorld for edge drags from the actual cursor position.
            dragTool.handlers.onPointerMove?.(e, localPoint, null, ctx)
          }
        }
      }
    }

    // Re-read after the potential setDrag() call above.
    const currentDrag = useSketchEditorStore.getState().drag
    if (!currentDrag || currentDrag.type === 'feature_handle') return

    // All drag types use raw localPoint for smooth movement. Snap and alignment
    // are computed separately without modifying the drag position, so the core
    // drag path is identical for vertex and edge drags (fixes #274 jitter bug
    // where computeDragMove's snap threshold oscillation caused vertex jumps).
    if (currentDrag.type === 'vertex' && sketch) {
      const pixelsPerUnit = p2w(camera)
      const { vertexCandidates, entityCandidates } = snapCandidates
      // The dragged point group's members and owning entities, and any line
      // already holding the dragged point, are all excluded in the pure layer,
      // so the rule is testable without the viewport.
      const skips = dragSnapSkips(constraints ?? [], featureId, currentDrag)

      const result = computeDragMove(
        localPoint, vertexCandidates, entityCandidates, skips,
        currentDrag, pixelsPerUnit,
      )

      setDragSnap(result.snapTarget)
      setAlignmentSnap(null, null)
    }

    // Use raw localPoint for ALL drag types so vertex and edge drags
    // have identical smoothness. Snap/alignment are read-only feedback
    // and no longer affect the drag position.
    setDrag({ ...currentDrag, currentWorld: localPoint })
  }

  useEffect(() => { handleMoveRef.current = moveImpl })

  // Subscribe only while a drag/pending drag exists. Keyed on the boolean, not
  // on the drag object: the move handler rewrites that object every pointermove
  // frame, which would otherwise tear down and re-add both listeners per frame.
  const dragActive = drag !== null || dragPending !== null
  useEffect(() => {
    if (!dragActive) return
    const handler = (e: PointerEvent) => handleMoveRef.current?.(e)
    window.addEventListener('pointermove', handler)
    return () => window.removeEventListener('pointermove', handler)
  }, [dragActive])

  // Window-level pointerup commit. Fires for any pointer release while a
  // drag/dragPending exists for this featureId; the body filters by
  // featureId so unrelated DragPlane instances stay no-ops. Replaces the
  // former mesh-level R3F onPointerUp (#266 audit), which is no longer
  // needed now that no mesh exists.
  const handleUpRef = useRef<((e: PointerEvent) => void) | null>(null)
  const upImpl = (e: PointerEvent) => {
    useSketchEditorStore.getState().setIsPointerDown(false)

    const { drag: currentDrag, dragPending } = useSketchEditorStore.getState()

    if (!currentDrag && dragPending && dragPending.featureId === featureId) {
      setDragPending(null)
      setDragStartClient(null)
      return
    }

    if (!currentDrag || currentDrag.featureId !== featureId) {
      // Either no drag for us, or another sketch's DragPlane owns it.
      return
    }
    // Feature-handle drags are owned end-to-end by the FeatureHandles
    // component (their featureId is a brep feature, never a sketch's).
    if (currentDrag.type === 'feature_handle') return

    if (currentDrag.type === 'dim_label') {
      if (onMutation) {
        const offset = dimLabelCommitOffset(currentDrag.currentWorld, currentDrag.anchorWorld)
        if (offset) {
          onMutation({ type: 'set_constraint_pos', featureId: currentDrag.featureId, constraintId: currentDrag.constraintId, pos: offset })
        }
      }
      // A label drag's preview is the solved sketch itself, so it never leaves a
      // hold (and never needs one); end it uncommitted for the hold gate.
      setDrag(null, false); setDragSnap(null); setDragStartClient(null)
      return
    }

    // The preview (fallback or WASM) never moved a held entity, so releasing must
    // not record a translate the user did not see: a single drag on a held
    // entity, or a group whose every member is held, ends uncommitted with no
    // undo entry. A mixed group still commits its free members.
    if (heldIds && dragIsHeld(currentDrag, heldIds)) {
      setDrag(null, false); setDragSnap(null); setDragStartClient(null)
      return
    }

    const dragTool = toolRegistry.get('drag')
    if (!dragTool) {
      // No tool means no mutation was dispatched, so the gesture ends
      // uncommitted and leaves no held preview.
      setDrag(null, false); setDragSnap(null); setDragStartClient(null)
      return
    }
    const state = useSketchEditorStore.getState()
    const context = buildDragToolContext(
      state,
      {
        onMutation,
        onMutationBatch: getSketchCallback('onMutationBatch'),
        projectedSources: state.activeFeatureId === null
          ? null
          : getSketchCallback('getProjectedSources')?.(state.activeFeatureId) ?? null,
        setDrag,
        setDragPending,
        setDragSnap,
      },
    )
    dragTool.handlers.onPointerUp?.(e, currentDrag.currentWorld, null, context)
    // DragTool clears drag/dragPending/dragSnap; clear the start client here so
    // the store is fully idle after a commit (the safety net skips this path).
    setDragStartClient(null)
  }

  useEffect(() => { handleUpRef.current = upImpl })

  useEffect(() => {
    if (!dragActive) return
    const handler = (e: PointerEvent) => handleUpRef.current?.(e)
    window.addEventListener('pointerup', handler)
    return () => window.removeEventListener('pointerup', handler)
  }, [dragActive])

  // Math-plane drag (#266): no scene-graph mesh required. The window-level
  // pointer listeners above own all move/up handling.
  return null
}

/** Visual indicator shown at the snap target position while dragging. */
export function DragSnapIndicator() {
  const dragSnap = useSketchEditorStore(s => s.dragSnap)
  if (!dragSnap) return null
  const [x, y] = dragSnap.position
  return (
    <Dot x={x} y={y} px={6} color={COLOR_SNAP} billboard />
  )
}
