import type { Mutation } from '@/types/cad'
import { portedMutationIdempotent } from '@/session/partMutationBridge'

// Whether a dispatch of this mutation may leave the document byte-identical.
//
// Every part mutation is on the Rust reducer now, so this classification is
// `PartMutation::idempotent()` and nothing else. The table that used to live
// here shrank family by family and was deleted with the last four session-level
// names (`set_rollback`, `remove_dangling_content`, `edit_session`,
// `preview_commit`). The compile-time totality check moved with the rows:
// `PORTED_MUTATION_TYPES` is a literal-keyed table, so a new union member fails
// `tsc -b` until Rust classifies it and the mirror names it.
//
// A payload Rust cannot read is a direct caller's malformed dispatch; the
// runtime test pins every valid payload, and `portedMutationIdempotent` falls
// back to the compile-time mirror for that case.
export function isIdempotentMutation(mutation: Mutation): boolean {
  const ported = portedMutationIdempotent(mutation)
  if (ported === null) {
    throw new Error(`no Rust classification for mutation type '${mutation.type}'`)
  }
  return ported
}
