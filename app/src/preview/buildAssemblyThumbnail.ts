import { docLoadErrorMessage, loadAssemblyDocText, loadPartDocText } from '@/persistence/docSchema'
import {
  clearRelayHandlers,
  setRelayHandlers,
  solveAssemblyViaWorker,
} from '@/kernel/worker/anchorSolverClient'
import { buildBundleViaWorker } from '@/kernel/worker/solverClient'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import type { DerivedSourceRequest } from '@/kernel/derivedSourceTypes'
import { refsInSpec } from '@/workspace/docRefs'
import { deriveEdgesOf, workspaceDeriveClosure } from '@/workspace/deriveSources'
import { assemblySolveInputs } from '@/utils/assemblySolveInputs'
import { partSpecs } from '@/utils/assemblySolveInput'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { currentHeadlessPreviewGeneration } from './headlessPreviewState'
import { renderHeadlessMeshes, type HeadlessMesh } from './headlessRender'

// Build one assembly's thumbnail from its stored document, without opening an
// editor: register the anchor worker's relay handlers, solve the assembly, then
// draw only the bodies whose instance is visible. Relay handlers are a single
// global slot shared with the assembly editor, so the relay phase is serialized
// across every workspace and wrapped in an ownership token; a lost-ownership
// build never clears handlers an editor registered after it.
let relayQueue: Promise<void> = Promise.resolve()

function withGlobalRelayLock<T>(run: () => Promise<T>): Promise<T> {
  const next = relayQueue.then(run, run)
  relayQueue = next.then(() => {}, () => {})
  return next
}

/** Test seam: drop the module-level relay queue after an unfinished test. */
export function resetAssemblyThumbnailRelayQueueForTest(): void {
  relayQueue = Promise.resolve()
}

export async function buildAssemblyThumbnail(
  session: WorkspaceSession,
  entry: EntryMeta,
): Promise<string | null> {
  const generation = currentHeadlessPreviewGeneration(session.workspace)
  return withGlobalRelayLock(async () => {
    try {
      if (currentHeadlessPreviewGeneration(session.workspace) !== generation) return null
      const record = await session.readEntry(entry.id)
      const loaded = loadAssemblyDocText(record.text ?? '', { name: record.name })
      if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
      const doc = loaded.doc
      if (currentHeadlessPreviewGeneration(session.workspace) !== generation) return null

      const relayToken = setRelayHandlers({
        partDocContent: async (docId) => {
          const partRecord = await session.readEntry(docId)
          if (partRecord.kind !== 'document') throw new Error(`Not a part document: ${docId}`)
          const partLoaded = loadPartDocText(partRecord.text ?? '', { name: partRecord.name })
          if (!partLoaded.ok) throw new Error(docLoadErrorMessage(partLoaded.error))
          return partLoaded.doc
        },
        buildBundle: async (docId, contentHash, spec) => {
          let derivedSources: DerivedSourceRequest[] | undefined
          let closureFileIds: string[] = []
          if (deriveEdgesOf(spec).length > 0) {
            try {
              const entries = await session.listEntries()
              const name = entries.find(row => row.id === docId)?.name ?? docId
              const closure = await workspaceDeriveClosure(
                spec, docId, name, entries, id => session.readEntry(id),
              )
              if (closure.sources.length > 0) derivedSources = closure.sources
              closureFileIds = closure.fileIds
            } catch {
              // A list/read failure leaves the closure empty: the derive goes red
              // on the host part instead of hiding the workspace failure.
            }
          }
          const allFileIds = [...new Set([...refsInSpec(spec).files, ...closureFileIds])]
          const fileIds = fileIdsMissingFromWorker(allFileIds)
          let files: Record<string, Uint8Array> | undefined
          if (fileIds.length > 0) {
            files = {}
            for (const id of fileIds) {
              const bytes = await session.resolveFile(id)
              if (bytes) files[id] = bytes
            }
          }
          return derivedSources !== undefined
            ? buildBundleViaWorker({ ...spec, id: docId }, docId, contentHash, files, derivedSources)
            : buildBundleViaWorker({ ...spec, id: docId }, docId, contentHash, files)
        },
      })

      let response: Awaited<ReturnType<typeof solveAssemblyViaWorker>>
      try {
        const inputs = await assemblySolveInputs(session, doc, { rootId: entry.id })
        // WorkspaceView unmounting into an assembly editor bumps this generation
        // after the editor reclaims the relay slot; stop before the final solve.
        if (currentHeadlessPreviewGeneration(session.workspace) !== generation) return null
        response = await solveAssemblyViaWorker(
          entry.id, inputs.parts, inputs.hashes, inputs.mates, false, inputs.docIds,
        )
      } finally {
        clearRelayHandlers(relayToken)
      }
      if (response === null) return null
      const status = response.payload.status
      if (status && (status.verdict === 'failed' || status.verdict === 'unavailable')) return null

      const visible = new Map(partSpecs(doc).map(spec => [spec.handle, spec.visible !== false]))
      const meshes: HeadlessMesh[] = []
      for (const [handle, payloadMeshes] of Object.entries(response.payload.bodies)) {
        if (visible.get(handle) !== true) continue
        for (const mesh of payloadMeshes) {
          meshes.push({
            vertices: mesh.vertices,
            indices: mesh.indices,
            faceIdsPerTriangle: mesh.faceIdsPerTriangle,
            edges: mesh.edges,
            ...(mesh.hiddenEdges !== undefined && { hiddenEdges: mesh.hiddenEdges }),
            ...(mesh.look !== undefined && { look: mesh.look }),
          })
        }
      }
      return await renderHeadlessMeshes(meshes)
    } catch {
      return null
    }
  })
}
