// The mutation example registry: one (valid doc, real-effect mutation) pair per
// Mutation variant, keyed by type so the compiler refuses a missing one. It is
// seeded from usePartDoc.roundtrip.test.ts's ROUND_TRIPS (78 cases over 76
// types) and adds the eight types that table lacks (move_vertex,
// move_vertex_with_constraint, move_entity, resize_circle, delete_feature,
// set_rollback, edit_session, preview_commit), derived by diffing against
// mutationDispatch.exhaustive.test.ts's ALL_MUTATION_TYPES, plus the helix
// pair (add_helix, set_helix_field). The history
// property and transcript suites iterate this registry instead of a second
// hand-maintained list.
//
// Every example must change the doc when its handler runs, with two declared
// exceptions: label-only carriers (edit_session, preview_commit) write nothing
// and are asserted to be identity no-ops, and set_rollback's doc write comes
// from usePartDoc's rollback mirror reading the editor store, not from the
// no-op applier, so its effect is only observable through the hook.
import type { PartDoc, Mutation } from '@/types/cad'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'

export interface MutationExample {
  // A fresh, valid document the mutation has a real effect on.
  makeDoc: () => PartDoc
  mutation: Mutation
  // A marker-only mutation whose handler writes no doc content: the undo entry
  // (and its label) is the whole effect, so the example asserts the identity
  // no-op instead of a doc change.
  labelOnly?: boolean
}

// ─── Doc builders ───

const emptyDoc = (): PartDoc => makeDoc()

const sketchDoc = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
  initial: { l1: [0, 0, 10, 0], l2: [0, 5, 10, 5] },
  constraints: [{ id: 'c1', kind: 'horizontal', target: '$l1' }],
}))

// A line that stops short of a fixed wall, for the extension.
const extendDoc = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'l1', kind: 'line' }, { id: 'wall', kind: 'line' }],
  initial: { l1: [0, 0, 10, 0], wall: [14, -2, 14, 2] },
  constraints: [],
}))

const drivenDoc = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'l1', kind: 'line' }],
  initial: { l1: [0, 0, 10, 0] },
  constraints: [{ id: 'c1', kind: 'length', target: '$l1', value: 10 }],
}))

const docWithFitSpline = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'sp1', kind: 'fit_spline' }],
  initial: { sp1: [0, 0, 2, 1, 4, 0] },
  constraints: [],
}))

// Two lines meeting at the origin, with the joint the fillet consumes. The
// open chain has no material side, so the corner rounds as convex by default.
const cornerDoc = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
  initial: { l1: [0, 10, 0, 0], l2: [0, 0, 10, 0] },
  constraints: [{ id: 'c_joint', kind: 'coincident', a: '$l1end', b: '$l2start' }],
}))

const circleDoc = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'circ1', kind: 'circle' }, { id: 'ln1', kind: 'line' }],
  initial: { circ1: [5, 5, 3], ln1: [0, 0, 10, 0] },
  constraints: [],
}))

// The extrude carries its own closed profile under an id no earlier example
// claims: the fuzz union merges first-id-wins, so `sk1` there is the open
// two-line sketch and the profile has to be somewhere the merge cannot shadow
// it. `operation: 'new'` starts a body; the omitted default `add` would need an
// existing part to extend.
const extrudeDoc = (): PartDoc => makeDoc(
  makeSketch('exsk1', {
    entities: [{ id: 'excirc1', kind: 'circle' }],
    initial: { excirc1: [5, 5, 3] },
    constraints: [],
  }),
  {
    id: 'ex1', kind: 'extrude', label: 'Ext',
    extrude: { sketch: ['@exsk1'], distance: 10, direction: 'normal', operation: 'new' },
  },
)

const revolveDoc = (): PartDoc => makeDoc({
  id: 'rv1', kind: 'revolve', label: 'Rev',
  revolve: { sketch: ['@sk1'], angle: 360, axis: '@axis' },
})

const wrapDoc = (): PartDoc => makeDoc({
  id: 'wr1', kind: 'wrap', label: 'Wrap',
  wrap: { sketch: ['@sk1'], target: '@body_ex1/face/2', height: 1 },
})

const sweepDoc = (): PartDoc => makeDoc({
  id: 'sw1', kind: 'sweep', label: 'Sweep',
  sweep: { sketch: [], path: [] },
})

const filletDoc = (): PartDoc => makeDoc({
  id: 'f1', kind: 'fillet', label: 'Fillet',
  fillet: { edges: ['?e1', '?e2'], radius: 1 },
})

const chamferDoc = (): PartDoc => makeDoc({
  id: 'ch1', kind: 'chamfer', label: 'Chamfer',
  chamfer: { edges: [], distance: 1, kind: 'distance', angle: 45 },
})

const shellDoc = (): PartDoc => makeDoc({
  id: 'sh1', kind: 'shell', label: 'Shell',
  shell: { faces: [], thickness: 1, direction: 'inward' },
})

const moveFaceDoc = (): PartDoc => makeDoc({
  id: 'mf1', kind: 'move_face', label: 'Move Face',
  move_face: { faces: [], distance: 5 },
})

const booleanDoc = (): PartDoc => makeDoc({
  id: 'b1', kind: 'boolean', label: 'Boolean',
  boolean: { operation: 'union', target: '', tools: ['@t1'] },
})

const patternDoc = (): PartDoc => makeDoc({
  id: 'pt1', kind: 'linear_pattern', label: 'Pattern',
  linear_pattern: {
    subject: 'feature', source_features: ['@ex1'],
    count: 3, pitch: 20, direction: [1, 0, 0],
  },
})

const circularPatternDoc = (): PartDoc => makeDoc({
  id: 'cp1', kind: 'circular_pattern', label: 'Circular Pattern',
  circular_pattern: {
    subject: 'feature', source_features: ['@ex1'], count: 4, axis: '@sk1/axisLine',
  },
})

const curvePatternDoc = (): PartDoc => makeDoc({
  id: 'cv1', kind: 'curve_pattern', label: 'Curve Pattern',
  curve_pattern: {
    subject: 'body', source_body: '@body_ex1', count: 3, path: ['@sk1'],
  },
})

const instancePatternDoc = (): PartDoc => makeDoc({
  id: 'ip1', kind: 'instance_pattern', label: 'Instance Pattern',
  instance_pattern: {
    subject: 'body', source_body: '@body_ex1', operation: 'new',
    targets: ['@sk1'], orientation: 'normal', delete_original: false,
  },
})

const instanceTargetsDoc = (): PartDoc => makeDoc({
  id: 'ip1', kind: 'instance_pattern', label: 'Instance Pattern',
  instance_pattern: {
    subject: 'body', source_body: '@body_ex1', targets: ['?@ex1:flatface'], orientation: 'normal',
  },
})

const holeDoc = (): PartDoc => makeDoc({
  id: 'h1', kind: 'hole', label: 'Hole',
  hole: { sketch: ['@sk1'], diameter: 10, depth_mode: 'blind', depth: 20, direction: 'normal' },
})

const surfaceMarkDoc = (): PartDoc => makeDoc({
  id: 'sm1', kind: 'surface_mark', label: 'Surface mark',
  surface_mark: {
    faces: ['?f1'], full_length: true,
    mark: { type: 'thread', nominal: 6, pitch: 1 },
  },
})

const transformDoc = (): PartDoc => makeDoc({
  id: 't1', kind: 'transform', label: 'Transform',
  transform: { bodies: ['@b1', '@b2'], operation: 'new', translation: [0, 0, 0], rotation_angle: 0, scale: 1 },
})

const mirrorDoc = (): PartDoc => makeDoc({
  id: 'm1', kind: 'mirror', label: 'Mirror',
  mirror: { body: '', plane: '', keep_original: true, merge: true },
})

const featureMirrorDoc = (): PartDoc => makeDoc({
  id: 'm1', kind: 'mirror', label: 'Mirror',
  mirror: { subject: 'feature', source_features: ['@ex1'], plane: '@builtin_plane_top' },
})

const splitDoc = (): PartDoc => makeDoc({
  id: 'sp1', kind: 'split', label: 'Split',
  split: { bodies: ['@b1'], plane: '@builtin_plane_top', keep: 'above' },
})

const variableDoc = (): PartDoc => makeDoc({
  id: 'v1', kind: 'variable', label: 'v1',
  variable: { expression: '0' },
})

const partStyleDoc = (): PartDoc => ({
  ...makeDoc(),
  part_style: { b1: { name: 'part 1', color: '#ff0000' } },
})

const helixDoc = (): PartDoc => makeDoc({
  id: 'hx1', kind: 'helix', label: 'Helix',
  helix: {
    reference: '@ex1/face/0', radius_mode: 'derived', mode: 'pitch_turns',
    pitch: 2, turns: 5, height: 10, helix_angle: 5, offset: 0, start_angle: 0,
    hand: 'right', direction: 'normal',
  },
})

const planeDoc = (): PartDoc => makeDoc({
  id: 'Top', kind: 'plane',
  definition: { mode: 'offset', plane: '@builtin_plane_front' },
})

// A converted plate: the body the start tracks, plus the start row the two
// sheet setters write.
const sheetStartDoc = (): PartDoc => {
  const doc = extrudeDoc()
  doc.features = [
    ...(doc.features ?? []),
    {
      id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
      sheet_metal_start: { fixed_face: '@body_ex1/face/0', k_factor: 0.44 },
    },
  ]
  return doc
}

const sheetEdgeFlangeDoc = (): PartDoc => {
  const doc = sheetStartDoc()
  doc.features = [
    ...(doc.features ?? []),
    {
      id: 'fl1', kind: 'sheet_edge_flange', label: 'Edge flange',
      sheet_edge_flange: {
        edges: ['?e1'], length: 10, length_ref: 'outer', angle: 90,
        direction: 'up',
      },
    },
  ]
  return doc
}

const sheetBendDoc = (): PartDoc => {
  const doc = sheetStartDoc()
  doc.features = [
    ...(doc.features ?? []),
    {
      id: 'sb1', kind: 'sheet_bend', label: 'Bend',
      sheet_bend: {
        line: '@sk1/l1', angle: 90, direction: 'up', fixed_side: 'left', line_position: 'middle',
      },
    },
  ]
  return doc
}

const sheetEndDoc = (): PartDoc => {
  const doc = sheetStartDoc()
  doc.features = [
    ...(doc.features ?? []),
    {
      id: 'end1', kind: 'sheet_metal_end', label: 'End',
      sheet_metal_end: { start: '@sm1', result: 'bent' },
    },
  ]
  return doc
}

const treeDoc = (): PartDoc => makeDoc(
  { id: 'Origin', kind: 'origin' },
  { id: 'Top', kind: 'plane' },
  { id: 'Front', kind: 'plane' },
  { id: 'Right', kind: 'plane' },
  makeSketch('f1', { label: 'first' }),
  makeSketch('f2', { label: 'second' }),
)

const deletePartDoc = (): PartDoc => makeDoc(
  { id: 'ex1', kind: 'extrude', label: 'Ext', extrude: { sketch: [], distance: 1 } },
  { id: 'db1', kind: 'delete_body', label: 'Delete Body', delete_body: { bodies: ['@b1', '@b2'] } },
)

// The remove-by-index handlers need a non-empty list to splice, while the plain
// sweepDoc/chamferDoc start empty; these feed the remove round-trips.
const sweepPopulatedDoc = (): PartDoc => makeDoc({
  id: 'sw1', kind: 'sweep', label: 'Sweep',
  sweep: { sketch: ['@sk1'], path: ['@path1'] },
})

const chamferPopulatedDoc = (): PartDoc => makeDoc({
  id: 'ch1', kind: 'chamfer', label: 'Chamfer',
  chamfer: { edges: ['?e1'], distance: 1, kind: 'distance', angle: 45 },
})

const deriveDoc = (): PartDoc => makeDoc({
  id: 'dv1', kind: 'derive_part', label: 'Derive',
  derive_part: { source: 'part-src' },
})

const deriveTargetDoc = (): PartDoc => makeDoc({
  id: 'dv1', kind: 'derive_part', label: 'Derive',
  derive_part: { source: 'part-src', targets: ['?v1'] },
})

const shellPopulatedDoc = (): PartDoc => makeDoc({
  id: 'sh1', kind: 'shell', label: 'Shell',
  shell: { faces: ['?f1'], thickness: 1, direction: 'inward' },
})

const moveFacePopulatedDoc = (): PartDoc => makeDoc({
  id: 'mf1', kind: 'move_face', label: 'Move Face',
  move_face: { faces: ['?f1'], distance: 5 },
})

const deleteFaceDoc = (): PartDoc => makeDoc({
  id: 'df1', kind: 'delete_face', label: 'Delete Face',
  delete_face: { faces: [] },
})

const deleteFacePopulatedDoc = (): PartDoc => makeDoc({
  id: 'df1', kind: 'delete_face', label: 'Delete Face',
  delete_face: { faces: ['?f1'] },
})

// A projected entity (source-carrying) and a superfluous constraint, the two
// things remove_dangling_content is eligible to clean up.
const danglingDoc = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [
    { id: 'l1', kind: 'line' },
    { id: 'proj1', kind: 'line' },
  ],
  initial: { l1: [0, 0, 10, 0], proj1: [0, 5, 10, 5] },
  constraints: [
    { id: 'proj_proj1', kind: 'projection', target: '$proj1', source: '?edge;x' },
    { id: 'c_super', kind: 'horizontal', target: '$l1' },
  ],
}))

// ─── The registry ───

export const MUTATION_EXAMPLES: Record<Mutation['type'], MutationExample> = {
  // sketch
  move_vertex: {
    makeDoc: sketchDoc,
    mutation: { type: 'move_vertex', featureId: 'sk1', entityId: 'l1', vertexKey: 'start', to: [1, 1], solvedGeometry: { l1: [1, 1, 10, 0], l2: [0.5, 5.5, 10, 5] } },
  },
  move_vertex_with_constraint: {
    makeDoc: sketchDoc,
    mutation: { type: 'move_vertex_with_constraint', featureId: 'sk1', entityId: 'l1', vertexKey: 'start', to: [1, 1], constraintKind: 'coincident', snapEntityRef: 'entity:sk1:l2', solvedGeometry: { l1: [1, 1, 10, 0], l2: [0.5, 5.5, 10, 5] } },
  },
  move_entity: {
    makeDoc: sketchDoc,
    mutation: { type: 'move_entity', featureId: 'sk1', entityId: 'l1', delta: [5, 0], solvedGeometry: { l1: [5, 0, 15, 0], l2: [5, 5, 15, 5] } },
  },
  move_sketch_group: {
    makeDoc: sketchDoc,
    mutation: { type: 'move_sketch_group', featureId: 'sk1', members: [{ entityId: 'l1', vertexKey: 'edge' }, { entityId: 'l2', vertexKey: 'start' }], delta: [5, 0], solvedGeometry: { l1: [5, 0, 15, 0], l2: [5, 5, 15, 5] } },
  },
  resize_circle: {
    makeDoc: circleDoc,
    mutation: { type: 'resize_circle', featureId: 'sk1', entityId: 'circ1', radius: 7.5, solvedGeometry: { circ1: [5, 5, 7.5] } },
  },
  add_constraint: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_constraint', featureId: 'sk1', kind: 'coincident', targets: ['vertex:sk1:l1:end', 'vertex:sk1:l2:start'] },
  },
  set_constraint_value: {
    makeDoc: sketchDoc,
    mutation: { type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c1', value: 5 },
  },
  set_constraint_pos: {
    makeDoc: sketchDoc,
    mutation: { type: 'set_constraint_pos', featureId: 'sk1', constraintId: 'c1', pos: [1, 2] },
  },
  set_constraint_sign: {
    makeDoc: sketchDoc,
    mutation: { type: 'set_constraint_sign', featureId: 'sk1', constraintId: 'c1', sign: -1 },
  },
  set_constraint_driven: {
    makeDoc: drivenDoc,
    mutation: { type: 'set_constraint_driven', featureId: 'sk1', constraintId: 'c1', driven: true },
  },
  set_constraint_name: {
    makeDoc: drivenDoc,
    mutation: { type: 'set_constraint_name', featureId: 'sk1', constraintId: 'c1', name: 'span' },
  },
  delete: {
    makeDoc: sketchDoc,
    mutation: { type: 'delete', targets: ['entity:sk1:l2'] },
  },
  insert_fit_point: {
    makeDoc: () => docWithFitSpline(),
    mutation: { type: 'insert_fit_point', featureId: 'sk1', entityId: 'sp1', index: 1, point: [1, 1] },
  },
  set_fit_spline_handle: {
    makeDoc: () => docWithFitSpline(),
    mutation: { type: 'set_fit_spline_handle', featureId: 'sk1', entityId: 'sp1', end: 'start', handle: [1, 1] },
  },
  add_entity: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_entity', featureId: 'sk1', kind: 'line', params: [1, 1, 2, 2], entityId: 'l3' },
  },
  import_dxf: {
    makeDoc: sketchDoc,
    mutation: {
      type: 'import_dxf',
      featureId: 'sk1',
      content: '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDSEC\n0\nEOF\n',
    },
  },
  add_text: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_text', featureId: 'sk1', text: 'Hi', origin: [0, 0], size: 5 },
  },
  add_entity_with_constraint: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_entity_with_constraint', featureId: 'sk1', kind: 'line', params: [1, 1, 2, 2], vertexKey: 'start', snapVertexId: 'vertex:sk1:l1:end', constraintKind: 'coincident', entityId: 'l3' },
  },
  add_projected_entity: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_projected_entity', featureId: 'sk1', kind: 'line', source: '?edge;line', entityId: 'p1' },
  },
  add_rect: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [5, 5] },
  },
  add_center_rect: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_center_rect', featureId: 'sk1', center: [0, 0], corner: [5, 5] },
  },
  add_ngon: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_ngon', featureId: 'sk1', center: [0, 0], corner: [10, 0], sides: 6 },
  },
  add_three_point_arc: {
    makeDoc: sketchDoc,
    mutation: { type: 'add_three_point_arc', featureId: 'sk1', start: [0, 0], through: [5, 5], end: [10, 0] },
  },
  apply_offset: {
    makeDoc: sketchDoc,
    mutation: { type: 'apply_offset', featureId: 'sk1', sourceIds: ['l1'], distance: 2 },
  },
  mirror_entities: {
    makeDoc: sketchDoc,
    mutation: { type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l2'], line: 'l1' },
  },
  fillet_corners: {
    makeDoc: cornerDoc,
    mutation: {
      type: 'fillet_corners', featureId: 'sk1', radius: 2,
      corners: [{ a: 'l1', aVertex: 'end', b: 'l2', bVertex: 'start' }],
    },
  },
  split_entity: {
    makeDoc: sketchDoc,
    mutation: { type: 'split_entity', featureId: 'sk1', entityId: 'l1', at: [[4, 0]] },
  },
  trim_entity: {
    makeDoc: sketchDoc,
    mutation: { type: 'trim_entity', featureId: 'sk1', entityId: 'l1', from: { at: [4, 0], by: null }, to: null },
  },
  extend_entity: {
    makeDoc: extendDoc,
    mutation: { type: 'extend_entity', featureId: 'sk1', entityId: 'l1', end: 'end', to: [14, 0], by: 'wall' },
  },
  pattern_entities: {
    makeDoc: sketchDoc,
    mutation: { type: 'pattern_entities', featureId: 'sk1', sourceIds: ['l1', 'l2'], mode: 'linear', count: 2, pitch: 20 },
  },
  paste_sketch_entities: {
    makeDoc: sketchDoc,
    mutation: {
      type: 'paste_sketch_entities', featureId: 'sk1',
      clip: {
        oversolved: 1, kind: 'sketch-entities',
        entities: [{ id: 'cl', kind: 'line' }],
        initial: { cl: [0, 0, 5, 0] },
        constraints: [], length_unit: 'mm',
      },
      offset: [0, 20],
    },
  },
  toggle_construction: {
    makeDoc: sketchDoc,
    mutation: { type: 'toggle_construction', targets: ['entity:sk1:l2'] },
  },

  // extrude
  add_extrude: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Ext', sketchQuery: '@sk1', distance: 10, operation: 'new' },
  },
  set_extrude_field: {
    makeDoc: extrudeDoc,
    mutation: { type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: 30 },
  },
  add_extrude_profile: {
    makeDoc: extrudeDoc,
    mutation: { type: 'add_extrude_profile', featureId: 'ex1', sketchQuery: '@sk3' },
  },
  remove_extrude_profile: {
    makeDoc: extrudeDoc,
    mutation: { type: 'remove_extrude_profile', featureId: 'ex1', index: 0 },
  },

  // revolve
  add_revolve: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_revolve', featureId: 'rv1', label: 'Rev', sketchQuery: '@sk1', angle: 180, axis: '@sk1/ax' },
  },
  set_revolve_field: {
    makeDoc: revolveDoc,
    mutation: { type: 'set_revolve_field', featureId: 'rv1', field: 'angle', value: 120 },
  },
  add_revolve_profile: {
    makeDoc: revolveDoc,
    mutation: { type: 'add_revolve_profile', featureId: 'rv1', sketchQuery: '@sk2' },
  },
  remove_revolve_profile: {
    makeDoc: revolveDoc,
    mutation: { type: 'remove_revolve_profile', featureId: 'rv1', index: 0 },
  },

  // wrap
  add_wrap: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_wrap', featureId: 'wr1', label: 'Wrap', sketchQuery: '@sk1', target: '@body_ex1/face/2', height: 0.5 },
  },
  set_wrap_field: {
    makeDoc: wrapDoc,
    mutation: { type: 'set_wrap_field', featureId: 'wr1', field: 'height', value: 2 },
  },

  // sweep
  add_sweep: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_sweep', featureId: 'sw1', label: 'Sweep', sketchQuery: '@sk1', pathQuery: '@path1' },
  },
  set_sweep_field: {
    makeDoc: sweepDoc,
    mutation: { type: 'set_sweep_field', featureId: 'sw1', field: 'sketch', value: '@sk1' },
  },
  add_sweep_profile: {
    makeDoc: sweepPopulatedDoc,
    mutation: { type: 'add_sweep_profile', featureId: 'sw1', sketchQuery: '@sk2' },
  },
  remove_sweep_profile: {
    makeDoc: sweepPopulatedDoc,
    mutation: { type: 'remove_sweep_profile', featureId: 'sw1', index: 0 },
  },
  add_sweep_path: {
    makeDoc: sweepPopulatedDoc,
    mutation: { type: 'add_sweep_path', featureId: 'sw1', pathQuery: '@path2' },
  },
  remove_sweep_path: {
    makeDoc: sweepPopulatedDoc,
    mutation: { type: 'remove_sweep_path', featureId: 'sw1', index: 0 },
  },

  // fillet
  add_fillet: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_fillet', featureId: 'f1', label: 'Fillet' },
  },
  set_fillet_field: {
    makeDoc: filletDoc,
    mutation: { type: 'set_fillet_field', featureId: 'f1', field: 'radius', value: 3 },
  },
  add_fillet_edge: {
    makeDoc: filletDoc,
    mutation: { type: 'add_fillet_edge', featureId: 'f1', edgeQuery: '?e3' },
  },
  remove_fillet_edge: {
    makeDoc: filletDoc,
    mutation: { type: 'remove_fillet_edge', featureId: 'f1', index: 0 },
  },

  // chamfer
  add_chamfer: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_chamfer', featureId: 'ch1', label: 'Chamfer' },
  },
  set_chamfer_field: {
    makeDoc: chamferDoc,
    mutation: { type: 'set_chamfer_field', featureId: 'ch1', field: 'distance', value: 5 },
  },
  add_chamfer_edge: {
    makeDoc: chamferDoc,
    mutation: { type: 'add_chamfer_edge', featureId: 'ch1', edgeQuery: '?e1' },
  },
  remove_chamfer_edge: {
    makeDoc: chamferPopulatedDoc,
    mutation: { type: 'remove_chamfer_edge', featureId: 'ch1', index: 0 },
  },

  // shell
  add_shell: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_shell', featureId: 'sh1', label: 'Shell' },
  },
  set_shell_field: {
    makeDoc: shellDoc,
    mutation: { type: 'set_shell_field', featureId: 'sh1', field: 'thickness', value: 3 },
  },
  add_shell_face: {
    makeDoc: shellDoc,
    mutation: { type: 'add_shell_face', featureId: 'sh1', faceQuery: '?f1' },
  },
  remove_shell_face: {
    makeDoc: shellPopulatedDoc,
    mutation: { type: 'remove_shell_face', featureId: 'sh1', index: 0 },
  },

  // move face
  add_move_face: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_move_face', featureId: 'mf1', label: 'Move Face' },
  },
  set_move_face_field: {
    makeDoc: moveFaceDoc,
    mutation: { type: 'set_move_face_field', featureId: 'mf1', field: 'distance', value: 3 },
  },
  add_move_face_ref: {
    makeDoc: moveFaceDoc,
    mutation: { type: 'add_move_face_ref', featureId: 'mf1', faceQuery: '?f1' },
  },
  remove_move_face_ref: {
    makeDoc: moveFacePopulatedDoc,
    mutation: { type: 'remove_move_face_ref', featureId: 'mf1', index: 0 },
  },
  // delete face
  add_delete_face: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_delete_face', featureId: 'df1', label: 'Delete Face' },
  },
  add_delete_face_ref: {
    makeDoc: deleteFaceDoc,
    mutation: { type: 'add_delete_face_ref', featureId: 'df1', faceQuery: '?f1' },
  },
  remove_delete_face_ref: {
    makeDoc: deleteFacePopulatedDoc,
    mutation: { type: 'remove_delete_face_ref', featureId: 'df1', index: 0 },
  },

  // boolean
  add_boolean: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_boolean', featureId: 'b1', label: 'Boolean' },
  },
  set_boolean_field: {
    makeDoc: booleanDoc,
    mutation: { type: 'set_boolean_field', featureId: 'b1', field: 'operation', value: 'subtract' },
  },
  add_boolean_tool: {
    makeDoc: booleanDoc,
    mutation: { type: 'add_boolean_tool', featureId: 'b1', tool: '@t2' },
  },
  remove_boolean_tool: {
    makeDoc: booleanDoc,
    mutation: { type: 'remove_boolean_tool', featureId: 'b1', tool: '@t1' },
  },

  // pattern
  add_linear_pattern: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_linear_pattern', featureId: 'pt1', label: 'Pattern' },
  },
  set_linear_pattern_field: {
    makeDoc: patternDoc,
    mutation: { type: 'set_linear_pattern_field', featureId: 'pt1', field: 'count', value: 5 },
  },
  add_circular_pattern: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_circular_pattern', featureId: 'cp1', label: 'Circular Pattern' },
  },
  set_circular_pattern_field: {
    makeDoc: circularPatternDoc,
    mutation: { type: 'set_circular_pattern_field', featureId: 'cp1', field: 'angle', value: 180 },
  },
  add_curve_pattern: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_curve_pattern', featureId: 'cv1', label: 'Curve Pattern', pathQuery: '@sk1' },
  },
  set_curve_pattern_field: {
    makeDoc: curvePatternDoc,
    mutation: { type: 'set_curve_pattern_field', featureId: 'cv1', field: 'spacing', value: 'distance' },
  },
  add_curve_pattern_path: {
    makeDoc: curvePatternDoc,
    mutation: { type: 'add_curve_pattern_path', featureId: 'cv1', pathQuery: '@sk2' },
  },
  remove_curve_pattern_path: {
    makeDoc: curvePatternDoc,
    mutation: { type: 'remove_curve_pattern_path', featureId: 'cv1', index: 0 },
  },
  add_instance_pattern: {
    makeDoc: emptyDoc,
    mutation: {
      type: 'add_instance_pattern', featureId: 'ip1', label: 'Instance Pattern',
      operation: 'new', delete_original: true,
    },
  },
  set_instance_pattern_field: {
    makeDoc: instancePatternDoc,
    mutation: { type: 'set_instance_pattern_field', featureId: 'ip1', field: 'delete_original', value: true },
  },
  add_instance_pattern_target: {
    makeDoc: instanceTargetsDoc,
    mutation: { type: 'add_instance_pattern_target', featureId: 'ip1', targetQuery: '?@ex1:cylinderface' },
  },
  remove_instance_pattern_target: {
    makeDoc: instanceTargetsDoc,
    mutation: { type: 'remove_instance_pattern_target', featureId: 'ip1', index: 0 },
  },
  add_derive_part: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_derive_part', featureId: 'dv1', label: 'Derive', source: 'part-src' },
  },
  set_derive_part_field: {
    makeDoc: deriveDoc,
    mutation: { type: 'set_derive_part_field', featureId: 'dv1', field: 'rotation', value: 90 },
  },
  add_derive_part_target: {
    makeDoc: deriveDoc,
    mutation: { type: 'add_derive_part_target', featureId: 'dv1', targetQuery: '?v1' },
  },
  remove_derive_part_target: {
    makeDoc: deriveTargetDoc,
    mutation: { type: 'remove_derive_part_target', featureId: 'dv1', index: 0 },
  },
  set_derive_source: {
    makeDoc: deriveDoc,
    mutation: { type: 'set_derive_source', featureId: 'dv1', source: 'part-next' },
  },
  // The one-release alias: the example still runs, and its reply carries the
  // deprecation note.
  add_pattern: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_pattern', featureId: 'pt1', label: 'Pattern' },
  },
  add_pattern_source: {
    makeDoc: patternDoc,
    mutation: { type: 'add_pattern_source', featureId: 'pt1', sourceFeature: '@ex2' },
  },
  remove_pattern_source: {
    makeDoc: patternDoc,
    mutation: { type: 'remove_pattern_source', featureId: 'pt1', index: 0 },
  },

  // hole
  add_hole: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_hole', featureId: 'h1', label: 'Hole' },
  },
  set_hole_field: {
    makeDoc: holeDoc,
    mutation: { type: 'set_hole_field', featureId: 'h1', field: 'diameter', value: 15 },
  },
  add_hole_location: {
    makeDoc: holeDoc,
    mutation: { type: 'add_hole_location', featureId: 'h1', locationQuery: 'vertex:sk1:l1:start' },
  },
  remove_hole_location: {
    makeDoc: holeDoc,
    mutation: { type: 'remove_hole_location', featureId: 'h1', index: 0 },
  },

  // surface mark
  add_surface_mark: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_surface_mark', featureId: 'sm1', label: 'Surface mark' },
  },
  set_surface_mark_field: {
    makeDoc: surfaceMarkDoc,
    mutation: { type: 'set_surface_mark_field', featureId: 'sm1', field: 'length', value: 5 },
  },
  add_surface_mark_face: {
    makeDoc: surfaceMarkDoc,
    mutation: { type: 'add_surface_mark_face', featureId: 'sm1', faceQuery: '?f2' },
  },
  remove_surface_mark_face: {
    makeDoc: surfaceMarkDoc,
    mutation: { type: 'remove_surface_mark_face', featureId: 'sm1', index: 0 },
  },

  // transform
  add_transform: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_transform', featureId: 't1', label: 'Transform' },
  },
  set_transform_field: {
    makeDoc: transformDoc,
    mutation: { type: 'set_transform_field', featureId: 't1', field: 'scale', value: 2 },
  },
  add_transform_body: {
    makeDoc: transformDoc,
    mutation: { type: 'add_transform_body', featureId: 't1', bodyQuery: '@b3' },
  },
  remove_transform_body: {
    makeDoc: transformDoc,
    mutation: { type: 'remove_transform_body', featureId: 't1', index: 0 },
  },

  // mirror
  add_mirror: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_mirror', featureId: 'm1', label: 'Mirror' },
  },
  set_mirror_field: {
    makeDoc: mirrorDoc,
    mutation: { type: 'set_mirror_field', featureId: 'm1', field: 'plane', value: '@top' },
  },
  add_mirror_source: {
    makeDoc: featureMirrorDoc,
    mutation: { type: 'add_mirror_source', featureId: 'm1', sourceFeature: '@ex2' },
  },
  remove_mirror_source: {
    makeDoc: featureMirrorDoc,
    mutation: { type: 'remove_mirror_source', featureId: 'm1', index: 0 },
  },

  // split
  add_split: {
    makeDoc: emptyDoc,
    mutation: {
      type: 'add_split', featureId: 'sp1', label: 'Split',
      bodies: ['@ex1'], plane: '@builtin_plane_top', keep: 'above',
    },
  },
  set_split_field: {
    makeDoc: splitDoc,
    mutation: { type: 'set_split_field', featureId: 'sp1', field: 'keep', value: 'both' },
  },
  add_split_body: {
    makeDoc: splitDoc,
    mutation: { type: 'add_split_body', featureId: 'sp1', bodyQuery: '@b2' },
  },
  remove_split_body: {
    makeDoc: splitDoc,
    mutation: { type: 'remove_split_body', featureId: 'sp1', index: 0 },
  },

  // variable
  add_variable: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_variable', featureId: 'v1', label: 'v1' },
  },
  set_variable_field: {
    makeDoc: variableDoc,
    mutation: { type: 'set_variable_field', featureId: 'v1', field: 'expression', value: '42' },
  },

  // helix
  add_helix: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_helix', featureId: 'hx1', label: 'Helix', reference: '@ex1/face/0' },
  },
  set_helix_field: {
    makeDoc: helixDoc,
    mutation: { type: 'set_helix_field', featureId: 'hx1', field: 'turns', value: 8 },
  },

  // part style
  set_part_color: {
    makeDoc: partStyleDoc,
    mutation: { type: 'set_part_color', bodyId: 'b1', color: '#00ff00' },
  },
  set_part_transparency: {
    makeDoc: partStyleDoc,
    mutation: { type: 'set_part_transparency', bodyId: 'b1', transparency: 0.5 },
  },
  set_part_metalness: {
    makeDoc: partStyleDoc,
    mutation: { type: 'set_part_metalness', bodyId: 'b1', metalness: 0.5 },
  },
  set_part_roughness: {
    makeDoc: partStyleDoc,
    mutation: { type: 'set_part_roughness', bodyId: 'b1', roughness: 0.3 },
  },
  set_part_transmission: {
    makeDoc: partStyleDoc,
    mutation: { type: 'set_part_transmission', bodyId: 'b1', transmission: 0.2 },
  },
  set_part_finish: {
    makeDoc: partStyleDoc,
    mutation: { type: 'set_part_finish', bodyId: 'b1', finish: { kind: 'fdm', up: 'z' } },
  },
  rename_part: {
    makeDoc: partStyleDoc,
    mutation: { type: 'rename_part', bodyId: 'b1', name: 'renamed' },
  },
  set_body_visibility: {
    makeDoc: partStyleDoc,
    mutation: { type: 'set_body_visibility', bodyId: 'b1', visible: false },
  },

  // tree ops
  add_sketch: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Sketch 2' },
  },
  add_plane: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_plane', featureId: 'pl1', label: 'Plane 1' },
  },
  set_plane_definition_field: {
    makeDoc: planeDoc,
    mutation: { type: 'set_plane_definition_field', featureId: 'Top', field: 'offset', value: 15 },
  },
  rename_feature: {
    makeDoc: treeDoc,
    mutation: { type: 'rename_feature', featureId: 'f1', label: 'renamed' },
  },
  set_feature_plane: {
    makeDoc: treeDoc,
    mutation: { type: 'set_feature_plane', featureId: 'f1', plane: 'Front' },
  },
  set_feature_visibility: {
    makeDoc: treeDoc,
    mutation: { type: 'set_feature_visibility', featureId: 'f1', visible: false },
  },
  set_feature_suppression: {
    makeDoc: treeDoc,
    mutation: { type: 'set_feature_suppression', featureId: 'f1', suppressed: true },
  },
  reorder_features: {
    makeDoc: treeDoc,
    mutation: { type: 'reorder_features', featureId: 'f2', toIndex: 4 },
  },
  reorder_pick_field: {
    makeDoc: filletDoc,
    mutation: { type: 'reorder_pick_field', featureId: 'f1', field: 'edges', fromIndex: 0, toIndex: 1 },
  },
  clear_pick_field: {
    makeDoc: filletDoc,
    mutation: { type: 'clear_pick_field', featureId: 'f1', field: 'edges' },
  },
  toggle_sketch_plane_visibility: {
    makeDoc: sketchDoc,
    mutation: { type: 'toggle_sketch_plane_visibility' },
  },
  toggle_plane_visibility: {
    makeDoc: planeDoc,
    mutation: { type: 'toggle_plane_visibility' },
  },

  // delete body
  add_delete_body: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_delete_body', featureId: 'db1', bodies: ['@b1'], label: 'Delete Body' },
  },
  add_delete_body_ref: {
    makeDoc: deletePartDoc,
    mutation: { type: 'add_delete_body_ref', featureId: 'db1', bodyQuery: '@b3' },
  },
  remove_delete_body_ref: {
    makeDoc: deletePartDoc,
    mutation: { type: 'remove_delete_body_ref', featureId: 'db1', index: 0 },
  },

  // import
  add_import_step: {
    makeDoc: emptyDoc,
    mutation: { type: 'add_import_step', featureId: 'imp1', fileId: 'file-1', label: 'part' },
  },

  // whole-feature delete: the doc carries a feature to remove
  delete_feature: {
    makeDoc: () => makeDoc(makeSketch('sk1'), { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } }),
    mutation: { type: 'delete_feature', featureId: 'ex1' },
  },

  // rollback: the no-op applier rides the mirror, which writes the store's
  // pre-synced position into the doc (see MutationExample's header).
  set_rollback: {
    makeDoc: () => makeDoc(makeSketch('sk1'), { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } }, { id: 'ex2', kind: 'extrude', extrude: { sketch: [], distance: 1 } }),
    mutation: { type: 'set_rollback', position: 2 },
  },

  // document: the unit is a top-level field, and mm is its canonical absence
  set_length_unit: {
    makeDoc: () => ({ ...makeDoc(), length_unit: 'inch' }),
    mutation: { type: 'set_length_unit', unit: 'mm' },
  },

  // document: the view block is a top-level field, and its default is absence
  set_view_option: {
    makeDoc: () => ({ ...makeDoc(), view: { edges: false } }),
    mutation: { type: 'set_view_option', key: 'edges', value: true },
  },

  // cleanup: removes the projected entity and its superfluous constraint
  remove_dangling_content: {
    makeDoc: danglingDoc,
    mutation: { type: 'remove_dangling_content', features: { sk1: { projections: ['proj_proj1'], constraints: ['c_super'] } } },
  },
  freeze_projection: {
    makeDoc: danglingDoc,
    mutation: { type: 'freeze_projection', featureId: 'sk1', target: 'proj1' },
  },

  // label-only carriers: the entry they label is the whole effect
  edit_session: {
    makeDoc: emptyDoc,
    mutation: { type: 'edit_session', featureId: 'ex1' },
    labelOnly: true,
  },
  preview_commit: {
    makeDoc: emptyDoc,
    mutation: { type: 'preview_commit', description: 'apply previewed color' },
    labelOnly: true,
  },

  // sheet metal: the start tracks the extruded body, and its view is a
  // top-level document field the kernel never reads
  add_sheet_metal_start: {
    makeDoc: extrudeDoc,
    mutation: { type: 'add_sheet_metal_start', featureId: 'sm1', label: 'Convert', fixed_face: '@body_ex1/face/0' },
  },
  set_sheet_metal_start_field: {
    makeDoc: sheetStartDoc,
    mutation: { type: 'set_sheet_metal_start_field', featureId: 'sm1', field: 'k_factor', value: 0.5 },
  },
  add_sheet_edge_flange: {
    makeDoc: sheetStartDoc,
    mutation: { type: 'add_sheet_edge_flange', featureId: 'fl1', label: 'Edge flange', edges: ['?e1'], length: 10 },
  },
  set_sheet_edge_flange_field: {
    makeDoc: sheetEdgeFlangeDoc,
    mutation: { type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'angle', value: 45 },
  },
  add_sheet_edge_flange_edge: {
    makeDoc: sheetEdgeFlangeDoc,
    mutation: { type: 'add_sheet_edge_flange_edge', featureId: 'fl1', edgeQuery: '?e2' },
  },
  remove_sheet_edge_flange_edge: {
    makeDoc: sheetEdgeFlangeDoc,
    mutation: { type: 'remove_sheet_edge_flange_edge', featureId: 'fl1', index: 0 },
  },
  add_sheet_bend: {
    makeDoc: sheetStartDoc,
    mutation: { type: 'add_sheet_bend', featureId: 'sb1', label: 'Bend', line: '@sk1/l1' },
  },
  set_sheet_bend_field: {
    makeDoc: sheetBendDoc,
    mutation: { type: 'set_sheet_bend_field', featureId: 'sb1', field: 'angle', value: 45 },
  },
  set_sheet_view: {
    makeDoc: sheetStartDoc,
    mutation: { type: 'set_sheet_view', featureId: 'sm1', view: 'flat' },
  },
  add_sheet_metal_end: {
    makeDoc: sheetStartDoc,
    mutation: { type: 'add_sheet_metal_end', featureId: 'end1', label: 'End', start: '@sm1', result: 'bent' },
  },
  set_sheet_metal_end_field: {
    makeDoc: sheetEndDoc,
    mutation: { type: 'set_sheet_metal_end_field', featureId: 'end1', field: 'result', value: 'flat' },
  },
}
