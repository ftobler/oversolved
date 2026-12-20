// The main-thread derive closure: every source document a part's derive
// features reach, in dependency order (a source's own sources before it), plus
// the file ids those sources import. The same walk carries a stack so a cycle
// landed by a zip import or a parallel edit becomes a named red on the derive
// rather than unbounded recursion.

import type { DerivedSourceRequest } from '@/kernel/derivedSourceTypes'
import { MAX_SUBASSEMBLY_DEPTH } from '@/kernel/assemblyBundle'
import {
  closureKey, refsInSpec, workspaceDocGraph,
  type DocGraphEntryRecord, type DocGraphEntrySource, type DocumentSpec,
} from './docRefs'

export interface DeriveSourceNode {
  name: string
  kind: string | null
  trashed: boolean
  spec: DocumentSpec | null
}

export interface DeriveSourceResolver {
  node(id: string): Promise<DeriveSourceNode | null>
  key(id: string, spec: DocumentSpec | null): Promise<string | undefined>
}

export interface DeriveClosure {
  sources: DerivedSourceRequest[]
  fileIds: string[]
}

export interface DeriveEdge {
  id: string
  label?: string
}

/** Every derive source edge a spec's features name, in feature order. */
export function deriveEdgesOf(spec: DocumentSpec): DeriveEdge[] {
  const features = spec.features
  if (!Array.isArray(features)) return []
  const edges: DeriveEdge[] = []
  const seen = new Set<string>()
  for (const feature of features) {
    if (typeof feature !== 'object' || feature === null || Array.isArray(feature)) continue
    const row = feature as DocumentSpec
    if (row.kind !== 'derive_part') continue
    const sub = row.derive_part
    if (typeof sub !== 'object' || sub === null || Array.isArray(sub)) continue
    const source = (sub as DocumentSpec).source
    if (typeof source !== 'string' || source === '' || seen.has(source)) continue
    seen.add(source)
    const label = typeof row.label === 'string' && row.label.trim() !== '' ? row.label.trim() : undefined
    edges.push({ id: source, ...(label !== undefined && { label }) })
  }
  return edges
}

function deriveSourceIdsOf(spec: DocumentSpec): DeriveEdge[] {
  return deriveEdgesOf(spec)
}

function kindPhrase(kind: string): string {
  return kind === 'assembly' ? 'an assembly'
    : kind === 'drawing' ? 'a drawing'
      : kind === 'part' ? 'a part'
        : kind === 'file' ? 'a file'
          : `a ${kind}`
}

/**
 * Walk the host spec's derive sources depth-first, appending each source after
 * its own sources. A repeated id closes a derive cycle and gives the source
 * that reaches it the `circular derive: A, B, A` sentence; the depth cap and a
 * non-part source are refused by name too. A source whose closure key cannot be
 * computed is left keyless so the derive reads as a missing source.
 */
export async function collectDeriveSources(
  hostSpec: DocumentSpec,
  hostId: string | null,
  hostName: string,
  resolver: DeriveSourceResolver,
): Promise<DeriveClosure> {
  const records = new Map<string, DerivedSourceRequest>()
  const order: string[] = []
  const done = new Set<string>()
  const fileIds = new Set<string>()

  const ensureRecord = (docId: string, name?: string): DerivedSourceRequest => {
    let record = records.get(docId)
    if (record === undefined) {
      const fallback = name !== undefined && name !== '' ? name : docId
      record = { docId, ...(fallback !== '' ? { name: fallback } : {}) }
      records.set(docId, record)
    } else if (record.name === undefined && name !== undefined && name !== '') {
      record.name = name
    }
    return record
  }

  const finish = (docId: string): void => {
    if (done.has(docId)) return
    done.add(docId)
    order.push(docId)
  }

  const visit = async (
    docId: string,
    depth: number,
    stackIds: readonly string[],
    stackNames: readonly string[],
    featureLabel?: string,
  ): Promise<void> => {
    if (done.has(docId)) return
    if (depth > MAX_SUBASSEMBLY_DEPTH) {
      const record = ensureRecord(docId, featureLabel)
      record.error = `the derive closure is deeper than ${MAX_SUBASSEMBLY_DEPTH}`
      delete record.key
      delete record.spec
      finish(docId)
      return
    }
    const node = await resolver.node(docId)
    const nodeName = node?.name !== undefined && node.name !== '' ? node.name : undefined
    const name = nodeName ?? (featureLabel !== undefined && featureLabel !== '' ? featureLabel : undefined)
    const record = ensureRecord(docId, name)
    if (node === null || node.trashed) {
      record.error = `the source part ${record.name ?? docId} is not in this workspace`
      delete record.key
      delete record.spec
      finish(docId)
      return
    }
    if (node.kind !== null && node.kind !== 'part') {
      record.error = `${record.name ?? 'The source'} is ${kindPhrase(node.kind)}, not a part; ` +
        'a derive source must be a part document'
      delete record.key
      delete record.spec
      finish(docId)
      return
    }
    if (node.spec === null) {
      delete record.key
      delete record.spec
      finish(docId)
      return
    }
    const spec = node.spec
    record.spec = spec
    for (const fileId of refsInSpec(spec).files) fileIds.add(fileId)
    const children = deriveSourceIdsOf(spec)
    const nextIds = [...stackIds, docId]
    const nextNames = [...stackNames, record.name ?? docId]
    let childError: string | undefined
    for (const child of children) {
      const childId = child.id
      if (nextIds.includes(childId)) {
        const at = nextIds.indexOf(childId)
        const cycle = [...nextNames.slice(at), nextNames[at]]
        record.error ??= `circular derive: ${cycle.join(', ')}`
        continue
      }
      await visit(childId, depth + 1, nextIds, nextNames, child.label)
      const childRecord = records.get(childId)
      if (childRecord?.error !== undefined) childError ??= childRecord.error
    }
    if (record.error === undefined && childError !== undefined) record.error = childError
    if (record.error !== undefined) {
      delete record.key
      delete record.spec
      finish(docId)
      return
    }
    const key = await resolver.key(docId, spec)
    if (key !== undefined) record.key = key
    else delete record.key
    finish(docId)
  }

  const hostStackIds = hostId !== null && hostId !== '' ? [hostId] : []
  const hostStackNames = hostId !== null && hostId !== '' ? [hostName !== '' ? hostName : hostId] : []
  const hostFeatures = Array.isArray(hostSpec.features) ? hostSpec.features : []
  for (const feature of hostFeatures) {
    if (typeof feature !== 'object' || feature === null || Array.isArray(feature)) continue
    const row = feature as DocumentSpec
    if (row.kind !== 'derive_part') continue
    const sub = row.derive_part
    if (typeof sub !== 'object' || sub === null || Array.isArray(sub)) continue
    const sourceId = (sub as DocumentSpec).source
    if (typeof sourceId !== 'string' || sourceId === '') continue
    const label = typeof row.label === 'string' && row.label.trim() !== '' ? row.label.trim() : undefined
    if (hostId !== null && hostId === sourceId) {
      const record = ensureRecord(sourceId, label ?? hostName)
      record.error = `circular derive: ${[...hostStackNames, hostStackNames[0]].join(', ')}`
      delete record.key
      delete record.spec
      finish(sourceId)
      continue
    }
    await visit(sourceId, 1, hostStackIds, hostStackNames, label)
  }

  const sources = order
    .map(docId => records.get(docId))
    .filter((request): request is DerivedSourceRequest => request !== undefined)
  return { sources, fileIds: [...fileIds].sort() }
}

/** The workspace-backed resolver for one solve. Entries are the editor's live
 *  entry list; specs and closure keys come from the shared doc graph. */
export function workspaceDeriveResolver(
  entries: readonly DocGraphEntrySource[],
  readEntry: (id: string) => Promise<DocGraphEntryRecord>,
  names: ReadonlyMap<string, string> = new Map(),
): DeriveSourceResolver {
  const graph = workspaceDocGraph(entries, readEntry)
  const byId = new Set(entries.map(entry => entry.id))
  const nameById = new Map(entries.map(entry => [entry.id, entry.name]))
  return {
    async node(id) {
      if (!byId.has(id)) return null
      const entry = graph.entry(id)
      if (entry === null) return null
      const row = entries.find(candidate => candidate.id === id)
      const kind = row?.kind === 'document' ? (row.docKind ?? 'part') : (row?.kind ?? entry.kind)
      const spec = entry.trashed ? null : await graph.spec(id)
      return {
        name: names.get(id) ?? nameById.get(id) ?? id,
        kind,
        trashed: entry.trashed,
        spec,
      }
    },
    key: (id) => closureKey(graph, id),
  }
}

/** The host part's derive source closure against the open workspace. */
export async function workspaceDeriveClosure(
  hostSpec: DocumentSpec,
  hostId: string | null,
  hostName: string,
  entries: readonly DocGraphEntrySource[],
  readEntry: (id: string) => Promise<DocGraphEntryRecord>,
): Promise<DeriveClosure> {
  const names = new Map<string, string>()
  for (const entry of entries as ReadonlyArray<DocGraphEntrySource & { name?: string }>) {
    if (entry.name !== undefined && entry.name !== '') names.set(entry.id, entry.name)
  }
  return collectDeriveSources(hostSpec, hostId, hostName, workspaceDeriveResolver(entries, readEntry, names))
}

/**
 * The drive's in-process derive binding check: every source named by the host
 * or by a bound source must be bound, and bound sources may not form a derive
 * cycle. Null when the binding is complete. The error names the missing ids or
 * the cycle path, matching the workspace closure walk's wording.
 */
export function deriveBindingRefusal(
  host: object,
  sources: ReadonlyMap<string, object>,
): string | null {
  const unbound = new Set<string>()
  const done = new Set<string>()
  const stack: string[] = []

  const walk = (spec: object): string | null => {
    for (const edge of deriveEdgesOf(spec as DocumentSpec)) {
      if (!sources.has(edge.id)) {
        unbound.add(edge.id)
        continue
      }
      if (stack.includes(edge.id)) {
        const at = stack.indexOf(edge.id)
        return `circular derive: ${[...stack.slice(at), edge.id].join(', ')}`
      }
      if (done.has(edge.id)) continue
      stack.push(edge.id)
      const nested = walk(sources.get(edge.id)!)
      stack.pop()
      if (nested !== null) return nested
      done.add(edge.id)
    }
    return null
  }

  const cycle = walk(host)
  if (cycle !== null) return cycle
  if (unbound.size === 0) return null
  const bound = [...sources.keys()].sort()
  return `the part references unbound derive source(s): ${[...unbound].sort().join(', ')}; `
    + `bound sources: ${bound.join(', ') || 'none'}. Bind each doc_id with the call's \`sources\` argument.`
}
