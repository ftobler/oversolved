// The Feature and Sheet tools' live read of the part-edit gate. It subscribes
// to the one "sketch is the open edit" fact so the buttons re-run their verdict
// when the sketch opens or closes, including while the Feature tab is only a
// manual peek at it. The gate locks flat view too, since it writes the sheet
// view.
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { partFeatureToolGate } from '@/utils/sketchTool'
import type { ToolGate } from '@/utils/toolGate'

export function usePartFeatureToolGate(): ToolGate {
  return partFeatureToolGate(useSketchEditorStore(s => s.activeFeatureId))
}
