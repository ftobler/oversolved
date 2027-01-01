import { getPreviewStore } from '@/persistence/previewStore'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { buildPartThumbnail } from './buildPartThumbnail'
import { buildAssemblyThumbnail } from './buildAssemblyThumbnail'
import {
  bumpHeadlessPreviewGeneration,
  currentHeadlessPreviewGeneration,
  previewChains,
  previewInFlight,
  resetHeadlessPreviewQueueState,
} from './headlessPreviewState'

export { bumpHeadlessPreviewGeneration } from './headlessPreviewState'

// Best-effort fill-missing preview writer for workspace tiles. The queue runs
// without any editor mounted and never touches the document or throws: every
// failure leaves the tile on its placeholder.

function inScope(entry: EntryMeta): boolean {
  return !entry.trashed
    && entry.kind === 'document'
    && (entry.docKind === 'part' || entry.docKind === 'assembly')
}

export async function ensureHeadlessPreview(
  workspace: string,
  entry: EntryMeta,
  session: WorkspaceSession,
  generation?: number,
): Promise<void> {
  try {
    if (await getPreviewStore().get(workspace, entry.id) !== undefined) return
  } catch {
    // An unreadable store cannot answer "is there one already"; skip the write
    // rather than risk replacing a preview we could not see.
    return
  }
  try {
    if (entry.trashed || entry.kind !== 'document') return
    if (generation !== undefined && currentHeadlessPreviewGeneration(workspace) !== generation) return
    let dataUrl: string | null = null
    if (entry.docKind === 'part') {
      const entries = await session.listEntries()
      dataUrl = await buildPartThumbnail(session, entry, entries)
    } else if (entry.docKind === 'assembly') {
      dataUrl = await buildAssemblyThumbnail(session, entry)
    } else {
      return
    }
    const image = dataUrl?.split(',')[1]
    if (!image) return
    await getPreviewStore().putIfAbsent(workspace, entry.id, image)
  } catch {
    // A preview is derived data: losing one costs a re-render, never a document.
  }
}

export function ensureHeadlessPreviews(
  workspace: string,
  entries: readonly EntryMeta[],
  session: WorkspaceSession,
): Promise<void> {
  const generation = bumpHeadlessPreviewGeneration(workspace)
  const seen = new Set<string>()
  const jobs = entries.filter(entry => {
    if (!inScope(entry)) return false
    const key = `${workspace}\0${entry.id}`
    if (seen.has(key) || previewInFlight.has(key)) return false
    seen.add(key)
    return true
  })
  const previous = previewChains.get(workspace) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(async () => {
    for (const entry of jobs) {
      if (currentHeadlessPreviewGeneration(workspace) !== generation) break
      const key = `${workspace}\0${entry.id}`
      if (previewInFlight.has(key)) continue
      previewInFlight.add(key)
      try {
        await ensureHeadlessPreview(workspace, entry, session, generation)
      } finally {
        previewInFlight.delete(key)
      }
    }
  })
  previewChains.set(workspace, next)
  void next.finally(() => {
    if (previewChains.get(workspace) === next) previewChains.delete(workspace)
  })
  return next
}

export function resetHeadlessPreviewQueueForTest(): void {
  resetHeadlessPreviewQueueState()
}
