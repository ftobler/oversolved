import { useEffect } from 'react'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { subscribeWorkspaceStore } from '@/workspace/storeEvents'

// Keeps an open assembly in step with the documents it references. Every move of
// the workspace revision refreshes the part list; a solve is asked for only when
// referenced content differs from what the last full solve read, so the
// assembly's own save and an edit to an unrelated document solve nothing.
//
// The solve is not an edit: it goes past the mutation funnel, so no undo entry,
// no bake into the seeds and no unsaved mark.
export function useAssemblyWorkspaceFollow(
  refreshPartList: (isCancelled: () => boolean) => void,
  referencesChanged: () => Promise<boolean | null>,
): void {
  useEffect(() => {
    let gone = false
    let comparing = false
    let again = false

    // One comparison at a time. A move during it repeats the read, whose answer
    // replaces the older one unless the workspace could not be read.
    const compare = async (): Promise<void> => {
      if (comparing) {
        again = true
        return
      }
      comparing = true
      let changed = false
      do {
        again = false
        changed = (await referencesChanged()) ?? changed
      } while (again && !gone)
      comparing = false
      if (changed && !gone) useAssemblyStore.getState().requestSolveOrDefer()
    }

    const unsubscribe = subscribeWorkspaceStore(() => {
      refreshPartList(() => gone)
      void compare()
    })
    return () => {
      gone = true
      unsubscribe()
    }
  }, [refreshPartList, referencesChanged])
}
