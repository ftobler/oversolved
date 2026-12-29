import type { Mutation } from '@/types/cad'

export function describeMutation(m: Mutation): string {
  switch (m.type) {
    case 'move_vertex':
      return `move vertex ${m.vertexKey} on ${m.entityId} in ${m.featureId}`
    case 'move_vertex_with_constraint':
      return `snap vertex ${m.vertexKey} on ${m.entityId} with ${m.constraintKind} constraint`
    case 'move_entity':
      return `move ${m.entityId} in ${m.featureId}`
    case 'move_sketch_group':
      return `move ${m.members.length} element(s) in ${m.featureId}`
    case 'resize_circle':
      return `resize ${m.entityId} in ${m.featureId}`
    case 'add_constraint':
      return `add ${m.kind} constraint in ${m.featureId}`
    case 'set_constraint_value':
      return `set ${m.constraintId} value in ${m.featureId}`
    case 'set_constraint_pos':
      return `set ${m.constraintId} pos in ${m.featureId}`
    case 'set_constraint_sign':
      return `flip ${m.constraintId} side in ${m.featureId}`
    case 'set_constraint_driven':
      return `set ${m.constraintId} ${m.driven ? 'driven' : 'driving'} in ${m.featureId}`
    case 'set_constraint_name':
      return `set ${m.constraintId} name in ${m.featureId}`
    case 'delete':
      return `delete ${m.targets.length} element(s)`
    case 'freeze_projection':
      return `freeze projection ${m.target} in ${m.featureId}`
    case 'add_entity':
      return `add ${m.kind} in ${m.featureId}`
    case 'import_dxf':
      return m.layers === undefined
        ? `import DXF into ${m.featureId}`
        : `import DXF (layers ${m.layers.join(', ')}) into ${m.featureId}`
    case 'add_text':
      return `add text ${JSON.stringify(m.text)} in ${m.featureId}`
    case 'add_entity_with_constraint':
      return `add ${m.kind} with ${m.constraintKind} constraint in ${m.featureId}`
    case 'add_projected_entity':
      return `add ${m.kind} from ${m.source} in ${m.featureId}`
    case 'add_rect':
      return `add rect in ${m.featureId}`
    case 'add_center_rect':
      return `add center rect in ${m.featureId}`
    case 'add_ngon':
      return `add ${m.sides}-gon in ${m.featureId}`
    case 'add_three_point_arc':
      return `add three-point arc in ${m.featureId}`
    case 'apply_offset':
      return `offset ${m.sourceIds.length} entity(ies) by ${m.distance} in ${m.featureId}`
    case 'mirror_entities':
      return `mirror ${m.sourceIds.length} entity(ies) about ${m.line} in ${m.featureId}`
    case 'fillet_corners':
      return `fillet ${m.corners.length} corner(s) at radius ${m.radius} in ${m.featureId}`
    case 'split_entity':
      return `split ${m.entityId} at ${m.at.length} point(s) in ${m.featureId}`
    case 'trim_entity':
      return m.from === null && m.to === null
        ? `trim ${m.entityId} away whole in ${m.featureId}`
        : `trim a piece off ${m.entityId} in ${m.featureId}`
    case 'extend_entity':
      return `extend the ${m.end} of ${m.entityId} to ${m.by} in ${m.featureId}`
    case 'pattern_entities':
      return `${m.mode} pattern of ${m.sourceIds.length} entity(ies) in ${m.featureId}`
    case 'paste_sketch_entities':
      return `paste ${m.clip.entities.length} entities in ${m.featureId}`
    case 'toggle_construction':
      return `toggle construction on ${m.targets.length} element(s)`
    case 'set_feature_plane':
      return `set plane of ${m.featureId} to ${m.plane}`
    case 'add_sketch':
      return `add ${m.label || m.featureId}`
    case 'delete_feature':
      return `delete feature ${m.featureId}`
    case 'set_feature_visibility':
      return `${m.visible ? 'show' : 'hide'} ${m.featureId}`
    case 'add_plane':
      return `add ${m.label || m.featureId}`
    case 'set_plane_definition_field':
      return `edit plane ${m.featureId}: ${m.field}`
    case 'rename_feature':
      return `rename ${m.featureId} to ${m.label}`
    case 'toggle_sketch_plane_visibility':
      return 'toggle sketch/plane visibility'
    case 'toggle_plane_visibility':
      return 'toggle plane visibility'
    case 'add_extrude':
      return `add extrude ${m.label ?? m.featureId}`
    case 'set_extrude_field':
      return `set extrude ${m.field} to ${m.value}`
    case 'add_extrude_profile':
      return `add extrude profile ${m.sketchQuery}`
    case 'remove_extrude_profile':
      return `remove extrude profile at index ${m.index}`
    case 'add_revolve':
      return `add revolve ${m.label ?? m.featureId}`
    case 'set_revolve_field':
      return `set revolve ${m.field} to ${m.value}`
    case 'add_wrap':
      return `add wrap ${m.label ?? m.featureId}`
    case 'set_wrap_field':
      return `set wrap ${m.field} to ${m.value}`
    case 'add_revolve_profile':
      return `add revolve profile ${m.sketchQuery}`
    case 'remove_revolve_profile':
      return `remove revolve profile at index ${m.index}`
    case 'add_sweep':
      return `add sweep ${m.label ?? m.featureId}`
    case 'set_sweep_field':
      return `set sweep ${m.field} to ${m.value}`
    case 'add_sweep_profile':
      return `add sweep profile ${m.sketchQuery}`
    case 'remove_sweep_profile':
      return `remove sweep profile at index ${m.index}`
    case 'add_sweep_path':
      return `add sweep path ${m.pathQuery}`
    case 'remove_sweep_path':
      return `remove sweep path at index ${m.index}`
    case 'add_import_step':
      return `import STEP ${m.label ?? m.featureId}`
    case 'add_fillet':
      return `add fillet ${m.label ?? m.featureId}`
    case 'add_chamfer':
      return `add chamfer ${m.label ?? m.featureId}`
    case 'set_fillet_field':
      return `set fillet ${m.field} to ${m.value}`
    case 'set_chamfer_field':
      return `set chamfer ${m.field} to ${m.value}`
    case 'add_fillet_edge':
      return `add fillet edge ${m.edgeQuery}`
    case 'remove_fillet_edge':
      return `remove fillet edge at index ${m.index}`
    case 'add_chamfer_edge':
      return `add chamfer edge ${m.edgeQuery}`
    case 'remove_chamfer_edge':
      return `remove chamfer edge at index ${m.index}`
    case 'add_shell':
      return `add shell ${m.label ?? m.featureId}`
    case 'set_shell_field':
      return `set shell ${m.field} to ${m.value}`
    case 'add_shell_face':
      return `add shell face ${m.faceQuery}`
    case 'remove_shell_face':
      return `remove shell face at index ${m.index}`
    case 'add_move_face':
      return `add move face ${m.label ?? m.featureId}`
    case 'set_move_face_field':
      return `set move face ${m.field} to ${m.value}`
    case 'add_move_face_ref':
      return `add move face ref ${m.faceQuery}`
    case 'remove_move_face_ref':
      return `remove move face ref at index ${m.index}`
    case 'add_delete_face':
      return `add delete face ${m.label ?? m.featureId}`
    case 'add_delete_face_ref':
      return `add delete face ref ${m.faceQuery}`
    case 'remove_delete_face_ref':
      return `remove delete face ref at index ${m.index}`
    case 'add_boolean':
      return `add boolean ${m.label ?? m.featureId}`
    case 'set_boolean_field':
      return `set boolean ${m.field} to ${m.value}`
    case 'add_boolean_tool':
      return `add boolean tool ${m.tool}`
    case 'remove_boolean_tool':
      return `remove boolean tool ${m.tool}`
    case 'add_linear_pattern':
      return `add linear pattern ${m.label ?? m.featureId}`
    case 'set_linear_pattern_field':
      return `set linear pattern ${m.field} to ${m.value}`
    case 'add_circular_pattern':
      return `add circular pattern ${m.label ?? m.featureId}`
    case 'set_circular_pattern_field':
      return `set circular pattern ${m.field} to ${m.value}`
    case 'add_curve_pattern':
      return `add curve pattern ${m.label ?? m.featureId}`
    case 'set_curve_pattern_field':
      return `set curve pattern ${m.field} to ${m.value}`
    case 'add_curve_pattern_path':
      return `add curve pattern path ${m.pathQuery}`
    case 'remove_curve_pattern_path':
      return `remove curve pattern path at index ${m.index}`
    case 'add_instance_pattern':
      return `add instance pattern ${m.label ?? m.featureId}`
    case 'set_instance_pattern_field':
      return `set instance pattern ${m.field} to ${m.value}`
    case 'add_instance_pattern_target':
      return `add instance pattern target ${m.targetQuery}`
    case 'remove_instance_pattern_target':
      return `remove instance pattern target at index ${m.index}`
    case 'add_derive_part':
      return `add derive part ${m.label ?? m.featureId}`
    case 'set_derive_part_field':
      return `set derive part ${m.field} to ${m.value}`
    case 'add_derive_part_target':
      return `add derive target ${m.targetQuery}`
    case 'remove_derive_part_target':
      return `remove derive target at index ${m.index}`
    case 'set_derive_source':
      return `relink ${m.featureId} to ${m.source}`
    case 'add_pattern':
      return `add deprecated pattern ${m.label ?? m.featureId}`
    case 'add_pattern_source':
      return `add pattern source ${m.sourceFeature}`
    case 'remove_pattern_source':
      return `remove pattern source at index ${m.index}`
    case 'add_delete_body':
      return `add delete part ${m.label ?? m.featureId}`
    case 'add_delete_body_ref':
      return `add delete part ref ${m.bodyQuery}`
    case 'remove_delete_body_ref':
      return `remove delete part ref at index ${m.index}`
    case 'add_hole':
      return `add hole ${m.label ?? m.featureId}`
    case 'set_hole_field':
      return `set hole ${m.field} to ${m.value}`
    case 'add_hole_location':
      return `add hole location ${m.locationQuery}`
    case 'remove_hole_location':
      return `remove hole location at index ${m.index}`
    case 'add_surface_mark':
      return `add surface mark ${m.label ?? m.featureId}`
    case 'set_surface_mark_field':
      return `set surface mark ${m.field} to ${m.value}`
    case 'add_surface_mark_face':
      return `add surface mark face ${m.faceQuery}`
    case 'remove_surface_mark_face':
      return `remove surface mark face at index ${m.index}`
    case 'add_transform':
      return `add transform ${m.label ?? m.featureId}`
    case 'set_transform_field':
      return `set transform ${m.field} to ${m.value}`
    case 'add_transform_body':
      return `add transform part ${m.bodyQuery}`
    case 'remove_transform_body':
      return `remove transform part at index ${m.index}`
    case 'rename_part':
      return `rename ${m.bodyId} to ${m.name}`
    case 'set_part_color':
      return `set ${m.bodyId} color to ${m.color}`
    case 'set_part_transparency':
      return `set ${m.bodyId} transparency to ${m.transparency}`
    case 'set_part_metalness':
      return `set ${m.bodyId} metalness to ${m.metalness}`
    case 'set_part_roughness':
      return `set ${m.bodyId} roughness to ${m.roughness}`
    case 'set_part_transmission':
      return `set ${m.bodyId} transmission to ${m.transmission}`
    case 'set_part_finish': {
      const finish = m.finish === null
        ? 'smooth'
        : m.finish.kind === 'textured'
          ? 'textured'
          : `FDM, ${m.finish.up.toUpperCase()} up`
      return `set ${m.bodyId} surface to ${finish}`
    }
    case 'add_mirror':
      return `add mirror ${m.label ?? m.featureId}`
    case 'set_mirror_field':
      return `set mirror ${m.field} to ${m.value}`
    case 'add_mirror_source':
      return `add mirror source ${m.sourceFeature}`
    case 'remove_mirror_source':
      return `remove mirror source at index ${m.index}`
    case 'add_split':
      return `add split ${m.label ?? m.featureId}`
    case 'set_split_field':
      return `set split ${m.field} to ${m.value}`
    case 'add_split_body':
      return `add split part ${m.bodyQuery}`
    case 'remove_split_body':
      return `remove split part at index ${m.index}`
    case 'add_variable':
      return `add expression ${m.label ?? m.featureId}`
    case 'add_sheet_metal_start':
      return `add sheet metal start ${m.label ?? m.featureId}`
    case 'set_sheet_metal_start_field':
      return `set sheet metal start ${m.field} to ${m.value}`
    case 'add_sheet_edge_flange':
      return `add edge flange ${m.label ?? m.featureId}`
    case 'set_sheet_edge_flange_field':
      return `set edge flange ${m.field} to ${m.value}`
    case 'add_sheet_edge_flange_edge':
      return `add edge flange edge ${m.edgeQuery}`
    case 'remove_sheet_edge_flange_edge':
      return `remove edge flange edge at index ${m.index}`
    case 'add_sheet_bend':
      return `add sheet bend ${m.label ?? m.featureId}`
    case 'set_sheet_bend_field':
      return `set sheet bend ${m.field} to ${m.value}`
    case 'set_sheet_view':
      return `set sheet view to ${m.view}`
    case 'add_sheet_metal_end':
      return `add sheet metal end ${m.label ?? m.featureId}`
    case 'set_sheet_metal_end_field':
      return `set sheet metal end ${m.field} to ${m.value}`
    case 'set_variable_field':
      return `set expression ${m.field} to ${m.value}`
    case 'add_helix':
      return `add helix ${m.label ?? m.featureId}`
    case 'set_helix_field':
      return `set helix ${m.field} to ${m.value}`
    case 'reorder_features':
      if (m.before !== undefined) return `reorder ${m.featureId} before ${m.before}`
      if (m.after !== undefined) return `reorder ${m.featureId} after ${m.after}`
      return `reorder ${m.featureId} to index ${m.toIndex}`
    case 'set_body_visibility':
      return `${m.visible ? 'show' : 'hide'} part ${m.bodyId}`
    case 'reorder_pick_field':
      return `reorder pick field ${m.field} in ${m.featureId}`
    case 'clear_pick_field':
      return `clear pick field ${m.field} in ${m.featureId}`
    case 'set_feature_suppression':
      return `${m.suppressed ? 'suppress' : 'unsuppress'} ${m.featureId}`
    case 'remove_dangling_content':
      return 'remove dangling projections / duplicates / superfluous constraints'
    case 'set_rollback':
      return m.position === null ? 'move rollback to end' : `move rollback to ${m.position}`
    case 'set_length_unit':
      return `set length unit to ${m.unit}`
    case 'set_view_option':
      return `set view ${m.key}`
    case 'edit_session':
      // One entry collapses a whole edit session, so it names the feature that
      // was edited rather than reading as an on/off toggle.
      return m.featureId ? `edit ${m.featureId}` : 'edit feature'
    case 'preview_commit':
      // The label is pre-composed from the doc diff at commit time, so there is
      // no per-type formatting left to do here.
      return m.description ?? 'apply preview'
    case 'insert_fit_point':
      return `insert fit point ${m.index} on ${m.entityId}`
    case 'set_fit_spline_handle':
      return m.handle ? `set ${m.end} handle on ${m.entityId}` : `remove ${m.end} handle on ${m.entityId}`
    default: {
      // Exhaustiveness guard. Every variant above is handled, so `m` narrows to
      // never here and the assignment is the whole check: dropping a case, or
      // adding a variant to Mutation without one, stops this file compiling
      // instead of shipping "unknown mutation" into a history tooltip. The arm
      // stays reachable only for a caller that cast past the union, which is
      // what a stale persisted entry amounts to. `void` reads the binding so
      // noUnusedLocals accepts an assertion that exists only to be typed.
      const unhandled: never = m
      void unhandled
      return 'unknown mutation'
    }
  }
}
