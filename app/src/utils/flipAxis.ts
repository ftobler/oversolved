// The line a mate's Flip turns the part about.
//
// The solver holds `axis_A = s * axis_B` (s = -1 when flipped) plus the authored
// roll between the two anchors' canonical perpendiculars. The roll reads the
// same with either sign, so B's `x_axis` keeps its world direction across a
// toggle and Flip is exactly a half turn about the line through B's anchor along
// B's `x_axis`. That line is the same before and after the toggle, whichever
// part moves and with an offset too, so the pose on screen is enough to draw it.
//
// Pure: no three.js, no store. The gizmo only draws what this returns.

import type { MateFeatureDef } from '@/types/cad'
import {
  refFrame, refHasFrameAxis, type AnchorDescriptorTable, type AnchorTable,
} from '@/utils/anchorGizmos'
import { cross, dot, normalize } from '@/utils/gizmoMath'
import { mateHasFlipAxis } from '@/utils/mateKinds'
import type { Vec3 } from '@/utils/transform3d'

export interface FlipAxis {
  // B's anchor, which the half turn leaves in place.
  point: Vec3
  // Unit direction of the line the half turn is about.
  direction: Vec3
  // Unit direction the half turn reverses: B's own axis, square to `direction`.
  normal: Vec3
}

/**
 * The flip axis of a mate at the posed anchors, or null when there is none to
 * draw: a kind whose roll is free (its half turn has no fixed line, so a drawn
 * one would be wrong), a reference that does not resolve, or a point without an
 * axis, which the solve refuses on these kinds and whose placeholder frame means
 * nothing.
 */
export function mateFlipAxis(
  mate: Pick<MateFeatureDef, 'kind' | 'angle' | 'ref_a' | 'ref_b'> | undefined,
  anchors: Readonly<AnchorTable>,
  descriptors?: Readonly<AnchorDescriptorTable>,
): FlipAxis | null {
  if (!mate || !mateHasFlipAxis(mate)) return null
  if (!refHasFrameAxis(anchors, mate.ref_a, descriptors)) return null
  if (!refHasFrameAxis(anchors, mate.ref_b, descriptors)) return null
  const frame = refFrame(anchors, mate.ref_b, descriptors)
  if (!frame?.x_axis) return null
  const direction = normalize([...frame.x_axis] as Vec3)
  const normal = normalize([...frame.axis] as Vec3)
  if (!direction || !normal) return null
  return { point: [...frame.point] as Vec3, direction, normal }
}

export interface FlipAxisMark {
  line: [Vec3, Vec3]
  // Half circle around the line's far end, inclusive of both ends.
  arc: Vec3[]
  // The arrowhead at the arc's last point: barb, tip, barb.
  head: [Vec3, Vec3, Vec3]
}

const ARC_STEPS = 12
const HEAD_SCALE = 0.55

/**
 * The drawn mark about the local origin: the line `halfLength` both ways, and a
 * half-circle arrow of `arrowRadius` around its positive end. The arc starts on
 * the side B's axis points to and ends on the opposite one, so it traces what
 * Flip does to that axis. Null when `normal` runs along the line.
 */
export function buildFlipAxisMark(
  axis: Pick<FlipAxis, 'direction' | 'normal'>,
  halfLength: number,
  arrowRadius: number,
): FlipAxisMark | null {
  const d = normalize(axis.direction)
  if (!d) return null
  const along = dot(axis.normal, d)
  const u = normalize([
    axis.normal[0] - along * d[0],
    axis.normal[1] - along * d[1],
    axis.normal[2] - along * d[2],
  ])
  if (!u) return null
  const w = cross(d, u)

  // A point near the line's far end, in the plane square to the line.
  const at = (cu: number, cw: number): Vec3 => [
    d[0] * halfLength + (u[0] * cu + w[0] * cw) * arrowRadius,
    d[1] * halfLength + (u[1] * cu + w[1] * cw) * arrowRadius,
    d[2] * halfLength + (u[2] * cu + w[2] * cw) * arrowRadius,
  ]

  const arc: Vec3[] = []
  for (let i = 0; i <= ARC_STEPS; i++) {
    const t = (Math.PI * i) / ARC_STEPS
    arc.push(at(Math.cos(t), Math.sin(t)))
  }
  // The arc arrives at -u travelling along -w, so both barbs lie back along +w.
  const spread = HEAD_SCALE * 0.6
  const head: [Vec3, Vec3, Vec3] = [
    at(-1 - spread, HEAD_SCALE), arc[ARC_STEPS], at(-1 + spread, HEAD_SCALE),
  ]
  return {
    line: [
      [-d[0] * halfLength, -d[1] * halfLength, -d[2] * halfLength],
      [d[0] * halfLength, d[1] * halfLength, d[2] * halfLength],
    ],
    arc,
    head,
  }
}
