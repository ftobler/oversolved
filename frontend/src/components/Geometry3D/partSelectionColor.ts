// The part viewport's selection hue: violet while a sketch is the open edit
// (the preview wire's violet), pink while any other edit is open, since a pick
// then feeds that edit and becomes one of its chips, and orange outside edits.
// The open edit is the editor's `editingFeatureId`, the one fact that also tints
// the tree row and opens the edit panel; `activeSketchFeatureId` is the page's
// derived "the open edit is a sketch" read, so no second flag is introduced.
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { selectionColor, type SelectionContext } from '@/utils/core/partColors'

export function usePartSelectionColor(): string {
  const context = useSketchEditorStore((s): SelectionContext => {
    // Without an open edit the derived sketch id is stale bookkeeping: the
    // orange must hold whatever it says.
    if (s.editingFeatureId === null) return 'none'
    return s.activeSketchFeatureId !== null ? 'sketch' : 'feature'
  })
  return selectionColor(context)
}
