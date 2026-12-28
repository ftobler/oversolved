import { useEffect } from 'react'
import { clearWorkerFileIds, dropWorkerFileId } from '@/kernel/worker/workerFiles'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import type { WorkspaceSession } from '@/workspace/session'
import { bumpWorkspaceStoreRevision, subscribeWorkspaceStore } from '@/workspace/storeEvents'
import type { EntryMeta } from '@/workspace/types'

// The content hash rides beside the rev because a Discard in the other tab takes
// a rev back, and the next edit there reaches the same number with other text.
const markOf = (entry: EntryMeta): string =>
  JSON.stringify([entry.rev, entry.contentHash, entry.name, entry.trashed === true])

function sameEntries(known: readonly EntryMeta[], list: readonly EntryMeta[]): boolean {
  if (known.length !== list.length) return false
  const marks = new Map(known.map(entry => [entry.id, markOf(entry)]))
  return list.every(entry => marks.get(entry.id) === markOf(entry))
}

// The solver worker keeps file bytes by id, and a replaced file keeps its id, so
// the next solve has to send it again.
function dropReplacedFiles(known: readonly EntryMeta[], list: readonly EntryMeta[]): void {
  const hashes = new Map(known.map(entry => [entry.id, entry.contentHash]))
  for (const entry of list) {
    if (entry.kind !== 'file' || !hashes.has(entry.id)) continue
    if (hashes.get(entry.id) !== entry.contentHash) dropWorkerFileId(entry.id)
  }
}

function watchReturns(session: WorkspaceSession): () => void {
  let known: readonly EntryMeta[] | null = null
  let closed = false
  let ownWrites = 0
  let checking = false

  // Null is a failed read: nothing is known, so nothing changes and nothing is
  // shown, and the next return asks again.
  const read = async (): Promise<EntryMeta[] | null> => {
    try {
      return await session.listEntries({ includeTrashed: true })
    } catch {
      return null
    }
  }

  const adopt = (list: readonly EntryMeta[]): void => {
    if (known) dropReplacedFiles(known, list)
    else clearWorkerFileIds()
    known = list
  }
  // The worker outlives this page and may hold files replaced since. Forgotten
  // here and not only with the first list, which can fail or land after a solve;
  // the price is one resend per file.
  clearWorkerFileIds()

  // A foreign write this list happens to include is not lost: the own write that
  // asked for it moved the counter as well, and the views read after this did.
  const takeBaseline = async (): Promise<void> => {
    const asked = ownWrites
    const list = await read()
    if (list && !closed && asked === ownWrites) adopt(list)
  }
  let baseline = takeBaseline()

  const lookForForeignWrites = async (): Promise<void> => {
    // An own write can replace the baseline while it is awaited; comparing with
    // the older one would call that write foreign.
    for (let awaited = null as Promise<void> | null; awaited !== baseline;) {
      awaited = baseline
      await awaited
    }
    if (closed) return
    const asked = ownWrites
    const list = await read()
    // An own write overtook this list, which may or may not hold it. The write
    // made every view read again and asked for a new baseline.
    if (!list || closed || asked !== ownWrites) return
    // With no baseline (its read failed) a change cannot be ruled out, and a
    // view that reads once too often costs nothing.
    const moved = known === null || !sameEntries(known, list)
    adopt(list)
    if (moved) bumpWorkspaceStoreRevision('foreign')
  }

  // Visibility and focus often fire together for one return.
  const check = (): void => {
    if (checking) return
    checking = true
    void lookForForeignWrites().finally(() => { checking = false })
  }
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') check()
  }

  const unsubscribe = subscribeWorkspaceStore(origin => {
    if (origin !== 'own') return
    ownWrites++
    baseline = takeBaseline()
  })
  document.addEventListener('visibilitychange', onVisibility)
  // Two windows side by side never change visibility.
  window.addEventListener('focus', check)
  return () => {
    closed = true
    unsubscribe()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('focus', check)
  }
}

// Coming back to a tab looks for what another tab wrote to the open workspace
// meanwhile, and moves the store revision when it finds something. Everything
// that follows the revision then reads again as after a write of this tab.
export function useRefreshOnReturn(): void {
  const session = useWorkspaceSessionStore(s => s.session)
  useEffect(() => (session ? watchReturns(session) : undefined), [session])
}
