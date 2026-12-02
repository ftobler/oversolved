import type { Mutation } from '@/types/cad'

// Which mutations can write a value the document already holds, so a dispatch of
// one can leave it byte-identical. usePartDoc's handleMutation pays for the
// O(touched) deep compare on the true entries only: the rest add, move or remove
// content that was not there, so comparing them would be O(doc) waste on exactly
// the sketch drag path the guard exists to keep cheap. The false entries are not
// all "a real edit", though; the families called out below can leave the doc
// identical, and each says why the slice is not the guard for them.
//
// Total on purpose. The key type is Mutation['type'], so adding a variant to the
// union does not compile until someone classifies it here. That decision, guard
// this type or not, is the entire content of this table, and making it
// unavoidable is the point: it used to live only as prose, and a forgotten name
// failed silently as a dead undo entry, a wasted re-solve and a dirty flag set
// for an edit that changed nothing.
//
// The rule, stated once. true when the handler writes one already-held VALUE
// into a place the mutation names (a field, a flag, a label, a list position, a
// material entry), or removes by index or key that may already be gone. false
// for everything else, including the families below that can no-op but must not
// be guarded.
//
// `satisfies`, not an annotation. An annotation (`: Record<Mutation['type'],
// boolean> =`) would enforce the same totality and then widen every entry to
// `boolean`, which silently collapses SLICE_READABLE_ASSERTION below to a check
// over `never` and voids it. `satisfies` checks the shape without touching the
// inferred type, so each entry keeps its `true`/`false` literal and the
// assertion has something real to read.
export const IDEMPOTENT_MUTATION = {
  // Labels and display flags: the doc may already carry the new value.
  rename_feature: true,
  // Positional fit-point edits are never a repeat of the same state.
  insert_fit_point: false,
  set_fit_spline_handle: true,
  // A DXF import refuses a file it cannot read without touching the sketch, so
  // the dispatch can leave the doc byte-identical. A successful import appends
  // entities to one sketch, which the whole-feature slice already covers.
  import_dxf: true,
  rename_part: true,
  set_feature_visibility: true,
  set_body_visibility: true,
  set_feature_suppression: true,
  set_feature_plane: true,

  // The set_*_field family, one entry per feature kind. A repeated commit of an
  // in-progress drag or a blur-on-unchanged-input lands here.
  set_plane_definition_field: true,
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
  set_hole_field: true,
  set_transform_field: true,
  set_mirror_field: true,
  set_split_field: true,
  set_variable_field: true,
  set_helix_field: true,

  // Constraint writes: the value, the drag position or the sign may be identical.
  set_constraint_value: true,
  set_constraint_pos: true,
  set_constraint_sign: true,
  set_constraint_driven: true,

  // part_style material: the color popover applies on every click, not only when
  // a control moved, so the Apply button alone can dispatch a same-value write.
  set_part_color: true,
  set_part_transparency: true,
  set_part_metalness: true,
  set_part_roughness: true,
  set_part_transmission: true,

  // Reordering: dropping a row on its own slot, or picking it up and putting it
  // back, leaves the order identical.
  reorder_features: true,
  reorder_pick_field: true,
  // Clearing a field that is already empty writes no new value.
  clear_pick_field: true,

  // The rollback bar dragged to the position the doc already parks, or to the end
  // when the key is absent.
  set_rollback: true,

  // The unit select re-dispatches on every change event; a same-unit pick writes
  // the same canonical spelling (inch set, mm deleted).
  set_length_unit: true,

  // Removals by index or key, which can name something already gone: a splice
  // past the end and a filter that matches nothing both leave the feature
  // identical, and noOpSliceFor already slices the whole touched feature, so the
  // compare is O(feature) and covers each of these for free.
  // remove_dangling_content is the solve-derived cleanup, so its targets come from
  // the last solve and a stale-targets dispatch leaves a byte-identical doc;
  // noOpSliceFor reads the features its payload names, so it is O(touched) there.
  remove_dangling_content: true,
  remove_extrude_profile: true,
  remove_revolve_profile: true,
  remove_sweep_profile: true,
  remove_sweep_path: true,
  remove_curve_pattern_path: true,
  remove_instance_pattern_target: true,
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

  // ─── Deliberately excluded ───

  // Sketch authoring: every one appends or moves content, so it is a real edit by
  // construction and the compare is pure waste on the hot drag path.
  move_vertex: false,
  move_vertex_with_constraint: false,
  move_entity: false,
  move_sketch_group: false,
  resize_circle: false,
  add_entity: false,
  add_entity_with_constraint: false,
  add_projected_entity: false,
  add_rect: false,
  add_center_rect: false,
  add_ngon: false,
  add_three_point_arc: false,
  apply_offset: false,
  // mirror_entities mints fresh entity ids per dispatch like the add_* family:
  // re-running it clones the sources a second time.
  mirror_entities: false,
  // fillet_corners mints an arc every dispatch, so it can never be a value
  // no-op even when the corners were already rounded.
  fillet_corners: false,
  // split_entity mints a piece every dispatch; the same point a second time
  // splits the first piece again elsewhere or is refused as an end point.
  split_entity: false,
  // trim_entity removes a piece; the same cuts a second time name an end of
  // what is left and are refused, so a repeat is never the same document.
  trim_entity: false,
  // extend_entity moves the end to its boundary; the same boundary a second
  // time is at the end already and refused, so a repeat is never a no-op.
  extend_entity: false,
  // pattern_entities mints a fresh block of copies every dispatch.
  pattern_entities: false,
  // paste_sketch_entities mints fresh entity and constraint ids every dispatch.
  paste_sketch_entities: false,
  // add_text mints a fresh run of outlines every dispatch. Its applier no-ops
  // only on a run planAddText refuses (bad fields, nothing drawn, a cap), and
  // the drive's value rule refuses that same plan before dispatch.
  add_text: false,

  // Structural edits. A resolved add_constraint appends a fresh unique id, and
  // toggle_construction flips the flag so re-dispatching it is a real change
  // (the same trap as the add_* family). delete names `kind:feature:entity`
  // targets across features, so its slice would have to cover every feature it
  // touches rather than the one field a setter narrows to. Both add_constraint
  // and delete can still no-op (an unresolvable inferred target, an absent
  // entity), but handleMutation catches a whole-doc-identical dispatch of either
  // before it pushes, so neither is left as a dead-entry gap.
  add_constraint: false,
  toggle_construction: false,
  delete: false,
  // Freezing removes a projection and appends a fixed row (or materialized
  // member rows), so a repeat is a real change or a refusal, never a no-op a
  // slice could prove.
  freeze_projection: false,

  // Feature creation: each pushes a new row under an id the caller minted, so it
  // is never a value no-op.
  add_sketch: false,
  add_plane: false,
  add_import_step: false,
  add_extrude: false,
  add_revolve: false,
  add_sweep: false,
  add_wrap: false,
  add_fillet: false,
  add_chamfer: false,
  add_shell: false,
  add_move_face: false,
  add_delete_face: false,
  add_boolean: false,
  add_pattern: false,
  add_linear_pattern: false,
  add_circular_pattern: false,
  add_curve_pattern: false,
  add_instance_pattern: false,
  add_delete_body: false,
  add_hole: false,
  add_transform: false,
  add_mirror: false,
  add_split: false,
  add_variable: false,
  add_helix: false,
  add_sheet_edge_flange: false,

  // The add_* toggle family (add_*_profile, add_sweep_path, add_*_edge,
  // add_boolean_tool, add_delete_body_ref, add_transform_body,
  // add_pattern_source): re-applying an
  // already-listed entry TOGGLES it back out, which is a real change, so a guard
  // would swallow the user's own click. It is the mirror image of the remove_*
  // block above.
  add_extrude_profile: false,
  add_revolve_profile: false,
  add_sweep_profile: false,
  add_sweep_path: false,
  add_curve_pattern_path: false,
  add_instance_pattern_target: false,
  add_fillet_edge: false,
  add_chamfer_edge: false,
  add_sheet_edge_flange_edge: false,
  add_shell_face: false,
  add_move_face_ref: false,
  add_delete_face_ref: false,
  add_boolean_tool: false,
  add_delete_body_ref: false,
  add_transform_body: false,
  add_split_body: false,
  add_pattern_source: false,
  add_mirror_source: false,

  // Whole-feature delete and the global plane toggles. These CAN leave the doc
  // byte-identical (a delete of an absent or builtin id, a toggle with no
  // target), but the UI derives all three from the current doc, so a dispatch is
  // effectively unreachable and guarding them would buy nothing but the compare
  // on the hot path. The two toggles could not be guarded even in principle:
  // they carry no featureId at all, so they are not slice-readable and the
  // assertion below refuses the classification outright.
  delete_feature: false,
  toggle_plane_visibility: false,
  toggle_sketch_plane_visibility: false,

  // Undo-only carriers with empty handlers. The entry they push is the whole
  // point; there is no doc change to compare.
  edit_session: false,
  preview_commit: false,
  // A creator that lands a feature and a setter whose value may already be the
  // stored one. The creator is total by construction (a repeated add would
  // rebuild the same row); the view toggle can legally write what it already
  // holds.
  add_sheet_metal_start: false,
  set_sheet_metal_start_field: true,
  set_sheet_edge_flange_field: true,
  set_sheet_view: true,
  add_sheet_metal_end: false,
  set_sheet_metal_end_field: true,
} satisfies Record<Mutation['type'], boolean>

// The payload shapes usePartDoc's noOpSliceFor can read a mutation's target
// from, which is exactly the set of variants the guard is able to SEE a change
// of. A variant carrying none of them still produces a slice, but a degenerate
// one holding only doc.rollback, so it compares equal to itself and a real edit
// is swallowed: no undo entry, no dirty flag, no re-solve. Classifying such a
// variant as true in the table above has to be a compile error, and the
// assertion at the bottom of this file is what makes it one.
//
// Read together, these two declarations are the guard's safety argument for the
// CLASSIFICATION: a guarded name must be one the slice can see a change of.
// They say nothing about whether the slice handles a readable shape correctly,
// or whether a handler stays inside the slice it is read through. Those are
// per-shape facts, and usePartDoc.idempotentGuard.test.ts is what pins them, by
// breaking each slice branch and watching real edits stop being recorded.
type SliceReadableMutation =
  // read as the single feature it names
  | { featureId: string }
  // read as the single part_style entry it names
  | { bodyId: string }
  // read as the features its own cleanup plan names
  | { features: Record<string, { projections: string[]; constraints: string[] }> }
  // names no target of its own: the rollback mirror writes doc.rollback, which
  // every slice carries
  | { type: 'set_rollback' }
  // reads the document's own top-level unit, which noOpSliceFor adds to the
  // slice
  | { type: 'set_length_unit' }

type SliceReadableMutationType = Extract<Mutation, SliceReadableMutation>['type']

// The names the table above classifies as idempotent, recovered from its VALUES
// rather than restated, so it cannot fall out of step with the table.
type GuardedMutationType = {
  [K in Mutation['type']]: (typeof IDEMPOTENT_MUTATION)[K] extends true ? K : never
}[Mutation['type']]

// The check, stated once: every guarded name must be a name the slice can read.
// Recovered as the offending NAMES rather than a boolean, because that is what
// the failure should read like: classifying a variant wrong is the whole error,
// so the error says which variant and which key it is missing.
type UnreadableGuardedTypes = {
  [K in GuardedMutationType]: K extends SliceReadableMutationType ? never : K
}[GuardedMutationType]

// Three arms, each with a job. The first is load-bearing: `never` is assignable
// to everything, so a table with nothing guarded at all would otherwise sail
// through the other two by making them vacuously true, and the one edit that
// disables the guard outright would be the one edit the assertion could not see.
const SLICE_READABLE_ASSERTION:
  [GuardedMutationType] extends [never] ? { guardedNothingAtAll: true }
    : UnreadableGuardedTypes extends never ? true
      : { unreadableByNoOpSliceFor: UnreadableGuardedTypes } = true
void SLICE_READABLE_ASSERTION
