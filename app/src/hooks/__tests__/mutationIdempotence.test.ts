// The classification split is gone: every part mutation is on the Rust reducer,
// so `PartMutation::idempotent()` owns every row. This file pins that the
// literal-keyed mirror covers exactly the TS union and agrees with Rust on every
// example, and that the guarded subset is still the set the hand-maintained
// table held (a flip is a behaviour change, not a reorganisation).
import { describe, it, expect } from 'vitest'
import { isIdempotentMutation } from '@/hooks/mutationIdempotence'
import { mutationHandlers } from '@/hooks/mutationDispatch'
import {
  PORTED_IDEMPOTENT_TYPES,
  PORTED_MUTATION_TYPES,
} from '@/session/partMutationBridge'
import {
  partMutationIdempotenceInstalled,
  partMutationIdempotence,
} from '@/persistence/partLoad'
import { MUTATION_EXAMPLES } from './mutationExamples'

// Every name here is guarded as of the merge that introduced the tables, so
// flipping one to false changes undo behaviour and has to be argued for.
const GUARDED = [
  'import_dxf',
  'rename_feature',
  'rename_part',
  'reorder_features',
  'reorder_pick_field',
  'clear_pick_field',
  'set_part_color',
  'set_part_transparency',
  'set_part_metalness',
  'set_part_roughness',
  'set_part_transmission',
  'set_part_finish',
  'set_body_visibility',
  'set_feature_visibility',
  'set_feature_suppression',
  'set_feature_plane',
  'set_plane_definition_field',
  'set_extrude_field',
  'set_revolve_field',
  'set_sweep_field',
  'set_wrap_field',
  'set_fillet_field',
  'set_chamfer_field',
  'set_shell_field',
  'set_move_face_field',
  'set_boolean_field',
  'set_linear_pattern_field',
  'set_circular_pattern_field',
  'set_curve_pattern_field',
  'set_instance_pattern_field',
  'set_derive_part_field',
  'set_hole_field',
  'set_surface_mark_field',
  'set_transform_field',
  'set_mirror_field',
  'set_split_field',
  'set_variable_field',
  'set_helix_field',
  'set_sheet_metal_start_field',
  'set_sheet_edge_flange_field',
  'set_sheet_bend_field',
  'set_sheet_view',
  'set_sheet_metal_end_field',
  'set_constraint_value',
  'set_fit_spline_handle',
  'set_constraint_pos',
  'set_constraint_sign',
  'set_constraint_driven',
  'set_constraint_name',
  'set_rollback',
  'set_length_unit',
  'set_view_option',
  'remove_dangling_content',
  'remove_extrude_profile',
  'remove_revolve_profile',
  'remove_hole_location',
  'remove_surface_mark_face',
  'remove_sweep_profile',
  'remove_sweep_path',
  'remove_fillet_edge',
  'remove_chamfer_edge',
  'remove_sheet_edge_flange_edge',
  'remove_shell_face',
  'remove_move_face_ref',
  'remove_delete_face_ref',
  'remove_boolean_tool',
  'remove_delete_body_ref',
  'remove_transform_body',
  'remove_split_body',
  'remove_pattern_source',
  'remove_curve_pattern_path',
  'remove_instance_pattern_target',
  'remove_derive_part_target',
  'remove_mirror_source',
]

const portedTypes = Object.keys(PORTED_MUTATION_TYPES)

describe('mutationIdempotence classification', () => {
  it('classifies exactly the Mutation variants, no more and no fewer', () => {
    expect([...portedTypes].sort()).toEqual(Object.keys(mutationHandlers).sort())
  })

  it('gives every variant a real boolean, never a truthy placeholder', () => {
    for (const type of portedTypes) {
      const example = MUTATION_EXAMPLES[type as keyof typeof MUTATION_EXAMPLES]
      expect(example, `${type} needs an example payload for the Rust query`).toBeDefined()
      expect(typeof isIdempotentMutation(example.mutation), `${type} must be a boolean`).toBe('boolean')
    }
  })

  it('agrees with Rust on every classification', () => {
    if (!partMutationIdempotenceInstalled()) return
    for (const type of portedTypes) {
      const example = MUTATION_EXAMPLES[type as keyof typeof MUTATION_EXAMPLES]
      expect(
        partMutationIdempotence(example.mutation),
        `${type} is classified differently in Rust`,
      ).toBe(isIdempotentMutation(example.mutation))
    }
  })

  it('guards exactly the names the hand-maintained Set held', () => {
    expect(Object.keys(PORTED_IDEMPOTENT_TYPES).sort()).toEqual([...GUARDED].sort())
  })

  it('never guards half of a verb family', () => {
    // set_derive_source is the one effectful `set` verb: relinking is an
    // explicit undoable edit even when it names the current source, unlike
    // the field setters that may write what the field already holds.
    const byVerb = new Map<string, Set<boolean>>()
    const classify = (type: string, value: boolean) => {
      if (type === 'set_derive_source') return
      const verb = type.split('_')[0]
      if (!byVerb.has(verb)) byVerb.set(verb, new Set())
      byVerb.get(verb)!.add(value)
    }
    for (const type of portedTypes) {
      const example = MUTATION_EXAMPLES[type as keyof typeof MUTATION_EXAMPLES]
      classify(type, isIdempotentMutation(example.mutation))
    }
    const split = [...byVerb.entries()].filter(([, values]) => values.size > 1).map(([verb]) => verb)
    expect(split).toEqual([])
  })
})
