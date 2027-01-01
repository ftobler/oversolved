import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import {
  groupConstraintHovered, groupHovered, groupSelected,
  type SketchPointGroup,
} from '@/utils/geometry/sketchPointGroups'

/** The one highlight state every point mark reads: the group is selected when
 *  any member id is selected or an edit reference, hovered when any member is
 *  the canonical hovered id, and constraint-hovered when a hovered constraint
 *  names any member (point entities also answer their bare entity id). */
export function usePointGroupHighlight(
  group: SketchPointGroup,
  editReferences?: ReadonlySet<string>,
): { selected: boolean; hovered: boolean; constraintHovered: boolean } {
  const selected = useSketchEditorStore(s => groupSelected(group, s.normalSelection, editReferences))
  const hovered = useSketchEditorStore(s => groupHovered(group, s.hoveredVertexId))
  const constraintHovered = useSketchEditorStore(s => groupConstraintHovered(group, s.hoveredConstraintEntityIds))
  return { selected, hovered, constraintHovered }
}
