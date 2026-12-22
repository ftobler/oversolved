// The bounded, content-addressed document store behind the MCP `docHash`
// argument. The entry script owns the instance; the protocol module only
// parses the argument shape, and this module does no I/O.
//
// Content addressing is deliberate: the same document always has the same
// name, so a stale handle cannot silently point at changed content. The store
// dies with the server; the hash stays reproducible by re-running the script.
//
// An assembly handle is composite (D2): it folds the assembly document AND the
// reachable flat binding's part and sub-assembly hashes, so a part edit yields
// a new assembly handle and a chained `measure {docHash}` needs no second
// argument. The bound docs are copied into the entry, so evicting a part handle
// cannot strand an assembly handle; every get of an assembly re-puts its parts
// so their own hashes stay readable.
//
// Both put and get clone, so a caller that mutates a returned document cannot
// change what the hash names. The clone is the by-reference invariant: the
// stored content is exactly the content the handle was minted from.

import type { AssemblyDoc, PartDoc } from '@/types/cad'
import type { DrawingDoc } from '@/types/generated/drawing'
import { docHashOf } from '@/drive/docHash'
import { closureHash } from '@/workspace/contentHash'
import { isAssemblyDoc, isPartDoc, type BoundDoc } from '@/drive/boundDoc'

export type { BoundDoc } from '@/drive/boundDoc'

/** The number of documents the server keeps alive for docHash chaining. A
 *  server process is shared by every client, so the bound must survive several
 *  interleaved sessions' worth of replies; documents are small. */
export const DOC_HANDLE_CAPACITY = 256

export type StoredDoc =
  | { kind: 'part'; doc: PartDoc }
  | { kind: 'assembly'; doc: AssemblyDoc; parts: Record<string, BoundDoc> }
  | { kind: 'drawing'; doc: DrawingDoc }

/** The binding entry ids reachable from the assembly's instance references. */
function reachableBindingIds(doc: AssemblyDoc, parts: Record<string, BoundDoc>): string[] {
  const ids = new Set<string>()
  const visit = (assembly: AssemblyDoc): void => {
    for (const feature of assembly.features ?? []) {
      if (feature.kind !== 'part_instance' || !feature.instance) continue
      const docId = feature.instance.doc_id
      if (ids.has(docId)) continue
      const bound = parts[docId]
      if (bound === undefined) continue
      ids.add(docId)
      if (isAssemblyDoc(bound)) visit(bound)
    }
  }
  visit(doc)
  return [...ids].sort()
}

function reachableBinding(doc: AssemblyDoc, parts: Record<string, BoundDoc>): Record<string, BoundDoc> {
  const subset: Record<string, BoundDoc> = {}
  for (const docId of reachableBindingIds(doc, parts)) subset[docId] = parts[docId]
  return subset
}

/** The composite content hash of an assembly and its flat binding (D2). Each
 *  reachable binding entry folds its kind in the closureKey way, so a part and
 *  an assembly with byte-identical text cannot collide, and an unrelated
 *  binding entry does not move the handle. */
export function assemblyHandleOf(doc: AssemblyDoc, parts: Record<string, BoundDoc>): string {
  const hashes: Record<string, string> = {}
  for (const docId of reachableBindingIds(doc, parts)) {
    const bound = parts[docId]
    const kind = isAssemblyDoc(bound) ? 'assembly' : 'part'
    hashes[docId] = closureHash(kind, docHashOf(bound), [], [])
  }
  return docHashOf({ assembly: doc, parts: hashes })
}

export class DocHandleStore {
  // Map iteration order is recency order: a lookup re-inserts at the end.
  private readonly docs = new Map<string, StoredDoc>()
  private readonly capacity: number

  constructor(capacity: number = DOC_HANDLE_CAPACITY) {
    this.capacity = capacity
  }

  private evict(): void {
    while (this.docs.size > this.capacity) {
      const oldest = this.docs.keys().next()
      if (oldest.done) break
      this.docs.delete(oldest.value)
    }
  }

  private remember(hash: string, entry: StoredDoc): string {
    this.docs.delete(hash)
    this.docs.set(hash, entry)
    this.evict()
    return hash
  }

  // Store a part document and return its content hash.
  put(doc: PartDoc): string {
    return this.putAs(docHashOf(doc), doc)
  }

  // Store a part under a caller-computed hash, for a document that arrived as a
  // JSON payload: the handle then names the bytes the client sent, not the
  // loader's normalized copy. The stored value is still cloned.
  putAs(hash: string, doc: PartDoc): string {
    return this.remember(hash, { kind: 'part', doc: structuredClone(doc) })
  }

  /** Store a drawing under the Rust engine's own `doc_hash`, which is the
   *  handle every drawing reply names. There is no binding to fold in. The
   *  document also carries what its dimensions last measured, which the hash
   *  leaves out: the latest reply's state is the one kept. */
  putDrawing(doc: DrawingDoc, hash: string): string {
    return this.remember(hash, { kind: 'drawing', doc: structuredClone(doc) })
  }

  /**
   * Store an assembly and its flat binding. Every reachable part is stored
   * under its own hash, every nested assembly under its own composite handle,
   * and the outer assembly last so its handle is the most recent entry.
   */
  putAssembly(doc: AssemblyDoc, parts: Record<string, BoundDoc>): string {
    return this.storeAssemblyTree(doc, parts, new Set())
  }

  private storeAssemblyTree(
    doc: AssemblyDoc,
    parts: Record<string, BoundDoc>,
    visiting: Set<string>,
  ): string {
    const clonedParts: Record<string, BoundDoc> = {}
    for (const [docId, bound] of Object.entries(parts)) {
      const cloned = structuredClone(bound)
      clonedParts[docId] = cloned
      if (isPartDoc(cloned)) this.putAs(docHashOf(cloned), cloned)
    }
    const docKey = docHashOf(doc)
    const next = new Set(visiting)
    next.add(docKey)
    for (const bound of Object.values(clonedParts)) {
      if (!isAssemblyDoc(bound) || next.has(docHashOf(bound))) continue
      const nestedParts = reachableBinding(bound, clonedParts)
      this.storeAssemblyTree(bound, nestedParts, next)
    }
    const hash = assemblyHandleOf(doc, clonedParts)
    return this.remember(hash, { kind: 'assembly', doc: structuredClone(doc), parts: clonedParts })
  }

  // Look a part document up; a hit refreshes its recency. An assembly handle
  // is not a part, so it reads as undefined here (getEntry serves both).
  get(hash: string): PartDoc | undefined {
    const entry = this.docs.get(hash)
    if (entry === undefined) return undefined
    this.docs.delete(hash)
    this.docs.set(hash, entry)
    if (entry.kind !== 'part') return undefined
    return structuredClone(entry.doc)
  }

  /** Look either kind up. An assembly hit re-puts its parts so their own
   *  handles stay live (D2). */
  getEntry(hash: string): StoredDoc | undefined {
    const entry = this.docs.get(hash)
    if (entry === undefined) return undefined
    this.docs.delete(hash)
    this.docs.set(hash, entry)
    if (entry.kind === 'part') return { kind: 'part', doc: structuredClone(entry.doc) }
    if (entry.kind === 'drawing') return { kind: 'drawing', doc: structuredClone(entry.doc) }
    const parts: Record<string, BoundDoc> = {}
    for (const [docId, bound] of Object.entries(entry.parts)) {
      const cloned = structuredClone(bound)
      parts[docId] = cloned
      if (isPartDoc(cloned)) this.putAs(docHashOf(cloned), cloned)
    }
    const visiting = new Set([docHashOf(entry.doc)])
    for (const bound of Object.values(parts)) {
      if (!isAssemblyDoc(bound)) continue
      this.storeAssemblyTree(bound, reachableBinding(bound, parts), visiting)
    }
    this.remember(hash, entry)
    return { kind: 'assembly', doc: structuredClone(entry.doc), parts }
  }

  size(): number {
    return this.docs.size
  }
}
