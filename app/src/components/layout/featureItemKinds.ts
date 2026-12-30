// Feature kinds that expose an edit action in the tree, keyed to the word used
// in the edit tooltip. `sketch` is the lone exception: it edits via
// onEnterEditSketch rather than onEnterEditFeature. This is the single source
// for both the placeholder slot and the tree's double-click gate, so the two
// cannot drift. The OK/Cancel pair of an open edit is drawn from this gate by
// FeatureItemActions (row) and FeatureEditPanel (panel), not defined here.
export const EDIT_LABELS: Record<string, string> = {
  sketch: 'sketch',
  plane: 'plane',
  extrude: 'extrude',
  revolve: 'revolve',
  wrap: 'wrap',
  sweep: 'sweep',
  fillet: 'fillet',
  chamfer: 'chamfer',
  shell: 'shell',
  move_face: 'move face',
  delete_face: 'delete face',
  boolean: 'boolean',
  linear_pattern: 'linear pattern',
  circular_pattern: 'circular pattern',
  curve_pattern: 'curve pattern',
  instance_pattern: 'instance pattern',
  derive_part: 'derive part',
  delete_body: 'delete part',
  hole: 'hole',
  surface_mark: 'surface mark',
  transform: 'transform',
  mirror: 'mirror',
  split: 'split',
  variable: 'expression',
  helix: 'helix',
  sheet_metal_start: 'convert to sheet metal',
  sheet_edge_flange: 'edge flange',
  sheet_bend: 'sheet bend',
  sheet_metal_end: 'end sheet metal',
}

/** Whether a feature kind opens in the feature editor (or sketch editor) rather
 *  than being a non-editable row. `sketch` is included; the caller branches on
 *  it first. */
export function isEditableFeatureKind(kind: string | undefined): boolean {
  // Own-property check, not `in`: the latter walks the prototype chain and would
  // treat 'constructor'/'toString' as editable kinds.
  return kind !== undefined && Object.prototype.hasOwnProperty.call(EDIT_LABELS, kind)
}
