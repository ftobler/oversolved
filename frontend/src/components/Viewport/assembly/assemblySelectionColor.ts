// The assembly viewport's selection hue: pink while an instance or mate editor
// is open, since its picks then feed that edit, and orange outside edits. The
// same session test gates the toolbar's undo and the tree's editing row.
import { useAssemblyStore } from '@/stores/assemblyStore'
import { isSessionOpen } from '@/utils/assemblyEditingSubject'
import { selectionColor } from '@/utils/core/partColors'

export function useAssemblySelectionColor(): string {
  return selectionColor(useAssemblyStore(s => isSessionOpen(s.editingSubject)))
}
