// The classification split between the shrinking TypeScript table and the Rust
// reducer: which mutations can write a value the doc already holds, so the
// dispatch pays for the deep compare on the true entries only and never swallows
// a real edit.
//
// A ported family's row lives in Rust (`PartMutation::idempotent`); the
// TypeScript table covers the unported rest. Together they must name every
// Mutation variant exactly once, which the `satisfies` pair plus
// TOTALITY_ASSERTION in mutationIdempotence.ts enforces at compile time and this
// file pins at runtime (a weakened type cannot slip the hole back in).
//
// The GUARDED array below is the only record of which names the guard covered
// before the tables existed, so a diff that flips one to false is visibly a
// change to undo behaviour rather than a reorganisation of the table.
import { describe, it, expect } from 'vitest'
import { IDEMPOTENT_MUTATION, isIdempotentMutation } from '@/hooks/mutationIdempotence'
import { mutationHandlers } from '@/hooks/mutationDispatch'
import { PORTED_IDEMPOTENT_TYPES, PORTED_MUTATION_TYPES } from '@/session/partMutationBridge'
import { MUTATION_EXAMPLES } from './mutationExamples'

// Every name here is guarded as of this merge, so flipping one to false changes
// undo behaviour and has to be argued for, not just done.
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
  'set_hole_field',
  'set_transform_field',
  'set_mirror_field',
  'set_split_field',
  'set_variable_field',
  'set_helix_field',
  'set_sheet_metal_start_field',
  'set_sheet_edge_flange_field',
  'set_sheet_view',
  'set_sheet_metal_end_field',
  'set_constraint_value',
  'set_fit_spline_handle',
  'set_constraint_pos',
  'set_constraint_sign',
  'set_constraint_driven',
  'set_rollback',
  'set_length_unit',
  'remove_dangling_content',
  'remove_extrude_profile',
  'remove_revolve_profile',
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
  'remove_mirror_source',
]

const tableTypes = Object.keys(IDEMPOTENT_MUTATION)
const portedTypes = Object.keys(PORTED_MUTATION_TYPES)

describe('mutationIdempotence classification', () => {
  it('classifies exactly the Mutation variants, no more and no fewer', () => {
    const covered = [...tableTypes, ...portedTypes].sort()
    expect(covered).toEqual(Object.keys(mutationHandlers).sort())
  })

  it('gives every variant a real boolean, never a truthy placeholder', () => {
    for (const [type, value] of Object.entries(IDEMPOTENT_MUTATION)) {
      expect(typeof value, `${type} must be an explicit boolean`).toBe('boolean')
    }
    for (const type of portedTypes) {
      const example = MUTATION_EXAMPLES[type as keyof typeof MUTATION_EXAMPLES]
      expect(example, `${type} needs an example payload for the Rust query`).toBeDefined()
      expect(typeof isIdempotentMutation(example.mutation), `${type} must be a boolean`).toBe('boolean')
    }
  })

  it('reads undefined for a type outside the union, so an index signature cannot hide', () => {
    const loose = IDEMPOTENT_MUTATION as Record<string, boolean | undefined>
    expect(loose['__unknown_type__']).toBeUndefined()
  })

  it('agrees with Rust on every ported classification', () => {
    for (const type of portedTypes) {
      const example = MUTATION_EXAMPLES[type as keyof typeof MUTATION_EXAMPLES]
      expect(
        isIdempotentMutation(example.mutation),
        `${type} is classified differently in Rust`,
      ).toBe(PORTED_IDEMPOTENT_TYPES[type as keyof typeof PORTED_IDEMPOTENT_TYPES] === true)
    }
  })

  it('guards exactly the names the hand-maintained Set held', () => {
    const guarded = [
      ...Object.entries(IDEMPOTENT_MUTATION)
        .filter(([, isIdempotent]) => isIdempotent)
        .map(([type]) => type),
      ...Object.keys(PORTED_IDEMPOTENT_TYPES),
    ].sort()
    expect(guarded).toEqual([...GUARDED].sort())
  })

  it('never guards half of a verb family', () => {
    // The verb prefix is the unit that decides: every set_* writes a value into a
    // named place, every add_* appends or toggles, every remove_* removes by
    // index or key. A half-classified family is exactly the mistake a prose-only
    // list invited and it fails silently, so it is worth a test of its own.
    const byVerb = new Map<string, Set<boolean>>()
    const classify = (type: string, value: boolean) => {
      const verb = type.split('_')[0]
      if (!byVerb.has(verb)) byVerb.set(verb, new Set())
      byVerb.get(verb)!.add(value)
    }
    for (const [type, value] of Object.entries(IDEMPOTENT_MUTATION)) classify(type, value)
    for (const type of portedTypes) {
      const example = MUTATION_EXAMPLES[type as keyof typeof MUTATION_EXAMPLES]
      classify(type, isIdempotentMutation(example.mutation))
    }
    const split = [...byVerb.entries()].filter(([, values]) => values.size > 1).map(([v]) => v)
    expect(split).toEqual([])
  })
})
