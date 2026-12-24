import { useState, useCallback, useEffect, useRef } from 'react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { openDimensionEditor } from '@/stores/dimensionEditor'
import type { Quantity } from '@/utils/fieldUnit'
import { COLOR_CONSTRAINT, COLOR_CONSTRAINT_DIM, COLOR_CONSTRAINT_DRIVEN } from '@/utils/geometry/sketchHelpers'
import { COLOR_ERROR_DEEP, COLOR_CONSTRAINT_AT_EXTREME, LABEL_Z_OFFSET } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { useDimensionLabelIdRegistration } from '@/picking/useDimensionLabelIdRegistration'
import { getToolPickConfig } from '@/registry/toolPickConfig'
import { useDimDispatchRegistration } from './useDimDispatchRegistration'
import type { PlaneTransform } from '@/types/cad'
import { getSketchCallback, isRefusedResult } from '@/stores/sketchEditorCallbacks'
import { CANNOT_APPLY_TITLE } from '@/utils/core/applyTitles'
import { overconstrainReason, DRIVEN_LOCK_HINT } from '@/utils/core/constraintRefusals'

function useClickAfterDragSuppression() {
  const moved = useRef(false)
  const markMoved = useCallback(() => { moved.current = true }, [])
  const consumeClick = useCallback((): boolean => {
    if (moved.current) { moved.current = false; return true }
    return false
  }, [])
  const reset = useCallback(() => { moved.current = false }, [])
  return { markMoved, consumeClick, reset }
}

/** Optional interactive context for dimension components.
 *  When provided, hover highlights entities, click opens an edit prompt,
 *  and pointer-down initiates a drag to reposition the label. */
export interface DimInteraction {
  featureId: string
  /** The pick and drag owner, one entity. Hover does not read it while
   *  `highlightIds` names the operands. */
  entityId: string
  /** Every id hovering the label lights, from the rule the constraint tiles
   *  use (`constraintHighlightIds`): each operand entity and each point operand
   *  as `entity:vertexKey`. Absent or empty falls back to `entityId`. */
  highlightIds?: readonly string[]
  constraintId: string
  promptLabel: string
  /** The solve flagged this constraint redundant: its label drops to the
   *  dimmed amber (a measurement, not a driver). A row authored with `hold` is
   *  never passed here: it is a driver even when the rank walk finds it local. */
  redundant?: boolean
  /** The solve blamed this constraint for an unsatisfied sketch's miss: its
   *  label takes the deeper error red, on top of the all-red sketch. */
  culprit?: boolean
  /** The solve found this constraint only repeats an arc's radius: its value is
   *  the solved radius, so it cannot hold the angle. The label takes the
   *  at-extreme blue and `atExtremeTitle` is the sentence to show on hover. */
  atExtreme?: boolean
  atExtremeTitle?: string
  /** The authored row is a reference measurement, not a driver. Its label reads
   *  in parentheses and neutral grey, and its edit dialog opens with the toggle
   *  already on. */
  driven?: boolean
  /** The dimension's optional expression name, shown on the label and edited
   *  in the value dialog's Name box. */
  name?: string
}

export function useDimInteraction(
  cid: string,
  value: number,
  interaction: DimInteraction | undefined,
  validatePositive = true,
  // When provided (directional dims only), the edit dialog shows a "Flip side"
  // button that runs this handler to swap the dimension's orientation sign.
  onFlip?: () => void,
  // The originating constraint kind. It selects the edit dialog's value rule:
  // a zero axis distance or radial gap is a real constraint, while a zero
  // euclidean point_distance is a coincident and is refused with that hint.
  constraintKind?: string,
  // What the edited value measures, for the dialog's unit. A dimension is a
  // length unless the caller says it is an angle.
  quantity: Quantity = 'length',
) {
  const setHoveredConstraintEntities = useSketchEditorStore(s => s.setHoveredConstraintEntities)
  const drag = useSketchEditorStore(s => s.drag)
  const [hovered, setHovered] = useState(false)

  // Suppress the click that the dispatcher still delivers on pointer-up after
  // a label drag: it would otherwise open the edit dialog the drag was not
  // asking for. When the pointer moves during a dim_label drag we set this
  // flag; the next click clears it and returns early.
  const { markMoved, consumeClick, reset } = useClickAfterDragSuppression()
  useEffect(() => {
    if (drag?.type === 'dim_label' && drag.constraintId === cid) {
      const moved = drag.currentWorld[0] !== drag.startWorld[0]
        || drag.currentWorld[1] !== drag.startWorld[1]
      if (moved) markMoved()
    }
  }, [drag, cid, markMoved])

  const onOver = useCallback((ev: { stopPropagation: () => void }) => {
    ev.stopPropagation()
    setHovered(true)
    if (interaction) {
      const ids = interaction.highlightIds?.length ? interaction.highlightIds : [interaction.entityId]
      setHoveredConstraintEntities(new Set(ids))
    }
  }, [interaction, setHoveredConstraintEntities])
  const onOut = useCallback(() => {
    setHovered(false)
    if (interaction) setHoveredConstraintEntities(new Set())
  }, [interaction, setHoveredConstraintEntities])
  // Single-click toggles this constraint in the selection. The edit dialog is
  // gated behind double-click so a selected dim can be deleted via the Delete
  // key without the modal eating focus. Toggling (not replacing) is what lets a
  // click on the label join a multi-selection already in progress, the same
  // outcome a click on the primitive through the id buffer produces.
  const onClick = useCallback((ev: { stopPropagation: () => void }) => {
    if (consumeClick()) return
    if (!interaction) return
    ev.stopPropagation()
    useSketchEditorStore.getState().toggleNormalSelection(`constraint:${interaction.featureId}:${cid}`)
  }, [interaction, cid, consumeClick])
  const onDoubleClick = useCallback((ev: { stopPropagation: () => void; clientX: number; clientY: number }) => {
    if (consumeClick()) return
    if (!interaction) return
    ev.stopPropagation()
    // The dialog writes live, so its writes need a gesture to land in as one
    // entry, or to rewind on Cancel. Opening it banks a placement (or an
    // earlier label edit) whose prompt is still up as accepted first, so an
    // open transaction never outlives its prompt.
    const store = useSketchEditorStore.getState()
    store.beginValueEditGesture(cid)
    // The same editor a fresh placement opens: the label, the expression input,
    // the kind's value rule and Flip side are one implementation, so the two
    // entry points cannot drift apart.
    const drivenProbe = getSketchCallback('checkConstraintDriven')
    const lockHint = drivenProbe?.(interaction.featureId, cid) === true ? DRIVEN_LOCK_HINT : undefined
    const driven = interaction.driven === true || lockHint !== undefined
    const onMutation = getSketchCallback('onMutation')
    const setDriven = (next: boolean): boolean =>
      !isRefusedResult(onMutation?.({
        type: 'set_constraint_driven', featureId: interaction.featureId, constraintId: cid,
        driven: next,
        // The measured number the label shows is the seed for a driving row.
        ...(Number.isFinite(value) && { value }),
      }))
    const doc = getSketchCallback('getDoc')?.()
    const authored = doc?.features?.find(f => f.id === interaction.featureId)
    const authoredRow = authored?.kind === 'sketch'
      ? authored.constraints?.find(c => c.id === cid)
      : undefined
    const storedValue = authoredRow?.value
    const authoredName = interaction.name ?? authoredRow?.name
    openDimensionEditor({
      featureId: interaction.featureId,
      cid,
      clientPos: [ev.clientX, ev.clientY],
      value,
      storedValue,
      kind: constraintKind,
      label: interaction.promptLabel,
      quantity,
      ...(authoredName !== undefined && { name: authoredName }),
      validatePositive,
      // Flip side closes the prompt, so the sign write commits the gesture
      // with it, as a placement's Flip side does.
      ...(onFlip && {
        onFlip: () => {
          onFlip()
          useSketchEditorStore.getState().commitPlacementGesture()
        },
      }),
      placement: {
        onCommit: () => useSketchEditorStore.getState().commitPlacementGesture(),
        onCancel: () => useSketchEditorStore.getState().cancelPlacementGesture(),
        // The engine joins a re-begin over the rows it already holds, so this
        // only opens a fresh gesture when an outside edit banked the first.
        onBeforeWrite: () => getSketchCallback('beginPlacement')?.({ adopt: [cid] }),
      },
      driven,
      ...(lockHint !== undefined && { drivenLockHint: lockHint }),
      ...(lockHint !== undefined && interaction.driven !== true && { afterConfirm: () => { setDriven(true) } }),
      onDrivenChange: (next) => {
        if (!next && drivenProbe?.(interaction.featureId, cid) === true) {
          getSketchCallback('showMessage')?.({
            title: CANNOT_APPLY_TITLE,
            message: overconstrainReason(constraintKind ?? 'dimension'),
            variant: 'error',
          })
          return false
        }
        return setDriven(next)
      },
    })
  }, [interaction, cid, value, validatePositive, constraintKind, quantity, consumeClick, onFlip])
  // Called at the start of each pointer-down so a fresh drag begins with the flag clear.
  const resetDragMoved = reset

  // While this constraint's label is dragged, both of its pick targets are
  // unregistered: the ID point (useDimensionLabelIdRegistration) and the DOM
  // box (DimensionLabel). Nothing can re-pick the label mid-drag, and the
  // hover/click path cannot mistake the label under the cursor for the thing
  // being dragged.
  const isDragged = drag?.type === 'dim_label' && drag.constraintId === cid

  const selKey = interaction ? `constraint:${interaction.featureId}:${cid}` : null
  const selected = useSketchEditorStore(s => selKey ? s.normalSelection.has(selKey) : false)
  const selectedColor = usePartSelectionColor()

  // Solve verdicts only tint the idle state: selection and hover still own the
  // label while the user is acting on it (they answer "what am I doing", the
  // verdict answers "what did the solve find").
  const color = selected ? selectedColor
    : hovered ? '#ffffff'
    : interaction?.culprit ? COLOR_ERROR_DEEP
    : interaction?.atExtreme ? COLOR_CONSTRAINT_AT_EXTREME
    : interaction?.redundant ? COLOR_CONSTRAINT_DIM
    : interaction?.driven ? COLOR_CONSTRAINT_DRIVEN
    : COLOR_CONSTRAINT
  // The at-extreme sentence is the only hover text the dimension label can
  // carry, so it is passed through here rather than re-derived per component.
  const title = interaction?.atExtreme ? interaction.atExtremeTitle : undefined
  return { hovered, selected, color, driven: interaction?.driven === true, title, onOver, onOut, onClick, onDoubleClick, resetDragMoved, isDragged }
}

/**
 * Pointer-down handler that begins a dim_label drag. Identical wiring across all
 * dimension components; only the anchor (entity-relative origin) and the label
 * start position differ. Scalars are taken individually so the memoization deps
 * match the per-component originals.
 */
export function useDimLabelPointerDown(
  cid: string,
  interaction: DimInteraction | undefined,
  resetDragMoved: () => void,
  anchorX: number, anchorY: number,
  labelX: number, labelY: number,
) {
  const setIsPointerDown = useSketchEditorStore(s => s.setIsPointerDown)
  const setDragStartClient = useSketchEditorStore(s => s.setDragStartClient)
  const setDragPending = useSketchEditorStore(s => s.setDragPending)
  return useCallback((e: { stopPropagation: () => void; clientX: number; clientY: number }) => {
    if (!interaction) return
    e.stopPropagation()
    resetDragMoved()
    setIsPointerDown(true)
    setDragStartClient([e.clientX, e.clientY])
    setDragPending({
      type: 'dim_label',
      constraintId: cid,
      featureId: interaction.featureId,
      anchorWorld: [anchorX, anchorY],
      startWorld: [labelX, labelY],
    })
  }, [interaction, cid, anchorX, anchorY, labelX, labelY, resetDragMoved, setIsPointerDown, setDragStartClient, setDragPending])
}

/**
 * Registers a dimension label's pickable id and its pointer-event dispatch.
 * This pair of calls is identical across every dimension component; only the
 * label position and the dispatch handlers vary. The label text is
 * pointer-events: none; the dispatcher owns hover, click (toggle),
 * double-click and drag for the label, resolving its rendered DOM box first
 * (see picking/dimensionLabelDom) and the ID point as the fallback.
 */
export function useDimLabelRegistration(args: {
  cid: string
  interaction: DimInteraction | undefined
  isDragged: boolean
  labelX: number
  labelY: number
  planeTransform?: PlaneTransform
  onClick: (e: { stopPropagation: () => void }) => void
  onOver: (e: { stopPropagation: () => void }) => void
  onOut: () => void
  onDoubleClick: (e: { stopPropagation: () => void; clientX: number; clientY: number }) => void
  onPointerDown: (e: { stopPropagation: () => void; clientX: number; clientY: number }) => void
}): void {
  // Project can never target the edited sketch, and the label's fallback ID
  // point sits at priority 70 with no depth test: it would hide a body face
  // while resolving to nothing. The DOM dispatch below stays registered; the
  // canvas dispatcher already skips that box when dimensionLabel is not an
  // allowed layer.
  const activeTool = useSketchEditorStore(s => s.activeTool)
  useDimensionLabelIdRegistration({
    constraintId: args.cid,
    position: [args.labelX, args.labelY, LABEL_Z_OFFSET],
    enabled: !!args.interaction && !args.isDragged && getToolPickConfig(activeTool).picksEditedSketch,
    planeTransform: args.planeTransform,
  })
  useDimDispatchRegistration(args.cid, {
    onOver: args.onOver,
    onOut: args.onOut,
    onClick: args.onClick,
    onDoubleClick: args.onDoubleClick,
    onPointerDown: args.onPointerDown,
  })
}

// Returns the active dragged label position for this constraint (if being dragged), else null.
export function useActiveLabelDrag(cid: string): [number, number] | null {
  const drag = useSketchEditorStore(s => s.drag)
  if (drag?.type === 'dim_label' && drag.constraintId === cid) {
    return drag.currentWorld
  }
  return null
}
