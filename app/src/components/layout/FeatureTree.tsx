import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { featureFailure } from '@/utils/core/featureFailure'
import { featureKindWord, featureRowName } from '@/utils/core/displayNames'
import type { PartFeature } from '@/types/cad'
import { RowIcon } from '@/components/layout/RowIcon'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorCallbacks } from '@/contexts/PartEditorContext'
import { RebuildButton } from '@/components/rebuild/RebuildButton'
import { featureTimingRows } from '@/components/rebuild/timingRows'
import { FeatureItemActions } from '@/components/layout/FeatureItemActions'
import { isEditableFeatureKind } from '@/components/layout/featureItemKinds'
import { hasFeatureVisibilityToggle } from '@/components/layout/featureVisibilityKinds'
import { ownsVisibilityOverlay } from '@/utils/featureVisibility'
import { RollbackSlider } from '@/components/layout/RollbackSlider'
import { getFeatureIcon } from '@/components/layout/featureIcons'
import { previewOrder, slotAt } from '@/components/layout/featureDropSlot'
import { DEFAULT_PRESS_IGNORE_SELECTOR, useRowReorderGesture } from '@/components/layout/useRowReorderGesture'
import { useRowRangeSelect } from '@/components/layout/useRangeSelect'
import { useLongPress } from '@/hooks/useLongPress'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { builtinSelectionId } from '@/components/Geometry3D/utils'
import { domHandleProps } from '@/picking'
import { usePartRelationHints } from '@/hooks/useRelationHint'
import { UnitText } from '@/components/editors/widgets/UnitLabel'
import { Icon } from '@/components/shared/Icon'

// The features list is one of the part editor's floating cards now: it sizes to
// its content under a max-height and scrolls internally, with the open feature's
// editor body a separate panel on the other side of the viewport
// (FeatureEditPanel.tsx). The row keeps its `editing` highlight and swaps the
// edit button for OK / Cancel, so an edit can be ended where it began.
export function FeatureTree() {
  const features = usePartEditorStore(s => s.features)
  const doc = usePartEditorStore(s => s.doc)
  const rollbackPosition = useEditorState(s => s.rollbackPosition)
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const visibleFeatures = usePartEditorStore(s => s.visibleFeatures)
  const solveResults = usePartEditorStore(s => s.solveResults)
  const parts = usePartEditorStore(s => s.parts)
  const isRebuilding = usePartEditorStore(s => s.isRebuilding)
  const featureTimings = usePartEditorStore(s => s.featureTimings)
  const validation = usePartEditorStore(s => s.validation)

  const selection = useSketchEditorStore(s => s.normalSelection)
  // The relation hint the selection drives. One derivation shared with every
  // viewport body, so a marked row and the tinted faces can never disagree.
  const relatedIds = usePartRelationHints().tree

  const {
    onToggleSelect,
    onEnterEditSketch,
    onEnterEditFeature,
    onEditCommit,
    onEditCancel,
    onToggleVisibility,
    onToggleSuppression,
    onRightClick,
    onMutation,
    onSetRollbackPosition,
    onRebuild,
  } = usePartEditorCallbacks()

  const [draggedRollback, setDraggedRollback] = useState(false)
  // The bar's own preview slot while it is dragged. Kept apart from a row
  // gesture's slot so a feature drag can never move the bar.
  const [barDropSlot, setBarDropSlot] = useState<number | null>(null)
  const listRef = useRef<HTMLUListElement>(null)

  // null means "end of stack" (edit exit resets to null), and out-of-order
  // deletes can leave a stale position past the end until the owner clamps it.
  // Normalize here so the bar is always drawn at exactly one place.
  const effectiveRollback = Math.min(rollbackPosition ?? features.length, features.length)
  // During a bar drag the bar leads the pointer: one derived slot drives its
  // render site, shading and commit, so it can never double, vanish or lag the
  // cue. A row gesture keeps its own slot and must not move the bar: only the
  // bar's own preview applies.
  const displayedBarSlot = (draggedRollback ? barDropSlot : null) ?? effectiveRollback
  // While a feature is edited the rollback is pinned to just after it (the
  // solver invariant depends on that), so the bar must not be draggable.
  const rollbackDraggable = editingFeatureId === null

  // Which slot the bar would land in for a cursor at `clientY`. The bar and a
  // feature row drag each have their own gesture, but both read the rows through
  // this one rule, so they can never disagree about what a position means.
  const rollbackTargetAt = useCallback((clientY: number) => {
    const featureEls = listRef.current?.querySelectorAll('.feature-item') ?? []
    const rects = Array.from(featureEls, el => el.getBoundingClientRect())
    return slotAt(rects, clientY, BUILTIN_FEATURE_IDS.size)
  }, [])

  // Feature rows share the pointer reorder gesture with the assembly tree. A
  // built-in row and the row being edited are not grabbable, and no slot sits
  // above the built-ins.
  const grabbableFeature = useCallback(
    (id: string) => !BUILTIN_FEATURE_IDS.has(id) && id !== editingFeatureId,
    [editingFeatureId],
  )
  const featureReorder = useRowReorderGesture({
    listRef,
    rowSelector: '.feature-item',
    minSlot: BUILTIN_FEATURE_IDS.size,
    canDrag: grabbableFeature,
    // `slot` is the insertion index the preview below is derived from too, so
    // the release writes the order the user is looking at.
    onDrop: ({ id, slot }) => onMutation({ type: 'reorder_features', featureId: id, toIndex: slot }),
    // A touch or pen hold released in place is the row's menu, the same board
    // its tridot and its right-click open.
    onHold: ({ id, position }) => onRightClick(position, id, 'tree'),
  })

  // Rows the reorder gesture refuses (a built-in, the row being edited) still
  // have a menu, so their hold is the shared long press rather than a grab.
  const featureHold = useLongPress({
    pressIgnoreSelector: DEFAULT_PRESS_IGNORE_SELECTOR,
  })

  // While a row is held the list renders in its preview order, so the user sees
  // the final arrangement before letting go. The indices below are preview
  // indices, which is what lets the bar and the rolled-back shading follow the
  // move. Names still come from the committed list, so ordinals do not renumber
  // under the drag.
  const { draggedId, slot: previewSlot } = featureReorder
  const featureIds = useMemo(() => features.map(feature => feature.id), [features])
  const orderedFeatures = useMemo(() => {
    if (draggedId === null || previewSlot === null) return features
    const byId = new Map(features.map(feature => [feature.id, feature]))
    return previewOrder(featureIds, draggedId, previewSlot)
      .map(id => byId.get(id))
      .filter((feature): feature is PartFeature => feature !== undefined)
  }, [features, featureIds, draggedId, previewSlot])
  // A press is measured in the committed order: while a gesture runs the list is
  // in preview order, but no second press can start then.
  const committedIndexById = useMemo(
    () => new Map(features.map((feature, index) => [feature.id, index])),
    [features],
  )

  // The rows a Shift+click spans, in the order the list draws them. Built-ins
  // are rows too: a range over Origin and the planes selects them like any
  // other row, and a collapsed or absent row contributes nothing.
  const featureRowIds = useMemo(
    () => orderedFeatures.map(feature =>
      BUILTIN_FEATURE_IDS.has(feature.id) ? builtinSelectionId(feature.id) : `@${feature.id}`),
    [orderedFeatures],
  )
  const rowRange = useRowRangeSelect(featureRowIds)

  // The rollback bar drags on raw pointer events instead of HTML5 drag-and-drop.
  // Native DnD only completes a drop if the browser processed a preventDefault'd
  // `dragover` at the moment the button is released; applying a finished rebuild
  // stalls the main thread right past that moment, so the release was swallowed
  // and the bar could not be let go while a rebuild ran. Pointer events queue up
  // instead of being discarded, so the release always arrives.
  useEffect(() => {
    if (!draggedRollback) return
    const stop = () => {
      setDraggedRollback(false)
      setBarDropSlot(null)
    }
    const onMove = (e: PointerEvent) => setBarDropSlot(rollbackTargetAt(e.clientY))
    const onUp = (e: PointerEvent) => {
      // A click that never left the bar's own slot is not an edit: committing it
      // would dirty the document and re-solve for nothing.
      const target = rollbackTargetAt(e.clientY)
      if (target !== effectiveRollback) onSetRollbackPosition(target)
      stop()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stop()  // abandon the drag, leave the bar where it was
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [draggedRollback, rollbackTargetAt, onSetRollbackPosition, effectiveRollback])

  // Enter/Space on a focused row selects it, mirroring the row's click. Only the
  // row itself reacts: a key event bubbling from an action button inside the row
  // must not re-select the feature.
  const rowKeyDown = (e: ReactKeyboardEvent<HTMLLIElement>, select: () => void) => {
    if (e.target !== e.currentTarget) return
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    e.stopPropagation()
    select()
  }

  // The open editor is its own card now, so the edited row can sit outside the
  // list's scroll window. Pull it back into view when an edit starts; `nearest`
  // leaves an already-visible row where it is.
  useEffect(() => {
    if (editingFeatureId === null) return
    const row = listRef.current?.querySelector<HTMLElement>('.feature-item.editing')
    // jsdom (the unit tests) has no scrollIntoView; browsers all do.
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
  }, [editingFeatureId])

  // A face picked in the viewport can name a row above the list's scroll window.
  // Pull the first related row into view so the feedback is not off screen, but
  // only when the relation content changes: a re-solve while a row is selected
  // must not steal the scroll from the row being edited. `nearest` leaves a
  // visible row where it is.
  const relatedKey = useMemo(() => [...relatedIds].sort().join('\n'), [relatedIds])
  useEffect(() => {
    if (relatedKey === '' || editingFeatureId !== null) return
    const row = listRef.current?.querySelector<HTMLElement>('.feature-item.related')
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
  }, [relatedKey, editingFeatureId])

  return (
    <div className="sidebar-top glass-panel">
      <div className="sidebar-header">
        <span>Features</span>
        {onRebuild && (
          <RebuildButton timings={featureTimingRows(featureTimings, features)} onClick={onRebuild} isLoading={isRebuilding} validation={validation} />
        )}
      </div>
      <ul
        className={`features-list ${draggedRollback || featureReorder.pressing ? 'features-list--dragging' : ''}`}
        ref={listRef}
        role="listbox"
        aria-label="Features"
      >
      {doc && features.length === 0 ? (
        <li className="empty" role="presentation">No features</li>
      ) : (
        orderedFeatures.map((feature, index) => {
          const isBuiltIn = BUILTIN_FEATURE_IDS.has(feature.id)
          const selectionId = isBuiltIn ? builtinSelectionId(feature.id) : `@${feature.id}`
          // No kind gate: the kernel reports a failure the same way for every
          // kind, so the tree asks the same question for every kind
          // (utils/core/featureFailure.ts). The row and the open editor show
          // this one mark.
          const mark = featureFailure(feature.id, solveResults, parts)
          // A suppressed feature is not drawn, but its eye shows the stored
          // visibility, so the row does not read as hidden while the flag is on.
          // Only an overlay owner reads the flag (the same rule shownInDoc
          // uses): a stale flag on a suppressed solid stays inert and never
          // dims the row.
          const eyeShowsVisible = feature.suppressed === true
            ? !ownsVisibilityOverlay(feature) || feature.visible !== false
            : visibleFeatures.has(feature.id)

          return (
          <Fragment key={`feature-${feature.id}`}>
            {displayedBarSlot === index && (
              <RollbackSlider
                isDragging={draggedRollback}
                enabled={rollbackDraggable}
                position={displayedBarSlot}
                min={BUILTIN_FEATURE_IDS.size}
                max={features.length}
                onGrab={() => {
                  if (!featureReorder.pressing) setDraggedRollback(true)
                }}
                onSetPosition={onSetRollbackPosition}
              />
            )}
            <li
              className={`feature-item ${!isBuiltIn && feature.id !== editingFeatureId ? 'draggable' : ''} ${featureHold.heldKey === feature.id ? 'held' : ''} ${index >= displayedBarSlot ? 'rolled-back' : ''} ${eyeShowsVisible ? '' : 'invisible'} ${feature.id === editingFeatureId ? 'editing' : ''} ${selection.has(selectionId) ? 'selected' : ''} ${relatedIds.has(selectionId) ? 'related' : ''} ${featureReorder.draggedId === feature.id ? 'dragging' : ''}`}
              role="option"
              tabIndex={0}
              aria-selected={selection.has(selectionId)}
              onPointerDown={(e) => {
                // Shift is the range gesture. It must not lift the row for a
                // reorder or arm a hold menu: both would steal the press before
                // its click can extend the selection.
                if (e.shiftKey) return
                // The bar's own drag owns the pointer; a row press during it
                // must not steal the gesture.
                if (draggedRollback) return
                if (grabbableFeature(feature.id)) {
                  featureReorder.onRowPointerDown(e, {
                    id: feature.id,
                    index: committedIndexById.get(feature.id) ?? index,
                  })
                } else {
                  // Not a grab: the hold still opens the row's menu on release,
                  // and the held cue is the confirmation that it registered.
                  featureHold.onPointerDown(
                    e,
                    position => onRightClick(position, feature.id, 'tree'),
                    feature.id,
                  )
                }
              }}
              onDragStart={(e) => {
                // The icon is a draggable image by default; a native drag would
                // cancel the pointer gesture before it starts.
                e.preventDefault()
              }}
              onClick={(e) => {
                // The hold opened a menu of its own; its release is not a select.
                if (featureHold.suppressClick()) return
                if (featureReorder.suppressClick()) return  // the drag's release, not a select
                // Shift adds the anchor-to-row range. With no anchor and an
                // empty selection there is nothing to span from, so the press
                // is the plain click that sets the anchor.
                if (e.shiftKey && rowRange.extendTo(selectionId)) return
                rowRange.plainClick(selectionId)
                onToggleSelect(selectionId)
              }}
              // Every row's own right-click opens the same board its tridot
              // does; an unusable slot on that board is greyed, never absent.
              onContextMenu={(e) => {
                e.preventDefault()
                onRightClick([e.clientX, e.clientY], feature.id, 'tree')
              }}
              onKeyDown={(e) => rowKeyDown(e, () => onToggleSelect(selectionId))}
              onDoubleClick={(e) => {
                // A double-click in the action cluster is two button presses,
                // not an edit request: after Cancel closes the row the second
                // press can land on the returned edit button.
                if (e.target instanceof Element && e.target.closest('.feature-item-actions')) return
                if (isBuiltIn) return  // Origin/planes are not editable here
                // A double-click on the row already being edited would stack a
                // second editor session on the same feature. The Edit button
                // already hides while editing; the tree must match that guard.
                if (feature.id === editingFeatureId) return
                // Suppressed rows have no solved geometry to edit; they show
                // no pencil, and this gesture must not bypass that.
                if (feature.suppressed === true) return
                if (feature.kind === 'sketch') {
                  onEnterEditSketch(feature.id)
                } else if (isEditableFeatureKind(feature.kind)) {
                  onEnterEditFeature(feature.id)
                }
              }}
              {...domHandleProps(`tree:feature:${feature.id}`)}
            >
              <div className="feature-item-title">
                {/* The solve skips a suppressed feature, so it has no health to
                    badge even while an older result is still in the store. */}
                <RowIcon level={feature.suppressed ? null : mark.level}>
                  <Icon
                    src={getFeatureIcon(feature.kind)}
                    label={feature.kind ? featureKindWord(feature.kind) : 'feature'}
                    className="feature-icon"
                  />
                </RowIcon>
                {(() => {
                  // Expression rows surface their solved value inline: `width = 100`
                  // and `angle = 45 deg` when the expression carries a unit hint.
                  // The store holds results as `unknown`, hence the cast.
                  const varValue = feature.kind === 'variable' && !mark.failed
                    ? (solveResults?.[feature.id] as { value?: number } | undefined)?.value : undefined
                  const varUnit = feature.kind === 'variable' ? feature.variable?.unit : undefined
                  return (
                    <span
                      className={`feature-name${feature.suppressed ? ' feature-name-suppressed' : ''}`}
                      title={mark.message || undefined}
                    >
                      {featureRowName(feature, features)}
                      {varValue !== undefined ? ` = ${varValue}` : ''}
                      {/* The stored display hint, drawn as the same muted unit the
                          editors use. It is a free-form document string, not a
                          quantity: only a feature field knows what it measures. */}
                      {varValue !== undefined && varUnit ? <>{' '}<UnitText label={varUnit} /></> : null}
                    </span>
                  )
                })()}
                <FeatureItemActions
                  featureKind={feature.kind}
                  featureId={feature.id}
                  isEditing={feature.id === editingFeatureId}
                  isBuiltIn={isBuiltIn}
                  isVisible={eyeShowsVisible}
                  hasVisibility={hasFeatureVisibilityToggle(feature.kind)}
                  isSuppressed={feature.suppressed === true}
                  onEnterEditSketch={onEnterEditSketch}
                  onEnterEditFeature={onEnterEditFeature}
                  onEditCommit={onEditCommit}
                  onEditCancel={onEditCancel}
                  onToggleVisibility={onToggleVisibility}
                  onToggleSuppression={onToggleSuppression}
                  onRightClick={onRightClick}
                />
              </div>
            </li>
          </Fragment>
        )})
      )}
      {displayedBarSlot === features.length && (
        <RollbackSlider
          isDragging={draggedRollback}
          enabled={rollbackDraggable}
          position={displayedBarSlot}
          min={BUILTIN_FEATURE_IDS.size}
          max={features.length}
          onGrab={() => {
            if (!featureReorder.pressing) setDraggedRollback(true)
          }}
          onSetPosition={onSetRollbackPosition}
        />
      )}
    </ul>
    </div>
  )
}
