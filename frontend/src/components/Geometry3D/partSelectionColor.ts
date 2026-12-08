// The part viewport's selection hue: pink while a feature or sketch edit is
// open, since a pick then feeds that edit and becomes one of its chips, and
// orange outside edits. The open edit is the editor's `editingFeatureId`, the
// one fact that also tints the tree row and opens the edit panel.
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { selectionColor } from '@/utils/core/partColors'

export function usePartSelectionColor(): string {
  return selectionColor(useSketchEditorStore(s => s.editingFeatureId !== null))
}
