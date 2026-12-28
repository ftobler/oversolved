// A workspace-level revision counter, so a UI can re-read after any write. The
// store emits on open, close and every mutating verb; phase E's dirty/subscription
// surfaces consume it the way the feature row consumes fileRegistry events.
//
// The counter lives in one tab. A write in another tab reaches it only when this
// tab looks for one on coming back (hooks/useRefreshOnReturn.ts), and that move
// is named foreign: most views only re-read and do not care, but what describes
// the work of this tab must not take it for a write of its own.
export type StoreWriteOrigin = 'own' | 'foreign'

let revision = 0
let ownRevision = 0
const listeners = new Set<(origin: StoreWriteOrigin) => void>()

export function workspaceStoreRevision(): number {
  return revision
}

// The part of the counter this tab's own writes moved.
export function ownWorkspaceStoreRevision(): number {
  return ownRevision
}

export function bumpWorkspaceStoreRevision(origin: StoreWriteOrigin = 'own'): void {
  revision++
  if (origin === 'own') ownRevision++
  for (const listener of listeners) listener(origin)
}

export function subscribeWorkspaceStore(listener: (origin: StoreWriteOrigin) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
