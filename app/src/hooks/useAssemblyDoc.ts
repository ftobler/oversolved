import { useState, useRef, useEffect, useMemo } from 'react'
import type { AssemblyDoc } from '@/types/cad'
import { errorMessage } from '@/utils/core/errorMessage'
import { backendBundle } from '@/adapters/backend'
import {
  docLoadErrorMessage,
  loadAssemblyDocText,
  stampLoadedAssemblyDoc,
  type DocLoadError,
  type LoadedAssemblyDoc,
  type SkippedFeature,
} from '@/persistence/docSchema'
import { ensurePartLoadWasm } from '@/persistence/partWasm'
import { ensureAssemblyWasm, assemblyWasmInstalled } from '@/session/assemblyEngine'
import { ASSEMBLY_HISTORY_CAP, assemblyHistory } from '@/stores/assemblyHistory'
import { cryptoGenerationSeed } from '@/drive/seededIds'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { useSectionStore } from '@/stores/sectionStore'
import { mateFeatures, partInstances } from '@/utils/assemblyMutations'
import { ASSEMBLY_BUILTIN_DEFAULTS } from '@/utils/assemblyBuiltins'
import { useDocPersistence } from '@/hooks/useDocPersistence'

/** The React state and doc ref a load branch writes through. */
interface AssemblyLoadSink {
  docRef: { current: AssemblyDoc | null }
  setDoc: (doc: AssemblyDoc | null) => void
  setDocName: (name: string) => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  setLoadFailure: (failure: DocLoadError | null) => void
}

function installLoadedAssembly(sink: AssemblyLoadSink, parsed: AssemblyDoc, name: string): void {
  sink.docRef.current = parsed
  // A document swap must not inherit the previous document's transient
  // editor state (a live drag, a pick, a selection): it describes geometry
  // the new doc does not have, and the first solve would take the live-drag
  // path against it. Clearing BEFORE setDoc/setSnapshot covers both the
  // keyed remount and any future in-place reload. The undo/redo stacks are
  // untouched here; clearAssemblyHistory below owns them.
  useAssemblyStore.getState().resetTransientAssemblyState()
  sink.setDoc(parsed)
  sink.setLoadFailure(null)
  sink.setDocName(name)
  // Clean AND unpinned: the flag, the save count and the stored fingerprint of
  // the previous document must not describe this one.
  useUnsavedChangesStore.getState().clearForNewDocument()
  // A fresh document must not inherit the previous document's undo
  // history: Ctrl+Z in the new doc would otherwise restore the old one
  // into it, and a later save could write A's content under B's uuid.
  useAssemblyStore.getState().clearAssemblyHistory()
  sink.setLoading(false)
}

function installFailedAssembly(sink: AssemblyLoadSink, e: unknown, failure: DocLoadError | null = null): void {
  sink.setError(errorMessage(e, 'Failed to load document'))
  sink.setLoadFailure(failure)
  // A failed load must not leave the previous document on screen: with
  // the editor mounted over it, every mutate no-ops on the null doc and
  // the stale tree looks live. Null it so the page can show a terminal
  // panel instead.
  sink.docRef.current = null
  sink.setDoc(null)
  sink.setDocName('')
  // A failed load must not leave a previous document (or its history) behind
  // the module-level session: Ctrl+Z after the error would otherwise restore
  // the old document's content into the one that failed to load.
  assemblyHistory.close()
  useAssemblyStore.getState().clearAssemblyHistory()
  sink.setLoading(false)
}

export function useAssemblyDoc(uuid: string | undefined, workspace?: string) {
  const [doc, setDoc] = useState<AssemblyDoc | null>(null)
  const [docName, setDocName] = useState<string>('')
  const docRef = useRef<AssemblyDoc | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // A validation failure keeps its structured report (field, raw text) for the
  // read-only/raw-export offer; see useDocumentState for the same seam.
  const [loadFailure, setLoadFailure] = useState<DocLoadError | null>(null)
  // A refusal that a lenient load can open by skipping features offers
  // Proceed; `run` opens the document through the ordinary editor path.
  const [proceed, setProceed] = useState<{ skipped: SkippedFeature[]; run: () => void } | null>(null)
  const store = backendBundle.documents

  useEffect(() => {
    if (!uuid) return
    // The section is a momentary inspection view, as in a part load: a tilt or a
    // picked face from another document means nothing here.
    useSectionStore.getState().reset()
    let cancelled = false
    const sink: AssemblyLoadSink = { docRef, setDoc, setDocName, setLoading, setError, setLoadFailure }
    const finish = async (loadedDoc: LoadedAssemblyDoc, name: string, rawText: string) => {
      // Stamp the loaded copy current, the assembly twin of the part load:
      // a new UI assembly starts from empty, unversioned text and must not
      // make the next reload run the migration ladder over newer rows.
      const parsed = stampLoadedAssemblyDoc(loadedDoc)
      // An empty assembly gets its own Origin + 3 planes (its coordinate
      // frame), the assembly-scoped twin of the part empty-doc prepend. An
      // origin row carrying `visible: false` loads unchanged: that field is
      // ignored for the origin, which is always drawn, so no migration edits
      // an existing document.
      if (!parsed.features || parsed.features.length === 0) {
        parsed.features = ASSEMBLY_BUILTIN_DEFAULTS.map(f => ({ ...f }))
      }
      // The document and its history live in Rust from here on. Open before
      // publishing so a refused open leaves the previous doc's terminal panel
      // in place rather than mounting an editor without a session.
      await ensureAssemblyWasm()
      if (cancelled) return
      if (!assemblyWasmInstalled()) {
        installFailedAssembly(sink, new Error(
          'the assembly document package is not available in this build; run `just wasm`',
        ))
        return
      }
      const opened = assemblyHistory.open(parsed, {
        cap: ASSEMBLY_HISTORY_CAP,
        seed: cryptoGenerationSeed(),
      })
      if (!opened.ok) {
        const failure: DocLoadError = {
          docName: name,
          field: opened.field ?? 'document',
          message: opened.message,
          rawText,
        }
        installFailedAssembly(sink, new Error(docLoadErrorMessage(failure)), failure)
        return
      }
      setProceed(null)
      installLoadedAssembly(sink, assemblyHistory.doc() ?? parsed, name)
    }
    // A new load clears the previous failure: otherwise a stale error would
    // keep the terminal panel (and the `!error` empty-hint guard) engaged even
    // after a later load succeeds.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing the stale failure synchronously at load start is the intended external-sync boundary
    setError(null)
    setProceed(null)
    queueMicrotask(() => { if (!cancelled) setLoading(true) })
    store.load(uuid)
      .then(async data => {
        if (cancelled) return
        // The Rust load gate is the only one; wait for its package once.
        await ensurePartLoadWasm()
        if (cancelled) return
        // The same boundary every stored document crosses: an assembly the
        // checks refuse never reaches the store-backed editor floor.
        const loaded = loadAssemblyDocText(data.content, { name: data.name })
        if (!loaded.ok) {
          installFailedAssembly(sink, new Error(docLoadErrorMessage(loaded.error)), loaded.error)
          const recovered = loadAssemblyDocText(data.content, { name: data.name, skipUnreadable: true })
          if (recovered.ok) {
            setProceed({
              skipped: recovered.skipped ?? [],
              run: () => {
                setProceed(null)
                setError(null)
                sink.setLoading(true)
                void finish(recovered.doc, data.name, data.content)
              },
            })
          }
          return
        }
        await finish(loaded.doc, data.name, data.content)
      })
      .catch(e => {
        if (cancelled) return
        setProceed(null)
        installFailedAssembly(sink, e)
      })
    return () => { cancelled = true }
  }, [uuid, store])

  const instances = useMemo(() => partInstances(doc), [doc])

  // Feature id included: the solve status keys its per-mate marks by it, so the
  // tree cannot mark a stale mate red without knowing which feature each row
  // came from.
  const mates = useMemo(() => (doc ? mateFeatures(doc) : []), [doc])

  const { saveDoc, renameDoc, cloneDoc } = useDocPersistence<AssemblyDoc>({
    docRef, setError, setDocName, workspace,
  })

  return {
    doc, setDoc, docRef, docName, setDocName,
    loading, error, setError,
    loadFailure, setLoadFailure,
    proceed,
    instances, mates,
    saveDoc, renameDoc, cloneDoc,
  }
}
