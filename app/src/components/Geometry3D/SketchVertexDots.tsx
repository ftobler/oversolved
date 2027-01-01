import { VertexDot } from '@/components/Geometry3D/VertexDots'
import { useEditReferences } from '@/components/editors/useEditReferences'
import { usePointGroupHighlight } from '@/components/Geometry3D/usePointGroupHighlight'
import type { SketchPointGroup, SketchPointGroupIndex } from '@/utils/geometry/sketchPointGroups'

function PointGroupDot({ group, baseColor, isEditing, editReferences }: {
  group: SketchPointGroup
  baseColor: string
  isEditing: boolean
  editReferences: ReadonlySet<string>
}) {
  const { selected, hovered, constraintHovered } = usePointGroupHighlight(group, editReferences)
  return (
    <VertexDot
      x={group.position[0]}
      y={group.position[1]}
      px={group.dotPx}
      baseColor={baseColor}
      isEditing={isEditing}
      selected={selected}
      hovered={hovered}
      constraintHovered={constraintHovered}
    />
  )
}

/** One filled dot per coordinate point group that holds at least one real
 *  sketch vertex. Inferred-only contacts stay hollow rings drawn by
 *  InferredContactMarkers. */
export function SketchVertexDots({ pointGroups, color, isEditing = false }: {
  pointGroups: SketchPointGroupIndex
  color: string | ((entityId: string) => string)
  isEditing?: boolean
}) {
  const getColor = typeof color === 'function' ? color : () => color
  const editReferences = useEditReferences()
  return (
    <>
      {pointGroups.groups
        .filter(group => group.kind !== 'inferred')
        .map(group => (
          <PointGroupDot
            key={group.anchorId}
            group={group}
            baseColor={getColor(group.anchor.entityId)}
            isEditing={isEditing}
            editReferences={editReferences}
          />
        ))}
    </>
  )
}
