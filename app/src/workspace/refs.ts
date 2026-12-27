import { MAX_SUBASSEMBLY_DEPTH } from '@/kernel/assemblyBundle'
import type { EntryReferrer } from './errors'
import type { ReferenceEdges, WorkspaceTree } from './types'

export interface ResolvedEdge {
  from: string
  to: string
  resolved: boolean
}

// An edge carries no kind. Whether an assembly may reference an assembly is a
// mutation-site policy (A7, C3's I8), not a shape the format can express.
export function addReference(tree: WorkspaceTree, from: string, to: string): void {
  const current = tree.manifest.references[from] ?? []
  tree.manifest.references[from] = [...new Set([...current, to])].sort()
}

export function removeReference(tree: WorkspaceTree, from: string, to: string): void {
  const current = tree.manifest.references[from]
  if (!current) return
  const next = current.filter(id => id !== to)
  if (next.length === 0) delete tree.manifest.references[from]
  else tree.manifest.references[from] = next
}

export function referencesOf(tree: WorkspaceTree, from: string): string[] {
  return [...(tree.manifest.references[from] ?? [])]
}

export function referentsOf(tree: WorkspaceTree, to: string): string[] {
  const out: string[] = []
  for (const [from, targets] of Object.entries(tree.manifest.references)) {
    if (targets.includes(to)) out.push(from)
  }
  return out.sort()
}

// The entries of `among` (id -> name) that use `id` in any of the given edge
// maps, by name. Which entries count is the caller's rule: the live ones block a
// delete or a purge, the trashed ones only have to be named.
export function referrersAmong(
  among: ReadonlyMap<string, string>,
  id: string,
  ...edges: ReadonlyArray<ReferenceEdges | undefined>
): EntryReferrer[] {
  return [...among]
    .filter(([from]) => edges.some(map => map?.[from]?.includes(id)))
    .map(([from, name]) => ({ id: from, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// What restoring `id` brings back: the entry first, then every trashed entry it
// needs, all levels down. The walk also passes through live entries, since one
// of those can hold a trashed reference of its own. Empty when `id` is not in
// the trash. The visited set is what ends a reference cycle.
export function trashedClosure(references: ReferenceEdges, trash: readonly string[], id: string): string[] {
  const trashed = new Set(trash)
  if (!trashed.has(id)) return []
  const seen = new Set<string>([id])
  // A Set iterates members added during the loop, so it is its own queue.
  for (const from of seen) {
    for (const to of references[from] ?? []) seen.add(to)
  }
  return [...seen].filter(entry => trashed.has(entry))
}

// A dangling edge is a legal format state (C3's manifest-less mint branch
// produces them), so this reports instead of throwing and never reads content.
export function resolveReferences(tree: WorkspaceTree): ResolvedEdge[] {
  const edges: ResolvedEdge[] = []
  for (const from of Object.keys(tree.manifest.references).sort()) {
    for (const to of tree.manifest.references[from]) {
      edges.push({ from, to, resolved: tree.manifest.entries[to] !== undefined })
    }
  }
  return edges
}

/**
 * The reference path from `candidate` down to `host`, or null when `host` is not
 * reachable from `candidate`. This is the cycle rule for placing an assembly:
 * `candidate` already reaching `host` means a new `host -> candidate` edge would
 * close the loop. Self is the zero-length path (`[host]`).
 *
 * Breadth-first with a visited set rather than a recursive walk: a hand-edited
 * workspace can already hold a cycle, and a path through it must terminate
 * rather than overflow the stack.
 */
export function cyclePath(references: ReferenceEdges, host: string, candidate: string): string[] | null {
  if (candidate === host) return [host]
  const parent = new Map<string, string>()
  const seen = new Set<string>([candidate])
  const queue: string[] = [candidate]
  while (queue.length > 0) {
    const from = queue.shift()!
    for (const to of references[from] ?? []) {
      if (seen.has(to)) continue
      seen.add(to)
      parent.set(to, from)
      if (to === host) {
        const path: string[] = [host]
        let at = host
        while (at !== candidate) {
          at = parent.get(at)!
          path.push(at)
        }
        return path.reverse()
      }
      queue.push(to)
    }
  }
  return null
}

/** True when placing `candidate` inside `host` would make `host` reach itself. */
export function wouldCreateCycle(references: ReferenceEdges, host: string, candidate: string): boolean {
  return cyclePath(references, host, candidate) !== null
}

export const UNNAMED_ASSEMBLY_LABEL = 'an unnamed assembly'

/**
 * The circular-assembly refusal sentence for a cycle path. Names come from
 * `nameOf`; a member with no known name reads "an unnamed assembly" rather
 * than printing its document id.
 */
export function circularAssemblyRefusal(
  hostId: string,
  candidateId: string,
  path: readonly string[],
  nameOf?: (docId: string) => string | undefined,
): string {
  const knownName = (id: string): string | undefined => {
    const name = nameOf?.(id)
    return name !== undefined && name !== '' ? name : undefined
  }
  const names = path.map(id => (id === hostId ? 'this assembly' : (knownName(id) ?? UNNAMED_ASSEMBLY_LABEL)))
  const candidate = knownName(candidateId) ?? (candidateId === hostId ? 'this assembly' : UNNAMED_ASSEMBLY_LABEL)
  return `Adding ${candidate} would make a circular assembly: ${names.join(' > ')}`
}

/** Why placing `candidateId` inside or onto `hostId` is refused, or undefined
 *  when it is legal. `references` is the workspace's live reference graph and
 *  the optional lookups give display names and document kinds; ids never
 *  appear in the returned sentence. */
export type SourceHostKind = 'assembly' | 'drawing' | 'derive'

export interface SourceGraph {
  references: ReferenceEdges
  kindOf?: (docId: string) => string | null | undefined
  nameOf?: (docId: string) => string | undefined
}

function sourceName(graph: SourceGraph, docId: string, fallback: string): string {
  const name = graph.nameOf?.(docId)
  return name !== undefined && name !== '' ? name : fallback
}

function sourceKindPhrase(kind: string): string {
  return kind === 'assembly' ? 'an assembly'
    : kind === 'drawing' ? 'a drawing'
      : kind === 'part' ? 'a part'
        : kind === 'file' ? 'a file'
          : `a ${kind}`
}

/** Longest path below a candidate in the reference graph, bounded by the
 *  visited set so a pre-existing cycle cannot recurse forever. */
function deriveDepth(references: ReferenceEdges, id: string, visiting = new Set<string>()): number {
  if (visiting.has(id)) return 0
  visiting.add(id)
  let height = 0
  for (const child of references[id] ?? []) {
    height = Math.max(height, 1 + deriveDepth(references, child, visiting))
  }
  visiting.delete(id)
  return height
}

// The shared reference guard: the picker's disabled reason and each mutation
// layer's refusal ask this one function. Assembly keeps its cycle rule; derive
// adds the part-source and derive-cycle rules.
export function sourceRefusal(
  kind: SourceHostKind,
  hostId: string,
  candidateId: string,
  graph: SourceGraph,
): string | undefined {
  const name = (id: string, fallback = 'this part') => sourceName(graph, id, fallback)
  if (kind === 'derive') {
    if (candidateId === '') return 'a derive needs a source part'
    if (candidateId === hostId) {
      return `${name(hostId)} cannot derive itself`
    }
  }
  if (kind === 'derive' || kind === 'drawing') {
    const candidateKind = graph.kindOf?.(candidateId)
    if (candidateKind !== undefined && candidateKind !== null) {
      if (kind === 'derive' && candidateKind !== 'part') {
        const candidate = name(candidateId, 'the source')
        return `${candidate} is ${sourceKindPhrase(candidateKind)}, not a part; ` +
          'a derive source must be a part document'
      }
      if (kind === 'drawing' && candidateKind !== 'part' && candidateKind !== 'assembly') {
        const candidate = name(candidateId, 'the source')
        return `${candidate} is ${sourceKindPhrase(candidateKind)}, not a part or assembly; ` +
          'a drawing source must be a part or assembly'
      }
    }
  }
  const path = cyclePath(graph.references, hostId, candidateId)
  if (kind === 'derive' && deriveDepth(graph.references, candidateId) + 1 > MAX_SUBASSEMBLY_DEPTH) {
    return `deriving ${name(candidateId, candidateId)} would make the derive closure deeper than ${MAX_SUBASSEMBLY_DEPTH}`
  }
  if (path === null) return undefined
  if (kind === 'assembly') {
    return circularAssemblyRefusal(hostId, candidateId, path, graph.nameOf)
  }
  if (path.length <= 1) {
    const candidate = name(candidateId, 'this document')
    return `${candidate} cannot reference itself`
  }
  const candidate = name(candidateId, path[0] ? path[0] : 'the source')
  if (kind === 'derive') {
    if (path.length === 2) {
      return `${candidate} derives this part; deriving ${candidate} would be circular`
    }
    const chain = path.slice(0, -1).map(id => name(id, id)).join(' derives ')
    return `${chain}, which derives this part; deriving ${candidate} would be circular`
  }
  const names = path.map(id => (id === hostId ? 'this drawing' : name(id, id)))
  return `Adding ${candidate} would make a circular drawing: ${names.join(' > ')}`
}

export function canonicalizeReferences(edges: ReferenceEdges): ReferenceEdges {
  const out: ReferenceEdges = {}
  for (const from of Object.keys(edges).sort()) {
    const targets = [...new Set(edges[from])].sort()
    if (targets.length > 0) out[from] = targets
  }
  return out
}
