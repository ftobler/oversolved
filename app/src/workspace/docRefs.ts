// The one table of document fields that name another workspace entry, and the
// read, rewrite and cache-closure operations built on it. The document text is
// the only truth for a reference: manifest edges are derived from these fields,
// an id remap rewrites them in place, and cache keys walk them recursively.

import { parse as parseYaml } from 'yaml'
import { MAX_SUBASSEMBLY_DEPTH } from '@/kernel/assemblyBundle'
import { closureHash } from './contentHash'

export type RefTarget = 'document' | 'file'

export interface RefField {
  kind: string
  // Path relative to the feature object, e.g. `instance.doc_id` for a
  // `part_instance` feature.
  path: readonly string[]
  target: RefTarget
}

// Every feature kind and the field that holds the referenced entry id.
export const REF_FIELDS: readonly RefField[] = [
  { kind: 'part_instance', path: ['instance', 'doc_id'], target: 'document' },
  { kind: 'base_view', path: ['base_view', 'source', 'doc_id'], target: 'document' },
  { kind: 'derive_part', path: ['derive_part', 'source'], target: 'document' },
  { kind: 'import_step', path: ['file_id'], target: 'file' },
]

export interface SpecRefs {
  documents: string[]
  files: string[]
}

// A parsed document spec at the YAML boundary is untyped JSON; one alias keeps
// the loose read in a single place.
export type DocumentSpec = Record<string, unknown>

function isRecord(value: unknown): value is DocumentSpec {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Parse document text into the loose spec record the reference table reads.
// Null means the text is not a YAML mapping, never an empty spec.
export function parseDocumentSpec(text: string): DocumentSpec | null {
  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch {
    return null
  }
  return isRecord(raw) ? raw : null
}

function featuresOf(spec: DocumentSpec): DocumentSpec[] {
  const features = spec.features
  if (!Array.isArray(features)) return []
  return features.filter(isRecord)
}

function parentOf(
  feature: DocumentSpec,
  path: readonly string[],
): DocumentSpec | undefined {
  let cursor: DocumentSpec = feature
  for (const segment of path.slice(0, -1)) {
    const next = cursor[segment]
    if (!isRecord(next)) return undefined
    cursor = next
  }
  return cursor
}

// Every entry id the spec references, split by whether it names a document or
// a file entry, sorted and deduped.
export function refsInSpec(spec: DocumentSpec): SpecRefs {
  const documents = new Set<string>()
  const files = new Set<string>()
  for (const feature of featuresOf(spec)) {
    for (const field of REF_FIELDS) {
      if (feature.kind !== field.kind) continue
      const parent = parentOf(feature, field.path)
      if (!parent) continue
      const id = parent[field.path[field.path.length - 1]]
      if (typeof id !== 'string' || id.length === 0) continue
      if (field.target === 'document') documents.add(id)
      else files.add(id)
    }
  }
  return { documents: [...documents].sort(), files: [...files].sort() }
}

// Rewrite every reference whose id is in `idMap`. A reference to an id outside
// the map is left as written. Returns true when a field changed, so a caller
// can keep the original text when nothing did.
export function rewriteRefs(
  spec: DocumentSpec,
  idMap: ReadonlyMap<string, string>,
): boolean {
  let changed = false
  for (const feature of featuresOf(spec)) {
    for (const field of REF_FIELDS) {
      if (feature.kind !== field.kind) continue
      const parent = parentOf(feature, field.path)
      if (!parent) continue
      const leaf = field.path[field.path.length - 1]
      const current = parent[leaf]
      if (typeof current !== 'string' || current.length === 0) continue
      const next = idMap.get(current)
      if (next === undefined || next === current) continue
      parent[leaf] = next
      changed = true
    }
  }
  return changed
}

// What a graph closure needs to know about one workspace entry. `kind` is the
// document kind ('part', 'assembly', 'drawing') or 'file'; it is folded into
// the key so byte-identical text under two kinds cannot collide.
export interface DocGraphEntry {
  kind: string
  contentHash: string
  trashed: boolean
}

// The reader closureKey walks: entry metadata by id, and the parsed document
// spec by id. Implementations may cache specs per walk.
export interface DocGraph {
  entry(id: string): DocGraphEntry | null
  spec(id: string): Promise<DocumentSpec | null>
}

// One closure walk's memo. Key entries carry the subtree height so the depth
// cap still holds when a diamond's cached key is reached from a deeper branch;
// depth-limited failures are never memoised because they depend on where the
// walk entered.
export interface ClosureWalk {
  keys: Map<string, ClosureMemoEntry | null>
  specs: Map<string, DocumentSpec | null>
  stack: Set<string>
}

interface ClosureMemoEntry {
  key: string
  height: number
}

interface ClosureOutcome {
  key?: string
  height: number
  depthLimited: boolean
}

export function createClosureWalk(): ClosureWalk {
  return { keys: new Map(), specs: new Map(), stack: new Set() }
}

async function specOf(
  graph: DocGraph,
  docId: string,
  walk: ClosureWalk,
): Promise<DocumentSpec | null> {
  if (walk.specs.has(docId)) return walk.specs.get(docId) ?? null
  let spec: DocumentSpec | null
  try {
    spec = await graph.spec(docId)
  } catch {
    spec = null
  }
  walk.specs.set(docId, spec)
  return spec
}

async function closureOutcome(
  graph: DocGraph,
  docId: string,
  walk: ClosureWalk,
  depth: number,
): Promise<ClosureOutcome> {
  if (depth > MAX_SUBASSEMBLY_DEPTH) return { height: 0, depthLimited: true }
  // A node already on the stack is a cycle: an intrinsic failure, never cached
  // under that node while its own frame is still computing.
  if (walk.stack.has(docId)) return { height: 0, depthLimited: false }
  const memo = walk.keys.get(docId)
  if (memo === null) return { height: 0, depthLimited: false }
  if (memo !== undefined) {
    if (depth + memo.height > MAX_SUBASSEMBLY_DEPTH) return { height: 0, depthLimited: true }
    return { key: memo.key, height: memo.height, depthLimited: false }
  }
  const entry = graph.entry(docId)
  if (!entry || entry.trashed || entry.kind === 'file') {
    walk.keys.set(docId, null)
    return { height: 0, depthLimited: false }
  }
  const spec = await specOf(graph, docId, walk)
  if (!spec) {
    walk.keys.set(docId, null)
    return { height: 0, depthLimited: false }
  }
  const refs = refsInSpec(spec)
  walk.stack.add(docId)
  try {
    const childKeys: string[] = []
    let maxChildHeight = 0
    let depthLimited = false
    let intrinsicFailure = false
    for (const childId of refs.documents) {
      const child = await closureOutcome(graph, childId, walk, depth + 1)
      if (child.key === undefined) {
        if (child.depthLimited) depthLimited = true
        else intrinsicFailure = true
        continue
      }
      childKeys.push(child.key)
      maxChildHeight = Math.max(maxChildHeight, child.height)
    }
    const fileHashes: string[] = []
    for (const fileId of refs.files) {
      const file = graph.entry(fileId)
      if (!file || file.trashed || file.kind !== 'file') intrinsicFailure = true
      else fileHashes.push(file.contentHash)
    }
    if (intrinsicFailure) {
      walk.keys.set(docId, null)
      return { height: 0, depthLimited: false }
    }
    if (depthLimited) return { height: 0, depthLimited: true }
    const height = refs.documents.length === 0 ? 0 : 1 + maxChildHeight
    const key = closureHash(entry.kind, entry.contentHash, childKeys, fileHashes)
    walk.keys.set(docId, { key, height })
    return { key, height, depthLimited: false }
  } finally {
    walk.stack.delete(docId)
  }
}

// The recursive content closure of one document: its kind and content hash plus
// the sorted closures of the documents it references and the sorted content
// hashes of the files it references. Missing, trashed, unparsable or cyclic
// nodes give undefined, and so does every ancestor of one; a cache bypass is
// the honest answer, never a revision fallback. A walk is memoised, so a
// diamond is hashed once.
export async function closureKey(
  graph: DocGraph,
  docId: string,
  walk: ClosureWalk = createClosureWalk(),
): Promise<string | undefined> {
  return (await closureOutcome(graph, docId, walk, 0)).key
}

// The metadata a workspace entry contributes to a DocGraph. EntryMeta fits
// structurally; `trashed` is explicit for providers that list trashed rows too.
export interface DocGraphEntrySource {
  id: string
  kind: string
  docKind?: string
  name?: string
  contentHash?: string
  trashed?: boolean
}

export interface DocGraphEntryRecord {
  kind: string
  text?: string
  name?: string
}

// The workspace-backed DocGraph. Both entry lookups and parsed specs are cached
// per graph instance, and therefore per walk that uses it.
export function workspaceDocGraph(
  entries: readonly DocGraphEntrySource[],
  readEntry: (id: string) => Promise<DocGraphEntryRecord>,
): DocGraph {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const specCache = new Map<string, DocumentSpec | null>()
  return {
    entry(id) {
      const row = byId.get(id)
      if (!row?.contentHash) return null
      const kind = row.kind === 'document' ? (row.docKind ?? 'part') : row.kind
      return { kind, contentHash: row.contentHash, trashed: row.trashed === true }
    },
    async spec(id) {
      if (specCache.has(id)) return specCache.get(id) ?? null
      const row = byId.get(id)
      let parsed: DocumentSpec | null = null
      if (row && row.kind === 'document' && row.trashed !== true) {
        try {
          const record = await readEntry(id)
          if (record && record.kind === 'document') parsed = parseDocumentSpec(record.text ?? '')
        } catch {
          parsed = null
        }
      }
      specCache.set(id, parsed)
      return parsed
    },
  }
}
