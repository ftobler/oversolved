import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { builtinSelectionId } from '@/components/Geometry3D/utils'
import { COLOR_HOVER, COLOR_INACTIVE, RENDER_ORDER_HIGHLIGHT, highlightState } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { useMarkColor } from '@/components/Viewport/markColor'
import { Dot } from '@/components/Geometry3D/VertexDots'
import { useOriginMarkerIdRegistration } from '@/picking'
import { getToolPickConfig } from '@/registry/toolPickConfig'
import { useEditReferences } from '@/components/editors/useEditReferences'

export default function OriginMarker() {
  const selId = builtinSelectionId('Origin')
  const editReferences = useEditReferences()
  const selected = useSketchEditorStore(s => s.normalSelection.has(selId))
    || editReferences.has(selId)
  const hoveredSelectionId = useSketchEditorStore(s => s.hoveredSelectionId)
  const activeTool = useSketchEditorStore(s => s.activeTool)

  const hovered = hoveredSelectionId === selId
  const selectedColor = useMarkColor(usePartSelectionColor())

  // The marker is a no-depth point at priority 45, so under project it could
  // only be a dead click and could hide a B-rep vertex at the origin. The
  // visible dot is the beauty pass; only its pick id is withheld.
  useOriginMarkerIdRegistration({
    selectionId: selId,
    enabled: getToolPickConfig(activeTool).picksEditedSketch,
  })

  const state = highlightState(selected, hovered)
  const color = state === 'selected' ? selectedColor
    : state === 'hovered' ? COLOR_HOVER
    : COLOR_INACTIVE

  return (
    <group>
      <Dot x={0} y={0} px={hovered ? 6 : 4} color={color} billboard renderOrder={RENDER_ORDER_HIGHLIGHT} depthTest={false} />
    </group>
  )
}
