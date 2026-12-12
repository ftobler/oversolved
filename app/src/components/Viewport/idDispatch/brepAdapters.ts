import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { hoverPickKey } from '@/picking/pickKey'
import {
  findPartForFaceQuery,
  findPartFaceByPickKey,
  applyHoveredFaceGeometry,
  clearAllPartHover,
} from '@/picking/partDispatchCallbacks'

/**
 * Hover adapters for the three B-rep ID layers.
 *
 * Hover writes the single `setHover` pair (query plus per-primitive pick key)
 * plus per-body face-geometry. The caller (applyHoverHit) clears all hover
 * state first, so each adapter only sets the fields it cares about.
 *
 * Click handling is centralized in the dispatcher: every selectable layer
 * toggles normalSelection. These adapters carry no onClick.
 */

export const brepFaceAdapter = {
  onHover(entityKey: string, pickKey?: string): void {
    const s = useSketchEditorStore.getState()
    // The pickKey names the exact face; the query alone can name two faces of
    // one body. Prefer the pickKey path so the highlight and the stored
    // normal/centre geometry (feeds "Align to face") name the same primitive.
    // Fall back to the first query owner only when the hit carries no key.
    const found = (pickKey ? findPartFaceByPickKey(pickKey) : null)
      ?? findPartForFaceQuery(entityKey)
    if (!found) {
      clearAllPartHover()
      return
    }
    s.setHover(entityKey, hoverPickKey(entityKey, pickKey))
    applyHoveredFaceGeometry(found)
  },
}

export const brepEdgeAdapter = {
  onHover: setSelectionIdOnHover,
}

export const brepVertexAdapter = {
  onHover: setSelectionIdOnHover,
}

/**
 * Shared hover handler for adapters that simply set the hover pair.
 * Used by brepEdgeAdapter, brepVertexAdapter, planeAdapter, and the
 * sketch-surface inline handler in useIdBufferPointerDispatch.
 *
 * `pickKey` (when present) is the per-primitive identity of the hovered b-rep
 * primitive; it lets the highlight isolate the single primitive under the
 * cursor even when its query string collides with a sibling's.
 */
export function setSelectionIdOnHover(entityKey: string, pickKey?: string): void {
  useSketchEditorStore.getState().setHover(entityKey, hoverPickKey(entityKey, pickKey))
}

/**
 * Clear ALL hover state from every domain (B-rep, sketch, plane, origin).
 * Single teardown function used by the dispatcher's applyHoverHit.
 */
export function clearAllHover(): void {
  const s = useSketchEditorStore.getState()
  s.setHover(null, null)
  s.setHoveredVertex(null, null, null)
  s.setHoveredFaceGeometry(null, null)
  clearAllPartHover()
}
