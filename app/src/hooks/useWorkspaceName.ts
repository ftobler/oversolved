import { useEffect, useState, useSyncExternalStore } from 'react'
import { readWorkspaceMeta } from '@/workspace/idbCarrier'
import { getName, seedName } from '@/workspace/nameCache'
import { subscribeWorkspaceStore, workspaceStoreRevision } from '@/workspace/storeEvents'

// The open workspace's display name, for the breadcrumb's middle crumb. The
// name cache answers first, so a route the app has already named paints its
// crumb synchronously and never shows the placeholder; on a miss one meta read
// fills it in, re-read on every store mutation so a rename reaches the trail
// without the page knowing it happened.
//
// The returned name is gated on the workspace it was read for, the same guard
// usePreview uses: during the render where the route changes, the previous
// workspace's name is still in state, and returning it would flash the wrong
// name in the trail before the new read lands. The cache lookup is keyed by the
// workspace in hand, so it cannot bypass that gate.
export function useWorkspaceName(workspace: string | undefined): string | undefined {
  const revision = useSyncExternalStore(subscribeWorkspaceStore, workspaceStoreRevision)
  const [state, setState] = useState<{ workspace: string | undefined; name: string | undefined }>(
    { workspace: undefined, name: undefined },
  )
  const cached = workspace === undefined ? undefined : getName(workspace)

  useEffect(() => {
    if (!workspace) return
    let cancelled = false
    readWorkspaceMeta(workspace)
      .then(meta => {
        if (cancelled) return
        // Warm every later mount of this workspace, including the cold deep
        // link that just paid for the read. Only a live read seeds: a read the
        // next revision superseded must not overwrite the newer name.
        if (meta?.name !== undefined) seedName(workspace, meta.name)
        setState({ workspace, name: meta?.name })
      })
      // A workspace whose meta cannot be read still gets a trail; the crumb
      // shows its placeholder rather than the whole header failing, and its id
      // stays in the crumb's title.
      .catch(() => { if (!cancelled) setState({ workspace, name: undefined }) })
    return () => { cancelled = true }
  }, [workspace, revision])

  if (cached !== undefined) return cached
  return state.workspace === workspace ? state.name : undefined
}
