// Content hashing for the workspace: one hash per entry, and the composite key a
// part or sub-assembly bundle caches under. A content hash is the bundle cache's
// invalidation signal (A11) because it changes when the content does and only
// then, which a revision cannot express across an undo.
import type { EntryKind } from './types'
import { sha256Hex, sha256HexBytes } from '@/kernel/sha256'

export interface HashableEntry {
  kind: EntryKind
  text?: string
  bytes?: Uint8Array
}

// The hash of one entry's payload. A document hashes its text; a file hashes its
// bytes. The kind decides which slot is authoritative, so a stray extra slot
// never changes the hash.
export function hashRecord(entry: HashableEntry): string {
  if (entry.kind === 'document') return sha256Hex(entry.text ?? '')
  return sha256HexBytes(entry.bytes ?? new Uint8Array(0))
}

// The closure hash closureKey builds from a node's kind, content hash, child
// document keys and file hashes. Both lists are sorted so instance order does
// not re-key the closure. The kind is folded in so a part and an assembly with
// byte-identical text cannot share a key.
export function closureHash(
  kind: string,
  contentHash: string,
  childKeys: readonly string[],
  fileHashes: readonly string[],
): string {
  return sha256Hex([
    kind,
    contentHash,
    ...[...childKeys].sort(),
    ...[...fileHashes].sort(),
  ].join('|'))
}

// Thin pinned wrappers over the part and assembly cases of closureHash, kept
// for tests that pin expected keys; production callers use closureKey or
// closureHash directly.
export function partBundleKey(docHash: string, fileHashes: string[]): string {
  return closureHash('part', docHash, [], fileHashes)
}

export function assemblyBundleKey(assemblyHash: string, childKeys: string[]): string {
  return closureHash('assembly', assemblyHash, childKeys, [])
}
