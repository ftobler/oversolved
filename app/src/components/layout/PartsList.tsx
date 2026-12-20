import { useMemo } from 'react'
import { selectPartsListParts, usePartEditorStore } from '@/stores/partEditorStore'
import { partDisplayName } from '@/utils/core/partDisplayName'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorCallbacks } from '@/contexts/PartEditorContext'
import { usePartRelationHints } from '@/hooks/useRelationHint'
import { useLongPress } from '@/hooks/useLongPress'
import { useRowRangeSelect } from '@/components/layout/useRangeSelect'
import { Icon } from '@/components/shared/Icon'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import featureSheetMetalIcon from '@/assets/icons/feature-sheet-metal.svg'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import iconEyeOffIcon from '@/assets/icons/icon-eye-off.svg'
import iconDotsIcon from '@/assets/icons/dots.svg'

export function PartsList() {
  const doc = usePartEditorStore(s => s.doc)
  const activePickField = useSketchEditorStore(s => s.activePickField)
  // A row click is a pick while a part chip is armed, so the card lists the same
  // bodies that chip resolves against; otherwise it shows the preview.
  const parts = usePartEditorStore(s => selectPartsListParts(s, activePickField))
  const visibleParts = usePartEditorStore(s => s.visibleParts)
  const partLabels = usePartEditorStore(s => s.partLabels)
  // The sheets map is the build at the current rollback position, so a body
  // present there is a sheet and gets the Convert feature's icon.
  const sheets = usePartEditorStore(s => s.sheets)
  const selection = useSketchEditorStore(s => s.normalSelection)
  // The same derivation the Features card reads, so the two cards cannot
  // disagree about which part a selected face or edge belongs to.
  const relatedIds = usePartRelationHints().tree

  const {
    onToggleSelect,
    onRightClick,
    onMutation,
  } = usePartEditorCallbacks()

  const handleClick = (partId: string) => {
    onToggleSelect(`@${partId}`)
  }

  // A Parts row never reorders, so a touch or pen hold is only ever its menu.
  const partHold = useLongPress({
    pressIgnoreSelector: '.part-item-actions',
  })

  // The rows a Shift+click spans, in the order the card draws them. The parts
  // list is its own list: a range here never reaches into the feature tree.
  const partRowIds = useMemo(
    () => Object.keys(parts || {}).map(partId => `@${partId}`),
    [parts],
  )
  const rowRange = useRowRangeSelect(partRowIds)

  return (
    <div className="sidebar-bottom glass-panel">
      <div className="sidebar-header"><span>Parts</span></div>
      <ul className="parts-list">
        {doc && Object.keys(parts || {}).length === 0 ? (
          <li className="empty">No parts</li>
        ) : (
          Object.entries(parts || {}).map(([bodyId]) => {
            const isHidden = visibleParts ? !visibleParts.has(bodyId) : false
            const partLabel = partDisplayName(bodyId, partLabels, Object.keys(parts || {}))
            return (
              <li
                key={bodyId}
                className={`part-item ${partHold.heldKey === bodyId ? 'held' : ''} ${selection.has(`@${bodyId}`) ? 'selected' : ''} ${relatedIds.has(`@${bodyId}`) ? 'related' : ''} ${isHidden ? 'invisible' : ''}`}
                onPointerDown={(e) => {
                  // Shift is the range gesture, never a hold: arming the menu
                  // here would swallow the click that extends the selection.
                  if (e.shiftKey) return
                  partHold.onPointerDown(
                    e,
                    position => onRightClick(position, `body:${bodyId}`, 'parts'),
                    bodyId,
                  )
                }}
                onClick={(e) => {
                  if (partHold.suppressClick()) return  // the hold opened the menu
                  // Shift adds the anchor-to-row range; with nothing to span
                  // from it falls through to the plain click that sets the
                  // anchor.
                  if (e.shiftKey && rowRange.extendTo(`@${bodyId}`)) return
                  rowRange.plainClick(`@${bodyId}`)
                  handleClick(bodyId)
                }}
                // The row's own right-click opens the same board its dots do.
                onContextMenu={(e) => {
                  e.preventDefault()
                  onRightClick([e.clientX, e.clientY], `body:${bodyId}`, 'parts')
                }}
              >
                <Icon
                  className="part-icon"
                  src={sheets[bodyId] !== undefined ? featureSheetMetalIcon : featurePartIcon}
                />
                <span className="part-name">{partLabel}</span>
                <div className="part-item-actions">
                  <button
                    className="part-visibility-btn"
                    onClick={(e) => { e.stopPropagation(); onMutation({ type: 'set_body_visibility', bodyId, visible: isHidden }) }}
                    data-tip={isHidden ? 'Show' : 'Hide'}
                    aria-label={isHidden ? 'Show part' : 'Hide part'}
                  >
                    <Icon src={isHidden ? iconEyeOffIcon : iconEyeIcon} />
                  </button>
                  <button
                    className="part-context-btn"
                    onClick={(e) => { e.stopPropagation(); onRightClick([e.clientX, e.clientY], `body:${bodyId}`, 'parts') }}
                    title="More options"
                  >
                    <Icon src={iconDotsIcon} label="Options" />
                  </button>
                </div>
              </li>
            )
          })
        )}
      </ul>
    </div>
  )
}
