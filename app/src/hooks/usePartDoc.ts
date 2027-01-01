import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PartDoc, Mutation, SketchData } from '@/types/cad'
import { useDocumentState } from '@/hooks/useDocumentState'
import { useSolver } from '@/hooks/useSolver'
import { createDocSession, type DocSession, type SessionJournalSink } from '@/session/DocSession'
import { editExitOwnsSolve } from '@/session/editExitSolve'
import { faceBoundaryLookup } from '@/picking/partDispatchCallbacks'
import type { Result, SessionFailure } from '@/session/result'
import type { SolveOptions, SolveOutcome } from '@/session/SolveScheduler'
import { cloneDocForUndo } from '@/utils/yamlMutations/undoSnapshot'
import { removedProjectionsNotice, type EmptyProjectionRemoval, type RemovedProjection } from '@/utils/yamlMutations/emptyProjections'
import { MutationRefusal } from '@/utils/yamlMutations/helpers'
import { createWorkerSolveScheduler, type ReSolveFn } from '@/session/workerSolveScheduler'
import { failLoud } from '@/stores/stateInvariants'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { editorState, clampRollback } from '@/stores/editorState'
import { usePartEditorStore } from '@/stores/partEditorStore'

export { BUILTIN_FEATURE_DEFAULTS, BUILTIN_FEATURE_IDS } from '@/hooks/useDocumentState'

// The pinned refusal messages, transcribed from the pre-session hook: the
// session returns neutral error codes and this adapter is the part editor's
// voice, so the existing guard suites keep pinning the exact text.
const LEGACY_FAILURE_MESSAGES: Partial<Record<SessionFailure['code'], string>> = {
  'preview-already-open': '[usePartDoc] startPreviewMode called while a preview is already active (nested preview not supported)',
  'preview-over-session': '[usePartDoc] startPreviewMode called while an edit session is active (a session owns the document until commit or cancel)',
  'edit-already-open': '[usePartDoc] startEditSession called while an edit session is already active (nested edit session not supported)',
  'rollback-unsynced': '[usePartDoc] set_rollback dispatched with the rollback store not pre-synced',
}

// The toolbar and the debug panel read `entry.mutation`; every session push
// stores the mutation behind the label, and this is the belt-and-braces carrier
// for a history entry that predates one (the contract suite's synthetic pushes).
const labelCarrier = (label: string): Mutation => ({ type: 'preview_commit', description: label })

type StackEntry = { doc: PartDoc; mutation: Mutation }

// The solve ownership of one apply: a draft committed by the feature edit's
// OK / Cancel press must not request a solve of its own, because the exit's
// re-solve is the one solve for that press.
const sessionExecuteOptions = () => (editExitOwnsSolve() ? { suppressSolve: true } : undefined)

export function usePartDoc(uuid: string | undefined, { solveOnLoad = true, onFirstSolve, workspace, journal, onRefusal, onProjectionsRemoved, precheckMutation }: { solveOnLoad?: boolean; onFirstSolve?: () => void; workspace?: string; journal?: SessionJournalSink; onRefusal?: (message: string) => void; onProjectionsRemoved?: (notice: string) => void; precheckMutation?: (mutation: Mutation, doc: PartDoc | null) => string | null } = {}) {
  const reSolveRef = useRef<ReSolveFn | null>(null)
  // Set by the page: the transient editor state that does not live in the
  // session (forced visibility, sketch-editor selection/pick, popovers, panel
  // mode). The adapter runs it on the engine's teardown event.
  const undoTeardownRef = useRef<(() => void) | null>(null)
  // The in-session half: a move that stayed inside an open sketch tears nothing
  // down, so only the transients the restored doc invalidated are swept.
  const inSessionUndoRef = useRef<(() => void) | null>(null)

  // The load path solves through the session, not the raw solver: the ref is
  // filled with the session's requestSolve once the session exists.
  const solveRef = useRef<(() => unknown) | null>(null)

  const {
    doc, setDoc, docRef, docName,
    loading, error, setError,
    loadFailure, setLoadFailure,
    proceed, clearProceed,
    saveDoc, renameDoc, cloneDoc,
  } = useDocumentState(uuid, solveRef, { solveOnLoad, workspace })

  // The solver state the session reads through its ports. The setters land via
  // effects because useSolver is called after the session; a mutation only runs
  // from an event, by which time both refs are filled.
  const solveResultsRef = useRef<Record<string, SketchData>>({})
  const setSolveResultsRef = useRef<((next: Record<string, SketchData>) => void) | null>(null)
  const validationRef = useRef<unknown>(null)
  const partsRef = useRef<unknown>(null)

  // One session per mounted editor, created lazily on first render. Its ports
  // read the refs and stores live, so the captured closures never go stale.
  // The refs reach createDocSession only inside those ports; the session calls
  // them from event paths and never during render, which the refs rule cannot
  // see through the object literal.
  // eslint-disable-next-line react-hooks/refs -- the ports below are called by the session's event paths only
  const [session] = useState<DocSession>(() => createDocSession({
    cloneDoc: cloneDocForUndo,
    doc: {
      get: () => docRef.current,
      set: next => {
        docRef.current = next
        setDoc(next)
      },
    },
    solve: createWorkerSolveScheduler(() => reSolveRef.current),
    solveResults: {
      get: () => solveResultsRef.current,
      set: next => setSolveResultsRef.current?.(next),
    },
    editorFacts: () => {
      const store = editorState.getState()
      return { editingFeatureId: store.editingFeatureId, rollbackPosition: store.rollbackPosition }
    },
    dirtyFacts: () => {
      const store = useUnsavedChangesStore.getState()
      return { dirty: store.dirty, saves: store.saves, savedHash: store.savedHash }
    },
    docId: uuid ?? null,
    getValidation: () => validationRef.current,
    getParts: () => partsRef.current,
    // The face a projection is added from is the one the viewport picked, so
    // the member ids come from the live body registry.
    projectionBoundary: faceBoundaryLookup,
    // The sink is captured once: it only exists in dev/test builds and the page
    // builds it with an empty dependency list, so it is stable for this mount
    // (a document switch remounts the editor and this session with it).
    ...(journal && { journal }),
  }))

  const clearStashForSolved = useCallback((featureIds: string[]) => {
    session.clearStashForSolved(featureIds)
  }, [session])

  // The solver write-back port: the session's one non-recording doc write.
  const solveWriteBack = useMemo(() => ({
    applyDerived: (derived: PartDoc, baseVersion: number, removal: EmptyProjectionRemoval['mutation'] | null) =>
      session.applyDerived(derived, baseVersion, false, removal),
    docVersion: () => session.docVersion(),
    emptyProjectionPolicy: () => session.emptyProjectionPolicy(),
    // The solve that found the empty rows still describes them, so the shorter
    // document is solved again before a warning can name a row that is gone.
    onProjectionsRemoved: (removed: readonly RemovedProjection[]) => {
      onProjectionsRemoved?.(removedProjectionsNotice(removed))
      void session.requestSolve()
    },
  }), [session, onProjectionsRemoved])

  // The session-bound solve every non-mutation path uses (load, edit enter and
  // exit, Rebuild, Clear cache). useSolver's own reSolve stays behind the
  // scheduler, so these requests count toward pending/idle.
  const requestSolve = useCallback((opts?: SolveOptions): Promise<SolveOutcome> | null =>
    session.requestSolve(opts), [session])

  const {
    solveResults, sketchFrames, setSolveResults, bodies, pickBodies, pickStateReady,
    generation, measureSet,
    solving, solveError, setSolveError,
    featureTimings, reSolve,
    releaseStaleWorldHold,
    validation,
  } = useSolver(
    uuid,
    { onFirstSolve, onSolveApplied: clearStashForSolved },
    docRef,
    setDoc,
    solveWriteBack,
  )

  useEffect(() => { reSolveRef.current = reSolve }, [reSolve])
  useEffect(() => { solveRef.current = requestSolve }, [requestSolve])
  useEffect(() => { solveResultsRef.current = solveResults }, [solveResults])
  useEffect(() => { setSolveResultsRef.current = setSolveResults }, [setSolveResults])
  useEffect(() => { validationRef.current = validation }, [validation])
  useEffect(() => { partsRef.current = bodies }, [bodies])

  // The session is the store; every event bumps its version, so the hook
  // re-renders through useSyncExternalStore. The move events also perform the
  // editor writes the old engine did inline.
  const subscribe = useCallback((onStoreChange: () => void) => {
    return session.subscribe(event => {
      if (event.type === 'transactionsDropped') {
        // The page callback runs FIRST so it can still read which feature was
        // being edited; closing the store's editor fields here keeps this the
        // complete "abandon the editor" unit. (The history-restore half of the
        // old undo writes moved into the store's restoreHistory below.)
        undoTeardownRef.current?.()
        editorState.getState().setEditingFeatureId(null)
        editorState.getState().setPickBoundary(null)
        // A dead move ended the edit but requests no solve, so the held frame
        // has nothing left to resolve it. Every other teardown is followed by a
        // restore solve, which owns the transition and must keep holding.
        if (event.deadMove) releaseStaleWorldHold?.()
      } else if (event.type === 'historyRestored') {
        // The store owns the rollback/edit FSM: it clamps the bar to the
        // restored doc and brings the consumed editor down, so the adapter does
        // no UI writes on this path beyond the dirty flag. A move that stayed
        // inside the open sketch keeps its editor: only the transients the
        // restored doc invalidated are swept, and the store re-derives the bar.
        if (event.inSession) {
          inSessionUndoRef.current?.()
          editorState.getState().restoreHistoryInSession(event.entry.doc)
        } else {
          editorState.getState().restoreHistory(event.entry.doc)
        }
        useUnsavedChangesStore.getState().setDirty(true)
      }
      onStoreChange()
    })
  }, [session, releaseStaleWorldHold])

  const getSnapshot = useCallback(() => session.version(), [session])
  const version = useSyncExternalStore(subscribe, getSnapshot)

  // A save landing moves the live facts; the session's dirty override (if any)
  // has done its job and the store flag decides again.
  useEffect(() => {
    let saves = useUnsavedChangesStore.getState().saves
    return useUnsavedChangesStore.subscribe(state => {
      if (state.saves !== saves) {
        saves = state.saves
        session.noteSaved()
      }
    })
  }, [session])

  // Mirror exactly the decision a session call just made, once. A no-op call
  // makes no decision, so the store is left untouched and an external write
  // (the workspace seam) cannot be clobbered by a stale override.
  const mirrorDirty = useCallback(() => {
    const decision = session.takeDirtyDecision()
    if (decision !== null) useUnsavedChangesStore.getState().setDirty(decision)
  }, [session])

  const reportFailure = useCallback((result: SessionFailure) => {
    failLoud(LEGACY_FAILURE_MESSAGES[result.code] ?? `[usePartDoc] ${result.message}`)
  }, [])

  // Returns the session Result so a command spec can report the ids its
  // mutation created; null is the no-document no-op, exactly the old guard. An
  // applier refusal is an Error (a reorder that would invert a projection's
  // order, a source that cannot resolve): it becomes a failure Result so the
  // editor voices it and the document keeps its previous state.
  //
  // A refusal applies nothing, so it requests no solve. If the add path had
  // just closed an editor, the frame it held has nothing left to resolve it,
  // and the release is the only way back to a model (the guard keeps a live
  // exit solve holding).
  const handleMutation = useCallback((m: Mutation): Result | null => {
    setSolveError(null)
    // No document yet: a silent no-op, exactly as the old funnel's null guard.
    if (!session.getDoc()) return null
    const precheck = precheckMutation?.(m, session.getDoc())
    if (precheck !== null && precheck !== undefined) {
      onRefusal?.(precheck)
      return { ok: false, code: 'refused', message: precheck }
    }
    let result: Result
    try {
      result = session.execute(m, sessionExecuteOptions())
    } catch (e) {
      if (!(e instanceof MutationRefusal)) throw e
      onRefusal?.(e.message)
      releaseStaleWorldHold?.()
      return { ok: false, code: 'refused', message: e.message }
    }
    if (!result.ok) {
      releaseStaleWorldHold?.()
      reportFailure(result)
    } else if (result.noOp) {
      // A refused creator applies nothing either, so it starts no solve.
      releaseStaleWorldHold?.()
    }
    mirrorDirty()
    return result
  }, [session, setSolveError, reportFailure, mirrorDirty, onRefusal, precheckMutation, releaseStaleWorldHold])

  const commitMutationGroup = useCallback((ms: Mutation[]) => {
    setSolveError(null)
    if (!session.getDoc() || ms.length === 0) return
    for (const m of ms) {
      const precheck = precheckMutation?.(m, session.getDoc())
      if (precheck !== null && precheck !== undefined) {
        onRefusal?.(precheck)
        return
      }
    }
    let result: Result
    try {
      result = session.executeGroup(ms, sessionExecuteOptions())
    } catch (e) {
      if (!(e instanceof MutationRefusal)) throw e
      onRefusal?.(e.message)
      releaseStaleWorldHold?.()
      return
    }
    if (!result.ok) {
      releaseStaleWorldHold?.()
      reportFailure(result)
    } else if (result.noOp) {
      releaseStaleWorldHold?.()
    }
    mirrorDirty()
  }, [session, setSolveError, reportFailure, mirrorDirty, onRefusal, precheckMutation, releaseStaleWorldHold])

  const findTransaction = useCallback((kind: 'preview' | 'edit' | 'placement'): string | null =>
    session.transactions().find(txn => txn.kind === kind)?.id ?? null, [session])

  const startPreviewMode = useCallback((originalDoc: PartDoc) => {
    const result = session.begin('preview', { baseline: originalDoc })
    if (!result.ok) reportFailure(result)
  }, [session, reportFailure])

  const commitPreview = useCallback((mutation: Mutation) => {
    const id = findTransaction('preview')
    if (!id) {
      failLoud('[usePartDoc] commitPreview called with no active preview')
      return
    }
    session.commit(id, { mutation })
    mirrorDirty()
  }, [session, findTransaction, mirrorDirty])

  const cancelPreview = useCallback((): PartDoc | null => {
    const id = findTransaction('preview')
    if (!id) return null
    session.cancel(id)
    mirrorDirty()
    return session.getDoc()
  }, [session, findTransaction, mirrorDirty])

  const startEditSession = useCallback((suppressUndo: boolean) => {
    if (!session.getDoc()) return
    const result = session.begin('edit', { suppressed: suppressUndo })
    if (!result.ok) reportFailure(result)
  }, [session, reportFailure])

  const commitEditSession = useCallback(() => {
    const id = findTransaction('edit')
    if (!id) return
    session.commit(id)
    mirrorDirty()
  }, [session, findTransaction, mirrorDirty])

  const cancelEditSession = useCallback(() => {
    const id = findTransaction('edit')
    if (id) {
      session.cancel(id)
      const restored = session.getDoc()
      if (restored) editorState.getState().setRollbackPosition(clampRollback(restored))
    } else {
      // No session (the add-and-enter pattern sets only editingFeatureId): the
      // exit still re-solves so the viewport is not left on a discarded edit.
      session.refreshSolve()
    }
    mirrorDirty()
  }, [session, findTransaction, mirrorDirty])

  const beginPlacement = useCallback((opts: { adopt?: readonly string[] } = {}) => {
    const opened = session.begin('placement', opts.adopt !== undefined && opts.adopt.length > 0 ? { adopt: opts.adopt } : {})
    return opened.ok ? opened.id : null
  }, [session])

  const commitPlacement = useCallback(() => {
    const id = findTransaction('placement')
    if (id) session.commit(id)
    mirrorDirty()
  }, [session, findTransaction, mirrorDirty])

  const cancelPlacement = useCallback(() => {
    const id = findTransaction('placement')
    if (id) session.cancel(id)
    mirrorDirty()
  }, [session, findTransaction, mirrorDirty])

  const handleUndo = useCallback(() => {
    session.undo()
    // The move set a dirty decision; consume it so it cannot outlive its move.
    mirrorDirty()
  }, [session, mirrorDirty])

  const handleRedo = useCallback(() => {
    session.redo()
    mirrorDirty()
  }, [session, mirrorDirty])

  const registerUndoTeardown = useCallback((fn: (() => void) | null) => {
    undoTeardownRef.current = fn
  }, [])

  const registerInSessionUndo = useCallback((fn: (() => void) | null) => {
    inSessionUndoRef.current = fn
  }, [])

  const stacks = useMemo(() => {
    const entries = session.historyEntries()
    const toStack = (list: readonly { doc: PartDoc; label: string; meta?: Mutation }[]): StackEntry[] =>
      list.map(entry => ({ doc: entry.doc, mutation: entry.meta ?? labelCarrier(entry.label) }))
    // The snapshot carries the version it was built at; the counter is the
    // invalidation key, so the stacks keep their identity between events while
    // the store mirror's dependency check watches them.
    return { undoStack: toStack(entries.undo), redoStack: toStack(entries.redo), version }
  }, [session, version])
  const { undoStack, redoStack } = stacks

  // The session facts the viewport and panels read are published here once per
  // change, so the session stays their single writer and no second hook copies
  // React state through a snapshot merge. The store's publishSession is the
  // only writer of these fields. The document object is reconciled in place
  // (its identity is what the save guard watches), so the publication takes a
  // shallow snapshot with a fresh features array: a store selector keyed on
  // identity must still see the mutation.
  useEffect(() => {
    const features = doc?.features ?? []
    usePartEditorStore.getState().publishSession({
      doc: doc ? { ...doc, features: [...features] } : doc,
      features: [...features],
      undoStack,
      redoStack,
    })
  }, [doc, undoStack, redoStack, version])

  return {
    doc,
    session,
    docRef,
    docName,
    loading,
    error,
    setError,
    loadFailure,
    setLoadFailure,
    proceed,
    clearProceed,
    solveResults,
    sketchFrames,
    featureTimings,
    bodies,
    pickBodies,
    pickStateReady,
    // The solve generation a kernel measurement names, and which body set a
    // pick was made in (the pick boundary while a feature edit is open).
    measureGeneration: generation,
    measureSet,
    solving,
    solveError,
    setSolveError,
    undoStack,
    redoStack,
    requestSolve,
    validation,
    handleMutation,
    commitMutationGroup,
    beginPlacement,
    commitPlacement,
    cancelPlacement,
    handleUndo,
    handleRedo,
    saveDoc,
    renameDoc,
    cloneDoc,
    startPreviewMode,
    commitPreview,
    cancelPreview,
    startEditSession,
    commitEditSession,
    cancelEditSession,
    registerUndoTeardown,
    registerInSessionUndo,
  }
}
