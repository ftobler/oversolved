// The operand sides a sketch constraint can name, shared by the mutation-time
// guard and the solver lowering. `colinear` is one of the kinds whose accepted
// shapes depend on what its two operands are (two lines, or a point and a
// line), so the applier, the drive rule and partDocToSketches must classify the
// same picks the same way or a document could store a shape the lowering drops.

import { resolveVertexRef } from '@/types/vertexRef'

/** Why a `colinear` operand pair has no solver row, or null when it lowers.
 *  The reason is the sentence the sketch warning and the drive refusal carry. */
export const COLINEAR_SHAPE_REASON = 'colinear needs two lines or a point and a line'

export type ConstraintOperandSide = 'line' | 'point' | 'rim' | 'curve' | 'unresolved'

/** The side a whole entity of `kind` names. */
export function wholeEntitySide(kind: string | undefined): ConstraintOperandSide {
  if (kind === 'line' || kind === 'point') return kind
  return kind === 'circle' || kind === 'arc' ? 'rim' : 'curve'
}

/**
 * Which side one operand of a `colinear` or a distance names.
 *
 * - `line`: a bare line ref. The solver's collinear arm reads two of these as
 *   parallel plus one start on the other's line.
 * - `point`: a vertex of any entity, a bare point entity, the projected origin,
 *   or an `{external_xy}` ref. The solver reads it through `point()`.
 * - `rim`: a bare circle or arc, which a distance measures at its rim.
 * - `curve`: a bare ellipse or spline. A colinear refuses both kinds of curve:
 *   the solver would silently read the centre as a point (its coincident
 *   fallback), which is not what a colinear between a curve and a line means.
 * - `unresolved`: not a ref this sketch holds. The lowering reports it as a
 *   stale reference; it is not a shape error.
 */
export function constraintOperandSide(
  ref: unknown,
  entityIds: ReadonlySet<string>,
  kindById: ReadonlyMap<string, string>,
): ConstraintOperandSide {
  if (ref === '@builtin_origin') return 'point'
  if (ref !== null && typeof ref === 'object' && Array.isArray((ref as { external_xy?: unknown }).external_xy)) {
    return 'point'
  }
  const resolved = resolveVertexRef(entityIds, ref)
  if (!resolved) return 'unresolved'
  if (resolved.point !== undefined) return 'point'
  return wholeEntitySide(kindById.get(resolved.entity))
}

/**
 * The reason a `colinear` pair cannot become a solver row, or null when it can.
 * A missing operand has no row at all (the solver's coincident guard returns
 * early), so it is refused like a bad shape rather than authored to vanish. An
 * `unresolved` operand passes here so the stale-ref path owns its reason.
 *
 * `sideOf` normalises one operand to its side: the lowering and the applier
 * hand in the document's stored refs, while the drive rule sees the step's
 * target spellings.
 */
export function colinearShapeProblem(
  a: unknown,
  b: unknown,
  sideOf: (operand: unknown) => ConstraintOperandSide,
): string | null {
  if (a === undefined || a === null || b === undefined || b === null) return COLINEAR_SHAPE_REASON
  const sideA = sideOf(a)
  const sideB = sideOf(b)
  if (sideA === 'unresolved' || sideB === 'unresolved') return null
  if ([sideA, sideB].some(side => side === 'curve' || side === 'rim')) return COLINEAR_SHAPE_REASON
  if (sideA === 'point' && sideB === 'point') return COLINEAR_SHAPE_REASON
  return null
}

/** Why a distance pair has no solver row. Each is the add-time refusal and the
 *  dropped-row sentence. */
export const LINE_DISTANCE_SHAPE_REASON = 'line distance needs a whole line; use a point distance instead'
export const CURVE_DISTANCE_REASON = 'a distance cannot be measured to a whole ellipse or spline; use one of its points'
export const AXIS_DISTANCE_REASON =
  'a horizontal or vertical distance needs two points; use the center of a circle or arc'

/**
 * The reason a distance pair cannot become a solver row, or null when it can
 * (or `kind` is no pair distance). A whole circle or arc means its rim, which
 * the euclidean and the line distance measure; the axis distances run between
 * points only, and no distance leads to a whole ellipse or spline. A line
 * distance measures from a line, so one operand must name a whole line rather
 * than a point of one. A missing operand is the count rule's concern and an
 * `unresolved` one the stale-ref path's, so both pass here.
 */
export function distanceShapeProblem(
  kind: string,
  a: unknown,
  b: unknown,
  sideOf: (operand: unknown) => ConstraintOperandSide,
): string | null {
  const axis = kind === 'point_distance_x' || kind === 'point_distance_y'
  if (!axis && kind !== 'point_distance' && kind !== 'line_distance') return null
  if (a == null || b == null) return null
  const sides = [sideOf(a), sideOf(b)]
  if (sides.includes('unresolved')) return null
  if (kind === 'line_distance' && !sides.includes('line')) return LINE_DISTANCE_SHAPE_REASON
  if (sides.includes('curve')) return CURVE_DISTANCE_REASON
  return axis && sides.includes('rim') ? AXIS_DISTANCE_REASON : null
}

/** How many of a distance's two operands are measured at a rim. */
export function rimCount(a: unknown, b: unknown, sideOf: (operand: unknown) => ConstraintOperandSide): number {
  return [a, b].filter(operand => sideOf(operand) === 'rim').length
}

/** `rimCount` of a row as the document stores it. */
export function storedRimCount(
  sketch: { entities?: readonly { id: string; kind: string }[] } | undefined,
  row: { a?: unknown; b?: unknown },
): number {
  const entities = sketch?.entities ?? []
  const ids = new Set(entities.map(e => e.id))
  const kindById = new Map(entities.map(e => [e.id, e.kind]))
  return rimCount(row.a, row.b, ref => constraintOperandSide(ref, ids, kindById))
}
