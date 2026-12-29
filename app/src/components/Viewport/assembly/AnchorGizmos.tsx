// Hover-gated anchor gizmos (Stage 7.5), plus the persistent refs of an open
// mate editor. A part carries ~54 anchors, so drawing them all would bury the
// geometry; instead the hovered entity's anchors (the exact set a mate pick
// would cycle) appear as small checkered balls at their points, and a mate
// editor's two committed refs stay drawn while it is open.
//
// Each gizmo is drawn as one shaded sphere checker-split into eight alternating
// dark and light octants, aligned with the anchor's display frame. The ball's
// local x is the anchor's own axis (a face normal, an edge direction, a
// cylinder axis), so one great circle of the checker runs along it; the two
// derived display axes (utils/anchorGizmos.ts) carry no solve meaning and only
// orient the ball with the part. A ball rests in its dark and light tones, its
// light octants take the selected colour when aimed (a reference a mate chip
// would commit, or a committed reference of an open mate editor), and when it
// is the hover cue's ball it turns white on the hover accent, goes unshaded and
// draws above the resting orbs it overlaps; the cue comes from the latched orb
// under the cursor or, while unlatched and aiming, the default candidate a
// plain click would commit. Aimed wins over hovered, and reference B of an open
// mate editor uses COLOR_MATE_REF_B. There is no centre dot.

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import {
  COLOR_ANCHOR_DARK, COLOR_ANCHOR_HOVER_ACCENT, COLOR_ANCHOR_LIGHT, COLOR_HOVER,
  COLOR_MATE_REF_B, RENDER_ORDER_ANCHOR_HOVER, RENDER_ORDER_HIGHLIGHT,
} from '@/components/Geometry3D/constants'
import { useAssemblySelectionColor } from '@/components/Viewport/assembly/assemblySelectionColor'
import {
  buildAnchorBallMaterial, setAnchorBallState,
} from '@/components/Viewport/assembly/anchorBallMaterial'
import { useScreenScale } from '@/components/Geometry3D/useScreenScale'
import { ANCHOR_BALL_PX, type AnchorGizmo } from '@/utils/anchorGizmos'
import type { Vec3 } from '@/utils/transform3d'

// One unit sphere shared by every orb. It is never disposed per gizmo, and
// useScreenScale sizes the enclosing group to ANCHOR_BALL_PX on screen.
const ANCHOR_BALL_GEOMETRY = new THREE.SphereGeometry(1, 24, 16)

// One shader material source; each gizmo clones it so the per-orb colour uniforms
// are its own while three's program cache keeps the compiled shader shared.
const ANCHOR_BALL_MATERIAL = buildAnchorBallMaterial()

/** Which half of the checker a point in the ball's local frame belongs to: +1
 *  for the light octants (x*y*z >= 0) and -1 for the dark ones. Mirrors the
 *  fragment shader's sign test, which cannot be shared with GLSL. */
// eslint-disable-next-line react-refresh/only-export-components -- pure shade-rule helper exported for tests
export function octantSign(p: Vec3): 1 | -1 {
  return p[0] * p[1] * p[2] < 0 ? -1 : 1
}

/** The rotation that maps the unit ball's local axes onto gizmo.axes, so its
 *  octant split lines show the anchor's own axis and turn with the part. */
// eslint-disable-next-line react-refresh/only-export-components -- pure orientation helper exported for tests
export function anchorBallQuaternion(axes: readonly [Vec3, Vec3, Vec3]): THREE.Quaternion {
  const [x, y, z] = axes
  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(x[0], x[1], x[2]),
    new THREE.Vector3(y[0], y[1], y[2]),
    new THREE.Vector3(z[0], z[1], z[2]),
  )
  return new THREE.Quaternion().setFromRotationMatrix(basis)
}

function AnchorBall({ gizmo, hovered }: { gizmo: AnchorGizmo; hovered: boolean }) {
  // The shared unit sphere is scaled by the group, so one screen scale sizes
  // the whole ball.
  const ref = useScreenScale<THREE.Group>(ANCHOR_BALL_PX)
  const quaternion = useMemo(() => anchorBallQuaternion(gizmo.axes), [gizmo.axes])
  const material = useMemo(() => ANCHOR_BALL_MATERIAL.clone(), [])
  const selectedHex = useAssemblySelectionColor()
  // Aimed wins over the latched-orb hover cue, the same precedence a mate pick
  // keeps, so the aimed reference never changes colour under the cursor. The
  // aimed slot decides pink versus violet-blue.
  const hoverCue = hovered && !gizmo.aimed
  const lightHex = gizmo.aimed
    ? (gizmo.slot === 'b' ? COLOR_MATE_REF_B : selectedHex)
    : hoverCue ? COLOR_HOVER : COLOR_ANCHOR_LIGHT
  const darkHex = hoverCue ? COLOR_ANCHOR_HOVER_ACCENT : COLOR_ANCHOR_DARK

  useEffect(() => {
    setAnchorBallState(material, { light: lightHex, dark: darkHex, flat: hoverCue })
  }, [material, lightHex, darkHex, hoverCue])

  useEffect(() => () => material.dispose(), [material])

  return (
    <group ref={ref} position={gizmo.point}>
      <mesh
        geometry={ANCHOR_BALL_GEOMETRY}
        material={material}
        quaternion={quaternion}
        renderOrder={hoverCue ? RENDER_ORDER_ANCHOR_HOVER : RENDER_ORDER_HIGHLIGHT}
      />
    </group>
  )
}

export default function AnchorGizmos({
  gizmos,
  hoveredKey = null,
}: {
  gizmos: AnchorGizmo[]
  hoveredKey?: string | null
}) {
  return (
    <>{gizmos.map(g => <AnchorBall key={g.key} gizmo={g} hovered={g.key === hoveredKey} />)}</>
  )
}
