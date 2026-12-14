import React, { useEffect, useMemo, useRef, useState } from 'react'
import dragHandleIcon from '@/assets/icons/toolbar-menu.svg'
import removeIcon from '@/assets/icons/dialog-cancel.svg'
import { Icon } from '@/components/shared/Icon'
import '@/components/sketch/PickChip.css'
import type { PartFeature } from '@/types/cad'
import type { PartResult } from '@/types/cad'
import { queryLabel } from '@/utils/query/queryLabel'
import { partPickLabel } from '@/utils/query/partPickLabel'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'

export interface PickChipProps {
  values: string[]
  isPicking: boolean
  onActivate: () => void
  onRemove: (index: number) => void
  // A slot that re-picks or opens a picker rather than holding a removable
  // reference (a drawing's source part, a dimension anchor) hides its X.
  removable?: boolean
  onReorder?: (fromIndex: number, toIndex: number) => void
  emptyText?: string
  features?: PartFeature[]
  partLabels?: Record<string, string>
  parts?: Record<string, PartResult>
  // When set, each value is labelled as a body (part) pick instead of an
  // element pick. Passed by PickFieldWidget from the field's `names` flag.
  labelKind?: 'body'
  // Values the last solve could not match to a current edge (kernel
  // `unresolved_edges`: a stale or deleted pick). Struck through so the user
  // re-picks them.
  unresolvedValues?: ReadonlySet<string>
  // Values whose edge resolved but the modifier did not apply (kernel
  // `failed_edges`, e.g. a radius past what the geometry admits). Marked red.
  failedValues?: ReadonlySet<string>
  // Values that are still valid picks but not part of what is on screen now,
  // such as a bug-report pick made at another rollback position. Dimmed, not
  // struck through: the pick is not stale, just not in view.
  inactiveValues?: ReadonlySet<string>
  // Per-value hover text for consumers whose values need more than the shared
  // fault wording (the bug report says which bar position a pick came from).
  valueTitles?: Record<string, string>
  // A word tagged onto the first chip only. The union's join list uses it for
  // the base, the pick that keeps the body's id and name.
  baseTag?: string
}

export function PickChip({
  values,
  isPicking,
  onActivate,
  onRemove,
  removable = true,
  onReorder,
  emptyText,
  features,
  partLabels,
  parts: bodies,
  labelKind,
  unresolvedValues,
  failedValues,
  inactiveValues,
  valueTitles,
  baseTag,
}: PickChipProps) {
  const syncChipSelection = useSketchEditorStore(s => s.syncChipSelection)
  const clearChipSelection = useSketchEditorStore(s => s.clearChipSelection)
  const isEmpty = values.length === 0
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)

  // Consumers (PlaneSelector, PickFieldWidget) hand us a fresh array identity
  // every render, so keying the memo/effect on `values` re-ran them on every
  // parent render. Key on the value CONTENT instead; the key round-trips back to
  // the list so nothing has to read a ref during render.
  const valuesKey = values.join('\u0000')
  const valuesFromKey = valuesKey === '' ? [] : valuesKey.split('\u0000')

  // Each label is a parse plus a linear feature scan; without this memo the
  // whole chip re-labelled on every keystroke elsewhere in the editor (g2-L4).
  const labels = useMemo(
    () => (features
      ? valuesFromKey.map(v => (labelKind === 'body'
        ? partPickLabel(v, bodies, partLabels, features)
        : queryLabel(v, features, partLabels)))
      : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- valuesKey is the content identity of valuesFromKey
    [valuesKey, features, partLabels, bodies, labelKind],
  )

  // Two effects so a values-only change does not flicker through clear→re-add.
  // Activate/deactivate: cleanup fires only on isPicking flipping false or unmount.
  useEffect(() => {
    if (!isPicking) return
    return () => { clearChipSelection() }
  }, [isPicking, clearChipSelection])

  // Sync when picking starts or values content changes.  chipOwnedSelection is
  // deliberately omitted from deps to avoid an infinite loop: syncChipSelection
  // writes chipOwnedSelection which would re-trigger this effect.
  useEffect(() => {
    if (!isPicking) return
    syncChipSelection(valuesKey === '' ? [] : valuesKey.split('\u0000'))
  }, [isPicking, valuesKey, syncChipSelection])
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null)
  // Chips stack in a column, so the drop side is above/below rather than the
  // left/right of the old wrapping row.
  const [dropSide, setDropSide] = useState<'top' | 'bottom' | null>(null)

  // The chip left behind turns into an empty placeholder one frame after the
  // drag starts: the browser snapshots the chip for its drag image once this
  // handler's turn ends, and hollowing it in the same turn would make the
  // lifted image the empty placeholder too.
  const [ghostIndex, setGhostIndex] = useState<number | null>(null)
  const ghostFrame = useRef<number | null>(null)

  const clearDrag = () => {
    if (ghostFrame.current !== null) cancelAnimationFrame(ghostFrame.current)
    ghostFrame.current = null
    setDraggingIndex(null)
    setGhostIndex(null)
    setDropTargetIndex(null)
    setDropSide(null)
  }

  const handleDragStart = (e: React.DragEvent, index: number) => {
    if (!onReorder) return
    e.dataTransfer.setData('text/plain', String(index))
    e.dataTransfer.effectAllowed = 'move'
    setDraggingIndex(index)
    ghostFrame.current = requestAnimationFrame(() => {
      ghostFrame.current = null
      setGhostIndex(index)
    })
  }

  const handleDragOver = (e: React.DragEvent, index: number) => {
    if (!onReorder || draggingIndex === null) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
    const y = e.clientY - rect.top
    const side = y < rect.height / 2 ? 'top' : 'bottom'
    setDropTargetIndex(index)
    setDropSide(side)
  }

  const handleDrop = (e: React.DragEvent, targetIndex: number) => {
    if (!onReorder) return
    e.preventDefault()
    const sourceIndex = Number(e.dataTransfer.getData('text/plain'))
    if (sourceIndex === targetIndex) {
      clearDrag()
      return
    }
    let insertAt: number
    if (sourceIndex < targetIndex) {
      insertAt = dropSide === 'bottom' ? targetIndex : targetIndex - 1
    } else {
      insertAt = dropSide === 'bottom' ? targetIndex + 1 : targetIndex
    }
    onReorder(sourceIndex, insertAt)
    clearDrag()
  }

  // The list marker names the vertical shell, so hosts that restyle the box and
  // the layout test can tell it from the old wrapping chip row.
  return (
    <div
      className={`feature-pick-chip feature-pick-chip-list ${isEmpty ? 'empty' : ''} ${isPicking ? 'picking' : ''}`}
      onClick={(e) => { e.stopPropagation(); onActivate() }}
    >
      {isEmpty && emptyText ? (
        <span className="feature-pick-chip-empty-text">{emptyText}</span>
      ) : (
        values.map((v, i) => {
          const isDragging = ghostIndex === i
          const isDropTarget = dropTargetIndex === i
          const dropClass = isDropTarget && dropSide ? `drop-target-${dropSide}` : ''
          const unresolved = unresolvedValues?.has(v) ?? false
          const failed = failedValues?.has(v) ?? false
          const inactive = inactiveValues?.has(v) ?? false
          const faultyClass = unresolved ? ' unresolved' : failed ? ' failed' : ''
          // The chip's own label names the remove control, so a field holding
          // several chips has distinct names to select by.
          const label = labels ? labels[i] : v
          return (
            <div
              key={`${v}-${i}`}
              className={`feature-pick-chip-item ${isDragging ? 'dragging' : ''} ${dropClass}${faultyClass}${inactive && !unresolved && !failed ? ' inactive' : ''}`}
              draggable={!!onReorder}
              onDragStart={(e) => handleDragStart(e, i)}
              onDragOver={(e) => handleDragOver(e, i)}
              onDrop={(e) => handleDrop(e, i)}
              onDragEnd={clearDrag}
              // Kind-neutral: the same chip serves edge and face fields.
              title={unresolved ? 'Could not be resolved; re-pick it'
                : failed ? 'Could not be applied in the last solve'
                  : valueTitles?.[v]}
            >
              {onReorder && (
                <span className="feature-pick-chip-item-drag" title="Drag to reorder">
                  <Icon src={dragHandleIcon} />
                </span>
              )}
              {baseTag !== undefined && i === 0 && (
                <span className="feature-pick-chip-item-tag" title="Keeps the body's id and name">{baseTag}</span>
              )}
              <span className="feature-pick-chip-item-text">{label}</span>
              {removable && (
                <button
                  className="feature-pick-chip-item-remove"
                  onClick={(e) => { e.stopPropagation(); onRemove(i) }}
                  title="Remove"
                  aria-label={`Remove ${label}`}
                ><Icon src={removeIcon} /></button>
              )}
            </div>
          )
        })
      )}
    </div>
  )
}
