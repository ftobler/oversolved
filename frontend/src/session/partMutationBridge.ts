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
import { MutationRefusal } from '@/utils/yamlMutations/helpers'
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
  const result = applyPartMutation(JSON.stringify(doc), mutation, contextFor(doc, mutation.type))
  if (!result.ok) throw new MutationRefusal(result.message)
  reconcile(doc, result.doc)
}

function isPlainObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reconcileValue(
  target: { [key: string]: unknown },
  key: string,
  next: unknown,
  seen: Set<object>,
): void {
  const current = target[key]
  if (Array.isArray(next) && Array.isArray(current)) {
    if (next.length === current.length) {
      for (let index = 0; index < next.length; index++) {
        const nextItem = next[index]
        const currentItem = current[index]
        if (isPlainObject(nextItem) && isPlainObject(currentItem) && !seen.has(currentItem)) {
          seen.add(currentItem)
          reconcile(currentItem, nextItem, seen)
        } else {
          current[index] = nextItem
        }
      }
    } else {
      current.splice(0, current.length, ...next)
    }
  } else if (isPlainObject(next) && isPlainObject(current) && !seen.has(current)) {
    seen.add(current)
    reconcile(current, next, seen)
  } else {
    target[key] = next
  }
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
 */
export function reconcile(
  target: unknown,
  source: unknown,
  seen: Set<object> = new Set(),
): void {
  if (!isPlainObject(target) || !isPlainObject(source)) return
  for (const key of Object.keys(target)) {
    if (!(key in source)) {
      delete target[key]
      continue
    }
    reconcileValue(target, key, source[key], seen)
  }
  for (const key of Object.keys(source)) {
    if (!(key in target)) target[key] = source[key]
  }
}
