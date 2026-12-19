// React binding for the open feature's edit-reference set. Derived from the
// editor state and the feature list; closing the editor (OK or cancel) sets
// `editingFeatureId` to null and switching features changes it, so both clear
// the previous editor's set.

import { useMemo } from 'react'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { editReferencesFor } from '@/utils/editReferences'

export function useEditReferences(): ReadonlySet<string> {
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const features = usePartEditorStore(s => s.features)
  return useMemo(
    () => editReferencesFor(editingFeatureId, features),
    [editingFeatureId, features],
  )
}
