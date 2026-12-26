// Which entity kinds a constraint kind can take, at the boundary where an
// authored row is judged against the kind its target currently has.
//
// Two tables, one judgement. The registry's `entityKindGroups` is the editor
// command's own pre-check; the action matrix pins the picks that pre-check
// refuses, so widening it is a deliberate editor change (concentric gained the
// ellipse in this branch). The solve boundary needs a wider table and keeps it
// here: it also judges the kinds whose `apply_<kind>` command never had a
// pre-check (a length on an arc, a diameter on a line) and the rows those
// commands authored before this rule existed.
//
// `addConstraintProblem` refuses a new pick with this sentence and
// `partDocToSketches` drops an authored row with the same one, so a pick refused
// at add time is one the solve would ignore. The two do not always see the same
// kind: add time reads the kind the document DECLARES, the lowering the kind the
// solve RESOLVES (threaded through `SketchProjectionFacts`; a projected entity
// can be a declared circle and a resolved ellipse), and the write-back adopts
// the resolved kind on the row afterwards. A row authored on the declared kind
// can therefore still be dropped by the solve, which is the reporting path this
// rule exists for.

import { CONSTRAINT_BY_KIND } from '@/registry/constraintRegistry'

/**
 * Where an operand came from in the constraint row. The overloaded horizontal
 * and vertical take one line in `target`, or two points in `a`/`b`, so each form
 * is judged against its own group. `operand` is any other slot (the `line`/`arc`
 * of a tangent or midpoint, a locus in a `dock` lowering).
 */
export type ConstraintOperandRole = 'target' | 'a' | 'b' | 'operand'

/** One whole-entity operand of a constraint, with the field it came from. */
export interface ConstraintKindOperand {
  role: ConstraintOperandRole
  kind: string
}

/**
 * The operand-kind pairs a tangent admits, in either order: a line against a
 * circle, arc, ellipse or spline; a circle or arc against another circle, arc
 * or spline; and a spline against another spline. The pair alone is not enough
 * for a spline: it also needs a coincident pinning its end (or, against a
 * line, a line endpoint onto the spline), which the solver judges once the row
 * exists (the coincident may be authored after the tangent). Keep this table
 * in step with `tangent_pair_kinds_admitted` in
 * sketch-solver/src/residuals/geom.rs.
 */
export const TANGENT_KIND_PAIRS: readonly (readonly [string, string])[] = [
  ['line', 'circle'],
  ['line', 'arc'],
  ['line', 'ellipse'],
  ['line', 'spline'],
  ['line', 'fit_spline'],
  ['circle', 'arc'],
  ['circle', 'circle'],
  ['arc', 'arc'],
  ['circle', 'spline'],
  ['circle', 'fit_spline'],
  ['arc', 'spline'],
  ['arc', 'fit_spline'],
  ['spline', 'spline'],
  ['spline', 'fit_spline'],
  ['fit_spline', 'fit_spline'],
]

const TANGENT_PAIR_KEYS: ReadonlySet<string> = new Set(
  TANGENT_KIND_PAIRS.flatMap(([a, b]) => [`${a}|${b}`, `${b}|${a}`]),
)

/** True when the unordered kind pair is one a tangent can represent. */
export function tangentKindsAdmitted(a: string, b: string): boolean {
  return TANGENT_PAIR_KEYS.has(`${a}|${b}`)
}

/**
 * Why a tangent cannot take exactly these whole-entity kinds, or null. A
 * tangent is heterogeneous by design, so it cannot be a flat
 * `entityKindGroups` list: its accepted pair set is not "all operands in one
 * group".
 */
export function tangentKindProblem(kinds: readonly string[]): string | null {
  if (kinds.length !== 2) return null
  if (tangentKindsAdmitted(kinds[0], kinds[1])) return null
  return `tangent does not apply to ${[...new Set(kinds)].join(' and ')}`
}

/**
 * The dropped-constraint reason for a spline tangent the solve ignored because
 * no coincident pins its end. It is a shape the kind pair admits but the
 * solver has no free form for; the authored row stays in the document so adding
 * the coincident later revives it.
 */
export function tangentNeedsSharedEndpointReason(partner: string): string {
  const article = partner === 'arc' || partner === 'ellipse' ? 'an' : 'a'
  return `tangent between ${article} ${partner} and a spline needs a shared endpoint `
    + "(a coincident at the spline's start or end)"
}

/**
 * The dropped-constraint reason for a line/spline tangent the solve ignored: a
 * spline has no closed-form distance, so nothing places the row until a
 * coincident pins where the two touch. Unlike a curve partner, a line endpoint
 * on the spline itself is enough (the tangency is then read at that point).
 */
export function lineSplineTangentNeedsContactReason(): string {
  return 'tangent between a line and a spline needs a coincident where they touch '
    + "(a line endpoint on the spline, or the spline's start or end)"
}

/**
 * The kinds whose operand kinds no registry `entityKindGroups` entry names.
 * Every key is a registry constraint kind, and none may shadow a registry group
 * (the test checks both): where the registry speaks, its entry is the judgement
 * spelled beside the constraint, and duplicating it here would let the two drift.
 */
export const SOLVE_BOUNDARY_KIND_GROUPS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  horizontal: [['line']],  // the target form needs a line; the a/b pair is judged as points
  vertical: [['line']],  // same overload: one line in target, two points in a/b
  length: [['line']],  // params 0..3 are endpoints only on a line
  radius: [['arc', 'circle']],  // both store the radius at param 2
  diameter: [['arc', 'circle']],  // twice the radius at param 2
  angle: [['line']],  // both operands are measured as endpoint directions
  radius_difference: [['arc', 'circle']],  // the gap between two radii
}

/**
 * The overloaded kinds: `target` is the one-entity form (a line), `a`/`b` the
 * two-point form. The pair is judged against points, because the solver resolves
 * it through `point()`, where a whole point entity IS the point. A whole
 * non-point entity in the pair is the degenerate single-sub-point pick that
 * `dropDeadAxisConstraints` prunes, so it is refused here too.
 */
const OVERLOADED_AXIS_KINDS: ReadonlySet<string> = new Set(['horizontal', 'vertical'])
const AXIS_PAIR_KIND_GROUPS: readonly (readonly string[])[] = [['point']]

/** The groups a constraint kind accepts at the solve boundary: the registry's
 *  entry where it has one, the boundary table otherwise. */
export function constraintEntityKindGroups(
  kind: string,
): readonly (readonly string[])[] | undefined {
  return CONSTRAINT_BY_KIND.get(kind)?.entityKindGroups ?? SOLVE_BOUNDARY_KIND_GROUPS[kind]
}

/**
 * Why `kind` cannot take exactly these whole-entity operands, or null when it
 * can. Only operands that name a WHOLE entity are passed (a vertex, the origin
 * and an unmaterialized handle are point operands); every one of them must fall
 * in one common group. The overloaded horizontal/vertical are the exception:
 * their `target` form and their `a`/`b` pair are judged separately, because the
 * pair is two points and the target one line.
 *
 * The sentence is the `dropped_constraints` reason and the add-time refusal, so a
 * script can recognise the row a later solve ignores. It names the operands'
 * current kinds rather than the kind they were authored for: that is the rule
 * that re-validates the rows on a projected entity after its kind changes.
 *
 * An empty list or a constraint without groups is not a refusal: a coincident on
 * two vertices still lowers, and the heterogeneous and role-dependent
 * constraints (tangent, normal, midpoint) gate their own kinds in the solver;
 * a line_distance is judged by `lineDistanceShapeProblem`.
 */
export function constraintEntityKindProblem(
  kind: string,
  operands: readonly ConstraintKindOperand[],
): string | null {
  // A tangent is a heterogeneous pair: its accepted combinations are the pair
  // table, not "every operand in one common group". Judge only the two-whole-
  // entity form; a point pick is the shape rule's concern and the solver drops
  // a row it cannot read.
  if (kind === 'tangent') {
    return tangentKindProblem(operands.map(operand => operand.kind))
  }
  const groups = constraintEntityKindGroups(kind)
  if (!groups || operands.length === 0) return null
  const verdict = (
    judged: readonly ConstraintKindOperand[],
    against: readonly (readonly string[])[] = groups,
  ): string | null => {
    if (judged.length === 0) return null
    if (against.some(group => judged.every(operand => group.includes(operand.kind)))) return null
    return `${kind} does not apply to ${[...new Set(judged.map(operand => operand.kind))].join(' and ')}`
  }
  if (OVERLOADED_AXIS_KINDS.has(kind)) {
    // Judge each form by its own role: the target form is a line, every other
    // operand is a point of the pair. A stray extra operand is judged there too,
    // so a third slot can never be silently dropped. An empty side is not a
    // refusal (the shape rules own a missing or over-long pick).
    const targetProblem = verdict(operands.filter(operand => operand.role === 'target'))
    if (targetProblem !== null) return targetProblem
    return verdict(
      operands.filter(operand => operand.role !== 'target'),
      AXIS_PAIR_KIND_GROUPS,
    )
  }
  return verdict(operands)
}
