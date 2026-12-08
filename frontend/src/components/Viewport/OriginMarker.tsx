import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { builtinSelectionId } from '@/components/Geometry3D/utils'
import { COLOR_HOVER, COLOR_INACTIVE, RENDER_ORDER_HIGHLIGHT, highlightState } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { useMarkColor } from '@/components/Viewport/markColor'
import { Dot } from '@/components/Geometry3D/VertexDots'
import { useOriginMarkerIdRegistration } from '@/picking'

export default function OriginMarker() {
  const selId = builtinSelectionId('Origin')
  const selected = useSketchEditorStore(s => s.normalSelection.has(selId))
  const hoveredSelectionId = useSketchEditorStore(s => s.hoveredSelectionId)

  const hovered = hoveredSelectionId === selId
  const selectedColor = useMarkColor(usePartSelectionColor())

  useOriginMarkerIdRegistration({ selectionId: selId })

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
