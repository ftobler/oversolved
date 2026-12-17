import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorCallbacks } from '@/contexts/PartEditorContext'
import { featureFailure } from '@/utils/core/featureFailure'
import { NO_MARK } from '@/utils/core/statusMark'
import { NEEDS_PICK_STATUS } from '@/utils/core/sketchStatus'
import { FeatureItemEditors, featureHasEditor } from '@/components/layout/FeatureItemEditors'
import { useEditExitPress } from '@/components/layout/useEditExitPress'
import { getFeatureIcon } from '@/components/layout/featureIcons'
import { CardHeader } from '@/components/shared/CardHeader'
import { Icon } from '@/components/shared/Icon'
import { StatusPanel } from '@/components/shared/StatusPanel'
import { SheetSummarySection } from '@/components/shared/SheetSummarySection'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { lengthUnitOf } from '@/utils/lengthUnit'
import { canRenameFeature } from '@/pages/buildContextMenu'
import { featureDisplayName } from '@/utils/core/displayNames'
import '@/components/layout/Glass.css'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import renameIcon from '@/assets/icons/rename.svg'

/**
 * The open feature editor as a floating card on the right side of the viewport:
 * the feature's icon and name over the Rename / OK / Cancel row, then the
 * same editor body the tree row used to carry inline. The row no longer grows
 * a whole form when a feature opens; it keeps its `editing` highlight and swaps
 * its edit button for its own OK / Cancel pair (FeatureItemActions.tsx), so an
 * edit can also be ended where it started. The editor body itself lives only
 * here, in this panel.
 *
 * The body is FeatureItemEditors, unchanged, so every kind (schema editors,
 * plane, sketch plane selector, STEP import) reads exactly as it did in the
 * row. The feature's solve mark is the one thing kept out of the body: it is
 * its own glass card after this panel in the right column's flow, so an error
 * leaves the panel's own markup, size and content untouched.
 */
export function FeatureEditPanel() {
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const features = usePartEditorStore(s => s.features)
  const doc = usePartEditorStore(s => s.doc)
  const partLabels = usePartEditorStore(s => s.partLabels)
  const solveResults = usePartEditorStore(s => s.solveResults)
  const parts = usePartEditorStore(s => s.parts)
  const sheets = usePartEditorStore(s => s.sheets)
  const flatRefusals = usePartEditorStore(s => s.flatRefusals)
  const { onEditCommit, onEditCancel, onMutation, onMutationBatch, onRequestRename } = usePartEditorCallbacks()

  // The same exit-press handlers the tree row runs: the press owns the focused
  // field's draft commit and its solve, so OK / Cancel cost one solve.
  const okPress = useEditExitPress(onEditCommit)
  const cancelPress = useEditExitPress(onEditCancel)

  // Nothing open, or the open id names a feature with no editor body (a
  // built-in plane, say): the panel has nothing to draw and an empty frame
  // would only cover the model.
  const feature = editingFeatureId === null
    ? undefined
    : features.find(f => f.id === editingFeatureId)
  if (!feature || !featureHasEditor(feature)) return null

  // The card's Rename is the menu's Rename, gate included: a headless caller
  // with no dialog opener gets no button. Rename only needs an authored id, so
  // the open sketch keeps its button; unlike Delete and Suppress it does not
  // touch the sketch's geometry mid-session. Not reading activeSketchFeatureId
  // also keeps the button stable across the frame that derived id trails.
  const canRename = !!onRequestRename && canRenameFeature(feature.id, BUILTIN_FEATURE_IDS)

  // The feature's own last solve result, for a row that shows a solved value
  // (the linear pattern's directive-length spacing). A feature that never
  // solved has none, and the row stays hidden.
  const solved = solveResults[feature.id]
  const mark = featureFailure(feature.id, solveResults, parts)
  // A feature waiting on its first required pick shows nothing in the status
  // card while its editor is open: the armed empty chip is the hint. The tree
  // row still keeps its yellow incomplete mark.
  const solvedStatus = typeof solved === 'object' && solved !== null
    ? (solved as { status?: unknown }).status
    : undefined
  const hidesIncompleteCard = solvedStatus === NEEDS_PICK_STATUS
  const cardMark = hidesIncompleteCard ? NO_MARK : mark
  // The sheet this open feature backs: the Convert row owns the start, and a
  // downstream feature names its body in its own solve result. Either way the
  // summary comes from the build response's sheets map, not a re-recognition.
  const solvedPartId = typeof solved === 'object' && solved !== null
    ? (solved as { body_id?: unknown }).body_id
    : undefined
  const sheet = Object.values(sheets).find(entry => entry.start === feature.id)
    ?? (typeof solvedPartId === 'string' ? sheets[solvedPartId] : undefined)
  const cardSummary = hidesIncompleteCard || sheet === undefined ? undefined : (
    <SheetSummarySection
      sheet={sheet}
      lengthUnit={lengthUnitOf(doc?.length_unit)}
      refusal={flatRefusals[sheet.body]}
    />
  )
  // The card names the row the same way the tree does. Rename still starts from
  // the authored label when there is one, so committing it does not fold the
  // kind prefix into the label; an unlabeled row starts from its ordinal name
  // instead of the raw feature id.
  const displayName = featureDisplayName(feature, features)
  const renameSeed = typeof feature.label === 'string' && feature.label.trim() !== ''
    ? feature.label
    : displayName

  // Two siblings, not a wrapper: the part page mounts this inside the right
  // overlay stack, whose 12px gap is what separates the panel, the status card
  // and the bug report card after it.
  return (
    <>
      <div className="glass-panel feature-edit-panel">
        <CardHeader
          icon={getFeatureIcon(feature.kind)}
          iconAlt={feature.kind || 'feature'}
          title={displayName}
          actions={(
            <>
              {canRename && (
                <button
                  type="button"
                  className="feature-rename-btn"
                  onClick={() => onRequestRename({
                    kind: 'feature',
                    id: feature.id,
                    currentName: renameSeed,
                  })}
                  title="Rename"
                  aria-label="Rename"
                >
                  <Icon src={renameIcon} />
                </button>
              )}
              <button className="feature-ok-btn" {...okPress} title="OK">
                <Icon src={okIcon} label="OK" />
              </button>
              <button className="feature-cancel-btn" {...cancelPress} title="Cancel">
                <Icon src={cancelIcon} label="Cancel" />
              </button>
            </>
          )}
        />
        <div className="feature-edit-panel-body">
          <FeatureItemEditors
            feature={feature}
            editingFeatureId={feature.id}
            doc={doc}
            onMutation={onMutation}
            onMutationBatch={onMutationBatch}
            features={features}
            partLabels={partLabels}
            solved={solved}
          />
        </div>
      </div>
      <StatusPanel mark={cardMark} summary={cardSummary} />
    </>
  )
}
