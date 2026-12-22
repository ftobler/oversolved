// The line an open or selected mate's Flip turns the part about: a thin line
// through reference B's anchor ball, and a half-circle arrow around one end that
// says "turns about this". Screen-scaled and drawn through the parts like the
// roll guide, in the same colour, so the two read as one figure.

import { useEffect, useMemo } from 'react'
import { RENDER_ORDER_HIGHLIGHT, blendWhite } from '@/utils/core/partColors'
import { useAssemblySelectionColor } from '@/components/Viewport/assembly/assemblySelectionColor'
import { polylineGeometry } from '@/components/Viewport/assembly/polylineGeometry'
import { useMarkColor } from '@/components/Viewport/markColor'
import { useScreenScale } from '@/components/Geometry3D/useScreenScale'
import { buildFlipAxisMark, type FlipAxis } from '@/utils/flipAxis'

// Long enough to clear both the anchor ball and the roll guide's arc, whose tip
// lies on this line.
const HALF_LENGTH_PX = 56
const ARROW_RADIUS_PX = 10

interface FlipAxisGizmoProps {
  axis: FlipAxis
  // The pointer or keyboard focus is on the card's Flip row. Colour only.
  lit: boolean
}

export default function FlipAxisGizmo({ axis, lit }: FlipAxisGizmoProps) {
  // The mark is built in pixels, so the group scales one unit to one pixel.
  const ref = useScreenScale(1)
  const geometry = useMemo(() => {
    const mark = buildFlipAxisMark(axis, HALF_LENGTH_PX, ARROW_RADIUS_PX)
    return mark && polylineGeometry([mark.line, mark.arc, mark.head])
  }, [axis])
  useEffect(() => () => geometry?.dispose(), [geometry])

  const base = useAssemblySelectionColor()
  const color = useMarkColor(lit ? blendWhite(base) : base)

  if (!geometry) return null

  return (
    <group ref={ref} position={axis.point}>
      <lineSegments geometry={geometry} renderOrder={RENDER_ORDER_HIGHLIGHT}>
        <lineBasicMaterial color={color} depthTest={false} transparent />
      </lineSegments>
    </group>
  )
}
