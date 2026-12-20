// The stable start/end rule for an edge flange's picked outline edge. OCC's
// edge parameter direction can flip after an unrelated rebuild, which would
// silently swap the offsets. Instead we orient the edge along the panel outline
// walked counter-clockwise seen from the A skin: the recognized panel loops are
// already CCW in the panel's flat frame, so matching the edge's projected
// endpoints against a loop line fixes the start end from the model alone.

import type { FlatCurve, FlatLoop, Rigid3, Vec3 } from './sheetTypes'

export interface OutlinePanel {
  to_flat: Rigid3
  loops: FlatLoop[]
}

function toFlat2(panel: OutlinePanel, p: Vec3): [number, number] {
  const r = panel.to_flat.rot
  const t = panel.to_flat.trans
  return [
    r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + t[0],
    r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + t[1],
  ]
}

function lineEnds(curve: FlatCurve): [[number, number], [number, number]] | null {
  return curve.kind === 'line' ? [curve.a, curve.b] : null
}

function dist2(a: [number, number], b: [number, number]): number {
  const dx = a[0] - b[0]
  const dy = a[1] - b[1]
  return dx * dx + dy * dy
}

// The projected endpoints are the loop vertices to within solver precision; a
// tolerance keeps a coincident wrong loop line from winning.
const MATCH_TOLERANCE_SQ = 1e-6

/** Orient `p0`, `p1` along the panel's counter-clockwise outline: the vertex
 *  the outline reaches first is `start`. Null when no loop line matches. */
export function outlineStartEnd(
  panel: OutlinePanel,
  p0: Vec3,
  p1: Vec3,
): { start: Vec3; end: Vec3 } | null {
  const f0 = toFlat2(panel, p0)
  const f1 = toFlat2(panel, p1)
  let best: { reversed: boolean; error: number } | null = null
  for (const loop of panel.loops) {
    for (const curve of loop) {
      const ends = lineEnds(curve)
      if (ends === null) continue
      const forward = Math.max(dist2(ends[0], f0), dist2(ends[1], f1))
      const reversed = Math.max(dist2(ends[0], f1), dist2(ends[1], f0))
      if (best === null || forward < best.error) best = { reversed: false, error: forward }
      if (reversed < best.error) best = { reversed: true, error: reversed }
    }
  }
  if (best === null || best.error > MATCH_TOLERANCE_SQ) return null
  return best.reversed ? { start: p1, end: p0 } : { start: p0, end: p1 }
}
