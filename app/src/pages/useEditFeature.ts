import { useState, useCallback } from 'react'
import type { PartFeature, PartDoc } from '@/types/cad'
import { errorResult, type Result } from '@/session/result'
import { editorState } from '@/stores/editorState'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useSectionStore } from '@/stores/sectionStore'
import { firstEmptyPickField } from '@/pages/firstPickField'
import { endEditExitSolve } from '@/session/editExitSolve'

const SKETCH_KINDS = new Set(['sketch', 'plane'])

interface UseEditFeatureInput {
  features: PartFeature[]
  builtInIds: Set<string>
  startEditSession: (suppressUndo: boolean) => void
  commitEditSession: () => void
  cancelEditSession: () => void
  docRef: React.MutableRefObject<PartDoc | null>
  // The session-bound solve: entering and leaving an edit must count toward the
  // scheduler's pending/idle state like every other solve.
  requestSolve: () => void
  clearPlaneSelection?: () => void
}

interface ResetOpts {
  // Set when the UI reset is a mid-transition step inside enterEditFeature's
  // own close-then-open (see below): the activePickField slot it would
  // otherwise null already belongs to the feature about to open, not the one
  // being closed.
  keepPlaneSelection?: boolean
}

export interface UseEditFeatureReturn {
  editingFeatureId: string | null
  editForcedVisible: Set<string>
  dropEditDialog: () => void
  resetEditState: (opts?: ResetOpts) => void
  enterEditFeature: (featureId: string, suppressUndo?: boolean) => Result | undefined
  commitEditFeature: () => void
  cancelEditFeature: () => void
  exitEditFeature: () => void
  enterEditSketch: (featureId: string) => Result | undefined
  exitEditSketch: () => void
  clearEditingFeature: () => void
}

/** The one voice for "you cannot open a suppressed feature's editor". */
function suppressedEditRefusal(feature: PartFeature): Result {
  return errorResult('refused', `${feature.label || 'This feature'} is suppressed. Unsuppress it to edit.`)
}

function computePickBoundary(
  features: PartFeature[],
  featureId: string,
  builtInIds: Set<string>,
): number | null {
  const feature = features.find(f => f.id === featureId)
  if (!feature || SKETCH_KINDS.has(feature.kind)) return null
  const nonBuiltIns = features.filter(f => !builtInIds.has(f.id))
  const idx = nonBuiltIns.findIndex(f => f.id === featureId)
  return idx >= 0 ? idx : null
}

export function useEditFeature({
  features,
  builtInIds,
  startEditSession,
  commitEditSession,
  cancelEditSession,
  docRef,
  requestSolve,
  clearPlaneSelection,
}: UseEditFeatureInput): UseEditFeatureReturn {
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const [editForcedVisible, setEditForcedVisible] = useState<Set<string>>(new Set())

  // The value dialog belongs to the edit it was opened in. Every edit exit
  // drops it and its placement bookkeeping before the session commit/cancel
  // runs, in the undo teardown's order: clearPlacementState first so the commit
  // cannot carry a half-open placement, then closeDialog. Never call the
  // dialog's onCancel here: a placement cancel issues its own mutation, which
  // must not land after (or race) the session commit. The dialog writes every
  // valid draft live into its gesture, so a sketch OK banks the last valid
  // draft with that gesture and a sketch Cancel drops it with the session.
  const dropEditDialog = useCallback(() => {
    useSketchEditorStore.getState().clearPlacementState()
    useSketchUiStore.getState().closeDialog()
  }, [])

  // Everything an edit owns in the UI, dropped without touching the doc. Split
  // out of the exit path because undo/redo needs the same reset but brings its
  // own doc and its own single re-solve.
  const resetEditState = useCallback((opts?: ResetOpts) => {
    if (clearPlaneSelection && !opts?.keepPlaneSelection) clearPlaneSelection()
    // A press flag that outlived its press (a handler that threw before its
    // click, a torn-down editor) must not suppress the next ordinary commit.
    endEditExitSolve()
    const store = editorState.getState()
    setEditForcedVisible(new Set())
    store.setEditingFeatureId(null)
    store.setPickBoundary(null)
    // Entering an edit pins the bar just after the edited feature; leaving it
    // returns the bar to where the user parked it (null = end of stack). This
    // reads the PRE-undo doc when reached through applyUndoRedo's teardown; the
    // undo path re-clamps and re-sets the position from the restored entry after
    // this returns, so the transient value here is intentionally overwritten.
    // Normal exits (commitEditFeature, cancelEditFeature) rely on it directly.
    store.setRollbackPosition(docRef.current?.rollback ?? null)
  }, [docRef, clearPlaneSelection])

  // One-open-editor discipline (the same rule assembly-session-hygiene enforces
  // for the assembly editor, `AssemblyEditor.tsx`'s closeOpenEditor): every
  // caller that asks to open a feature's edit session while a DIFFERENT one is
  // still open -- the FeatureTree Edit button, plane-on-face, anything else --
  // closes the open one FIRST, committing it into its own undo entry. Nesting
  // used to only failLoud-and-clobber the outer snapshot in prod; now it
  // cannot happen at all, because every path funnels through this one function.
  const enterEditFeature = useCallback((featureId: string, suppressUndo = true): Result | undefined => {
    const idx = features.findIndex(f => f.id === featureId)
    if (idx < 0) return
    const feature = features[idx]
    // A suppressed feature has no solved geometry, so its editor would show
    // the stored seed and lie about the document. Refuse by name here, the one
    // entry every gesture funnels through (tree pencil, double-click, page
    // callers), rather than relying on the disabled button alone.
    if (feature.suppressed === true) return suppressedEditRefusal(feature)
    const activeEditingId = editorState.getState().editingFeatureId
    if (activeEditingId !== null && activeEditingId !== featureId) {
      dropEditDialog()
      commitEditSession()
      // activePickField can already be targeting the feature we are about to
      // open below (plane-on-face arms it on the newly-created sketch before
      // this runs), so only drop it when it belongs to something else. It is
      // consumed synchronously by the enter that follows in this same call,
      // so there is no window for a stale value to leak.
      const pickField = useSketchEditorStore.getState().activePickField
      // resetEditState does not itself re-solve -- only the tail of this
      // function does -- so closing the old editor and opening this one
      // together cost exactly one solve, not two.
      resetEditState({ keepPlaneSelection: pickField?.featureId === featureId })
    }
    startEditSession(suppressUndo)
    const store = editorState.getState()
    const pickBoundary = computePickBoundary(features, featureId, builtInIds)
    // activeSketchFeatureId is not written here: the page's derived effect is
    // its single writer, and entering this edit already moved the fields that
    // effect derives from (editingFeatureId, rollback, forced visibility).
    store.setRollbackPosition(idx + 1)
    store.setPickBoundary(pickBoundary)
    store.setEditingFeatureId(featureId)
    setEditForcedVisible(new Set([featureId]))
    // An empty first pick field is the only next step the editor offers, so it
    // opens armed exactly as the add path arms it. Arming cancels a section pick
    // and replaces any other armed field, so a section or bug-report pick the
    // user has standing wins: merely opening an editor never cancels their
    // gesture.
    const firstEmpty = firstEmptyPickField(feature)
    if (firstEmpty !== undefined
      && editorState.getState().activePickField === null
      && !useSectionStore.getState().picking) {
      editorState.getState().setActivePickField({ featureId, ...firstEmpty })
    }
    requestSolve()
  }, [features, builtInIds, startEditSession, commitEditSession, resetEditState, requestSolve, dropEditDialog])

  const _exitEditCleanup = useCallback(() => {
    resetEditState()
    requestSolve()
  }, [resetEditState, requestSolve])

  const commitEditFeature = useCallback(() => {
    dropEditDialog()
    commitEditSession()
    _exitEditCleanup()
  }, [dropEditDialog, commitEditSession, _exitEditCleanup])

  // Reset before cancelling: cancelEditSession re-solves the snapshot it
  // restores, and the edit-mode rollback/pick_boundary would truncate that
  // payload to the edited feature. The dialog drops first, ahead of the cancel.
  const cancelEditFeature = useCallback(() => {
    dropEditDialog()
    resetEditState()
    cancelEditSession()
  }, [dropEditDialog, cancelEditSession, resetEditState])

  const exitEditFeature = useCallback(() => {
    commitEditFeature()
  }, [commitEditFeature])

  // The toolbar follows the open edit (pages/usePartToolbarMode.ts), so opening
  // the session is the whole switch: clearing editingFeatureId on the way out
  // is what puts the toolbar back.
  const enterEditSketch = useCallback((featureId: string): Result | undefined => {
    // A suppressed sketch must not open an editor, and with it the Sketch tab.
    const feature = features.find(f => f.id === featureId)
    if (feature?.suppressed === true) return suppressedEditRefusal(feature)
    return enterEditFeature(featureId, false)  // sketch: don't suppress undo
  }, [features, enterEditFeature])

  const exitEditSketch = useCallback(() => {
    commitEditFeature()  // sketch exits always commit
  }, [commitEditFeature])

  const clearEditingFeature = useCallback(() => {
    editorState.getState().setEditingFeatureId(null)
  }, [])

  return {
    editingFeatureId,
    editForcedVisible,
    dropEditDialog,
    resetEditState,
    enterEditFeature,
    commitEditFeature,
    cancelEditFeature,
    exitEditFeature,
    enterEditSketch,
    exitEditSketch,
    clearEditingFeature,
  }
}
