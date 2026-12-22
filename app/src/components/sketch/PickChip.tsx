import { useEffect, useMemo } from 'react'
import type { PartFeature } from '@/types/cad'
import type { PartResult } from '@/types/cad'
import { PickChipView, type PickChipViewProps } from '@/components/sketch/PickChipView'
import { queryLabel } from '@/utils/query/queryLabel'
import { partPickLabel } from '@/utils/query/partPickLabel'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'

export interface PickChipProps extends Omit<PickChipViewProps, 'labels'> {
  features?: PartFeature[]
  partLabels?: Record<string, string>
  parts?: Record<string, PartResult>
  // When set, each value is labelled as a body (part) pick instead of an
  // element pick. Passed by PickFieldWidget from the field's `names` flag.
  labelKind?: 'body'
}

export function PickChip({
  features,
  partLabels,
  parts: bodies,
  labelKind,
  ...view
}: PickChipProps) {
  const { values, isPicking } = view
  const syncChipSelection = useSketchEditorStore(s => s.syncChipSelection)
  const clearChipSelection = useSketchEditorStore(s => s.clearChipSelection)

  // Consumers (PlaneSelector, PickFieldWidget) hand us a fresh array identity
  // every render, so keying the memo/effect on `values` re-ran them on every
  // parent render. Key on the value CONTENT instead; the key round-trips back to
  // the list so nothing has to read a ref during render.
  const valuesKey = values.join('\u0000')
  const valuesFromKey = valuesKey === '' ? [] : valuesKey.split('\u0000')

  // Each label is a parse plus a linear feature scan; without this memo the
  // whole chip re-labelled on every keystroke elsewhere in the editor (g2-L4).
  const labels = useMemo(
    () => (features
      ? valuesFromKey.map(v => (labelKind === 'body'
        ? partPickLabel(v, bodies, partLabels, features)
        : queryLabel(v, features, partLabels)))
      : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- valuesKey is the content identity of valuesFromKey
    [valuesKey, features, partLabels, bodies, labelKind],
  )

  // Two effects so a values-only change does not flicker through clear→re-add.
  // Activate/deactivate: cleanup fires only on isPicking flipping false or unmount.
  useEffect(() => {
    if (!isPicking) return
    return () => { clearChipSelection() }
  }, [isPicking, clearChipSelection])

  // Sync when picking starts or values content changes.  chipOwnedSelection is
  // deliberately omitted from deps to avoid an infinite loop: syncChipSelection
  // writes chipOwnedSelection which would re-trigger this effect.
  useEffect(() => {
    if (!isPicking) return
    syncChipSelection(valuesKey === '' ? [] : valuesKey.split('\u0000'))
  }, [isPicking, valuesKey, syncChipSelection])

  return <PickChipView {...view} labels={labels} />
}
