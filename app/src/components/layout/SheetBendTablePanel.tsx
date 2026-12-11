import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { partIdOfPick } from '@/utils/query/partIdOfPick'
import { lengthUnitOf } from '@/utils/lengthUnit'
import { sheetTargetFor } from '@/utils/sheetView'
import { BendTableCard } from '@/components/shared/BendTableCard'

/** The bend table card in the right overlay stack, after the feature card. */
export function SheetBendTablePanel() {
  const sheets = usePartEditorStore(s => s.sheets)
  const parts = usePartEditorStore(s => s.parts)
  const doc = usePartEditorStore(s => s.doc)
  const flatRefusals = usePartEditorStore(s => s.flatRefusals)
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const normalSelection = useSketchEditorStore(s => s.normalSelection)
  const selectedPart = normalSelection.size === 1
    ? partIdOfPick([...normalSelection][0], parts)
    : null
  const target = sheetTargetFor(sheets, editingFeatureId, selectedPart)
  const sheet = target === undefined ? undefined : sheets[target.partId]
  if (sheet === undefined) return null
  const refusal = flatRefusals[sheet.body]
  return (
    <div className="glass-panel feature-bend-table-panel">
      <BendTableCard sheet={sheet} lengthUnit={lengthUnitOf(doc?.length_unit)} />
      {refusal !== undefined && (
        <div className="feature-sheet-flat-refusal" role="status">Flat view: {refusal}</div>
      )}
    </div>
  )
}
