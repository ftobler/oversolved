// What a bug report says about the moment it was opened: what was being edited,
// which tool and pick field were active and how the model was seen. A field the
// open editor does not have is absent, never a default.
import { useEditorModeStore } from '@/stores/editorModeStore'
import { editorState } from '@/stores/editorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSectionStore } from '@/stores/sectionStore'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import type { PartFeature } from '@/types/cad'
import { featureRowName } from '@/utils/core/displayNames'
import { SECTION_HANDLE_FEATURE_ID } from '@/viewport/sectionHandle'
import { readViewportView, type ViewportView } from '@/viewport/viewportView'

/** A thing of the document: the id for a machine, the label for a person. */
export interface ReportSubject {
  id: string
  label: string
}

export interface ReportEditorState {
  editing: ReportSubject | null
  // Absent in an editor without tools (the assembly).
  tool?: string | null
  // The armed field and what it belongs to.
  pickField: (ReportSubject & { field: string }) | null
}

export interface ReportContext extends Partial<ReportEditorState> {
  camera?: ViewportView
  sectionView?: boolean
  constraintSymbols?: boolean
}

/** The section view as the owner of its plane chip, which is no feature. */
export const SECTION_VIEW_SUBJECT: ReportSubject = {
  id: SECTION_HANDLE_FEATURE_ID,
  label: 'the section view',
}

/** What a report calls a feature that was deleted under its open editor. */
export const MISSING_FEATURE_LABEL = 'a feature no longer in the document'

// The chips of the report's own selection sets carry this prefix, which matches
// no feature.
const REPORT_PICK_PREFIX = 'bug-report:'

/** The pick field id of one selection set. */
export function reportPickFieldId(setId: string): string {
  return `${REPORT_PICK_PREFIX}${setId}`
}

let editorReader: (() => ReportEditorState) | null = null

/**
 * Install the reader of an editor whose edit state lives in its page (assembly
 * and drawing). Returns an uninstall that only clears its own reader, so a late
 * unmount cannot remove the next page's.
 */
export function setReportEditorReader(next: () => ReportEditorState): () => void {
  editorReader = next
  return () => {
    if (editorReader === next) editorReader = null
  }
}

/** The name the feature tree shows for a row, or null for an id it lacks. */
export function reportFeatureLabel(id: string | null, features: readonly PartFeature[]): string | null {
  const feature = features.find(f => f.id === id)
  return feature ? featureRowName(feature, features) : null
}

function words(key: string): string {
  return key.replace(/[._]/g, ' ')
}

function partEditorState(): ReportEditorState {
  const { editingFeatureId, activeTool, activePickField } = editorState.getState()
  const { features } = usePartEditorStore.getState()
  const subject = (id: string): ReportSubject => ({
    id,
    label: reportFeatureLabel(id, features) ?? MISSING_FEATURE_LABEL,
  })
  const pickOwner = activePickField === null || activePickField.featureId.startsWith(REPORT_PICK_PREFIX)
    ? null
    : activePickField.featureId === SECTION_HANDLE_FEATURE_ID
      ? SECTION_VIEW_SUBJECT
      : subject(activePickField.featureId)
  return {
    editing: editingFeatureId === null ? null : subject(editingFeatureId),
    tool: activeTool === null ? null : words(activeTool),
    pickField: activePickField && pickOwner ? { ...pickOwner, field: words(activePickField.field) } : null,
  }
}

export function captureReportContext(): ReportContext {
  const editor = useEditorModeStore.getState().activeEditor
  if (editor === null) return {}
  const camera = readViewportView()
  return {
    ...(editor === 'part' ? partEditorState() : editorReader?.()),
    ...(camera && { camera }),
    ...(editor !== 'drawing' && { sectionView: useSectionStore.getState().enabled }),
    ...(editor === 'part' && { constraintSymbols: useSketchUiStore.getState().showConstraintTiles }),
  }
}
