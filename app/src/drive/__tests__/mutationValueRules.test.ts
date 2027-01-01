// @vitest-environment node
//
// The value side of the drive boundary: a mutation whose field names and JSON
// types are right but whose value the field (or the document) cannot hold is a
// named refusal, not an ok with an unchanged or corrupted document. One test per
// live-practice finding keeps the reproduction pinned, and the table check
// proves every mutation type decided what its values may be.
//
// Finding 9 (an unclosed profile) is deliberately not here: it is not an input
// refusal. The extrude/revolve kernel already names it ("no closed profile
// found in the referenced sketch"); the feature-status reply is what carries
// that message to an agent (feature/mcp-feature-status.md).

import { describe, it, expect } from 'vitest'
import { MUTATION_CATALOG, MUTATION_VALUE_RULES, validateMutation, mutationInfoOf } from '../mutationCatalog'
import type { Mutation, PartDoc } from '@/types/cad'
import { ENTITY_BY_KIND } from '@/registry/entityRegistry'
import { seedBuiltins, runHeadless, emptyDriveDoc } from '../headlessOps'
import { loadPartDoc } from '@/persistence/docSchema'
import revolve3 from '@/kernel/features/__fixtures__/revolve3.json'
import { featureParamsSchema } from '@/persistence/partDocSchema'
import { applySetPlaneDefinitionField } from '@/utils/yamlMutations/featureAdmin'
import { applySetHoleField } from '@/utils/yamlMutations/featureDefs'
import { leakedIds } from '@/testing/warningText'
import { FIELD_SETTER_KIND } from '../mutationCatalog'
import { EMPTY_LIST_CLEARS, EMPTY_REF_CLEARS, mutationValueViolation } from '../mutationValues'
import { sketchAt, featureAt, featureById } from '@/testing/featureAccess'
import { deriveMemberIds } from '@/kernel/features/projectionMembers'
import { Repository, makeAncestryQuery } from '@/kernel/query'
import { collectExtrudeLoops } from '@/kernel/features/faceProfile'

function seededDoc(): PartDoc {
  return seedBuiltins({ version: 1, kind: 'part', features: [] })
}

function sketchDoc(): PartDoc {
  return seedBuiltins({
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk1',
      kind: 'sketch',
      plane: '@builtin_plane_front',
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0] },
    }],
  })
}

/** A face-restriction query the projection predicates accept, with the framed
 *  length the query grammar requires. No live face stands behind it: the value
 *  rules only read the document rows. */
function faceSource(): string {
  const framed = '@u|e_11111111aaaaaaaaaaaaaaaaaaaaaaaa'
  return `?${framed.length.toString(16)};${framed}:flatface`
}

// A euclidean point_distance is only wrong at value 0, which the rule can only
// judge against the live document: the constraint's kind lives there.
function pointDistanceDoc(): PartDoc {
  return seedBuiltins({
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk1',
      kind: 'sketch',
      plane: '@builtin_plane_front',
      entities: [{ id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }],
      initial: { p1: [0, 0], p2: [5, 0] },
      constraints: [{ id: 'c_dist', kind: 'point_distance', a: '$p1', b: '$p2', value: 5 }],
    }],
  })
}

function refusal(raw: unknown, doc: PartDoc | null = null, fileIds?: ReadonlySet<string>) {
  const result = validateMutation(raw, { doc, ...(fileIds === undefined ? {} : { fileIds }) })
  if (result.ok) throw new Error(`expected a refusal, got ok for ${JSON.stringify(raw)}`)
  return result.error
}

function extrudeDoc(extrude: Record<string, unknown>): PartDoc {
  return seedBuiltins({
    version: 1,
    kind: 'part',
    features: [{ id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', ...extrude } }],
  })
}

function holeDoc(hole: Record<string, unknown>): PartDoc {
  // The fixture deliberately omits depth_mode in one case, which the required
  // HoleFeatureDef no longer allows in the type; the check reads the stored bag.
  return {
    version: 1,
    kind: 'part',
    features: [{ id: 'h1', kind: 'hole', hole: { sketch: '@sk1', diameter: 4, ...hole } }],
  } as unknown as PartDoc
}

describe('value rules cover the catalog', () => {
  it('has one row per mutation type', () => {
    expect(Object.keys(MUTATION_VALUE_RULES).sort()).toEqual(Object.keys(MUTATION_CATALOG).sort())
  })

  // One wrong value per rule, so a rule that silently stops refusing fails
  // here. A row that says 'none' must have no sample: the applier owns it. A
  // doc-aware rule takes the live document as the case's third entry.
  const WRONG_VALUE_CASES: Array<[Mutation['type'], Record<string, unknown>, PartDoc?]> = [
    ['move_entity', { type: 'move_entity', featureId: 'sk1', entityId: 'l1', delta: [1] }],
    ['move_sketch_group', { type: 'move_sketch_group', featureId: 'sk1', members: [{ entityId: 'l1', vertexKey: 'edge' }], delta: [1] }],
    ['move_sketch_group', { type: 'move_sketch_group', featureId: 'sk1', members: [], delta: [1, 1] }],
    ['move_sketch_group', { type: 'move_sketch_group', featureId: 'sk1', members: [{ entityId: 'l1' }], delta: [1, 1] }],
    ['move_sketch_group', { type: 'move_sketch_group', featureId: 'sk1', members: [{ entityId: 'l1', vertexKey: 'nope' }], delta: [1, 1] }],
    ['move_sketch_group', { type: 'move_sketch_group', featureId: 'sk1', members: [{ entityId: 'ghost', vertexKey: 'edge' }], delta: [1, 1] }, sketchDoc()],
    ['resize_circle', { type: 'resize_circle', featureId: 'sk1', entityId: 'c1', radius: 0 }],
    ['add_constraint', { type: 'add_constraint', featureId: 'sk1', kind: 'coincident', targets: ['$a start'] }],
    ['set_constraint_pos', { type: 'set_constraint_pos', featureId: 'sk1', constraintId: 'c1', pos: [0] }],
    ['set_constraint_value', { type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c_dist', value: 0 }, pointDistanceDoc()],
    ['set_constraint_value', { type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c_dist', value: 2, rescale_about: [1] }, pointDistanceDoc()],
    ['set_constraint_value', { type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c_dist', value: 2, rescale_about: [0, Infinity] }, pointDistanceDoc()],
    ['set_constraint_driven', { type: 'set_constraint_driven', featureId: 'sk1', constraintId: 'c1', driven: false, value: Infinity }],
    ['set_constraint_name', { type: 'set_constraint_name', featureId: 'sk1', constraintId: 'c1', name: 'my-name' }],
    ['delete', { type: 'delete', targets: ['sk1/l1'] }],
    ['freeze_projection', { type: 'freeze_projection', featureId: 'sk1', target: '' }],
    ['freeze_projection', { type: 'freeze_projection', featureId: 'sk1', target: 'e1', mode: 'pinned' }],
    ['add_entity', { type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, 1, 0, 90, 180] }],
    ['insert_fit_point', { type: 'insert_fit_point', featureId: 'sk1', entityId: 'sp1', index: -1, point: [0, 0] }],
    ['set_fit_spline_handle', { type: 'set_fit_spline_handle', featureId: 'sk1', entityId: 'sp1', end: 'middle', handle: [0, 0] }],
    ['add_text', { type: 'add_text', featureId: 'sk1', text: 'Hi', size: 0 }],
    ['add_entity_with_constraint', {
      type: 'add_entity_with_constraint', featureId: 'sk1', kind: 'arc', params: [0, 0, 1, 0, 90, 180],
      vertexKey: 'start', constraintKind: 'coincident',
    }],
    ['add_projected_entity', { type: 'add_projected_entity', featureId: 'sk1', kind: 'line', source: '' }],
    ['add_rect', { type: 'add_rect', featureId: 'sk1', p0: [0], p1: [1, 1] }],
    ['add_center_rect', { type: 'add_center_rect', featureId: 'sk1', center: [0, 0], corner: [1] }],
    ['add_ngon', { type: 'add_ngon', featureId: 'sk1', center: [0, 0], corner: [1, 1], sides: 2 }],
    ['add_three_point_arc', { type: 'add_three_point_arc', featureId: 'sk1', start: [0], through: [1, 1], end: [2, 0] }],
    ['apply_offset', { type: 'apply_offset', featureId: 'sk1', sourceIds: [], distance: 2 }],
    ['mirror_entities', { type: 'mirror_entities', featureId: 'sk1', sourceIds: [], line: 'l1' }],
    ['fillet_corners', { type: 'fillet_corners', featureId: 'sk1', radius: 0,
      corners: [{ a: 'l1', aVertex: 'end', b: 'l2', bVertex: 'start' }] }],
    ['split_entity', { type: 'split_entity', featureId: 'sk1', entityId: 'l1', at: [] }],
    ['trim_entity', { type: 'trim_entity', featureId: 'sk1', entityId: 'l1', from: { at: [0, 'x'], by: null }, to: null }],
    ['extend_entity', { type: 'extend_entity', featureId: 'sk1', entityId: 'l1', end: 'middle', to: [0, 0], by: 'wall' }],
    ['pattern_entities', { type: 'pattern_entities', featureId: 'sk1', sourceIds: ['l1'], mode: 'linear', count: 1, pitch: 5 }],
    ['paste_sketch_entities', { type: 'paste_sketch_entities', featureId: 'sk1', clip: {} }],
    ['toggle_construction', { type: 'toggle_construction', targets: ['l1'] }],
    ['set_feature_plane', { type: 'set_feature_plane', featureId: 'sk1', plane: '@nope' }, seededDoc()],
    ['add_sketch', { type: 'add_sketch', featureId: 'sk1', plane: 'a plane with spaces' }],
    ['add_sketch', { type: 'add_sketch', featureId: 'sk1', plane: { selector: { kind: 'face' } } }],
    ['add_plane', { type: 'add_plane', featureId: 'p1', definition: { mode: 'nope' } }],
    ['set_plane_definition_field', { type: 'set_plane_definition_field', featureId: 'p1', field: 'mode', value: 'nope' }],
    ['add_extrude', { type: 'add_extrude', featureId: 'ex1', sketchQuery: '', distance: 5 }],
    ['add_extrude', { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, direction: 'sideways' }],
    ['add_extrude', { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, operation: 'merge' }],
    ['add_extrude', { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, termination: 'touch' }],
    ['add_extrude', {
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5,
      termination: 'up_to', up_to: '$sk1',
    }],
    ['add_boolean', { type: 'add_boolean', featureId: 'bo1', operation: 'difference' }],
    ['add_boolean', { type: 'add_boolean', featureId: 'bo1', tools: [''] }],
    ['add_boolean', { type: 'add_boolean', featureId: 'bo1', keep_tools: 'yes' }],
    ['set_extrude_field', { type: 'set_extrude_field', featureId: 'ex1', field: 'operation', value: 'copy' }],
    ['add_extrude_profile', { type: 'add_extrude_profile', featureId: 'ex1', sketchQuery: '' }],
    ['remove_extrude_profile', { type: 'remove_extrude_profile', featureId: 'ex1', index: -1 }],
    ['add_revolve', { type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: 0, axis: '@sk1/ax' }],
    ['add_revolve', { type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: 90, axis: '@sk1/ax', operation: 'subtract' }],
    ['set_revolve_field', { type: 'set_revolve_field', featureId: 'rv1', field: 'angle', value: 0 }],
    ['add_revolve_profile', { type: 'add_revolve_profile', featureId: 'rv1', sketchQuery: '' }],
    ['remove_revolve_profile', { type: 'remove_revolve_profile', featureId: 'rv1', index: -1 }],
    ['add_sweep', { type: 'add_sweep', featureId: 'sw1', sketchQuery: '$sk1', pathQuery: '' }],
    ['set_sweep_field', { type: 'set_sweep_field', featureId: 'sw1', field: 'operation', value: 'copy' }],
    // A wrap height is a magnitude: a negative one is refused with the add/cut route.
    ['add_wrap', { type: 'add_wrap', featureId: 'wr1', sketchQuery: '$sk1', height: -1 }],
    ['set_wrap_field', { type: 'set_wrap_field', featureId: 'wr1', field: 'height', value: 0 }],
    ['add_sweep_profile', { type: 'add_sweep_profile', featureId: 'sw1', sketchQuery: '' }],
    ['remove_sweep_profile', { type: 'remove_sweep_profile', featureId: 'sw1', index: -1 }],
    ['add_sweep_path', { type: 'add_sweep_path', featureId: 'sw1', pathQuery: '' }],
    ['remove_sweep_path', { type: 'remove_sweep_path', featureId: 'sw1', index: -1 }],
    ['add_import_step', { type: 'add_import_step', featureId: 'im1', fileId: '' }],
    ['import_dxf', { type: 'import_dxf', featureId: 'sk1', content: '' }],
    ['import_dxf', {
      type: 'import_dxf',
      featureId: 'sk1',
      content: '0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nBLOCK\n0\nENDSEC\n0\nEOF\n',
    }],
    ['add_split', { type: 'add_split', featureId: 'sp1', keep: 'top' }],
    ['set_split_field', { type: 'set_split_field', featureId: 'sp1', field: 'keep', value: 'top' }],
    ['add_split_body', { type: 'add_split_body', featureId: 'sp1', bodyQuery: '' }],
    ['remove_split_body', { type: 'remove_split_body', featureId: 'sp1', index: -1 }],
    ['add_fillet', { type: 'add_fillet', featureId: 'fi1', edges: [''], radius: 2 }],
    ['set_fillet_field', { type: 'set_fillet_field', featureId: 'fi1', field: 'radius', value: {} }],
    ['add_chamfer', { type: 'add_chamfer', featureId: 'ch1', edges: [''], distance: 2 }],
    ['set_chamfer_field', { type: 'set_chamfer_field', featureId: 'ch1', field: 'kind', value: 'radius' }],
    ['add_fillet_edge', { type: 'add_fillet_edge', featureId: 'fi1', edgeQuery: '' }],
    ['remove_fillet_edge', { type: 'remove_fillet_edge', featureId: 'fi1', index: -1 }],
    ['add_chamfer_edge', { type: 'add_chamfer_edge', featureId: 'ch1', edgeQuery: '' }],
    ['remove_chamfer_edge', { type: 'remove_chamfer_edge', featureId: 'ch1', index: -1 }],
    ['set_shell_field', { type: 'set_shell_field', featureId: 'sh1', field: 'direction', value: 'sideways' }],
    ['add_shell', { type: 'add_shell', featureId: 'sh1', faces: [''], thickness: 1 }],
    ['add_shell', { type: 'add_shell', featureId: 'sh1', faces: [{ selector: { kind: 'face' } }], thickness: 1 }],
    ['add_shell', { type: 'add_shell', featureId: 'sh1', direction: 'sideways' }],
    ['add_shell', { type: 'add_shell', featureId: 'sh1', join: 'round' }],
    ['add_shell_face', { type: 'add_shell_face', featureId: 'sh1', faceQuery: '' }],
    ['remove_shell_face', { type: 'remove_shell_face', featureId: 'sh1', index: -1 }],
    ['set_move_face_field', { type: 'set_move_face_field', featureId: 'mf1', field: 'distance', value: {} }],
    ['add_move_face_ref', { type: 'add_move_face_ref', featureId: 'mf1', faceQuery: '' }],
    ['remove_move_face_ref', { type: 'remove_move_face_ref', featureId: 'mf1', index: -1 }],
    ['add_move_face', { type: 'add_move_face', featureId: 'mf1', distance: {} }],
    ['add_variable', { type: 'add_variable', featureId: 'va1', expression: '' }],
    ['add_delete_face', { type: 'add_delete_face', featureId: 'df1', faces: [''] }],
    ['add_delete_face_ref', { type: 'add_delete_face_ref', featureId: 'df1', faceQuery: '' }],
    ['remove_delete_face_ref', { type: 'remove_delete_face_ref', featureId: 'df1', index: -1 }],
    ['set_boolean_field', { type: 'set_boolean_field', featureId: 'bo1', field: 'operation', value: 'copy' }],
    ['add_boolean_tool', { type: 'add_boolean_tool', featureId: 'bo1', tool: '' }],
    ['remove_boolean_tool', { type: 'remove_boolean_tool', featureId: 'bo1', tool: '' }],
    ['add_pattern', { type: 'add_pattern', featureId: 'pt1', mode: 'polar' }],
    ['add_pattern', { type: 'add_pattern', featureId: 'pt2', subject: 'body', operation: 'cut' }],
    ['add_linear_pattern', { type: 'add_linear_pattern', featureId: 'pt1', subject: 'body', operation: 'cut' }],
    ['add_circular_pattern', { type: 'add_circular_pattern', featureId: 'cp1', subject: 'body', operation: 'cut' }],
    ['add_pattern_source', { type: 'add_pattern_source', featureId: 'pt1', sourceFeature: '' }],
    ['remove_pattern_source', { type: 'remove_pattern_source', featureId: 'pt1', index: -1 }],
    ['set_linear_pattern_field', { type: 'set_linear_pattern_field', featureId: 'pt1', field: 'operation', value: 'cut' }],
    ['set_circular_pattern_field', { type: 'set_circular_pattern_field', featureId: 'cp1', field: 'operation', value: 'cut' }],
    ['add_curve_pattern', { type: 'add_curve_pattern', featureId: 'cv1', pathQuery: '@sk1', skip: [[1, 2]] }],
    ['set_curve_pattern_field', { type: 'set_curve_pattern_field', featureId: 'cv1', field: 'spacing', value: 'pitch' }],
    ['add_curve_pattern_path', { type: 'add_curve_pattern_path', featureId: 'cv1', pathQuery: '' }],
    ['remove_curve_pattern_path', { type: 'remove_curve_pattern_path', featureId: 'cv1', index: -1 }],
    ['add_instance_pattern', { type: 'add_instance_pattern', featureId: 'ip1', sketch: 5 }],
    ['set_instance_pattern_field', { type: 'set_instance_pattern_field', featureId: 'ip1', field: 'skip', value: [[1, 2]] }],
    ['add_instance_pattern_target', { type: 'add_instance_pattern_target', featureId: 'ip1', targetQuery: '' }],
    ['remove_instance_pattern_target', { type: 'remove_instance_pattern_target', featureId: 'ip1', index: -1 }],
    ['add_derive_part', { type: 'add_derive_part', featureId: 'dv1', source: '' }],
    ['add_derive_part', { type: 'add_derive_part', featureId: 'dv1', source: 'src', operation: 'subtract' }],
    ['add_derive_part', { type: 'add_derive_part', featureId: 'dv1', source: 'src', target_body: '@body_ex1' }],
    ['add_derive_part', { type: 'add_derive_part', featureId: 'dv1', source: 'src', targets: ['@sk1'] }],
    ['add_derive_part', { type: 'add_derive_part', featureId: 'dv1', source: 'src', orientation: 'fixed' }],
    ['add_derive_part', { type: 'add_derive_part', featureId: 'dv1', source: 'src', rotation: 90 }],
    ['add_derive_part', { type: 'add_derive_part', featureId: 'dv1', source: 'src', flip: true }],
    ['set_derive_source', { type: 'set_derive_source', featureId: 'dv1', source: '  ' }],
    ['add_delete_body', { type: 'add_delete_body', featureId: 'db1', bodies: [''] }],
    ['add_delete_body_ref', { type: 'add_delete_body_ref', featureId: 'db1', bodyQuery: '' }],
    ['remove_delete_body_ref', { type: 'remove_delete_body_ref', featureId: 'db1', index: -1 }],
    ['set_hole_field', { type: 'set_hole_field', featureId: 'ho1', field: 'sketch', value: '  ' }],
    ['add_hole', { type: 'add_hole', featureId: 'ho1', style: 'spotface' }],
    ['add_hole_location', { type: 'add_hole_location', featureId: 'ho1', locationQuery: '' }],
    ['remove_hole_location', { type: 'remove_hole_location', featureId: 'ho1', index: -1 }],
    ['add_surface_mark', { type: 'add_surface_mark', featureId: 'sm1', faces: [''] }],
    ['set_surface_mark_field', { type: 'set_surface_mark_field', featureId: 'sm1', field: 'length', value: {} }],
    ['add_surface_mark_face', { type: 'add_surface_mark_face', featureId: 'sm1', faceQuery: '' }],
    ['remove_surface_mark_face', { type: 'remove_surface_mark_face', featureId: 'sm1', index: -1 }],
    ['add_transform', { type: 'add_transform', featureId: 'tr1', operation: 'copy' }],
    ['set_transform_field', { type: 'set_transform_field', featureId: 'tr1', field: 'operation', value: 'copy' }],
    ['add_transform_body', { type: 'add_transform_body', featureId: 'tr1', bodyQuery: '' }],
    ['remove_transform_body', { type: 'remove_transform_body', featureId: 'tr1', index: -1 }],
    ['rename_part', { type: 'rename_part', bodyId: 'b1', name: '' }],
    ['set_part_color', { type: 'set_part_color', bodyId: 'b1', color: '' }],
    ['set_part_transparency', { type: 'set_part_transparency', bodyId: 'b1', transparency: 2 }],
    ['set_part_metalness', { type: 'set_part_metalness', bodyId: 'b1', metalness: -1 }],
    ['set_part_roughness', { type: 'set_part_roughness', bodyId: 'b1', roughness: 2 }],
    ['set_part_transmission', { type: 'set_part_transmission', bodyId: 'b1', transmission: -0.5 }],
    ['set_part_finish', { type: 'set_part_finish', bodyId: 'b1', finish: { kind: 'fdm' } }],
    ['set_part_finish', { type: 'set_part_finish', bodyId: 'b1', finish: { kind: 'chrome' } }],
    ['set_part_finish', { type: 'set_part_finish', bodyId: 'b1', finish: { kind: 'fdm', up: 'w' } }],
    ['add_mirror', { type: 'add_mirror', featureId: 'mi1', keep_original: 'yes' }],
    ['set_mirror_field', { type: 'set_mirror_field', featureId: 'mi1', field: 'merge', value: 'yes' }],
    ['add_mirror_source', { type: 'add_mirror_source', featureId: 'mi1', sourceFeature: '' }],
    ['remove_mirror_source', { type: 'remove_mirror_source', featureId: 'mi1', index: -1 }],
    ['set_variable_field', { type: 'set_variable_field', featureId: 'va1', field: 'value', value: 'three' }],
    ['add_helix', { type: 'add_helix', featureId: 'he1', reference: 'a helix with spaces' }],
    ['set_helix_field', { type: 'set_helix_field', featureId: 'he1', field: 'hand', value: 'up' }],
    ['add_sheet_metal_start', { type: 'add_sheet_metal_start', featureId: 'sm1', fixed_face: 5 }],
    ['add_sheet_edge_flange', { type: 'add_sheet_edge_flange', featureId: 'fl1', edges: [5] }],
    ['set_sheet_edge_flange_field', { type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'length', value: { a: 1 } }],
    ['add_sheet_edge_flange_edge', { type: 'add_sheet_edge_flange_edge', featureId: 'fl1', edgeQuery: 5 }],
    ['remove_sheet_edge_flange_edge', { type: 'remove_sheet_edge_flange_edge', featureId: 'fl1', index: -1 }],
    ['add_sheet_bend', { type: 'add_sheet_bend', featureId: 'sb1', line: 5 }],
    ['set_sheet_bend_field', { type: 'set_sheet_bend_field', featureId: 'sb1', field: 'angle', value: { a: 1 } }],
    ['set_sheet_metal_start_field', { type: 'set_sheet_metal_start_field', featureId: 'sm1', field: 'thickness', value: { a: 1 } }],
    ['set_sheet_view', { type: 'set_sheet_view', featureId: 'sm1', view: 'sideways' }],
    ['add_sheet_metal_end', { type: 'add_sheet_metal_end', featureId: 'end1', result: 'sideways' }],
    ['set_sheet_metal_end_field', { type: 'set_sheet_metal_end_field', featureId: 'end1', field: 'result', value: 'sideways' }],
    ['reorder_features', { type: 'reorder_features', featureId: 'ex1', toIndex: -1 }],
    ['reorder_pick_field', { type: 'reorder_pick_field', featureId: 'ex1', field: 'sketch', fromIndex: -1, toIndex: 0 }],
    ['clear_pick_field', { type: 'clear_pick_field', featureId: 'ex1', field: '' }],
    ['set_length_unit', { type: 'set_length_unit', unit: 'in' }],
  ]

  it('refuses the wrong value for every rule that owns one', () => {
    const covered = new Set(WRONG_VALUE_CASES.map(([type]) => type))
    const missing = (Object.entries(MUTATION_VALUE_RULES) as Array<[Mutation['type'], unknown]>)
      .filter(([type, rule]) => rule !== 'none' && !covered.has(type))
      .map(([type]) => type)
    expect(missing).toEqual([])
  })

  it.each(WRONG_VALUE_CASES)('%s refuses its wrong value with a naming message', (type, mutation, doc) => {
    const error = refusal(mutation, doc ?? null)
    expect(['invalid-mutation', 'unknown-target']).toContain(error.code)
    expect(error.message.length).toBeGreaterThan(20)
    expect(error.message).not.toBe(`mutation type "${type}" is invalid`)
  })

  it('refuses retired derive placement fields through the value rule', () => {
    const ctx = { doc: null, fieldSchema: () => null }
    for (const [field, value] of [
      ['targets', ['@sk1']],
      ['orientation', 'fixed'],
      ['rotation', 90],
      ['flip', true],
    ] as const) {
      const violation = mutationValueViolation('add_derive_part', {
        type: 'add_derive_part', featureId: 'dv1', source: 'src', [field]: value,
      }, ctx)
      expect(violation?.message, field).toContain(field)
      expect(violation?.message, field).toContain('Instance Pattern')
    }
  })

  it('accepts null and each valid tagged finish', () => {
    for (const finish of [
      null,
      { kind: 'textured' },
      { kind: 'fdm', up: 'z' },
      { kind: 'fdm', up: 'y' },
      { kind: 'fdm', up: 'x' },
    ]) {
      expect(validateMutation({ type: 'set_part_finish', bodyId: 'b1', finish }))
        .toMatchObject({ ok: true })
    }
  })

  it('names the bad field and every legal pick field for clear_pick_field', () => {
    const error = refusal({ type: 'clear_pick_field', featureId: 'ex1', field: 'unknown_field' }, null)
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toBe(
      'field "unknown_field" is not a pick field; use one of edges, faces, tools, bodies, sketch, path, targets, source_features',
    )
  })

  it('names the refused member index for a bad vertex key', () => {
    const error = refusal({
      type: 'move_sketch_group',
      featureId: 'sk1',
      members: [
        { entityId: 'l1', vertexKey: 'edge' },
        { entityId: 'l1', vertexKey: 'nope' },
      ],
      delta: [1, 0],
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('members[1]')
    // Every real point key stays accepted, including an interior fit point.
    expect(validateMutation({
      type: 'move_sketch_group',
      featureId: 'sk1',
      members: [
        { entityId: 'l1', vertexKey: 'start' },
        { entityId: 'l1', vertexKey: 'fit3' },
      ],
      delta: [1, 0],
    })).toMatchObject({ ok: true })
  })

  it('refuses a move_sketch_group member naming an entity of another sketch, by name', () => {
    const doc = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        {
          id: 'sk1',
          kind: 'sketch',
          plane: '@builtin_plane_front',
          entities: [{ id: 'l1', kind: 'line' }],
          initial: { l1: [0, 0, 10, 0] },
        },
        {
          id: 'sk2',
          kind: 'sketch',
          plane: '@builtin_plane_front',
          entities: [{ id: 'other', kind: 'line' }],
          initial: { other: [0, 0, 10, 0] },
        },
      ],
    })
    const error = refusal({
      type: 'move_sketch_group',
      featureId: 'sk1',
      members: [{ entityId: 'l1', vertexKey: 'edge' }, { entityId: 'other', vertexKey: 'edge' }],
      delta: [2, 0],
    }, doc)
    expect(error.code).toBe('unknown-target')
    expect(error.message).toContain("'other'")
    // The same members against the right sketch are accepted.
    expect(validateMutation({
      type: 'move_sketch_group',
      featureId: 'sk1',
      members: [{ entityId: 'l1', vertexKey: 'edge' }],
      delta: [2, 0],
    }, { doc })).toMatchObject({ ok: true })
  })

  it('names coincident for a zero euclidean distance and allows a zero axis one', () => {
    const doc = pointDistanceDoc()
    // The add path is shape-only: it refuses without a live document, so this
    // unit test covers the drive refusal the real-kernel suite also pins.
    const add = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'point_distance',
      targets: ['$p1', '$p2'], value: 0,
    })
    expect(add.code).toBe('invalid-mutation')
    expect(add.message).toContain('coincident')
    expect(refusal({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c_dist', value: 0,
    }, doc).message).toContain('coincident')
    expect(validateMutation({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c_dist', value: 2,
    }, { doc })).toMatchObject({ ok: true })
    // The axis kinds keep an analytic row at the kink, so their zero is a
    // dimension the solver can drive.
    expect(validateMutation({
      type: 'add_constraint', featureId: 'sk1', kind: 'point_distance_x',
      targets: ['$p1', '$p2'], value: 0,
    }, { doc })).toMatchObject({ ok: true })
  })

  it('reads the driving dimensions of the same sketch and refuses a loop', () => {
    const doc = {
      version: 1, kind: 'part',
      features: [{
        id: 'sk1', kind: 'sketch',
        entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
        initial: { l1: [0, 0, 5, 0], l2: [0, 0, 0, 5] },
        constraints: [
          { id: 'c1', kind: 'length', target: '$l1', value: 5, name: 'a' },
        ],
      }],
    } as unknown as PartDoc
    const add = { type: 'add_constraint', featureId: 'sk1', kind: 'length', targets: ['$l2'], value: 'a*2' }
    expect(validateMutation(add, { doc })).toMatchObject({ ok: true })
    expect(refusal({ ...add, name: 'b', value: 'b+a' }, doc).message).toContain('"b" depends on itself: b, b')
    // The length rule judges the number the text gives, not only its syntax.
    expect(refusal({ ...add, value: 'a-9' }, doc).message).toContain('length must be greater than 0')
    expect(refusal({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c1', value: 'a+1',
    }, doc).message).toContain('"a" depends on itself: a, a')
  })

  // The empty-clear table is a decision, not a list: a field it names is cleared
  // by "" and must therefore be a ref the kind's schema makes optional, because
  // deleting a required key would save a document the loader refuses. Each add
  // row shares its Set object with the setter that writes the same keys, so the
  // two paths cannot drift.
  it('clears only optional ref fields, and the add row mirrors its setter', () => {
    expect(EMPTY_REF_CLEARS.add_extrude).toBe(EMPTY_REF_CLEARS.set_extrude_field)
    expect(EMPTY_REF_CLEARS.add_hole).toBe(EMPTY_REF_CLEARS.set_hole_field)
    expect(EMPTY_LIST_CLEARS.add_hole).toBe(EMPTY_LIST_CLEARS.set_hole_field)
    expect(EMPTY_LIST_CLEARS.set_hole_field.has('sketch')).toBe(true)
    for (const [type, fields] of Object.entries(EMPTY_REF_CLEARS)) {
      if (!type.startsWith('set_')) continue
      const kind = FIELD_SETTER_KIND[type as keyof typeof FIELD_SETTER_KIND]
      expect(kind, type).toBeDefined()
      const params = featureParamsSchema(kind)!
      const required = (params.required as string[] | undefined) ?? []
      const properties = params.properties as Record<string, Record<string, unknown>>
      for (const field of fields) {
        expect(required, `${type}.${field}`).not.toContain(field)
        expect(typeof properties[field]?.pattern, `${type}.${field}`).toBe('string')
      }
    }
  })

  it('skips the value rules on the replay path', () => {
    // An old journal the app produced must still replay, even if today's rules
    // would refuse the same value from a script.
    const arc = { type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, 1, 0, 90, 180] }
    expect(validateMutation(arc, { allowInternal: true })).toMatchObject({ ok: true })
  })
})

describe('finding 1: add_entity param count', () => {
  it('refuses an arc with 6 params and names the expected shape', () => {
    const error = refusal({ type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, 5, 0, 90, 180] })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('arc takes 5 params')
    for (const name of ['cx', 'cy', 'radius', 'angle_start_deg', 'angle_end_deg']) {
      expect(error.message).toContain(name)
    }
    expect(error.message).toContain('got 6')
  })

  it('accepts the 5-param arc', () => {
    expect(validateMutation({ type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, 5, 0, 90] }))
      .toMatchObject({ ok: true })
  })

  it('reads every entity kind\'s arity from the registry', () => {
    // The rule prints names beside the count; the count is the registry's, so a
    // renamed or resized entity kind cannot leave the two out of step.
    for (const kind of ['line', 'circle', 'arc', 'ellipse', 'spline', 'point'] as const) {
      const count = ENTITY_BY_KIND.get(kind)?.paramCount
      expect(count, kind).toBeDefined()
      // The arity fixture must also clear the size rule: 0..4 would make this
      // ellipse a < b, which is a separate refusal. Keep the length the registry
      // names and make the axes legal.
      const params = kind === 'ellipse'
        ? [0, 0, 3, 2, 0]
        : Array.from({ length: count! }, (_, i) => i)
      expect(validateMutation({ type: 'add_entity', featureId: 'sk1', kind, params }), kind)
        .toMatchObject({ ok: true })
      const longer = [...params, 1]
      const result = validateMutation({ type: 'add_entity', featureId: 'sk1', kind, params: longer })
      expect(result, kind).toMatchObject({ ok: false })
      if (!result.ok) expect(result.error.message).toContain(`${kind} takes ${count} params`)
    }
  })

  it('refuses an unknown entity kind and a non-finite param', () => {
    const kind = refusal({ type: 'add_entity', featureId: 'sk1', kind: 'hexagon', params: [0, 0] })
    expect(kind.message).toContain('hexagon')
    const finite = refusal({ type: 'add_entity', featureId: 'sk1', kind: 'line', params: [0, 0, 'ten', 0] })
    expect(finite.message).toContain('param 2 (end_x)')
  })
})

describe('finding 2: arc angles are degrees', () => {
  it('refuses a zero-span arc and hints when the pair looks like radians', () => {
    const error = refusal({ type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, 5, 0, 0] })
    expect(error.message).toContain('degrees')
    expect(error.message).toContain('no extent')
    expect(error.message).toContain('looks like radians')
  })

  it('does not hint outside one turn, and accepts a normal degree arc', () => {
    const wide = refusal({ type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, 5, 400, 400] })
    expect(wide.message).not.toContain('looks like radians')
    expect(validateMutation({ type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, 5, 0, 90] }))
      .toMatchObject({ ok: true })
  })
})

describe('findings 3 and 4: setter values and REF fields', () => {
  it('refuses an operation outside the schema enum', () => {
    const error = refusal({
      type: 'set_transform_field', featureId: 'tr1', field: 'operation', value: 'copy',
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('"new"')
    expect(error.message).toContain('"replace"')
    expect(error.message).toContain('"copy"')
  })

  it('refuses an axis name where a query ref is required and names the plane that means it', () => {
    const error = refusal({
      type: 'set_transform_field', featureId: 'tr1', field: 'rotation_axis', value: 'y',
    })
    expect(error.message).toContain('@sk1/<lineId>')
    expect(error.message).toContain('on an axis field a plane stands in: Right is X, Top is Y, Front is Z')
  })

  it('refuses a feature-level $ ref and accepts the @ spelling', () => {
    const error = refusal({
      type: 'set_revolve_field', featureId: 'rv1', field: 'axis', value: '$sk1/line1',
    })
    expect(error.message).toContain('never starts with "$"')
    expect(error.message).toContain('@<featureId>/<elementId>')
    expect(validateMutation({
      type: 'set_revolve_field', featureId: 'rv1', field: 'axis', value: '@sk1/line1',
    })).toMatchObject({ ok: true })
  })

  it('keeps null as the documented clear', () => {
    expect(validateMutation({ type: 'set_transform_field', featureId: 'tr1', field: 'rotation_axis', value: null }))
      .toMatchObject({ ok: true })
  })

  // Null on a required field used to pass: the applier deleted the key and the
  // extrude quietly built 1 deep. Only optional fields take the clear.
  it('refuses null on a required field by name', () => {
    expect(refusal({ type: 'set_fillet_field', featureId: 'f1', field: 'radius', value: null }).message)
      .toContain('"radius" is required')
    expect(refusal({ type: 'set_revolve_field', featureId: 'rv1', field: 'angle', value: null }).message)
      .toContain('"angle" is required')
  })

  it('still clears an optional or only conditionally required field with null', () => {
    expect(validateMutation({ type: 'set_extrude_field', featureId: 'ex1', field: 'up_to', value: null }))
      .toMatchObject({ ok: true })
    // The conditional requirement is read from the stored feature: a
    // through_all extrude stores no distance and a through_all bore no depth,
    // so the clear is exactly the state those features already have.
    const throughAllExtrude = extrudeDoc({ operation: 'cut', termination: 'through_all' })
    const throughAllHole = holeDoc({ depth_mode: 'through_all' })
    expect(validateMutation(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: null },
      { doc: throughAllExtrude },
    )).toMatchObject({ ok: true })
    expect(validateMutation(
      { type: 'set_hole_field', featureId: 'h1', field: 'depth', value: null },
      { doc: throughAllHole },
    )).toMatchObject({ ok: true })
  })

  it('refuses a null distance or depth where the stored feature still needs it', () => {
    // A blind extrude and a blind bore size themselves from the cleared field,
    // so the applier would delete a key the loader requires and the document
    // would fail to reopen. The default termination is blind too.
    for (const termination of [undefined, 'blind', 'up_to', 'up_to_next'] as const) {
      const doc = extrudeDoc({
        distance: 10,
        ...(termination === undefined ? {} : { termination }),
      })
      const error = refusal(
        { type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: null },
        doc,
      )
      expect(error.code, String(termination)).toBe('invalid-mutation')
      expect(error.message, String(termination)).toContain('distance')
    }
    for (const depthMode of [undefined, 'blind'] as const) {
      const doc = holeDoc({
        depth: 20,
        ...(depthMode === undefined ? {} : { depth_mode: depthMode }),
      })
      const error = refusal(
        { type: 'set_hole_field', featureId: 'h1', field: 'depth', value: null },
        doc,
      )
      expect(error.code, String(depthMode)).toBe('invalid-mutation')
      expect(error.message, String(depthMode)).toContain('depth')
    }
  })
})

describe('finding 5: add_constraint target spelling', () => {
  it('refuses a target with a space and names the accepted forms', () => {
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'coincident', targets: ['$a start', 'entity:sk1:l1'],
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('$a start')
    expect(error.message).toContain('entity:<sketchId>:<entityId>')
    expect(error.message).toContain('vertex:<sketchId>:<entityId>:<vertexKey>')
  })

  it('refuses a bare target that is not a reference spelling', () => {
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'coincident', targets: ['nonsense'],
    })
    expect(error.message).toContain('names no recognised reference')
  })

  it('refuses an unknown constraint kind', () => {
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'perpendicular', targets: ['entity:sk1:l1'],
    })
    expect(error.message).toContain('perpendicular')
    expect(error.message).toContain('coincident')
  })

  it('accepts the entity and vertex spellings', () => {
    expect(validateMutation({
      type: 'add_constraint', featureId: 'sk1', kind: 'coincident',
      targets: ['entity:sk1:l1', 'vertex:sk1:l1:start'],
    })).toMatchObject({ ok: true })
  })

  it('refuses a face/edge wrapper the applier would store as a dead inner query', () => {
    // The applier strips the wrapper and stores `?query`, which the solve then
    // drops; the editor never sends the wrapper. The drive refuses it up front
    // instead of reporting an ok that changed nothing usable.
    for (const wrapper of ['face:sk1:?face', 'edge:sk1:?body:edge']) {
      const error = refusal({
        type: 'add_constraint', featureId: 'sk1', kind: 'coincident',
        targets: ['vertex:sk1:l1:start', wrapper],
      }, sketchDoc())
      expect(error.code).toBe('invalid-mutation')
      expect(error.message).toBe('Coincident takes sketch geometry; the picked target is a face or edge query')
    }
  })

  it('refuses the sketch plane as an operand, with or without the document', () => {
    // The drive and the applier share the rule, so the sentence a script sees
    // is the one the solve warning carries.
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'equal_length',
      targets: ['@builtin_plane_top', '$l1'],
    }, sketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toBe('Equal takes sketch geometry; the picked target is a plane')

    // A shape-only caller still knows an `@` ref is not sketch geometry.
    expect(refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'equal_length',
      targets: ['@builtin_plane_top', '$l1'],
    }).message).toBe('Equal takes sketch geometry; the picked target is a plane')
  })
})

// A target naming another sketch is dead on the wire: the solver resolves
// sketch-local refs only, so the constraint would be dropped at solve time and
// the caller would see an ok that changed nothing. The refusal tells the author
// the projection that does work.
describe('a cross-sketch constraint target is refused by name', () => {
  function twoSketchDoc(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'L1', kind: 'line' }],
          initial: { L1: [0, 0, 10, 0] },
        },
        {
          id: 'sk2', kind: 'sketch', plane: '@builtin_plane_right',
          entities: [{ id: 'ax', kind: 'line' }],
          initial: { ax: [0, 0, 10, 0] },
        },
      ],
    })
  }

  it('refuses the pair and names the project-first fix', () => {
    const error = refusal({
      type: 'add_constraint', featureId: 'sk2', kind: 'coincident',
      targets: ['vertex:sk2:ax:start', 'entity:sk1:L1'],
    }, twoSketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toBe(
      'the second target must be in sketch 2; project a picked operand first (add_projected_entity)',
    )
    expect(error.message).not.toContain('sk2')
    expect(error.message).not.toContain('sk1')
  })

  it('refuses a long-id foreign target without printing the ids', () => {
    const sourceSketch = 'sourceSketch0123456789'
    const targetSketch = 'targetSketch0123456789'
    const sourceLine = 'sourceLine0123456789'
    const targetLine = 'targetLine0123456789'
    const doc = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        {
          id: sourceSketch, kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: sourceLine, kind: 'line' }],
          initial: { [sourceLine]: [0, 0, 10, 0] },
        },
        {
          id: targetSketch, kind: 'sketch', plane: '@builtin_plane_right',
          entities: [{ id: targetLine, kind: 'line' }],
          initial: { [targetLine]: [0, 0, 10, 0] },
        },
      ],
    } as PartDoc)
    const error = refusal({
      type: 'add_constraint', featureId: targetSketch, kind: 'coincident',
      targets: [`vertex:${targetSketch}:${targetLine}:start`, `entity:${sourceSketch}:${sourceLine}`],
    }, doc)
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('the second target must be in')
    expect(leakedIds(error.message)).toEqual([])
    for (const id of [sourceSketch, targetSketch, sourceLine, targetLine]) {
      expect(error.message).not.toContain(id)
    }
  })

  it('still accepts the local pair', () => {
    expect(validateMutation({
      type: 'add_constraint', featureId: 'sk2', kind: 'coincident',
      targets: ['vertex:sk2:ax:start', 'entity:sk2:ax'],
    }, { doc: twoSketchDoc() })).toMatchObject({ ok: true })
  })
})

// The repro from the practice runs: `add_constraint midpoint` accepted a
// `$<id>` line and a builtin origin, refused them, and still reported ok with
// no ids. The accepted spellings must pass the rule; a midpoint of two points
// or two lines must be refused by name.
describe('midpoint operand shapes', () => {
  function midpointDoc(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [{ id: 'ax', kind: 'line' }, { id: 'o', kind: 'point' }, { id: 'p', kind: 'point' }],
        initial: { ax: [-2, 0, 2, 0], o: [1, 1], p: [3, 3] },
      }],
    })
  }

  it('accepts a stored line with the builtin origin in either order', () => {
    const doc = midpointDoc()
    for (const targets of [['@builtin_origin', '$ax'], ['$ax', '@builtin_origin']]) {
      expect(validateMutation({
        type: 'add_constraint', featureId: 'sk1', kind: 'midpoint', targets,
      }, { doc }), JSON.stringify(targets)).toMatchObject({ ok: true })
    }
  })

  it('refuses a midpoint of two points, naming the accepted shapes', () => {
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'midpoint',
      targets: ['vertex:sk1:ax:start', 'vertex:sk1:ax:end'],
    }, midpointDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('midpoint needs a line and a point, or three points')
  })

  it('refuses a horizontal with a whole line entity in the a/b slot', () => {
    // The kind table owns the two-pick kinds, so the drive refusal is the same
    // sentence the solve-time lowering records for the stored row.
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'horizontal',
      targets: ['entity:sk1:ax', 'vertex:sk1:ax:start'],
    }, midpointDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('horizontal does not apply to line')
  })
})

describe('tangent operand shapes', () => {
  function tangentDoc(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [
          { id: 'e1', kind: 'ellipse' },
          { id: 'a1', kind: 'arc' },
          { id: 'f1', kind: 'fit_spline' },
        ],
        initial: {
          e1: [0, 0, 4, 2, 0], a1: [5, 5, 2, 0, 90], f1: [0, 0, 1, 1, 2, 0],
        },
      }],
    })
  }

  it('refuses the ellipse and arc pair the solver would ignore', () => {
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'tangent',
      targets: ['$e1', '$a1'],
    }, tangentDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('tangent does not apply to ellipse and arc')
  })

  it('accepts an arc with a fit_spline, which the solver gates on a shared end', () => {
    expect(validateMutation({
      type: 'add_constraint', featureId: 'sk1', kind: 'tangent',
      targets: ['$a1', '$f1'],
    }, { doc: tangentDoc() })).toMatchObject({ ok: true })
  })
})

describe('colinear operand shapes', () => {  function colinearDoc(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [
          { id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }, { id: 'c1', kind: 'circle' },
        ],
        initial: { l1: [0, 0, 10, 0], l2: [0, 1, 10, 1], c1: [0, 0, 2] },
      }],
    })
  }

  it('accepts two lines and a point with a line', () => {
    const doc = colinearDoc()
    expect(validateMutation({
      type: 'add_constraint', featureId: 'sk1', kind: 'colinear', targets: ['entity:sk1:l1', 'entity:sk1:l2'],
    }, { doc })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_constraint', featureId: 'sk1', kind: 'colinear', targets: ['vertex:sk1:l1:start', 'entity:sk1:l2'],
    }, { doc })).toMatchObject({ ok: true })
  })

  it('refuses a circle and a line, naming the accepted shapes', () => {
    const error = refusal(
      { type: 'add_constraint', featureId: 'sk1', kind: 'colinear', targets: ['entity:sk1:c1', 'entity:sk1:l1'] },
      colinearDoc(),
    )
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('two lines or a point and a line')
  })

  it('refuses a lone operand', () => {
    const error = refusal(
      { type: 'add_constraint', featureId: 'sk1', kind: 'colinear', targets: ['entity:sk1:l1'] },
      colinearDoc(),
    )
    expect(error.message).toContain('two lines or a point and a line')
  })

  it('judges the colinear operand count without a document', () => {
    // A shape-only caller cannot read entity kinds, but the count rule holds.
    const error = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'colinear', targets: ['entity:sk1:l1'],
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('two lines or a point and a line')
  })
})

describe('finding: mirror_entities values', () => {
  it('refuses a non-line axis and a degenerate one, naming the line', () => {
    const doc = sketchDoc()
    const sketch = sketchAt(doc)
    sketch.entities = [
      ...(sketch.entities ?? []),
      { id: 'c9', kind: 'circle' },
      { id: 'lz', kind: 'line' },
    ]
    sketch.initial = { ...sketch.initial, c9: [0, 0, 3], lz: [4, 4, 4, 4] }
    const notALine = refusal(
      { type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l1'], line: 'c9' }, doc)
    expect(notALine.code).toBe('invalid-mutation')
    expect(notALine.message).toContain('names a circle')
    expect(notALine.message).toContain('must be a line entity')
    expect(notALine.message).not.toContain('c9')

    const zeroLength = refusal(
      { type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l1'], line: 'lz' }, doc)
    expect(zeroLength.code).toBe('invalid-mutation')
    expect(zeroLength.message).toContain('has no usable axis')
    expect(zeroLength.message).not.toContain('lz')
  })

  it('refuses an axis that is also one of the sources', () => {
    const doc = sketchDoc()
    const error = refusal({ type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l1'], line: 'l1' }, doc)
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('mirrored')
  })

  it('refuses unknown source and axis ids without printing them', () => {
    const source = refusal({ type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l2'], line: 'l1' }, sketchDoc())
    expect(source.code).toBe('unknown-target')
    expect(source.message).toContain('the first source names no entity')
    expect(source.message).not.toContain('l2')
    const axis = refusal({ type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l1'], line: 'l1b' }, sketchDoc())
    expect(axis.code).toBe('unknown-target')
    expect(axis.message).toContain('line names no entity')
    expect(axis.message).not.toContain('l1b')
  })

  // A source on the axis is its own image (the seam of a half profile), so it
  // rides along with real sources; only a step that would add nothing at all
  // is refused.
  function axisDoc(): PartDoc {
    const doc = sketchDoc()
    const sketch = sketchAt(doc)
    sketch.entities = [
      ...(sketch.entities ?? []),
      { id: 'ax', kind: 'line', construction: true },
      { id: 'on', kind: 'line' },
      { id: 'arc', kind: 'arc' },
    ]
    // `arc` is centred on the axis x=0 and sweeps symmetrically across it.
    sketch.initial = { ...sketch.initial, ax: [0, 0, 0, 10], on: [0, 2, 0, 6], arc: [0, 3, 1, 45, 135] }
    return doc
  }

  it('refuses a step whose every source mirrors to itself: there is nothing to add', () => {
    const error = refusal({ type: 'mirror_entities', featureId: 'sk1', sourceIds: ['on', 'arc'], line: 'ax' }, axisDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('every source mirrors to itself')
  })

  it('accepts a source on the axis next to one that does mirror', () => {
    expect(validateMutation({ type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l1', 'on'], line: 'ax' }, { doc: axisDoc() }))
      .toMatchObject({ ok: true })
  })

  it('accepts a normal line and a construction line as the axis', () => {
    const withAxis = sketchDoc()
    const sketch = sketchAt(withAxis)
    sketch.entities = [
      ...(sketch.entities ?? []),
      { id: 'ax', kind: 'line', construction: true },
      { id: 'l2', kind: 'line' },
    ]
    sketch.initial = {
      ...sketch.initial,
      ax: [0, -5, 0, 5],
      l2: [2, 2, 2, 7],
    }
    expect(validateMutation({ type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l1', 'l2'], line: 'ax' }, { doc: withAxis }))
      .toMatchObject({ ok: true })
  })
})

describe('finding: plane refs are exact, not silently replaced by XY', () => {
  it('refuses a lowercase builtin name and lists the valid planes', () => {
    const error = refusal({ type: 'add_sketch', featureId: 'sk1', plane: 'top' }, seededDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('"top"')
    expect(error.message).toContain('@builtin_plane_top')
    expect(error.message).toContain('Front')
    expect(error.message).toContain('case-sensitive')
  })

  it('accepts the seeded spellings, a plane feature and a face query', () => {
    const withPlane = seededDoc()
    withPlane.features = [
      ...(withPlane.features ?? []),
      { id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_top', offset: 5 } },
    ] as PartDoc['features']
    for (const plane of ['Top', '@builtin_plane_top', 'pl1', '@pl1', '?15,4,9;@cls_yp:flatface']) {
      expect(validateMutation({ type: 'add_sketch', featureId: 'sk1', plane }, { doc: withPlane }), plane)
        .toMatchObject({ ok: true })
    }
    expect(validateMutation({ type: 'set_feature_plane', featureId: 'sk1', plane: 'Front' }, { doc: withPlane }))
      .toMatchObject({ ok: true })
  })

  it('refuses an invented @ ref too', () => {
    const error = refusal({ type: 'set_feature_plane', featureId: 'sk1', plane: '@nope' }, seededDoc())
    expect(error.message).toContain('@nope')
    expect(error.message).toContain('@builtin_plane_front')
  })

  it('accepts an empty or whitespace-only plane as the unplaced clear', () => {
    for (const plane of ['', '   ']) {
      expect(validateMutation({ type: 'add_sketch', featureId: 'sk1', plane }, { doc: seededDoc() }), `add ${plane}`)
        .toMatchObject({ ok: true })
      expect(
        validateMutation({ type: 'set_feature_plane', featureId: 'sk1', plane }, { doc: seededDoc() }),
        `set ${plane}`,
      ).toMatchObject({ ok: true })
    }
  })

  it('fails the headless run step and leaves the sketch out of the document', async () => {
    const result = await runHeadless({
      doc: seededDoc(),
      steps: [{ mutation: { type: 'add_sketch', featureId: 'sk1', plane: 'top' } }],
    })
    expect(result.outcome.steps[0]).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(result.doc?.features?.map(feature => feature.id)).not.toContain('sk1')
  })
})

describe('add_plane: the parent ref crosses the same plane vocabulary', () => {
  function planeDoc(): PartDoc {
    const doc = seededDoc()
    doc.features = [
      ...(doc.features ?? []),
      { id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_top', offset: 5 } },
    ] as PartDoc['features']
    return doc
  }

  // A plane id in the document passes this boundary check even when the log
  // defines it after the plane that references it: features solve in order, so
  // that is a solve-later exception, not a working forward reference.
  it('accepts a bare name, a builtin ref, a plane id and a face query on a parent mode', () => {
    for (const plane of ['Top', '@builtin_plane_top', 'pl1', '@pl1', '?15,4,9;@cls_yp:flatface']) {
      expect(validateMutation(
        { type: 'add_plane', featureId: 'pl2', definition: { mode: 'offset', plane, offset: 1 } },
        { doc: planeDoc() },
      ), plane).toMatchObject({ ok: true })
    }
  })

  it('refuses an unknown name and a lowercase spelling at the step, naming the valid planes', () => {
    for (const plane of ['Nope', 'top']) {
      const error = refusal(
        { type: 'add_plane', featureId: 'pl2', definition: { mode: 'offset', plane } },
        planeDoc(),
      )
      expect(error.code).toBe('invalid-mutation')
      expect(error.message).toContain(`"${plane}"`)
      expect(error.message).toContain('@builtin_plane_top')
      expect(error.message).toContain('case-sensitive')
    }
  })

  it('refuses an empty parent on a parent mode', () => {
    const error = refusal(
      { type: 'add_plane', featureId: 'pl2', definition: { mode: 'offset', plane: '' } },
      planeDoc(),
    )
    expect(error.message).toContain('non-empty reference')
  })

  it('leaves a stray plane on a mode that ignores it alone', () => {
    // The solver never reads `plane` on on_face, so a value refused on offset
    // must not start failing a write that solves.
    expect(validateMutation(
      { type: 'add_plane', featureId: 'pl2', definition: { mode: 'on_face', face: '?face', plane: 'Nope' } },
      { doc: planeDoc() },
    )).toMatchObject({ ok: true })
  })

  it('accepts an unknown plane when no document is supplied, because only the shape is knowable', () => {
    expect(validateMutation(
      { type: 'add_plane', featureId: 'pl1', definition: { mode: 'offset', plane: 'Nope' } },
    )).toMatchObject({ ok: true })
  })

  it('checks a parent the definition carries before any mode is chosen', () => {
    const error = refusal({ type: 'add_plane', featureId: 'pl2', definition: { plane: 'Nope' } }, planeDoc())
    expect(error.message).toContain('@builtin_plane_front')
  })

  it('refuses the setter value the same way and accepts the legal spellings', () => {
    const bad = refusal(
      { type: 'set_plane_definition_field', featureId: 'pl1', field: 'plane', value: 'Nope' },
      planeDoc(),
    )
    expect(bad.message).toContain('@builtin_plane_front')
    expect(validateMutation(
      { type: 'set_plane_definition_field', featureId: 'pl1', field: 'plane', value: 'Top' },
      { doc: planeDoc() },
    )).toMatchObject({ ok: true })
  })

  it('skips the parent vocabulary when the stored definition uses a mode that ignores plane', () => {
    const doc = seededDoc()
    doc.features = [
      ...(doc.features ?? []),
      { id: 'plF', kind: 'plane', definition: { mode: 'on_face', face: '?face' } },
    ] as PartDoc['features']
    expect(validateMutation(
      { type: 'set_plane_definition_field', featureId: 'plF', field: 'plane', value: 'Nope' },
      { doc },
    )).toMatchObject({ ok: true })
  })

  it('checks a setter value when the stored definition has no mode yet', () => {
    const doc = seededDoc()
    doc.features = [...(doc.features ?? []), { id: 'plE', kind: 'plane' }] as PartDoc['features']
    const error = refusal(
      { type: 'set_plane_definition_field', featureId: 'plE', field: 'plane', value: 'Nope' },
      doc,
    )
    expect(error.message).toContain('@builtin_plane_front')
  })
})

describe('finding: resize_circle names its target', () => {
  const circleDoc = (): PartDoc => seedBuiltins({
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk1',
      kind: 'sketch',
      plane: '@builtin_plane_front',
      entities: [
        { id: 'c1', kind: 'circle' },
        { id: 'l1', kind: 'line' },
      ],
      initial: { c1: [0, 0, 5], l1: [0, 0, 10, 0] },
    }],
  })

  it('refuses an unknown entity id without printing it', () => {
    const error = refusal({
      type: 'resize_circle', featureId: 'sk1', entityId: 'ghost', radius: 2,
    }, circleDoc())
    expect(error.code).toBe('unknown-target')
    expect(error.message).toContain('names no such entity in sketch 1')
    expect(error.message).not.toContain('ghost')
    expect(error.message).not.toContain('sk1')
  })

  it('refuses a non-circle entity and a missing sketch by name', () => {
    const line = refusal({ type: 'resize_circle', featureId: 'sk1', entityId: 'l1', radius: 2 }, circleDoc())
    expect(line.message).toContain('line 1 is not a circle')
    expect(line.message).not.toContain('l1')
    const sketch = refusal({ type: 'resize_circle', featureId: 'nope', entityId: 'c1', radius: 2 }, circleDoc())
    expect(sketch.code).toBe('unknown-target')
    expect(sketch.message).toContain('names no sketch feature in this document')
    expect(sketch.message).not.toContain('nope')
  })

  it('accepts a real circle and rejects a ghost through the headless boundary', async () => {
    expect(validateMutation({ type: 'resize_circle', featureId: 'sk1', entityId: 'c1', radius: 2 }, { doc: circleDoc() }))
      .toMatchObject({ ok: true })
    const result = await runHeadless({
      doc: circleDoc(),
      steps: [{ mutation: { type: 'resize_circle', featureId: 'sk1', entityId: 'ghost', radius: 2 } }],
    })
    expect(result.outcome.steps[0]).toMatchObject({ ok: false, error: { code: 'unknown-target' } })
  })
})

describe('finding: add_fillet takes a whole edge set', () => {
  it('accepts edges and a number or expression radius in one step', () => {
    expect(validateMutation({
      type: 'add_fillet', featureId: 'fi1', edges: ['?e1', '?e2'], radius: 0.125,
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_fillet', featureId: 'fi1', edges: ['?e1'], radius: 'wall / 2',
    })).toMatchObject({ ok: true })
  })

  it('refuses a non-positive radius and an empty name in the edge list', () => {
    expect(refusal({ type: 'add_fillet', featureId: 'fi1', radius: 0 }).message).toContain('positive')
    const edge = refusal({ type: 'add_fillet', featureId: 'fi1', edges: ['?e1', ''] })
    expect(edge.message).toContain('edges[1]')
  })
})

describe('finding: edge pick lists take inline selectors', () => {
  // The headless drive resolves a selector before the value rules, so the
  // selector form is a pick entry here rather than a plain-string list. A
  // surface with no solved body set refuses it by name instead of calling it a
  // malformed string list.
  it('recognises a selector entry in a fillet list and names the solved-body requirement', () => {
    const error = refusal({
      type: 'add_fillet', featureId: 'fi1',
      edges: [{ selector: { kind: 'edge', where: { parallel: [0, 0, 1] } } }],
      radius: 1,
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('edges[0]')
    expect(error.message).toContain('solved parts')
    expect(error.message).not.toContain('list of reference strings')
  })

  it('refuses a malformed selector entry on add_fillet, naming the entry', () => {
    const error = refusal({
      type: 'add_fillet', featureId: 'fi1', edges: [{ selector: 'nope' }], radius: 1,
    })
    expect(error.message).toContain('edges[0]')
    expect(error.message).toContain('{selector: <a select selector>}')
  })

  it('mirrors both cases on add_chamfer', () => {
    const selector = refusal({
      type: 'add_chamfer', featureId: 'ch1',
      edges: [{ selector: { kind: 'edge', where: { parallel: [0, 0, 1] } } }],
      distance: 1,
    })
    expect(selector.message).toContain('edges[0]')
    expect(selector.message).toContain('solved parts')
    const malformed = refusal({
      type: 'add_chamfer', featureId: 'ch1', edges: [{ selector: 'nope' }], distance: 1,
    })
    expect(malformed.message).toContain('edges[0]')
    expect(malformed.message).toContain('{selector: <a select selector>}')
  })

  it('refuses an unknown chamfer kind, naming the field and the three values', () => {
    const error = refusal({ type: 'add_chamfer', featureId: 'ch1', kind: 'two_angles', distance: 1 })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('kind')
    for (const kind of ['distance', 'two_distance', 'angle_distance']) {
      expect(error.message).toContain(kind)
    }
  })

  it('refuses a non-boolean chamfer reverse, naming the field', () => {
    const error = refusal({ type: 'add_chamfer', featureId: 'ch1', reverse: 'yes', distance: 1 })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('reverse')
    expect(error.message).toContain('boolean')
  })

  it('refuses a non-positive or empty chamfer distance2, naming the field', () => {
    for (const distance2 of [0, -1, '']) {
      const error = refusal({ type: 'add_chamfer', featureId: 'ch1', kind: 'two_distance', distance2 })
      expect(error.code).toBe('invalid-mutation')
      expect(error.message).toContain('distance2')
    }
  })

  it('accepts an expression distance2 and a reversed two_distance add', () => {
    const result = validateMutation({
      type: 'add_chamfer', featureId: 'ch1', kind: 'two_distance', distance: 1, distance2: 'leg', reverse: true,
    }, { doc: null })
    expect(result.ok).toBe(true)
  })

  it('still refuses a non-pick object on both rows, naming the entry', () => {
    for (const [type, extra] of [
      ['add_fillet', { radius: 1 }],
      ['add_chamfer', { distance: 1 }],
    ] as const) {
      const error = refusal({ type, featureId: 'f1', edges: [{ foo: 1 }], ...extra })
      expect(error.code, type).toBe('invalid-mutation')
      expect(error.message, type).toContain('edges[0]')
      expect(error.message, type).toContain('{selector: <a select selector>}')
    }
  })
})

describe('finding: a projection source takes an inline selector', () => {
  // The headless drive resolves the selector before the value rules, so a
  // selector that survives to this boundary came from the browser bridge, which
  // has no solved bodies. Refuse it by name instead of calling it a bad string.
  it('names the solved-body requirement, not "must be string"', () => {
    const error = refusal({
      type: 'add_projected_entity', featureId: 'sk2', kind: 'line',
      source: { selector: { kind: 'edge', where: { parallel: [0, 0, 1] } } },
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('source')
    expect(error.message).toContain('solved parts')
    expect(error.message).not.toContain('must be string')
  })

  it('refuses a present non-string kind the drive left in place', () => {
    // The drive fills a missing kind from the matched element, but a present
    // value is the author's: a number is refused here, exactly as it is with a
    // string source, instead of being silently replaced by the inferred kind.
    const violation = mutationValueViolation('add_projected_entity', {
      type: 'add_projected_entity', featureId: 'sk2', kind: 5,
      source: '?body_a:edge:1',
    }, { doc: null, fieldSchema: () => null })
    expect(violation?.code).toBe('invalid-mutation')
    expect(violation?.message).toContain('kind must be an entity kind string, got 5')
  })

  it('reuses the selector shape hint for a malformed grammar on the bridge', () => {
    const error = refusal({
      type: 'add_projected_entity', featureId: 'sk2', kind: 'line',
      source: { selector: { kind: 'face', type: 'flatface' } },
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('source: selector has unknown key "type"')
    expect(error.message).toContain('{selector: {kind: "face", where: {type: "flatface"}}}')
  })

  it('still refuses an object source that is not a {selector} pick', () => {
    const error = refusal({
      type: 'add_projected_entity', featureId: 'sk2', kind: 'line', source: { foo: 1 },
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('field "source"')
    expect(error.message).toContain('queryOrSelector')
  })

  it('keeps the kind required when the source is the stored string form', () => {
    // The drive infers an omitted kind from the element a selector matched; a
    // string source has no element to read, so the author names the kind.
    const error = refusal({ type: 'add_projected_entity', featureId: 'sk2', source: '@builtin_origin' })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('kind')
    expect(error.message).toContain('{selector}')
    expect(validateMutation({
      type: 'add_projected_entity', featureId: 'sk2', kind: 'point', source: '@builtin_origin',
    })).toMatchObject({ ok: true })
  })
})

describe('finding 6: delete targets', () => {
  it.each(['l1', 'sk1/l1', '@sk1/l1'])('refuses %s as a delete target', (target) => {
    const error = refusal({ type: 'delete', targets: [target] })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('entity:<sketchId>:<entityId>')
  })

  it('refuses a well-formed target that names nothing, without printing it', () => {
    const error = refusal({ type: 'delete', targets: ['entity:sk1:ghost'] }, sketchDoc())
    expect(error.code).toBe('unknown-target')
    expect(error.message).toContain('the first target names no entity in sketch 1')
    expect(error.message).not.toContain('ghost')
  })

  it('accepts an existing entity through the headless boundary and changes the doc', async () => {
    const result = await runHeadless({
      doc: sketchDoc(),
      steps: [
        { mutation: { type: 'delete', targets: ['entity:sk1:l1'] } },
        { mutation: { type: 'add_entity', featureId: 'sk1', kind: 'point', params: [1, 1], entityId: 'p1' } },
      ],
    })
    expect(result.outcome.steps.map(step => step.ok)).toEqual([true, true])
  })

  it('reports the ghost target as a step failure through the headless boundary', async () => {
    const result = await runHeadless({
      doc: sketchDoc(),
      steps: [{ mutation: { type: 'delete', targets: ['entity:sk1:ghost'] } }],
    })
    expect(result.outcome.steps[0]).toMatchObject({
      ok: false,
      error: { code: 'unknown-target' },
    })
    if (result.outcome.steps[0].error) {
      expect(result.outcome.steps[0].error.message).not.toContain('ghost')
    }
  })
})

describe('finding: toggle_construction target form', () => {
  it.each(['l1', 'sk1/l1', '@sk1/l1', 'vertex:sk1:l1:start'])('refuses %s naming the entity form', (target) => {
    const error = refusal({ type: 'toggle_construction', targets: [target] })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('entity:<sketchId>:<entityId>')
  })

  it('refuses a well-formed target that names nothing, without printing it', () => {
    const error = refusal({ type: 'toggle_construction', targets: ['entity:sk1:ghost'] }, sketchDoc())
    expect(error.code).toBe('unknown-target')
    expect(error.message).toContain('the first target names no entity in sketch 1')
    expect(error.message).not.toContain('ghost')
  })

  it('toggles an existing entity when the target names it', () => {
    expect(validateMutation({ type: 'toggle_construction', targets: ['entity:sk1:l1'] }, { doc: sketchDoc() }))
      .toMatchObject({ ok: true })
  })

  const member = deriveMemberIds('fp1', ['u|a'])[`u|a`]
  function faceProjectionDoc(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [],
        initial: {},
        constraints: [{
          id: 'fp1', kind: 'projection', source: faceSource(), members: { 'u|a': member },
        }],
      }],
    })
  }

  it('accepts a face projection member id and its constraint id', () => {
    for (const id of [member, 'fp1']) {
      expect(validateMutation({ type: 'toggle_construction', targets: [`entity:sk1:${id}`] }, { doc: faceProjectionDoc() }))
        .toMatchObject({ ok: true })
    }
  })

  it('accepts a mixed list of rows and a face projection', () => {
    const doc = faceProjectionDoc()
    featureAt(doc, 0, 'sketch').entities = [{ id: 'l1', kind: 'line' }]
    expect(validateMutation({
      type: 'toggle_construction',
      targets: ['entity:sk1:l1', `entity:sk1:${member}`],
    }, { doc })).toMatchObject({ ok: true })
  })
})

describe('finding: add_projected_entity construction flag', () => {
  it('refuses a non-boolean construction value', () => {
    const error = refusal({
      type: 'add_projected_entity', featureId: 'sk1', kind: 'line', source: '?2;@a:straightedge',
      construction: 'yes',
    })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('construction')
    expect(error.message).toContain('must be boolean')
  })

  it('accepts a boolean construction value', () => {
    expect(validateMutation({
      type: 'add_projected_entity', featureId: 'sk1', kind: 'line', source: '?2;@a:straightedge',
      construction: true,
    }, { doc: sketchDoc() })).toMatchObject({ ok: true })
  })
})

describe('finding: add_revolve axis is a required pick', () => {
  it('refuses a $ ref in axis and names the feature-level form', () => {
    const error = refusal({ type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: 90, axis: '$sk1' })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('"$"')
    expect(error.message).toContain('@<featureId>/<elementId>')
  })

  it('accepts an inline sketch ref or an edge query', () => {
    expect(validateMutation({
      type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: 90, axis: '@sk1/ax',
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: 90, axis: '?body:edge',
    })).toMatchObject({ ok: true })
  })
})

describe('one profile and path ref grammar', () => {
  const FORMS = [
    '$sk1',
    '@sk1',
    'entity:sk1:l1',
    'vertex:sk1:l1:start',
    '@sk1/l1',
    '@body_ex1/face/2',
    '?15,4,9;@sk1/l1',
  ]

  it('accepts every leaf form on the inline adds and the profile/path rows', () => {
    const calls = (form: string): Array<Record<string, unknown>> => [
      { type: 'add_extrude', featureId: 'ex1', sketchQuery: form, distance: 5 },
      { type: 'add_revolve', featureId: 'rv1', sketchQuery: form, angle: 90, axis: '@sk1/ax' },
      { type: 'add_sweep', featureId: 'sw1', sketchQuery: form, pathQuery: '$path' },
      { type: 'add_sweep', featureId: 'sw1', sketchQuery: '$sk1', pathQuery: form },
      { type: 'add_extrude_profile', featureId: 'ex1', sketchQuery: form },
      { type: 'add_revolve_profile', featureId: 'rv1', sketchQuery: form },
      { type: 'add_sweep_profile', featureId: 'sw1', sketchQuery: form },
      { type: 'add_sweep_path', featureId: 'sw1', pathQuery: form },
    ]
    for (const form of FORMS) {
      for (const call of calls(form)) {
        expect(validateMutation(call), `${String(call.type)} ${form}`).toMatchObject({ ok: true })
      }
    }
  })

  it('leaves the closed-loop refusal to the leaf after the boundary admits entity:', () => {
    // The boundary only knows the ref shape. A lone line is a valid pick there;
    // the extrude leaf is the layer that names the missing area.
    expect(validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: 'entity:sk1:l1', distance: 5,
    })).toMatchObject({ ok: true })
    const repo = new Repository()
    repo.register('_pt_sk1', {
      origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
    })
    repo.register('_topo_sk1', {
      edges: [{ entity_id: 'l1', kind: 'line', start: [0, 0], end: [10, 0] }],
      surfaces: [],
    })
    expect(() => collectExtrudeLoops(
      null as never, null as never, null as never, 'entity:sk1:l1', repo, {},
    )).toThrow(/has no area of its own/)
  })

  it('refuses malformed forms with every accepted spelling', () => {
    for (const form of ['entity:sk1', 'entity::l1', 'sk1', 'entity:sk1:l1 extra', '']) {
      const error = refusal({ type: 'add_extrude', featureId: 'ex1', sketchQuery: form, distance: 5 })
      expect(error.code, form).toBe('invalid-mutation')
      for (const spelling of ['$<sketchId>', '@<sketchId>', 'entity:<sketchId>:<entityId>', 'vertex:<sketchId>:<entityId>:<vertexKey>', '?']) {
        expect(error.message, `${form}: ${spelling}`).toContain(spelling)
      }
    }
  })
})

describe('reproduction: the inline add payloads the practice runs needed', () => {
  it('accepts each of the three one-step calls', () => {
    const calls: Array<Record<string, unknown>> = [
      { type: 'add_revolve', featureId: 'rv2', sketchQuery: '$sk1', angle: 360, axis: '@sk1/ax', operation: 'cut' },
      { type: 'add_transform', featureId: 't1', bodies: ['body_ex1'], operation: 'replace', translation: [0, 0, 5] },
      {
        type: 'add_boolean', featureId: 'b1', operation: 'subtract', target: 'body_ex1',
        tools: ['body_ex1_1'], keep_tools: true,
      },
    ]
    for (const call of calls) expect(validateMutation(call), JSON.stringify(call)).toMatchObject({ ok: true })
  })

  it('keeps the negative angle refused and names direction: "reverse"', () => {
    const error = refusal({ type: 'add_revolve', featureId: 'rv3', sketchQuery: '$sk1', angle: -180, axis: '@sk1/ax' })
    expect(error.message).toContain('direction')
    expect(error.message).toContain('reverse')
  })
})

describe('finding: the revolve angle is a positive magnitude', () => {
  it('refuses a negative angle and names direction: "reverse"', () => {
    const error = refusal({ type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: -180, axis: '@sk1/ax' })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('direction')
    expect(error.message).toContain('reverse')
    expect(error.message).toContain('-180')
  })

  it('gives set_revolve_field the same route', () => {
    const error = refusal({ type: 'set_revolve_field', featureId: 'rv1', field: 'angle', value: -90 })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('direction')
    expect(error.message).toContain('reverse')
  })

  it('accepts the inline operation and keep_tools spellings', () => {
    expect(validateMutation({
      type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: 360, axis: '@sk1/ax', operation: 'cut',
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_boolean', featureId: 'bo1', keep_tools: true, clearance: 0.2,
    })).toMatchObject({ ok: true })
  })
})

describe('inline fields on move_face, variable and helix', () => {
  it('accepts the one-step calls', () => {
    const calls: Array<Record<string, unknown>> = [
      { type: 'add_move_face', featureId: 'mf1', faces: ['?f1'], distance: 5 },
      { type: 'add_variable', featureId: 'va1', label: 'w', expression: '40' },
      {
        type: 'add_helix', featureId: 'he1', reference: '@ex1/face/0',
        mode: 'pitch_turns', pitch: 3, turns: 8, offset: 2,
      },
    ]
    for (const call of calls) expect(validateMutation(call), JSON.stringify(call)).toMatchObject({ ok: true })
  })

  it('refuses an inline enum value with the setter rule and the accepted spellings', () => {
    const add = refusal({ type: 'add_helix', featureId: 'he1', mode: 'bogus' })
    const set = refusal({ type: 'set_helix_field', featureId: 'he1', field: 'mode', value: 'bogus' })
    expect(add.message).toContain('add_helix field "mode"')
    expect(set.message).toContain('set_helix_field field "mode"')
    for (const message of [add.message, set.message]) {
      expect(message).toContain('"pitch_turns"')
      expect(message).toContain('"angle_height"')
    }
  })

  it('refuses an inline distance of the wrong wire type by name', () => {
    const add = refusal({ type: 'add_move_face', featureId: 'mf1', distance: {} })
    expect(add.message).toContain('add_move_face')
    expect(add.message).toContain('"distance"')
    expect(add.message).toContain('scalar')
    // A scalar string such as "nope" is a legal expression shape; the solver
    // gives it the same named refusal on both paths (the real-kernel test pins
    // that sentence), so the boundary must not invent a second one.
    expect(validateMutation({ type: 'add_move_face', featureId: 'mf1', distance: 'nope' }))
      .toMatchObject({ ok: true })
  })

  it('refuses a blank inline expression with the setter rule', () => {
    const add = refusal({ type: 'add_variable', featureId: 'va1', expression: '' })
    const set = refusal({ type: 'set_variable_field', featureId: 'va1', field: 'expression', value: '' })
    expect(add.message).toContain('add_variable field "expression"')
    expect(set.message).toContain('set_variable_field field "expression"')
    for (const message of [add.message, set.message]) expect(message).toContain('must be a value, not an empty string')
  })

  it('accepts the auto_hidden stamp the setter offers', () => {
    expect(validateMutation({
      type: 'add_helix', featureId: 'he1', reference: '@ex1/face/0', auto_hidden: true,
    })).toMatchObject({ ok: true })
    expect(refusal({ type: 'add_helix', featureId: 'he1', auto_hidden: 'yes' }).message)
      .toContain('"auto_hidden"')
  })
})

describe('finding 7: duplicate entity ids', () => {
  it('refuses add_entity with an id the sketch already holds', () => {
    const error = refusal({
      type: 'add_entity', featureId: 'sk1', kind: 'line', params: [0, 0, 5, 5], entityId: 'l1',
    }, sketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('already exists in sketch 1')
    expect(error.message).not.toContain('"l1"')
  })

  it('accepts a fresh id and leaves one entity per id', async () => {
    const result = await runHeadless({
      doc: sketchDoc(),
      steps: [
        { mutation: { type: 'add_entity', featureId: 'sk1', kind: 'line', params: [0, 0, 5, 5], entityId: 'l2' } },
      ],
    })
    expect(result.outcome.steps[0]).toMatchObject({ ok: true, createdIds: ['l2'] })
    const entities = result.doc?.features?.find(feature => feature.id === 'sk1')
    if (entities?.kind !== 'sketch') throw new Error('unreachable')
    expect(entities.entities?.map(entity => entity.id)).toEqual(['l1', 'l2'])
  })

  it('refuses the same duplicate through the headless boundary', async () => {
    const result = await runHeadless({
      doc: sketchDoc(),
      steps: [
        { mutation: { type: 'add_entity', featureId: 'sk1', kind: 'line', params: [0, 0, 5, 5], entityId: 'l1' } },
      ],
    })
    expect(result.outcome.steps[0]).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
  })

  it('refuses a duplicate entity id in a loaded sketch', () => {
    const loaded = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        entities: [{ id: 'l1', kind: 'line' }, { id: 'l1', kind: 'line' }],
      }],
    }, { name: 'duplicate-entity' })
    expect(loaded.ok).toBe(false)
    if (loaded.ok) return
    expect(loaded.error.field).toBe('features[0].entities[1].id')
    expect(loaded.error.message).toContain('duplicates entity id')
  })
})

describe('finding 8: hole field values', () => {
  it('accepts an empty hole sketch as the empty location list', () => {
    expect(validateMutation({
      type: 'set_hole_field', featureId: 'ho1', field: 'sketch', value: '',
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', sketch: '', diameter: 4, depth_mode: 'through_all',
    })).toMatchObject({ ok: true })
    // Whitespace is not a clear: the ref rule still refuses it.
    expect(refusal({
      type: 'set_hole_field', featureId: 'ho1', field: 'sketch', value: '  ',
    }).message).toContain('must be a reference string')
  })

  it('refuses an unknown hole field and accepts a real sketch ref', () => {
    expect(refusal({ type: 'set_hole_field', featureId: 'ho1', field: 'diameterx', value: 8 }).message)
      .toContain('diameterx')
    expect(validateMutation({
      type: 'set_hole_field', featureId: 'ho1', field: 'sketch', value: '@sk1',
    })).toMatchObject({ ok: true })
  })
})

describe('a circle is not a hole drill site', () => {
  function sketchWithPointAndCircle(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [
          { id: 'p1', kind: 'point' },
          { id: 'c1', kind: 'circle' },
          { id: 'cc', kind: 'circle', construction: true },
        ],
        initial: { p1: [0, 0], c1: [0, 0, 3], cc: [0, 0, 5] },
        constraints: [],
      }],
    })
  }

  it('refuses an entity add_hole sketch ref naming a circle, and accepts its centre vertex', () => {
    const doc = sketchWithPointAndCircle()
    const error = refusal({ type: 'add_hole', featureId: 'ho1', sketch: 'entity:sk1:c1', diameter: 4, depth_mode: 'through_all' }, doc)
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('circle 1 of sketch 1 is not a drill site')
    expect(error.message).toContain('extrude cut')
    // A circle's centre vertex is a drill site; only the circle entity is a
    // profile and refused.
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', sketch: 'vertex:sk1:c1:center', diameter: 4, depth_mode: 'through_all',
    }, { doc })).toMatchObject({ ok: true })
  })

  it('refuses an area pick naming a lone circle at the step', () => {
    // The area form reaches the boundary as a `?` query, not an entity: ref; it
    // must be narrowed the same way the kernel narrows it.
    const query = makeAncestryQuery(['@sk1/c1', 'surface:0', '@sk1'], 'flatface')
    const error = refusal({ type: 'add_hole', featureId: 'ho1', sketch: query, diameter: 4, depth_mode: 'through_all' }, sketchWithPointAndCircle())
    expect(error.message).toContain('circle 1 of sketch 1 is not a drill site')
    expect(error.message).toContain('extrude cut')
  })

  it('tells a construction circle to clear its flag before the extrude cut', () => {
    const error = refusal({
      type: 'add_hole', featureId: 'ho1', sketch: 'entity:sk1:cc', diameter: 4, depth_mode: 'through_all',
    }, sketchWithPointAndCircle())
    expect(error.message).toContain('is construction geometry, so it is not a drill site')
    expect(error.message).toContain("clear the circle's construction flag, then cut it with an extrude cut")
  })

  it('refuses the same circle through the sketch setter', () => {
    const error = refusal({
      type: 'set_hole_field', featureId: 'ho1', field: 'sketch', value: 'entity:sk1:c1',
    }, sketchWithPointAndCircle())
    expect(error.message).toContain('extrude cut')
  })

  it('accepts a point pick, a whole-sketch ref and a doc-unaware check', () => {
    // A whole-sketch ref is legal: the kernel drills its points and ignores its
    // circles. With no document the boundary only knows the ref's shape.
    const doc = sketchWithPointAndCircle()
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', sketch: 'entity:sk1:p1', diameter: 4, depth_mode: 'through_all',
    }, { doc })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', sketch: '@sk1', diameter: 4, depth_mode: 'through_all',
    }, { doc })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', sketch: 'entity:sk1:c1', diameter: 4, depth_mode: 'through_all',
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1',
      sketch: ['vertex:sk1:c1:center', 'entity:sk1:p1'],
      diameter: 4, depth_mode: 'through_all',
    }, { doc })).toMatchObject({ ok: true })
  })

  it('refuses hole locations spanning two sketches by name', () => {
    const doc = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'l1', kind: 'line' }], initial: { l1: [0, 0, 10, 0] },
        },
        {
          id: 'sk2', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'l2', kind: 'line' }], initial: { l2: [0, 5, 10, 5] },
        },
      ],
    })
    const error = refusal({
      type: 'add_hole', featureId: 'ho1',
      sketch: ['vertex:sk1:l1:start', 'vertex:sk2:l2:start'],
      diameter: 4, depth_mode: 'through_all',
    }, doc)
    expect(error.message).toContain('locations must all be on sketch 1')
  })
})

describe('add_hole_location uses the hole location rules', () => {
  function docWithHole(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [
            { id: 'l1', kind: 'line' },
            { id: 'cl1', kind: 'line', construction: true },
            { id: 'c1', kind: 'circle' },
            { id: 'p1', kind: 'point', construction: true },
            { id: 'p2', kind: 'point' },
          ],
          initial: { l1: [0, 0, 10, 0], cl1: [0, 5, 10, 5], c1: [0, 0, 3], p1: [2, 2], p2: [3, 3] },
        },
        {
          id: 'sk2', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'l2', kind: 'line' }], initial: { l2: [0, 5, 10, 5] },
        },
        {
          id: 'h1', kind: 'hole',
          hole: { sketch: ['vertex:sk1:l1:start'], diameter: 4, depth_mode: 'through_all', direction: 'reverse' },
        },
      ],
    })
  }

  it('accepts a vertex, a construction vertex, a point entity and a whole sketch on the held sketch', () => {
    const doc = docWithHole()
    for (const locationQuery of [
      'vertex:sk1:l1:end',
      'vertex:sk1:cl1:start',
      'vertex:sk1:c1:center',
      'entity:sk1:p2',
      '@sk1',
    ]) {
      expect(validateMutation({ type: 'add_hole_location', featureId: 'h1', locationQuery }, { doc }), locationQuery)
        .toMatchObject({ ok: true })
    }
    // An already-held ref toggles out, so it is not re-checked as a new location.
    expect(validateMutation({
      type: 'add_hole_location', featureId: 'h1', locationQuery: 'vertex:sk1:l1:start',
    }, { doc })).toMatchObject({ ok: true })
  })

  it('refuses a circle, a bad vertex, a construction point, a second sketch and a $ ref', () => {
    const doc = docWithHole()
    const cases: Array<[string, string]> = [
      ['entity:sk1:c1', 'extrude cut'],
      ['vertex:sk1:l1:center', 'has no such vertex'],
      ['vertex:sk1:p1:xy', 'construction geometry'],
      ['vertex:sk2:l2:start', 'locations must all be on sketch 1'],
      ['$sk1', 'must be a reference string'],
    ]
    for (const [locationQuery, needle] of cases) {
      const error = refusal({ type: 'add_hole_location', featureId: 'h1', locationQuery }, doc)
      expect(error.code, locationQuery).toBe('invalid-mutation')
      expect(error.message, locationQuery).toContain(needle)
    }
    expect(refusal({ type: 'add_hole_location', featureId: 'h1', locationQuery: '' }).message)
      .toContain('locationQuery')
  })
})

describe('a part face is not a sketch entity at the drive boundary', () => {
  // The +X side of the report's box after two revolves, verbatim from
  // bugreports/20261213_1708_revolve3.md.
  const REPORT_FACE =
    '?15,19,9,15,7;@u|u_2e17e10813201fe8@KHkeUPuFJXmUr2p0MdjBdSs8@body_ex1' +
    '@sk1/CBwI0hYnpud6k1Be@cls_xp:flatface'
  // A cylinder face of an extrude from sketch circle c1.
  const CYLINDER_FACE = makeAncestryQuery(
    ['@ex1', '@body_ex1', '@sk1/c1', '@cls_xp'],
    'cylinderface',
  )

  function reportDoc(): PartDoc {
    const loaded = loadPartDoc(revolve3, { name: 'revolve3' })
    if (!loaded.ok) throw new Error(loaded.error.message)
    return loaded.doc
  }

  it('accepts a cylinder part face as an add_hole sketch, not as its source circle', () => {
    // The cylinder face's ancestry names circle c1, which is not a drill site.
    // The pick is a body face, so the circle rule must not read it at all.
    const doc = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [{ id: 'c1', kind: 'circle' }],
        initial: { c1: [0, 0, 3] },
        constraints: [],
      }],
    })
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', sketch: CYLINDER_FACE, diameter: 4, depth_mode: 'through_all',
    }, { doc })).toMatchObject({ ok: true })
  })

  it('accepts the report face as an add_revolve_profile pick', () => {
    // Pins the headless repro: the drive boundary never refused this pick; the
    // editor chip did, and the fix must keep both accepting it.
    expect(validateMutation({
      type: 'add_revolve_profile', featureId: '2QxQbPbUYTkone5bArYWsmOS', sketchQuery: REPORT_FACE,
    }, { doc: reportDoc() })).toMatchObject({ ok: true })
  })
})

// Batch B docs finding: the note promised "an empty value clears any other
// field" while the boundary refused it for `target` (a ref) and for every enum.
// The rule is now one sentence: an empty string clears only the optional ref
// picks the value table names, and every other field refuses it.
describe('batch B: an empty value is the clear of a pick, not of any field', () => {
  it('accepts an empty target on the setter and on the inline add', () => {
    expect(validateMutation({
      type: 'set_hole_field', featureId: 'ho1', field: 'target', value: '',
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', sketch: '@sk1', diameter: 4,
      depth_mode: 'through_all', target: '',
    })).toMatchObject({ ok: true })
    // The up_to twin, already accepted, keeps the same shape.
    expect(validateMutation({
      type: 'set_extrude_field', featureId: 'ex1', field: 'up_to', value: '',
    })).toMatchObject({ ok: true })
  })

  it('refuses an empty value on a field that must hold a reference, an enum member or a value', () => {
    // A whitespace-only pick is not a clear either: the ref rule names it.
    expect(refusal({ type: 'set_hole_field', featureId: 'ho1', field: 'target', value: '  ' }).message)
      .toContain('non-empty reference')
    // The enums name their members instead of quietly taking the default.
    for (const [field, needle] of [['depth_mode', 'blind'], ['style', 'simple'], ['direction', 'normal']] as const) {
      expect(refusal({ type: 'set_hole_field', featureId: 'ho1', field, value: '' }).message, field)
        .toContain(needle)
    }
    // A number-or-expression field takes a number or a real expression: a blank
    // expression would delete a key the document schema requires (diameter) or
    // silently drop a dimension (cb_diameter).
    for (const field of ['diameter', 'cb_diameter', 'cs_angle']) {
      const error = refusal({ type: 'set_hole_field', featureId: 'ho1', field, value: '' })
      expect(error.message, field).toContain('not an empty string')
    }
    expect(refusal({ type: 'add_hole', featureId: 'ho1', diameter: '' }).message)
      .toContain('not an empty string')
    expect(refusal({ type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: '' }).message)
      .toContain('not an empty string')
  })

  it('stores no target key when the clear runs through the drive', async () => {
    const cleared = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [{
        mutation: {
          type: 'add_hole', featureId: 'ho1', sketch: '@sk1', diameter: 4,
          depth_mode: 'through_all', target: '',
        },
      }],
    })
    const added = cleared.doc?.features?.find(feature => feature.id === 'ho1')
    if (added?.kind !== 'hole') throw new Error('the add_hole step stored no hole feature')
    expect(added.hole).toMatchObject({ diameter: 4, depth_mode: 'through_all' })
    // The empty string is the clear, so the key the solve would have to resolve
    // is simply absent and the hole drills the body its sites sit on.
    expect(added.hole).not.toHaveProperty('target')

    const setter = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [
        {
          mutation: {
            type: 'add_hole', featureId: 'ho2', sketch: '@sk1', diameter: 4,
            depth_mode: 'through_all', target: '@body_ex1',
          },
        },
        { mutation: { type: 'set_hole_field', featureId: 'ho2', field: 'target', value: '' } },
      ],
    })
    const edited = setter.doc?.features?.find(feature => feature.id === 'ho2')
    if (edited?.kind !== 'hole') throw new Error('the setter step lost the hole')
    expect(edited.hole).toMatchObject({ diameter: 4 })
    expect(edited.hole).not.toHaveProperty('target')
  })
})

// Review of the batch B notes: the first draft of the plane definition value
// note repeated the feature-setter sentence "a null value clears the field".
// For this mutation null is refused by the wire's scalar check for every
// definition field, and no applier path deletes a definition key, so a null is
// a refusal, not a clear. The fields are pinned one by one because the refusal
// comes from the shared scalar check while the blank refusal is per field.
describe('review: the plane definition setter cannot clear a field', () => {
  const PLANE_DEFINITION_FIELDS = [
    'mode', 'plane', 'plane2', 'offset', 'p1', 'p2', 'p3', 'point', 'line', 'edge', 'face', 'angle', 'rotation',
    'origin', 'rotation_axis', 'rotation_angle',
  ] as const

  it.each(PLANE_DEFINITION_FIELDS)('refuses null for %s with the scalar message', (field) => {
    const error = refusal({ type: 'set_plane_definition_field', featureId: 'p1', field, value: null })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('must be scalar, got null')
  })

  it.each(PLANE_DEFINITION_FIELDS)('refuses the empty string for %s and names the field', (field) => {
    const error = refusal({ type: 'set_plane_definition_field', featureId: 'p1', field, value: '' })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain(`field "${field}"`)
    expect(error.message).not.toContain('clears the field')
  })

  it('accepts a real value on every field', () => {
    for (const [field, value] of [
      ['mode', 'offset'], ['plane', '@builtin_plane_top'], ['offset', 5],
      ['plane2', '@builtin_plane_front'],
      ['p1', '@sk1/p1'], ['p2', '@sk1/p2'], ['p3', '@sk1/p3'], ['point', '@sk1/p1'],
      ['line', '@sk1/l1'], ['edge', '?edge'], ['face', '?face'], ['angle', 30],
      ['rotation', 'angle / 2'],
      // origin_rotation's settable spellings: a ref for the origin, a letter
      // for the axis, plain degrees for the angle.
      ['origin', '@sk1/p1'], ['rotation_axis', 'x'], ['rotation_angle', 45],
    ] as const) {
      expect(validateMutation({ type: 'set_plane_definition_field', featureId: 'p1', field, value }), field)
        .toMatchObject({ ok: true })
    }
  })

  // The blank-value sentence is one clause: the old tail said null clears the
  // field, which is not true for a required numeric field or for a plane
  // definition field, so it must not come back.
  it('states the blank refusal in one sentence, without a null-clear claim', () => {
    expect(refusal({ type: 'set_hole_field', featureId: 'ho1', field: 'diameter', value: '' }).message)
      .toBe('set_hole_field field "diameter" must be a value, not an empty string')
    expect(refusal({ type: 'set_plane_definition_field', featureId: 'p1', field: 'angle', value: '' }).message)
      .toBe('set_plane_definition_field field "angle" must be a value, not an empty string')
  })
})

// origin_rotation is the one plane mode whose origin and axis arrive in two
// spellings (ref or coordinates). The drive boundary checks the shape and
// keeps the setter scalar-only; the kernel half (the required pair, the
// unresolvable origin) is pinned at run level in planeRunTests.
describe('origin_rotation: the new mode crosses the boundary in its scalar spellings', () => {
  const legal = (definition: Record<string, unknown>) =>
    validateMutation({ type: 'add_plane', featureId: 'pl1', definition })

  it('accepts the ref spelling and the coordinate spelling of origin and axis', () => {
    expect(legal({ mode: 'origin_rotation', origin: '@sk1/p1', rotation_axis: 'z', rotation_angle: 45 })).toMatchObject({ ok: true })
    expect(legal({ mode: 'origin_rotation', origin: [4, 5, 6], rotation_axis: [0, 1, 0], rotation_angle: 45 })).toMatchObject({ ok: true })
  })

  it('refuses a misspelled mode and names origin_rotation among the legal ones', () => {
    const error = refusal({ type: 'add_plane', featureId: 'pl1', definition: { mode: 'origin_rotate' } })
    expect(error.message).toContain('origin_rotate')
    expect(error.message).toContain('origin_rotation')
  })

  it('refuses an unknown definition field by name', () => {
    const error = refusal({
      type: 'add_plane',
      featureId: 'pl1',
      definition: { mode: 'origin_rotation', origin: [0, 0, 0], rotation_axis: 'z', rotation_about: 45 },
    })
    expect(error.message).toContain('rotation_about')
    expect(error.message).toContain('no field')
  })

  it('refuses an empty origin ref instead of defaulting the plane somewhere', () => {
    const error = refusal({
      type: 'add_plane',
      featureId: 'pl1',
      definition: { mode: 'origin_rotation', origin: '', rotation_axis: 'z', rotation_angle: 45 },
    })
    expect(error.message).toContain('origin')
  })

  it('keeps the setter scalar-only, so the vector spellings stay in the definition', () => {
    const origin = refusal({ type: 'set_plane_definition_field', featureId: 'pl1', field: 'origin', value: [1, 2, 3] })
    expect(origin.message).toContain('must be scalar, got array')
    const axis = refusal({ type: 'set_plane_definition_field', featureId: 'pl1', field: 'rotation_axis', value: [0, 0, 1] })
    expect(axis.message).toContain('must be scalar, got array')
  })

  it('carries the mode and its fields in the add_plane note the client reads', () => {
    const note = mutationInfoOf('add_plane').note ?? ''
    expect(note).toContain('origin_rotation')
    expect(note).toContain('rotation_axis')
    expect(note).toContain('rotation_angle')
  })
})

// mid_plane's second ref is a field of its own: a bad pick must be refused under
// `plane2`, not under the generic `plane` wording, or an author fixes the wrong
// chip. A stray value in a mode that does not read it keeps solving.
describe('mid_plane: the second parent ref crosses the boundary by name', () => {
  const legal = (definition: Record<string, unknown>) =>
    validateMutation({ type: 'add_plane', featureId: 'pl1', definition })

  it('accepts two parent refs', () => {
    expect(legal({
      mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@builtin_plane_top',
    })).toMatchObject({ ok: true })
    expect(legal({
      mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '?15,4,9;@cls_yp:flatface',
    })).toMatchObject({ ok: true })
  })

  it('refuses an unknown second ref under plane2', () => {
    const error = refusal({
      type: 'add_plane', featureId: 'pl1',
      definition: { mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@nope' },
    }, { features: [] } as PartDoc)
    expect(error.message).toContain('plane2 "@nope"')
  })

  it('refuses an empty second ref instead of defaulting it', () => {
    const error = refusal({
      type: 'add_plane', featureId: 'pl1',
      definition: { mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '' },
    })
    expect(error.message).toContain('plane2')
  })

  it('leaves a stray plane2 in a mode that does not read it solving', () => {
    expect(legal({
      mode: 'offset', plane: '@builtin_plane_front', plane2: '@nope',
    })).toMatchObject({ ok: true })
  })

  // The setter has no mode of its own, so it reads the stored definition: a
  // stored mid_plane spends the check on plane2, a stored offset ignores it.
  function storedPlaneDoc(definition: Record<string, unknown>): PartDoc {
    const doc = seededDoc()
    doc.features = [
      ...(doc.features ?? []),
      { id: 'plS', kind: 'plane', definition },
    ] as PartDoc['features']
    return doc
  }

  it('refuses a bad plane2 setter value under plane2 when the stored mode is mid_plane', () => {
    const error = refusal(
      { type: 'set_plane_definition_field', featureId: 'plS', field: 'plane2', value: '@nope' },
      storedPlaneDoc({ mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@builtin_plane_top' }),
    )
    expect(error.message).toContain('plane2 "@nope"')
  })

  it('ignores a stray plane2 setter value on a stored mode that does not read it', () => {
    expect(validateMutation(
      { type: 'set_plane_definition_field', featureId: 'plS', field: 'plane2', value: '@nope' },
      { doc: storedPlaneDoc({ mode: 'offset', plane: '@builtin_plane_front', offset: 5 }) },
    )).toMatchObject({ ok: true })
  })
})

// Review B1: a null-clear note may only sit on a row whose applier really
// deletes the key. Every feature setter ends at setFeatureField's delete
// branch (probed here through the hole setter); the plane definition applier
// has no such branch and writes the value verbatim, which is exactly why the
// boundary refuses null for it. The scan keeps a future verbatim row from
// claiming a clear its applier cannot perform.
describe('review B1 guard: a null-clear note needs a deleting applier', () => {
  // Deliberate bypass of the boundary: the wire refuses this null, and the
  // probe shows what the applier would persist if one ever reached it.
  it('stores a plane definition null verbatim, which is why the note refuses it', () => {
    const doc: PartDoc = {
      version: 1,
      kind: 'part',
      features: [{ id: 'p1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 5 } }],
    }
    applySetPlaneDefinitionField(doc, 'p1', 'offset', null as unknown as string)
    const definition = (doc.features?.[0] as { definition?: Record<string, unknown> }).definition ?? {}
    expect('offset' in definition).toBe(true)
    expect(definition.offset).toBeNull()
  })

  it('deletes the key on null for a feature setter, the clear its note promises', () => {
    const doc: PartDoc = {
      version: 1,
      kind: 'part',
      features: [{ id: 'ho1', kind: 'hole', hole: { sketch: '@sk1', diameter: 2, depth_mode: 'blind', depth: 4 } }],
    }
    applySetHoleField(doc, 'ho1', 'depth', null)
    const hole = (doc.features?.[0] as { hole?: Record<string, unknown> }).hole ?? {}
    expect('depth' in hole).toBe(false)
  })

  // set_plane_definition_field is the only value row whose applier stores
  // verbatim (all other setter appliers delegate to setFeatureField); a new
  // verbatim row must join this list and pass the scan.
  it('promises no null clear on a row whose applier stores the value verbatim', () => {
    for (const type of ['set_plane_definition_field'] as const) {
      const row = mutationInfoOf(type)
      const notes = [row.note ?? '', ...Object.values(row.fields).map(info => info.note ?? '')].join(' ')
      expect(notes).not.toMatch(/null[^.]{0,40}clear/i)
      expect(row.fields.value.note ?? '').toContain('A null value is refused')
    }
  })
})

describe('birdhouse F2: apply_offset source ids', () => {
  it('refuses a source id that names no entity in the target sketch, without printing it', () => {
    const error = refusal({
      type: 'apply_offset', featureId: 'sk1', sourceIds: ['l1', 'ghost'], distance: 2,
    }, sketchDoc())
    expect(error.code).toBe('unknown-target')
    expect(error.message).toContain('the second source names no entity in sketch 1')
    expect(error.message).not.toContain('ghost')
  })

  it('refuses an unknown sketch feature and accepts the real ids', () => {
    const missing = refusal({
      type: 'apply_offset', featureId: 'nope', sourceIds: ['l1'], distance: 2,
    }, sketchDoc())
    expect(missing.code).toBe('unknown-target')
    expect(missing.message).toContain('names no sketch feature in this document')
    expect(missing.message).not.toContain('nope')

    expect(validateMutation({
      type: 'apply_offset', featureId: 'sk1', sourceIds: ['l1'], distance: 2,
    }, { doc: sketchDoc() })).toMatchObject({ ok: true })
  })

  it('reports the ghost id as a step failure and still offsets a real id', async () => {
    const ghost = await runHeadless({
      doc: sketchDoc(),
      steps: [{ mutation: { type: 'apply_offset', featureId: 'sk1', sourceIds: ['ghost'], distance: 2 } }],
    })
    expect(ghost.outcome.steps[0]).toMatchObject({ ok: false, error: { code: 'unknown-target' } })
    if (ghost.outcome.steps[0].error) {
      expect(ghost.outcome.steps[0].error.message).not.toContain('ghost')
    }

    const real = await runHeadless({
      doc: sketchDoc(),
      steps: [{ mutation: { type: 'apply_offset', featureId: 'sk1', sourceIds: ['l1'], distance: 2 } }],
    })
    expect(real.outcome.steps[0]).toMatchObject({ ok: true })
    // One clone entity plus the parallel constraint that ties it to the source.
    expect(real.outcome.steps[0].createdIds).toHaveLength(2)
  })
})

describe('hole styles: the new fields cross the same boundary', () => {
  it('accepts the style and its dimensions through the setter', () => {
    for (const [field, value] of [
      ['style', 'counterbore'], ['style', 'countersink'],
      ['cb_diameter', 8], ['cb_depth', 3], ['cs_angle', 82],
    ] as const) {
      expect(validateMutation({ type: 'set_hole_field', featureId: 'ho1', field, value }), field)
        .toMatchObject({ ok: true })
    }
  })

  it('refuses an unknown style through the setter', () => {
    expect(refusal({ type: 'set_hole_field', featureId: 'ho1', field: 'style', value: 'spotface' }).message)
      .toContain('simple')
  })

  it('accepts a fully configured hole in one add_hole payload', () => {
    expect(validateMutation({
      type: 'add_hole', featureId: 'ho1', label: 'Bolt hole', sketch: '@sk1', diameter: 4,
      depth_mode: 'through_all', depth: 10, direction: 'normal', target: '@body_ex1',
      style: 'counterbore', cb_diameter: 8, cb_depth: 3,
    })).toMatchObject({ ok: true })
  })

  it('refuses a bad style in the add_hole payload', () => {
    const error = refusal({ type: 'add_hole', featureId: 'ho1', style: 'spotface' })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('simple')
  })

  it('accepts the drill-point tip and an angle expression, refuses an unknown tip', () => {
    for (const [field, value] of [['tip', 'drill_point'], ['tip', 'flat'], ['tip_angle', 135], ['tip_angle', '2*59']] as const) {
      expect(validateMutation({ type: 'set_hole_field', featureId: 'ho1', field, value }), field)
        .toMatchObject({ ok: true })
    }
    expect(refusal({ type: 'set_hole_field', featureId: 'ho1', field: 'tip', value: 'ball' }).message)
      .toContain('drill_point')
    expect(refusal({ type: 'add_hole', featureId: 'ho1', tip: 'ball' }).code).toBe('invalid-mutation')
  })

  it('accepts a tapped thread_depth as a number, an expression or a null clear', () => {
    for (const value of [15, 'depth * 0.75', null]) {
      expect(validateMutation({ type: 'set_hole_field', featureId: 'ho1', field: 'thread_depth', value }), String(value))
        .toMatchObject({ ok: true })
    }
    expect(validateMutation({ type: 'add_hole', featureId: 'ho1', thread_depth: 15 })).toMatchObject({ ok: true })
    expect(refusal({ type: 'set_hole_field', featureId: 'ho1', field: 'thread_depth', value: '' }).code)
      .toBe('invalid-mutation')
  })
})

describe('finding: add_extrude carries the up-to termination inline', () => {
  it('accepts termination up_to with a plane ref', () => {
    expect(validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to: '@pl1',
    })).toMatchObject({ ok: true })
  })

  it('accepts termination up_to with a face query or a body-face ref', () => {
    for (const upTo of ['?15,4,9;@u|flatface', '@body_ex1/face/2']) {
      expect(validateMutation({
        type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10,
        termination: 'up_to', up_to: upTo,
      }), upTo).toMatchObject({ ok: true })
    }
  })

  it('refuses a $ local ref and an unknown termination with the accepted spellings', () => {
    expect(refusal({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to: '$sk1',
    }).message).toContain('"$"')
    expect(refusal({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, termination: 'touch',
    }).message).toContain('blind')
  })

  it('treats a null termination and an empty or null up_to as the setter clear', () => {
    expect(validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10,
      termination: null, up_to: null,
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10,
      termination: null, up_to: '',
    })).toMatchObject({ ok: true })
    // Both paths clear up_to with the empty string; the applier deletes the key.
    expect(validateMutation({
      type: 'set_extrude_field', featureId: 'ex1', field: 'up_to', value: '',
    })).toMatchObject({ ok: true })
    // The setter refuses an empty enum value, so the inline add does too.
    expect(refusal({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, termination: '',
    }).message).toContain('blind')
    expect(refusal({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: '',
    }).message).toContain('blind')
    // The other inline fields still hold their schema values, so a blank
    // direction is refused rather than silently clearing to the default.
    expect(refusal({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, direction: '',
    }).message).toContain('normal')
  })
})

describe('through_all is a cut termination at the drive boundary', () => {
  it('accepts through_all with operation cut and no distance', () => {
    expect(validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1',
      operation: 'cut', termination: 'through_all',
    })).toMatchObject({ ok: true })
  })

  it('still requires a distance for every other termination', () => {
    for (const raw of [
      { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', operation: 'new' },
      { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', operation: 'new', termination: 'blind' },
      { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', operation: 'new', termination: 'up_to' },
    ]) {
      const error = refusal(raw)
      expect(error.code).toBe('invalid-mutation')
      expect(error.message).toContain('distance')
      expect(error.message).toContain('through_all')
    }
  })

  it('accepts a distance setter write so the applier can drop it under through_all', () => {
    expect(validateMutation({
      type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: 0,
    })).toMatchObject({ ok: true })
  })

  it('refuses add, new and an absent operation (which reads as add) by name', () => {
    for (const operation of ['add', 'new', undefined]) {
      const raw = {
        type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 1,
        termination: 'through_all', ...(operation === undefined ? {} : { operation }),
      }
      const error = refusal(raw)
      expect(error.code).toBe('invalid-mutation')
      expect(error.message).toContain('through_all')
      expect(error.message).toContain('cut')
      expect(error.message).toContain(`"${operation ?? 'add'}"`)
    }
  })

  it('leaves the setter free so it can preselect cut in the reducer', () => {
    // A set_extrude_field switch must reach the reducer: it preselects cut and
    // flips the side instead of the boundary refusing a legal field value.
    expect(validateMutation({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'through_all',
    })).toMatchObject({ ok: true })
  })
})

describe('add_three_point_arc values', () => {
  it('refuses a start that is not a point, naming the field', () => {
    const error = refusal({
      type: 'add_three_point_arc', featureId: 'sk1', start: [0], through: [1, 1], end: [2, 0],
    }, sketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('start')
    expect(error.message).toContain('2 finite numbers')
  })

  it('refuses a missing through, naming the field', () => {
    const error = refusal({
      type: 'add_three_point_arc', featureId: 'sk1', start: [0, 0], end: [2, 0],
    }, sketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('through')
  })

  it('refuses a non-string ref, naming the field', () => {
    const error = refusal({
      type: 'add_three_point_arc', featureId: 'sk1', start: [0, 0], through: [1, 1], end: [2, 0], startRef: 7,
    }, sketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('startRef')
    expect(error.message).toContain('string')
  })

  it('refuses an authored entityId the sketch already holds', () => {
    const error = refusal({
      type: 'add_three_point_arc', featureId: 'sk1', start: [0, 0], through: [1, 1], end: [2, 0], entityId: 'l1',
    }, sketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('the entity id already exists in sketch 1')
    expect(error.message).toContain('already exists')
  })

  it('accepts a proper arc with and without refs', () => {
    expect(validateMutation({
      type: 'add_three_point_arc', featureId: 'sk1', start: [2, 0], through: [1, 1], end: [0, 0],
      startRef: 'vertex:sk1:l1:end', endRef: 'vertex:sk1:l1:start', entityId: 'a1',
    }, { doc: sketchDoc() })).toMatchObject({ ok: true })
  })
})

describe('the compound sketch adds take an authored id block', () => {
  it('accepts a block of the right length with ids the sketch does not hold', () => {
    expect(validateMutation({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 6],
      entityIds: ['b', 'r', 't', 'l'],
    }, { doc: sketchDoc() })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_center_rect', featureId: 'sk1', center: [0, 0], corner: [1, 1],
      entityIds: ['b', 'r', 't', 'l', 'c'],
    }, { doc: sketchDoc() })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_ngon', featureId: 'sk1', center: [0, 0], corner: [1, 1], sides: 6,
      entityIds: ['a', 'b', 'c', 'd', 'e', 'f', 'circ'],
    }, { doc: sketchDoc() })).toMatchObject({ ok: true })
  })

  it('refuses a wrong length by field name, with the expected block', () => {
    for (const [raw, expected] of [
      [{ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [1, 1], entityIds: ['a', 'b'] }, 'exactly 4'],
      [{ type: 'add_center_rect', featureId: 'sk1', center: [0, 0], corner: [1, 1], entityIds: ['a'] }, 'exactly 5'],
      [{ type: 'add_ngon', featureId: 'sk1', center: [0, 0], corner: [1, 1], sides: 5, entityIds: ['a'] }, 'exactly 6'],
    ] as const) {
      const error = refusal(raw, sketchDoc())
      expect(error.message).toContain('entityIds')
      expect(error.message).toContain(expected)
    }
  })

  it('refuses an id the sketch already holds and a repeated id', () => {
    const taken = refusal({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [1, 1], entityIds: ['l1', 'r', 't', 'l'],
    }, sketchDoc())
    expect(taken.message).toContain('entityIds')
    expect(taken.message).toContain('an entity id that already exists')
    expect(taken.message).not.toContain('"l1"')

    const repeated = refusal({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [1, 1], entityIds: ['a', 'a', 't', 'l'],
    }, sketchDoc())
    expect(repeated.message).toContain('entityIds')
    expect(repeated.message).toContain('repeats')
  })

  it('refuses an id a ref cannot address and one that names a constraint', () => {
    const unsafe = refusal({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [1, 1], entityIds: ['a/b', 'r', 't', 'l'],
    }, sketchDoc())
    expect(unsafe.message).toContain('ref-safe')

    const withConstraint = sketchDoc()
    const sketch = withConstraint.features![0] as { constraints?: unknown[] }
    sketch.constraints = [{ id: 'c9', kind: 'horizontal', target: '$l1' }]
    const clash = refusal({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [1, 1], entityIds: ['c9', 'r', 't', 'l'],
    }, withConstraint)
    expect(clash.message).toContain('entityIds')
    expect(clash.message).toContain('a constraint id that already exists')
  })
})

describe('the positive twin of a seeded script still validates', () => {
  it('accepts a normal box script step by step', async () => {
    const steps: Array<{ mutation: Mutation }> = [
      { mutation: { type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_top' } },
      { mutation: { type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [40, 30] } },
      { mutation: { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, operation: 'new' } },
      { mutation: { type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: 12 } },
    ]
    const result = await runHeadless({ doc: seededDoc(), steps })
    expect(result.outcome.steps.map(step => step.ok)).toEqual([true, true, true, true])
  })
})

describe('import_dxf takes exactly one of content or file', () => {
  const TEXT = '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDSEC\n0\nEOF\n'

  function check(raw: Record<string, unknown>, fileIds?: ReadonlySet<string>) {
    return validateMutation(raw, {
      doc: sketchDoc(),
      ...(fileIds === undefined ? {} : { fileIds }),
    })
  }

  it('accepts inline content and keeps it as the field', () => {
    const raw = { type: 'import_dxf', featureId: 'sk1', content: TEXT }
    expect(check(raw)).toEqual({ ok: true, mutation: raw })
  })

  it('accepts a file id the run supplied, untouched for the runner to resolve', () => {
    const raw = { type: 'import_dxf', featureId: 'sk1', file: 'rack' }
    expect(check(raw, new Set(['rack']))).toEqual({ ok: true, mutation: raw })
  })

  it('refuses both spellings by name', () => {
    const error = refusal({ type: 'import_dxf', featureId: 'sk1', content: TEXT, file: 'rack' })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('exactly one of content or file')
  })

  it('refuses neither spelling, naming both and the run files map', () => {
    const error = refusal({ type: 'import_dxf', featureId: 'sk1' })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('content')
    expect(error.message).toContain('file')
    expect(error.message).toContain("files map")
  })

  it('refuses a file id the call did not supply, listing the available ones', () => {
    const error = refusal({ type: 'import_dxf', featureId: 'sk1', file: 'rack' }, sketchDoc())
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain("run's files map")
    expect(error.message).toContain('files argument')
    const unknown = validateMutation(
      { type: 'import_dxf', featureId: 'sk1', file: 'rack' },
      { doc: sketchDoc(), fileIds: new Set(['other']) },
    )
    expect(unknown).toMatchObject({ ok: false, error: { code: 'unknown-target' } })
    if (unknown.ok) return
    expect(unknown.error.message).toContain('"rack"')
    expect(unknown.error.message).toContain('available: other')
  })

  it('refuses an empty file id and keeps the empty content refusal', () => {
    expect(refusal({ type: 'import_dxf', featureId: 'sk1', file: '' }, sketchDoc(), new Set(['rack'])).message)
      .toContain('non-empty files id')
    expect(refusal({ type: 'import_dxf', featureId: 'sk1', content: '' }).message)
      .toContain('content must be the DXF file text')
  })

  it('refuses an inline file the parser does not support', () => {
    const bad = '0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nBLOCK\n0\nENDSEC\n0\nEOF\n'
    expect(refusal({ type: 'import_dxf', featureId: 'sk1', content: bad }).message).toContain('INSERT')
  })
})

describe('import_dxf layer filter values', () => {
  const TEXT = '0\nSECTION\n2\nENTITIES\n'
    + '0\nLINE\n8\nprofile\n10\n0\n20\n0\n11\n5\n21\n0\n'
    + '0\nLINE\n8\nholes\n10\n0\n20\n5\n11\n5\n21\n5\n'
    + '0\nDIMENSION\n8\ndim\n10\n0\n20\n0\n'
    + '0\nENDSEC\n0\nEOF\n'

  it('refuses an empty list and a non-name entry as invalid params', () => {
    for (const layers of [[], 'body', [1], ['body', '']]) {
      const error = refusal({ type: 'import_dxf', featureId: 'sk1', content: TEXT, layers })
      expect(error.code, JSON.stringify(layers)).toBe('invalid-mutation')
      expect(error.message, JSON.stringify(layers)).toContain('layers')
    }
  })

  it('refuses an unknown layer with the file layer list, before the session', async () => {
    const error = refusal({ type: 'import_dxf', featureId: 'sk1', content: TEXT, layers: ['fan'] })
    expect(error.message).toContain('no layer "fan"')
    expect(error.message).toContain('profile (1), holes (1), dim (1)')

    // The same refusal through the real run loop: one refused step, the
    // document untouched, and the started sketch still there.
    const result = await runHeadless({
      doc: sketchDoc(),
      steps: [{ mutation: { type: 'import_dxf', featureId: 'sk1', content: TEXT, layers: ['fan'] } }],
    })
    expect(result.outcome.steps).toHaveLength(1)
    expect(result.outcome.steps[0].ok).toBe(false)
    expect(result.outcome.steps[0].error?.message).toContain('no layer "fan"')
    expect(featureById(result.doc as PartDoc, 'sk1', 'sketch').entities).toHaveLength(1)
  })

  it('admits a filtered import and keeps the list as the field', () => {
    const raw = { type: 'import_dxf', featureId: 'sk1', content: TEXT, layers: [' PROFILE '] }
    expect(validateMutation(raw, { doc: sketchDoc() })).toEqual({ ok: true, mutation: raw })
  })
})

describe('extrude taper refusals', () => {
  function extrudeDoc(extrude: Record<string, unknown>): PartDoc {
    return seedBuiltins({
      version: 1, kind: 'part',
      features: [{
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: '@sk1', distance: 10, ...extrude },
      }],
    })
  }

  it('refuses a taper magnitude of 90 degrees or more', () => {
    for (const taper of [90, -90, 95]) {
      const error = refusal({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, taper })
      expect(error.message, String(taper)).toContain('|taper| < 90')
    }
  })

  it('refuses a taper with direction symmetric on the add', () => {
    const error = refusal({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5,
      taper: 10, direction: 'symmetric',
    })
    expect(error.message).toContain('taper')
    expect(error.message).toContain('direction symmetric')
  })

  it('refuses a taper with up_to and through_all on the add', () => {
    for (const termination of ['up_to', 'through_all']) {
      const error = refusal({
        type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5,
        taper: 10, termination,
      })
      expect(error.message, termination).toContain('taper')
      expect(error.message, termination).toContain(termination)
    }
  })

  it('refuses setting a taper on a symmetric, up_to or through_all extrude', () => {
    const symmetric = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'taper', value: 10 },
      extrudeDoc({ direction: 'symmetric' }),
    )
    expect(symmetric.message).toContain('direction is symmetric')
    for (const termination of ['up_to', 'through_all']) {
      const error = refusal(
        { type: 'set_extrude_field', featureId: 'ex1', field: 'taper', value: 10 },
        extrudeDoc({ termination }),
      )
      expect(error.message, termination).toContain(termination)
      expect(error.message, termination).toContain('blind')
    }
  })

  it('refuses switching direction or termination under an authored taper', () => {
    const direction = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'direction', value: 'symmetric' },
      extrudeDoc({ taper: 15 }),
    )
    expect(direction.message).toContain('symmetric')
    expect(direction.message).toContain('taper')
    for (const termination of ['up_to', 'through_all']) {
      const error = refusal(
        { type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: termination },
        extrudeDoc({ taper: 15 }),
      )
      expect(error.message, termination).toContain('taper')
      expect(error.message, termination).toContain(termination)
    }
  })

  it('accepts a taper on a blind normal extrude and clears it', () => {
    expect(validateMutation(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'taper', value: 15 },
      { doc: extrudeDoc({}) },
    )).toMatchObject({ ok: true })
    expect(validateMutation(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'taper', value: null },
      { doc: extrudeDoc({ taper: 15 }) },
    )).toMatchObject({ ok: true })
  })

  it('round-trips the setter and the inline add through the drive', async () => {
    const setter = await runHeadless({
      doc: extrudeDoc({}),
      steps: [{ mutation: { type: 'set_extrude_field', featureId: 'ex1', field: 'taper', value: 15 } }],
    })
    const edited = setter.doc?.features?.find(feature => feature.id === 'ex1')
    if (edited?.kind !== 'extrude') throw new Error('the setter step stored no extrude')
    expect(edited.extrude.taper).toBe(15)

    const added = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [{
        mutation: {
          type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10, taper: 15,
        },
      }],
    })
    const inline = added.doc?.features?.find(feature => feature.id === 'ex2')
    if (inline?.kind !== 'extrude') throw new Error('the add step stored no extrude')
    expect(inline.extrude.taper).toBe(15)
  })
})

describe('extrude twist refusals', () => {
  function extrudeDoc(extrude: Record<string, unknown>): PartDoc {
    return seedBuiltins({
      version: 1, kind: 'part',
      features: [{
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: '@sk1', distance: 10, ...extrude },
      }],
    })
  }

  it('refuses a twist beyond the section cap', () => {
    for (const twist of [7201, -7201, 100000]) {
      const error = refusal({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, twist })
      expect(error.message, String(twist)).toContain('+/-7200')
    }
    // The cap itself is allowed: 720 sections of 10 degrees.
    expect(validateMutation(
      { type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, twist: 7200 },
      { doc: sketchDoc() },
    )).toMatchObject({ ok: true })
  })

  it('refuses a twist with direction symmetric on the add', () => {
    const error = refusal({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5,
      twist: 90, direction: 'symmetric',
    })
    expect(error.message).toContain('twist')
    expect(error.message).toContain('direction symmetric')
  })

  it('refuses a twist with up_to, up_to_next, through_all or a taper on the add', () => {
    for (const termination of ['up_to', 'up_to_next', 'through_all']) {
      const error = refusal({
        type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5,
        twist: 90, termination,
      })
      expect(error.message, termination).toContain('twist')
      expect(error.message, termination).toContain(termination)
    }
    const paired = refusal({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5,
      twist: 90, taper: 10,
    })
    expect(paired.message).toContain('twist with taper is not supported')
  })

  it('refuses setting a twist on a symmetric, up_to, up_to_next or through_all extrude', () => {
    const symmetric = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: 90 },
      extrudeDoc({ direction: 'symmetric' }),
    )
    expect(symmetric.message).toContain('direction is symmetric')
    for (const termination of ['up_to', 'up_to_next', 'through_all']) {
      const error = refusal(
        { type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: 90 },
        extrudeDoc({ termination }),
      )
      expect(error.message, termination).toContain(termination)
      expect(error.message, termination).toContain('blind')
    }
  })

  it('refuses the twist and taper pair in either setter', () => {
    const twistOnTaper = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: 90 },
      extrudeDoc({ taper: 10 }),
    )
    expect(twistOnTaper.message).toContain('twist with taper is not supported')
    const taperOnTwist = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'taper', value: 10 },
      extrudeDoc({ twist: 90 }),
    )
    expect(taperOnTwist.message).toContain('taper with twist is not supported')
  })

  it('refuses switching direction or termination under an authored twist', () => {
    const direction = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'direction', value: 'symmetric' },
      extrudeDoc({ twist: 90 }),
    )
    expect(direction.message).toContain('symmetric')
    expect(direction.message).toContain('twist')
    for (const termination of ['up_to', 'up_to_next', 'through_all']) {
      const error = refusal(
        { type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: termination },
        extrudeDoc({ twist: 90 }),
      )
      expect(error.message, termination).toContain('twist')
      expect(error.message, termination).toContain(termination)
    }
  })

  it('accepts a twist on a blind normal extrude, an expression, and clears it', () => {
    expect(validateMutation(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: 90 },
      { doc: extrudeDoc({}) },
    )).toMatchObject({ ok: true })
    expect(validateMutation(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: 'ang' },
      { doc: extrudeDoc({}) },
    )).toMatchObject({ ok: true })
    expect(validateMutation(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: null },
      { doc: extrudeDoc({ twist: 90 }) },
    )).toMatchObject({ ok: true })
  })

  it('round-trips the setter and the inline add through the drive', async () => {
    const setter = await runHeadless({
      doc: extrudeDoc({}),
      steps: [{ mutation: { type: 'set_extrude_field', featureId: 'ex1', field: 'twist', value: 90 } }],
    })
    const edited = setter.doc?.features?.find(feature => feature.id === 'ex1')
    if (edited?.kind !== 'extrude') throw new Error('the setter step stored no extrude')
    expect(edited.extrude.twist).toBe(90)

    const added = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [{
        mutation: {
          type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 40, twist: 90,
        },
      }],
    })
    const inline = added.doc?.features?.find(feature => feature.id === 'ex2')
    if (inline?.kind !== 'extrude') throw new Error('the add step stored no extrude')
    expect(inline.extrude.twist).toBe(90)
  })
})

describe('extrude up_to_next and the surface emboss', () => {
  function extrudeDoc(extrude: Record<string, unknown>): PartDoc {
    return seedBuiltins({
      version: 1, kind: 'part',
      features: [{
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: '@sk1', distance: 10, ...extrude },
      }],
    })
  }

  it('accepts up_to_next with or without an up_to that it ignores', () => {
    for (const upTo of [undefined, '@builtin_plane_top']) {
      expect(validateMutation({
        type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
        termination: 'up_to_next', ...(upTo === undefined ? {} : { up_to: upTo }),
      })).toMatchObject({ ok: true })
    }
  })

  it('accepts a numeric or expression up_to_offset and refuses a non-finite one', () => {
    expect(validateMutation({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to_offset: 'wall/2',
    })).toMatchObject({ ok: true })
    const error = refusal({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to_offset: Number.POSITIVE_INFINITY,
    })
    expect(error.message).toContain('up_to_offset')
  })

  it('refuses surface mode without a non-zero offset, a face mode or one-sided work', () => {
    const zero = refusal({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to_start: 'surface', up_to_offset: 0,
    })
    expect(zero.message).toContain('up_to_start')
    expect(zero.message).toContain('up_to_offset')

    const blind = refusal({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      termination: 'blind', up_to_start: 'surface', up_to_offset: 0.5,
    })
    expect(blind.message).toContain('up_to_start')
    expect(blind.message).toContain('termination')

    const symmetric = refusal({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to_start: 'surface', up_to_offset: 0.5, direction: 'symmetric',
    })
    expect(symmetric.message).toContain('up_to_start')
    expect(symmetric.message).toContain('direction')

    const tapered = refusal({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to_start: 'surface', up_to_offset: 0.5, taper: 10,
    })
    expect(tapered.message).toContain('taper')

    const datum = refusal({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      termination: 'up_to', up_to_start: 'surface', up_to_offset: 0.5,
      up_to: '@builtin_plane_top',
    })
    expect(datum.message).toContain('up_to_start')
    expect(datum.message).toContain('datum plane')
  })

  it('refuses a taper with up_to_next on the add and on a termination switch', () => {
    const added = refusal({
      type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 10,
      taper: 10, termination: 'up_to_next',
    })
    expect(added.message).toContain('up_to_next')
    const switched = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'up_to_next' },
      extrudeDoc({ taper: 15 }),
    )
    expect(switched.message).toContain('up_to_next')
    const authored = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'taper', value: 10 },
      extrudeDoc({ termination: 'up_to_next' }),
    )
    expect(authored.message).toContain('up_to_next')
  })

  it('holds the surface toggle to the stored offset, direction and taper', () => {
    const ok = validateMutation(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'up_to_start', value: 'surface' },
      { doc: extrudeDoc({ termination: 'up_to', up_to: '@pl1', up_to_offset: 0.5 }) },
    )
    expect(ok).toMatchObject({ ok: true })

    const noOffset = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'up_to_start', value: 'surface' },
      extrudeDoc({ termination: 'up_to', up_to: '@pl1' }),
    )
    expect(noOffset.message).toContain('up_to_offset')

    const zeroOffset = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'up_to_offset', value: 0 },
      extrudeDoc({ termination: 'up_to', up_to: '@pl1', up_to_start: 'surface', up_to_offset: 0.5 }),
    )
    expect(zeroOffset.message).toContain('up_to_start')

    const symmetric = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'direction', value: 'symmetric' },
      extrudeDoc({ termination: 'up_to', up_to: '@pl1', up_to_start: 'surface', up_to_offset: 0.5 }),
    )
    expect(symmetric.message).toContain('up_to_start')

    const datum = refusal(
      { type: 'set_extrude_field', featureId: 'ex1', field: 'up_to', value: '@builtin_plane_top' },
      extrudeDoc({ termination: 'up_to', up_to: '@pl1', up_to_start: 'surface', up_to_offset: 0.5 }),
    )
    expect(datum.message).toContain('up_to_start')
    expect(datum.message).toContain('datum plane')
  })

  it('round-trips up_to_next and the surface fields through the drive', async () => {
    const added = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [{
        mutation: {
          type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk1', distance: 1,
          termination: 'up_to_next', up_to_offset: 0.5, up_to_start: 'surface',
        },
      }],
    })
    const feature = added.doc?.features?.find(f => f.id === 'ex2')
    if (feature?.kind !== 'extrude') throw new Error('the add step stored no extrude')
    expect(feature.extrude.termination).toBe('up_to_next')
    expect(feature.extrude.up_to_offset).toBe(0.5)
    expect(feature.extrude.up_to_start).toBe('surface')

    const cleared = await runHeadless({
      doc: added.doc!,
      steps: [{ mutation: { type: 'set_extrude_field', featureId: 'ex2', field: 'up_to_start', value: null } }],
    })
    const edited = cleared.doc?.features?.find(f => f.id === 'ex2')
    if (edited?.kind !== 'extrude') throw new Error('the setter step stored no extrude')
    expect(edited.extrude.up_to_start).toBeUndefined()
  })
})

// The size floor: a curve inside TOL_TOPOLOGY_MERGE has no separable endpoints,
// so it can bound no region and the OCC writer refuses the ellipse forms by
// name. The step is refused here, before it can store a row the solve then has
// to drop. The same predicate runs in the appliers.
describe('a degenerate entity value is refused by name', () => {
  const rows: Array<{
    name: string
    kind: string
    params: number[]
    needles: string[]
  }> = [
    { name: 'zero-radius circle', kind: 'circle', params: [0, 0, 0], needles: ['circle', 'radius', 'TOL_TOPOLOGY_MERGE'] },
    { name: 'zero-radius arc', kind: 'arc', params: [0, 0, 0, 0, 90], needles: ['arc', 'radius', 'TOL_TOPOLOGY_MERGE'] },
    { name: 'ellipse with b = 0', kind: 'ellipse', params: [0, 0, 2, 0, 0], needles: ['ellipse', 'b (minor)', 'TOL_TOPOLOGY_MERGE'] },
    { name: 'ellipse with a < b', kind: 'ellipse', params: [0, 0, 1, 3, 0], needles: ['a (major)', 'b (minor)', '[cx, cy, b, a, theta + 90]'] },
    { name: 'ellipse with a < 0', kind: 'ellipse', params: [0, 0, -2, 1, 0], needles: ['ellipse', 'a (major)', 'TOL_TOPOLOGY_MERGE'] },
    { name: 'zero-length line', kind: 'line', params: [1, 1, 1, 1], needles: ['line', 'length', 'TOL_TOPOLOGY_MERGE'] },
    { name: 'coincident cubic spline', kind: 'spline', params: [2, 3, 2, 3, 2, 3, 2, 3], needles: ['spline', 'coincident', 'no extent'] },
  ]

  it.each(rows)('refuses a $name', ({ kind, params, needles }) => {
    const error = refusal({ type: 'add_entity', featureId: 'sk1', kind, params })
    expect(error.code).toBe('invalid-mutation')
    expect(error.message).toContain('add_entity')
    for (const needle of needles) expect(error.message, needle).toContain(needle)
  })

  it('accepts a radius above the floor and refuses one below it', () => {
    expect(validateMutation({
      type: 'add_entity', featureId: 'sk1', kind: 'circle', params: [0, 0, 2e-5],
    })).toMatchObject({ ok: true })
    const below = refusal({ type: 'add_entity', featureId: 'sk1', kind: 'circle', params: [0, 0, 5e-6] })
    expect(below.code).toBe('invalid-mutation')
    expect(below.message).toContain('0.000005')
  })

  it('accepts a circle-shaped ellipse, a normal line and a closed cubic', () => {
    expect(validateMutation({
      type: 'add_entity', featureId: 'sk1', kind: 'ellipse', params: [0, 0, 2, 2, 0],
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_entity', featureId: 'sk1', kind: 'line', params: [0, 0, 2e-5, 0],
    })).toMatchObject({ ok: true })
    // Coincident ends with spread controls is a closed loop, not a degenerate
    // curve: only all four controls at one point has no extent.
    expect(validateMutation({
      type: 'add_entity', featureId: 'sk1', kind: 'spline', params: [0, 0, 5, 5, -5, 5, 0, 0],
    })).toMatchObject({ ok: true })
  })
})

describe('resize_circle and the radius/diameter dimension share the size floor', () => {
  function circleDoc(kind: 'radius' | 'diameter' = 'radius'): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [{ id: 'c1', kind: 'circle' }],
        initial: { c1: [0, 0, 5] },
        constraints: [{ id: 'dim', kind, target: '$c1', value: 5 }],
      }],
    })
  }

  it('refuses resize_circle under the floor and accepts the boundary', () => {
    for (const radius of [0, 5e-6]) {
      const error = refusal({ type: 'resize_circle', featureId: 'sk1', entityId: 'c1', radius }, circleDoc())
      expect(error.code, String(radius)).toBe('invalid-mutation')
      expect(error.message, String(radius)).toContain('radius')
      expect(error.message, String(radius)).toContain('TOL_TOPOLOGY_MERGE')
    }
    expect(validateMutation({
      type: 'resize_circle', featureId: 'sk1', entityId: 'c1', radius: 2e-5,
    }, { doc: circleDoc() })).toMatchObject({ ok: true })
  })

  it('refuses a radius and a diameter dimension at zero', () => {
    const radius = refusal({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'dim', value: 0,
    }, circleDoc('radius'))
    expect(radius.code).toBe('invalid-mutation')
    expect(radius.message).toContain('radius')
    expect(radius.message).toContain('TOL_TOPOLOGY_MERGE')

    const diameter = refusal({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'dim', value: 0,
    }, circleDoc('diameter'))
    expect(diameter.code).toBe('invalid-mutation')
    expect(diameter.message).toContain('diameter')
    expect(diameter.message).toContain('TOL_TOPOLOGY_MERGE')
  })

  it('refuses a radius or diameter dimension added at zero, not only a set one', () => {
    const radius = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'radius', targets: ['entity:sk1:c1'], value: 0,
    }, circleDoc())
    expect(radius.code).toBe('invalid-mutation')
    expect(radius.message).toContain('radius')
    expect(radius.message).toContain('TOL_TOPOLOGY_MERGE')
    const diameter = refusal({
      type: 'add_constraint', featureId: 'sk1', kind: 'diameter', targets: ['entity:sk1:c1'], value: 0,
    }, circleDoc())
    expect(diameter.code).toBe('invalid-mutation')
    expect(diameter.message).toContain('diameter')
    expect(diameter.message).toContain('TOL_TOPOLOGY_MERGE')
    expect(validateMutation({
      type: 'add_constraint', featureId: 'sk1', kind: 'radius', targets: ['entity:sk1:c1'], value: 2e-5,
    }, { doc: circleDoc() })).toMatchObject({ ok: true })
  })

  it('accepts a dimension at the floor boundary and leaves other kinds alone', () => {
    expect(validateMutation({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'dim', value: 2e-5,
    }, { doc: circleDoc('radius') })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'dim', value: 4e-5,
    }, { doc: circleDoc('diameter') })).toMatchObject({ ok: true })
    // A zero axis distance is legal; only size dimensions take the floor.
    const axis = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [{ id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }],
        initial: { p1: [0, 0], p2: [5, 0] },
        constraints: [{ id: 'c_dist', kind: 'point_distance_x', a: '$p1', b: '$p2', value: 5 }],
      }],
    })
    expect(validateMutation({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c_dist', value: 0,
    }, { doc: axis })).toMatchObject({ ok: true })
  })
})

describe('add_constraint group values', () => {
  function projectedDoc(): PartDoc {
    return seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'l1', kind: 'line' }, { id: 'p1', kind: 'point' }],
        initial: { l1: [0, 0, 10, 0], p1: [3, 4] },
        constraints: [{ id: 'proj', kind: 'projection', target: '$p1', source: '@edge1' }],
      }],
    })
  }

  it('admits stored $ refs and no value', () => {
    const result = validateMutation(
      { type: 'add_constraint', featureId: 'sk1', kind: 'group', targets: ['$l1', '$p1'] },
      { doc: projectedDoc() },
    )
    // p1 is projected, so the member rule refuses it; the plain line alone is
    // the admitted spelling.
    expect(result.ok).toBe(false)
    const ok = validateMutation(
      { type: 'add_constraint', featureId: 'sk1', kind: 'group', targets: ['$l1'] },
      { doc: projectedDoc() },
    )
    expect(ok.ok).toBe(true)
  })

  it('refuses a value', () => {
    const error = refusal(
      { type: 'add_constraint', featureId: 'sk1', kind: 'group', targets: ['$l1'], value: 5 },
      projectedDoc(),
    )
    expect(error.message).toContain('takes no value')
  })

  it('refuses a projected member and a lone point, and admits point members', () => {
    expect(refusal(
      { type: 'add_constraint', featureId: 'sk1', kind: 'group', targets: ['$l1', '$p1'] },
      projectedDoc(),
    ).message).toContain('delete its projection first')
    expect(refusal(
      { type: 'add_constraint', featureId: 'sk1', kind: 'group', targets: ['$l1', '$p1'] },
      projectedDoc(),
    ).message).not.toContain('l1')
    expect(refusal(
      { type: 'add_constraint', featureId: 'sk1', kind: 'group', targets: ['vertex:sk1:l1:start'] },
      projectedDoc(),
    ).message).toContain('at least two points')
    const ok = validateMutation(
      { type: 'add_constraint', featureId: 'sk1', kind: 'group', targets: ['$l1start', '$l1end'] },
      { doc: projectedDoc() },
    )
    expect(ok.ok).toBe(true)
  })
})
