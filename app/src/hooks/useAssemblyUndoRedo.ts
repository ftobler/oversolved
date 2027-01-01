// The assembly editor's adapter over the module-level Rust session.
//
// The document and both undo stacks live in `assemblyHistory` (one session for
// the page's lifetime, because a drag's pointer-up commit can outlive a
// remount). This hook keeps only the UI side of a coalescing session: the dirty
// flag pin, taken at the first folded edit, and the doc callback the page
// renders from.
//
// Most operations push immediately. A mate or instance editor is a coalescing
// `edit` transaction: typing an offset fires a fold per keystroke, the session
// swallows them, and the close commits exactly one aggregate entry or cancels
// back to the baseline.

import { useCallback, useRef } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import type { AssemblyDoc } from '@/types/cad'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { assemblyHistory } from '@/stores/assemblyHistory'
import { useUnsavedChangesStore, reconcileDirtyAfterRewind, type PinnedDirty } from '@/stores/unsavedChangesStore'
import { assemblyDocEquals } from '@/utils/assemblyMutations'
import { isSessionOpen } from '@/utils/assemblyEditingSubject'
import type { AssemblyUndoLabel } from '@/utils/core/assemblyUndoLabels'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'

export function useAssemblyUndoRedo(
  docRef: React.MutableRefObject<AssemblyDoc | null>,
  setDoc: React.Dispatch<React.SetStateAction<AssemblyDoc | null>>,
  requestSolve: () => void,
) {
  // The dirty-flag pin of the open editor session, or null between sessions.
  // The engine owns the document baseline; this record only remembers what the
  // flag and save count were before the session's first fold, so Cancel can put
  // them back. Pinning here rather than when the editor opened is what makes it
  // right, as a one-shot landing between the open and the first session edit
  // dirties the doc for a reason the cancel has no business undoing.
  const pending = useRef<{ label: AssemblyUndoLabel; dirty: PinnedDirty } | null>(null)

  // Read the session's mirror so the hook re-renders (and tests can assert)
  // exactly as the toolbar does; the engine stays the only writer.
  const undoStack = useAssemblyStore(s => s.undoStack)
  const redoStack = useAssemblyStore(s => s.redoStack)

  const publishDoc = useCallback((doc: AssemblyDoc | null) => {
    docRef.current = doc
    setDoc(doc)
  }, [setDoc, docRef])

  const publishCurrent = useCallback(() => {
    const doc = assemblyHistory.doc()
    if (doc) publishDoc(doc)
    return doc
  }, [publishDoc])

  /** Test-only seam: pin a session without applying an edit, so Cancel/commit
   *  bookkeeping can be exercised on its own. Production reaches the pin through
   *  `mutate`'s first fold. */
  const recordSessionEditForTest = useCallback((_doc: AssemblyDoc | null, label: AssemblyUndoLabel) => {
    if (!_doc || !docRef.current || pending.current) return
    pending.current = {
      label,
      dirty: useUnsavedChangesStore.getState().pinDirty(),
    }
    assemblyHistory.beginEdit(label)
  }, [docRef])

  const commitSession = useCallback(() => {
    const pinned = pending.current
    pending.current = null
    if (!pinned) return
    // The live doc went away (a teardown after a failed load): the pin is
    // dropped rather than committed against a document that no longer exists.
    if (!docRef.current) return
    const pushed = assemblyHistory.commitEdit(pinned.label).pushed
    const doc = publishCurrent()
    if (pushed) return
    // A session that left the doc exactly as it found it records nothing. Each
    // keystroke set the dirty flag on the way through, so reconcile it against
    // the committed doc exactly as the cancel twin does.
    if (doc) {
      reconcileDirtyAfterRewind(pinned.dirty, false, () => stringifyYaml(doc))
    }
  }, [docRef, publishCurrent])

  // Cancel rewinds the WHOLE doc to the engine's baseline. Reverting only the
  // feature whose editor is open under-reverts: the instance editor's position,
  // rotation and fixed controls each bake every non-fixed instance's solved pose
  // into its seed, so the other instances' rewritten seeds would stay in the
  // document with no undo entry to reach them.
  const cancelSession = useCallback(() => {
    const pinned = pending.current
    pending.current = null
    if (!pinned) return
    if (!docRef.current) return
    const before = assemblyHistory.doc()
    const restored = assemblyHistory.cancelEdit()
    if (!restored) return
    const rewound = before === null || !assemblyDocEquals(before, restored)
    publishDoc(restored)
    reconcileDirtyAfterRewind(pinned.dirty, rewound, () => stringifyYaml(restored))
  }, [docRef, publishDoc])

  // Apply one operation and flag the doc dirty. The session's no-op guard
  // already decided whether it changed anything; `false` means no pin and no
  // publish, so a value no-op cannot charge an undo step or a re-render.
  const mutate = useCallback((label: AssemblyUndoLabel, mutation: AssemblyMutationWire): boolean => {
    if (!docRef.current) return false
    const sessionOpen = isSessionOpen(useAssemblyStore.getState().editingSubject)
    // A pin can outlive its editor: setSnapshot force-closes one whose subject
    // vanished from an external doc change without knowing a session was
    // pinned. Resolve that transaction as its own ordered entry instead of
    // folding the next step into a stale baseline.
    if (!sessionOpen && pending.current) commitSession()
    if (assemblyHistory.hasOpenEdit() && (!sessionOpen || !pending.current)) {
      // A transaction from an unmounted hook (or a force-closed editor) has no
      // dirty pin here; resolve it as its own ordered entry before the next
      // step starts from its baseline.
      assemblyHistory.commitEdit()
    }

    if (!sessionOpen) {
      if (!assemblyHistory.oneShot(mutation)) return false
      if (publishCurrent()) useUnsavedChangesStore.getState().setDirty(true)
      return true
    }

    // The pin is taken before the apply's dirty write; a no-op must not pin at
    // all, so capture it and drop it if the engine reports no change.
    const dirty = pending.current ? null : useUnsavedChangesStore.getState().pinDirty()
    let changed: boolean
    try {
      changed = assemblyHistory.fold(label, mutation)
    } catch (error) {
      // The transaction was opened before the refused apply; drop the empty
      // baseline so a later Cancel does not rewind to it.
      if (!pending.current && assemblyHistory.hasOpenEdit()) assemblyHistory.cancelEdit()
      throw error
    }
    if (!changed) {
      // A direct caller can hand a fold a value no-op; the preflight normally
      // rejects it before this point, and the empty transaction it just opened
      // must not outlive the call.
      if (!pending.current && assemblyHistory.hasOpenEdit()) assemblyHistory.cancelEdit()
      return false
    }
    if (!pending.current && dirty) pending.current = { label, dirty }
    if (publishCurrent()) useUnsavedChangesStore.getState().setDirty(true)
    return true
  }, [docRef, publishCurrent, commitSession])

  // A structural one-shot op (rename, reorder, delete, duplicate, visibility)
  // closes the open editor session first, so its own pre-doc is the doc after
  // the session's edits and a later session commit starts from the post-op doc.
  const mutateOneShot = useCallback((_label: AssemblyUndoLabel, mutation: AssemblyMutationWire): boolean => {
    if (!docRef.current) return false
    if (pending.current) commitSession()
    if (!assemblyHistory.oneShot(mutation)) return false
    if (publishCurrent()) useUnsavedChangesStore.getState().setDirty(true)
    return true
  }, [docRef, publishCurrent, commitSession])

  // A structural command over several instances (Hide/Show on a selection, Show
  // all parts): one engine group apply, so the history records one entry and one
  // undo reverts every instance. The pending session closes first for the same
  // reason mutateOneShot does.
  const mutateOneShotGroup = useCallback((mutations: readonly AssemblyMutationWire[]): boolean => {
    if (!docRef.current || mutations.length === 0) return false
    if (pending.current) commitSession()
    if (!assemblyHistory.oneShotGroup([...mutations])) return false
    if (publishCurrent()) useUnsavedChangesStore.getState().setDirty(true)
    return true
  }, [docRef, publishCurrent, commitSession])

  const applyUndoRedo = useCallback((direction: 'undo' | 'redo') => {
    // An undo mid-edit first lands the session as its own entry, so the undo
    // reverts exactly the editor's edits. A remount loses the dirty pin but not
    // the engine transaction; resolve that one too before reading availability,
    // or an edit on an otherwise empty stack would be dropped as "nothing to
    // undo".
    if (pending.current) commitSession()
    assemblyHistory.resolveEdit()
    const available = direction === 'undo' ? assemblyHistory.canUndo() : assemblyHistory.canRedo()
    // An empty stack is a no-op that leaves the open editor alone.
    if (!available) return
    if (!docRef.current) return
    useAssemblyStore.getState().closeEditor()
    const moved = direction === 'undo' ? assemblyHistory.undo() : assemblyHistory.redo()
    if (!moved) return
    useUnsavedChangesStore.getState().setDirty(true)
    useAssemblyStore.getState().resetTransientInteractionState()
    publishCurrent()
    // The store still holds the post-drag solved scene, so the viewport would
    // render the dragged pose until this solve re-bakes the restored doc.
    requestSolve()
  }, [docRef, publishCurrent, requestSolve, commitSession])

  const handleUndo = useCallback(() => { applyUndoRedo('undo') }, [applyUndoRedo])
  const handleRedo = useCallback(() => { applyUndoRedo('redo') }, [applyUndoRedo])

  return {
    undoStack,
    redoStack,
    recordSessionEditForTest,
    commitSession,
    cancelSession,
    mutate,
    mutateOneShot,
    mutateOneShotGroup,
    handleUndo,
    handleRedo,
  }
}
