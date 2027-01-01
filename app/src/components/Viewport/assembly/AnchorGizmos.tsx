// Hover-gated anchor gizmos (Stage 7.5), plus the persistent refs of an open
// mate editor. A part carries ~54 anchors, so drawing them all would bury the
// geometry; instead the hovered entity's anchors (the exact set a mate pick
// would cycle) appear as small checkered balls at their points, and a mate
// editor's two committed refs stay drawn while it is open.
//
// The ball rendering itself is the shared checkerball component (part
// viewport's instance-pattern point picker draws the same orbs); this wrapper
// supplies the assembly selection hue and keeps the mate-facing prop shape.

import { useAssemblySelectionColor } from '@/components/Viewport/assembly/assemblySelectionColor'
import CheckerballOrbs from '@/components/Viewport/CheckerballOrbs'
import type { AnchorGizmo } from '@/utils/anchorGizmos'

export {
  // eslint-disable-next-line react-refresh/only-export-components -- pure checkerball helper re-exported for existing tests
  anchorBallQuaternion,
  // eslint-disable-next-line react-refresh/only-export-components -- pure checkerball helper re-exported for existing tests
  octantSign,
} from '@/components/Viewport/CheckerballOrbs'

export default function AnchorGizmos({
  gizmos,
  hoveredKey = null,
}: {
  gizmos: AnchorGizmo[]
  hoveredKey?: string | null
}) {
  const selectedColor = useAssemblySelectionColor()
  return <CheckerballOrbs orbs={gizmos} hoveredKey={hoveredKey} selectedColor={selectedColor} />
}
