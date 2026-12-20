// Part export, main-thread side, without React. The editor's export dialog and
// the workspace list's row action both land here, so the two cannot drift on
// which features reach the kernel or where referenced STEP bytes come from.

import { exportViaWorker } from '@/kernel/worker/solverClient'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { resolveFilesSessionFirst } from '@/persistence/fileRegistry/resolve'
import { refsInSpec } from '@/workspace/docRefs'
import { deriveEdgesOf, workspaceDeriveClosure } from '@/workspace/deriveSources'
import type { DerivedSourceRequest } from '@/kernel/derivedSourceTypes'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { docLoadErrorMessage, loadPartDocText } from '@/persistence/docSchema'

import type { TessellationPreset } from '@/kernel/tessellationPresets'

export type GeometryFormat = 'step' | 'stl'

export interface PartExportOptions {
  format: GeometryFormat
  // One body of the part, or null for the compound of all of them. The worker
  // and the drive CLI read this spelling, so it stays the stored one.
  bodyId: string | null
  // A chosen subset of bodies. Non-empty takes precedence over `bodyId`; the
  // worker compounds them into the one requested file.
  bodyIds?: string[] | null
  // STL mesh quality; resolved by the worker through tessellationPresets. STEP
  // ignores it, but the dialog always names the current choice.
  tessellation: TessellationPreset
}

// Structural, so a live WorkspaceSession passes as is. Null means no workspace
// is open and the flat staging registry is the only place bytes can come from.
export interface FileResolver {
  resolveFile(fileId: string): Promise<Uint8Array | undefined>
  listEntries?(): Promise<import('@/workspace/types').EntryMeta[]>
  readEntry?(entryId: string): Promise<import('@/workspace/types').WorkspaceEntry>
}

// The kernel built nothing exportable. Its own type so callers can word it as
// the empty result it is rather than as a crash.
export class EmptyExportError extends Error {
  constructor() {
    super('no solid geometry to export')
    this.name = 'EmptyExportError'
  }
}

export function exportMime(format: GeometryFormat): string {
  return format === 'step' ? 'application/step' : 'model/stl'
}

// The spec the worker builds: the builtins are seeded by the kernel, not solved
// as features, which is what every build path strips them for.
export function partExportSpec(doc: Record<string, unknown>, id?: string): Record<string, unknown> {
  const features = Array.isArray(doc.features)
    ? (doc.features as { id: string }[]).filter(f => !BUILTIN_FEATURE_IDS.has(f.id))
    : []
  return { ...doc, ...(id ? { id } : {}), features }
}

// A stored part's text as a document, through the one loader: the same legacy
// heals the editor's load seam applies run here, so the worker reads only
// `bodies`, never a singular `body`. An empty text is a part that was created
// and never edited. A document the loader refuses throws by field: the export
// callers surface that in their busy banner instead of exporting a half-parsed
// spec.
export function partSpecFromText(text: string): Record<string, unknown> {
  const loaded = loadPartDocText(text)
  if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
  return loaded.doc
}

// Rebuild the part on the worker and serialise it. Only the referenced files
// the live worker generation does not already hold are read from storage.
export async function exportPartBytes(
  spec: Record<string, unknown>,
  options: PartExportOptions,
  resolver: FileResolver | null,
): Promise<Uint8Array> {
  let derivedSources: DerivedSourceRequest[] | undefined
  let closureFileIds: string[] = []
  if (deriveEdgesOf(spec).length > 0 && resolver !== null
    && typeof resolver.listEntries === 'function' && typeof resolver.readEntry === 'function') {
    try {
      const entries = await resolver.listEntries()
      const docId = typeof spec.id === 'string' ? spec.id : ''
      const name = entries.find(entry => entry.id === docId)?.name ?? docId
      const closure = await workspaceDeriveClosure(spec, docId, name, entries, id => resolver.readEntry!(id))
      if (closure.sources.length > 0) derivedSources = closure.sources
      closureFileIds = closure.fileIds
    } catch {
      // A read failure leaves the derive red in the export build, not hidden.
    }
  }
  const fileIds = fileIdsMissingFromWorker([...new Set([...refsInSpec(spec).files, ...closureFileIds])])
  const files = fileIds.length ? await resolveFilesSessionFirst(resolver, getFileRegistry(), fileIds) : undefined
  const bytes = derivedSources !== undefined
    ? await exportViaWorker(spec, options, files, derivedSources)
    : await exportViaWorker(spec, options, files)
  if (!bytes) throw new EmptyExportError()
  return bytes
}
