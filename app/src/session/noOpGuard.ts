import type { PartDoc, Mutation } from '@/types/cad'

// The no-op slice guard helpers, retained for the guard's contract tests. The
// classification that selects a slice is Rust's `PartMutation::idempotent`
// now (see `hooks/mutationIdempotence.ts`); the session's dead-step test runs
// inside Rust, so the mutation funnel no longer calls this compare.

// The body-style mutations, used by the session to tell a user colour change
// from a part_style entry the solve fabricated. Their payload boundary is Rust
// now, so a missing bodyId is refused before this guard ever sees it.
export const PART_STYLE_MUTATION_TYPES = new Set<Mutation['type']>([
  'rename_part',
  'set_body_visibility',
  'set_part_color',
  'set_part_transparency',
  'set_part_metalness',
  'set_part_roughness',
  'set_part_transmission',
  'set_part_finish',
])

// A serializable key of only the parts of `doc` an idempotent mutation can
// change, so the no-op guard compares O(touched) instead of O(doc). The
// rollback mirror writes doc.rollback outside a session, so that is always
// included; a feature mutation narrows to its feature (a reorder to the order
// alone, since it never touches content); a body-style mutation to its single
// part_style entry. Every idempotent handler stays within these, so a change
// the handlers made can never be invisible to the slice.
export function noOpSliceFor(m: Mutation, doc: PartDoc): unknown {
  // `in` narrows the discriminated union, where a cast through
  // `{ featureId?: string }` could not: a variant that drops or renames either
  // key stops matching here instead of silently reading back undefined.
  // Narrowing alone is not enough though, since a variant can carry its target
  // under a key this function never learns to read; the classification is what
  // is bound to those keys, by SliceReadableMutation in mutationIdempotence.
  const featureId = 'featureId' in m ? m.featureId : undefined
  const partId = 'bodyId' in m ? m.bodyId : undefined
  const slice: Record<string, unknown> = {}
  if (doc.rollback !== undefined) slice.rollback = doc.rollback
  if (m.type === 'reorder_features') {
    slice.features = (doc.features ?? []).map(f => f.id)
  } else if (m.type === 'set_length_unit') {
    // The unit is a top-level document field, not a feature or a style entry.
    slice.length_unit = doc.length_unit
  } else if (m.type === 'set_view_option') {
    // The view is a top-level document field too, and the whole block is the
    // mutation's reach.
    slice.view = doc.view
  } else if (m.type === 'remove_dangling_content') {
    // The cleanup names the features it might touch in its payload; slice those
    // whole, or the compare would be blind to the content it removes. Required
    // by the type, and the handler reads it before this runs, so there is no
    // absent-plan case left to absorb.
    const touched = Object.keys(m.features)
    slice.features = touched.map(id => (doc.features ?? []).find(f => f.id === id))
  } else if (featureId !== undefined) {
    slice.features = [(doc.features ?? []).find(f => f.id === featureId)]
  }
  if (partId !== undefined) {
    slice.part_style = { [partId]: doc.part_style?.[partId] }
  }
  return slice
}
