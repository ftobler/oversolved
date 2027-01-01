import { docLoadErrorMessage, loadPartDocText } from '@/persistence/docSchema'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { buildBundleViaWorker } from '@/kernel/worker/solverClient'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import type { PartBundle } from '@/kernel/partBundle'
import { refsInSpec } from '@/workspace/docRefs'
import { deriveEdgesOf, workspaceDeriveClosure } from '@/workspace/deriveSources'
import { hashRecord } from '@/workspace/contentHash'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { renderHeadlessBodies, type HeadlessBody } from './headlessRender'

// Build one part's thumbnail from its stored document text, without opening
// an editor: solve in the bundle worker, flatten each PartMesh to a flat body,
// and render through the headless scene. The caller owns the preview store
// write; this function only returns the PNG data URL (or null on any miss).
export async function buildPartThumbnail(
  session: WorkspaceSession,
  entry: EntryMeta,
  entries: readonly EntryMeta[],
): Promise<string | null> {
  try {
    const record = await session.readEntry(entry.id)
    const loaded = loadPartDocText(record.text ?? '', { name: record.name })
    if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
    const spec = { ...loaded.doc, id: entry.id }
    const hash = hashRecord(record)
    const closure = deriveEdgesOf(spec).length > 0
      ? await workspaceDeriveClosure(spec, entry.id, entry.name, entries, id => session.readEntry(id))
      : null
    const fileIds = [...new Set([...refsInSpec(spec).files, ...(closure?.fileIds ?? [])])]
    const missing = fileIdsMissingFromWorker(fileIds)
    let files: Record<string, Uint8Array> | undefined
    if (missing.length > 0) {
      files = {}
      for (const id of missing) {
        let bytes: Uint8Array | undefined
        try {
          bytes = await session.resolveFile(id)
        } catch {
          bytes = undefined
        }
        if (bytes === undefined) {
          try {
            bytes = await getFileRegistry().getBytes(id)
          } catch {
            bytes = undefined
          }
        }
        if (bytes !== undefined) files[id] = bytes
      }
    }
    let bundle: PartBundle | null
    try {
      bundle = closure !== null
        ? await buildBundleViaWorker({ ...spec, id: entry.id }, entry.id, hash, files, closure.sources)
        : await buildBundleViaWorker({ ...spec, id: entry.id }, entry.id, hash, files)
    } catch {
      // The client rejects during the crash cooldown instead of returning null.
      return null
    }
    if (bundle === null || bundle.bodies.length === 0) return null
    const bodies: HeadlessBody[] = bundle.bodies.map(body => ({
      vertices: body.mesh.vertices,
      indices: body.mesh.indices,
      faceIdsPerTriangle: body.mesh.faceIdsPerTriangle,
      edges: body.edges,
      ...(body.hiddenEdges !== undefined && { hiddenEdges: body.hiddenEdges }),
      ...(body.look !== undefined && { look: body.look }),
    }))
    return await renderHeadlessBodies(bodies)
  } catch {
    return null
  }
}
