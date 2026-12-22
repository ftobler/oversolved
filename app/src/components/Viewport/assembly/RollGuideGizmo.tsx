// Stage 3's roll-guide arrow: while a `fixed` mate is open or selected, an arc
// from the mate's zero roll out to its currently authored angle, drawn about
// ref_a's anchor axis at ref_a's anchor point.
//
// Screen-scaled like AnchorGizmos' anchor balls, for the same reason: the guide
// has to read the same size at any zoom, not shrink to nothing on a huge part.

import { useEffect, useMemo } from 'react'
import type * as THREE from 'three'
import { RENDER_ORDER_HIGHLIGHT } from '@/components/Geometry3D/constants'
import { useAssemblySelectionColor } from '@/components/Viewport/assembly/assemblySelectionColor'
import { polylineGeometry } from '@/components/Viewport/assembly/polylineGeometry'
import { useMarkColor } from '@/components/Viewport/markColor'
import { useScreenScale } from '@/components/Geometry3D/useScreenScale'
import { buildRollGuide } from '@/utils/rollGuide'
import type { Vec3 } from '@/utils/transform3d'

const ROLL_GUIDE_RADIUS_PX = 24

export interface RollGuideSpec {
  point: Vec3
  axis: Vec3
  // ref_a's canonical perpendicular, where the solver's roll is zero.
  xAxis: Vec3
  angleDeg: number
}

export default function RollGuideGizmo({ spec }: { spec: RollGuideSpec | null }) {
  const ref = useScreenScale<THREE.Group>(ROLL_GUIDE_RADIUS_PX)

  // The arc is built about the local origin (radius baked in, point at [0,0,0])
  // so the enclosing group's screen-scale can size it uniformly; the group's
  // own position carries the anchor point, exactly as AnchorGizmos' anchor balls
  // do.
  const guide = useMemo(
    () => spec && buildRollGuide([0, 0, 0], spec.axis, spec.xAxis, spec.angleDeg, 1),
    [spec],
  )
  const geometry = useMemo(() => guide && polylineGeometry([guide.arc]), [guide])

  useEffect(() => () => geometry?.dispose(), [geometry])
  const color = useMarkColor(useAssemblySelectionColor())

  if (!spec || !guide || !geometry) return null

  return (
    <group ref={ref} position={spec.point}>
      <lineSegments geometry={geometry} renderOrder={RENDER_ORDER_HIGHLIGHT}>
        <lineBasicMaterial color={color} depthTest={false} transparent />
      </lineSegments>
    </group>
  )
}
