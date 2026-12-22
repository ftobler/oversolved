// The section card's "Face or plane" chip in the part editor: an ordinary pick
// field owned by no feature, so the highlight, the re-click removal, the refusal
// toast and the exclusion with every other chip are the shared path's. What it
// writes is viewer state: no Mutation, no undo entry, no solve.
import { useCallback, useEffect, useMemo } from 'react'
import { PickChip } from '@/components/sketch/PickChip'
import { useToastSafe } from '@/contexts/ToastContext'
import { usePickField } from '@/hooks/usePickField'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { SECTION_FACE_NOT_FLAT_REASON, useSectionStore } from '@/stores/sectionStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { SECTION_HANDLE_FEATURE_ID } from '@/viewport/sectionHandle'
import { sectionSelectionId, sectionSourceFromSelection } from '@/viewport/sectionPick'
import { resolveSectionFrame } from '@/viewport/sectionPlane'
import { usePartSectionSources } from '@/viewport/useSection'
import { SECTION_PICK_EMPTY_TEXT } from '@/components/Viewport/sectionPickText'

const FIELD = 'plane'

/** The primitive the click that selected `id` landed on. */
function clickedPickKey(id: string): string | undefined {
  return [...(useSketchEditorStore.getState().selectedPicks.get(id) ?? [])].at(-1)
}

export function SectionPartPick() {
  const plane = useSectionStore(s => s.plane)
  const setPlane = useSectionStore(s => s.setPlane)
  const clearPicked = useSectionStore(s => s.clearPicked)
  const partLabels = usePartEditorStore(s => s.partLabels)
  const features = usePartEditorStore(s => s.features)
  const normalSelection = useSketchEditorStore(s => s.normalSelection)
  const selectedPicks = useSketchEditorStore(s => s.selectedPicks)
  const sources = usePartSectionSources()
  const reject = useToastSafe().reject

  const heldId = sectionSelectionId(plane)
  const heldPickKey = plane.kind === 'query' ? plane.pickKey : undefined
  const held = useMemo(() => (heldId === null ? [] : [heldId]), [heldId])

  // A solved sketch carries a plane transform too, and its tree row is a pick
  // like any other, so the feature's kind decides and not the solve result.
  const sourceOf = useCallback((id: string, pickKey: string | undefined) => (
    sectionSourceFromSelection(id, pickKey, featureId => (
      features.some(f => f.id === featureId && f.kind === 'plane')
    ))
  ), [features])
  const validatePick = useCallback((id: string) => (
    resolveSectionFrame(sourceOf(id, clickedPickKey(id)), sources) === null
      ? SECTION_FACE_NOT_FLAT_REASON
      : null
  ), [sourceOf, sources])
  const onPick = useCallback((id: string) => {
    setPlane(sourceOf(id, clickedPickKey(id)))
  }, [setPlane, sourceOf])

  const { isPicking, toggle, activate } = usePickField(SECTION_HANDLE_FEATURE_ID, FIELD, onPick, {
    onUnpick: clearPicked,
    validatePick,
    held,
  })

  // An imported body can give every face the same query, and the chip mirrors
  // its value by query alone. Claiming the held primitive keeps the highlight on
  // the one face, and makes a click on a sibling read as a new pick instead of
  // the held face's removal.
  useEffect(() => {
    if (!isPicking || heldId === null || heldPickKey === undefined) return
    const s = useSketchEditorStore.getState()
    if (!s.chipOwnedSelection.has(heldId) || !s.normalSelection.has(heldId)) return
    const claims = s.selectedPicks.get(heldId)
    const sibling = claims && [...claims].find(key => key !== heldPickKey)
    if (claims === undefined) {
      s.claimPick(heldId, heldPickKey)
    } else if (sibling !== undefined) {
      const source = sourceOf(heldId, sibling)
      if (resolveSectionFrame(source, sources) === null) {
        reject(`Pick refused: ${SECTION_FACE_NOT_FLAT_REASON}`)
        s.claimPick(heldId, heldPickKey)
        return
      }
      setPlane(source)
      s.clearNormalSelection()
      s.setActivePickField(null)
    }
  }, [isPicking, heldId, heldPickKey, normalSelection, selectedPicks, sourceOf, sources, setPlane, reject])

  // The card closes with the section, by Exit or because the picked face is
  // gone. The store-owned field would stay armed and eat later clicks for a chip
  // nobody sees. Only our own field is dropped.
  useEffect(() => () => {
    const store = useSketchEditorStore.getState()
    if (store.activePickField?.featureId === SECTION_HANDLE_FEATURE_ID) store.setActivePickField(null)
  }, [])

  return (
    <PickChip
      values={held}
      isPicking={isPicking}
      onActivate={toggle}
      onRemove={() => {
        clearPicked()
        activate()
      }}
      emptyText={SECTION_PICK_EMPTY_TEXT}
      features={features}
      partLabels={partLabels}
    />
  )
}
