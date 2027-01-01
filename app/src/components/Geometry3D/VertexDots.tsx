import { Line } from '@react-three/drei'
import * as THREE from 'three'
import { useScreenScale } from '@/components/Geometry3D/useScreenScale'
import { Dot } from '@/components/Geometry3D/DotMesh'
import { COLOR_HOVER, COLOR_CONSTRAINT_HOVER, entityRenderLayer, highlightState } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { useMarkColor } from '@/components/Viewport/markColor'

// The dot primitive itself lives beside this file so other overlays (snap,
// origin, assembly builtin) share it. Re-exported here: every existing import
// site names VertexDots.
export { Dot }

// Square highlight rendered at z=0.001 so it's always visible above lines.
export function VertexHighlight({ x, y, px, color }: { x: number; y: number; px: number; color: string }) {
  const groupRef = useScreenScale<THREE.Group>(px, { billboard: true })
  const h = 1.4  // half-size of square in local units
  const pts: [number, number, number][] = [[-h, -h, 0], [h, -h, 0], [h, h, 0], [-h, h, 0], [-h, -h, 0]]
  return (
    <group ref={groupRef} position={[x, y, 0]}>
      <Line points={pts} color={color} lineWidth={2} />
    </group>
  )
}

/** Vertex dot with already-resolved highlight state. Placed as a sibling (not
 *  child) of the edge group so hover does not bubble up and highlight the whole
 *  entity.
 *
 *  As of 267.5 the ID buffer dispatcher handles all picking; this component
 *  is visual-only, no R3F event props. */
export function VertexDot({ x, y, px, baseColor, isEditing = false, selected = false, hovered = false, constraintHovered = false }: {
  x: number; y: number; px: number; baseColor: string
  isEditing?: boolean
  selected?: boolean
  hovered?: boolean
  constraintHovered?: boolean
}) {
  const state = highlightState(selected, hovered)
  const selectedColor = useMarkColor(usePartSelectionColor())
  const constraintHoverColor = useMarkColor(COLOR_CONSTRAINT_HOVER)
  const color = state === 'selected' ? selectedColor
    : state === 'hovered' ? COLOR_HOVER
    : constraintHovered ? constraintHoverColor : baseColor
  const layer = entityRenderLayer({ isEditing, selected, hovered })
  return (
    <Dot x={x} y={y} px={px} color={color} billboard {...layer} />
  )
}
