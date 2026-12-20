// The assembly document graph, resolved on the main thread: which referenced
// document is a part and which is a sub-assembly, and the recursive bundle key
// each one caches under. The worker never reads the workspace manifest, so this
// is where a sub-assembly's identity is decided.

import type { AssemblyDoc, PartInstance } from '@/types/cad'
import { loadAssemblyDocText } from '@/persistence/docSchema'
import {
  closureKey,
  createClosureWalk,
  workspaceDocGraph,
  type ClosureWalk,
  type DocGraph,
  type DocGraphEntrySource,
  type DocGraphEntryRecord,
} from '@/workspace/docRefs'
import { partInstances } from '@/utils/assemblyMutations'
import { MAX_SUBASSEMBLY_DEPTH } from './assemblyBundle'

// The reference graph closureKey walks, plus the validated assembly document
// reader the sub-assembly resolver needs. `entry` and `spec` are the DocGraph
// contract: every reference comes from the document text, never manifest edges.
export interface AssemblyGraphSource extends DocGraph {
  // The parsed assembly document, or null when it is missing, trashed or
  // malformed. A failed read is a refused placement, never a silent skip.
  readAssembly(docId: string): Promise<AssemblyDoc | null>
}

export interface AssemblyHashResult {
  // Doc id -> bundle key, covering every part and every assembly reachable from
  // the instances. The composite of an assembly is keyed by its own recursive
  // key; its leaves' keys ride along because the child solve needs them.
  hashes: Record<string, string>
  // Every document id the closure walk visited (the instances and everything
  // they reference), sorted. The bundle cache pins this working set so a solve
  // never evicts a document another instance is about to read.
  docIds: string[]
  // False when any input hash is unknown. The composite key of an ancestor is
  // then omitted, which is a cache bypass, not a stale hit.
  complete: boolean
}

// A workspace-backed AssemblyGraphSource: the DocGraph reads entry metadata and
// document specs from the live workspace, and readAssembly validates the child
// text through the shared assembly loader.
export function workspaceAssemblySource(
  entries: readonly DocGraphEntrySource[],
  readEntry: (id: string) => Promise<DocGraphEntryRecord>,
): AssemblyGraphSource {
  const graph = workspaceDocGraph(entries, readEntry)
  return {
    entry: id => graph.entry(id),
    spec: id => graph.spec(id),
    async readAssembly(docId) {
      const entry = graph.entry(docId)
      if (!entry || entry.trashed || entry.kind !== 'assembly') return null
      try {
        const record = await readEntry(docId)
        if (!record || record.kind !== 'document') return null
        const loaded = loadAssemblyDocText(record.text ?? '', { name: record.name ?? docId })
        return loaded.ok ? loaded.doc : null
      } catch {
        // A missing or unreadable child is a refused placement, reported by
        // the composite resolver; it must not take the whole solve down.
        return null
      }
    },
  }
}

/**
 * Recursively key every document reachable from these instances with
 * closureKey. A part keys on its text-derived references (files included); an
 * assembly keys on its content plus its referenced documents' recursive keys,
 * which is what makes a deep edit invalidate every ancestor.
 *
 * A cycle or the depth cap stops that branch rather than recursing forever. The
 * composite resolver reports the refusal by name; this function only refuses to
 * invent a key for an unresolvable subtree.
 */
export async function assemblyHashes(
  instances: readonly PartInstance[],
  source: AssemblyGraphSource,
  stack: ReadonlySet<string> = new Set(),
  depth = 0,
  walk: ClosureWalk = createClosureWalk(),
): Promise<AssemblyHashResult> {
  const hashes: Record<string, string> = {}
  let complete = true

  for (const inst of instances) {
    if (hashes[inst.doc_id] !== undefined) continue
    const entry = source.entry(inst.doc_id)
    if (!entry || entry.trashed || entry.kind === 'file') {
      complete = false
      continue
    }
    if (entry.kind !== 'assembly') {
      const key = await closureKey(source, inst.doc_id, walk)
      if (key === undefined) {
        complete = false
        continue
      }
      hashes[inst.doc_id] = key
      continue
    }
    if (stack.has(inst.doc_id) || depth >= MAX_SUBASSEMBLY_DEPTH) {
      complete = false
      continue
    }
    const child = await source.readAssembly(inst.doc_id)
    if (!child) {
      complete = false
      continue
    }
    const children = await assemblyHashes(
      partInstances(child),
      source,
      new Set([...stack, inst.doc_id]),
      depth + 1,
      walk,
    )
    Object.assign(hashes, children.hashes)
    const key = await closureKey(source, inst.doc_id, walk)
    if (children.complete && key !== undefined) {
      hashes[inst.doc_id] = key
    } else {
      complete = false
    }
  }

  // Include the root instances even when their key was refused: pinning an id
  // with no cache entry is harmless and keeps the contract simple.
  for (const inst of instances) {
    if (!walk.keys.has(inst.doc_id)) walk.keys.set(inst.doc_id, null)
  }
  return { hashes, docIds: [...walk.keys.keys()].sort(), complete }
}
