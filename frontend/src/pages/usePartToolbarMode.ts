// The part toolbar's shown tab: the evaluated tab, or a manual peek that lives
// only as long as the edit session and evaluated mode it was chosen in.
//
// The peek is a temporary look, not a preference: reopening the same feature
// must not resurrect the tab the user left it on. The key is compared AND the
// stale choice dropped, because comparing alone would let it come back.
import { useCallback, useMemo, useState } from 'react'
import type { PartFeature } from '@/types/cad'
import {
  evaluatedToolbarMode,
  openEditMode,
  type PartToolbarMode,
} from './partToolbarMode'

interface ManualMode {
  key: string
  mode: PartToolbarMode
}

export interface UsePartToolbarModeReturn {
  mode: PartToolbarMode
  evaluatedMode: PartToolbarMode
  openEditMode: PartToolbarMode | null
  // True while the shown tab is the open edit and that edit is a sketch or a
  // sheet feature: the thumb's pink fill. A sheet part at rest is not an edit.
  isMutation: boolean
  chooseMode: (next: PartToolbarMode) => void
}

export function usePartToolbarMode(
  editingFeatureId: string | null,
  features: PartFeature[],
): UsePartToolbarModeReturn {
  const edited = useMemo(
    () => features.find(f => f.id === editingFeatureId),
    [features, editingFeatureId],
  )
  const evaluatedMode = useMemo(
    () => evaluatedToolbarMode(edited, features),
    [edited, features],
  )
  const open = openEditMode(edited)

  // The edit session (feature id) and the tab the part would land on: a new
  // session or a change of evaluated mode both end the peek.
  const contextKey = evaluatedMode + '|' + (editingFeatureId ?? '')
  const [manual, setManual] = useState<ManualMode | null>(null)
  // Adjust during render rather than in an effect: the stale peek must not be
  // usable for even one frame of the new context.
  const [lastKey, setLastKey] = useState(contextKey)
  if (lastKey !== contextKey) {
    setLastKey(contextKey)
    setManual(null)
  }

  const chooseMode = useCallback((next: PartToolbarMode) => {
    // Clicking the evaluated tab is not an override, so it also clears one.
    setManual(next === evaluatedMode ? null : { key: contextKey, mode: next })
  }, [contextKey, evaluatedMode])

  const mode = manual?.key === contextKey ? manual.mode : evaluatedMode
  const isMutation = mode === open && (open === 'sketch' || open === 'sheet')

  return { mode, evaluatedMode, openEditMode: open, isMutation, chooseMode }
}
