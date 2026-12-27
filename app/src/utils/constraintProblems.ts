// The constraint shapes a sketch cannot author, in one place so the applier and
// the drive value rule refuse the same pick with the same sentence. `warn` is a
// console warning in DEV and silent otherwise, so a refusal only exists to a
// headless caller if the rule that refuses can also name it. The applier calls
// this before it writes anything; the drive rule calls it with or without the
// live document, judging the shapes only when it can read the entity kinds.
import type { PartConstraint, SketchFeature } from '@/types/cad'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { resolveVertexRef } from '@/types/vertexRef'
import { entityPointKeys } from '@/registry/entityRegistry'
import { CONSTRAINT_BY_KIND, constraintOperandProblem } from '@/registry/constraintRegistry'
import { classifyBrepOperand } from '@/tools/operandProjection'
import { emitWire, local } from '@/utils/query'
import {
  constraintEntityKindProblem,
  tangentKindProblem,
  type ConstraintKindOperand,
  type ConstraintOperandRole,
} from './constraintApplicability'
import { pointDistanceZeroProblem, round } from './yamlMutations/helpers'
import { dimensionSizeProblem } from './entitySizeProblems'
import {
  constraintDisplayName,
  entityDisplayName,
  featureDisplayName,
  positionWord,
  type NamingRow,
  type SketchNamingSource,
} from '@/utils/core/displayNames'
import {
  COLINEAR_SHAPE_REASON,
  colinearShapeProblem,
  constraintOperandSide,
  distanceShapeProblem,
  rimCount,
  type ConstraintOperandSide,
} from './constraintOperands'

/** What one target spelling names, for the kinds whose accepted shape depends on
 *  its operands. A whole circle, arc, ellipse or spline is `curve`: the solver
 *  would read its centre in a point slot, which is not a point the author picked
 *  (a colinear of a curve and a line has no row, and the midpoint of a curve is
 *  not an expressible pick). `unresolved` is a ref this sketch does not hold, or
 *  an inferred (`dock:`/`isect:`) handle that only materializes in the applier;
 *  the shape rules pass it so the applier, which can materialize, decides. */
export type ConstraintTargetSide = ConstraintOperandSide  // 'line' | 'point' | 'rim' | 'curve' | 'unresolved'

/**
 * Classify one constraint target by what it names rather than by its prefix.
 * `$<entityId>` is the document's stored form, the explicit `entity:`/
 * `vertex:` forms name the sketch too, and `@builtin_origin` is the builtin
 * point the catalog promises. A vertex key is always a point; a whole entity is
 * classified by its kind. This is the resolver `canonicalLineDistanceTargets`
 * already uses in the applier.
 */
export function constraintTargetSide(
  target: string,
  featureId: string,
  entityIds: ReadonlySet<string>,
  kindById: ReadonlyMap<string, string>,
): ConstraintTargetSide {
  if (target === '@builtin_origin') return 'point'
  if (target.startsWith('$')) return constraintOperandSide(target, entityIds, kindById)
  const parts = target.split(':')
  if (parts[0] === 'entity' && parts[1] === featureId) {
    return constraintOperandSide({ entity: parts[2] }, entityIds, kindById)
  }
  if (parts[0] === 'vertex' && parts[1] === featureId) return 'point'
  return 'unresolved'
}

/**
 * One constraint operand as the B-rep applicability rule sees it. `kind` is the
 * body operand's PROJECTED kind (the kind the edge will have in this sketch: a
 * tilted circle is an ellipse), or a sketch entity's own kind / `point` for a
 * vertex. `degenerate` is the end-on body line the projection would collapse to
 * a point.
 */
export interface ConstraintBrepOperand {
  source: 'sketch' | 'body'
  kind: string
  degenerate?: boolean
}

/** Kinds that occupy a curve slot rather than a point slot. */
function isCurveOperandKind(kind: string): boolean {
  return kind === 'line' || kind === 'circle' || kind === 'arc' || kind === 'ellipse'
    || kind === 'spline' || kind === 'fit_spline'
}

const ALL_PART_SENTENCE = 'Both picks are body geometry; nothing in the sketch would move.'

/**
 * Why a body (B-rep) operand set cannot be used by `kind`, or null. A body
 * operand is a projection, so the solve pins it: the rule refuses the kinds
 * that would have nothing free to move (two body picks, a lone body edge for a
 * single-operand kind) and the shapes the pick-time projected kind makes
 * degenerate (a tilted circle that becomes an ellipse for equal, a line seen
 * end-on for the directional kinds).
 *
 * This is one pure rule, read by the editor command before it plans a
 * projection, by the authoring probe's caller, and by the drive's operand
 * expansion, so the three cannot disagree about a pick. It judges shapes the
 * solver would have no row for; the arity and per-kind shape rules stay in
 * `addConstraintProblem`, which runs after it.
 */
export function brepOperandProblem(
  kind: string,
  operands: readonly ConstraintBrepOperand[],
): string | null {
  const projectedParts = operands.filter(operand => operand.source === 'body')
  if (projectedParts.length === 0) return null
  const free = operands.length - projectedParts.length
  const label = CONSTRAINT_BY_KIND.get(kind)?.label ?? kind
  const allPart = free === 0 ? ALL_PART_SENTENCE : null
  const endOn = projectedParts.some(operand => operand.kind === 'line' && operand.degenerate)

  switch (kind) {
    case 'fixed':
      return `${label} applies to sketch geometry; a body pick is already pinned in place`
    case 'group':
      return `${label} holds sketch entities; a body pick is a projection, not a member`
    case 'projection':
      // The projection command owns its source; a body pick is already what it
      // would create, so it never takes one as an operand.
      return `${label} names its source directly; a body pick is already a projection`
    case 'horizontal':
    case 'vertical':
      if (operands.length === 1) {
        return operands[0].kind === 'line'
          ? `${label} on a body edge alone has nothing to move; the projection is pinned`
          : `${label} needs a line or two points; one body point has no direction`
      }
      return allPart
    case 'coincident':
      if (operands.length === 2 && operands.every(operand => isCurveOperandKind(operand.kind))) {
        return `${label} joins points; two curves have no point to share`
      }
      return allPart
    case 'parallel':
    case 'normal':
      if (endOn) return `${label} needs a line; the body edge is seen end-on and projects to a point`
      return allPart
    case 'colinear':
      if (endOn) return `${label} needs a line; the body edge is seen end-on and projects to a point`
      return allPart
    case 'equal_length':
      if (projectedParts.some(operand => operand.kind === 'ellipse')) {
        return `${label} cannot compare a body curve seen tilted; it projects to an ellipse, not a circle`
      }
      return allPart
    case 'concentric':
      if (projectedParts.some(operand => !['point', 'circle', 'arc', 'ellipse'].includes(operand.kind))) {
        return `${label} needs a circle, arc or ellipse, or a point; the body edge is a line`
      }
      return allPart
    case 'tangent': {
      if (operands.length === 2) {
        const problem = tangentKindProblem(operands.map(operand => operand.kind))
        if (problem !== null) return problem
      }
      return allPart
    }
    case 'midpoint':
      if (projectedParts.some(operand => operand.kind !== 'point' && operand.kind !== 'line')) {
        return `${label} needs a line or a point; the body edge is a curve`
      }
      return allPart
    case 'length':
    case 'radius':
    case 'diameter':
      if (operands.length === 1) {
        return `${label} would only measure a body edge; its projection is pinned in place`
      }
      return allPart
    case 'angle':
    case 'line_distance':
      if (endOn) return `${label} needs a live line; the body edge is seen end-on and projects to a point`
      return allPart
    default:
      return allPart
  }
}

/**
 * True when `target` names another sketch's geometry by its feature-qualified
 * spelling (`entity:<otherSketch>:<eid>` / `vertex:<otherSketch>:<eid>:<key>`).
 * A stored `$eid` is local by definition, and the builtin origin is not a
 * sketch. A caller with no known sketch id (a shape-only value check) gets
 * false: without the active id nothing can be foreign.
 *
 * The solver reads only sketch-local refs, so a foreign operand is dead from
 * the moment it is authored; the projection gesture is the supported shape.
 */
export function foreignConstraintTarget(target: string, featureId: string): boolean {
  if (featureId === '' || target === '@builtin_origin') return false
  const parts = target.split(':')
  if (parts[0] !== 'entity' && parts[0] !== 'vertex') return false
  return parts[1] !== undefined && parts[1] !== '' && parts[1] !== featureId
}

/**
 * True when `target` can be one operand of a sketch constraint: a sketch-local
 * `$`/`entity:`/`vertex:` ref, the builtin origin, a `dock:`/`isect:` handle, or
 * a B-rep edge/vertex the editor projects before the applier sees it.
 *
 * This is the editor's pick filter. A plane, another feature row, a face/edge
 * wrapper and a constraint tile are not operands and are dropped silently, so a
 * carried plane cannot block a real pick.
 */
export function isConstraintOperandRef(target: unknown): boolean {
  if (typeof target !== 'string') return false
  if (target === '@builtin_origin') return true
  if (target.startsWith('$') || target.startsWith('dock:') || target.startsWith('isect:')) return true
  // A feature-qualified sketch ref stays an operand shape even when it names
  // another sketch: the projection plan and the stale-ref path own that.
  const parts = target.split(':')
  if (parts[0] === 'entity' || parts[0] === 'vertex') return true
  return classifyBrepOperand(target) !== null
}

/**
 * The two feature-qualified query wrappers the applier accepts. `parseTarget`
 * strips the wrapper and stores its inner `?query` verbatim, so the row names a
 * B-rep query, not sketch geometry. `addConstraintProblem` keeps that applier
 * path; the solve lowering names the stored inner query with the operand
 * sentence, and the drive refuses the wrapper before it is stored.
 */
export function isLegacyQueryWrapper(target: unknown): boolean {
  return typeof target === 'string'
    && (target.startsWith('face:') || target.startsWith('edge:'))
}

/**
 * The noun for a ref that cannot be a constraint operand. It names what kind of
 * thing the pick is, never the raw ref: the ref can carry a document id, and
 * this sentence reaches both the add-time refusal and the solve's ignored-row
 * warning.
 */
function operandRefNoun(target: string): string {
  if (target.startsWith('@builtin_plane_')) return 'a plane'
  if (target.startsWith('?') || target.startsWith('face:') || target.startsWith('edge:')
    || /\/face\/|\/edge\//.test(target)) return 'a face or edge query'
  // An `entity:`/`vertex:` ref is accepted by `isConstraintOperandRef` and never
  // reaches this function; an `@<id>/<eid>` fill can name this sketch or another,
  // and the active sketch id is not a parameter here, so say only what is true.
  return 'not sketch geometry'
}

/**
 * Why a ref cannot be a constraint operand, or null when it can. This is the
 * closed-list answer for the applier and the lowering: a plane, another feature,
 * a non-projectable `?` query, a constraint tile and any other spelling are not
 * sketch geometry. The sentence names the kind of thing when the ref alone
 * classifies it (a builtin plane is the common case); otherwise it says the pick
 * is not sketch geometry, which is still more truthful than the lowering's old
 * `stale reference`.
 */
export function constraintOperandRefProblem(kind: string, target: unknown): string | null {
  if (typeof target !== 'string') return null
  if (isConstraintOperandRef(target)) return null
  const label = CONSTRAINT_BY_KIND.get(kind)?.label ?? kind
  return `${label} takes sketch geometry; the picked target is ${operandRefNoun(target)}`
}

/** The one warning sentence for a constraint ignored by either the live-doc
 *  lowering or the solver's survivors filter. Shared with the editor tile, which
 *  shows the same sentence for a dropped constraint, so the tooltip and the tree
 *  can never disagree about what was ignored. The row is named by its kind and
 *  ordinal ("coincident 4"), the same scheme the entities use; an id the
 *  authored list does not hold falls back to the kind alone. */
export function ignoredConstraintWarning(
  id: string,
  kind: string,
  reason: string,
  sketch?: SketchNamingSource,
): string {
  const name = constraintDisplayName(sketch, id)
  const word = CONSTRAINT_BY_KIND.get(kind)?.label.toLowerCase() ?? kind.replace(/_/g, ' ')
  const subject = name ?? `${word} constraint`
  return `${subject} names geometry it cannot use (${reason}) and was ignored.`
}

/**
 * The user-facing noun for a constraint in the at-extreme warning: the
 * axis-distance family in its own words ("x distance 2"), any other kind as its
 * name and value. Never the id.
 */
export function extremeDimensionNoun(kind: string | undefined, value: number | undefined): string {
  const measure = value === undefined || !Number.isFinite(value)
    ? ''
    : ` ${Number(value.toPrecision(6))}`
  if (kind === 'point_distance_x') return `x distance${measure}`
  if (kind === 'point_distance_y') return `y distance${measure}`
  return `${(kind ?? 'constraint').replace(/_/g, ' ')}${measure}`
}

/** A stored ref as the entity and point key it names, when the sketch holds that
 *  entity. A whole `$eid` has no key; ids themselves may end in a key word, so
 *  the known ids decide the split rather than the suffix alone. */
function refEntityPoint(
  target: unknown,
  featureId: string,
  entityIds: ReadonlySet<string>,
): { entity: string; point?: string } | null {
  if (typeof target !== 'string') return null
  if (target.startsWith('$')) {
    const rest = target.slice(1)
    if (entityIds.has(rest)) return { entity: rest }
    for (const key of ['start', 'end', 'center', 'xy']) {
      if (rest.endsWith(key) && entityIds.has(rest.slice(0, -key.length))) {
        return { entity: rest.slice(0, -key.length), point: key }
      }
    }
    return null
  }
  const parts = target.split(':')
  if (parts[0] === 'vertex' && parts[1] === featureId && parts[2] !== undefined && parts[2] !== '') {
    return { entity: parts[2], point: parts[3] }
  }
  if (parts[0] === 'entity' && parts[1] === featureId && parts[2] !== undefined && parts[2] !== '') {
    return { entity: parts[2] }
  }
  return null
}

/**
 * The arc whose endpoint an axis distance names, as the user reads it ("arc 2"),
 * or null when the authored row does not name one. The at-extreme sentence names
 * the arc, never the raw id; the solver's structural resolution also reaches the
 * endpoint through a coincident, but the authored row names an arc directly or a
 * point tied to one, and the direct case is what the sentence reads.
 */
export function extremeDimensionArcName(
  constraint: PartConstraint | undefined,
  sketch: SketchNamingSource | undefined,
): string | null {
  if (constraint === undefined || sketch === undefined) return null
  const rows = Array.isArray(sketch.entities) ? sketch.entities as NamingRow[] : []
  const entityIds = new Set(
    rows.filter(row => typeof row.id === 'string' && typeof row.kind === 'string')
      .map(row => row.id as string),
  )
  const featureId = typeof sketch.id === 'string' ? sketch.id : ''
  for (const target of [constraint.a, constraint.b, constraint.target]) {
    const ref = refEntityPoint(target, featureId, entityIds)
    if (ref === null) continue
    const row = rows.find(candidate => candidate.id === ref.entity)
    if (row?.kind !== 'arc') continue
    if (ref.point !== undefined && ref.point !== 'start' && ref.point !== 'end') continue
    return entityDisplayName(sketch, ref.entity)
  }
  return null
}

/** A free-entity list as a sentence fragment: `line 3, arc 2 and line 6`. Capped
 *  the way the generic underconstrained warning caps it, so a long moving chain
 *  keeps the sentence readable. */
function freeClause(names: readonly string[]): string {
  if (names.length === 0) return ''
  const shown = names.slice(0, 5)
  const rest = names.length - shown.length
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`
  if (shown.length === 1) return shown[0]
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}

/**
 * The build warning an axis distance at an arc's extreme reports, and the
 * tooltip of its tile. The value equals the arc's solved radius, so the row only
 * repeats the radius and cannot hold the angle: the first-order verdict is one
 * free rotation, and the sentence names the entities that can still turn and
 * what to author instead. `freeNames` is empty for a tile or label, which has no
 * per-entity status at hand; the build warning always has the solver's list.
 */
export function extremeDimensionWarning(
  noun: string,
  arcName: string | null,
  freeNames: readonly string[] = [],
): string {
  const free = freeClause(freeNames)
  const head = `${noun} equals the radius of ${arcName ?? 'the arc'}, `
    + 'so it only repeats the radius and cannot hold the angle'
  const turn = free === '' ? '.' : `; ${free} can still turn.`
  return `${head}${turn} Make the line vertical.`
}

/** The keys a midpoint stores, in the document's usual `$`/`@` wire form. The
 *  two forms are distinct: one line with its midpoint, or the point midway
 *  between two points. */
export type MidpointOperands =
  | { line: string; point: string }
  | { point_a: string; point_b: string; point: string }

/** The operands a midpoint target list names: one line and one point in either
 *  order, or three points. Null for any other list, including one carrying an
 *  unresolved operand the applier has not materialized yet. */
export function midpointOperands(
  targets: readonly string[],
  sideOf: (target: string) => ConstraintTargetSide,
): MidpointOperands | null {
  if (targets.length === 2) {
    const a = sideOf(targets[0])
    const b = sideOf(targets[1])
    if (a === 'line' && b === 'point') return { line: targets[0], point: targets[1] }
    if (a === 'point' && b === 'line') return { line: targets[1], point: targets[0] }
    return null
  }
  if (targets.length === 3 && targets.every(target => sideOf(target) === 'point')) {
    return { point_a: targets[0], point_b: targets[1], point: targets[2] }
  }
  return null
}

/** The sketch fields a shape rule reads. `constraints` and `initial` are
 *  optional so a shape-only caller (the drive rule without a live document) can
 *  omit them; `entities` is not, because every rule that reads one needs the
 *  entity list and a shape-only caller still has it. */
type SketchShape = Pick<SketchFeature, 'id' | 'entities'>
  & Pick<Partial<SketchFeature>, 'constraints' | 'initial'>

/**
 * Why a `group` pick has no solver rows, or null. A group holds whole authored
 * entities and single points of one sketch. The origin, a point key the entity's
 * kind does not carry, an entity held by a `projection`, a repeated whole-plus-
 * point pair and a lone point all have no rigid-group reading. The count rule
 * and the value refusal apply without a document; the per-entity checks need
 * one.
 */
function groupProblem(
  feature: SketchShape | undefined,
  featureId: string,
  targets: readonly string[],
  value: number | undefined,
): string | null {
  if (targets.length < 1) return 'group needs at least one target'
  if (value !== undefined) {
    return 'group takes no value; delete the Group constraint to edit the entities freely'
  }
  if (!feature) return null
  const entities = feature.entities ?? []
  const entityIds = new Set(entities.map(e => e.id))
  const infoById = new Map(entities.map(e => [e.id, {
    kind: e.kind,
    nParams: feature.initial?.[e.id]?.length,
    handles: e.handles,
  }]))
  const projected = new Set(
    (feature.constraints ?? [])
      .filter(c => c.kind === 'projection' && typeof c.target === 'string')
      .map(c => String(c.target).replace(/^\$/, '')),
  )
  // A face projection's members are derived solve entities, never document
  // rows: a group cannot hold one (the loader would refuse such a document).
  const projectedMembers = new Set(
    (feature.constraints ?? [])
      .filter(c => c.kind === 'projection')
      .flatMap(c => Object.values(c.members ?? {})),
  )
  const whole = new Set<string>()
  const points = new Map<string, string[]>()
  for (const target of targets) {
    if (target === '@builtin_origin') {
      return 'group holds entities and points; the origin is not one'
    }
    // A dock/isect handle materializes into a point before the applier judges
    // it; the applier re-runs this rule on the resolved targets.
    if (target.startsWith('dock:') || target.startsWith('isect:')) continue
    let id: string | null = null
    let point: string | undefined
    if (target.startsWith('vertex:')) {
      const parts = target.split(':')
      if (parts[1] !== featureId || !parts[2] || !parts[3]) continue
      id = parts[2]
      point = parts[3]
    } else if (target.startsWith('entity:')) {
      const parts = target.split(':')
      if (parts[0] === 'entity' && parts[1] === featureId && parts[2]) id = parts[2]
    } else {
      const resolved = resolveVertexRef(entityIds, target)
      id = resolved?.entity ?? null
      point = resolved?.point
    }
    if (id === null) continue
    const name = entityDisplayName(feature, id) ?? 'that entity'
    // A face projection's members are derived solve entities, never document
    // rows, so they are not in `entityIds` at all.
    if (projectedMembers.has(id)) {
      return `group cannot include ${name}; delete its projection first`
    }
    if (!entityIds.has(id)) continue
    if (projected.has(id)) {
      return `group cannot include ${name}; delete its projection first`
    }
    if (point !== undefined) {
      const info = infoById.get(id)
      const keys = info === undefined ? undefined : entityPointKeys(info.kind, info.nParams, info.handles)
      if (info !== undefined && keys !== undefined && !keys.has(point)) {
        return `group cannot hold the ${point} point of ${name}; it has no such point`
      }
      // A Point's single vertex `xy` is the entity itself: the member is whole,
      // and the applier stores it as `$P`.
      if (info?.kind === 'point' && point === 'xy') {
        whole.add(id)
        continue
      }
      points.set(id, [...(points.get(id) ?? []), point])
    } else {
      whole.add(id)
    }
  }
  for (const id of whole) {
    if (points.has(id)) {
      return `group names ${entityDisplayName(feature, id) ?? 'that entity'} both whole and by point; drop the duplicate`
    }
  }
  const pointCount = [...points.values()].reduce((n, list) => n + list.length, 0)
  if (whole.size === 0 && pointCount === 1) {
    return 'group needs at least two points, or one whole entity'
  }
  return null
}

/** The field the applier will store a pick in: a lone pick is `target`, the
 *  first of a pair `a`, the second `b` (the overloaded horizontal/vertical and
 *  the a_b kinds), and anything past that an unjudged operand. */
function pickRole(index: number, count: number): ConstraintOperandRole {
  if (count === 1) return 'target'
  return index === 0 ? 'a' : index === 1 ? 'b' : 'operand'
}

/**
 * The current kind of every target that names a WHOLE entity, with the field it
 * will be stored in. A vertex ref, the builtin origin and an unmaterialized
 * `dock:`/`isect:` handle name points, not entity kinds, so they are left out; a
 * target the sketch does not hold is unresolved and the lowering's stale-ref
 * path owns it.
 */
function wholeEntityOperands(
  featureId: string,
  entityIds: ReadonlySet<string>,
  kindById: ReadonlyMap<string, string>,
  targets: readonly string[],
): ConstraintKindOperand[] {
  const operands: ConstraintKindOperand[] = []
  for (let i = 0; i < targets.length; i++) {
    const text = String(targets[i])
    if (text === '@builtin_origin' || text.startsWith('vertex:') || text.startsWith('dock:') || text.startsWith('isect:')) continue
    let entity: string | null = null
    if (text.startsWith('$')) {
      const resolved = resolveVertexRef(entityIds, text)
      if (resolved !== null && resolved.point === undefined) entity = resolved.entity
    } else {
      const parts = text.split(':')
      if (parts[0] === 'entity' && parts[1] === featureId && parts[2] !== undefined) entity = parts[2]
    }
    const kind = entity === null ? undefined : kindById.get(entity)
    if (kind !== undefined) operands.push({ role: pickRole(i, targets.length), kind })
  }
  return operands
}

/** The sentence a refused midpoint carries. The accepted shapes come from the
 *  catalog note, so a caller learns what to write instead of only what failed. */
export function midpointShapeReason(targets: readonly string[]): string {
  return `midpoint needs a line and a point, or three points; got ${JSON.stringify(targets)}`
}

/** Constraint kinds whose two operands commute, so a stored reversed pair is the
 *  same row. A dimension between the same two operands is one measurement too,
 *  whichever pick came first, so the unsigned pair dimensions are here as well
 *  (their value still has to match). The signed kinds (point_distance_x/y,
 *  line_distance, angle) are not: their operand order fixes the measured side,
 *  so a reversed pick is a different row even with the same value. Midpoint is
 *  not either: its three operand roles differ, and the line/point form is not
 *  the three-point form. */
const SYMMETRIC_CONSTRAINT_KINDS: ReadonlySet<string> = new Set([
  'coincident', 'concentric', 'equal_length', 'parallel', 'normal', 'tangent',
  'colinear', 'horizontal', 'vertical', 'point_distance', 'radius_difference',
])

/** One stored operand in the `$`/`@` wire spelling the pending targets are
 *  normalized to. The applier writes strings, but a hand-edited document can
 *  carry `{entity, point}` dicts; the lowering reads both, so a duplicate check
 *  that saw only strings missed the reversed symmetric pick. */
function storedRef(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value !== null && typeof value === 'object') {
    const ref = value as { entity?: unknown; point?: unknown }
    if (typeof ref.entity === 'string') {
      return emitWire(local(ref.entity, typeof ref.point === 'string' ? ref.point : ''))
    }
  }
  return null
}

/** The refs a stored row holds, in the order the applier writes them. */
function storedOperands(c: PartConstraint): string[] {
  if (c.target !== undefined) {
    const target = storedRef(c.target)
    return target === null ? [] : [target]
  }
  if (c.a !== undefined || c.b !== undefined) {
    return [storedRef(c.a), storedRef(c.b)].filter((ref): ref is string => ref !== null)
  }
  if (c.line !== undefined) {
    return [storedRef(c.line), storedRef(c.point)].filter((ref): ref is string => ref !== null)
  }
  if (c.point_a !== undefined || c.point_b !== undefined) {
    return [storedRef(c.point_a), storedRef(c.point_b), storedRef(c.point)]
      .filter((ref): ref is string => ref !== null)
  }
  if (Array.isArray(c.refs)) {
    return c.refs.map(storedRef).filter((ref): ref is string => ref !== null)
  }
  return []
}

/** A pick in the document's stored wire form, so a live `entity:`/`vertex:` pick
 *  compares equal to the `$` ref an earlier insert wrote. A foreign qualified ref
 *  is left alone: it names another sketch and never matches this row set. */
function storedTarget(target: string, featureId: string): string {
  if (target.startsWith('$') || target.startsWith('@')) return target
  const parts = target.split(':')
  if (parts[0] === 'vertex' && parts[1] === featureId && parts[2] !== undefined && parts[3] !== undefined) {
    return emitWire(local(parts[2], parts[3]))
  }
  if (parts[0] === 'entity' && parts[1] === featureId && parts[2] !== undefined) {
    return emitWire(local(parts[2]))
  }
  // An inferred-point handle names a point only after materialization, which
  // cannot match a stored ref yet; a bare token is the host-local entity
  // shorthand `parseTarget` also accepts.
  return target.startsWith('dock:') || target.startsWith('isect:') ? target : emitWire(local(target))
}

/** The stored sign, normalized the way the applier writes it (any negative is
 *  -1). An absent sign is its own spelling, not +1: the row the applier wrote
 *  without one is a different row from the one it wrote with +1. */
function storedSign(sign: number | undefined): number | undefined {
  if (sign === undefined || !Number.isFinite(sign)) return undefined
  return sign < 0 ? -1 : 1
}

/**
 * The stored row this pick would duplicate exactly, or null. A duplicate is the
 * same kind on the same operands -- same points or entities, in either order for
 * a symmetric kind, the same member set for a group -- carrying the same value
 * and sign the applier would store. It is not a redundancy judgement (the rank
 * probe owns implication), so it needs no geometry and answers the same before a
 * solve. Every insert path reads it: an exact duplicate removes no degree of
 * freedom and only piles up rows (the drag-snap bug).
 */
export function duplicateConstraintOf(
  constraints: readonly PartConstraint[] | undefined,
  featureId: string,
  kind: string,
  targets: readonly string[],
  value?: number | string,
  sign?: number,
  driven?: boolean,
): PartConstraint | null {
  if (constraints === undefined || constraints.length === 0 || targets.length === 0) return null
  // A valued angle is the same constraint when it pins the same theta, and
  // that needs the wedge its placement authors from `pos` against the
  // geometry. The applier (`duplicate_constraint_problem` in part-core) judges
  // it there, so this pre-check never guesses.
  if (kind === 'angle' && value !== undefined) return null
  const wanted = targets.map(target => storedTarget(target, featureId))
  const unordered = SYMMETRIC_CONSTRAINT_KINDS.has(kind) || kind === 'group'
  const wantedKey = unordered ? [...wanted].sort() : wanted
  const wantedSign = storedSign(sign)
  const wantedValue = typeof value === 'number' ? round(value) : value
  for (const c of constraints) {
    if (c.kind !== kind) continue
    // A driven row never reaches the solver, so a driving row over it adds the
    // constraint rather than copying it (the Rust duplicate rule as well).
    if (driven !== true && c.driven === true) continue
    // A second dimension with another value is a different row (and a conflict),
    // not a duplicate; the same stored value on the same operands is the exact
    // copy. The applier writes the rounded value, so compare that; an
    // expression compares as the text the row stores.
    if (value !== undefined || c.value !== undefined) {
      if (c.value !== wantedValue) continue
    }
    if (storedSign(c.sign) !== wantedSign) continue
    const held = storedOperands(c)
    if (held.length !== wanted.length) continue
    const heldKey = unordered ? [...held].sort() : held
    if (heldKey.every((ref, i) => ref === wantedKey[i])) return c
  }
  return null
}

/**
 * One constraint operand as a sentence subject: the entity by kind and ordinal
 * ("line 2", "line 2 start"), the origin, or a noun for a ref this sketch does
 * not hold. The raw ref is never printed: it carries the entity id.
 */
function operandSubject(target: string, sketch: SketchShape | undefined): string {
  if (target === '@builtin_origin') return 'the origin'
  const entity = (id: string): string => entityDisplayName(sketch, id) ?? 'a picked operand'
  if (target.startsWith('$')) {
    const resolved = resolveVertexRef(new Set((sketch?.entities ?? []).map(e => e.id)), target)
    if (resolved === null) return 'a stale operand'
    const name = entity(resolved.entity)
    return resolved.point === undefined ? name : `${name} ${resolved.point}`
  }
  const parts = target.split(':')
  if (parts[0] === 'entity') return entity(parts[2] ?? '')
  if (parts[0] === 'vertex') {
    const name = entity(parts[2] ?? '')
    return parts[3] === undefined ? name : `${name} ${parts[3]}`
  }
  return 'a picked operand'
}

/**
 * The duplicate sentence for a pick, or null. Kept beside `constraintShapeProblem`
 * because the two are composed in order: a malformed or inapplicable pick keeps
 * its own sentence, and only a well-formed pick can be refused as a duplicate.
 */
export function duplicateConstraintProblem(
  feature: SketchShape | undefined,
  kind: string,
  targets: readonly string[],
  value?: number | string,
  sign?: number,
  driven?: boolean,
): string | null {
  if (feature === undefined) return null
  const duplicate = duplicateConstraintOf(feature.constraints, feature.id, kind, targets, value, sign, driven)
  if (duplicate === null) return null
  const name = constraintDisplayName(feature, duplicate.id) ?? 'the same constraint'
  return `${kind.replace(/_/g, ' ')} on ${targets.map(target => operandSubject(target, feature)).join(', ')} `
    + `is already ${name}; a duplicate adds nothing`
}

/**
 * The shape and applicability sentence for one `add_constraint` pick, or null.
 * This is the part that judges the pick itself: operand count, per-kind form and
 * entity-kind applicability. The duplicate check is composed after it by
 * `addConstraintProblem`, so a malformed pick never hides behind "already
 * constraint".
 */
function constraintShapeProblem(
  feature: SketchShape | undefined,
  kind: string,
  targets: readonly string[],
  value: number | undefined,
  features: readonly NamingRow[] = [],
): string | null {
  const featureId = feature?.id ?? ''
  const entityIds = new Set((feature?.entities ?? []).map(e => e.id))
  const kindById = new Map((feature?.entities ?? []).map(e => [e.id, e.kind]))
  const sideOf = (target: string) => constraintTargetSide(target, featureId, entityIds, kindById)

  if (isConstraintKindName(kind)) {
    const zero = pointDistanceZeroProblem(kind, value, rimCount(targets[0], targets[1], target => sideOf(String(target))))
    if (zero !== null) return zero
    if (kind === 'length' && value !== undefined && value < 0) {
      return 'length must be greater than 0'
    }
    // A radius or diameter dimension is a size too: zero would drive the curve
    // to a point and leave it out of every profile. The setter path refuses the
    // same value, and both read one predicate.
    if (value !== undefined) {
      const size = dimensionSizeProblem(kind, value)
      if (size !== null) return size
    }
  }
  // A target naming another sketch is dead on the wire: the solver resolves
  // sketch-local refs only. The UI snap and constraint paths project the picked
  // element first (applyAddConstraint does it in the applier); a drive or MCP
  // author gets told what to do instead of an ok that changed nothing. Only
  // judged when the active sketch is known: a shape-only caller cannot classify
  // a feature-qualified ref.
  if (feature !== undefined) {
    const foreignAt = targets.findIndex(target => foreignConstraintTarget(String(target), featureId))
    if (foreignAt >= 0) {
      return `the ${positionWord(foreignAt)} target must be in ${featureDisplayName(feature, features)}; `
        + `project ${operandSubject(targets[foreignAt], feature)} first (add_projected_entity)`
    }
  }

  // A constraint can only name sketch geometry. This is judged before the count
  // and the entity-kind table so a plane (the bugreport's carried host plane)
  // hears what it is, not that the kind wants another operand. The same rule
  // names the row at the solve lowering; the editor's pick filter drops every
  // non-operand. The face:/edge: wrappers are the one add-time exception: the
  // applier accepts the wrapper and stores its inner query verbatim (see
  // `isLegacyQueryWrapper`).
  for (const target of targets) {
    if (isLegacyQueryWrapper(target)) continue
    const notGeometry = constraintOperandRefProblem(kind, target)
    if (notGeometry !== null) return notGeometry
  }

  if (kind === 'midpoint') {
    if (midpointOperands(targets, sideOf) !== null) return null
    // A handle that will materialize into a point keeps the list judgeable
    // after the applier runs; only a shape this sketch can already see is a
    // refusal here.
    const unmaterialized = targets.some(target => sideOf(target) === 'unresolved')
    return unmaterialized && targets.length <= 3 ? null : midpointShapeReason(targets)
  }

  if (kind === 'horizontal' || kind === 'vertical') {
    // Overloaded: one line -> `target`, two points -> `a`/`b`. More than two is
    // neither form. The kinds of a two-pick list are the entity-kind table's
    // judgement below: a whole point entity is a legal point there, while a whole
    // line or curve is the degenerate sub-point pick the table refuses (the same
    // pick `dropDeadAxisConstraints` prunes), whichever spelling named it.
    // See bugreports/vertical_constraint_20260621_102915.md.
    if (targets.length < 1) return `${kind} needs a target`
    if (targets.length > 2) {
      return `${kind} needs one line or two points, got ${JSON.stringify(targets)}`
    }
  }

  if (kind === 'colinear') {
    // The solver has a row for two lines or a point and a line. A lone operand
    // or any other pair used to be stored and dropped with no residual, so both
    // the count and the shape are refused with the same sentence the lowering
    // uses.
    if (targets.length !== 2) return COLINEAR_SHAPE_REASON
    return colinearShapeProblem(targets[0], targets[1], target => sideOf(String(target)))
  }

  if (kind === 'group') {
    return groupProblem(feature, featureId, targets, value)
  }

  // The operand count is a registry fact, judged before the entity-kind table
  // for the same reason the per-kind shape rules are judged first: a wrong
  // count already has the more specific sentence. A pair kind stored with one
  // operand (the bugreport's `[e]` with one line selected) has no solver row and
  // no render, so it is refused here and dropped with the same sentence by the
  // lowering.
  const operandProblem = constraintOperandProblem(kind, targets.length)
  if (operandProblem !== null) return operandProblem

  const distanceProblem = distanceShapeProblem(kind, targets[0], targets[1], target => sideOf(String(target)))
  if (distanceProblem !== null) return distanceProblem

  // A tangent's accepted kinds are a pair table, not a common group, and the
  // generic operand list below holds whole entities only: a point pick (a
  // vertex, the origin or a point's xy key) would otherwise leave a one-kind
  // list that looks admissible. Judge the pick's own kinds here, where every
  // target is still visible, and fall back to the shared pair table.
  if (kind === 'tangent') {
    const kinds: string[] = []
    let unresolved = false
    for (const target of targets) {
      const text = String(target)
      if (text === '@builtin_origin' || text.startsWith('vertex:')) {
        kinds.push('point')
        continue
      }
      if (text.startsWith('dock:') || text.startsWith('isect:')) {
        unresolved = true
        break
      }
      if (text.startsWith('$')) {
        const resolved = resolveVertexRef(entityIds, text)
        if (resolved === null) {
          unresolved = true
          break
        }
        kinds.push(resolved.point !== undefined ? 'point' : kindById.get(resolved.entity) ?? '')
        continue
      }
      const parts = text.split(':')
      if (parts[0] === 'entity' && parts[1] === featureId && parts[2] !== undefined) {
        kinds.push(kindById.get(parts[2]) ?? '')
        continue
      }
      unresolved = true
      break
    }
    if (!unresolved && !kinds.includes('')) {
      const problem = tangentKindProblem(kinds)
      if (problem !== null) return problem
    }
  }

  // A well-formed pick whose entity kind the constraint cannot represent has no
  // solver row: a length on an arc, an equal across a line and an ellipse, a
  // horizontal on a point. The one applicability table (constraintApplicability)
  // is read here and by the solve-time lowering, so a pick refused here is one
  // the solve would ignore. The converse is still possible for a projection: this
  // reader sees the declared kind, the lowering the resolved one. Judged after
  // the per-kind shape rules: a wrong operand count already has the more specific
  // sentence.
  const kindProblem = constraintEntityKindProblem(
    kind,
    wholeEntityOperands(featureId, entityIds, kindById, targets),
  )
  if (kindProblem !== null) return kindProblem
  return null
}

/**
 * Why one `add_constraint` pick cannot be authored, or null when it can. `value`
 * is the step's dimension value and `sign` its orientation when it carries one
 * (the zero point_distance rule lives here too, so a refusal has one source).
 * The shape/applicability judgement runs first, so its sentence is never
 * preempted; only a well-formed pick is then refused as an exact duplicate.
 *
 * The caller without a materialized target list may get a null for a list that
 * still holds a `dock:`/`isect:` handle: a handle names a point only after
 * materialization, so refusing on it before then would reject a pick the
 * applier can author. The applier calls this again with the resolved targets.
 */
export function addConstraintProblem(
  feature: SketchShape | undefined,
  kind: string,
  targets: readonly string[],
  value: number | undefined,
  sign?: number,
  features: readonly NamingRow[] = [],
  driven?: boolean,
): string | null {
  return constraintShapeProblem(feature, kind, targets, value, features)
    ?? duplicateConstraintProblem(feature, kind, targets, value, sign, driven)
}
