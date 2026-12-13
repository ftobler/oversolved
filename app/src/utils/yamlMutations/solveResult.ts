import type { PartDoc, PlaneTransform, SketchFeature } from '@/types/cad'
import { round } from './helpers'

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
): boolean {
  const featureDef = (doc.features ?? []).find(f => f.id === featureId)
  if (featureDef?.kind !== 'sketch') return false
  const editsInstalled = applyProjectionEdits(featureDef, edits, geometry)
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

// The explicit cleanup command's handler: removes the projected entities and the
// constraints the last solve flagged (redundant rows and the ones it could not
// use), then drops any constraint that references a removed entity so no
// dangling refs linger in the doc. Only source-carrying entities are eligible
// for removal (a flagged entity without a source is a plain sketch entity and is
// kept). Undo restores the whole doc.
export function applyRemoveDanglingContent(
  doc: PartDoc,
  perFeature: Record<string, { projections: string[]; constraints: string[] }>,
): void {
  for (const [featureId, { projections, constraints }] of Object.entries(perFeature)) {
    const feature = (doc.features ?? []).find(f => f.id === featureId)
    if (feature?.kind !== 'sketch') continue
    const flagged = new Set(projections)
    if (feature.constraints) {
      const superfluous = new Set(constraints)
      feature.constraints = feature.constraints.filter(
        // A driven reference is a measurement the author chose, and a held row
        // is a geometric driver kept on purpose to hold a branch. Neither is
        // solver dead weight, even if a stale plan names it: sweeping a held
        // row would delete the constraint the author just added deliberately.
        c => (c.driven === true || c.hold === true || !superfluous.has(c.id))
          // A targetless projection is a live face projection (the schema
          // reserves that form for it), even when its member map is empty after
          // all members were excluded. Cleaning it would delete the constraint
          // and its wire for good; only the user's explicit delete freezes it.
          && !(flagged.has(c.id) && c.kind === 'projection' && c.target !== undefined),
      )
    }
  }
}

// Whether a cleanup plan would actually remove anything from the doc. The
// command is derived from the last solve's flags; the doc may have changed
// since, and an all-absent plan must not push a dead undo entry. Mirrors the
// handler's eligibility rules (projection constraints, listed constraints).
export function hasDanglingContentInDoc(
  doc: PartDoc,
  perFeature: Record<string, { projections: string[]; constraints: string[] }>,
): boolean {
  for (const [featureId, { projections, constraints }] of Object.entries(perFeature)) {
    const feature = (doc.features ?? []).find(f => f.id === featureId)
    if (feature?.kind !== 'sketch') continue
    if (projections.some(cid => (feature.constraints ?? []).some(c =>
      c.id === cid && c.kind === 'projection' && c.target !== undefined))) return true
    // Mirror the handler exactly: a held row is not eligible either, so an
    // all-held plan cannot push a dead undo entry.
    if (constraints.some(cid => (feature.constraints ?? []).some(c => c.id === cid && !c.driven && c.hold !== true))) return true
  }
  return false
}
