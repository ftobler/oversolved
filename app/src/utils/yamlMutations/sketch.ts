import type { LinearAxis, Mutation, PartDoc } from '@/types/cad'
import type { DragMember } from '@/types/drag'
import { storedRimCount } from '@/utils/constraintOperands'
import { warn, allFinite, findSketchFeature, pointDistanceZeroProblem, MutationRefusal } from './helpers'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { dimensionSizeProblem, entitySizeProblem } from '@/utils/entitySizeProblems'
import { classifyBrepOperand } from '@/tools/operandProjection'
import { applyAddFitSpline, type FitSplineAddOptions } from './fitSpline'
import {
  deriveMemberIds, faceProjectionConstraintId, isFaceProjectionSource, reconcileFaceProjection,
  describeProjectionSourceProblem, projectionDependentsReport, type ProjectionDependentsReport,
} from '@/kernel/features/projectionMembers'
import type { FaceBoundaryLookup } from '@/kernel/features/faceBoundary'
import { applyPortedMutation, applyPortedMutationReport } from '@/session/partMutationBridge'
import { evalExpr } from '@/kernel/evalExpr'

// The rect/ngon/offset sugar lives in a sibling module so this file stays a
// focused set of the core sketch mutations. Re-exported here so the historical
// `@/utils/yamlMutations/sketch` import path keeps naming all of them.
export { applyAddRect, applyAddCenterRect, applyAddNgon, applyAddThreePointArc, applyAddOffset, offsetSideFactors } from './sketchSugar'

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

/** What `applyAddConstraint` did: appended a row, refused an exact duplicate of
 *  one, or refused the pick for another reason. The editor's authoring probe
 *  reads this so a duplicate it could only see after projection resolution is
 *  reported as redundant rather than silently dropped. */
export type AddConstraintOutcome = 'added' | 'duplicate' | 'refused'

/** The Rust `add_constraint` / `add_entity_with_constraint` report: the outcome
 *  (absent for the entity add) and the dev-console lines the reducer judged. */
interface ConstraintAddReport {
  outcome?: AddConstraintOutcome
  warnings?: Array<{ message: string; detail: unknown }>
}

/** Print the reducer's warnings here, where the dev console is, and read its
 *  outcome. A bridge refusal (a non-finite payload number) answers null. */
function readConstraintReport(report: unknown): AddConstraintOutcome {
  if (report === null || typeof report !== 'object') return 'refused'
  const { outcome, warnings } = report as ConstraintAddReport
  for (const { message, detail } of warnings ?? []) warn(message, detail)
  return outcome ?? 'refused'
}

/** The `?` targets the reducer may treat as B-rep edge or vertex operands. The
 *  query parser lives here, so the classification crosses as context. */
function brepOperandsOf(targets: readonly string[]): string[] {
  return targets.filter(target => classifyBrepOperand(target) !== null)
}

/** A non-finite number crosses as its spelling: JSON has none, and the reducer
 *  still tells a NaN radius (refused) from a NaN length (stored valueless). An
 *  untyped caller's null crosses as NaN: a JSON null would read as an absent
 *  value, while the TypeScript applier judged it as a present non-number (the
 *  refusal sentence now says NaN where it said null). */
function authoredNumber(value: number | string): number | string {
  if (typeof value === 'string') return value
  if (value === null) return 'NaN'
  return Number.isFinite(value) ? value : String(value)
}

/** The `add_constraint` payload as it crosses: `value` may be spelled. */
type AddConstraintWire = Omit<Extract<Mutation, { type: 'add_constraint' }>, 'value'> & {
  value?: number | string
}

/**
 * Author one constraint through the Rust reducer (`add_constraint`), which
 * judges the pick, materializes the inferred points a `dock:`/`isect:` handle
 * names, projects a cross-sketch operand and appends the row. A refusal of the
 * pick is an outcome, not a throw; a `driven`/`hold` flag on a kind that cannot
 * carry it throws `MutationRefusal`.
 */
export function applyAddConstraint(
  doc: PartDoc,
  featureId: string,
  kind: string,
  targets: string[],
  value?: number | string,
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
  // A diameter drawn as a linear dimension along this sketch axis; the reducer
  // refuses it on any other kind.
  linearAxis?: LinearAxis,
  // A dimension's optional expression name.
  name?: string,
): AddConstraintOutcome {
  // A non-finite pos or sign is never stored, exactly as if it were absent; a
  // value keeps its meaning (see authoredNumber).
  const finitePos = pos !== undefined && Number.isFinite(pos[0]) && Number.isFinite(pos[1])
  const wire: AddConstraintWire = {
    type: 'add_constraint', featureId, kind, targets,
    ...(value !== undefined ? { value: authoredNumber(value) } : {}),
    ...(finitePos ? { pos } : {}),
    ...(sign !== undefined && Number.isFinite(sign) ? { sign } : {}),
    ...(linearAxis !== undefined ? { linear_axis: linearAxis } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(driven === true ? { driven } : {}),
    ...(hold === true ? { hold } : {}),
    ...(name !== undefined ? { name } : {}),
  }
  // The spelled value is the one field wider than the typed union; Rust's
  // `ConstraintValue` reads it.
  const report = applyPortedMutationReport(doc, wire as Mutation, { brepOperands: brepOperandsOf(targets) })
  return readConstraintReport(report)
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
  value: number | string,
  // A fresh placement's scale centre. The ported reducer owns the eligibility
  // and the scale; this applier only carries the field across the parity
  // surface so a scaling write cannot silently become a plain one.
  rescaleAbout?: [number, number],
): void {
  // The value rules stay in the applier as the authoring diagnostic the Rust
  // reducer deliberately does not print: both no-op the same seed, and a test
  // pins that the coincident case still warns. An expression is judged by its
  // constant value; a variable name defers to the solve.
  const sketch = findSketchFeature(doc, featureId)
  const constraint = sketch?.constraints?.find(c => c.id === constraintId)
  if (constraint) {
    const evaluated = typeof value === 'string' ? evalExpr(value, {}) : value
    if (!Number.isNaN(evaluated)) {
      if (constraint.kind === 'length' && evaluated < 0) {
        warn('applySetConstraintValue: length must be greater than 0', {
          featureId, constraintId, value,
        })
        return
      }
      const zeroProblem = isConstraintKindName(constraint.kind)
        ? pointDistanceZeroProblem(constraint.kind, evaluated, storedRimCount(sketch, constraint)) : null
      const sizeProblem = zeroProblem === null ? dimensionSizeProblem(constraint.kind, evaluated) : null
      const problem = zeroProblem ?? sizeProblem
      if (problem !== null) {
        warn(`applySetConstraintValue: ${problem}`, { featureId, constraintId, value })
        return
      }
    }
  }
  applyPortedMutation(doc, {
    type: 'set_constraint_value', featureId, constraintId, value,
    ...(rescaleAbout !== undefined && { rescale_about: rescaleAbout }),
  })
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

export function applySetConstraintName(
  doc: PartDoc,
  featureId: string,
  constraintId: string,
  name: string | null,
): void {
  applyPortedMutation(doc, { type: 'set_constraint_name', featureId, constraintId, name })
}

export function applyAddEntity(
  doc: PartDoc,
  featureId: string,
  kind: string,
  params: number[],
  entityId?: string,
  fit?: FitSplineAddOptions,
  dimensions?: boolean,
  construction?: boolean,
): void {
  // A fit spline's params are the fit points, not a fixed layout; Rust reads
  // its tangents and turns them into handles.
  if (kind === 'fit_spline') {
    applyAddFitSpline(doc, featureId, params, entityId, {
      ...fit,
      ...(construction === true ? { construction: true } : {}),
    })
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
  // `dimensions: true` adds the size dimension in the same reducer: a line's
  // length, a circle's or arc's radius. Its report then carries that add's
  // warnings beside the id.
  const report = applyPortedMutationReport(doc, {
    type: 'add_entity', featureId, kind, params,
    ...(entityId !== undefined ? { entityId } : {}),
    ...(dimensions === true ? { dimensions } : {}),
    ...(construction === true ? { construction: true } : {}),
  })
  if (dimensions === true) readConstraintReport(report)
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

/** The `add_projected_entity` payload the reducer reads, after the host has
 *  resolved the selector, checked that the source can ever resolve, and derived
 *  a face projection's member ids. Applying it is the same crossing; the
 *  session needs the resolved form as well, because it journals what it sends
 *  and Rust never sees the applier's derived report. */
export function resolveAddProjectedEntity(
  doc: PartDoc,
  featureId: string,
  kind: string,
  source: string,
  entityId?: string,
  constraintId?: string,
  options: AddProjectionOptions = {},
): Mutation {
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
  return {
    type: 'add_projected_entity', featureId, kind, source,
    ...(entityId !== undefined ? { entityId } : {}),
    ...(face.constraintId !== undefined ? { constraintId: face.constraintId } : {}),
    ...(face.members !== undefined ? { members: face.members } : {}),
    ...(options.excluded !== undefined ? { excluded: options.excluded } : {}),
    ...(options.construction !== undefined ? { construction: options.construction } : {}),
  }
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
  const wired = resolveAddProjectedEntity(
    doc, featureId, kind, source, entityId, constraintId, options,
  )
  const report = applyPortedMutationReport(doc, wired)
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
  construction?: boolean,
): void {
  // The reducer refuses a bad seed silently, so the diagnostic a tool author
  // reads stays here (the same gate as applyAddEntity). A fit spline's params
  // are fit points with no size rule; the bridge refuses its non-finite ones.
  if (kind !== 'fit_spline') {
    if (!allFinite(params)) {
      warn('applyAddEntityWithConstraint: ignoring non-finite seed params', { featureId, kind, params })
      return
    }
    const sizeProblem = entitySizeProblem(kind, params)
    if (sizeProblem !== null) {
      warn(`applyAddEntityWithConstraint: ${sizeProblem}`, { featureId, kind, params })
      return
    }
  }
  // The snap target is used verbatim: it encodes its own source feature, so a
  // cross-sketch snap keeps naming the other sketch.
  const report = applyPortedMutationReport(doc, {
    type: 'add_entity_with_constraint', featureId, kind, params, vertexKey, constraintKind,
    ...(snapVertexId !== undefined ? { snapVertexId } : {}),
    ...(snapEntityRef !== undefined ? { snapEntityRef } : {}),
    ...(entityId !== undefined ? { entityId } : {}),
    ...(fit?.tangents !== undefined ? { tangents: fit.tangents } : {}),
    ...(fit?.tangentScale !== undefined ? { tangentScale: fit.tangentScale } : {}),
    ...(construction === true || fit?.construction === true ? { construction: true } : {}),
  }, { brepOperands: brepOperandsOf([snapEntityRef || snapVertexId || '']) })
  readConstraintReport(report)
}

/** A snapped vertex drag release: the drop (as `move_vertex`), then the snap
 *  constraint on `snapVertexId ?? snapEntityRef`, in one Rust apply so the
 *  release is one undo step. The add's warnings print here; a duplicate snap
 *  still moves the vertex. A non-finite number anywhere in the payload is the
 *  bridge's refusal of the whole release, so the snap is not added either. */
export function applyMoveVertexWithConstraint(
  doc: PartDoc,
  m: Extract<Mutation, { type: 'move_vertex_with_constraint' }>,
): void {
  const report = applyPortedMutationReport(doc, m, {
    brepOperands: brepOperandsOf([m.snapVertexId ?? m.snapEntityRef ?? '']),
  })
  readConstraintReport(report)
}
// The sketch-plane reducer moved to Rust (`set_feature_plane`).
