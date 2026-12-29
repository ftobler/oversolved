// Which dimension the drawing Dimension tool inserts for its picks and the
// cursor, independent of the editor and the drawing session. The pick set is
// classified by the part sketcher's own trigger rule (`dimensionTrigger`) and
// the cursor is judged by the sketcher's own region helpers, so both editors
// infer a dimension the same way; only the mapping onto drawing kinds is here.

import type { DrawingAnchorResult, DrawingAnchorShape } from '@/drawing/engine'
import type { AlongInput, Anchor, AnchorRole, CutPoint as CutPointName, DimKind } from '@/types/generated/drawing'
import { dimensionTrigger } from '@/registry/constraintRegistry'
import { circleDiameterAxisAt, pointDistanceKindAt } from '@/utils/geometry/dimensionPlacementRegion'

/** A placement's kind, with the model direction of a linear dimension or a
 *  linear diameter. */
export interface PlacementKind {
  kind: DimKind
  along?: AlongInput
}

/** Two placement kinds name the same dimension: an unchanged answer keeps
 *  the open preview. */
export function samePlacementKind(a: PlacementKind, b: PlacementKind): boolean {
  if (a.kind !== b.kind) return false
  if (a.along === undefined || b.along === undefined) return a.along === b.along
  if (typeof a.along === 'string' || typeof b.along === 'string') return a.along === b.along
  return a.along.every((value, axis) => Math.abs(value - (b.along as number[])[axis]) <= 1e-12)
}

/** What a picked element is to the inference, the sketcher's entity kinds. */
export type DimensionPickShape = 'point' | 'line' | 'circle' | 'arc'

/** One picked element, in sheet millimetres. */
export interface DrawingDimensionPick {
  anchor: Anchor
  shape: DimensionPickShape
  // A circle or arc seen obliquely (an ellipse on the sheet).
  oblique: boolean
  // The anchor point; a circle's or arc's centre.
  point?: [number, number]
  // A whole line's or a straight outline's or cut edge's two ends.
  span?: [[number, number], [number, number]]
  // A cut edge that the border of a local cut or an end of the section stops: a
  // line without a length.
  trimmed?: boolean
  // A face-on circle's or a sphere outline's radius.
  radius?: number
  // A side outline of a cylinder or cone: two of one face are a diameter apart.
  revolved?: boolean
}

/** Anchor roles that name one point of an element rather than the element. */
const POINT_ROLES: ReadonlySet<string> = new Set(['start', 'end', 'mid', 'center', 'vertex'])

/** A point of a cut edge. Its centre is none: a whole round stands on it. */
type CutPoint = Exclude<CutPointName, 'center'>

/** The point of a cut edge its anchor names; undefined for a whole one and for
 *  every other element. */
export function cutPointOf(role: AnchorRole): CutPoint | undefined {
  const at = typeof role === 'object' && 'section_edge' in role ? role.section_edge.at : undefined
  return at === 'center' ? undefined : at
}

/** A cut edge's role with another point of the same edge, or with none for the
 *  whole one; undefined when the role names something else. */
export function cutEdgeRole(role: AnchorRole, at?: CutPoint): AnchorRole | undefined {
  if (typeof role !== 'object' || !('section_edge' in role)) return undefined
  const { extreme, rank } = role.section_edge
  return {
    section_edge: {
      ...(extreme !== undefined && { extreme }),
      ...(rank !== undefined && { rank }),
      ...(at !== undefined && { at }),
    },
  }
}

/** The sketcher entity kind an anchor pick stands for, or null when the
 *  element is nothing the tool measures. A straight outline is a line, a
 *  sphere's is its circle, and any other outline is a point (it names one
 *  extreme of a face); a cylinder's axis is a line. A straight cut edge is a
 *  line and a cut round answers as an arc or a circle; any other cut curve
 *  offers only its points. */
export function dimensionPickShape(
  result: Pick<DrawingAnchorResult, 'anchor' | 'shape' | 'span' | 'radius'>,
): DimensionPickShape | null {
  const role = result.anchor.role
  if (typeof role === 'string' && POINT_ROLES.has(role)) return 'point'
  if (cutPointOf(role) !== undefined) return 'point'
  switch (result.shape) {
    case 'point':
      return 'point'
    case 'outline':
      if (result.span !== undefined) return 'line'
      return result.radius !== undefined ? 'circle' : 'point'
    case 'line':
    case 'axis':
      return 'line'
    case 'section_edge':
      return result.span !== undefined ? 'line' : null
    case 'circle':
    case 'ellipse':
      return 'circle'
    case 'arc':
    case 'ellipse_arc':
      return 'arc'
    default:
      return null
  }
}

/** A pick the tool can collect, built from the engine's anchor answer. */
export function dimensionPickOf(result: DrawingAnchorResult): DrawingDimensionPick | null {
  const shape = dimensionPickShape(result)
  if (shape === null) return null
  return {
    anchor: result.anchor,
    shape,
    oblique: result.shape === 'ellipse' || result.shape === 'ellipse_arc',
    ...(result.point !== undefined && { point: result.point }),
    ...(result.span !== undefined && { span: result.span }),
    ...(result.trimmed === true && { trimmed: true }),
    ...(result.radius !== undefined && { radius: result.radius }),
    // The engine offers an axis centre mark on exactly these outlines.
    ...(result.shape === 'outline' && result.centre_mark?.role === 'axis' && { revolved: true }),
  }
}

/** Whether one side of a dimension that already has its kind can land on an
 *  element. The kind never follows the pick here, unlike on insertion: a
 *  linear, an aligned and an angle dimension each measure what they measure.
 *  What only the other side can tell, such as two lines that meet, is for the
 *  engine to refuse. `paired` is a diameter across two outlines. */
export function sideTakes(kind: DimKind, paired: boolean, pick: DrawingDimensionPick): boolean {
  switch (kind) {
    case 'linear':
      return pick.shape !== 'line'
    case 'aligned':
      return true
    case 'angle':
      return pick.shape === 'line'
    case 'radius':
    case 'diameter':
      return paired ? pick.revolved === true : pick.shape === 'circle' || pick.shape === 'arc'
  }
}

/** The refusal shown when the user picks an oblique circle or arc for a radial
 *  dimension in a view whose default measures in 2D. */
export function obliqueRadialReject(shape: DrawingAnchorShape | undefined): string | null {
  if (shape !== 'ellipse' && shape !== 'ellipse_arc') return null
  const noun = shape === 'ellipse_arc' ? 'Radius' : 'Diameter'
  return `${noun} needs the circle seen face on in this view`
}

export const CONCENTRIC_REJECT = 'These circles share a centre'
export const COINCIDENT_REJECT = 'These points coincide'
export const SAME_AXIS_REJECT = 'That is the same centre line'
export const SAME_TRIMMED_REJECT = 'The cut does not show all of this edge, so it has no length'

/** How the inference reads the view the picks are in. */
export interface InferenceView {
  // An axonometric view measures in 3D and has no sheet axes worth measuring
  // along; a principal view uses the sketcher's sheet box rule.
  axonometric: boolean
  // The engine's model-aware kind for a point pair (or one line when `b` is
  // absent) at the cursor, asked only in an axonometric view; null while the
  // view has no current projection, which falls back to the sheet rule.
  engineKind?: (a: Anchor, b: Anchor | undefined) => PlacementKind | null
}

/** The inference's answer: a dimension to hang at the cursor (with the
 *  anchors it is built from), a pick set that needs a second element, or a
 *  refusal sentence. */
export type DrawingDimensionInference =
  | { status: 'hang'; kind: PlacementKind; a: Anchor; b?: Anchor }
  | { status: 'wait' }
  | { status: 'refuse'; message: string }

/** Two anchors name the same element in the same role. */
export function sameAnchor(a: Anchor, b: Anchor): boolean {
  return a.ref === b.ref && a.instance === b.instance && JSON.stringify(a.role) === JSON.stringify(b.role)
}

function samePoint(a: readonly [number, number], b: readonly [number, number]): boolean {
  return Math.abs(a[0] - b[0]) <= 1e-6 && Math.abs(a[1] - b[1]) <= 1e-6
}

// How far two lines may lean and still be parallel: the solved poses' noise in
// an assembly, the same margin the engine measures with (`PARALLEL_TOL_RAD`).
const PARALLEL_TOL_RAD = 1e-6

function linesParallel(a: DrawingDimensionPick, b: DrawingDimensionPick): boolean {
  if (a.span === undefined || b.span === undefined) return false
  const da = [a.span[1][0] - a.span[0][0], a.span[1][1] - a.span[0][1]]
  const db = [b.span[1][0] - b.span[0][0], b.span[1][1] - b.span[0][1]]
  const la = Math.hypot(da[0], da[1])
  const lb = Math.hypot(db[0], db[1])
  if (la <= 1e-12 || lb <= 1e-12) return false
  return Math.abs(da[0] * db[1] - da[1] * db[0]) / (la * lb) <= PARALLEL_TOL_RAD
}

/** Whether an anchor is on a thread's major diameter: its arc, or either of its
 *  two lines. */
function onThreadMajor(anchor: Anchor): boolean {
  return typeof anchor.role === 'object' && 'thread' in anchor.role && anchor.role.thread.part !== 'end'
}

/** Whether two parallel outlines are the two sides of one cylinder. */
function acrossOneCylinder(a: DrawingDimensionPick, b: DrawingDimensionPick): boolean {
  return a.revolved === true && b.revolved === true
    && a.anchor.ref === b.anchor.ref && a.anchor.instance === b.anchor.instance
}

/**
 * The dimension a pick set names with the text at `cursor` (sheet mm):
 *
 * | Picks | Dimension |
 * |---|---|
 * | line | box rule over its ends: linear along sheet x / y, else aligned |
 * | arc | radius |
 * | circle | diameter: radial over it or in a corner, linear along sheet x above or below, along sheet y beside |
 * | point | none yet: wait for a second element |
 * | two points, point + circle, two circles | box rule between the points (circles by their centres) |
 * | both side outlines of one cylinder | diameter |
 * | two lines | angle, or aligned (their distance) when parallel |
 * | point + line, circle + line | aligned (perpendicular distance, a circle by its centre) |
 * | the same element twice | as that element alone |
 * | a thread's major line, or both of them | diameter, which prints the thread |
 *
 * In an axonometric view the engine's model-axis scoring replaces the sheet
 * box rule, and a circle keeps its radial diameter.
 *
 * A centre mark counts as the point or the line it is drawn on. A centre line
 * has no length: alone it waits like a point, and twice it is refused. So does
 * a cut edge that the border of a local cut or an end of the section stops.
 */
export function inferDrawingDimension(
  picks: readonly DrawingDimensionPick[],
  cursor: readonly [number, number],
  view: InferenceView,
): DrawingDimensionInference {
  const keyed = picks.map(pick => ({
    isVertex: pick.shape === 'point',
    // Both major lines of one thread are the same diameter.
    target: JSON.stringify([
      pick.anchor.ref,
      pick.anchor.instance ?? null,
      onThreadMajor(pick.anchor) ? 'thread' : pick.anchor.role,
    ]),
    entityKind: pick.shape === 'point' ? null : pick.shape,
  }))
  const trigger = dimensionTrigger(keyed)
  if (trigger === null) return { status: 'wait' }
  const [first, second] = picks

  // The box rule between two sheet points, or the engine's answer for the
  // same anchors in an axonometric view.
  const pair = (
    pa: [number, number] | undefined,
    pb: [number, number] | undefined,
    a: Anchor,
    b: Anchor | undefined,
  ): PlacementKind => {
    if (view.axonometric) {
      const engine = view.engineKind?.(a, b)
      if (engine) return engine
    }
    if (pa === undefined || pb === undefined) return { kind: 'aligned' }
    const region = pointDistanceKindAt(pa, pb, cursor)
    if (region === 'point_distance_x') return { kind: 'linear', along: 'view_x' }
    if (region === 'point_distance_y') return { kind: 'linear', along: 'view_y' }
    return { kind: 'aligned' }
  }
  const hang = (kind: PlacementKind, b?: Anchor): DrawingDimensionInference =>
    ({ status: 'hang', kind, a: first.anchor, ...(b !== undefined && { b }) })

  // A line without a length measures nothing alone.
  if (trigger.type === 'single_entity' && (first.anchor.role === 'axis' || first.trimmed === true)) {
    if (second === undefined) return { status: 'wait' }
    return { status: 'refuse', message: first.trimmed === true ? SAME_TRIMMED_REJECT : SAME_AXIS_REJECT }
  }
  if (trigger.type === 'single_entity') {
    if (trigger.entityKind === 'line') {
      if (onThreadMajor(first.anchor)) return hang({ kind: 'diameter' })
      return hang(pair(first.span?.[0], first.span?.[1], first.anchor, undefined))
    }
    // A radial dimension on an oblique circle reads its true size only in a
    // view that measures in 3D.
    if (first.oblique && !view.axonometric) {
      const refusal = obliqueRadialReject(trigger.entityKind === 'arc' ? 'ellipse_arc' : 'ellipse')
      return { status: 'refuse', message: refusal ?? 'That circle cannot be dimensioned here.' }
    }
    if (trigger.entityKind === 'arc') return hang({ kind: 'radius' })
    if (!view.axonometric && first.point !== undefined && first.radius !== undefined) {
      const axis = circleDiameterAxisAt(first.point, first.radius, cursor)
      if (axis !== undefined) return hang({ kind: 'diameter', along: axis === 'x' ? 'view_x' : 'view_y' })
    }
    return hang({ kind: 'diameter' })
  }

  if (second === undefined) return { status: 'wait' }
  // The same point twice, or two points one over the other in a view that
  // measures in its plane, would hang a zero. An axonometric view keeps a
  // pair that only lines up on paper: it differs in depth.
  const coincident = sameAnchor(first.anchor, second.anchor)
    || (!view.axonometric && first.point !== undefined && second.point !== undefined
      && samePoint(first.point, second.point))
  switch (trigger.type) {
    case 'two_vertices':
    case 'point_and_curve':
      if (coincident) return { status: 'refuse', message: COINCIDENT_REJECT }
      return hang(pair(first.point, second.point, first.anchor, second.anchor), second.anchor)
    case 'two_lines':
      if (!linesParallel(first, second)) return hang({ kind: 'angle' }, second.anchor)
      return hang({ kind: acrossOneCylinder(first, second) ? 'diameter' : 'aligned' }, second.anchor)
    case 'two_curves':
      // Two circles dimension their centres (user decision 2026-12-21); a
      // shared centre has nothing to measure.
      if (first.point !== undefined && second.point !== undefined && samePoint(first.point, second.point)) {
        return { status: 'refuse', message: CONCENTRIC_REJECT }
      }
      return hang(pair(first.point, second.point, first.anchor, second.anchor), second.anchor)
    default:
      // A line and a point, or a line and a circle by its centre.
      return hang({ kind: 'aligned' }, second.anchor)
  }
}
