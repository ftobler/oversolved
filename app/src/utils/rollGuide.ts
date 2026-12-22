// The roll-guide arrow for an open or selected `fixed` mate (Stage 3 of mate-roll-angle):
// an arc from the mate's zero roll out to the currently authored
// `angle`, traced about the mate's shared axis at ref_a's anchor point.
//
// Pure: no three.js, no store. Zero is ref A's own `x_axis`, the canonical
// perpendicular the solver measures roll from (utils/mateOrientation.ts), so on a
// solved mate the arc ends on B's `x_axis`, the direction of the flip axis
// (utils/flipAxis.ts).

import { cross, dot, normalize } from '@/utils/gizmoMath'
import type { Vec3 } from '@/utils/transform3d'

export interface RollGuide {
  point: Vec3
  // World-space polyline from zero roll to `angleDeg`, inclusive of both ends.
  arc: Vec3[]
  // The arc's far end -- where a guide arrowhead would sit.
  tip: Vec3
}

const SEGMENTS_PER_TURN = 24

/**
 * `angleDeg` may be any finite value; the arc simply winds past a full turn if
 * asked to. The editor authors it in [0, 360), so a quarter turn back from zero
 * draws as the long way round (270) rather than as a short -90 arc: that is the
 * authored number made visible, not a bug. A degenerate axis, or an `xAxis`
 * running along it, yields no guide rather than NaN points.
 */
export function buildRollGuide(
  point: Vec3,
  axis: Vec3,
  xAxis: Vec3,
  angleDeg: number,
  radius: number,
): RollGuide | null {
  const primary = normalize(axis)
  if (!primary || !Number.isFinite(angleDeg)) return null

  const along = dot(xAxis, primary)
  const zero = normalize([
    xAxis[0] - along * primary[0],
    xAxis[1] - along * primary[1],
    xAxis[2] - along * primary[2],
  ])
  if (!zero) return null
  const perp = cross(primary, zero)

  const rad = (angleDeg * Math.PI) / 180
  const steps = Math.max(1, Math.round((SEGMENTS_PER_TURN * Math.abs(angleDeg)) / 360))

  const arc: Vec3[] = []
  for (let i = 0; i <= steps; i++) {
    const t = (rad * i) / steps
    const c = Math.cos(t)
    const s = Math.sin(t)
    const dir: Vec3 = [
      zero[0] * c + perp[0] * s,
      zero[1] * c + perp[1] * s,
      zero[2] * c + perp[2] * s,
    ]
    arc.push([point[0] + dir[0] * radius, point[1] + dir[1] * radius, point[2] + dir[2] * radius])
  }

  return { point, arc, tip: arc[arc.length - 1] }
}
