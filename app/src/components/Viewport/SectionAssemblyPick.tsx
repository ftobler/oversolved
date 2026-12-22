// The section card's "Face or plane" chip in the assembly: the part editor's
// chip drawn from labels, armed through the section store because the assembly
// has no part selection store behind it. The viewport resolves the click.
import { useEffect } from 'react'
import { SECTION_PICK_EMPTY_TEXT } from '@/components/Viewport/sectionPickText'
import { PickChipView } from '@/components/sketch/PickChipView'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { useSectionStore } from '@/stores/sectionStore'
import type { MateRef } from '@/types/cad'
import { refKey } from '@/utils/anchorCandidates'
import { mateRefLabel } from '@/utils/mateKinds'

export interface SectionAssemblyPickProps {
  labelFor: (handle: string) => string | undefined
  kindOf: (ref: MateRef) => string | undefined
}

/** Arming one chip disarms the other; the mate field settles its owed solve. */
function arm(): void {
  useAssemblyStore.getState().setActiveMateField(null)
  useSectionStore.getState().setPicking(true)
}

export function SectionAssemblyPick({ labelFor, kindOf }: SectionAssemblyPickProps) {
  const plane = useSectionStore(s => s.plane)
  const picking = useSectionStore(s => s.picking)
  const clearPicked = useSectionStore(s => s.clearPicked)
  const cancelPicking = useSectionStore(s => s.cancelPicking)
  const ref = plane.kind === 'mate_ref' ? plane.ref : null

  // The chip leaves with the card or the page; an armed flag with no chip would
  // swallow the next click.
  useEffect(() => () => { useSectionStore.getState().cancelPicking() }, [])

  return (
    <PickChipView
      values={ref ? [refKey(ref)] : []}
      labels={ref ? [mateRefLabel(ref, labelFor, kindOf)] : []}
      isPicking={picking}
      onActivate={picking ? cancelPicking : arm}
      onRemove={() => {
        clearPicked()
        arm()
      }}
      emptyText={SECTION_PICK_EMPTY_TEXT}
    />
  )
}
