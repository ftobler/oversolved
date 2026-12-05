import type { PartDoc, PartConstraint, PartTarget } from '@/types/cad'
import type { DragMember } from '@/types/drag'
import { constraintOperandArity, isDrivableConstraintKind } from '@/registry'
import { isHoldableConstraintKind } from '@/registry/constraintRegistry'
import {
  warn, round, allFinite, findSketchFeature, parseTarget, uniqueConstraintId,
  resolveSketch, mintEntityId,
  canonicalLineDistanceTargets, isPointLikeEntityKind,
  pointDistanceZeroProblem, MutationRefusal,
} from './helpers'
import { dimensionSizeProblem, entitySizeProblem } from '@/utils/entitySizeProblems'
import { resolveVertexRef } from '@/types/vertexRef'
import {
  addConstraintProblem, constraintTargetSide, duplicateConstraintProblem,
  midpointOperands, midpointShapeReason,
} from '@/utils/constraintProblems'
import { dockLocationOf } from '@/utils/geometry/dockHosts'
import { angleStoredValue } from '@/utils/geometry/dimensionNaturalValue'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { applyAddFitSpline, type FitSplineAddOptions } from './fitSpline'
import {
  deriveMemberIds, faceProjectionConstraintId, isFaceProjectionSource, reconcileFaceProjection,
  describeProjectionSourceProblem, projectionDependentsReport, type ProjectionDependentsReport,
} from '@/kernel/features/projectionMembers'
import type { FaceBoundaryLookup } from '@/kernel/features/faceBoundary'
import { applyPortedMutation, applyPortedMutationReport } from '@/session/partMutationBridge'

// The rect/ngon/offset sugar lives in a sibling module so this file stays a
// focused set of the core sketch mutations. Re-exported here so the historical
// `@/utils/yamlMutations/sketch` import path keeps naming all of them.
export { applyAddRect, applyAddCenterRect, applyAddNgon, applyAddThreePointArc, applyAddOffset } from './sketchSugar'

// ─── Internals ───

// midpoint needs specific keys depending on selection:
//   entity + vertex  → line: $entity,  point: $vertex
//   3 vertices       → point_a: $v1, point_b: $v2, point: $v3
// The operands are classified by what they name, not by the `entity:`/`vertex:`
// prefix: the catalog also accepts a stored `$<entityId>`, a `$<entityId><key>`
// vertex and `@builtin_origin`, so all of those spell the same two shapes.
// Returns false when the target combination is unrecognized.
function applyMidpointConstraint(
  c: PartConstraint,
  targets: string[],
  pt: (t: string) => PartTarget,
  featureId: string,
  entityIds: ReadonlySet<string>,
  kindById: ReadonlyMap<string, string>,
): boolean {
  const operands = midpointOperands(targets, t => constraintTargetSide(t, featureId, entityIds, kindById))
  if (!operands) return false
  if ('line' in operands) {
    c.line = pt(operands.line)
    c.point = pt(operands.point)
    return true
  }
  c.point_a = pt(operands.point_a)
  c.point_b = pt(operands.point_b)
  c.point   = pt(operands.point)
  return true
}

// ─── Sketch mutations ───

export function applyMoveVertex(
  doc: PartDoc,
  featureId: string,
  entityId: string,
  vertexKey: string,
  to: [number, number],
  solvedGeometry?: Record<string, number[]>,
): void {
  applyPortedMutation(doc, {
    type: 'move_vertex', featureId, entityId, vertexKey, to,
    ...(solvedGeometry ? { solvedGeometry } : {}),
  })
}

/** Drag commit for a multi-selection: every member translated in one mutation,
 *  so the whole move is one undo step. With `solvedGeometry` (the live drag)
 *  the last frame is baked exactly as `move_entity` does, so the document lands
 *  where the preview showed; without it (a headless step) the members are
 *  translated by `delta` and the next solve settles them. Projected and fixed
 *  members are never moved: their position is held by the solve, not by the
 *  drag. Unknown members are refused before either path writes, so a release and
 *  a headless step agree (a member deleted mid-drag refuses in both). */
export function applyMoveSketchGroup(
  doc: PartDoc,
  featureId: string,
  members: DragMember[],
  delta: [number, number],
  solvedGeometry?: Record<string, number[]>,
): void {
  applyPortedMutation(doc, {
    type: 'move_sketch_group', featureId, members, delta,
    ...(solvedGeometry ? { solvedGeometry } : {}),
  })
}

export function applyMoveEntity(
  doc: PartDoc,
  featureId: string,
  entityId: string,
  delta: [number, number],
  solvedGeometry?: Record<string, number[]>,
): void {
  applyPortedMutation(doc, {
    type: 'move_entity', featureId, entityId, delta,
    ...(solvedGeometry ? { solvedGeometry } : {}),
  })
}

/** Drag commit for a circle whose centre is pinned: the rim drag changed the
  *  radius instead of translating. Adopts the last WASM drag frame first (so the
  *  other entities reflect the on-screen solve), rejects a non-finite or
  *  non-positive radius the way applyMoveVertex rejects a non-finite drop, then
  *  writes params[2] = radius. Only acts on a circle; a non-circle entity is left
  *  untouched. */
export function applyResizeCircle(
  doc: PartDoc,
  featureId: string,
  entityId: string,
  radius: number,
  solvedGeometry?: Record<string, number[]>,
): void {
  applyPortedMutation(doc, {
    type: 'resize_circle', featureId, entityId, radius,
    ...(solvedGeometry ? { solvedGeometry } : {}),
  })
}

/** A foreign operand parsed from its feature-qualified selection ref. */
interface ForeignOperand {
  sketchId: string
  entityId: string
  // The entity vertex the ref names, e.g. `start`; null for a whole-entity ref.
  vertexKey: string | null
}

/** Parse `entity:<sk>:<eid>` / `vertex:<sk>:<eid>:<key>` into a foreign operand,
 *  or null when the ref is local to `featureId` (a stored `$` ref, the builtin
 *  origin, a `dock:`/`isect:` handle) or names no feature-qualified sketch ref. */
function _parseForeignOperand(target: string, featureId: string): ForeignOperand | null {
  const parts = target.split(':')
  if (parts[0] !== 'entity' && parts[0] !== 'vertex') return null
  const sketchId = parts[1]
  const entityId = parts[2]
  if (!sketchId || !entityId || sketchId === featureId) return null
  if (parts[0] === 'entity') return { sketchId, entityId, vertexKey: null }
  const vertexKey = parts[3]
  return vertexKey ? { sketchId, entityId, vertexKey } : null
}

/** One projection a foreign operand needs before the constraint can name it. */
interface ForeignProjection {
  index: number
  source: string
  kind: string
  ref: string
}

/** The rewritten targets plus the projections to materialize once the
 *  constraint itself passes the shape checks. Nothing is written until then, so
 *  a refused pick (bad kind, operand count, redundancy, forward reference)
 *  leaves the document byte-identical and no orphan projection behind. */
interface ForeignProjectionPlan {
  targets: string[]
  created: Array<{ entityId: string; kind: string; source: string }>
}

/**
 * Plan the projections every operand naming another sketch's geometry needs, so
 * a cross-sketch snap authors the same visible, deletable held entity the
 * constraint command makes from a B-rep pick instead of a ref the solver can
 * never resolve (a stale reference).
 *
 * `null` drops the whole pick: a ref to a sketch that comes AFTER this one in
 * the tree is a forward reference the solve cannot resolve yet (the pick keeps
 * its position and authors no constraint, like a body snap), and a ref naming a
 * missing sketch or entity must not be persisted dead.
 */
function _planForeignTargets(
  doc: PartDoc,
  featureId: string,
  targets: readonly string[],
): ForeignProjectionPlan | null {
  const parsed = targets.map(target => _parseForeignOperand(target, featureId))
  if (parsed.every(op => op === null)) return { targets: [...targets], created: [] }
  const feature = findSketchFeature(doc, featureId)
  if (!feature) return null
  const features = doc.features ?? []
  const activeAt = features.findIndex(f => f.id === featureId)

  const planned: ForeignProjection[] = []
  const entities = feature.entities ?? []
  const constraints = feature.constraints ?? []
  // One entity per source, so an operand pair naming the same curve projects it
  // once whether the projection was already recorded or minted in this pick.
  const entityIdBySource = new Map<string, string>()
  for (let index = 0; index < parsed.length; index++) {
    const op = parsed[index]
    if (!op) continue
    const sourceAt = features.findIndex(f => f.id === op.sketchId)
    const sourceSketch = findSketchFeature(doc, op.sketchId)
    const sourceDef = sourceSketch?.entities?.find(e => e.id === op.entityId)
    if (sourceAt < 0 || !sourceDef) {
      warn('applyAddConstraint: snapped element does not resolve in its sketch', {
        featureId, sketchId: op.sketchId, entityId: op.entityId,
      })
      return null
    }
    if (activeAt >= 0 && sourceAt > activeAt) {
      warn('applyAddConstraint: ignoring a snap to a later sketch (forward reference)', {
        featureId, sketchId: op.sketchId,
      })
      return null
    }
    // A vertex source resolves through the owning sketch frame as a point; a
    // whole entity keeps its kind so the projection lowers as that curve.
    const source = op.vertexKey
      ? `@${op.sketchId}/${op.entityId}/${op.vertexKey}`
      : `@${op.sketchId}/${op.entityId}`
    let eid = entityIdBySource.get(source)
    if (eid === undefined) {
      const recorded = constraints.find(c => c.kind === 'projection' && c.source === source)
      const recordedId = recorded && typeof recorded.target === 'string' ? recorded.target.replace(/^\$/, '') : null
      eid = recordedId !== null && entities.some(e => e.id === recordedId) ? recordedId : mintEntityId(entities)
      entityIdBySource.set(source, eid)
    }
    planned.push({
      index,
      source,
      kind: op.vertexKey ? 'point' : sourceDef.kind,
      ref: op.vertexKey ? `vertex:${featureId}:${eid}:xy` : `entity:${featureId}:${eid}`,
    })
  }

  const out = [...targets]
  for (const plan of planned) out[plan.index] = plan.ref
  const created = [...entityIdBySource]
    .filter(([, entityId]) => !entities.some(e => e.id === entityId))
    .map(([source, entityId]) => ({
      entityId,
      kind: planned.find(plan => plan.source === source)?.kind ?? 'point',
      source,
    }))
  return { targets: out, created }
}

/** Materialize the planned projections: the held entity and the `projection`
 *  constraint that records where it came from. */
function _materializeForeignProjections(
  doc: PartDoc,
  featureId: string,
  plan: ForeignProjectionPlan,
): void {
  if (plan.created.length === 0) return
  const feature = resolveSketch(doc, featureId, 'entities', 'constraints')
  if (!feature) return
  for (const { entityId, kind, source } of plan.created) {
    feature.entities.push({ id: entityId, kind })
    feature.constraints.push({
      id: uniqueConstraintId(feature.constraints, 'projection'),
      kind: 'projection',
      target: `$${entityId}`,
      source,
    })
  }
}

/** What `applyAddConstraint` did: appended a row, refused an exact duplicate of
 *  one, or refused the pick for another reason. The editor's authoring probe
 *  reads this so a duplicate it could only see after projection resolution is
 *  reported as redundant rather than silently dropped. */
export type AddConstraintOutcome = 'added' | 'duplicate' | 'refused'

export function applyAddConstraint(
  doc: PartDoc,
  featureId: string,
  kind: string,
  targets: string[],
  value?: number,
  pos?: [number, number],
  sign?: number,
  // A caller-supplied id, so the UI can open the value editor for the row it is
  // about to insert. Absent (every script and command path) mints a unique one.
  id?: string,
  // A driven reference measures without constraining. The capability lives in
  // the registry, so this applier cannot be handed a flag for a geometric row.
  driven?: true,
  // A geometric row kept even though it is locally redundant and satisfied.
  // Explicit only: the authoring probe decides it, never this applier.
  hold?: true,
): AddConstraintOutcome {
  // A missing feature is a stale id, not a refusal: nothing can be authored.
  // The containers are deliberately not materialized here, so every refusal
  // below leaves the document byte-identical and the session can classify it as
  // a no-op. The constraint list is created only when the constraint is pushed.
  const feature = findSketchFeature(doc, featureId)
  if (!feature) return 'refused'
  if (driven === true && !isDrivableConstraintKind(kind)) {
    throw new MutationRefusal(`add_constraint: ${kind} cannot be driven; only dimension constraints can measure without constraining`)
  }
  if (hold === true && !isHoldableConstraintKind(kind)) {
    throw new MutationRefusal(`add_constraint: ${kind} cannot be held; only valueless geometric constraints can hold a configuration`)
  }
  // Checked before any target is materialized: a refused zero dimension must
  // not leave a promoted point behind.
  const zeroProblem = isConstraintKindName(kind) ? pointDistanceZeroProblem(kind, value) : null
  if (zeroProblem !== null) {
    warn(`applyAddConstraint: ${zeroProblem}`, { featureId, kind, value })
    return 'refused'
  }
  // Materialize-on-reference: an inferred-point handle target (`dock:`/`isect:`)
  // promotes to a real point before the constraint is built, so the rest of this
  // function never sees one. A null return means a dock handle named a contact
  // the document can no longer materialize; authoring the raw handle would persist
  // a `$dock:` literal the solver can never resolve, so the whole pick is dropped.
  const resolved = _resolveInferredTargets(doc, featureId, targets)
  if (!resolved) {
    warn('applyAddConstraint: unresolvable inferred target, skipping', { featureId, kind, targets })
    return 'refused'
  }
  targets = resolved
  // One refusal source with the drive rule: the checks used to live in the
  // branches below, so the drive copied only the colinear and zero ones and
  // reported every other refusal as an ok that changed nothing.
  //
  // A cross-sketch snap operand is projected into this sketch first (the same
  // visible held entity the constraint command makes from a B-rep pick), so the
  // constraint names something the solver can resolve. The projection is
  // materialized below, after the shape checks, so a refused pick leaves no
  // orphan behind; both land in this one mutation, hence one undo entry. The
  // drive never reaches the projection branch: its value rule refuses a foreign
  // target by name, telling the author to project it explicitly.
  const projectionPlan = _planForeignTargets(doc, featureId, targets)
  if (!projectionPlan) {
    warn('applyAddConstraint: dropping a pick whose foreign operand does not resolve', { featureId, kind, targets })
    return 'refused'
  }
  // A group cannot hold a projection: the projected entity is pinned by its
  // projection, so the group row would fight it, and the loader refuses a
  // document whose group names one. The command refuses a foreign pick before
  // it gets here; this guards a drive or MCP mutation that names one directly.
  if (kind === 'group' && projectionPlan.created.length > 0) {
    warn('applyAddConstraint: a group cannot hold geometry projected from another sketch', { featureId, targets })
    return 'refused'
  }
  targets = projectionPlan.targets
  const problem = addConstraintProblem(feature, kind, targets, value, sign, doc.features ?? [])
  if (problem !== null) {
    warn(`applyAddConstraint: ${problem}`, { featureId, kind, targets })
    // The shape rules run first, so a duplicate is only possible once
    // addConstraintProblem's own shape half is clean.
    return duplicateConstraintProblem(feature, kind, targets, value, sign) === problem
      ? 'duplicate'
      : 'refused'
  }
  // The solver reads `a` as the line for line_distance; a point-first pick was
  // stored inert. Canonicalise here as well as in the editor path, so a drive
  // or MCP mutation cannot author the dropped spelling either, whether it names
  // the operands explicitly or as stored `$` refs.
  const entityIds = new Set((feature.entities ?? []).map(e => e.id))
  const kindById = new Map((feature.entities ?? []).map(e => [e.id, e.kind]))
  targets = canonicalLineDistanceTargets(kind, targets, (t) => {
    if (t.startsWith('vertex:') || t === '@builtin_origin') return 'point'
    if (t.startsWith('entity:')) {
      const ek = kindById.get(t.split(':')[2])
      return ek === 'line' ? 'line' : isPointLikeEntityKind(ek) ? 'point' : undefined
    }
    const ref = resolveVertexRef(entityIds, t)
    if (!ref) return undefined
    const ek = kindById.get(ref.entity)
    if (ref.point !== undefined || isPointLikeEntityKind(ek)) return 'point'
    return ek === 'line' ? 'line' : undefined
  })
  // A caller id is honoured only when it cannot collide with a stored row: a
  // duplicate id would make a document-wide lookup conflate two constraints.
  const cid = id !== undefined && !(feature.constraints ?? []).some(c => c.id === id)
    ? id
    : uniqueConstraintId(feature.constraints ?? [], kind)
  const c: PartConstraint = { id: cid, kind }
  const pt = (t: string) => parseTarget(t, featureId)
  if (kind === 'midpoint') {
    if (!applyMidpointConstraint(c, targets, pt, featureId, entityIds, kindById)) {
      warn(`applyAddConstraint: ${midpointShapeReason(targets)}`, { featureId, targets })
      return 'refused'
    }
  } else if (kind === 'group') {
    // A group stores its whole and point members in `refs` (the n-ary spelling
    // the lowering reads). The first member is the anchor. addConstraintProblem
    // refused the origin, a projected member, a point key the kind lacks, a
    // whole-plus-point duplicate and a lone point, so every target here is an
    // authored entity or point of this sketch.
    const refs: string[] = []
    const seen = new Set<string>()
    for (const target of targets) {
      let ref: string
      let eid: string | undefined
      let point: string | undefined
      if (target.startsWith('entity:') || target.startsWith('vertex:')) {
        const parts = target.split(':')
        eid = parts[2]
        point = target.startsWith('vertex:') ? parts[3] : undefined
      } else {
        const resolved = resolveVertexRef(entityIds, target)
        eid = resolved?.entity
        point = resolved?.point
      }
      // A point entity's single vertex `xy` IS the entity: store it whole so a
      // point member can never cover a whole member of the same entity.
      const wholePoint = point === 'xy' && eid !== undefined && kindById.get(eid) === 'point'
      if (eid === undefined) ref = pt(target)
      else if (wholePoint || point === undefined) ref = `$${eid}`
      else ref = `$${eid}${point}`
      if (seen.has(ref)) continue
      seen.add(ref)
      refs.push(ref)
    }
    c.refs = refs
  } else if (kind === 'horizontal' || kind === 'vertical') {
    // Overloaded: one line -> `target` (make the line axis-aligned); two points
    // -> `a`/`b` (share a coordinate). addConstraintProblem refused the empty or
    // over-long pick and a whole non-point entity in the a/b slot (a whole point
    // entity is a legal point there), so only the two forms remain.
    if (targets.length >= 2) {
      c.a = pt(targets[0])
      c.b = pt(targets[1])
    } else {
      c.target = pt(targets[0])
    }
  } else if (kind === 'colinear') {
    // A colinear is lowered to the solver's coincident (partDocToSketches): two
    // lines read as the collinear row pair, a point and a line as point-on-line.
    // addConstraintProblem refused every pick with no row.
    c.a = pt(targets[0])
    c.b = pt(targets[1])
  } else {
    // addConstraintProblem guaranteed the operand count from the registry arity,
    // so a pair kind stores `a`/`b` and a one-operand kind stores `target`. The
    // branch says which field it writes instead of inferring it from the pick
    // count, so a future arity cannot silently store a lone pair operand in
    // `target` (the row the canvas draws as an unknown tile). A kind outside the
    // registry has no arity rule, and an empty pick has no target to store.
    if (constraintOperandArity(kind) === 'pair') {
      c.a = pt(targets[0])
      c.b = pt(targets[1])
    } else if (targets.length > 0) {
      c.target = pt(targets[0])
    } else {
      warn(`applyAddConstraint: ${kind} needs a target`, { featureId, kind, targets })
      return 'refused'
    }
  }
  // An angle mutation carries the number the dimension label shows, which is
  // the drawn wedge: theta or 180 - theta. Resolve it against the current
  // geometry once here, so the dialog, the drive and a script mean the same
  // number; the document always stores theta. Any other kind stores its value
  // as given.
  let storedValue = value
  let storedPos = pos
  if (kind === 'angle' && value !== undefined && Number.isFinite(value)) {
    const aligned = angleStoredValue({
      constraint: c,
      value,
      sketch: unflattenGeometry(feature.initial, feature.entities),
      pos,
      newLabel: true,
    })
    if (aligned) {
      storedValue = aligned.theta
      if (aligned.pos) storedPos = aligned.pos
    }
  }
  // A dimension value, label position, or sign is persisted into the doc. A
  // non-finite one would poison every later solve, so each is gated here exactly
  // like applySetConstraintValue/Pos. The finiteness gate alone is not enough to
  // match the set path: value and pos are rounded to the same precision there,
  // and sign is normalized to its unit magnitude, or the same constraint would
  // serialize differently depending on the write path. A raw magnitude would
  // also scale the dimension (`d - 5 * value`) or zero it on 0.
  if (storedValue !== undefined && Number.isFinite(storedValue)) c.value = round(storedValue)
  if (storedPos !== undefined && Number.isFinite(storedPos[0]) && Number.isFinite(storedPos[1])) c.pos = [round(storedPos[0]), round(storedPos[1])]
  if (sign !== undefined && Number.isFinite(sign)) c.sign = sign < 0 ? -1 : 1
  if (driven === true) c.driven = true
  if (hold === true) c.hold = true
  if (!feature.constraints) feature.constraints = []
  feature.constraints.push(c)
  // The constraint is accepted, so the held entities it names can land too. A
  // cross-sketch pick never reaches this line without a projection plan.
  _materializeForeignProjections(doc, featureId, projectionPlan)
  return 'added'
}

export function applyToggleConstruction(doc: PartDoc, targets: string[]): void {
  applyPortedMutation(doc, { type: 'toggle_construction', targets })
}

/** Delete sketch elements. Two projection-specific readings:
 *
 *  - A derived face-projection member has no row to remove. Deleting it adds
 *    its construction token to the owning projection's `excluded`, which is the
 *    durable "the user removed this edge" fact; undo removes the token.
 *  - Deleting the face projection itself may carry `materialize`, the member
 *    rows the solve derived. Written with their derived ids and params, they
 *    become ordinary geometry and constraints on them keep working; the
 *    constraint is removed after them. The payload is recorded with the
 *    mutation, so a replay writes the same bytes without solving.
 */
export function applyDeleteElements(
  doc: PartDoc,
  targets: string[],
  materialize?: ReadonlyArray<{ id: string; kind: string; params: readonly number[] }>,
): ProjectionDependentsReport | null {
  // Read before any row is removed: the downstream projections must keep their
  // last position, and the caller reports that as a note beside the delete.
  // The report is a query-scope fact, so it stays on this side of the crossing.
  const dependents = projectionDependentsReport(doc, targets)
  applyPortedMutation(doc, {
    type: 'delete', targets,
    ...(materialize !== undefined ? { materialize: materialize.map(row => ({ ...row, params: [...row.params] })) } : {}),
  })
  return dependents
}

export function applySetConstraintValue(
  doc: PartDoc,
  featureId: string,
  constraintId: string,
  value: number,
): void {
  // The value rules stay in the applier as the authoring diagnostic the Rust
  // reducer deliberately does not print: both no-op the same seed, and a test
  // pins that the coincident case still warns.
  const constraint = findSketchFeature(doc, featureId)?.constraints?.find(c => c.id === constraintId)
  if (constraint) {
    const zeroProblem = isConstraintKindName(constraint.kind)
      ? pointDistanceZeroProblem(constraint.kind, value) : null
    const sizeProblem = zeroProblem === null ? dimensionSizeProblem(constraint.kind, value) : null
    const problem = zeroProblem ?? sizeProblem
    if (problem !== null) {
      warn(`applySetConstraintValue: ${problem}`, { featureId, constraintId, value })
      return
    }
  }
  applyPortedMutation(doc, { type: 'set_constraint_value', featureId, constraintId, value })
}

export function applySetConstraintPos(
  doc: PartDoc,
  featureId: string,
  constraintId: string,
  pos: [number, number],
): void {
  applyPortedMutation(doc, { type: 'set_constraint_pos', featureId, constraintId, pos })
}

/** Set the orientation sign (+1 / -1) of a directional dimension. Normalized to
 *  +1/-1 so a stray magnitude can never leak into the residual scaling. */
export function applySetConstraintSign(
  doc: PartDoc,
  featureId: string,
  constraintId: string,
  sign: number,
): void {
  applyPortedMutation(doc, { type: 'set_constraint_sign', featureId, constraintId, sign })
}

/**
 * Flip a dimension between a driver and a reference measurement. The value a
 * caller passes when un-driving is the measurement the label showed: storing it
 * keeps the geometry where it was when the dimension stops measuring. A driven
 * row keeps its last measurement as a seed, but readers always show the current
 * solve instead. Every refusal throws before a write, so undo sees no half step.
 */
export function applySetConstraintDriven(
  doc: PartDoc,
  featureId: string,
  constraintId: string,
  driven: boolean,
  value?: number,
): void {
  // The bridge refuses a whole mutation carrying a non-finite number. This
  // applier's TypeScript shape still clears `driven` and then ignores the bad
  // value, so a bad value is dropped here rather than aborting the clear.
  const safeValue = value !== undefined && !Number.isFinite(value) ? undefined : value
  applyPortedMutation(doc, {
    type: 'set_constraint_driven', featureId, constraintId, driven,
    ...(safeValue !== undefined ? { value: safeValue } : {}),
  })
}

export function applyAddEntity(
  doc: PartDoc,
  featureId: string,
  kind: string,
  params: number[],
  entityId?: string,
  fit?: FitSplineAddOptions,
  dimensions?: boolean,
): void {
  // A fit spline's params are the fit points, not a fixed layout; Rust reads
  // its tangents and turns them into handles.
  if (kind === 'fit_spline') {
    applyAddFitSpline(doc, featureId, params, entityId, fit)
    return
  }
  // The drive refuses a degenerate seed through the same rule; the Rust
  // reducer refuses it silently, so the diagnostic a tool author reads stays
  // here. A double click on one spot is the usual zero-length line.
  if (allFinite(params)) {
    const sizeProblem = entitySizeProblem(kind, params)
    if (sizeProblem !== null) {
      warn(`applyAddEntity: ${sizeProblem}`, { featureId, kind, params })
      return
    }
  }
  const eid = applyPortedMutationReport(doc, {
    type: 'add_entity', featureId, kind, params,
    ...(entityId !== undefined ? { entityId } : {}),
  })
  if (typeof eid !== 'string') return
  // The size is the one DOF a single entity author can close here; position and
  // rotation still need an anchor or a neighbour (add_constraint).
  if (dimensions === true) {
    const stored = findSketchFeature(doc, featureId)?.initial?.[eid]
    if (stored !== undefined) applyEntityDimension(doc, featureId, kind, eid, stored)
  }
}

/** Add the size dimension `dimensions: true` authors for a single entity, when
 *  the kind has one the solver can drive: a line's length, a circle's or arc's
 *  radius. Splines, ellipses and points have no such value. */
function applyEntityDimension(
  doc: PartDoc,
  featureId: string,
  kind: string,
  entityId: string,
  params: readonly number[],
): void {
  const ref = `entity:${featureId}:${entityId}`
  if (kind === 'line') {
    applyAddConstraint(doc, featureId, 'length', [ref], round(Math.hypot(params[2] - params[0], params[3] - params[1])))
  } else if (kind === 'circle' || kind === 'arc') {
    applyAddConstraint(doc, featureId, 'radius', [ref], round(params[2]))
  }
}

/** What a face projection needs besides the doc: the face's boundary this
 *  instant. Injected so the applier stays pure and the drive/UI can answer from
 *  the last solved bodies rather than reaching into a store. `members` lets a
 *  recorded mutation (or a direct caller) carry the map, which is what keeps a
 *  replay independent of a live solve. */
export interface AddProjectionOptions {
  faceBoundary?: FaceBoundaryLookup
  members?: Record<string, string>
  excluded?: string[]
  // Creation-time construction flag: a face source applies it to the whole
  // wire, a single-entity source to the held row.
  construction?: boolean
}

/** True when a supplied map is exactly what the loader would derive for this
 *  constraint id: construction tokens only, each id the derived form. */
function derivedMemberMap(constraintId: string, members: Record<string, string>): boolean {
  const tokens = Object.keys(members)
  if (tokens.some(token => !/^u\|[0-9A-Za-z_]+$/.test(token))) return false
  const expected = deriveMemberIds(constraintId, tokens)
  return tokens.every(token => members[token] === expected[token])
}

export interface AddedFaceProjection {
  constraintId: string
  members: Record<string, string>
}

export function applyAddProjectedEntity(
  doc: PartDoc,
  featureId: string,
  kind: string,
  source: string,
  entityId?: string,
  constraintId?: string,
  options: AddProjectionOptions = {},
): AddedFaceProjection | undefined {
  // A sketch source names a document row the solve must later resolve. Refuse
  // one that can never do so (self, missing sketch/entity, a later sketch, a $
  // chain that closes on itself) before any container is materialized, so the
  // refusal leaves the document byte-identical. A face source and a body query
  // keep their own resolution paths below.
  if (!isFaceProjectionSource(source)) {
    const problem = describeProjectionSourceProblem(doc, featureId, source, entityId)
    if (problem !== null) throw new MutationRefusal(problem)
  }
  // A face projects as one live constraint whose members are derived, not as one
  // held entity per boundary edge. The Rust reducer validates and stores the
  // map; only the solve-side half (the boundary and the face's derived id) is
  // answered here, read-only, before the crossing.
  const face = isFaceProjectionSource(source)
    ? faceProjectionPlan(doc, featureId, source, constraintId, options)
    : { constraintId, members: options.members }
  const report = applyPortedMutationReport(doc, {
    type: 'add_projected_entity', featureId, kind, source,
    ...(entityId !== undefined ? { entityId } : {}),
    ...(face.constraintId !== undefined ? { constraintId: face.constraintId } : {}),
    ...(face.members !== undefined ? { members: face.members } : {}),
    ...(options.excluded !== undefined ? { excluded: options.excluded } : {}),
    ...(options.construction !== undefined ? { construction: options.construction } : {}),
  })
  if (report === null || typeof report !== 'object') return undefined
  return report as AddedFaceProjection
}

/** The face add's constraint id and member map, as the reducer must store
 *  them. A supplied map (a recorded mutation, a direct caller) passes through
 *  when it is the form the loader derives; otherwise the boundary recomputes
 *  one, drawing the constraint id past ids a frozen projection left behind. An
 *  answer the reducer will refuse (no id, no boundary, a duplicate face) is
 *  handed on unchanged so the refusal happens in one place. */
function faceProjectionPlan(
  doc: PartDoc,
  featureId: string,
  source: string,
  constraintId: string | undefined,
  options: AddProjectionOptions,
): { constraintId?: string; members?: Record<string, string> } {
  const baseCid = constraintId ?? faceProjectionConstraintId(source) ?? undefined
  const passThrough = { constraintId: baseCid, members: options.members }
  const feature = findSketchFeature(doc, featureId)
  if (baseCid === undefined || feature === undefined) return passThrough
  const constraints = feature.constraints ?? []
  // One projection per face and one per id: the reducer refuses both.
  if (constraints.some((c) => c.id === baseCid)) return passThrough
  if (constraints.some((c) => c.kind === 'projection' && c.source === source && c.target === undefined)) {
    return passThrough
  }
  let members = options.members
  if (members !== undefined && derivedMemberMap(baseCid, members)) {
    if (Object.keys(members).length === 0) warnEmptyFace(featureId, source)
    return passThrough
  }
  if (options.faceBoundary === undefined) return passThrough
  // Without a solved boundary there is no member set to record; the reducer
  // refuses a face add with no map.
  const boundary = options.faceBoundary(source)
  if (boundary === null) return { constraintId: baseCid }
  // A frozen projection leaves its member rows under the same derived ids. A
  // later re-pick of that face must not collide with them, so the constraint id
  // (and with it every member id) draws past the taken ones.
  const taken = new Set((feature.entities ?? []).map((entity) => entity.id))
  let cid = baseCid
  for (let suffix = 1; ; suffix++) {
    cid = suffix === 1 ? baseCid : `${baseCid}_${suffix}`
    if (constraints.some((c) => c.id === cid)) continue
    members = reconcileFaceProjection({ id: cid, members: {} }, boundary).members
    if (!Object.values(members).some((id) => taken.has(id))) break
  }
  if (Object.keys(members ?? {}).length === 0) warnEmptyFace(featureId, source)
  return { constraintId: cid, members }
}

/** A face with no boundary edge has nothing to project: a targetless
 *  constraint with no members could neither freeze nor report. */
function warnEmptyFace(featureId: string, source: string): void {
  warn('applyAddProjectedEntity: the face has no boundary edge to project; refusing it', {
    featureId, source,
  })
}

export function applyAddEntityWithConstraint(
  doc: PartDoc,
  featureId: string,
  kind: string,
  params: number[],
  vertexKey: string,
  snapVertexId: string | undefined,
  constraintKind: string,
  snapEntityRef?: string,
  entityId?: string,
  fit?: FitSplineAddOptions,
): void {
  if (kind === 'fit_spline') {
    const eid = applyAddFitSpline(doc, featureId, params, entityId, fit)
    if (!eid) return
    let target: string
    if (snapEntityRef) target = snapEntityRef
    else if (snapVertexId && snapVertexId.startsWith('@builtin_')) target = snapVertexId
    else if (snapVertexId) target = snapVertexId
    else return
    applyAddConstraint(doc, featureId, constraintKind, [
      `vertex:${featureId}:${eid}:${vertexKey}`,
      target,
    ])
    return
  }
  // Seed params are stored at the document's number precision (same gate as
  // applyAddEntity); refusing here keeps the snap constraint from being authored
  // against an entity that was never created. Before resolveSketch, so the skip
  // itself adds no empty container to the document.
  if (!allFinite(params)) {
    warn('applyAddEntityWithConstraint: ignoring non-finite seed params', { featureId, kind, params })
    return
  }
  // Same size floor as applyAddEntity: the snap constraint must never be
  // authored against an entity that was not created.
  const sizeProblem = entitySizeProblem(kind, params)
  if (sizeProblem !== null) {
    warn(`applyAddEntityWithConstraint: ${sizeProblem}`, { featureId, kind, params })
    return
  }
  const feature = resolveSketch(doc, featureId, 'entities', 'initial', 'constraints')
  if (!feature) return
  const eid = mintEntityId(feature.entities, entityId)
  feature.entities.push({ id: eid, kind })
  feature.initial[eid] = params.map(round)

  let target: string
  if (snapEntityRef) {
    // Entity path snap: constraint references the entity directly
    target = snapEntityRef
  } else if (snapVertexId && snapVertexId.startsWith('@builtin_')) {
    target = snapVertexId
  } else if (snapVertexId) {
    // Use snapVertexId directly: it encodes "vertex:sourceFeatId:entityId:key".
    // Reconstructing with featureId would break cross-sketch snaps by replacing
    // the source feature ID with the current sketch's ID.
    target = snapVertexId
  } else {
    return
  }

  // Create constraint between new entity vertex and snapped target
  applyAddConstraint(doc, featureId, constraintKind, [
    `vertex:${featureId}:${eid}:${vertexKey}`,
    target,
  ])
}

/** Materialize a real `point` entity at a curve-curve contact (a tangency or an
 *  intersection) and pin it to every curve through the point with a
 *  `coincident`-to-locus constraint.
 *
 *  Point-on-curve is just the locus form of `coincident` (see `r_coincident` in
 *  the solver): `coincident(pointVertex, entityLocus)` -- where the locus ref is
 *  the whole entity `entity:<fid>:<eid>` with no vertexKey -- keeps the point on
 *  that curve. With >= 2 curves the point is pinned to the contact and stays
 *  there as the sketch solves, so it becomes a normal draggable point that other
 *  constraints can reference. Fewer than 2 distinct usable loci authors a free
 *  point with no constraint: a single locus is not an intersection. */
export function applyAddPointAtIntersection(
  doc: PartDoc,
  featureId: string,
  at: [number, number],
  curveEntityIds: string[],
): string | null {
  // The contact location becomes the point's seed at the document's number
  // precision. A malformed `isect:` handle parses to NaN upstream, so the gate
  // lives here rather than at the one call seam, and before resolveSketch: a
  // refused handle must not leave an empty container behind. Null tells the
  // caller nothing was materialized.
  if (!allFinite(at)) {
    warn('applyAddPointAtIntersection: ignoring non-finite location', { featureId, at })
    return null
  }
  const feature = resolveSketch(doc, featureId, 'entities', 'initial')
  if (!feature) return null

  // Usable loci: distinct, existing, non-point curves. A point entity has no
  // locus to lie on; construction curves are allowed (a construction tangency is
  // still a real contact point).
  const seen = new Set<string>()
  const loci: string[] = []
  for (const cid of curveEntityIds) {
    if (seen.has(cid)) continue
    seen.add(cid)
    const def = feature.entities.find(e => e.id === cid)
    if (!def || def.kind === 'point') continue
    loci.push(cid)
  }

  const eid = mintEntityId(feature.entities)
  feature.entities.push({ id: eid, kind: 'point' })
  feature.initial[eid] = [round(at[0]), round(at[1])]

  if (loci.length < 2) return eid  // not an intersection; leave a free point
  for (const cid of loci) {
    applyAddConstraint(doc, featureId, 'coincident', [
      `vertex:${featureId}:${eid}:xy`,
      `entity:${featureId}:${cid}`,
    ])
  }
  return eid
}

/** Materialize the inferred point of a dockable host (lazy inferred
 *  materialization). Inserts a real `point` entity P seeded at the host's current
 *  contact location and a `dock` constraint tying P to the host. The dock lowers
 *  (in `partDocToSketches`) to operand locus pins reusing the existing coincident
 *  primitive -- no new solver constraint. P is an ordinary point thereafter: other
 *  constraints reference it, it is draggable, and deleting the host just floats it.
 *
 *  Idempotent: a second materialization of the same host reuses the existing P,
 *  so naming the same contact twice never spawns a duplicate point.
 *
 *  Returns the materialized point's entity id (new or reused), or null when the
 *  host does not exist. The id lets the caller rewrite an authored constraint to
 *  reference the point -- the materialize-on-reference path in applyAddConstraint. */
export function applyAddDock(
  doc: PartDoc,
  featureId: string,
  at: [number, number],
  hostConstraintId: string,
): string | null {
  const feature = resolveSketch(doc, featureId, 'entities', 'initial', 'constraints')
  if (!feature) return null

  const host = feature.constraints.find(c => c.id === hostConstraintId)
  if (!host) return null  // nothing to dock to

  // Idempotent: reuse the point of an existing dock on the same host. The seed
  // is unused on this path, so it is gated only below where it is persisted.
  const existingDock = feature.constraints.find(c => c.kind === 'dock' && c.host === hostConstraintId)
  if (existingDock) return _dockPointId(existingDock, new Set(feature.entities.map(e => e.id)))

  // The contact seed is stored at the document's number precision.
  // dockLocationOf can hand back a non-finite pair for a degenerate host, so
  // gate before the point is minted.
  if (!allFinite(at)) {
    warn('applyAddDock: ignoring non-finite contact location', { featureId, hostConstraintId, at })
    return null
  }

  const eid = mintEntityId(feature.entities)
  feature.entities.push({ id: eid, kind: 'point' })
  feature.initial[eid] = [round(at[0]), round(at[1])]

  const cid = uniqueConstraintId(feature.constraints, 'dock')
  feature.constraints.push({
    id: cid,
    kind: 'dock',
    point: parseTarget(`vertex:${featureId}:${eid}:xy`, featureId),
    host: hostConstraintId,
  })
  return eid
}

/** Extract the point entity id a `dock` constraint names, from either the live
 *  `$<eid>xy` wire form or the resolved `{entity, point}` dict form. */
function _dockPointId(dock: PartConstraint, knownIds: Set<string>): string | null {
  const ref = dock.point
  if (ref && typeof ref === 'object') {
    const e = (ref as { entity?: unknown }).entity
    // Membership matters as much here as on the wire form below: a dict ref left
    // behind by a deleted point would hand the caller a dead id, and the
    // idempotence reuse in applyAddDock would rewrite a constraint onto it.
    return typeof e === 'string' && knownIds.has(e) ? e : null
  }
  if (typeof ref === 'string' && ref.startsWith('$')) {
    const bare = ref.slice(1)
    if (bare.endsWith('xy')) {
      const eid = bare.slice(0, -2)
      if (knownIds.has(eid)) return eid
    }
  }
  return null
}

/** Materialize-on-reference: replace any inferred-point handle in a constraint's
 *  target list with the vertex ref of its materialized point. Naming an inferred
 *  point is what makes it real (lazy inferred materialization). Two handle kinds,
 *  the two halves of the inferred set:
 *
 *  - `dock:<featureId>:<hostId>` -- a dockable host's contact (today a tangent).
 *    Inserts the point + `dock` constraint (or reuses one); the seed is recomputed
 *    from current params via `dockLocationOf`, never carried on the handle.
 *  - `isect:<featureId>:<x>:<y>:<curveA>:<curveB>...` -- a free curve-curve
 *    intersection (no host). The contributing curves are baked into the handle at
 *    pick time, so this just calls `applyAddPointAtIntersection`.
 *
 *  Non-handle targets pass through untouched. Returns null when a `dock:` handle
 *  cannot materialize (its host already carries a dock whose point entity is
 *  gone): there is no vertex to point at and persisting the handle itself would
 *  author an unresolvable `$dock:` ref, so the caller must drop the pick. */
function _resolveInferredTargets(doc: PartDoc, featureId: string, targets: string[]): string[] | null {
  if (!targets.some(t => t.startsWith('dock:') || t.startsWith('isect:'))) return targets
  const feature = findSketchFeature(doc, featureId)
  if (!feature) return targets
  const resolved: string[] = []
  for (const t of targets) {
    if (t.startsWith('dock:')) {
      const parts = t.split(':')
      const fid = parts[1]
      const hostId = parts.slice(2).join(':')  // host ids are colon-free base64url, but be safe
      const at = dockLocationOf(feature.entities ?? [], feature.constraints ?? [], feature.initial ?? {}, hostId)
      const pid = applyAddDock(doc, fid, at ?? [0, 0], hostId)
      if (!pid) return null
      resolved.push(`vertex:${fid}:${pid}:xy`)
      continue
    }
    if (t.startsWith('isect:')) {
      const parts = t.split(':')  // isect, fid, x, y, ...curveIds
      const fid = parts[1]
      // A malformed handle parses to NaN; applyAddPointAtIntersection gates on
      // that itself and returns null, so the target is left alone below rather
      // than rewritten to a NaN pose.
      const at: [number, number] = [parseFloat(parts[2]), parseFloat(parts[3])]
      const curves = parts.slice(4)
      const pid = applyAddPointAtIntersection(doc, fid, at, curves)
      resolved.push(pid ? `vertex:${fid}:${pid}:xy` : t)
      continue
    }
    resolved.push(t)
  }
  return resolved
}

// The sketch-plane reducer moved to Rust (`set_feature_plane`).
