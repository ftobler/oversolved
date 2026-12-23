// Beside the eye in the view cube's corner while a section is on with its
// controls hidden: the way back to them, and the sign that the model is cut and
// not broken.
import sectionIcon from '@/assets/icons/feature-section.svg'
import { GizmoCornerButton } from '@/components/misc/GizmoCorner'
import { useSectionStore } from '@/stores/sectionStore'

export function SectionCornerButton() {
  const hidden = useSectionStore(s => s.enabled && !s.controlsOpen)
  const openControls = useSectionStore(s => s.openControls)
  if (!hidden) return null
  return <GizmoCornerButton label="Edit section" icon={sectionIcon} onClick={openControls} />
}
