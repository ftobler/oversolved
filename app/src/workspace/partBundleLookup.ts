// Shared part-document bundle lookup and manifest loader.
//
// The assembly solve relay, the insert and rebind pickers, and the STEP writers
// all need the same thing: turn a workspace part document into its cached
// PartBundle and list its parts. The content hash is the recursive closureKey,
// so a part_style rename re-keys the cache, and the IndexedDb bundle cache is
// shared with the solve. An in-flight memo collapses concurrent requests for the
// same content so an insert does not build twice.

import { loadPartDocText } from '@/persistence/docSchema'
import { deriveEdgesOf, workspaceDeriveClosure } from '@/workspace/deriveSources'
import { closureKey, parseDocumentSpec, refsInSpec, workspaceDocGraph, type DocumentSpec } from '@/workspace/docRefs'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { buildBundleViaWorker } from '@/kernel/worker/solverClient'
import { bundleCacheGet, bundleCachePut } from '@/kernel/bundleCache'
import type { PartBundle } from '@/kernel/partBundle'
import { partRefsFromBundle, type PartRef } from '@/utils/partRefs'
import type { WorkspaceEntry } from '@/workspace/types'

/** The workspace session reads the loader needs; `WorkspaceSession` satisfies it. */
export interface PartBundleSession {
  listEntries(): Promise<import('@/workspace/types').EntryMeta[]>
  readEntry(id: string): Promise<WorkspaceEntry>
  resolveFile(id: string): Promise<Uint8Array | undefined>
}

/** Build one part bundle through the OCC worker, resolving derive sources and
 *  files on the main thread first. Shared with `useAssemblySolve`'s relay. */
export async function buildPartBundleViaWorker(
  session: PartBundleSession | null,
  docId: string,
  contentHash: string,
  spec: DocumentSpec,
  entries?: readonly import('@/workspace/types').EntryMeta[],
): Promise<PartBundle> {
  let derivedSources: import('@/kernel/derivedSourceTypes').DerivedSourceRequest[] | undefined
  let closureFileIds: string[] = []
  if (session && deriveEdgesOf(spec).length > 0) {
    try {
      const list = entries ?? await session.listEntries()
      const name = list.find(entry => entry.id === docId)?.name ?? docId
      const closure = await workspaceDeriveClosure(
        spec, docId, name, list, id => session.readEntry(id),
      )
      if (closure.sources.length > 0) derivedSources = closure.sources
      closureFileIds = closure.fileIds
    } catch {
      // A list/read failure leaves the closure empty: the derive goes red on
      // the host part instead of hiding the workspace failure.
    }
  }
  const allFileIds = [...new Set([...refsInSpec(spec).files, ...closureFileIds])]
  const fileIds = fileIdsMissingFromWorker(allFileIds)
  let files: Record<string, Uint8Array> | undefined
  if (fileIds.length) {
    files = {}
    for (const id of fileIds) {
      const bytes = session
        ? await session.resolveFile(id)
        : await getFileRegistry().getBytes(id)
      if (bytes) files[id] = bytes
    }
  }
  const bundle = derivedSources !== undefined
    ? await buildBundleViaWorker({ ...spec, id: docId }, docId, contentHash, files, derivedSources)
    : await buildBundleViaWorker({ ...spec, id: docId }, docId, contentHash, files)
  if (bundle === null) throw new Error(`bundle build failed for ${docId} hash ${contentHash}`)
  return bundle
}

export interface LoadedPartBundle {
  docId: string
  contentHash: string
  spec: DocumentSpec
  bundle: PartBundle
  refs: PartRef[]
}

const memo = new Map<string, Promise<LoadedPartBundle>>()

// The open workspace session, registered from the store so this core module
// stays free of store imports. A caller with its own session passes it directly.
let activeSession: (() => PartBundleSession | null) | null = null

export function registerPartBundleSessionSource(source: (() => PartBundleSession | null) | null): void {
  activeSession = source
}

/** The loaded bundle and part refs for one workspace part document. Named
 *  errors cover a missing document, an unreadable document and a failed build. */
export async function loadPartBundle(
  docId: string,
  sessionOverride?: PartBundleSession | null,
): Promise<LoadedPartBundle> {
  const session = sessionOverride ?? activeSession?.() ?? null
  if (!session) throw new Error('No workspace is open')
  const entry = await session.readEntry(docId)
  if (entry.kind !== 'document') throw new Error(`Not a part document: ${docId}`)
  const loaded = loadPartDocText(entry.text ?? '', { name: entry.name })
  if (!loaded.ok) throw new Error(`Cannot read part document ${docId}`)
  const spec = parseDocumentSpec(entry.text ?? '')
  if (spec === null) throw new Error(`Cannot read part document ${docId}`)
  const entries = await session.listEntries()
  const graph = workspaceDocGraph(entries, id => session.readEntry(id))
  const key = await closureKey(graph, docId)
  if (key === undefined) throw new Error(`Cannot key part document ${docId}`)
  const memoKey = `${docId}\u0000${key}`
  const pending = memo.get(memoKey)
  if (pending !== undefined) return pending
  const work = (async (): Promise<LoadedPartBundle> => {
    let bundle = await bundleCacheGet(docId, key, { touch: true })
    if (!bundle || !bundle.bodies.every(mesh => mesh.entityAnchors)) {
      bundle = await buildPartBundleViaWorker(session, docId, key, spec, entries)
      try {
        await bundleCachePut(bundle)
      } catch {
        // A cache put failure still leaves the in-solve/share memo holding the
        // freshly built bundle.
      }
    }
    return {
      docId,
      contentHash: key,
      spec,
      bundle,
      refs: partRefsFromBundle(bundle, spec),
    }
  })()
  memo.set(memoKey, work)
  try {
    return await work
  } catch (e) {
    memo.delete(memoKey)
    throw e
  }
}

/** The part list of one workspace part document through the shared loader. */
export async function loadPartRefs(
  docId: string,
  sessionOverride?: PartBundleSession | null,
): Promise<PartRef[]> {
  return (await loadPartBundle(docId, sessionOverride)).refs
}

/** Test seam: drop the in-flight memo. */
export function clearPartBundleLookupMemo(): void {
  memo.clear()
}
