// The shared checkerball orb rendering: one shaded sphere checker-split into
// eight alternating dark and light octants, aligned with the site's display
// frame. Used by the assembly mate picker's anchor gizmos and the part
// viewport's instance-pattern point picker, so both read as the same picker.
//
// Each orb rests in its dark and light tones, its light octants take the
// selected colour when aimed (a reference a mate chip would commit, or a
// committed reference of an open mate editor, or a chosen instance target),
// and when it is the hover cue's ball it turns white on the hover accent, goes
// unshaded and draws above the resting orbs it overlaps. Aimed wins over
// hovered, and reference B of an open mate editor uses COLOR_MATE_REF_B. There
// is no centre dot.

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import {
  COLOR_ANCHOR_DARK, COLOR_ANCHOR_HOVER_ACCENT, COLOR_ANCHOR_LIGHT, COLOR_HOVER,
  COLOR_MATE_REF_B, RENDER_ORDER_ANCHOR_HOVER, RENDER_ORDER_HIGHLIGHT,
} from '@/components/Geometry3D/constants'
import {
  buildAnchorBallMaterial, setAnchorBallState,
} from '@/components/Viewport/assembly/anchorBallMaterial'
import { useScreenScale } from '@/components/Geometry3D/useScreenScale'
import { ANCHOR_BALL_PX } from '@/utils/anchorGizmos'
import type { Vec3 } from '@/utils/transform3d'

// One unit sphere shared by every orb. It is never disposed per gizmo, and
// useScreenScale sizes the enclosing group to ANCHOR_BALL_PX on screen.
const ANCHOR_BALL_GEOMETRY = new THREE.SphereGeometry(1, 24, 16)

// One shader material source; each orb clones it so the per-orb colour uniforms
// are its own while three's program cache keeps the compiled shader shared.
const ANCHOR_BALL_MATERIAL = buildAnchorBallMaterial()

/** One drawn checkerball orb: its stable key, world point, display axes and
 *  colour state. */
export interface CheckerballOrb {
  key: string
  point: Vec3
  axes: readonly [Vec3, Vec3, Vec3]
  aimed?: boolean
  // The mate reference slot this orb belongs to: an aimed A ball's light
  // octants take the editing pink, B's the violet-blue COLOR_MATE_REF_B.
  // Absent outside the mate editor.
  slot?: 'a' | 'b'
}

/** Which half of the checker a point in the ball's local frame belongs to: +1
 *  for the light octants (x*y*z >= 0) and -1 for the dark ones. Mirrors the
 *  fragment shader's sign test, which cannot be shared with GLSL. */
// eslint-disable-next-line react-refresh/only-export-components -- pure shade-rule helper exported for tests
export function octantSign(p: Vec3): 1 | -1 {
  return p[0] * p[1] * p[2] < 0 ? -1 : 1
}

/** The rotation that maps the unit ball's local axes onto orb.axes, so its
 *  octant split lines show the site's own axis and turn with the part. */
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

function Checkerball({ orb, hovered, selectedColor }: {
  orb: CheckerballOrb
  hovered: boolean
  selectedColor: string
}) {
  // The shared unit sphere is scaled by the group, so one screen scale sizes
  // the whole ball.
  const ref = useScreenScale<THREE.Group>(ANCHOR_BALL_PX)
  const quaternion = useMemo(() => anchorBallQuaternion(orb.axes), [orb.axes])
  const material = useMemo(() => ANCHOR_BALL_MATERIAL.clone(), [])
  // Aimed wins over the latched-orb hover cue, the same precedence a mate pick
  // keeps, so the aimed reference never changes colour under the cursor. The
  // aimed slot decides pink versus violet-blue.
  const hoverCue = hovered && !orb.aimed
  const lightHex = orb.aimed
    ? (orb.slot === 'b' ? COLOR_MATE_REF_B : selectedColor)
    : hoverCue ? COLOR_HOVER : COLOR_ANCHOR_LIGHT
  const darkHex = hoverCue ? COLOR_ANCHOR_HOVER_ACCENT : COLOR_ANCHOR_DARK

  useEffect(() => {
    setAnchorBallState(material, { light: lightHex, dark: darkHex, flat: hoverCue })
  }, [material, lightHex, darkHex, hoverCue])

  useEffect(() => () => material.dispose(), [material])

  return (
    <group ref={ref} position={orb.point}>
      <mesh
        geometry={ANCHOR_BALL_GEOMETRY}
        material={material}
        quaternion={quaternion}
        renderOrder={hoverCue ? RENDER_ORDER_ANCHOR_HOVER : RENDER_ORDER_HIGHLIGHT}
      />
    </group>
  )
}

export default function CheckerballOrbs({
  orbs,
  hoveredKey = null,
  selectedColor,
}: {
  orbs: readonly CheckerballOrb[]
  hoveredKey?: string | null
  // The selected-aim colour. Callers pass their own editor hue; omitted falls
  // back to the hover colour's resting counterpart (only aimed orbs use it).
  selectedColor?: string
}) {
  const color = selectedColor ?? COLOR_ANCHOR_LIGHT
  return (
    <>{orbs.map(orb => (
      <Checkerball key={orb.key} orb={orb} hovered={orb.key === hoveredKey} selectedColor={color} />
    ))}</>
  )
}
