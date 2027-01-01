import { useState, useRef, useEffect, useCallback } from 'react'
import type { PartDoc } from '@/types/cad'
import { errorMessage } from '@/utils/core/errorMessage'
import { backendBundle } from '@/adapters/backend'
import {
  docLoadErrorMessage,
  loadPartDocText,
  stampLoadedDoc,
  type DocLoadError,
  type LoadedPartDoc,
  type SkippedFeature,
} from '@/persistence/docSchema'
import { ensurePartLoadWasm } from '@/persistence/partWasm'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { BUILTIN_FEATURE_DEFAULTS } from '@/utils/builtins'
import { useDocPersistence } from '@/hooks/useDocPersistence'
import { takeRecoveryRestore } from '@/recovery/restore'
import { syncRollbackFromDoc } from '@/stores/editorState'
import { useSectionStore } from '@/stores/sectionStore'

export { BUILTIN_FEATURE_DEFAULTS, BUILTIN_FEATURE_IDS } from '@/utils/builtins'

export function useDocumentState(
  uuid: string | undefined,
  // The solve port, not the solver itself: the caller hands the session's
  // requestSolve in, so a load solve is scheduled like every other one and the
  // session's pending/idle state stays honest.
  solveRef: React.MutableRefObject<(() => unknown) | null>,
  { solveOnLoad = true, workspace }: { solveOnLoad?: boolean; workspace?: string } = {},
) {
  const [doc, setDoc] = useState<PartDoc | null>(null)
  const [docName, setDocName] = useState<string>('')
  const docRef = useRef<PartDoc | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // A validation failure keeps its structured report (field, raw text) so the
  // page can offer a read-only view or a raw export instead of dropping the
  // document. Only the loader's own failures set it; a store failure has no
  // document to show.
  const [loadFailure, setLoadFailure] = useState<DocLoadError | null>(null)
  // A refusal that a lenient load can open by skipping features offers
  // Proceed; `run` installs the already-loaded document.
  const [proceed, setProceed] = useState<{ skipped: SkippedFeature[]; run: () => void } | null>(null)
  const store = backendBundle.documents

  const clearProceed = useCallback(() => setProceed(null), [])

  const installLoaded = useCallback((loadedDoc: LoadedPartDoc, name: string, useRecovery = true) => {
    setProceed(null)
    setError(null)
    // The open-time offer was answered with Restore: this load adopts the
    // recovery journal's snapshot instead of the store's bytes. It sits
    // AFTER the loader on purpose: the stored bytes are validated first, so
    // a document the checks refuse keeps its report and the offer never
    // bypasses the load gate. Nothing was written, so the edits are unsaved
    // by definition and the doc starts dirty; a save stores them and clears
    // the journal.
    const restored = !useRecovery || uuid === undefined ? null : takeRecoveryRestore(uuid)
    if (restored) {
      const stamped = stampLoadedDoc(restored)
      docRef.current = stamped
      // The recovery snapshot's parked bar is authoritative for its first
      // solve, exactly as the stored document's is below.
      syncRollbackFromDoc(stamped)
      setDoc(stamped)
      setLoadFailure(null)
      setDocName(name)
      useUnsavedChangesStore.getState().setDirty(true)
      setLoading(false)
      if (solveOnLoad) solveRef.current?.()
      return
    }
    // Stamp the loaded copy current, mirroring the drive's stampLoadedDoc:
    // a new UI document starts from empty, unversioned text, and a saved
    // old document keeps its stored stamp until its next save, so without
    // this a later load would rerun the ladder over newer authored rows.
    const parsed = stampLoadedDoc(loadedDoc)
    // An empty document gets its own coordinate frame; the loader does not
    // seed policy, so an editor still opens every fresh part the same way.
    if (!parsed.features || parsed.features.length === 0) {
      parsed.features = BUILTIN_FEATURE_DEFAULTS.map(f => ({ ...f }))
    }
    docRef.current = parsed
    // Mirror the loaded bar BEFORE the first solve: the solve reads the
    // store live, so waiting for the page's effect would let the load solve run
    // with a null (end-of-stack) store and rebuild the rolled-back tail.
    syncRollbackFromDoc(parsed)
    setDoc(parsed)
    setLoadFailure(null)
    setDocName(name)
    // Freshly loaded content matches its store; any self-heal above predates
    // user intent, so the document starts clean, with nothing pinned from
    // the document it replaces.
    useUnsavedChangesStore.getState().clearForNewDocument()
    setLoading(false)
    if (solveOnLoad) solveRef.current?.()
  }, [uuid, solveOnLoad, solveRef])

  useEffect(() => {
    if (!uuid) return
    // The section is a momentary inspection view, not a saved view: a document
    // opened after another one starts uncut rather than inheriting a stale
    // plane whose picked face may not even exist here.
    useSectionStore.getState().reset()
    // Guard against a superseded load: if the uuid changes while a load is in
    // flight, a slow prior resolution must not overwrite the newer doc. Mirrors
    // the listReqRef guard in Documents.tsx.
    let cancelled = false
    // A new load clears the previous failure: otherwise a stale error would keep
    // the terminal panel engaged even after a later load succeeds.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing the stale failure synchronously at load start is the intended external-sync boundary
    setError(null)
    setProceed(null)
    queueMicrotask(() => { if (!cancelled) setLoading(true) })
    store.load(uuid)
      .then(async data => {
        if (cancelled) return
        // The load gate lives in the Rust document package, so the editor waits
        // for it once. A build without the package refuses the document with
        // the loader's own named failure instead of opening it through a twin.
        await ensurePartLoadWasm()
        if (cancelled) return
        // One gate for every stored document: parse, migrate and validate. A
        // legacy doc is healed by the ladder before the checks see it, and a
        // document the checks refuse never reaches the tree or the solver.
        const loaded = loadPartDocText(data.content, { name: data.name })
        if (!loaded.ok) {
          setError(docLoadErrorMessage(loaded.error))
          setLoadFailure(loaded.error)
          docRef.current = null
          setDoc(null)
          setDocName('')
          setLoading(false)
          const recovered = loadPartDocText(data.content, { name: data.name, skipUnreadable: true })
          if (recovered.ok) {
            setProceed({
              skipped: recovered.skipped ?? [],
              run: () => installLoaded(recovered.doc, data.name, false),
            })
          }
          return
        }
        installLoaded(loaded.doc, data.name)
      })
      .catch(e => {
        if (cancelled) return
        setProceed(null)
        setError(errorMessage(e, 'Failed to load document'))
        // A failed load must not leave the previous document on screen under the
        // new uuid's route: the editor would render the old doc as if it were the
        // one that failed. Null it so the page can show a terminal panel instead.
        docRef.current = null
        setDoc(null)
        setDocName('')
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [uuid, installLoaded, store])

  const { saveDoc, renameDoc, cloneDoc } = useDocPersistence<PartDoc>({
    docRef, setError, setDocName, workspace,
  })

  return {
    doc,
    setDoc,
    docRef,
    docName,
    setDocName,
    loading,
    error,
    setError,
    loadFailure,
    setLoadFailure,
    proceed,
    clearProceed,
    saveDoc,
    renameDoc,
    cloneDoc,
  }
}
