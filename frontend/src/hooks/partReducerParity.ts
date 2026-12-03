// The phase-3 parity window: run the TypeScript applier and the Rust reducer
// side by side and fail the apply when their documents disagree.
//
// This module is temporary plumbing, deleted with the last ported family's
// TypeScript applier. It exists so the action matrix and the session fuzz drive
// both reducers on every row and every step without a second test harness: the
// parity check rides the production dispatch path, so a row the suites never
// name cannot silently skip it.

import type { Mutation, PartDoc } from '@/types/cad'
import { stableJson } from '@/kernel/builderHash'
import { applyPartMutation } from '@/persistence/partLoad'
import { MutationRefusal } from '@/utils/yamlMutations/helpers'
import { partContextOf } from '@/session/partMutationBridge'

function firstDifference(actual: string, expected: string): string {
  const limit = Math.min(actual.length, expected.length)
  for (let index = 0; index < limit; index++) {
    if (actual[index] !== expected[index]) {
      return `at ${index}: rust ${JSON.stringify(actual.slice(index, index + 80))} `
        + `ts ${JSON.stringify(expected.slice(index, index + 80))}`
    }
  }
  return `length ${actual.length} vs ${expected.length}`
}

/**
 * Apply `tsApply` (the family's TypeScript applier) to `doc`, then apply the
 * same mutation in Rust from the pre-apply snapshot and require equal stable
 * JSON. The TypeScript result is what the document keeps during the window; the
 * Rust answer is only compared.
 */
export function applyWithParity(
  doc: PartDoc,
  mutation: Mutation,
  tsApply: () => void,
): void {
  const before = JSON.stringify(doc)
  // The context facts describe the pre-apply document, which is still the live
  // object here; they cross to Rust beside the same snapshot.
  const context = partContextOf(doc)
  try {
    tsApply()
  } catch (error) {
    if (!(error instanceof MutationRefusal)) throw error
    const rust = applyPartMutation(before, mutation, context)
    if (!rust.ok && rust.code === 'unknown-mutation') throw error
    if (rust.ok) {
      throw new Error(
        `reducer parity for ${mutation.type}: the TypeScript applier refused `
        + `("${error.message}") and Rust applied the change`,
      )
    }
    if (rust.message !== error.message) {
      throw new Error(
        `reducer parity for ${mutation.type}: refusal text differs; `
        + `rust ${JSON.stringify(rust.message)} ts ${JSON.stringify(error.message)}`,
      )
    }
    throw error
  }
  const rust = applyPartMutation(before, mutation, context)
  // A malformed payload is the caller's error and the drive already refuses it;
  // there is no Rust document to compare against.
  if (!rust.ok && rust.code === 'unknown-mutation') return
  if (!rust.ok) {
    throw new Error(
      `reducer parity for ${mutation.type}: Rust refused "${rust.message}" `
      + 'and the TypeScript applier applied the change',
    )
  }
  const expected = stableJson(JSON.parse(JSON.stringify(doc)))
  const actual = stableJson(rust.doc)
  if (expected !== actual) {
    throw new Error(
      `reducer parity for ${mutation.type}: the documents differ (${firstDifference(actual, expected)})`,
    )
  }
}
