import type { AssemblyDoc } from '@/types/cad'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { partInstances } from '@/utils/assemblyMutations'
import { assemblyHashes, workspaceAssemblySource } from '@/kernel/assemblyGraph'
import {
  createCompositeMemo,
  resolveSubassemblyBundles,
  type CompositeMemo,
  type CompositeResolution,
} from '@/kernel/assemblyComposite'
import { solveAssemblyViaWorker } from '@/kernel/worker/anchorSolverClient'
import type { PartInputSpec } from '@/kernel/worker/solverProtocol'
import type { MateSpec } from '@/kernel/solveAssembly'
import { mateSpecs, partSpecs } from './assemblySolveInput'

// The one workspace-backed assembly input reader shared by the browser hook
// and the headless thumbnail builder. The editor keeps its own hash caches and
// passes the index it read; a headless caller lets the helper read it.

export interface WorkspaceSolveIndex {
  // Doc id -> bundle key, recursively covering parts and sub-assemblies.
  hashes: Record<string, string>
  // Every document id the closure walk visited; pinned in the bundle cache for
  // the solve so the working set never evicts itself.
  docIds: string[]
  // The entry list is what decides part vs assembly for the recursive walk, so
  // it travels with the hashes instead of being fetched a second time.
  entries: EntryMeta[]
}

export interface AssemblySolveInputs {
  parts: PartInputSpec[]
  hashes: Record<string, string>
  mates: MateSpec[]
  docIds: string[]
}

export interface AssemblySolveInputOptions {
  index?: WorkspaceSolveIndex
  memo?: CompositeMemo
  rootId?: string
  onResolution?: (resolution: CompositeResolution, resolutionMs: number) => void
}

export async function currentWorkspaceIndex(
  session: WorkspaceSession | null,
  doc: AssemblyDoc,
): Promise<WorkspaceSolveIndex> {
  if (!session) return { hashes: {}, docIds: [], entries: [] }
  try {
    const entries = await session.listEntries()
    const graph = workspaceAssemblySource(entries, id => session.readEntry(id))
    const { hashes, docIds } = await assemblyHashes(partInstances(doc), graph)
    return { hashes, docIds, entries }
  } catch {
    // Store unreachable: no hashes means every document bypasses the cache and
    // cold-rebuilds uncached. Never fall back to a revision key.
    return { hashes: {}, docIds: [], entries: [] }
  }
}

export async function assemblySolveInputs(
  session: WorkspaceSession | null,
  doc: AssemblyDoc,
  options: AssemblySolveInputOptions = {},
): Promise<AssemblySolveInputs> {
  const index = options.index ?? await currentWorkspaceIndex(session, doc)
  const mates = mateSpecs(doc)
  if (!session) {
    options.onResolution?.({ overrides: {}, failures: {} }, 0)
    return { parts: partSpecs(doc), hashes: index.hashes, mates, docIds: index.docIds }
  }
  const graph = workspaceAssemblySource(index.entries, id => session.readEntry(id))
  const memo = options.memo ?? createCompositeMemo()
  const started = performance.now()
  const resolution = await resolveSubassemblyBundles(doc, {
    kindOf: (docId) => {
      const entry = graph.entry(docId)
      if (!entry || entry.trashed) return undefined
      return entry.kind === 'assembly' ? 'assembly' : 'part'
    },
    readAssembly: graph.readAssembly,
    contentHashOf: docId => graph.entry(docId)?.contentHash,
    nameOf: docId => index.entries.find(entry => entry.id === docId)?.name,
    hashes: index.hashes,
    memo,
    solve: async (docId, childParts, childMates) => {
      const child = await solveAssemblyViaWorker(
        docId, childParts, index.hashes, childMates, false, index.docIds,
      )
      return child ? child.payload : null
    },
  }, new Set(options.rootId !== undefined ? [options.rootId] : []))
  const resolutionMs = performance.now() - started
  options.onResolution?.(resolution, resolutionMs)
  const baseParts = partSpecs(doc)
  const parts = Object.keys(resolution.overrides).length === 0
    ? baseParts
    : baseParts.map(part => (
      resolution.overrides[part.handle] === undefined
        ? part
        : { ...part, bundle: resolution.overrides[part.handle] }
    ))
  return { parts, hashes: index.hashes, mates, docIds: index.docIds }
}
