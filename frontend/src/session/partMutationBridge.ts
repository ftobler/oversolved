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

import { stableJson } from '@/kernel/builderHash'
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

export function partContextOf(doc: PartDoc): PartMutationContext {
  return {
    consumedSketchIds: [...allConsumedSketchIds(doc.features ?? [])],
    visibleFeatureIds: [...docVisibleFeatureIds(doc.features ?? [])],
  }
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
  const result = applyPartMutation(JSON.stringify(doc), mutation, partContextOf(doc))
  if (!result.ok) throw new MutationRefusal(result.message)
  reconcile(doc, result.doc)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameValue(current: unknown, next: unknown): boolean {
  if (current === next) return true
  if (typeof current !== 'object' || typeof next !== 'object') return false
  if (current === null || next === null) return false
  return stableJson(current) === stableJson(next)
}

/**
 * Bring `target` to `source`'s value while keeping the target object's own key
 * order. A changed top-level value is replaced whole; the parsed source gives
 * each key its own object, so a test fixture that aliases two entries cannot
 * leak a write from one into the other. An unchanged value keeps the object the
 * document already held, because the no-op guard compares `JSON.stringify`,
 * which is insertion-order sensitive.
 */
export function reconcile(target: unknown, source: unknown): void {
  if (!isPlainObject(target) || !isPlainObject(source)) return
  for (const key of Object.keys(target)) {
    if (!(key in source)) {
      delete target[key]
      continue
    }
    if (!sameValue(target[key], source[key])) target[key] = source[key]
  }
  for (const key of Object.keys(source)) {
    if (!(key in target)) target[key] = source[key]
  }
}
