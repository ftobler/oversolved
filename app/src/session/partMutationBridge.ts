// The bridge between the TypeScript part editor and the Rust reducer.
//
// Phase 3 moves the mutation family by family. A ported family's applier is a
// thin call here: the host serialises its live document, Rust applies the typed
// mutation and the result is reconciled back into the caller's object, so every
// existing caller keeps its in-place mutation shape. The solver write-back is
// unaffected; it never goes through this path.
//
// The consumed-sketch and derived-visibility rules still live in the TypeScript
// query code, so the context carries their answer rather than reimplementing
// them inside the reducer.

import type { PartDoc, Mutation } from '@/types/cad'
import {
  applyPartMutation,
  partMutationIdempotence,
  partMutationIdempotenceInstalled,
  type PartMutationContext,
} from '@/persistence/partLoad'
import { MutationRefusal, randomId, warn } from '@/utils/yamlMutations/helpers'
import { allConsumedSketchIds } from '@/utils/query/consumedSketches'
import { docVisibleFeatureIds } from '@/utils/featureVisibility'

/** The mutation types whose reducer is Rust. A family joins this table when
 *  its parity window is green; its TypeScript applier is deleted in the same
 *  batch. The literal keys let the compile-time guard in
 *  `hooks/mutationIdempotence.ts` prove the tables still cover the union. */
export const PORTED_MUTATION_TYPES = {
  // part style
  rename_part: true,
  set_part_color: true,
  set_part_transparency: true,
  set_part_metalness: true,
  set_part_roughness: true,
  set_part_transmission: true,
  set_part_finish: true,
  set_body_visibility: true,
  // feature administration
  set_feature_plane: true,
  add_sketch: true,
  delete_feature: true,
  set_feature_visibility: true,
  add_plane: true,
  set_plane_definition_field: true,
  rename_feature: true,
  toggle_sketch_plane_visibility: true,
  toggle_plane_visibility: true,
  reorder_features: true,
  reorder_pick_field: true,
  clear_pick_field: true,
  set_feature_suppression: true,
  set_length_unit: true,
  set_view_option: true,
  // feature definitions
  add_extrude: true,
  set_extrude_field: true,
  add_extrude_profile: true,
  remove_extrude_profile: true,
  add_revolve: true,
  set_revolve_field: true,
  add_revolve_profile: true,
  remove_revolve_profile: true,
  add_wrap: true,
  set_wrap_field: true,
  add_sweep: true,
  set_sweep_field: true,
  add_sweep_profile: true,
  remove_sweep_profile: true,
  add_sweep_path: true,
  remove_sweep_path: true,
  add_import_step: true,
  add_fillet: true,
  add_chamfer: true,
  set_fillet_field: true,
  set_chamfer_field: true,
  add_fillet_edge: true,
  remove_fillet_edge: true,
  add_chamfer_edge: true,
  remove_chamfer_edge: true,
  add_shell: true,
  set_shell_field: true,
  add_shell_face: true,
  remove_shell_face: true,
  add_move_face: true,
  set_move_face_field: true,
  add_move_face_ref: true,
  remove_move_face_ref: true,
  add_delete_face: true,
  add_delete_face_ref: true,
  remove_delete_face_ref: true,
  add_boolean: true,
  set_boolean_field: true,
  add_boolean_tool: true,
  remove_boolean_tool: true,
  add_linear_pattern: true,
  set_linear_pattern_field: true,
  add_circular_pattern: true,
  set_circular_pattern_field: true,
  add_curve_pattern: true,
  set_curve_pattern_field: true,
  add_curve_pattern_path: true,
  remove_curve_pattern_path: true,
  add_instance_pattern: true,
  set_instance_pattern_field: true,
  add_instance_pattern_target: true,
  remove_instance_pattern_target: true,
  add_derive_part: true,
  set_derive_part_field: true,
  add_derive_part_target: true,
  remove_derive_part_target: true,
  set_derive_source: true,
  add_pattern: true,
  add_pattern_source: true,
  remove_pattern_source: true,
  add_delete_body: true,
  add_delete_body_ref: true,
  remove_delete_body_ref: true,
  add_hole: true,
  set_hole_field: true,
  add_hole_location: true,
  remove_hole_location: true,
  add_surface_mark: true,
  set_surface_mark_field: true,
  add_surface_mark_face: true,
  remove_surface_mark_face: true,
  add_transform: true,
  set_transform_field: true,
  add_transform_body: true,
  remove_transform_body: true,
  add_mirror: true,
  set_mirror_field: true,
  add_mirror_source: true,
  remove_mirror_source: true,
  add_split: true,
  set_split_field: true,
  add_split_body: true,
  remove_split_body: true,
  add_variable: true,
  set_variable_field: true,
  add_helix: true,
  set_helix_field: true,
  add_sheet_metal_start: true,
  set_sheet_metal_start_field: true,
  add_sheet_edge_flange: true,
  set_sheet_edge_flange_field: true,
  add_sheet_edge_flange_edge: true,
  remove_sheet_edge_flange_edge: true,
  add_sheet_bend: true,
  set_sheet_bend_field: true,
  set_sheet_view: true,
  add_sheet_metal_end: true,
  set_sheet_metal_end_field: true,
  // sketch
  toggle_construction: true,
  set_constraint_pos: true,
  set_constraint_sign: true,
  set_constraint_value: true,
  set_constraint_driven: true,
  set_constraint_name: true,
  move_vertex: true,
  move_entity: true,
  move_sketch_group: true,
  resize_circle: true,
  add_entity: true,
  insert_fit_point: true,
  set_fit_spline_handle: true,
  delete: true,
  freeze_projection: true,
  add_projected_entity: true,
  // sketch: constraint authoring
  add_constraint: true,
  add_entity_with_constraint: true,
  move_vertex_with_constraint: true,
  // sketch copies and imports
  mirror_entities: true,
  pattern_entities: true,
  paste_sketch_entities: true,
  import_dxf: true,
  add_text: true,
  // sketch: sugar
  add_rect: true,
  add_center_rect: true,
  add_ngon: true,
  add_three_point_arc: true,
  apply_offset: true,
  // sketch: piece rewrites
  fillet_corners: true,
  split_entity: true,
  trim_entity: true,
  extend_entity: true,
  // session-level carriers and the document/cleanup writes
  set_rollback: true,
  remove_dangling_content: true,
  edit_session: true,
  preview_commit: true,
} satisfies Partial<Record<Mutation['type'], true>>

/** The ported types Rust classifies as idempotent. The runtime test pins this
 *  against `PartMutation::idempotent()`; the compile-time guard in
 *  `hooks/mutationIdempotence.ts` reads it so a guarded name stays readable. */
export const PORTED_IDEMPOTENT_TYPES = {
  rename_part: true,
  set_part_color: true,
  set_part_transparency: true,
  set_part_metalness: true,
  set_part_roughness: true,
  set_part_transmission: true,
  set_part_finish: true,
  set_body_visibility: true,
  set_feature_plane: true,
  set_feature_visibility: true,
  set_plane_definition_field: true,
  rename_feature: true,
  reorder_features: true,
  reorder_pick_field: true,
  clear_pick_field: true,
  set_feature_suppression: true,
  set_length_unit: true,
  set_view_option: true,
  set_extrude_field: true,
  set_revolve_field: true,
  set_sweep_field: true,
  set_wrap_field: true,
  set_fillet_field: true,
  set_chamfer_field: true,
  set_shell_field: true,
  set_move_face_field: true,
  set_boolean_field: true,
  set_linear_pattern_field: true,
  set_circular_pattern_field: true,
  set_curve_pattern_field: true,
  set_instance_pattern_field: true,
  set_derive_part_field: true,
  set_hole_field: true,
  set_surface_mark_field: true,
  set_transform_field: true,
  set_mirror_field: true,
  set_split_field: true,
  set_variable_field: true,
  set_helix_field: true,
  set_sheet_metal_start_field: true,
  set_sheet_edge_flange_field: true,
  set_sheet_bend_field: true,
  set_sheet_view: true,
  set_sheet_metal_end_field: true,
  remove_extrude_profile: true,
  remove_revolve_profile: true,
  remove_hole_location: true,
  remove_surface_mark_face: true,
  remove_sweep_profile: true,
  remove_sweep_path: true,
  remove_curve_pattern_path: true,
  remove_instance_pattern_target: true,
  remove_derive_part_target: true,
  remove_fillet_edge: true,
  remove_chamfer_edge: true,
  remove_sheet_edge_flange_edge: true,
  remove_shell_face: true,
  remove_move_face_ref: true,
  remove_delete_face_ref: true,
  remove_boolean_tool: true,
  remove_delete_body_ref: true,
  remove_transform_body: true,
  remove_split_body: true,
  remove_pattern_source: true,
  remove_mirror_source: true,
  // sketch
  set_constraint_pos: true,
  set_constraint_sign: true,
  set_constraint_value: true,
  set_constraint_driven: true,
  set_constraint_name: true,
  set_fit_spline_handle: true,
  // sketch copies and imports
  import_dxf: true,
  set_rollback: true,
  remove_dangling_content: true,
} satisfies Partial<Record<Mutation['type'], true>>

export function isPortedMutation(type: Mutation['type']): boolean {
  return PORTED_MUTATION_TYPES[type as keyof typeof PORTED_MUTATION_TYPES] === true
}

const EMPTY_CONTEXT: PartMutationContext = { consumedSketchIds: [], visibleFeatureIds: [] }

/** The families whose reducer reads the derived visibility facts. A style or
 *  structural write does not scan the feature list for them. */
const CONTEXT_TYPES: ReadonlySet<Mutation['type']> = new Set<Mutation['type']>([
  'set_feature_visibility',
  'toggle_plane_visibility',
  'toggle_sketch_plane_visibility',
])

function partContextOf(doc: PartDoc): PartMutationContext {
  return {
    consumedSketchIds: [...allConsumedSketchIds(doc.features ?? [])],
    visibleFeatureIds: [...docVisibleFeatureIds(doc.features ?? [])],
  }
}

function contextFor(doc: PartDoc, type: Mutation['type']): PartMutationContext {
  return CONTEXT_TYPES.has(type) ? partContextOf(doc) : EMPTY_CONTEXT
}

/** The no-op classification for one mutation: Rust owns a ported type's row,
 *  the shrinking TypeScript table owns the rest. */
export function portedMutationIdempotent(mutation: Mutation): boolean | null {
  if (!isPortedMutation(mutation.type)) return null
  if (!partMutationIdempotenceInstalled()) {
    throw new Error(
      `the doc-wasm package has no Rust classification for ${mutation.type}; run \`just wasm\``,
    )
  }
  const answer = partMutationIdempotence(mutation)
  if (answer !== null) return answer
  // A payload Rust cannot read is a direct caller's malformed dispatch. The
  // checked mirror still names the classification, and the runtime test pins it
  // to Rust for every valid payload.
  return PORTED_IDEMPOTENT_TYPES[mutation.type as keyof typeof PORTED_IDEMPOTENT_TYPES] === true
}

/** Apply one ported mutation in place. A Rust refusal becomes the same
 *  `MutationRefusal` the TypeScript applier threw. */
export function applyPortedMutation(doc: PartDoc, mutation: Mutation): void {
  applyPortedMutationReport(doc, mutation)
}

/** `applyPortedMutation`, returning the reducer's report: the minted id of an
 *  add, null when the reducer has none or the step was refused before the
 *  crossing. Every id the reducer mints is drawn from `randomId`, so the
 *  drive's seeded source and the session's id scope see the same draws the
 *  TypeScript applier made. */
export function applyPortedMutationReport(
  doc: PartDoc,
  mutation: Mutation,
  // Host facts only this caller can answer (the sketch adapter's query
  // classification); merged over the family's own context.
  extraContext: Partial<PartMutationContext> = {},
): unknown {
  // JSON has no NaN or Infinity: the crossing would turn either into null and
  // the reducer would store a null the applier refused. A non-finite number is
  // always broken math upstream, so refuse the whole step before the crossing.
  // Every ported family inherits the guard.
  const nonFinite = nonFiniteNumberPath(mutation, 'mutation')
  if (nonFinite !== null) {
    warn(`applyPortedMutation: refusing ${nonFinite}: it is not a finite number`)
    return null
  }
  const context = { ...contextFor(doc, mutation.type), ...extraContext }
  const result = applyPartMutation(JSON.stringify(doc), mutation, context, randomId)
  if (!result.ok) throw new MutationRefusal(result.message)
  reconcile(doc, result.doc)
  return result.result
}

export function nonFiniteNumberPath(value: unknown, path: string): string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? null : path
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = nonFiniteNumberPath(value[index], `${path}[${index}]`)
      if (found !== null) return found
    }
    return null
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      const found = nonFiniteNumberPath(entry, `${path}.${key}`)
      if (found !== null) return found
    }
  }
  return null
}

function isPlainObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An array element's identity key, when it is a record carrying a string id. */
function elementId(value: unknown): string | null {
  if (!isPlainObject(value)) return null
  const id = value.id
  return typeof id === 'string' ? id : null
}

/**
 * Merge an array by element id: a row present in both sides is reconciled in
 * place, so a feature a mutation did not touch keeps its object identity (and
 * the document's own row order); a removed row disappears and a new one is
 * inserted at its source position. Arrays without ids fall back to the
 * index-wise rule, and a length change replaces the values.
 */
function reconcileArray(current: unknown[], next: unknown[], seen: Set<object>): void {
  const identifiable = next.some(isPlainObject)
    && next.every(item => !isPlainObject(item) || elementId(item) !== null)
  if (!identifiable) {
    if (next.length === current.length) {
      for (let index = 0; index < next.length; index++) {
        reconcileValueIn(current, index, next[index], seen)
      }
    } else {
      current.splice(0, current.length, ...next)
    }
    return
  }
  // A duplicated id (two features both `f1`, which the fuzz and a legacy file
  // can hold) pairs its rows in order: keying the last one alone sent the first
  // duplicate back as the parsed, key-sorted row, so a step that wrote nothing
  // still changed the document's JSON and earned an undo entry.
  const byId = new Map<string, unknown[]>()
  for (const item of current) {
    const id = elementId(item)
    if (id === null) continue
    const queue = byId.get(id)
    if (queue === undefined) byId.set(id, [item])
    else queue.push(item)
  }
  const merged: unknown[] = []
  for (const item of next) {
    const id = elementId(item)
    const existing = id === null ? undefined : byId.get(id)?.shift()
    if (existing !== undefined && isPlainObject(existing) && isPlainObject(item) && !seen.has(existing)) {
      seen.add(existing)
      reconcile(existing, item, seen)
      merged.push(existing)
    } else {
      merged.push(item)
    }
  }
  current.splice(0, current.length, ...merged)
}

function reconcileValueIn(target: unknown[], index: number, next: unknown, seen: Set<object>): void {
  const current = target[index]
  if (isPlainObject(next) && isPlainObject(current) && !seen.has(current)) {
    seen.add(current)
    reconcile(current, next, seen)
  } else {
    target[index] = next
  }
}

function reconcileValue(
  target: { [key: string]: unknown },
  key: string,
  next: unknown,
  seen: Set<object>,
  keyOrder?: readonly string[],
): void {
  const current = target[key]
  if (Array.isArray(next) && Array.isArray(current)) {
    reconcileArray(current, next, seen)
  } else if (isPlainObject(next) && isPlainObject(current) && !seen.has(current)) {
    seen.add(current)
    reconcile(current, next, seen, keyOrder)
  } else if (isPlainObject(next) && keyOrder !== undefined) {
    const fresh: { [key: string]: unknown } = {}
    for (const name of orderedKeys(next, keyOrder)) fresh[name] = next[name]
    target[key] = fresh
  } else {
    target[key] = next
  }
}

/** The ids a sketch's `entities` rows carry, in row order. */
function rowIds(rows: unknown): string[] | undefined {
  if (!Array.isArray(rows)) return undefined
  return rows.map(elementId).filter((id): id is string => id !== null)
}

/** `source`'s keys with the ones `keyOrder` names first, in its order, then
 *  the rest in source order. */
function orderedKeys(source: { [key: string]: unknown }, keyOrder: readonly string[]): string[] {
  const own = new Set(Object.keys(source))
  const first = keyOrder.filter(name => own.has(name))
  const listed = new Set(first)
  return [...first, ...Object.keys(source).filter(name => !listed.has(name))]
}

/**
 * Bring `target` to `source`'s value while keeping the target object's own key
 * order and array element identity where the shape allows it. The document the
 * session holds is the object every consumer already reads, and the session's
 * netted-to-zero test compares `JSON.stringify`, which is insertion-order
 * sensitive.
 *
 * `seen` guards the one fixture shape a JSON document never has: two keys
 * aliasing one object. The first visit reconciles it; the second replaces it
 * with the parsed source, so a write under one key cannot leak into the other.
 *
 * The Rust document preserves the order it was parsed with (the live object's
 * insertion order), and a reducer's new key lands where the reducer inserted
 * it; the reconcile still keys a sketch's `initial` blocks by the sibling
 * `entities` rows, because a reader that walks `Object.entries(initial)`
 * expects creation order even when a migrated row inserted one in the middle.
 */
export function reconcile(
  target: unknown,
  source: unknown,
  seen: Set<object> = new Set(),
  keyOrder?: readonly string[],
): void {
  if (!isPlainObject(target) || !isPlainObject(source)) return
  const initialOrder = rowIds(source.entities)
  for (const key of Object.keys(target)) {
    if (!(key in source)) {
      delete target[key]
      continue
    }
    reconcileValue(target, key, source[key], seen, key === 'initial' ? initialOrder : undefined)
  }
  const added = keyOrder === undefined ? Object.keys(source) : orderedKeys(source, keyOrder)
  for (const key of added) {
    if (key in target) continue
    if (key === 'initial' && initialOrder !== undefined) {
      reconcileValue(target, key, source[key], seen, initialOrder)
    } else {
      target[key] = source[key]
    }
  }
}
