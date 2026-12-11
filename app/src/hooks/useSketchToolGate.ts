// The toolbar's live read of the sketch tool gate. It subscribes to the one
// "sketch is the open edit" fact so every button re-runs its verdict when the
// sketch opens or closes, including while the Sketch tab is only a manual peek.
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { sketchToolGate } from '@/utils/sketchTool'
import type { ToolGate } from '@/utils/toolGate'

export function useSketchToolGate(): ToolGate {
  return sketchToolGate(useSketchEditorStore(s => s.activeFeatureId))
}
