import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import Dialog from '@/components/dialogs/Dialog'
import MessageDialog from '@/components/dialogs/MessageDialog'
import ExportDialog, { type ExportRequest } from '@/components/dialogs/ExportDialog'
import { Icon } from '@/components/shared/Icon'
import { DOCUMENT_KIND_ICONS } from '@/utils/documentKindIcons'
import { LoadingState } from '@/components/shared/LoadingState'
import DocTilePreview from '@/components/shared/DocTilePreview'
import { formatRelativeDate } from '@/utils/core/relativeDate'
import { formatBytes } from '@/utils/formatBytes'
import { errorMessage } from '@/utils/core/errorMessage'
import { downloadBlob } from '@/utils/core/downloadBlob'
import { randomUuid } from '@/utils/randomUuid'
import { EmptyExportError } from '@/utils/partExport'
import { getWorkspaceStore, type WorkspaceSummary } from '@/workspace/store'
import { defaultDocName } from '@/workspace/defaultDocName'
import { subscribeWorkspaceStore, workspaceStoreRevision } from '@/workspace/storeEvents'
import { buildZipBytes } from '@/workspace/zipCarrier'
import { deserializeTree } from '@/workspace/serializer'
import { EntryReferencedError, type EntryReferrer } from '@/workspace/errors'
import { createWorkspaceSession } from '@/workspace/session'
import { importPickedFile } from '@/workspace/importFile'
import { importBag } from '@/workspace/import'
import { bagFromFiles, planDrop, type DropContents } from '@/workspace/dropImport'
import { useFileDrop } from '@/hooks/useFileDrop'
import DropOverlay from '@/components/shared/DropOverlay'
import { isStepFileName, type StepImportMode } from '@/workspace/stepImportMode'
import StepImportDialog from '@/components/dialogs/StepImportDialog'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { confirmDiscardUnsavedChanges, useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { discardUnsavedEdits } from '@/recovery/discardUnsavedEdits'
import { dirtyEntryIds, groupEntries } from '@/components/layout/workspaceTreeModel'
import { newDrawingText } from '@/drawing/newDocument'
import { useUserPreferences } from '@/hooks/useUserPreferences'
import AppHeader from '@/components/layout/AppHeader'
import Breadcrumb from '@/components/layout/Breadcrumb'
import { SortToggle } from '@/components/shared/SortToggle'
import { moveEntryInGroup, readEntryOrderIds, sortEntries, writeEntryOrderIds } from '@/workspace/entryOrder'
import { previewGroupOrder, useEntryRowDrag } from '@/pages/useEntryRowDrag'
import { useWhereUsed } from '@/components/layout/filesSeams'
import { useToastSafe } from '@/contexts/ToastContext'
import { fileSizeOf, orphanFileIds, referrersOf } from '@/components/layout/filesModel'
import { dropWorkerFileId } from '@/kernel/worker/workerFiles'
import type { EntryMeta } from '@/workspace/types'
import EntryRow from '@/pages/WorkspaceEntryRow'
import WorkspaceEntryMove from '@/pages/WorkspaceEntryMove'
import WorkspaceTrash from '@/pages/WorkspaceTrash'
import { entryMoveReportText } from '@/workspace/entryMove'
import { downloadDocumentEntry, downloadFileEntry, entryExportFormats } from '@/pages/workspaceEntryExport'
import {
  bumpHeadlessPreviewGeneration,
  ensureHeadlessPreviews,
} from '@/preview/ensureHeadlessPreview'
import '@/pages/Documents.css'
import '@/pages/WorkspaceView.css'

// The middle level: one workspace, its identity on the left and its entries on
// the right. It is deliberately the library's own two-column shell with the two
// halves swapped in kind -- the identity card keeps the tile's vertical
// arrangement so it reads as "one of the things from the library, enlarged",
// and the entries are a LIST of rows rather than a grid of tiles, which is the
// whole distinction between this level and the one above it.
//
// A row is the library tile on its side: the same preview and the same verbs,
// with the name, properties and controls to the right of the thumb instead of
// below it. That is what gives a part a thumbnail again -- the tree row this
// replaces had nowhere to put one.
//
// The titlebar is the view's own, as on the library: the page above wraps only
// the branches that have no titlebar of their own, and two headers would mount
// the unsaved-changes dialog and the bug report card twice.
const EMPTY_ENTRIES: EntryMeta[] = []
const EMPTY_REVS = new Map<string, number>()
const EMPTY_KEYS: ReadonlySet<string> = new Set()
const EMPTY_IDS: string[] = []

export default function WorkspaceView() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const session = useWorkspaceSessionStore(s => s.session)
  const revision = useSyncExternalStore(subscribeWorkspaceStore, workspaceStoreRevision)
  const navigate = useNavigate()
  const store = getWorkspaceStore()
  const { preferences, updatePreference } = useUserPreferences()
  const entrySort = preferences.entry_sort
  const toast = useToastSafe()

  // Register the durable discard for this workspace view: no document is open
  // here, so only the working copy is reset when it is ahead.
  useEffect(() => {
    if (!workspaceId) return
    useUnsavedChangesStore.getState().setDiscardHandler(() =>
      discardUnsavedEdits({ workspace: workspaceId, docId: null }),
    )
    return () => { useUnsavedChangesStore.getState().setDiscardHandler(null) }
  }, [workspaceId])

  // `null` is "not loaded yet", which is NOT the same as "empty": starting at []
  // painted "This workspace is empty." over a nameless 0-byte card on every open,
  // until two IDB round-trips resolved.
  // `orderIds` is the workspace's stored custom entry order (entryOrder.ts),
  // read with the rows so the first paint already has it. `rows` holds the
  // trashed entries too: one read feeds the sections and the Trash alike.
  const [loaded, setLoaded] = useState<{ workspace: string; rows: EntryMeta[]; savedRevs: Map<string, number>; summary: WorkspaceSummary | null; orderIds: string[] } | null>(null)
  // Errors from a verb that owns a dialog belong inside that dialog: the toast
  // renders globally, behind the open modal's own copy is the only readable one.
  //
  // The dialog error is tagged with the workspace it was raised under, and that
  // tag is what clears it: carrying it to the next workspace would blame the
  // wrong workspace for a failure it had nothing to do with.
  const [dialogErrorState, setDialogErrorState] = useState<{ workspace: string | undefined; message: string } | null>(null)
  const dialogError = dialogErrorState !== null && dialogErrorState.workspace === workspaceId
    ? dialogErrorState.message
    : null
  const setDialogError = (message: string | null) =>
    setDialogErrorState(message === null ? null : { workspace: workspaceId, message })
  // The one load-failure toast this view raised, so a successful retry (or a
  // workspace switch, whose toast would blame the wrong workspace) withdraws it.
  const shownLoadError = useRef<string | null>(null)
  // The workspace whose one headless preview pass was already queued for this
  // mount. A store revision re-runs the load effect and replaces `loaded`, but
  // must not restart the queue.
  const previewQueuedFor = useRef<string | null>(null)
  // The kind of the document being added, fixed by the header button that
  // opened the dialog; null while the dialog is closed.
  const [addKind, setAddKind] = useState<'part' | 'assembly' | 'drawing' | null>(null)
  const [newName, setNewName] = useState('')
  // The document row whose export dialog is open. A file row never lands here:
  // its bytes are the export, so it downloads on the click.
  const [exportTarget, setExportTarget] = useState<EntryMeta | null>(null)
  const [renameTarget, setRenameTarget] = useState<EntryMeta | null>(null)
  const [renameName, setRenameName] = useState('')
  const [wsRenameOpen, setWsRenameOpen] = useState(false)
  const [wsRenameName, setWsRenameName] = useState('')
  const [trashOpen, setTrashOpen] = useState(false)
  // The delete guard's presentation: the typed refusal with the live referrers
  // it named, held until the user acknowledges or jumps to one.
  const [referenced, setReferenced] = useState<{ entry: EntryMeta; referrers: EntryReferrer[] } | null>(null)
  const [pruneOpen, setPruneOpen] = useState(false)
  // The prune guard's refusal: the store found a referrer the scan had not, so
  // the sweep stopped and names it rather than deleting the rest silently.
  const [pruneBlocked, setPruneBlocked] = useState<EntryReferrer[] | null>(null)
  // The row whose delete is in flight. The store round-trip can be slow enough
  // that a second click lands, and a double delete is not idempotent at this
  // layer, so the row's own button goes disabled until it settles. A Set rather
  // than one id, so a delete on one row cannot re-enable another's.
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set())
  // The verbs in flight, tagged with the workspace they were started on like
  // the errors are. The per-entry keys carry a uuid and could never collide,
  // but the workspace-wide ones (prune, rename, duplicate, export, trash, add)
  // are bare: a duplicate navigates to the new workspace without unmounting
  // this view, so an untagged set left the NEW workspace's controls disabled
  // until the OLD workspace's verb settled.
  const [inFlight, setInFlight] = useState<{ workspace: string | undefined; keys: ReadonlySet<string> }>(
    { workspace: workspaceId, keys: EMPTY_KEYS },
  )
  const busy = inFlight.workspace === workspaceId ? inFlight.keys : EMPTY_KEYS
  // The load A failed state, kept apart from the error toast: the spinner must
  // not come back when that toast is dismissed, and a retry has to be
  // reachable. `attempt` is what re-runs the effect.
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // The picked STEP waiting for its import mode, and the report an assembly
  // import leaves once it lands. Both are page state, not document state.
  const [stepImportFile, setStepImportFile] = useState<File | null>(null)
  const [stepImportNotice, setStepImportNotice] = useState<string | null>(null)
  // The row whose "Move to workspace" flow is open, and the report a finished
  // move leaves. No editor is open on this page, so a move never has to close
  // one first, the same as Delete.
  const [moveTarget, setMoveTarget] = useState<EntryMeta | null>(null)
  const [moveNotice, setMoveNotice] = useState<string | null>(null)

  // The session is installed by the page above, whose effect runs AFTER this
  // one; and a same-route navigation (duplicate) swaps workspaceId while the
  // old session is still bound. Reading either without checking they agree put
  // one workspace's rows under another's identity card -- and a row click then
  // built a route from an id the new workspace does not have. Same identity
  // guard as useWorkspaceName and filesSeams.
  useEffect(() => {
    if (!session || !workspaceId || session.workspace !== workspaceId) return
    let cancelled = false
    // A message about the workspace just left must not follow the user.
    if (shownLoadError.current !== null) {
      toast.dismiss(shownLoadError.current)
      shownLoadError.current = null
    }
    const load = async () => {
      setLoadFailed(false)
      try {
        const [rows, savedRevs, all, orderIds] = await Promise.all([
          session.listEntries({ includeTrashed: true }),
          session.savedRevs(),
          store.list(),
          readEntryOrderIds(workspaceId),
        ])
        if (cancelled) return
        // A successful retry retracts the earlier failure.
        if (shownLoadError.current !== null) {
          toast.dismiss(shownLoadError.current)
          shownLoadError.current = null
        }
        setLoaded({ workspace: workspaceId, rows, savedRevs, summary: all.find(row => row.workspace === workspaceId) ?? null, orderIds })
      } catch (e) {
        if (!cancelled) {
          // A failed read is not a rejected action: it is sticky, and the
          // inline panel below carries the retry. The message names the reason
          // the panel's generic sentence cannot.
          const message = errorMessage(e, 'Failed to read this workspace')
          shownLoadError.current = message
          toast.reject(message, { persist: true })
          // Drop any prior workspace's rows too: under the failure panel they
          // would read as this workspace's current content.
          setLoaded(null)
          setLoadFailed(true)
        }
      }
    }
    void load()
    return () => { cancelled = true }
  }, [session, workspaceId, revision, store, attempt, toast])

  // A workspace load gets one best-effort headless preview pass for its parts
  // and assemblies. Separate from the load effect (which re-runs on every
  // store revision) and unguarded by any UI: the queue writes only missing
  // preview records and skips everything already there.
  useEffect(() => {
    if (!workspaceId || !loaded || loaded.workspace !== workspaceId) {
      if (loaded === null) previewQueuedFor.current = null
      return
    }
    if (previewQueuedFor.current === workspaceId) return
    previewQueuedFor.current = workspaceId
    const previewRows = loaded.rows.filter(entry =>
      !entry.trashed
      && entry.kind === 'document'
      && (entry.docKind === 'part' || entry.docKind === 'assembly'))
    const previewSession = session && session.workspace === workspaceId
      ? session
      : createWorkspaceSession(workspaceId, store)
    void ensureHeadlessPreviews(workspaceId, previewRows, previewSession)
  }, [loaded, workspaceId, session, store])

  // Unmount or a workspace switch stops any queued entries from starting; the
  // one already rendering finishes as its own miss or write.
  useEffect(() => {
    if (!workspaceId) return
    return () => { bumpHeadlessPreviewGeneration(workspaceId) }
  }, [workspaceId])

  const ready = loaded !== null && loaded.workspace === workspaceId
  const rows = ready ? loaded.rows : EMPTY_ENTRIES
  const entries = useMemo(() => rows.filter(entry => !entry.trashed), [rows])
  const savedRevs = ready ? loaded.savedRevs : EMPTY_REVS
  const summary = ready ? loaded.summary : null

  const orderIds = ready ? loaded.orderIds : EMPTY_IDS
  // Grouping keeps the sorted order, so every group shows in the chosen order.
  const sorted = useMemo(() => sortEntries(entries, entrySort, orderIds), [entries, entrySort, orderIds])
  const grouped = useMemo(() => groupEntries(sorted), [sorted])

  // A drop reorders the group's slots in the full custom list and writes it.
  // The view updates first: the row must not snap back while IDB writes. The
  // list is written with the trashed entries in it, so each keeps its slot and a
  // restore puts it back where it was.
  const rowDrag = useEntryRowDrag((id, groupIds, slot) => {
    if (!workspaceId || loaded === null || loaded.workspace !== workspaceId) return
    const full = sortEntries(loaded.rows, 'custom', loaded.orderIds).map(entry => entry.id)
    const next = moveEntryInGroup(full, groupIds, id, slot)
    setLoaded({ ...loaded, orderIds: next })
    writeEntryOrderIds(workspaceId, next).catch(err => {
      toast.reject(errorMessage(err, 'Failed to reorder entries'))
    })
  })
  const dirty = useMemo(() => dirtyEntryIds(entries, savedRevs), [entries, savedRevs])
  const byId = useMemo(() => new Map(entries.map(entry => [entry.id, entry])), [entries])
  const { inverse, ready: scanned } = useWhereUsed(session, entries)
  const referrerNames = useMemo(() => {
    const names = new Map<string, string[]>()
    for (const entry of entries) {
      const refs = referrersOf(inverse, entry.id)
        .map(id => byId.get(id)?.name)
        .filter((name): name is string => name !== undefined)
      if (refs.length > 0) names.set(entry.id, refs)
    }
    return names
  }, [entries, byId, inverse])
  // The orphan verdict is withheld until the reference scan resolves: before it
  // does, every file has zero known referrers, so the card would offer to sweep
  // away files that are in use.
  const orphans = useMemo(
    () => (scanned ? orphanFileIds(grouped.files, inverse) : [])
      .map(id => byId.get(id))
      .filter((entry): entry is EntryMeta => entry !== undefined),
    [scanned, grouped.files, inverse, byId],
  )

  const openEntry = (entry: EntryMeta) => {
    // A file is not a document: opening one would land on the entry route,
    // which refuses it by name and strands the user on an error page (J9).
    // Files are listed here because the archive is the thing you ship, not
    // because they are openable.
    if (!workspaceId || entry.kind !== 'document') return
    const target = `/workspaces/${workspaceId}/entries/${entry.id}`
    if (confirmDiscardUnsavedChanges(() => navigate(target))) navigate(target)
  }

  // Every verb reports its own failure. The tree this replaces had six
  // uncaught handlers and no error surface at all, so a refused rename or a
  // failed duplicate was an invisible no-op.
  // `into` picks the surface: a verb that owns a dialog reports inside it, the
  // rest reject through the toast. Nothing rethrows -- every caller is a `void`,
  // so an escaping rejection would be unhandled rather than shown.
  const run = async (what: string, action: () => Promise<void>, into: 'toast' | 'dialog' = 'toast') => {
    try {
      await action()
    } catch (e) {
      const message = errorMessage(e, what)
      if (into === 'dialog') setDialogError(message)
      else toast.reject(message)
    }
  }

  // A long verb keeps its own key busy, so its control goes disabled and no
  // second duplicate, add or rename can start while one is in flight.
  const runBusy = async (key: string, what: string, action: () => Promise<void>, into: 'toast' | 'dialog' = 'toast') => {
    // The workspace the verb was started on, not the one that is current when
    // it settles: releasing the key under a workspace the verb never ran on
    // would write the old set onto the new workspace's tag.
    const startedOn = workspaceId
    setInFlight(prev => ({
      workspace: startedOn,
      keys: new Set(prev.workspace === startedOn ? prev.keys : []).add(key),
    }))
    try {
      await run(what, action, into)
    } finally {
      setInFlight(prev => {
        if (prev.workspace !== startedOn) return prev
        const keys = new Set(prev.keys)
        keys.delete(key)
        return { workspace: startedOn, keys }
      })
    }
  }

  // This page holds no document session, so a write it makes is already final
  // and is adopted as the checkpoint at once. Left ahead, the workspace reads as
  // unsaved: the next "New part" is held by the discard guard, and Discard on a
  // later recovery prompt resets the working copy to before the write.
  const commitWrite = (workspace: string) => store.checkpoint(workspace)

  const handleAdd = () => runBusy('add', 'Failed to add the entry', async () => {
    if (!workspaceId || !addKind) return
    const name = newName.trim() || defaultDocName(addKind, rows.map(entry => entry.name))
    const id = randomUuid()
    // A drawing is born from the Rust default, never from an empty payload: the
    // engine is the document's only author, and its first sheet is the one the
    // editor opens. Parts and assemblies still start from the loader's defaults.
    const text = addKind === 'drawing' ? await newDrawingText() : ''
    await store.addEntry(workspaceId, { id, kind: 'document', name, docKind: addKind, text })
    setAddKind(null)
    setNewName('')
    const target = `/workspaces/${workspaceId}/entries/${id}`
    if (confirmDiscardUnsavedChanges(() => navigate(target))) navigate(target)
  }, 'dialog')

  // Any file joins this workspace the way a library import would classify it: a
  // STEP lands with a part that imports it, a document as a document, anything
  // else as a file entry. No navigation afterwards, since several uploads in a
  // row are the common case; the new rows appear through the store event.
  //
  // A STEP with an assembly mode reports what it created, because the new rows
  // are several and one of them is the assembly to open next.
  const handleUpload = (chosen: File, stepMode: StepImportMode = 'part') =>
    runBusy('upload', `Failed to upload ${chosen.name}`, async () => {
      if (!workspaceId) return
      const result = await importPickedFile(chosen, { into: workspaceId, stepMode })
      if (result.step === undefined) return
      const parts = result.step.partInstances
      const leftover = result.step.leftovers > 0
        ? ` ${result.step.leftovers} surface ${result.step.leftovers === 1 ? 'shape was' : 'shapes were'}`
          + ' left out; only a one-part import keeps them.'
        : ''
      setStepImportNotice(
        `Imported ${chosen.name} as 1 assembly with ${parts} ${parts === 1 ? 'part' : 'parts'}.${leftover}`,
      )
    })

  // A picked STEP asks how to land before anything is written. The dialog is
  // the only place the mode is chosen, so a zip (a workspace restore) and every
  // non-STEP file skip it and keep the classifier's adoption.
  const handleUploadPicked = (chosen: File) => {
    if (isStepFileName(chosen.name)) setStepImportFile(chosen)
    else void handleUpload(chosen)
  }

  // One drop is one import into THIS workspace, the same paths Upload and the
  // mode dialog take. A multi-file drop is joined as one bag, so a STEP inside
  // it lands through the classifier's part-plus-file adoption with no mode
  // dialog, the same as a folder import. Folders are not read at all: this page
  // has no directory walk, so only the files in the drop are imported.
  const handleDrop = (contents: DropContents) => {
    if (contents.directories.length > 0) toast.warn('Drop files, not folders.')
    if (contents.files.length === 0) return
    const plan = planDrop(contents.files)
    if (plan === null) return
    if (plan.kind === 'step') {
      setStepImportFile(plan.file)
      return
    }
    if (plan.kind === 'file') {
      handleUploadPicked(plan.file)
      return
    }
    void runBusy('upload', 'Failed to import the dropped files', async () => {
      if (!workspaceId) return
      await importBag(await bagFromFiles(plan.files), { into: workspaceId })
    })
  }

  const fileDrop = useFileDrop({
    onDrop: handleDrop,
    onBlocked: () => toast.warn('Finish the open dialog before dropping files.'),
    enabled: !busy.has('upload'),
  })

  // Where a document's referenced STEP bytes come from. The bound session is
  // the authority when it is this workspace's; otherwise a session is built on
  // the spot, which reads the same store rows the bound one would.
  const fileResolver = () => (session && session.workspace === workspaceId
    ? session
    : createWorkspaceSession(workspaceId ?? '', store))

  const handleExportEntry = (entry: EntryMeta) => {
    if (busy.has(`export:${entry.id}`)) return
    if (entryExportFormats(entry) !== null) {
      setExportTarget(entry)
      return
    }
    void runBusy(`export:${entry.id}`, `Failed to export ${entry.name}`, async () => {
      downloadFileEntry(await fileResolver().readEntry(entry.id))
    })
  }

  // Runs inside the dialog's own busy state and closes it either way, so the
  // failure lands in the toast the closed dialog uncovers.
  const handleExportDownload = ({ format, tessellation, fileName }: ExportRequest) => {
    const entry = exportTarget
    if (!entry) return Promise.resolve()
    return runBusy(`export:${entry.id}`, `Failed to export ${entry.name}`, async () => {
      try {
        const resolver = fileResolver()
        const stored = await resolver.readEntry(entry.id)
        await downloadDocumentEntry(entry, stored.text ?? '', format, tessellation, fileName, resolver)
      } catch (e) {
        // The bare kernel wording does not say which row it is about.
        if (e instanceof EmptyExportError) throw new Error(`${entry.name} has ${e.message}`)
        throw e
      } finally {
        setExportTarget(null)
      }
    })
  }

  const handleRenameEntry = () => runBusy('renameEntry', 'Failed to rename the entry', async () => {
    if (!workspaceId || !renameTarget || !renameName.trim()) return
    await store.renameEntry(workspaceId, renameTarget.id, renameName.trim())
    await commitWrite(workspaceId)
    setRenameTarget(null)
    setRenameName('')
  }, 'dialog')

  const handleDuplicate = (entry: EntryMeta) => runBusy(`duplicate:${entry.id}`, 'Failed to duplicate the entry', async () => {
    if (!workspaceId) return
    await store.cloneEntry(workspaceId, entry.id)
  })

  const handleDelete = async (entry: EntryMeta) => {
    if (!workspaceId) return
    setDeleting(prev => new Set(prev).add(entry.id))
    try {
      await store.removeEntry(workspaceId, entry.id)
    } catch (e) {
      // A referenced entry is refused with its live referrers, which is a
      // guard rather than a failure and gets its own dialog.
      if (e instanceof EntryReferencedError) setReferenced({ entry, referrers: e.referrers })
      else toast.reject(errorMessage(e, 'Failed to delete the entry'))
    } finally {
      setDeleting(prev => { const next = new Set(prev); next.delete(entry.id); return next })
    }
  }

  // Replace a file entry's bytes in place. The entry keeps its id, so every
  // document that references it keeps referencing it: that is the whole point
  // of the gesture, and why it is a row control rather than a delete plus an
  // import.
  const handleReplace = (entry: EntryMeta, chosen: File) =>
    runBusy(`replace:${entry.id}`, `Failed to replace ${entry.name}`, async () => {
      if (!session || !workspaceId) return
      const bytes = new Uint8Array(await chosen.arrayBuffer())
      const current = await session.readEntry(entry.id)
      await session.writeEntry({ ...current, bytes })
      // The solver worker still holds the replaced id's old bytes; drop it so
      // the next solve re-reads the fresh payload from the workspace entry.
      // Dropped before the checkpoint so a failed checkpoint cannot leave the
      // worker on the old bytes while the workspace holds the new ones.
      dropWorkerFileId(entry.id)
      await commitWrite(workspaceId)
    })

  // The cover is workspace metadata like the name, so it is written at once and
  // the card repaints from the store revision: it never enters a document's
  // undo history and never lights the dirty dot. The pressed toggle is the way
  // back to automatic, so pressing the current choice clears it.
  const handleSetCover = (entry: EntryMeta) =>
    runBusy(`cover:${entry.id}`, `Failed to change the cover for ${summary?.name ?? 'this workspace'}`, async () => {
      if (!workspaceId) return
      await store.setCover(workspaceId, summary?.coverChoice === entry.id ? null : entry.id)
    })

  // A long workspace-level verb keeps its own key busy, so the card's control
  // goes disabled and no second duplicate or export can start.
  const handleRenameWorkspace = () => runBusy('rename', 'Failed to rename the workspace', async () => {
    if (!workspaceId || !wsRenameName.trim()) return
    await store.rename(workspaceId, wsRenameName.trim())
    await commitWrite(workspaceId)
    setWsRenameOpen(false)
  }, 'dialog')

  const handleDuplicateWorkspace = () => runBusy('duplicate', 'Failed to duplicate the workspace', async () => {
    if (!workspaceId) return
    const { workspace } = await store.duplicate(workspaceId)
    navigate(`/workspaces/${workspace}`)
  })

  const handleExport = () => runBusy('export', 'Failed to export the workspace', async () => {
    if (!workspaceId) return
    const tree = deserializeTree(await store.export(workspaceId))
    const bytes = await buildZipBytes(tree)
    downloadBlob(new Blob([bytes as BlobPart], { type: 'application/zip' }), `${summary?.name ?? 'workspace'}.zip`)
  })

  const handlePrune = () => runBusy('prune', 'Failed to prune the orphans', async () => {
    if (!workspaceId) return
    // The guard is a second, independent check. Orphans have zero referrers by
    // construction, but if a race made one referenced between the scan and the
    // delete, the store refuses and prune surfaces it rather than deleting.
    for (const orphan of orphans) {
      try {
        await store.removeEntry(workspaceId, orphan.id)
      } catch (e) {
        if (e instanceof EntryReferencedError) {
          setPruneOpen(false)
          setPruneBlocked(e.referrers)
          return
        }
        throw e
      }
    }
    setPruneOpen(false)
  }, 'dialog')

  const handleTrash = () => runBusy('trash', 'Failed to move the workspace to trash', async () => {
    if (!workspaceId) return
    await store.trash(workspaceId)
    navigate('/workspaces')
  })

  const groups: Array<{ label: string; entries: EntryMeta[] }> = [
    { label: 'Parts', entries: grouped.parts },
    { label: 'Assemblies', entries: grouped.assemblies },
    { label: 'Drawings', entries: grouped.drawings },
    { label: 'Other documents', entries: grouped.otherDocs },
    { label: 'Files', entries: grouped.files },
  ]

  return (
    <>
    {/* The order switch sits with the page's title, as the library's does,
        rather than over the list it sorts. */}
    <AppHeader breadcrumb={<Breadcrumb />}>
      <div className="doc-controls">
        <SortToggle
          value={entrySort}
          onChange={mode => { void updatePreference('entry_sort', mode) }}
          label="Entry order"
          titles={{
            date: 'Sort by date, most recently changed first',
            custom: 'Use your own entry order; drag rows to change it',
          }}
        />
      </div>
    </AppHeader>

    <div className="documents-layout workspace-layout">
      <aside className="workspace-identity">
        <div className="workspace-identity-card">
          <div className="doc-tile-preview workspace-identity-preview">
            <DocTilePreview
              workspace={workspaceId ?? ''}
              entry={summary?.coverEntry ?? workspaceId ?? ''}
              name={summary?.name ?? ''}
            />
          </div>
          <div className="workspace-identity-body">
            <h2 className="workspace-identity-name" title={summary?.name}>{summary?.name ?? ''}</h2>
            <div className="workspace-identity-props">
              {ready && <span>{entries.length} {entries.length === 1 ? 'entry' : 'entries'}</span>}
              {ready && <span>{formatBytes(summary?.size ?? 0)}</span>}
              {ready && summary && <span>{formatRelativeDate(new Date(summary.updatedAt).toISOString())}</span>}
            </div>
            <div className="workspace-identity-actions">
              <button
                className="btn btn-tile-action"
                title="Rename workspace"
                aria-label="Rename workspace"
                onClick={() => { setWsRenameName(summary?.name ?? ''); setWsRenameOpen(true) }}
              >
                <span className="material-icons">edit</span>
              </button>
              {/* The prune verb is workspace-wide, so it sits on the card rather
                  than on any one row, and appears only when it has something to
                  sweep. */}
              {orphans.length > 0 && (
                <button
                  className="btn btn-tile-action"
                  title="Prune orphans"
                  aria-label="Prune orphans"
                  onClick={() => setPruneOpen(true)}
                >
                  <span className="material-icons">delete_sweep</span>
                </button>
              )}
              <button
                className="btn btn-tile-action"
                title="Duplicate workspace"
                aria-label="Duplicate workspace"
                disabled={busy.has('duplicate')}
                onClick={() => { void handleDuplicateWorkspace() }}
              >
                <span className="material-icons">{busy.has('duplicate') ? 'hourglass_empty' : 'content_copy'}</span>
              </button>
              <button
                className="btn btn-tile-action"
                title="Export workspace"
                aria-label="Export workspace"
                disabled={busy.has('export')}
                onClick={() => { void handleExport() }}
              >
                <span className="material-icons">{busy.has('export') ? 'hourglass_empty' : 'archive'}</span>
              </button>
              <button
                className="btn btn-delete-tile"
                title="Move workspace to trash"
                aria-label="Move workspace to trash"
                disabled={busy.has('trash')}
                onClick={() => setTrashOpen(true)}
              >
                <span className="material-icons">{busy.has('trash') ? 'hourglass_empty' : 'delete'}</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      <div className="documents-main workspace-entries">
        <div className="workspace-entries-header">
          <span className="workspace-entries-title">Entries</span>
          {/* One button per thing that can be added, so the kind is the gesture
              rather than a choice inside the dialog. */}
          <button
            className="btn btn-tile-action"
            title="New part"
            aria-label="New part"
            onClick={() => { setNewName(''); setAddKind('part') }}
          >
            <Icon src={DOCUMENT_KIND_ICONS.part} />
          </button>
          <button
            className="btn btn-tile-action"
            title="New assembly"
            aria-label="New assembly"
            onClick={() => { setNewName(''); setAddKind('assembly') }}
          >
            <Icon src={DOCUMENT_KIND_ICONS.assembly} />
          </button>
          <button
            className="btn btn-tile-action"
            title="New drawing"
            aria-label="New drawing"
            onClick={() => { setNewName(''); setAddKind('drawing') }}
          >
            <Icon src={DOCUMENT_KIND_ICONS.drawing} />
          </button>
          {/* The row's replace control's pattern: a label around a visually
              hidden input keeps the picker in the tab order, which
              `display: none` would not. */}
          <label
            className="btn btn-tile-action workspace-upload"
            title={busy.has('upload') ? 'Uploading...' : 'Upload'}
          >
            <input
              type="file"
              className="workspace-upload-input"
              aria-label="Upload file"
              aria-disabled={busy.has('upload')}
              onChange={e => {
                const chosen = e.target.files?.[0]
                // Cleared so the same file can be picked again right after.
                e.target.value = ''
                if (chosen && !busy.has('upload')) handleUploadPicked(chosen)
              }}
            />
            <span className="material-icons">{busy.has('upload') ? 'hourglass_empty' : 'upload'}</span>
          </label>
        </div>

        {/* A failed load must not keep the spinner up, and the failure has to
            survive the toast's dismissal: the flag, not the toast, decides. */}
        {!ready && !loadFailed && <LoadingState label="Loading workspace..." />}
        {!ready && loadFailed && (
          <p className="workspace-entries-empty">
            Failed to load this workspace.{' '}
            <button
              type="button"
              className="btn btn-tile-action"
              onClick={() => setAttempt(prev => prev + 1)}
            >
              Retry
            </button>
          </p>
        )}

        {ready && entries.length === 0 && <p className="workspace-entries-empty">This workspace is empty.</p>}

        {ready && groups.map(group => {
          if (group.entries.length === 0) return null
          const groupIds = group.entries.map(entry => entry.id)
          const groupById = new Map(group.entries.map(entry => [entry.id, entry]))
          // While a row is dragged the group shows it at its drop slot.
          const shown = previewGroupOrder(groupIds, rowDrag.view)
            .map(id => groupById.get(id))
            .filter((entry): entry is EntryMeta => entry !== undefined)
          return (
          <section className="workspace-entry-group" key={group.label}>
            <h3 className="workspace-entry-group-label">{group.label}</h3>
            <ul className="workspace-entry-list" role="list" onClickCapture={rowDrag.onClickCapture}>
              {shown.map(entry => (
                <EntryRow
                  key={entry.id}
                  onGrab={entrySort === 'custom' ? e => rowDrag.beginDrag(e, entry.id, groupIds) : undefined}
                  dragging={rowDrag.view?.id === entry.id}
                  entry={entry}
                  workspace={workspaceId ?? ''}
                  dirty={dirty.has(entry.id)}
                  deleting={deleting.has(entry.id)}
                  duplicating={busy.has(`duplicate:${entry.id}`)}
                  replacing={busy.has(`replace:${entry.id}`)}
                  exporting={busy.has(`export:${entry.id}`)}
                  usedBy={referrerNames.get(entry.id)}
                  isCover={entry.id === summary?.coverEntry}
                  coverExplicit={entry.id === summary?.coverChoice}
                  onSetCover={target => { void handleSetCover(target) }}
                  onOpen={openEntry}
                  onRename={target => { setRenameTarget(target); setRenameName(target.name) }}
                  onDuplicate={target => { void handleDuplicate(target) }}
                  onMove={setMoveTarget}
                  onExport={handleExportEntry}
                  onDelete={target => { void handleDelete(target) }}
                  onReplace={(target, chosen) => { void handleReplace(target, chosen) }}
                />
              ))}
            </ul>
          </section>
          )
        })}

        {/* Keyed by workspace, so a duplicate's navigation starts folded with
            no dialog left over from the workspace before. */}
        {workspaceId && (
          <WorkspaceTrash
            key={workspaceId}
            store={store}
            workspace={workspaceId}
            rows={rows}
            inverse={inverse}
            onStale={() => setAttempt(prev => prev + 1)}
          />
        )}
      </div>

      <Dialog
        isOpen={addKind !== null}
        title={addKind === 'assembly' ? 'New Assembly' : addKind === 'drawing' ? 'New Drawing' : 'New Part'}
        onClose={() => { setAddKind(null); setDialogError(null) }}
        onConfirm={() => { void handleAdd() }}
        confirmLabel="Create"
        busy={busy.has('add')}
      >
        <input
          type="text"
          placeholder={addKind === 'assembly' ? 'Assembly name' : addKind === 'drawing' ? 'Drawing name' : 'Part name'}
          value={newName}
          onChange={e => setNewName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void handleAdd() }}
          autoFocus
        />
        {dialogError && <p className="error-text">{dialogError}</p>}
      </Dialog>

      <ExportDialog
        isOpen={exportTarget !== null}
        defaultName={exportTarget?.name ?? 'export'}
        formats={(exportTarget && entryExportFormats(exportTarget)) ?? undefined}
        onDownload={handleExportDownload}
        onCancel={() => setExportTarget(null)}
      />

      <StepImportDialog
        isOpen={stepImportFile !== null}
        fileName={stepImportFile?.name ?? ''}
        onImport={mode => {
          const chosen = stepImportFile
          setStepImportFile(null)
          if (chosen !== null) void handleUpload(chosen, mode)
        }}
        onCancel={() => setStepImportFile(null)}
      />

      <MessageDialog
        isOpen={stepImportNotice !== null}
        title="STEP Imported"
        message={stepImportNotice ?? ''}
        onClose={() => setStepImportNotice(null)}
      />

      {workspaceId && (
        <WorkspaceEntryMove
          store={store}
          workspace={workspaceId}
          entry={moveTarget}
          entries={entries}
          onClose={() => setMoveTarget(null)}
          onMoved={report => {
            setMoveTarget(null)
            setMoveNotice(entryMoveReportText(report))
          }}
        />
      )}

      <MessageDialog
        isOpen={moveNotice !== null}
        title="Entry Moved"
        variant="success"
        message={moveNotice ?? ''}
        onClose={() => setMoveNotice(null)}
      />

      <Dialog
        isOpen={renameTarget !== null}
        title="Rename Entry"
        onClose={() => { setRenameTarget(null); setDialogError(null) }}
        onConfirm={() => { void handleRenameEntry() }}
        confirmLabel="Rename"
        busy={busy.has('renameEntry')}
      >
        <input
          type="text"
          value={renameName}
          onChange={e => setRenameName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void handleRenameEntry() }}
          aria-label="Entry name"
          autoFocus
        />
        {dialogError && <p className="error-text">{dialogError}</p>}
      </Dialog>

      <Dialog
        isOpen={wsRenameOpen}
        title="Rename Workspace"
        onClose={() => { setWsRenameOpen(false); setDialogError(null) }}
        onConfirm={() => { void handleRenameWorkspace() }}
        confirmLabel="Rename"
        busy={busy.has('rename')}
      >
        <input
          type="text"
          value={wsRenameName}
          onChange={e => setWsRenameName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void handleRenameWorkspace() }}
          aria-label="Workspace name"
          autoFocus
        />
        {dialogError && <p className="error-text">{dialogError}</p>}
      </Dialog>

      <MessageDialog
        isOpen={trashOpen}
        title="Move to Trash"
        message={`Move "${summary?.name ?? 'this workspace'}" to the trash? You can recover it from the library.`}
        variant="error"
        onClose={() => setTrashOpen(false)}
        onConfirm={() => { setTrashOpen(false); void handleTrash() }}
        confirmLabel="Move to Trash"
        cancelLabel="Cancel"
      />

      <Dialog
        isOpen={pruneOpen}
        title="Prune Orphans"
        onClose={() => { setPruneOpen(false); setDialogError(null) }}
        onConfirm={() => { void handlePrune() }}
        confirmLabel="Prune"
        busy={busy.has('prune')}
      >
        <p>
          Pruning moves these files to the workspace trash, where you can restore them. Undo in a
          document that used one does not bring it back.
        </p>
        <ul className="prune-list">
          {orphans.map(orphan => (
            <li key={orphan.id}>{orphan.name} ({formatBytes(fileSizeOf(orphan))})</li>
          ))}
        </ul>
        {dialogError && <p className="error-text">{dialogError}</p>}
      </Dialog>

      <Dialog
        isOpen={pruneBlocked !== null}
        title="Cannot Prune"
        onClose={() => setPruneBlocked(null)}
      >
        <p>An entry is still referenced and was not pruned. Remove the reference first.</p>
        <ul className="where-used-list">
          {pruneBlocked?.map(referrer => (
            <li className="where-used-name" key={referrer.id}>{referrer.name}</li>
          ))}
        </ul>
      </Dialog>

      <Dialog
        isOpen={referenced !== null}
        title="Cannot Delete"
        onClose={() => setReferenced(null)}
      >
        <p>
          {referenced?.entry.name} is still referenced. Remove the reference first, or open the
          entry that uses it.
        </p>
        <ul className="where-used-list">
          {referenced?.referrers.map(referrer => (
            <li key={referrer.id}>
              <button
                type="button"
                className="where-used-open"
                onClick={() => {
                  const entry = entries.find(candidate => candidate.id === referrer.id)
                  setReferenced(null)
                  if (entry) openEntry(entry)
                }}
              >
                {referrer.name}
              </button>
            </li>
          ))}
        </ul>
      </Dialog>
    </div>

    <DropOverlay visible={fileDrop.active} label="Drop files to add to this workspace" />
    </>
  )
}

