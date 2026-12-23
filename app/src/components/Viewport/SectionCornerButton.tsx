// Beside Home and the eye in the view cube's corner while a section is on with its
// controls hidden: the way back to them, and the sign that the model is cut and
// not broken.
//
// It stands at the row's far left whatever its place in the markup: the row
// hangs from its right end, so anywhere else Home would slide under the cursor
// when this button leaves, and a double click would throw the view away.
import sectionIcon from '@/assets/icons/feature-section.svg'
import { GizmoCornerButton } from '@/components/misc/GizmoCorner'
import { useSectionStore } from '@/stores/sectionStore'

export function SectionCornerButton() {
  const hidden = useSectionStore(s => s.enabled && !s.controlsOpen)
  const openControls = useSectionStore(s => s.openControls)
  if (!hidden) return null
  return (
    <GizmoCornerButton label="Edit section" icon={sectionIcon} style={{ order: -1 }} onClick={openControls} />
  )
}
