/**
 * The DVP arc contract: a circle piece (`curve` 1, params
 * `cx, cy, r, a0, a1`) and an ellipse piece (`curve` 2, params
 * `cx, cy, a, b, rotation, t0, t1`) run counter-clockwise from the first angle
 * to the second, so `a1 >= a0`.
 *
 * The HLR helper writes `a0, a0 + sweep` with the sweep signed by the projected
 * conic's own sense: a conic whose 3D axis points away from the viewer arrives
 * clockwise (`a1 < a0`). Every DVP reader normalises with a counter-clockwise
 * `rem_euclid` sweep, which turned such a piece into its complement. A piece's
 * direction carries no meaning in a view (visibility and source identity are
 * per piece), so swapping the pair loses nothing and gives one canonical form
 * at the boundary instead of teaching five readers a signed sweep.
 */
export function canonicalArcParams(curve: number, params: number[]): number[] {
  const first = curve === 1 ? 3 : curve === 2 ? 5 : -1
  if (first < 0) return params
  const start = params[first]
  const end = params[first + 1]
  if (end >= start) return params
  const out = params.slice()
  out[first] = end
  out[first + 1] = start
  return out
}
