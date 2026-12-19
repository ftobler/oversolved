// The one table of document fields that name another workspace entry, and the
// read and rewrite operations built on it. The document text is the only truth
// for a reference: manifest edges are derived from these fields, and an id
// remap rewrites them in place.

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
  { kind: 'import_step', path: ['file_id'], target: 'file' },
]

export interface SpecRefs {
  documents: string[]
  files: string[]
}

// A parsed document spec at the YAML boundary is untyped JSON; one alias keeps
// the loose read in a single place.
type DocumentSpec = Record<string, unknown>

function isRecord(value: unknown): value is DocumentSpec {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
