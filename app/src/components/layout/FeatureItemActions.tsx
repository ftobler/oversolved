import contextEditIcon from '@/assets/icons/context-edit.svg'
import iconDotsIcon from '@/assets/icons/dots.svg'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import iconEyeOffIcon from '@/assets/icons/icon-eye-off.svg'
import contextUnsuppressIcon from '@/assets/icons/context-unsuppress.svg'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import { EDIT_LABELS } from '@/components/layout/featureItemKinds'
import { useEditExitPress } from '@/components/layout/useEditExitPress'
import { Icon } from '@/components/shared/Icon'
import type { ContextMenuSurface } from '@/pages/buildContextMenu'

interface FeatureItemActionsProps {
  featureKind: string | undefined
  featureId: string
  isEditing: boolean
  isBuiltIn: boolean
  isVisible: boolean
  hasVisibility: boolean
  isSuppressed?: boolean
  onEnterEditSketch: (id: string) => void
  onEnterEditFeature: (id: string) => void
  onEditCommit: () => void
  onEditCancel: () => void
  onToggleVisibility: (id: string) => void
  // The context menu's own Suppress / Unsuppress callback, so the row button
  // and the menu item run one command. Absent in headless callers, which then
  // show no unsuppress button.
  onToggleSuppression?: (id: string, suppressed: boolean) => void
  onRightClick: (pos: [number, number], id: string, surface?: ContextMenuSurface) => void
}

// The row's action buttons. While a feature is edited the edit button becomes
// the OK / Cancel pair in the same slot, so committing or abandoning an edit
// happens next to the button that opened it instead of across the viewport.
// The editor body itself lives in the floating FeatureEditPanel, which keeps
// its own pair for working at that end of the screen.
export function FeatureItemActions({
  featureKind,
  featureId,
  isEditing,
  isBuiltIn,
  isVisible,
  hasVisibility,
  isSuppressed = false,
  onEnterEditSketch,
  onEnterEditFeature,
  onEditCommit,
  onEditCancel,
  onToggleVisibility,
  onToggleSuppression,
  onRightClick,
}: FeatureItemActionsProps) {
  // The solve skips a suppressed feature, so its pencil and eye would act on
  // nothing the user can see: the row trades both for one unsuppress button
  // beside the tridot (user, 2026-12-05, the Lit study's FeatureRow).
  const showEditBtn = !isEditing && !isSuppressed
  const showExitBtn = isEditing
  const showVisBtn = !isEditing && !isSuppressed
  const showUnsuppressBtn = !isEditing && isSuppressed && onToggleSuppression !== undefined
  const kind = featureKind

  // The row pair runs the same exit-press handlers as the floating panel. They
  // keep the press from reaching the row's own select, keep the field focused
  // until the click that commits its draft, and own that commit's solve.
  const okPress = useEditExitPress(onEditCommit, { stopPropagation: true })
  const cancelPress = useEditExitPress(onEditCancel, { stopPropagation: true })

  // Own-property lookup so a kind like 'constructor' does not read a prototype
  // member as an edit label.
  const editLabel = kind !== undefined && Object.prototype.hasOwnProperty.call(EDIT_LABELS, kind)
    ? EDIT_LABELS[kind] : undefined
  // Built-in planes (the default origin planes) are not editable.
  const canEdit = editLabel !== undefined && (kind !== 'plane' || !isBuiltIn)

  return (
    <div className="feature-item-actions">
      {canEdit && showEditBtn && (
        <button
          className="feature-edit-btn"
          onClick={(e) => {
            e.stopPropagation()
            if (kind === 'sketch') onEnterEditSketch(featureId)
            else onEnterEditFeature(featureId)
          }}
          title={kind === 'sketch' ? 'Edit sketch' : `Edit ${editLabel}`}
        >
          <Icon src={contextEditIcon} label="Edit" />
        </button>
      )}
      {canEdit && showExitBtn && (
        <>
          <button className="feature-ok-btn" {...okPress} title="OK">
            <Icon src={okIcon} label="OK" />
          </button>
          <button className="feature-cancel-btn" {...cancelPress} title="Cancel">
            <Icon src={cancelIcon} label="Cancel" />
          </button>
        </>
      )}
      {hasVisibility && showVisBtn && (
        <button
          className="feature-visibility-btn"
          onClick={(e) => { e.stopPropagation(); onToggleVisibility(featureId) }}
          // The word flips under the pointer, so it rides on data-tip rather
          // than a title the layer would have to stash and write back.
          data-tip={isVisible ? 'Hide' : 'Show'}
          aria-label={isVisible ? 'Hide' : 'Show'}
        >
          <Icon src={isVisible ? iconEyeIcon : iconEyeOffIcon} />
        </button>
      )}
      {/* Reserve the visibility slot on an editable kind the visibility table
          excludes (featureVisibilityKinds.ts), so the tridot stays aligned with
          its neighbours. Non-editable kinds get neither control, so their
          tridot sits first. */}
      {showVisBtn && canEdit && !hasVisibility && (
        <span className="feature-visibility-placeholder" />
      )}
      {showUnsuppressBtn && (
        <button
          className="feature-unsuppress-btn"
          onClick={(e) => { e.stopPropagation(); onToggleSuppression(featureId, false) }}
          title="Unsuppress"
        >
          <Icon src={contextUnsuppressIcon} label="Unsuppress" />
        </button>
      )}
      {/* Every row keeps this door: the board's slots grey what a row cannot
          take, so the Origin and any other built-in still open the same fixed
          list. The row's own right-click opens it too. */}
      <button
        className="feature-context-btn"
        onClick={(e) => { e.stopPropagation(); onRightClick([e.clientX, e.clientY], featureId, 'tree') }}
        title="More options"
      >
        <Icon src={iconDotsIcon} label="Options" />
      </button>
    </div>
  )
}
