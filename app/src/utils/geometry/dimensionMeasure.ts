// PURE LOGIC -- no Three.js, no React, no imports from geometryMapping.
//
// The geometric measurement behind a dimension render. Kept apart from both its
// producers so the dialog pre-fill and a driven dimension's solve-time label
// cannot drift: they both measure the same four render points with one rule.
import type {
  ConstraintRender, DimLinearRender, DimRadiusRender, DimDiameterRender, DimAngleRender,
} from '@/types/cad'

const DEG = 180 / Math.PI

/** The number a dimension measures from its solved render geometry, or null for
 *  a render that is not a dimension. Angles are the unsigned angle between the
 *  two direction vectors in [0, 180], the same number the solver stores. */
export function dimensionValueFromRender(render: ConstraintRender): number | null {
  if (render.kind === 'dim_linear' || render.kind === 'dim_radius' || render.kind === 'dim_diameter') {
    const r = render as DimLinearRender | DimRadiusRender | DimDiameterRender
    const value = Math.hypot(r.p2[0] - r.p1[0], r.p2[1] - r.p1[1])
    return Number.isFinite(value) ? value : null
  }
  if (render.kind === 'dim_angle') {
    const r = render as DimAngleRender
    const d1x = r.p2[0] - r.p1[0]
    const d1y = r.p2[1] - r.p1[1]
    const d2x = r.p4[0] - r.p3[0]
    const d2y = r.p4[1] - r.p3[1]
    const value = Math.atan2(Math.abs(d1x * d2y - d1y * d2x), d1x * d2x + d1y * d2y) * DEG
    return Number.isFinite(value) ? value : null
  }
  return null
}

/** The label text for a dimension: `name = 7` when named, with a driven
 *  reference keeping its drafting parentheses `(name = 7)`. */
export function dimensionLabelText(
  name: string | undefined,
  valueText: string,
  driven: boolean,
): string {
  const trimmed = name?.trim() ?? ''
  const named = trimmed === '' ? valueText : `${trimmed} = ${valueText}`
  return driven ? `(${named})` : named
}

/**
 * The number the label shows for a solved dimension render. All kinds show the
 * render value except an angle flagged into a supplement wedge, which shows
 * 180 - theta. That is the number an angle row stores, so a caller hands it to
 * `set_constraint_driven` or a value editor as is; raw theta would restate the
 * row in the other wedge pair.
 */
export function displayedDimensionValue(render: ConstraintRender): number | null {
  if (!('value' in render) || typeof render.value !== 'number') return null
  if (render.kind === 'dim_angle') {
    const r = render as DimAngleRender
    return r.supplement === true ? 180 - r.value : r.value
  }
  return render.value
}
