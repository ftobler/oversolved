import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import AppHeader from '@/components/layout/AppHeader'
import Breadcrumb from '@/components/layout/Breadcrumb'
import { backendBundle } from '@/adapters/backend'
import { createWorkspaceSession } from '@/workspace/session'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { useRecoveryStore } from '@/stores/recoveryStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import RecoveryDialog from '@/components/dialogs/RecoveryDialog'
import RecoveryRestoreDialog from '@/components/dialogs/RecoveryRestoreDialog'
import { FailureDialog } from '@/components/shared/FailurePanel'
import type { DocLoadError } from '@/persistence/docSchema'
import { findRecoveryOffer, type RecoveryOffer } from '@/recovery/offer'
import { clearRecoveryJournal } from '@/recovery/journal'
import { requestRecoveryRestore } from '@/recovery/restore'
import WorkspaceView from '@/pages/WorkspaceView'
import Part from '@/pages/Part'
import AssemblyEditor from '@/pages/AssemblyEditor'
import DrawingEditor from '@/pages/DrawingEditor'
import { interpretEntry, parseDocKind, refusalMessage } from '@/workspace/kinds'
import { migrateInlineStepPayloads } from '@/workspace/inlineStepMigration'
import { useToastSafe } from '@/contexts/ToastContext'
import { useRefreshOnReturn } from '@/hooks/useRefreshOnReturn'
import { errorMessage } from '@/utils/core/errorMessage'
import '@/pages/Documents.css'

// The workspace route. It binds the session on open so the editors and the solve
// relay read their own workspace, arms U7's recovery prompt, then renders the
// entry's editor. With no entryId it renders the workspace view, which is the
// only place the workspace layer lives now that the editor's sidebar is the
// document navigator alone.
export default function WorkspacePage() {
  const { workspaceId, entryId } = useParams<{ workspaceId: string; entryId?: string }>()
  const navigate = useNavigate()
  const [kind, setKind] = useState<'part' | 'assembly' | 'drawing' | null>(null)
  // A load refusal is the document-scope fatal: the shell (header and trail)
  // mounts and the FailurePanel dialog carries the reason and the raw bytes.
  const [kindError, setKindError] = useState<DocLoadError | null>(null)
  // The recovery journal's open-time offer, held while the user answers. The
  // editor stays unmounted until then: an accepted snapshot must reach the
  // loader before it reads the store's bytes.
  const [recoveryOffer, setRecoveryOffer] = useState<RecoveryOffer | null>(null)
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const toast = useToastSafe()
  // Beside the session it follows, so every surface of the workspace is covered.
  useRefreshOnReturn()
  const recoveryStatus = useRecoveryStore(s => s.status)
  const recoveryWorkspace = useRecoveryStore(s => s.workspace)
  const askingRecovery = recoveryStatus === 'asking' && recoveryWorkspace === workspaceId

  // Reset during render, not in the load effect: a child editor's effects run
  // before the host's effect in the same commit, so an effect-based reset would
  // let the stale kind pair with the new entry for one commit and mount the
  // wrong editor. The next render takes the Loading branch until the new kind
  // is known. The previous entry is held in state to satisfy the render rules.
  const [lastEntry, setLastEntry] = useState(entryId)
  if (lastEntry !== entryId) {
    setLastEntry(entryId)
    if (kind !== null) setKind(null)
    if (kindError !== null) setKindError(null)
    // The offer describes the entry being left, so it cannot follow the user.
    if (recoveryOffer !== null) setRecoveryOffer(null)
    if (recoveryBusy) setRecoveryBusy(false)
    if (recoveryError !== null) setRecoveryError(null)
  }

  useEffect(() => {
    if (!workspaceId) return
    let cancelled = false
    const session = createWorkspaceSession(workspaceId)
    useWorkspaceSessionStore.getState().setSession(session)
    // U7: register the workspace for the header's dirty/save surface and arm the
    // recovery prompt. A route change resets both so one workspace's prompt or
    // dirty flag cannot follow the user to another.
    useUnsavedChangesStore.getState().setWorkspace(workspaceId)
    void useRecoveryStore.getState().begin(workspaceId)

    // One-shot content migration, awaited before any editor sees a document:
    // it rewrites documents in place, and an editor that had already loaded the
    // old text would write it back over the migrated one on its next save. A
    // workspace that has been through it is marked, so a reopen costs one meta
    // read. A failure is reported and never blocks opening the workspace: the
    // documents it could not heal are exactly the ones that already refuse to
    // solve.
    const migrate = async () => {
      try {
        const report = await migrateInlineStepPayloads(workspaceId)
        if (cancelled || report.skipped || report.documents === 0) return
        toast.info(`Moved ${report.files} embedded STEP file(s) out of ${report.documents} document(s)`)
      } catch (e) {
        console.error('Inline STEP migration failed:', e)
        if (!cancelled) toast.reject(errorMessage(e, 'Could not migrate embedded STEP files'))
      }
    }

    if (entryId) {
      const loadKind = async () => {
        try {
          await migrate()
          if (cancelled) return
          const data = await backendBundle.documents.load(entryId)
          if (cancelled) return
          // The one interpretation gate. The entry's structural kind decides
          // whether this is a document at all, so a file reached by a typed URL
          // refuses as a file rather than as a document with no kind. Its open
          // kind is then authoritative for which editor; content is only a
          // fallback for an entry that does not carry one. An absent or unknown
          // kind refuses by name instead of reading as a part.
          const view = { kind: data.kind, name: data.name, docKind: data.docKind ?? parseDocKind(data.content) }
          const interpreted = interpretEntry(view)
          if (!interpreted.ok) {
            setKindError({
              docName: data.name,
              field: 'kind',
              message: refusalMessage(view, interpreted),
              rawText: data.content,
            })
            return
          }
          // U7's workspace prompt and the journal's entry prompt are different
          // questions about different bytes; the workspace one has precedence
          // because it is already gating this branch, and the offer computed
          // here waits until that is resolved.
          let offer: RecoveryOffer | null = null
          if (interpreted.docKind === 'part') {
            try {
              offer = await findRecoveryOffer(workspaceId, entryId, data.content)
            } catch (e) {
              // A journal read failure must never block opening the document:
              // recovery is an opportunity, not a gate.
              console.error('Recovery journal check failed:', e)
            }
          }
          if (cancelled) return
          setRecoveryOffer(offer)
          setKind(interpreted.docKind)
        } catch (e) {
          if (cancelled) return
          setKindError({ docName: '', field: 'document', message: errorMessage(e, 'Failed to load document') })
        }
      }
      void loadKind()
    } else {
      // The workspace view opens no document, so nothing can race the rewrite.
      void migrate()
    }

    return () => {
      cancelled = true
      useWorkspaceSessionStore.getState().clearSession(workspaceId)
      useUnsavedChangesStore.getState().setWorkspace(null)
      useRecoveryStore.getState().reset()
    }
  }, [workspaceId, entryId, toast])

  // The key dispatcher must know which editor owns the document before it can
  // pick an assembly binding, and it must stay router-free, so the page writes
  // the mode here once the kind is known and clears it on the way out.
  useEffect(() => {
    useEditorModeStore.getState().setActiveEditor(kind)
    return () => { useEditorModeStore.getState().setActiveEditor(null) }
  }, [kind])

  // Branch surfaces that are not an editor keep the header so the way back
  // stays reachable, except the workspace view, which mounts its own, and the
  // entry-kind wait, which is the bare page like the editors' own load waits.
  // The editors carry their own header with the document name and file actions,
  // so mounting this page's header during the wait would only swap one header
  // for another as the document lands. An editor unmounting into a prompt or
  // failure still has its unsaved buffer and its dirty flag (the guard stopped
  // clearing them on unmount), so the guarded links have to be reachable here
  // to ask about them -- and a refused entry is a wrong turn, not a dead end
  // with no way back.
  const chrome = (part: ReactNode) => (
    <div className="document-viewer">
      <AppHeader breadcrumb={<Breadcrumb />} />
      {part}
    </div>
  )

  if (!workspaceId) return chrome(<p className="status">Workspace not found.</p>)

  // U7's prompt holds the editor back: the working copy it is asking about is
  // the one the editor would otherwise mount and start editing.
  if (askingRecovery) {
    return chrome(<RecoveryDialog />)
  }

  // The journal's offer holds the editor back the same way: an accepted
  // snapshot is parked for the loader, so it must reach it before the editor
  // mounts and reads the stored bytes.
  const handleRestoreRecovery = () => {
    if (!entryId || !recoveryOffer) return
    // In-memory adoption only. Nothing is written to the store, so a reload
    // still offers the same snapshot and the edits stay unsaved until the user
    // saves them explicitly.
    requestRecoveryRestore({ docId: entryId, doc: recoveryOffer.record.doc })
    setRecoveryOffer(null)
  }

  const handleDiscardRecovery = async () => {
    if (!entryId || recoveryBusy) return
    setRecoveryBusy(true)
    try {
      await clearRecoveryJournal(entryId)
      setRecoveryOffer(null)
      setRecoveryError(null)
    } catch (e) {
      // Nothing was deleted, so the question is still open: keep the prompt up
      // with the reason on it and both choices live.
      setRecoveryError(errorMessage(e, 'Could not discard the unsaved changes'))
    } finally {
      setRecoveryBusy(false)
    }
  }

  if (recoveryOffer) {
    return chrome(
      <RecoveryRestoreDialog
        offer={recoveryOffer}
        busy={recoveryBusy}
        error={recoveryError}
        onRestore={handleRestoreRecovery}
        onDiscard={() => { void handleDiscardRecovery() }}
      />,
    )
  }

  if (entryId) {
    if (kindError) {
      return chrome(
        <FailureDialog
          scope="document"
          failure={kindError}
          onBack={() => navigate(workspaceId ? `/workspaces/${workspaceId}` : '/workspaces')}
        />,
      )
    }
    // The wait is the bare dark page, no spinner and no status text: a flash
    // this brief reads worse than a quiet background, and the editor mounts
    // its own header as soon as the kind resolves.
    if (!kind) return <div className="document-viewer" />
    // Each editor owns its shell and an inner boundary around its body, so a
    // throw in the body leaves the header, the trail and the way out standing
    // (EditorErrorBoundary). Keying by entry forces a full remount per document,
    // the same contract the part editor keeps below: a route change must not
    // leak the previous document's undo history, open edit sessions or stale
    // refs into the new one. The drawing engine is remounted for the same
    // reason: its history and its projection slots describe the document it
    // opened.
    if (kind === 'assembly') {
      return <AssemblyEditor key={entryId} uuid={entryId} workspaceId={workspaceId} />
    }
    if (kind === 'drawing') {
      return <DrawingEditor key={entryId} uuid={entryId} workspaceId={workspaceId} />
    }
    return <Part key={entryId} />
  }

  // The view mounts the app header itself (it carries the entry order toggle in
  // it), so this branch takes the viewer shell without the page's chrome: a
  // second header would mount the unsaved-changes dialog, Ctrl+S and the bug
  // report card twice.
  return (
    <div className="document-viewer">
      <WorkspaceView />
    </div>
  )
}
