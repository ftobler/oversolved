import type { PartConstraint, PartDoc, PlaneTransform, SketchFeature } from '@/types/cad'
import { hasUsableCastRow } from '@/kernel/features/projectionMembers'
import { CONSTRAINT_REF_FIELDS, refMatchesEntity, round } from './helpers'

// The write-back has to keep the authored geometry recognisable to every
// consumer that compares doc content. The solver decides what it moved (its
// `entity_moved` report, with the tolerance knowledge living in the crate), so
// this module only asks a second, exact question per component: would writing
// the solved value change the stored bytes? `round(v) === e || v === e` is that
// question, not a tolerance. It covers the two cases the solver's report cannot:
// a projected entity, whose doc value is a rounded cache of a freshly re-derived
// projection, and a value that already sits on the document grid.
//
// The map is rebuilt with new arrays rather than rounded in place: it belongs to
// the solve result record, which the caller still renders from
// (unflattenGeometry) and still compares against the doc in useSolver's identity
// guard. Rounding a shared array under it would rewrite the solver's own numbers.
function roundGeometry(geometry: Record<string, number[]>): Record<string, number[]> {
  const rounded: Record<string, number[]> = {}
  for (const [key, values] of Object.entries(geometry)) {
    rounded[key] = values.map(v => round(v))
  }
  return rounded
}

// Solved geometry adoption and the derived projection facts are the ONLY
// write-back the generic solve owns. The superfluous/projection_error flags are
// solve-time facts and live in solveResults, so undo never fights an invisible
// re-delete. Three facts the document row itself carries are derived from the
// source, not authored: the kind a projected entity resolved to, a face
// projection's member id map and last good cast geometry, and whether the
// projection's source is dormant. All are installed here, with no undo entry.
//
// `moved` is the solver's per-entity report: an entity absent from it was not
// moved by more than half a storage step, so the authored array is kept by
// reference. A projected entity is never kept that way even when the solver
// reports it unmoved (a projection is pinned, so it always is): its doc value
// is a rounded cache that the fresh projection may legitimately outgrow. An
// absent set means no report reached this call; every entity then has to pass
// the exact no-op test on its own.
//
// Derived face-projection members are NOT document rows: the solve reports them
// under `projectionMembers` so this pass installs only their id map on the
// constraint, never an `initial` block or an entity row. A settled solve that
// derives the same members installs nothing.
//
// Returns whether it installed anything. The headless flush uses that as its
// settle signal: the install is the solve rounded to the document grid, and a
// solve seeded from it can land elsewhere, so the reply must be built from
// another solve of the stored document. A non-sketch feature and a solve that
// agreed with the authored spelling both report false.
export interface ProjectionMemberEdit {
  members: Record<string, string>
  // A token whose edge left the resolved face: its member id stays in `members`
  // for a return, but its cast row is dropped.
  orphans?: readonly string[]
  // The member rows this solve produced, with their solved kinds. `params` is
  // the report's copy, used when the solve did not publish the member geometry.
  entities?: readonly { id: string; kind: string; params?: readonly number[] }[]
}

export interface SolveProjectionEdits {
  resolvedKinds?: Readonly<Record<string, string>>
  projectionMembers?: Readonly<Record<string, ProjectionMemberEdit>>
  // The solve's `projection_dormant`: the constraints whose source did not
  // resolve, so the write-back marks them dormant and their geometry free. An
  // empty list clears every flag; an omitted key leaves them untouched, so a
  // partial-edit caller cannot silently un-dormant the document.
  dormant?: readonly string[]
}

interface ProjectionCastRow {
  kind: string
  params: number[]
}

function sameStringMap(a: Record<string, string>, b: Readonly<Record<string, string>>): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every((key) => b[key] === a[key])
}

function sameCast(
  stored: Record<string, ProjectionCastRow> | undefined,
  next: Record<string, ProjectionCastRow> | null,
): boolean {
  if (stored === undefined) return next === null
  if (next === null) return false
  const keys = Object.keys(stored)
  if (keys.length !== Object.keys(next).length) return false
  return keys.every((token) => {
    const before = stored[token]
    const after = next[token]
    if (after === undefined || before.kind !== after.kind) return false
    return before.params.length === after.params.length
      && before.params.every((value, index) => value === after.params[index])
  })
}

/**
 * The face projection's next cast map, or null to delete it. Starts from the
 * stored rows so a token this solve did not lower survives (a per-member miss);
 * drops a token the reconcile orphaned or removed from `members`, and refreshes
 * every solved member from the solve's geometry (rounded to the document grid),
 * falling back to the report params. Token order matches the Rust BTreeMap.
 */
function nextCast(
  stored: Record<string, ProjectionCastRow> | undefined,
  edit: ProjectionMemberEdit,
  geometry: Record<string, number[]>,
): Record<string, ProjectionCastRow> | null {
  const orphans = new Set(edit.orphans ?? [])
  const next: Record<string, ProjectionCastRow> = {}
  for (const [token, row] of Object.entries(stored ?? {})) {
    if (edit.members[token] === undefined || orphans.has(token)) continue
    next[token] = { kind: row.kind, params: [...row.params] }
  }
  for (const entity of edit.entities ?? []) {
    const token = Object.keys(edit.members).find(key => edit.members[key] === entity.id)
    if (token === undefined || orphans.has(token)) continue
    const solved = geometry[entity.id]
    const params = solved !== undefined
      ? solved.map(v => round(v))
      : entity.params?.map(v => round(v))
    if (params === undefined) continue
    next[token] = { kind: entity.kind, params }
  }
  const ordered: Record<string, ProjectionCastRow> = {}
  for (const token of Object.keys(next).sort()) ordered[token] = next[token]
  return Object.keys(ordered).length === 0 ? null : ordered
}

/** Adopt each resolved kind on its held entity row, keep each face projection's
 *  member map current, and install the solve's cast and dormancy. All are
 *  functions of the source geometry, never of a user edit, so none records an
 *  undo entry. */
function applyProjectionEdits(
  featureDef: SketchFeature,
  edits: SolveProjectionEdits,
  geometry: Record<string, number[]>,
): boolean {
  let installed = false
  for (const [entityId, kind] of Object.entries(edits.resolvedKinds ?? {})) {
    const entity = featureDef.entities?.find(candidate => candidate.id === entityId)
    if (entity !== undefined && entity.kind !== kind) {
      entity.kind = kind
      installed = true
    }
  }
  const dormant = edits.dormant === undefined ? undefined : new Set(edits.dormant)
  if (dormant !== undefined) {
    for (const constraint of featureDef.constraints ?? []) {
      if (constraint.kind !== 'projection') continue
      const shouldSleep = dormant.has(constraint.id)
      if (shouldSleep && constraint.dormant !== true) {
        constraint.dormant = true
        installed = true
      } else if (!shouldSleep && constraint.dormant !== undefined) {
        delete constraint.dormant
        installed = true
      }
    }
  }
  for (const [constraintId, edit] of Object.entries(edits.projectionMembers ?? {})) {
    const constraint = featureDef.constraints?.find(candidate => candidate.id === constraintId)
    if (constraint === undefined) continue
    if (!sameStringMap(constraint.members ?? {}, edit.members)) {
      if (Object.keys(edit.members).length === 0) delete constraint.members
      else constraint.members = { ...edit.members }
      installed = true
    }
    // A face projection is the only one with a member map; its cast keeps the
    // last good row per token so a later miss can lower it free.
    if (constraint.target !== undefined) continue
    const next = nextCast(constraint.cast, edit, geometry)
    if (sameCast(constraint.cast, next)) continue
    if (next === null) delete constraint.cast
    else constraint.cast = next
    installed = true
  }
  return installed
}

export function applyGeometryToFeature(
  doc: PartDoc,
  featureId: string,
  geometry: Record<string, number[]>,
  moved?: ReadonlySet<string>,
  edits: SolveProjectionEdits = {},
  bakeSolvedGeometry = true,
): boolean {
  const featureDef = (doc.features ?? []).find(f => f.id === featureId)
  if (featureDef?.kind !== 'sketch') return false
  const editsInstalled = applyProjectionEdits(featureDef, edits, geometry)
  // A failed (overconstrained) solve is a least-squares compromise, so its
  // geometry must not move `initial`. The projection facts are different: the
  // kind, the member map, the cast and the dormancy are all derived from the
  // source, and installing a resolving face's cast on the failed solve is what
  // stops a sketch that once failed from ending up dormant with nothing cast.
  // Only the geometry bake is gated.
  if (!bakeSolvedGeometry) return editsInstalled
  const existing = featureDef.initial
  // Member ids are solve-time derived, never stored rows; their geometry must
  // not make the id-set comparison (or the install) think the document grew.
  const derivedIds = new Set<string>()
  for (const edit of Object.values(edits.projectionMembers ?? {})) {
    for (const memberId of Object.values(edit.members)) derivedIds.add(memberId)
  }
  const shapeIds = Object.keys(geometry).filter(id => !derivedIds.has(id))
  // The id set is shape, not movement: an added, dropped or newly projected
  // entity installs the whole map, exactly as before.
  if (existing === undefined || Object.keys(existing).length !== shapeIds.length
    || shapeIds.some(id => existing[id] === undefined)) {
    featureDef.initial = roundGeometry(Object.fromEntries(shapeIds.map(id => [id, geometry[id]])))
    return true
  }
  // Held entities (targets of projection constraints) are pinned, so the solver
  // never reports them moved; their doc value is still a rounded cache of a
  // re-derived one, so they always take the exact no-op test instead.
  const projections = new Set(
    (featureDef.constraints ?? []).filter(c => c.kind === 'projection' && typeof c.target === 'string')
      .map(c => String(c.target).replace(/^\$/, '')),
  )
  const next: Record<string, number[]> = {}
  let installed = false
  for (const id of shapeIds) {
    const after = geometry[id]
    const before = existing[id]
    const keepByReport = before.length === after.length
      && moved !== undefined && !moved.has(id) && !projections.has(id)
    const sameBytes = before.length === after.length
      && after.every((v, i) => round(v) === before[i] || v === before[i])
    if (keepByReport || sameBytes) {
      next[id] = before
    } else {
      next[id] = after.map(v => round(v))
      installed = true
    }
  }
  if (!installed) return editsInstalled
  featureDef.initial = next
  return true
}

type StoredEditFrame = NonNullable<SketchFeature['edit_frame']>

function sameFrame(stored: PlaneTransform | undefined, frame: PlaneTransform): boolean {
  if (stored === undefined) return false
  return stored.rotation.length === frame.rotation.length
    && stored.rotation.every((value, index) => value === frame.rotation[index])
    && stored.origin.length === frame.origin.length
    && stored.origin.every((value, index) => value === frame.origin[index])
}

/**
 * Store the frame a sketch resolved to as its edit-time position, for the
 * viewport to place a sketch whose plane later stops resolving. Display-only:
 * the kernel never reads it and the authored hash drops it.
 *
 * `editingFeatureId` is the sketch open in the editor at the time the solve was
 * *requested*, not when it lands, so a solve that arrives after the exit cannot
 * move the stored frame. An open edit of this sketch always refreshes it; a
 * close, undo, or any later solve only seeds a sketch that has none, so a
 * document authored before this field exists gets a guide on its first solve
 * without an edit ever moving a frame behind the user's back.
 *
 * Returns whether it wrote, so an exact-equal frame keeps the old object (and
 * the save identity guard sees no change).
 */
export function applyEditFrame(
  doc: PartDoc,
  featureId: string,
  frame: PlaneTransform | undefined,
  editingFeatureId: string | null,
): boolean {
  if (frame === undefined) return false
  const feature = (doc.features ?? []).find(candidate => candidate.id === featureId)
  if (feature?.kind !== 'sketch') return false
  // An unplaced sketch has no plane to remember, and clearing the plane dropped
  // any earlier frame: a stale solve must not seed one back into the row.
  if (typeof feature.plane !== 'string' || feature.plane.trim() === '') return false
  if (editingFeatureId !== featureId && feature.edit_frame !== undefined) return false
  if (sameFrame(feature.edit_frame, frame)) return false
  // Fresh arrays: the solver's result is still rendered from, and the stored
  // frame is the document's own copy. The wire frame always carries 9 and 3.
  feature.edit_frame = {
    rotation: [...frame.rotation] as StoredEditFrame['rotation'],
    origin: [...frame.origin] as StoredEditFrame['origin'],
  }
  return true
}

// Whether a sketch solve may be baked into the document's `initial`.
//
// An overconstrained solve is a least-squares compromise, not the geometry the
// user asked for: baking it moves `fixed` geometry, reseeds the next solve from
// the compromise, and the headless settle closes on a document that keeps
// shifting. The render path still shows the best-effort solve with its culprit
// constraints painted; only the stored geometry keeps the last SATISFIED solve
// (or the authored seed on a cold solve). Underconstrained and fully
// constrained solves bake as they always did.
export function shouldBakeSketchGeometry(
  featureResult: { status?: string } | null | undefined,
): boolean {
  return featureResult?.status !== 'overconstrained'
}

// The last-solve facts the Clean up action reads for one sketch.
export interface SketchDanglingFacts {
  projection_errors?: readonly string[]
  dropped_constraints?: ReadonlyArray<{ id: string }>
  constraints?: Readonly<Record<string, { superfluous?: boolean }>>
}

/** The cleanup plan one sketch's last solve implies: the projections it flagged
 *  and every constraint id it would remove (the redundant rows and the ones it
 *  had to ignore). Part.tsx derives the board's Clean up action from this, so
 *  the enabled check and the mutation always name the same plan. */
export function danglingCleanupPlan(
  data: SketchDanglingFacts | null | undefined,
): { projections: string[]; constraints: string[] } {
  return {
    projections: [...(data?.projection_errors ?? [])],
    constraints: [
      ...Object.entries(data?.constraints ?? {})
        .filter(([, constraint]) => constraint.superfluous)
        .map(([cid]) => cid),
      ...(data?.dropped_constraints ?? []).map(dropped => dropped.id),
    ],
  }
}

/** True when a flagged targetless projection is a dead face, not a live one:
 *  the solve marked it dormant and it holds no cast row the user can still see.
 *  A live face with an empty map (every member excluded) stays: its wire is
 *  still the user's, and only the explicit delete freezes it. */
function isDeadFaceProjection(constraint: PartConstraint): boolean {
  return constraint.kind === 'projection'
    && constraint.target === undefined
    && constraint.dormant === true
    && !hasUsableCastRow(constraint)
}

/** The entity id a single-entity projection holds, when its target is a local
 *  ref. A body-query target names nothing inside the sketch. */
function heldEntityId(constraint: PartConstraint): string | null {
  const target = constraint.target
  if (typeof target !== 'string' || !target.startsWith('$')) return null
  return target.slice(1)
}

/** True when a constraint row names any of `ids` in a ref field, the n-ary
 *  `refs` array included. The Rust `constraint_names_any` is the twin. */
function constraintNamesAny(constraint: PartConstraint, ids: ReadonlySet<string>): boolean {
  for (const field of CONSTRAINT_REF_FIELDS) {
    const ref = constraint[field]
    for (const id of ids) if (refMatchesEntity(ref, id)) return true
  }
  const refs = (constraint as { refs?: unknown }).refs
  if (Array.isArray(refs)) {
    for (const ref of refs) {
      for (const id of ids) if (refMatchesEntity(ref, id)) return true
    }
  }
  return false
}

// The explicit cleanup command's handler: removes the projection constraints
// the last solve flagged (a single-edge row with a target, and a face that is
// dormant with nothing cast), plus the redundant rows it named. It then drops
// every constraint that names an id it just removed, so no dangling refs linger
// in the doc; that includes a driven or held row, which names nothing any more
// (unlike the superfluous sweep, where both are kept because they still measure
// or hold real geometry). Undo restores the whole doc.
export function applyRemoveDanglingContent(
  doc: PartDoc,
  perFeature: Record<string, { projections: string[]; constraints: string[] }>,
): void {
  for (const [featureId, { projections, constraints }] of Object.entries(perFeature)) {
    const feature = (doc.features ?? []).find(f => f.id === featureId)
    if (feature?.kind !== 'sketch' || feature.constraints === undefined) continue
    const flagged = new Set(projections)
    const superfluous = new Set(constraints)
    const removedIds = new Set<string>()
    const kept: PartConstraint[] = []
    for (const constraint of feature.constraints) {
      const removableProjection = constraint.kind === 'projection' && flagged.has(constraint.id)
        && (constraint.target !== undefined || isDeadFaceProjection(constraint))
      if (removableProjection) {
        const held = heldEntityId(constraint)
        if (held !== null) removedIds.add(held)
        for (const memberId of Object.values(constraint.members ?? {})) removedIds.add(memberId)
        continue
      }
      // A driven reference is a measurement the author chose, and a held row
      // is a geometric driver kept on purpose to hold a branch. Neither is
      // solver dead weight, even if a stale plan names it: sweeping a held
      // row would delete the constraint the author just added deliberately.
      if (constraint.driven === true || constraint.hold === true || !superfluous.has(constraint.id)) {
        kept.push(constraint)
      }
    }
    feature.constraints = removedIds.size === 0
      ? kept
      : kept.filter(constraint => !constraintNamesAny(constraint, removedIds))
  }
}

// Whether a cleanup plan would actually remove anything from the doc. The
// command is derived from the last solve's flags; the doc may have changed
// since, and an all-absent plan must not push a dead undo entry. Mirrors the
// handler's eligibility rules (a dead face projection, a single-edge projection
// with a target, listed constraints).
export function hasDanglingContentInDoc(
  doc: PartDoc,
  perFeature: Record<string, { projections: string[]; constraints: string[] }>,
): boolean {
  for (const [featureId, { projections, constraints }] of Object.entries(perFeature)) {
    const feature = (doc.features ?? []).find(f => f.id === featureId)
    if (feature?.kind !== 'sketch') continue
    const flagged = new Set(projections)
    const superfluous = new Set(constraints)
    for (const constraint of feature.constraints ?? []) {
      if (constraint.kind === 'projection' && flagged.has(constraint.id)
        && (constraint.target !== undefined || isDeadFaceProjection(constraint))) return true
      // Mirror the handler exactly: a held row is not eligible either, so an
      // all-held plan cannot push a dead undo entry.
      if (superfluous.has(constraint.id) && !constraint.driven && constraint.hold !== true) return true
    }
  }
  return false
}
