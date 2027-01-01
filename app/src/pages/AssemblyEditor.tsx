import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAssemblyDoc } from '@/hooks/useAssemblyDoc'
import { errorMessage } from '@/utils/core/errorMessage'
import { useAssemblySolve } from '@/hooks/useAssemblySolve'
import { useAssemblyWorkspaceFollow } from '@/hooks/useAssemblyWorkspaceFollow'
import { capturePreview } from '@/persistence/previewStore/capture'
import { useAssemblyUndoRedo } from '@/hooks/useAssemblyUndoRedo'
import { useAssemblyClipboard, assemblyCopyHandles } from '@/hooks/useAssemblyClipboard'
import { useViewOptionsDocument } from '@/hooks/useViewOptionsDocument'
import { ASSEMBLY_UNDO_LABELS } from '@/utils/core/assemblyUndoLabels'
import type { ViewOptionKey, ViewOptionValue } from '@/utils/viewOptions'
import { assemblyHistory } from '@/stores/assemblyHistory'
import { useAssemblyStore, setAssemblyCallbacks, DEFAULT_ASSEMBLY_EDITOR_DATA, type MateFieldTarget } from '@/stores/assemblyStore'
import { useSolverStore } from '@/stores/solverStore'
import { useToast } from '@/contexts/ToastContext'
import LoadingOverlay from '@/components/dialogs/LoadingOverlay'
import EditorErrorBoundary from '@/components/misc/EditorErrorBoundary'
import AssemblyViewport, { type AssemblyViewportHandle } from '@/components/Viewport/AssemblyViewport'
import ViewOptionsButton from '@/components/Viewport/ViewOptionsButton'
import { SectionPanel } from '@/components/Viewport/SectionPanel'
import { SectionCornerButton } from '@/components/Viewport/SectionCornerButton'
import { SectionAssemblyPick } from '@/components/Viewport/SectionAssemblyPick'
import { sectionCardVisible, useSectionStore } from '@/stores/sectionStore'
import { SECTION_VIEW_SUBJECT, type ReportSubject } from '@/stores/reportContext'
import { useReportEditorState } from '@/hooks/useReportEditorState'
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard'
import { discardUnsavedEdits } from '@/recovery/discardUnsavedEdits'
import { useOpenEntryInNewTab } from '@/hooks/useOpenEntryInNewTab'
import { confirmDiscardUnsavedChanges, useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { useAssemblyCommands } from '@/pages/AssemblyKeyboardShortcuts'
import { insertMateCommand, type AssemblyCommandContext } from '@/session/assemblyCommandSpecs'
import { CommandRegistryProvider, useCommandRegistryWithContext } from '@/contexts/CommandRegistryContext'
import { editingInstanceHandle as editingInstanceHandleOf, editingMateId as editingMateIdOf } from '@/utils/assemblyEditingSubject'
import {
  findInstance,
  findMate,
  mintFeatureId,
  mintInstanceHandle,
  partInstances,
} from '@/utils/assemblyMutations'
import {
  planPartArray,
  type ArrayMode,
  type ArrayParams,
  type ArraySource,
  type CircularArrayParams,
  type LinearArrayParams,
} from '@/utils/assemblyArray'
import { fixFirstPart, runAssemblyOperation, type AddPartInput, type AssemblyOperationId, type AssemblyOperationInputs } from '@/utils/assemblyOperations'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { interpretEntry } from '@/workspace/kinds'
import { circularAssemblyRefusal, cyclePath } from '@/workspace/refs'
import type { EntryMeta, ReferenceEdges } from '@/workspace/types'
import { addStepAssembly, addStepPart, STEP_NO_SOLIDS } from '@/workspace/stepPart'
import { splitStepViaWorker } from '@/kernel/worker/solverClient'
import StepImportDialog from '@/components/dialogs/StepImportDialog'
import type { StepImportMode } from '@/workspace/stepImportMode'
import { stepImportLimitError } from '@/persistence/stepImport'
import { readRowSelection, type AssemblySubject } from '@/utils/assemblySelection'
import { executeCommand } from '@/hooks/commandRegistry'
import type { CommandName } from '@/utils/core/commandNames'
import { modalOwnsEscape } from '@/utils/core/modalEscape'
import { AssemblyDocumentPanel } from '@/components/layout/AssemblyDocumentPanel'
import { AssemblyEditPanel } from '@/components/layout/AssemblyEditPanel'
import { MATE_KIND_ICONS } from '@/components/layout/mateKindIcons'
import { Icon } from '@/components/shared/Icon'
import { PanelsToggle } from '@/components/layout/PanelsToggle'
import { MateEditor } from '@/components/layout/MateEditor'
import { PartInstanceEditor } from '@/components/layout/PartInstanceEditor'
import AssemblyPartPicker, { type AssemblyPartPickerMode } from '@/components/dialogs/AssemblyPartPicker'
import AssemblyArrayDialog from '@/components/dialogs/AssemblyArrayDialog'
import PartChooserDialog from '@/components/dialogs/PartChooserDialog'
import RenameDialog from '@/components/dialogs/RenameDialog'
import TileMenu from '@/components/dialogs/TileMenu'
import { assemblyMenuItems } from '@/utils/assemblyContextMenu'
import { FailureDialog } from '@/components/shared/FailurePanel'
import AssemblyExport, { type AssemblyExportHandle } from '@/pages/AssemblyExport'
import { getAssemblyBuiltins } from '@/utils/assemblyRender'
import { assemblyVerdict } from '@/utils/core/assemblyStatus'
import { MATE_KINDS, MATE_KIND_LABELS } from '@/utils/mateKinds'
import { instanceLabel, MISSING_PART_LABEL, type PartRefsByDoc } from '@/utils/instanceLabel'
import type { PartRef } from '@/utils/partRefs'
import { NO_PARTS_TO_PLACE } from '@/utils/partRefs'
import { workspacePartRefsResolver, type PartRefsResolver } from '@/workspace/partRefsLookup'
import AssemblyToolbar from '@/pages/AssemblyToolbar'
import AssemblyMeasurementDisplay from '@/components/layout/AssemblyMeasurementDisplay'
import AssemblyDofReadout from '@/components/layout/AssemblyDofReadout'
import type { MateKind, MateFeatureDef, MateRef, PartInstance, Transform3D } from '@/types/cad'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import featureLinearPatternIcon from '@/assets/icons/feature-linear-pattern.svg'
import featureCircularPatternIcon from '@/assets/icons/feature-circular-pattern.svg'
import measurementIcon from '@/assets/icons/measurement.svg'
import '@/pages/Part.css'
import '@/pages/Assembly.css'

// The empty view shared by every render before the workspace list lands.
const NO_DOC_NAMES: Record<string, string> = {}

// One entry list read four ways: tree labels, the live-part and live-assembly
// sets the mutation guard checks, the instance editor's rebind options and the
// picker's grouped tile source. They are built together so no path can update
// some of them and leave the rest stale.
interface PartListView {
  names: Record<string, string>
  entries: EntryMeta[]
}

export default function AssemblyEditor({
  uuid,
  workspaceId,
  partRefsResolver,
}: {
  uuid: string
  workspaceId?: string
  // Test seam: resolve a part document's manifest without a worker.
  partRefsResolver?: PartRefsResolver
}) {
  const {
    doc,
    setDoc,
    docRef,
    loading,
    error,
    loadFailure,
    docName,
    instances,
    mates,
    saveDoc,
    renameDoc,
    cloneDoc,
  } = useAssemblyDoc(uuid, workspaceId)
  const navigate = useNavigate()
  const toast = useToast()
  // The load refusal has its own terminal panel below (or a failed Result's
  // message); everything that fails after the editor is up is a rejection the
  // user has to see, and a save or rename failure is sticky until it clears.
  const shownError = useRef<string | null>(null)
  useEffect(() => {
    if (error !== null && doc !== null) {
      shownError.current = error
      toast.reject(error, { persist: true })
      return
    }
    if (shownError.current !== null) {
      toast.dismiss(shownError.current)
      shownError.current = null
    }
  }, [error, doc, toast])
  // One mounted dialog serves both gestures. Rebind carries the handle and the
  // doc it binds, so the picker can mark the current tile and the confirm knows
  // what to write; insert carries neither.
  const [picker, setPicker] = useState<AssemblyPartPickerMode | null>(null)
  const pickerOpen = picker !== null
  // The array dialog's mode and the source handles frozen when it opened. The
  // confirm still re-resolves each handle against the live document.
  const [arrayDialog, setArrayDialog] = useState<{ mode: ArrayMode; handles: string[] } | null>(null)
  // A multi-part document's rebind asks which part to use.
  const [partChoice, setPartChoice] = useState<{
    handle: string
    docId: string
    docName: string
    parts: readonly PartRef[]
    currentPartId?: string
  } | null>(null)
  // The part manifests behind the labels and the missing-part rule.
  const [partRefs, setPartRefs] = useState<PartRefsByDoc>({})
  const [partRefsLoaded, setPartRefsLoaded] = useState<Record<string, boolean>>({})
  const partRefCache = useRef(new Map<string, Promise<PartRef[]>>())
  const partRefGeneration = useRef(0)
  // The mate the tridot menu asked to rename, with the name the row was showing
  // so the dialog opens pre-filled even when the mate has no explicit label.
  const [renameMateTarget, setRenameMateTarget] = useState<{ id: string; currentName: string } | null>(null)
  // Declared here rather than beside handleSave below: the first-solve preview
  // capture reads it, and that callback has to exist before the solve hook.
  const viewportRef = useRef<AssemblyViewportHandle>(null)
  const handleFirstSolve = useCallback(() => {
    // Thumbnail the solved scene, the part editor's first-solve capture for the
    // assembly: saving was the only writer of a preview, so an assembly opened
    // and never saved had none. It waits for the viewport's own fit, so the
    // live fit frames the assembly rather than whatever camera was live when
    // the solve landed; the capture itself re-frames home at the thumbnail
    // margin and restores the camera. Best-effort and fire-and-forget -- a
    // viewport that is absent, has no GL context or never fits is a miss, never
    // an error -- and the key is the save path's, so both writers address one
    // record.
    viewportRef.current?.whenFramed?.(() => {
      void capturePreview(viewportRef.current?.capturePreviewThumbnail, workspaceId, uuid)
    })
  }, [uuid, workspaceId])
  const { requestSolve, rebuild, referencesChanged } = useAssemblySolve(uuid, doc, { onFirstSolve: handleFirstSolve })
  const {
    commitSession,
    cancelSession,
    mutate,
    mutateOneShot,
    mutateOneShotGroup,
    handleUndo,
    handleRedo,
  } = useAssemblyUndoRedo(docRef, setDoc, requestSolve)

  // Undo/redo must never move the camera: disarm any pending load fit before
  // the document swap and its re-solve, matching the part editor's rule.
  const handleUndoNoFit = useCallback(() => {
    viewportRef.current?.cancelPendingFit?.()
    handleUndo()
  }, [handleUndo])
  const handleRedoNoFit = useCallback(() => {
    viewportRef.current?.cancelPendingFit?.()
    handleRedo()
  }, [handleRedo])

  // The view options are the assembly document's own `view` block: publish the
  // projection and route each row through the one-shot mutation funnel so it is
  // undoable and saved with the assembly.
  const handleSetViewOption = useCallback((key: ViewOptionKey, value: ViewOptionValue) => {
    mutateOneShot(ASSEMBLY_UNDO_LABELS.setViewOption, { type: 'set_view_option', key, value })
  }, [mutateOneShot])
  useViewOptionsDocument(doc, handleSetViewOption)
  // One store-owned tagged subject instead of two independent ids: the part
  // handle and the mate id are read off its two arms, so both can never be live.
  const subject = useAssemblyStore(s => s.subject)
  const selectedPartHandle = subject?.kind === 'part' ? subject.handle : null
  const selectedMateId = subject?.kind === 'mate' ? subject.id : null
  // The tree's row selection, beside the one subject: the rows drawn as selected
  // and the target list a bulk Hide/Show writes. Both lists read it here so the
  // viewport's menu resolves its visibility command against the same set.
  const rowSelection = useAssemblyStore(s => s.rowSelection)
  // The menu the viewport's right-click opened. The tree keeps its own menu
  // state; this slice is the page-owned surface's.
  const contextMenu = useAssemblyStore(s => s.contextMenu)
  const activeMateField = useAssemblyStore(s => s.activeMateField)
  const setFlipRowMate = useAssemblyStore(s => s.setFlipRowMate)
  const solveStatus = useAssemblyStore(s => s.solveStatus)
  const localAnchors = useAssemblyStore(s => s.localAnchors)
  const anchorDescriptors = useAssemblyStore(s => s.anchorDescriptors)
  const flatInstances = useAssemblyStore(s => s.flatInstances)
  const sheetParts = useAssemblyStore(s => s.sheets)
  // The assembly solve mirrors its running flag into the solver store for the
  // shared LoadingOverlay; the Parts header's rebuild button reads the same flag,
  // so a running solve spins it and refuses a second request.
  const isSolving = useSolverStore(s => s.isSolving)
  // One store-owned tagged subject instead of two useState ids. The selectors
  // are the only place "which editor is open" is read.
  const editingSubject = useAssemblyStore(s => s.editingSubject)
  const editingMateId = editingMateIdOf(editingSubject)
  const editingInstanceHandle = editingInstanceHandleOf(editingSubject)
  // The section card is viewer state of its own, so it keeps the right column
  // mounted even when no instance or mate is being edited.
  const sectionShowing = useSectionStore(sectionCardVisible)

  // The phone drawer's open flag, the part editor's twin: below the breakpoint
  // Part.css hides the tree and the toolbar's one toggle reopens it as a strip
  // over the editor. Above it the flag is inert.
  const [panelsOpen, setPanelsOpen] = useState(false)

  // The pose basis each instance editor was opened against. Frozen so a
  // background solve cannot move the number fields the user is typing in;
  // recaptured when a different instance is edited. The operation bake reads
  // the live settledPoses() fresh, so the frozen fields and the committed pose
  // are allowed to differ while a solve is still settling.
  const [poseBasis, setPoseBasis] = useState<{ handle: string; pose?: Transform3D } | null>(null)

  // The open workspace session, installed by WorkspacePage. The tree labels
  // parts from it and the add_part guard checks its live part entries; it never
  // reaches across the library.
  const session = useWorkspaceSessionStore(s => s.session)

  // Part document names, so the tree shows 'Bracket' rather than the raw uuid,
  // plus the instance editor's rebind options: this workspace's parts, minus
  // the assembly itself (pointing an instance at its own assembly is a cycle).
  // This one list is also the picker's tile source and the add_part guard's
  // live-part set, so the names, the guard and the tiles can never disagree
  // about which parts exist. A read failure is kept rather than swallowed: the
  // picker shows it, since a list that never lands is otherwise an Insert
  // button with nothing to pick and no reason why.
  const [partList, setPartList] = useState<PartListView | null>(null)
  const [partListError, setPartListError] = useState<string | null>(null)
  // A read is in flight. The picker shows its spinner and refuses to confirm
  // while this is true, so the previous rows cannot be inserted against a
  // workspace that has since dropped one of them.
  const [partListRefreshing, setPartListRefreshing] = useState(false)
  // The workspace reference graph, refreshed with the list. Cycles are a
  // placement rule over this graph, so the picker and the operation guard read
  // the same snapshot.
  const [references, setReferences] = useState<ReferenceEdges>({})
  const docNames = partList?.names ?? NO_DOC_NAMES
  // Null until the list lands: an empty set would be a real answer (no parts),
  // but an unloaded one must not refuse a pick the user just made.
  const knownPartIds = useRef<ReadonlySet<string> | null>(null)
  const knownAssemblyIds = useRef<ReadonlySet<string> | null>(null)
  // The newest list request only. Two reads are in flight whenever the picker
  // opens (the mount read is still going), and an older answer landing last
  // would overwrite the newer guard set with the stale one, which is the exact
  // mismatch this list exists to prevent.
  const listReqRef = useRef(0)

  const applyPartList = useCallback((list: readonly EntryMeta[], edges: ReferenceEdges) => {
    // A list refresh follows a workspace revision: a part_style rename changes
    // the manifest, so drop the cached resolves and ask again.
    partRefGeneration.current += 1
    partRefCache.current = new Map()
    setPartRefsLoaded({})
    const names: Record<string, string> = {}
    const parts = new Set<string>()
    const assemblies = new Set<string>()
    for (const entry of list) {
      names[entry.id] = entry.name
      const interpreted = interpretEntry({ kind: entry.kind, name: entry.name, docKind: entry.docKind })
      if (!interpreted.ok) continue
      if (interpreted.docKind === 'part') parts.add(entry.id)
      else if (interpreted.docKind === 'assembly') assemblies.add(entry.id)
    }
    knownPartIds.current = parts
    knownAssemblyIds.current = assemblies
    setReferences(edges)
    setPartList({ names, entries: list as EntryMeta[] })
  }, [])

  // The list is a view, not the document: refresh it on mount, when the picker
  // opens, when the instance editor opens, after a STEP import, and whenever the
  // workspace revision moves (useAssemblyWorkspaceFollow), so a part
  // or assembly added or deleted in another tab is pickable (or gone) without
  // reopening the assembly. The picker reads the same list, so its tiles and
  // the add_part guard learn about that part together.
  const refreshPartList = useCallback((isCancelled: () => boolean = () => false) => {
    const reqId = ++listReqRef.current
    const current = () => reqId === listReqRef.current && !isCancelled()
    if (!session) {
      knownPartIds.current = null
      knownAssemblyIds.current = null
      // Deferred a microtask: a synchronous clear here is a setState inside the
      // mount effect's body, and nothing may be picked before it lands anyway.
      queueMicrotask(() => {
        if (!current()) return
        setPartList(null)
        setPartListError(null)
        setPartListRefreshing(false)
      })
      return
    }
    // A read is a pending answer, not an empty one: mark it before the request
    // so the picker cannot confirm a row from the previous read while the
    // workspace may already have dropped it. Same microtask reason as above.
    queueMicrotask(() => {
      if (!current()) return
      setPartListError(null)
      setPartListRefreshing(true)
    })
    Promise.all([session.listEntries(), session.referenceEdges()])
      .then(([list, edges]) => {
        if (!current()) return
        applyPartList(list, edges)
        setPartListRefreshing(false)
      })
      .catch(e => {
        if (!current()) return
        setPartListError(errorMessage(e, 'Failed to list workspace documents'))
        setPartListRefreshing(false)
      })
  }, [session, applyPartList])

  // The picker's zero-arg refresh. Kept as a stable callback rather than an
  // inline arrow: the picker re-runs its open effect when this identity
  // changes, and a fresh arrow per render would read the list again on every
  // landing (a refresh loop).
  const refreshPartListNow = useCallback(() => refreshPartList(), [refreshPartList])

  useEffect(() => {
    let cancelled = false
    refreshPartList(() => cancelled)
    return () => { cancelled = true }
  }, [refreshPartList])
  useAssemblyWorkspaceFollow(refreshPartList, referencesChanged)

  // The stored graph does not yet know about the open document's own unsaved
  // instances, and the open document is exactly the host a new placement is
  // tested against. Merging its live instance list into its outgoing edges is
  // what makes two unsaved placements in one session see each other.
  const effectiveReferences = useMemo(() => ({
    ...references,
    [uuid]: instances.map(inst => inst.doc_id),
  }), [references, instances, uuid])

  const cycleReasonFor = useCallback((docId: string): string | undefined => {
    const path = cyclePath(effectiveReferences, uuid, docId)
    if (path === null) return undefined
    return circularAssemblyRefusal(uuid, docId, path, id => docNames[id])
  }, [effectiveReferences, uuid, docNames])

  // The live entries the picker tiles are also the ids a rebind may name. One
  // set keeps the current-part chip, the tiles and the add_part guard from
  // disagreeing about which documents exist; a part whose id is not here is
  // dangling and the editor says so.
  const rebindTargets = useMemo(() => {
    const ids = new Set<string>()
    const assemblies = new Set<string>()
    for (const entry of partList?.entries ?? []) {
      if (entry.id === uuid) continue
      const interpreted = interpretEntry({ kind: entry.kind, name: entry.name, docKind: entry.docKind })
      if (!interpreted.ok) continue
      if (interpreted.docKind !== 'part' && interpreted.docKind !== 'assembly') continue
      ids.add(entry.id)
      if (interpreted.docKind === 'assembly') assemblies.add(entry.id)
    }
    return { ids, assemblies, landed: partList !== null }
  }, [partList, uuid])

  // The editor opens a picker for a dangling doc from the list the open
  // refresh LANDS, not the snapshot it started with. A part deleted since the
  // last read would otherwise keep a healthy-looking chip and no repair.
  const refsResolver = useMemo(
    () => partRefsResolver ?? workspacePartRefsResolver(session),
    [partRefsResolver, session],
  )

  const loadRefs = useCallback((docId: string): Promise<PartRef[]> => {
    const cached = partRefCache.current.get(docId)
    if (cached !== undefined) return cached
    const generation = partRefGeneration.current
    const pending: Promise<PartRef[]> = refsResolver(docId).then(refs => {
      if (generation === partRefGeneration.current) {
        setPartRefs(prev => ({ ...prev, [docId]: refs }))
        setPartRefsLoaded(prev => (prev[docId] ? prev : { ...prev, [docId]: true }))
      }
      return refs
    }).catch(e => {
      if (partRefCache.current.get(docId) === pending) partRefCache.current.delete(docId)
      if (generation === partRefGeneration.current) {
        setPartRefsLoaded(prev => (prev[docId] ? prev : { ...prev, [docId]: true }))
      }
      throw e
    })
    partRefCache.current.set(docId, pending)
    return pending
  }, [refsResolver])

  // Load manifests for the live part documents the instances reference.
  useEffect(() => {
    for (const inst of instances) {
      if (!rebindTargets.ids.has(inst.doc_id) || rebindTargets.assemblies.has(inst.doc_id)) continue
      if (partRefsLoaded[inst.doc_id]) continue
      void loadRefs(inst.doc_id).catch(() => {})
    }
  }, [instances, rebindTargets, partRefsLoaded, loadRefs])

  const instanceNeedsRebind = useCallback((inst: PartInstance): boolean => {
    if (!rebindTargets.ids.has(inst.doc_id)) return true
    if (rebindTargets.assemblies.has(inst.doc_id)) return false
    if (!partRefsLoaded[inst.doc_id]) return false
    const refs = partRefs[inst.doc_id]
    if (refs === undefined) return false
    if (refs.length === 0) return true
    if (inst.part_id !== undefined) return !refs.some(ref => ref.partId === inst.part_id)
    return refs.length > 1
  }, [rebindTargets, partRefsLoaded, partRefs])

  const pendingAutoRebind = useRef<string | null>(null)
  useEffect(() => {
    const handle = pendingAutoRebind.current
    if (!handle || !rebindTargets.landed) return
    // A different subject (or no editor at all) means this gesture was already
    // retired; a late answer must not raise a dialog over the new one.
    if (editingInstanceHandleOf(useAssemblyStore.getState().editingSubject) !== handle) return
    const doc = docRef.current
    const inst = doc ? findInstance(doc, handle) : undefined
    if (!inst) {
      pendingAutoRebind.current = null
      return
    }
    const live = rebindTargets.ids.has(inst.doc_id)
    if (!live) {
      pendingAutoRebind.current = null
      setPicker({ kind: 'rebind', handle, currentDocId: inst.doc_id, ...(inst.part_id !== undefined && { currentPartId: inst.part_id }) })
      return
    }
    if (rebindTargets.assemblies.has(inst.doc_id)) {
      pendingAutoRebind.current = null
      return
    }
    if (!partRefsLoaded[inst.doc_id]) return
    if (instanceNeedsRebind(inst)) {
      pendingAutoRebind.current = null
      setPicker({ kind: 'rebind', handle, currentDocId: inst.doc_id, ...(inst.part_id !== undefined && { currentPartId: inst.part_id }) })
    } else {
      pendingAutoRebind.current = null
    }
  }, [rebindTargets, partRefsLoaded, instanceNeedsRebind, docRef])

  // An explicit open or dismiss retires the pending auto-open: a cancel must
  // not have the refresh raise the same dialog again a moment later.
  const closePicker = useCallback(() => {
    pendingAutoRebind.current = null
    setPicker(null)
  }, [])

  // Read from the landed list's state, not the refs the commands use, so a row,
  // a menu or a card drawn before the list landed redraws with the right kind.
  const knownKind = useCallback((docId: string): 'part' | 'assembly' | undefined => {
    if (rebindTargets.assemblies.has(docId)) return 'assembly'
    return rebindTargets.ids.has(docId) ? 'part' : undefined
  }, [rebindTargets])

  // The hook's memo is what goes into the store, not a second extraction of the
  // same features. This is a de-duplication and nothing more: the memo is keyed
  // on `doc`, so it mints a fresh array on exactly the events the local helper
  // did, and the two filtered and mapped identically. What it buys is that they
  // can no longer drift apart while the effect names one in its deps and uses
  // the other. Keeping the render tree stable across a doc edit that moved no
  // part is a separate mechanism, and it lives in the store (`sameInstances`).
  useEffect(() => {
    if (doc) {
      useAssemblyStore.getState().setSnapshot({
        ...useAssemblyStore.getState(),
        doc,
        instances,
        mates,
      })
    }
  }, [doc, instances, mates])

  // Unmount-only: the editor is going away with a pinned coalescing session.
  // Commit so the session's edits are not stranded mid-teardown, not so they
  // stay undoable: the next mount's load calls clearAssemblyHistory, which
  // wipes this very entry before any editor can consume it. What keeps the
  // edits is useUnsavedChangesGuard and the header/breadcrumb discard prompt,
  // which resolve long before this runs. Callback de-registration is a separate
  // effect below, so a mid-session re-registration can no longer commit (and
  // split) a session that is still being edited. commitSession is stable (its
  // only dep is docRef, a stable ref), so this effect never re-fires while
  // mounted.
  useEffect(() => {
    return () => { commitSession() }
  }, [commitSession])

  // The store owns the drag/gizmo state machine but not the document; give it
  // the hook's doc mutators and the one-solve-per-pointer-up trigger. Drag
  // commits and [Delete] deletes are one-shot, ref picks fold into the open
  // edit session.
  useEffect(() => {
    setAssemblyCallbacks({
      mutateDoc: mutateOneShot,
      mutateDocSession: mutate,
      requestSolve,
    })
    return () => {
      // De-registration only. The unmount commit above is its own effect so a
      // re-registration while a pinned session is live cannot close it.
      setAssemblyCallbacks(null)
    }
  }, [mutateOneShot, mutate, requestSolve])

  // The store is module-level and survives a remount, so a new document would
  // otherwise inherit the previous one's manipulation/picks/selection, which
  // describe geometry it does not have. Deliberately unmount-only, mirroring
  // the part editor's resetTransientState cleanup; the load path in
  // useAssemblyDoc resets the same fields before setDoc.
  //
  // resetTransientAssemblyState alone leaves the solved-scene fields (doc,
  // instances, mates, bodies, transforms, edgeCurves, anchors, pickGeometry)
  // untouched, since those are React-mirrored via setSnapshot,
  // not store-owned. Without also resetting them here, the module-level store
  // keeps assembly A's scene until assembly B's own first solve overwrites it,
  // so the very first render of B briefly paints A's stale bodies/transforms.
  // setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA) clears exactly those fields,
  // mirroring useSyncPartEditorStore's unmount reset for the part editor.
  useEffect(() => {
    return () => {
      const store = useAssemblyStore.getState()
      store.setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
      store.resetTransientAssemblyState()
    }
  }, [])

  // Nothing renders until the assembly has been solved once: the bodies dict is
  // filled only by a solve, never by loading the doc.
  const solvedOnce = useRef(false)
  useEffect(() => {
    if (!doc || solvedOnce.current) return
    solvedOnce.current = true
    requestSolve()
  }, [doc, requestSolve])

  const openPicker = useCallback(() => setPicker({ kind: 'insert' }), [])

  // The array command's front half: the clipboard's one selection rule, filtered
  // to live instances in document order, opens the dialog without touching an
  // open edit session. Nothing selected means a toast and no dialog.
  const openArrayDialog = useCallback((mode: ArrayMode) => {
    const live = assemblyHistory.doc()
    if (live === null) {
      toast.reject('The assembly is not open.')
      return
    }
    const selected = new Set(assemblyCopyHandles())
    const handles = partInstances(live)
      .map(instance => instance.handle)
      .filter(handle => selected.has(handle))
    if (handles.length === 0) {
      toast.reject('Select a part to array first.')
      return
    }
    setArrayDialog({ mode, handles })
  }, [toast])

  const exportRef = useRef<AssemblyExportHandle>(null)
  const openExport = useCallback(() => exportRef.current?.openExport(), [])

  const handleSave = useCallback(async () => {
    // Capture a thumbnail of the solved scene on save, like the part editor:
    // the capture re-frames home at the thumbnail margin and restores the
    // camera. The capturer is optional: the save still proceeds when the
    // viewport is absent. The boolean rides back to the toolbar so a failed
    // save never flashes its saved check.
    if (!uuid || !doc) return false
    return saveDoc(uuid, doc, viewportRef.current?.capturePreviewThumbnail)
  }, [uuid, doc, saveDoc])

  // Declared after handleSave so the header's "Save & Exit" gets the real
  // function rather than a temporal-dead-zone reference.
  useUnsavedChangesGuard(handleSave)

  // Register the durable discard for this editor's document: assembly documents
  // carry no recovery journal (docId null), so only the workspace working copy
  // is reset, and only when it is ahead.
  useEffect(() => {
    if (!uuid) return
    useUnsavedChangesStore.getState().setDiscardHandler(() =>
      discardUnsavedEdits({ workspace: workspaceId ?? null, docId: null }),
    )
    return () => { useUnsavedChangesStore.getState().setDiscardHandler(null) }
  }, [uuid, workspaceId])

  const handleClone = useCallback(async () => {
    if (!uuid) return
    try {
      const data = await cloneDoc(uuid)
      // The clone is taken from the stored document, so walking onto it would
      // leave this editor's unsaved edits behind: another exit from the entry
      // route, and it asks like every other one.
      const target = `/workspaces/${workspaceId ?? uuid}/entries/${data.uuid}`
      if (confirmDiscardUnsavedChanges(() => navigate(target))) navigate(target)
    } catch (e) {
      toast.reject(errorMessage(e, 'Failed to clone document'))
    }
  }, [uuid, workspaceId, cloneDoc, navigate, toast])

  const handleRename = useCallback(
    (name: string) => renameDoc(uuid, name),
    [renameDoc, uuid],
  )

  // At most one editor is open at a time. Opening a new one (a mate insert, a
  // pencil click) first closes any open editor, committing its coalesced session
  // so each subject's edits land in their own step and no two editors ever share
  // the one pending buffer.
  const closeOpenEditor = useCallback(() => {
    commitSession()
    useAssemblyStore.getState().closeEditor()
  }, [commitSession])

  // Run a table operation against the live doc and the page's effects. The
  // operation decides bake/undo/solve; the page only supplies the context. The
  // generic keeps the payload typed per operation: command specs parse their
  // params before they get here, so no payload crosses this boundary as
  // `unknown`.
  const runOperation = useCallback(<K extends AssemblyOperationId>(id: K, payload: AssemblyOperationInputs[K]) => {
    runAssemblyOperation(id, payload, {
      doc: docRef.current,
      liveDoc: () => assemblyHistory.doc(),
      transforms: useAssemblyStore.getState().settledPoses(),
      // I8: the outward link a part instance authors is refused at the mutation
      // unless the doc it names is a live part or assembly entry in this
      // workspace.
      knownPartIds: knownPartIds.current ?? undefined,
      knownAssemblyIds: knownAssemblyIds.current ?? undefined,
      // The cycle guard's graph, with the open document's live instances merged
      // in by `effectiveReferences`. An instance may never point at an assembly
      // that already contains this one.
      references: effectiveReferences,
      nameOf: (docId: string) => docNames[docId],
      assemblyDocId: uuid,
      applySession: mutate,
      applyOneShot: mutateOneShot,
      requestSolve,
      requestSolveOrDefer: () => useAssemblyStore.getState().requestSolveOrDefer(),
    })
  }, [docRef, mutate, mutateOneShot, requestSolve, uuid, effectiveReferences, docNames])

  // Every way to insert ends here, and what it placed arrives selected so it can
  // be dragged at once: the paste rule. Only the first part of an assembly
  // cannot, as it arrives fixed until the user unfixes it. The page names the
  // handles up front, as the engine does not report the ones it would mint. A
  // refused operation throws past the selection, which then stays as it was.
  const insertParts = useCallback((parts: readonly AddPartInput[]) => {
    const live = assemblyHistory.doc()
    if (live === null) return
    const handles = new Set<string>()
    const placed = fixFirstPart(live, parts).map(part => {
      const handle = mintInstanceHandle(live, handles)
      handles.add(handle)
      return { ...part, handle }
    })
    closeOpenEditor()
    if (placed.length === 1) runOperation('add_part', placed[0])
    else runOperation('add_parts', placed)
    const after = assemblyHistory.doc()
    if (after === null || !findInstance(after, placed[0].handle)) return
    useAssemblyStore.getState().selectPartRows([...handles])
  }, [closeOpenEditor, runOperation])
  const insertPart = useCallback((part: AddPartInput) => insertParts([part]), [insertParts])

  // The array dialog's confirm: close the dialog, re-read the live document and
  // settled poses, resolve every source handle and its live workspace entry,
  // plan the copies, and only then land the batch through insertParts. Any
  // refusal, preflight or engine, toasts and writes nothing.
  const handleArrayConfirm = useCallback((mode: ArrayMode, params: ArrayParams) => {
    const dialog = arrayDialog
    setArrayDialog(null)
    if (dialog === null) return
    const live = assemblyHistory.doc()
    if (live === null) {
      toast.reject('The assembly is not open.')
      return
    }
    const poses = useAssemblyStore.getState().settledPoses()
    const sources: ArraySource[] = []
    for (const handle of dialog.handles) {
      const instance = findInstance(live, handle)
      if (instance === undefined) {
        toast.reject('A selected part is no longer in the assembly.')
        return
      }
      const liveParts = knownPartIds.current
      if (liveParts !== null
          && !liveParts.has(instance.doc_id)
          && !knownAssemblyIds.current?.has(instance.doc_id)) {
        toast.reject('Part is not a live entry in this workspace')
        return
      }
      sources.push({
        handle,
        docId: instance.doc_id,
        docRev: instance.doc_rev,
        transform: poses[handle] ?? instance.transform,
      })
    }
    const plan = mode === 'linear'
      ? planPartArray(sources, params as LinearArrayParams)
      : planPartArray(sources, params as CircularArrayParams)
    if (!plan.ok) {
      toast.reject(plan.error)
      return
    }
    if (plan.parts.length === 0) return
    try {
      insertParts(plan.parts)
    } catch (error) {
      toast.reject(errorMessage(error, 'Failed to array parts'))
    }
  }, [arrayDialog, insertParts, toast])

  // Ctrl+C / Ctrl+V of part instances. The guard sets and names are read at
  // event time through the hook's ref, so a paste checks the list as it stands.
  useAssemblyClipboard({
    liveDoc: () => assemblyHistory.doc(),
    workspace: workspaceId ?? session?.workspace ?? uuid,
    knownPartIds: () => knownPartIds.current,
    knownAssemblyIds: () => knownAssemblyIds.current,
    nameOf: (docId: string) => docNames[docId],
    cycleReasonFor,
    partsCentre: handles => viewportRef.current?.partsCentre(handles) ?? null,
    shiftToCursor: centre => viewportRef.current?.shiftToCursor(centre) ?? null,
    // The pasted rows become the subject, so an open editor on another subject
    // commits and closes first, as opening any other editor does.
    paste: input => {
      const live = assemblyHistory.doc()
      if (live === null) return
      closeOpenEditor()
      runOperation('paste_parts', { ...input, parts: fixFirstPart(live, input.parts) })
    },
    reject: toast.reject,
    info: toast.info,
  })

  // Insert a mate with both references empty, open its editor and arm ref_a, so
  // the very next click in the viewport aims the first reference. The append
  // itself is wired in the static insert_mate_* specs (mint the id, close the
  // previous session, run add_mate); this is only the editor side effect after
  // it lands.
  const handleMateInserted = useCallback((id: string, _kind: MateKind) => {
    const store = useAssemblyStore.getState()
    store.selectMate(id)
    store.openMateEditor(id)  // a fresh mate opens straight into its editor
    store.setActiveMateField({ featureId: id, field: 'ref_a' })
  }, [])

  // The [Delete] key maps to `delete_selected`; the store decides whether that
  // is the selected mate or the selected part and closes its editor when it is
  // the deleted subject.
  const handleDeleteSelected = useCallback(() => {
    useAssemblyStore.getState().deleteSelected()
  }, [])

  // The tree row's delete action. It routes through the same store action as the
  // [Delete] key, so the two cannot drift; the store closes the editor that named
  // the deleted subject.
  const handleDeleteSubject = useCallback((subjectToDelete: AssemblySubject) => {
    useAssemblyStore.getState().deleteSubject(subjectToDelete)
  }, [])

  const closeContextMenu = useCallback(() => useAssemblyStore.getState().closeContextMenu(), [])

  // One dispatch path for every page-level command. A failed Result is a
  // refusal the user has to see: the tree and editor commands used to drop it,
  // which left visibility toggles and edits looking dead. Dialog-opening and
  // no-document commands still do their thing (their Result is ok); the helper
  // only adds the failure report every command's caller owes the user.
  const runCommand = useCallback((id: CommandName, input?: unknown) => {
    const result = executeCommand(id, input)
    if (!result.ok) toast.reject(result.message)
  }, [toast])

  // Both modes commit through the registry, the one path every other mutation
  // takes. Rebind names the instance the dialog was opened for; confirming the
  // doc it already binds is a no-op close, not an undo step that changes
  // nothing. A refused write comes back as a failed Result and reaches the
  // rejection toast instead of closing the dialog into silence.
  const handlePick = useCallback((docId: string, docRev: number) => {
    const mode = picker
    const kind = knownKind(docId)
    if (mode?.kind === 'rebind') {
      if (kind === 'assembly') {
        if (docId === mode.currentDocId && mode.currentPartId === undefined) return
        // Rebinding to an assembly clears any old part reference.
        runCommand('set_part_doc', { handle: mode.handle, docId })
        return
      }
      void (async () => {
        let refs: PartRef[]
        try {
          refs = await loadRefs(docId)
        } catch (e) {
          toast.reject(errorMessage(e, 'Failed to read the part document'))
          return
        }
        if (refs.length === 0) {
          toast.reject(NO_PARTS_TO_PLACE)
          return
        }
        if (refs.length === 1) {
          const partId = refs[0].partId
          if (docId === mode.currentDocId && mode.currentPartId === partId) return
          runCommand('set_part_doc', { handle: mode.handle, docId, partId })
          return
        }
        setPartChoice({
          handle: mode.handle,
          docId,
          docName: docNames[docId] ?? docId,
          parts: refs,
          ...(mode.currentPartId !== undefined && { currentPartId: mode.currentPartId }),
        })
      })()
      return
    }
    if (kind === 'assembly') {
      runCommand('add_part', { docId, docRev })
      return
    }
    void (async () => {
      let refs: PartRef[]
      try {
        refs = await loadRefs(docId)
      } catch (e) {
        toast.reject(errorMessage(e, 'Failed to read the part document'))
        return
      }
      if (refs.length === 0) {
        toast.reject(NO_PARTS_TO_PLACE)
        return
      }
      if (refs.length === 1) {
        // A single-part insert keeps the command path, so a registry refusal
        // still reaches the rejection toast and selects through add_part.
        runCommand('add_part', { docId, docRev, partId: refs[0].partId })
        return
      }
      insertParts(refs.map(ref => ({ docId, docRev, partId: ref.partId })))
    })()
  }, [picker, runCommand, knownKind, loadRefs, toast, docNames, insertParts])

  // Import STEP drops a file into the open workspace as its own part document,
  // then instances it through the ordinary add_part command. The store write is
  // one save (the file entry, the part and their edge), so the pair cannot
  // half-exist; undo covers the instance and leaves the part in the workspace,
  // the same way delete_part never deletes the document it placed.
  //
  // A picked file opens the mode dialog first: A is this whole-file import, and
  // B2 splits it into one part per solid (the assembly already exists, so B1
  // would be A and is not offered).
  const [stepImport, setStepImport] = useState<{ fileName: string; bytes: Uint8Array } | null>(null)

  // Every part a gesture just created joins the live-part set before its
  // add_part(s) command runs, so the outward-link guard accepts them; the picker
  // view gets the same entries, so a later rebind can choose them too. The
  // workspace list is asked again afterwards so the optimistic entries and the
  // stored rows cannot drift.
  const registerImportedParts = useCallback((parts: readonly { id: string; name: string }[]) => {
    if (parts.length === 0) return
    if (knownPartIds.current) {
      knownPartIds.current = new Set([...knownPartIds.current, ...parts.map(part => part.id)])
    }
    setPartList(prev => {
      if (prev === null) return prev
      const names = { ...prev.names }
      const entries = [...prev.entries]
      for (const part of parts) {
        names[part.id] = part.name
        if (!entries.some(entry => entry.id === part.id)) {
          // A STEP import always lands a part, so the optimistic row says part
          // even before the store list is asked again.
          entries.push({
            id: part.id,
            path: `documents/${part.name}.yaml`,
            kind: 'document',
            name: part.name,
            docKind: 'part',
          })
        }
      }
      return { names, entries }
    })
    refreshPartList()
  }, [refreshPartList])

  const handleImportStep = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.step,.stp'
    input.onchange = async () => {
      const file = input.files?.[0]
      // Picker cancelled: no file, no action, nothing to report.
      if (!file) return
      const tooBig = stepImportLimitError(file.size)
      if (tooBig) {
        toast.reject(tooBig)
        return
      }
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(await file.arrayBuffer())
      } catch {
        toast.reject('Failed to read STEP file')
        return
      }
      if (bytes.byteLength === 0) {
        toast.reject('STEP file is empty')
        return
      }
      setStepImport({ fileName: file.name, bytes })
    }
    input.click()
  }, [toast])

  // The STEP mode the user picked. A adds the whole file as one part through
  // the ordinary add_part command; B2 splits the file into per-solid STEP bytes,
  // writes one part per solid, and adds every instance in ONE add_parts command
  // so undo covers the whole import. A one-solid file falls through to A: the
  // split proved it has nothing to split, and importing the original bytes keeps
  // the part identical to modes A and B1.
  const handleStepImportConfirm = useCallback(async (mode: StepImportMode) => {
    const picked = stepImport
    setStepImport(null)
    if (picked === null) return
    const workspace = workspaceId ?? session?.workspace ?? uuid
    const importWhole = async (solidCount?: number) => {
      let count = solidCount
      if (count === undefined) {
        // Dynamic import: a test mock of solverClient may omit the probe, while
        // the real module always provides it. A real missing kernel returns null.
        const mod = await import('@/kernel/worker/solverClient') as {
          probeStepViaWorker?: (bytes: Uint8Array) => Promise<{ solidCount: number } | null>
        }
        if (typeof mod.probeStepViaWorker !== 'function') {
          count = 1
        } else {
          const probe = await mod.probeStepViaWorker(picked.bytes)
          if (probe === null) {
            toast.reject('STEP import needs the local kernel; reload the page and try again')
            return
          }
          count = probe.solidCount
        }
      }
      const imported = await addStepPart(workspace, picked.bytes, {
        fileName: picked.fileName,
        solidCount: count,
        partRefsOf: async docId => (await loadRefs(docId)).map(ref => ref.partId),
      })
      registerImportedParts([{ id: imported.partId, name: imported.name }])
      insertParts(imported.partIds.map(partId => ({ docId: imported.partId, docRev: 0, partId })))
    }
    try {
      if (mode === 'part') {
        await importWhole()
        return
      }
      const split = await splitStepViaWorker(picked.bytes)
      if (split === null) {
        toast.reject('STEP splitting needs the local kernel; reload the page and try again')
        return
      }
      if (split.solids.length === 0) {
        toast.reject(STEP_NO_SOLIDS)
        return
      }
      if (split.solids.length === 1) {
        await importWhole(1)
        return
      }
      const imported = await addStepAssembly(workspace, picked.bytes, {
        fileName: picked.fileName,
        mode: 'assembly_split',
        solids: split.solids.map(solid => solid.bytes),
        intoAssembly: uuid,
        partRefsOf: async docId => (await loadRefs(docId)).map(ref => ref.partId),
      })
      registerImportedParts(imported.parts)
      // Build the batch without an unconditional await: the optimistic part ids
      // must reach this tick's insert before the refreshed list can land.
      const batch: AddPartInput[] = []
      for (const part of imported.parts) {
        for (const partId of part.partIds) {
          batch.push({ docId: part.id, docRev: 0, partId })
        }
      }
      insertParts(batch)
    } catch (e) {
      toast.reject(errorMessage(e, 'Failed to import STEP'))
    }
  }, [uuid, workspaceId, session, stepImport, toast, registerImportedParts, insertParts, loadRefs])

  const openEntryInNewTab = useOpenEntryInNewTab(workspaceId ?? uuid)
  const handleOpenPartNewTab = useCallback((handle: string) => {
    const inst = instances.find(i => i.handle === handle)
    if (inst) openEntryInNewTab(inst.doc_id)
  }, [instances, openEntryInNewTab])

  const handleSelect = useCallback((handle: string) => {
    useAssemblyStore.getState().selectPart(handle)
  }, [])

  // Align closes any open instance editor first: the card froze its pose when
  // it opened, so leaving it up would show the old fields and carry them back
  // over the snapped pose on the next edit.
  const handleAlignInstance = useCallback((handle: string) => {
    closeOpenEditor()
    setPoseBasis(null)
    runCommand('align_part', { handle })
  }, [closeOpenEditor, runCommand])

  // Instance edit: open the right edit card and attach the gizmo to the part
  // being edited. Switching editors commits any open session so each edited
  // subject's changes land in their own step. Cancel needs no snapshot of the
  // instance: the hook pins the whole pre-session doc on the session's first
  // edit.
  const handleEditInstance = useCallback((handle: string) => {
    closeOpenEditor()
    pendingAutoRebind.current = null
    // The picker's source is a view of the workspace, not the document: refresh
    // it on open so a part added or deleted in another tab is pickable, or
    // refused before it can be written.
    refreshPartList()
    useAssemblyStore.getState().openInstanceEditor(handle)
    useAssemblyStore.getState().selectPart(handle)
    const doc = docRef.current
    const inst = doc ? findInstance(doc, handle) : undefined
    // A dangling doc_id has no useful edit in this card: the picker is its only
    // repair. Decide it in the effect below when the refresh lands, so a part
    // deleted since the last read opens the picker too.
    if (inst) {
      if (rebindTargets.landed && !rebindTargets.ids.has(inst.doc_id)) {
        setPicker({
          kind: 'rebind', handle, currentDocId: inst.doc_id,
          ...(inst.part_id !== undefined && { currentPartId: inst.part_id }),
        })
      } else if (
        rebindTargets.landed
        && !rebindTargets.assemblies.has(inst.doc_id)
        && partRefsLoaded[inst.doc_id] === true
        && instanceNeedsRebind(inst)
      ) {
        setPicker({
          kind: 'rebind', handle, currentDocId: inst.doc_id,
          ...(inst.part_id !== undefined && { currentPartId: inst.part_id }),
        })
      } else {
        pendingAutoRebind.current = handle
      }
      // A live part document's manifest decides whether its part is stale.
      if (rebindTargets.ids.has(inst.doc_id) && !rebindTargets.assemblies.has(inst.doc_id)) {
        void loadRefs(inst.doc_id).catch(() => {})
      }
    }
    // Freeze the drawn pose here, before any edit this session can trigger a
    // background solve. Switching instances recaptures it. Falls back to the
    // seed for a part no solve has posed yet, so the basis is never undefined.
    setPoseBasis({
      handle,
      pose: useAssemblyStore.getState().settledPose(handle) ?? (doc ? inst?.transform : undefined),
    })
  }, [
    closeOpenEditor, docRef, refreshPartList, rebindTargets, loadRefs,
    partRefsLoaded, instanceNeedsRebind,
  ])

  // The menu's Replace goes straight to the picker: no edit card opens, so a
  // confirmed replacement owns its own undo step. Any session still open
  // is committed first, so its edits and this write cannot interleave.
  const handleRebindInstance = useCallback((handle: string) => {
    const doc = docRef.current
    const inst = doc ? findInstance(doc, handle) : undefined
    if (!inst) return
    pendingAutoRebind.current = null
    closeOpenEditor()
    refreshPartList()
    if (rebindTargets.ids.has(inst.doc_id) && !rebindTargets.assemblies.has(inst.doc_id)) {
      void loadRefs(inst.doc_id).catch(() => {})
    }
    setPicker({
      kind: 'rebind', handle, currentDocId: inst.doc_id,
      ...(inst.part_id !== undefined && { currentPartId: inst.part_id }),
    })
  }, [closeOpenEditor, docRef, refreshPartList, rebindTargets, loadRefs])

  const handleCommitInstance = useCallback(() => {
    // Accept closes the coalescing session: every live position/rotation/fixed
    // edit lands as one undo step.
    commitSession()
    useAssemblyStore.getState().closeEditor()
  }, [commitSession])

  const handleCancelInstance = useCallback(() => {
    // The rewind belongs to the session, not to the edited instance: every one
    // of this editor's controls bakes EVERY non-fixed instance's solved pose
    // into its seed, so restoring the edited instance alone would leave those
    // rewritten seeds behind with no undo entry and a clean dirty flag.
    cancelSession()
    useAssemblyStore.getState().closeEditor()
    requestSolve()  // undo any live position/fixed edit
  }, [requestSolve, cancelSession])

  // A plain row click selects the mate: it highlights the row without opening
  // the editor. Selecting away from a mate mid-edit commits that editor's
  // session (Cancel is the explicit revert) and closes it.
  const handleSelectMate = useCallback((featureId: string) => {
    const store = useAssemblyStore.getState()
    if (store.editingSubject.kind === 'mate' && store.editingSubject.id !== featureId) {
      commitSession()
      store.closeEditor()
    }
    store.selectMate(featureId)
  }, [commitSession])

  // The pencil opens the mate's right edit card. Switching editors commits any
  // open session so each mate's edits land in their own step; that commit is
  // also what leaves this mate's own session unpinned, so its Cancel rewinds to
  // the doc as it opens here.
  const handleEditMate = useCallback((featureId: string) => {
    closeOpenEditor()
    const store = useAssemblyStore.getState()
    store.selectMate(featureId)
    store.openMateEditor(featureId)
  }, [closeOpenEditor])

  // Accept: leaving the mate disarms its field, which settles the owed solve,
  // and the coalesced session commits as one undo step.
  const handleCommitMate = useCallback(() => {
    commitSession()
    const store = useAssemblyStore.getState()
    store.closeEditor()
    store.selectMate(null)
  }, [commitSession])

  const handleCancelMate = useCallback(() => {
    const store = useAssemblyStore.getState()
    store.setActiveMateField(null)  // stop aiming before we rewrite the slots
    // Whole-session rewind, same as the instance editor's Cancel: nothing on the
    // mate path bakes today, but a partial revert of the mate def alone is the
    // shape that let the instance editor's bakes escape, so it is not repeated.
    cancelSession()
    store.closeEditor()
    store.selectMate(null)
    requestSolve()  // restore the solved pose the reverted refs imply
  }, [requestSolve, cancelSession])

  const handleRenameMate = useCallback((featureId: string, label: string | undefined) => {
    runOperation('rename_mate', { id: featureId, label })
  }, [runOperation])

  // Both the tree menu and the open mate card open the one dialog through this,
  // so the two ends cannot drift in what they seed it with.
  const requestRenameMate = useCallback((id: string, currentName: string) => {
    setRenameMateTarget({ id, currentName })
  }, [])

  // The dialog already trims and refuses an empty name, so whatever arrives here
  // is a label worth writing.
  const handleRenameMateConfirm = useCallback((label: string) => {
    if (!renameMateTarget) return
    handleRenameMate(renameMateTarget.id, label)
    setRenameMateTarget(null)
  }, [renameMateTarget, handleRenameMate])

  // Escape (assembly keymap's cancel_edit) closes whichever editor is open by
  // routing to its Cancel, which rewinds the session. A modal or the export
  // dialog owns Escape while it is up: stand down so dismissing a message box
  // does not also rewind the edit behind it (mirrors cancel_draw's stand-down).
  const handleCancelEdit = useCallback(() => {
    if (modalOwnsEscape()) return
    // A held section handle or an armed section chip is the nearer thing to
    // cancel; the edit stays open. The handle abandons its own drag.
    const section = useSectionStore.getState()
    if (section.handleHeld) return
    if (section.picking) {
      section.cancelPicking()
      return
    }
    const subject = useAssemblyStore.getState().editingSubject
    if (subject.kind === 'instance') handleCancelInstance()
    else if (subject.kind === 'mate') handleCancelMate()
  }, [handleCancelInstance, handleCancelMate])

  // Undo's first stage: a live drag is abandoned through the viewport's own
  // gesture teardown, the same one Escape runs, rather than having the entry
  // above it popped from under the held button. The store's cancel is the
  // fallback for a command table with no viewport: the viewport handle clears
  // the module-level pointer machine and the published gizmoDrag as well, which
  // the store's cancel alone cannot reach.
  const manipulationLive = useCallback(
    () => useAssemblyStore.getState().manipulation !== null,
    [],
  )
  const cancelManipulation = useCallback(
    () => {
      const viewport = viewportRef.current
      if (viewport) {
        viewport.cancelGesture()
        return
      }
      useAssemblyStore.getState().cancelPartManipulation()
    },
    [],
  )

  // The command-to-operation wiring lives in the static ASSEMBLY_COMMAND_SPECS
  // table; the page only supplies the live context (the operation host, the UI
  // side effects and the store-backed history depths). A test can run the same
  // specs against a stub context and observe exactly which operations fire.
  const commandContext = useMemo<AssemblyCommandContext>(() => ({
    editor: 'assembly',
    runOperation,
    undo: handleUndoNoFit,
    redo: handleRedoNoFit,
    deleteSelected: handleDeleteSelected,
    cancelEdit: handleCancelEdit,
    homeView: () => viewportRef.current?.homeView(),  // camera-only; intentional no-op when the viewport is absent
    openInsertPart: openPicker,
    openPartArray: openArrayDialog,
    insertPart,
    openExport,
    mintMateId: mintFeatureId,
    closeOpenEditor,
    onMateInserted: handleMateInserted,
    deleteSubject: handleDeleteSubject,
    manipulationLive,
    cancelManipulation,
    undoDepth: () => useAssemblyStore.getState().undoStack.length,
    redoDepth: () => useAssemblyStore.getState().redoStack.length,
  }), [
    runOperation, handleUndoNoFit, handleRedoNoFit, handleDeleteSelected, handleCancelEdit,
    openPicker, openArrayDialog, insertPart, openExport, closeOpenEditor, handleMateInserted,
    handleDeleteSubject, manipulationLive, cancelManipulation,
  ])
  const commandRegistry = useCommandRegistryWithContext(commandContext)
  useAssemblyCommands(commandRegistry)

  const handleArmMateField = useCallback((target: MateFieldTarget | null) => {
    useAssemblyStore.getState().setActiveMateField(target)
  }, [])

  // The tree, the mate row and the chips share one name per handle. Two
  // placements of one part document get an authored-order ordinal, which is the
  // only way a fixed mate between them can name two distinct references.
  const labelFor = useCallback(
    (handle: string) => instanceLabel(instances, docNames, handle, partRefs),
    [instances, docNames, partRefs],
  )

  useReportEditorState(() => {
    const mateSubject = (id: string): ReportSubject => {
      const mate = mates.find(m => m.id === id)?.mate
      return { id, label: mate ? `mate '${mate.label || MATE_KIND_LABELS[mate.kind]}'` : 'a mate no longer in the document' }
    }
    return {
      editing: editingSubject.kind === 'mate'
        ? mateSubject(editingSubject.id)
        : editingSubject.kind === 'instance'
          ? { id: editingSubject.handle, label: `part '${labelFor(editingSubject.handle) ?? MISSING_PART_LABEL}'` }
          : null,
      pickField: activeMateField
        ? { ...mateSubject(activeMateField.featureId), field: activeMateField.field === 'ref_a' ? 'reference A' : 'reference B' }
        : useSectionStore.getState().picking
          ? { ...SECTION_VIEW_SUBJECT, field: 'plane' }
          : null,
    }
  })

  // The raw anchor id is a hash; the solve's descriptor table (and the local
  // anchor table behind it: a kind needs no pose) is where the geometry class
  // lives. A ref just picked carries its own descriptor before the next solve
  // publishes one.
  const kindOf = useCallback(
    (ref: MateRef) =>
      anchorDescriptors?.[ref.part]?.[ref.anchor]?.kind ??
      localAnchors?.[ref.part]?.[ref.anchor]?.kind ?? ref.anchor_descriptor?.kind,
    [anchorDescriptors, localAnchors],
  )

  const builtins = useMemo(() => getAssemblyBuiltins(doc), [doc])
  const flatAvailable = useMemo(() => new Set(Object.keys(sheetParts ?? {})), [sheetParts])

  // One visibility command for the part menu and the empty-viewport board: the
  // whole target list as one group apply, so one undo reverts every instance.
  // `set_part_visible` already carries the wanted state, never a flip.
  const handleSetVisible = useCallback((handles: readonly string[], visible: boolean) => {
    mutateOneShotGroup(handles.map(handle => ({ type: 'set_part_visible' as const, handle, visible })))
  }, [mutateOneShotGroup])

  // The viewport's right-click menu is the tree's part menu: one subject,
  // resolved through the same builders against the live doc, so the two
  // surfaces cannot drift. Its Hide/Show reads the row selection, so a
  // right-click inside a range writes the range and one outside it (the
  // viewport selects the part it names) writes that part alone. A null list
  // means the subject vanished while the menu was open.
  const viewportMenuRows = useMemo(() => (contextMenu
    // The builders store these callbacks; they run from the menu's own click
    // handlers, never during this render. The doc refs they read are read on
    // that event path, which is what the rule cannot see through a value.
    ? assemblyMenuItems(contextMenu.subject, {
        instances, mates, flatAvailable, flatInstances,
        selectedHandles: [...readRowSelection(rowSelection, 'part')],
        docKindOf: knownKind,
      },
      // Callbacks are stored, not called, here.
      {
        onRebindInstance: handleRebindInstance,
        onEditInstance: handleEditInstance,
        onOpenPartNewTab: handleOpenPartNewTab,
        onDuplicateInstance: handle => runCommand('duplicate_part', handle),
        onAlignInstance: handleAlignInstance,
        onToggleVisible: (handle, visible) => runCommand('set_part_visible', { handle, visible }),
        onSetVisible: handleSetVisible,
        onToggleFixed: (handle, fixed) => runCommand('set_part_fixed_oneshot', { handle, fixed }),
        onToggleFlat: handle => useAssemblyStore.getState().toggleInstanceFlat(handle),
        onDeleteInstance: handle => runCommand('delete_part', handle),
        // The viewport has no mate glyph, so these cannot be reached from it
        // today; the subject union keeps the one builder honest for both.
        onRequestRenameMate: requestRenameMate,
        onDeleteMate: id => runCommand('delete_mate', id),
      })
    : null), [
    contextMenu, instances, mates, flatAvailable, flatInstances,
    rowSelection, handleRebindInstance, handleEditInstance, handleOpenPartNewTab,
    handleAlignInstance, requestRenameMate, runCommand, handleSetVisible, knownKind,
  ])

  const selectedMate = doc && selectedMateId ? findMate(doc, selectedMateId) : undefined

  // The mate went away by some path other than the editor's delete button (an
  // undo, a reload). Its editor has already unmounted, so nothing is left to
  // disarm the chip: the viewport would stay in aiming mode with picks writing
  // into a feature that no longer exists.
  useEffect(() => {
    if (doc && selectedMateId && !selectedMate) {
      // Primary-only: setSnapshot has already pruned the vanished row, and the
      // rest of a mate range is still live.
      useAssemblyStore.getState().clearSubject()
      // The edited subject is left alone: setSnapshot's `subject_removed`
      // reduction closes the edit card when its mate no longer resolves. This
      // effect only retires the selection that armed the pick.
    }
  }, [doc, selectedMateId, selectedMate])

  // The selected part handle can name an instance the doc no longer has: an
  // undo, a reload, or a live edit that removed it without routing through the
  // tree's delete (which clears the selection itself). Consumers no-op on a
  // missing instance, but the dangling handle is exactly the class the mate-id
  // effect above was built for, so it clears for the same reason.
  useEffect(() => {
    if (doc && selectedPartHandle && !findInstance(doc, selectedPartHandle)) {
      useAssemblyStore.getState().clearSubject()
    }
  }, [doc, selectedPartHandle])

  // The editor edits the pose basis frozen when it opened, so a background
  // solve cannot move its fields. No live pose subscription is needed (and a
  // shallow one over settledPoses would churn while a drag is settling): the
  // seed is the only fallback, for an editor not opened through
  // handleEditInstance.
  const renderInstanceEditor = useCallback((inst: PartInstance) => {
    const docName = docNames[inst.doc_id]
    const refs = partRefs[inst.doc_id]
    const chosen = inst.part_id !== undefined && refs !== undefined
      ? refs.find(ref => ref.partId === inst.part_id)
      : undefined
    const partName = refs !== undefined && refs.length > 1 && chosen !== undefined
      ? `${docName ?? inst.doc_id}: ${chosen.name}`
      : docName
    const missing = rebindTargets.landed && (
      !rebindTargets.ids.has(inst.doc_id)
      || (partRefsLoaded[inst.doc_id] === true && instanceNeedsRebind(inst))
    )
    return (
      <PartInstanceEditor
        instance={inst}
        pose={(poseBasis?.handle === inst.handle ? poseBasis.pose : undefined) ?? inst.transform}
        partName={partName}
        docKind={knownKind(inst.doc_id)}
        partMissing={missing}
        // The card only opens the shared picker. The picked doc is committed by
        // handlePick, the same command path the insert mode uses.
        onOpenRepick={() => {
          pendingAutoRebind.current = null
          setPicker({
            kind: 'rebind', handle: inst.handle, currentDocId: inst.doc_id,
            ...(inst.part_id !== undefined && { currentPartId: inst.part_id }),
          })
        }}
        onSetFixed={f => runCommand('set_part_fixed', { handle: inst.handle, fixed: f })}
        onSetPosition={pos => runCommand('set_part_position', { handle: inst.handle, pos })}
        onSetRotation={euler => runCommand('set_part_rotation', { handle: inst.handle, euler })}
      />
    )
  }, [
    poseBasis, docNames, partRefs, partRefsLoaded, rebindTargets, knownKind,
    instanceNeedsRebind, runCommand,
  ])

  const renderMateEditor = useCallback((mate: { id: string; mate: MateFeatureDef }) => (
    <MateEditor
      featureId={mate.id}
      mate={mate.mate}
      status={solveStatus}
      activeField={activeMateField}
      labelFor={labelFor}
      kindOf={kindOf}
      onArmField={handleArmMateField}
      onClearRef={field => runOperation('clear_mate_ref', { id: mate.id, field })}
      onUpdate={patch => {
        if ('angle' in patch) useAssemblyStore.getState().forgetInferredMateAngle(mate.id)
        runCommand('update_mate', { id: mate.id, patch })
      }}
      onFlipRowActive={setFlipRowMate}
    />
  ), [solveStatus, activeMateField, labelFor, kindOf, handleArmMateField, runOperation, runCommand, setFlipRowMate])

  // The solver verdict names the unsatisfiable mates by their authored label
  // when they have one, falling back to the feature id.
  const mateNameFor = useCallback(
    (id: string) => mates.find(m => m.id === id)?.mate.label || undefined,
    [mates],
  )
  const mateSolveSubject = useCallback((id: string) => {
    const row = mates.find(m => m.id === id)
    return row ? { id: row.id, ...row.mate } : undefined
  }, [mates])
  // The mate rows carry their own marks, so the toast is the notice for what
  // they cannot show: a solver failure that left every row unchanged, or a
  // conflict whose rows are marked but whose whole reason only lives here.
  // Overconstrained and not_converged are timed error toasts; failed and
  // unavailable blame no mate, so their toast persists until the verdict clears.
  const verdict = assemblyVerdict(solveStatus, mateNameFor, mateSolveSubject)
  const shownVerdict = useRef<{ message: string; verdict: string } | null>(null)
  useEffect(() => {
    if (verdict.failed) {
      const message = `Solver error: ${verdict.message}`
      if (shownVerdict.current?.message === message && shownVerdict.current.verdict === verdict.verdict) return
      if (shownVerdict.current !== null) toast.dismiss(shownVerdict.current.message)
      shownVerdict.current = { message, verdict: verdict.verdict }
      if (verdict.verdict === 'failed' || verdict.verdict === 'unavailable') {
        toast.reject(message, { persist: true })
      } else {
        toast.reject(message)
      }
      return
    }
    if (shownVerdict.current !== null) {
      toast.dismiss(shownVerdict.current.message)
      shownVerdict.current = null
    }
  }, [verdict.failed, verdict.message, verdict.verdict, toast])
  // Navigation unmounts the editor while the toast host stays up, so the
  // sticky solver-down toast must withdraw with the page instead of hanging
  // over the next document.
  useEffect(() => () => {
    if (shownVerdict.current !== null) {
      toast.dismiss(shownVerdict.current.message)
      shownVerdict.current = null
    }
  }, [toast])

  // Open paints the bare dark page: the wipe is brief enough that a spinner
  // would flash, and the editor brings its own shell as soon as the load lands.
  if (loading) {
    return <div className="document-viewer" />
  }

  // A failed load has no document to edit. Rendering the editor over a null doc
  // leaves a live-looking toolbar and tree whose every mutation silently
  // no-ops, so the panels stay off: the shell (toolbar and trail) mounts and
  // the one document-scope FailurePanel dialog carries the refusal, its raw
  // text and the way back. The dialog is sealed, because closing it could only
  // reveal an empty editor.
  if (error && !doc) {
    return (
      <CommandRegistryProvider value={commandRegistry}>
        <div className="document-viewer">
          <AssemblyToolbar
            docName={loadFailure?.docName || docName}
            onRename={handleRename}
            handleSave={handleSave}
            handleClone={handleClone}
            onImport={handleImportStep}
            onExport={() => runCommand('export_assembly')}
          />
          <FailureDialog
            scope="document"
            failure={loadFailure}
            detail={loadFailure ? null : error}
            onBack={() => navigate(workspaceId ? `/workspaces/${workspaceId}` : '/workspaces')}
          />
        </div>
      </CommandRegistryProvider>
    )
  }

  return (
    <CommandRegistryProvider value={commandRegistry}>
    <div className="document-viewer">
      <AssemblyToolbar
        docName={docName}
        onRename={handleRename}
        handleSave={handleSave}
        handleClone={handleClone}
        onImport={handleImportStep}
        onExport={() => runCommand('export_assembly')}
      />
      {/* Below the shell: a throw in the body keeps the toolbar, the breadcrumb
          and the way out standing. */}
      <EditorErrorBoundary scope="editor" subject="assembly editor">
      <div className={`doc-container${panelsOpen ? ' panels-open' : ''}`}>
        <div className="doc-editor">
          <div className="editor-toolbar">
            <PanelsToggle open={panelsOpen} onToggle={() => setPanelsOpen(v => !v)} />
            <button
              className="editor-btn"
              title="Insert part"
              aria-label="Insert part"
              onClick={() => runCommand('insert_part_instance')}
            >
              <Icon src={featurePartIcon} />
            </button>
            <button
              className="editor-btn"
              title="Linear array"
              aria-label="Linear array"
              onClick={() => runCommand('array_parts_linear')}
            >
              <Icon src={featureLinearPatternIcon} />
            </button>
            <button
              className="editor-btn"
              title="Circular array"
              aria-label="Circular array"
              onClick={() => runCommand('array_parts_circular')}
            >
              <Icon src={featureCircularPatternIcon} />
            </button>
            <div className="toolbar-group-gap" />
            {MATE_KINDS.map(kind => (
              <button
                key={kind}
                className="editor-btn"
                title={`Insert ${MATE_KIND_LABELS[kind]} mate`}
                aria-label={`Insert ${MATE_KIND_LABELS[kind]} mate`}
                onClick={() => runCommand(insertMateCommand(kind))}
              >
                <Icon src={MATE_KIND_ICONS[kind]} />
              </button>
            ))}
          </div>
          <div className="viewport-stage">
            <EditorErrorBoundary scope="viewport">
              <AssemblyViewport
                ref={viewportRef}
                readout={(
                  <>
                    <AssemblyMeasurementDisplay measurementIcon={measurementIcon} />
                    <AssemblyDofReadout />
                  </>
                )}
                // No Show group: an assembly has no feature tree, so the part
                // editor alone supplies the document-visibility rows.
                viewOptions={(
                  <>
                    <SectionCornerButton />
                    <ViewOptionsButton allowAmbientOcclusion={false} />
                  </>
                )}
              />
            </EditorErrorBoundary>
            {/* The assembly solve mirrors useSolverStore.isSolving and claims its
                onCancelSolve slot, so the shared overlay renders the spinner and
                cancel for a full (non-live) solve; it is opacity-0 when idle. */}
            <LoadingOverlay />
            {/* Both overlay columns are positioning-only and click-through, so
                the gaps between the cards still orbit and pick in the viewport;
                each card opts back in (Glass.css `.glass-panel`). The left
                column is the navigator, the right one the open editor. */}
            <div className="floating-left">
              <AssemblyDocumentPanel
                instances={instances}
                builtins={builtins}
                mates={mates}
                status={solveStatus}
                labelFor={labelFor}
                docKindOf={knownKind}
                onRebuild={rebuild}
                isRebuilding={isSolving}
                subject={subject}
                rowSelection={rowSelection}
                editingMateId={editingMateId}
                editingInstanceHandle={editingInstanceHandle}
                onSelectPart={handleSelect}
                onFocusPart={(handle) => useAssemblyStore.getState().focusPart(handle)}
                onFocusMate={(id) => useAssemblyStore.getState().focusMate(id)}
                onSelectPartRange={(ids, replaceRange) => useAssemblyStore.getState().selectPartRange(ids, replaceRange)}
                onSelectMateRange={(ids, replaceRange) => useAssemblyStore.getState().selectMateRange(ids, replaceRange)}
                onReorderInstance={(movingHandle, beforeHandle) => runCommand('reorder_part', { movingHandle, beforeHandle })}
                onReorderMate={(movingId, beforeId) => runCommand('reorder_mate', { movingId, beforeId })}
                onOpenPartNewTab={handleOpenPartNewTab}
                onDuplicateInstance={(handle) => runCommand('duplicate_part', handle)}
                onAlignInstance={handleAlignInstance}
                onDeleteInstance={(handle) => runCommand('delete_part', handle)}
                onToggleVisible={(handle, visible) => runCommand('set_part_visible', { handle, visible })}
                onSetVisible={handleSetVisible}
                onToggleFixed={(handle, fixed) => runCommand('set_part_fixed_oneshot', { handle, fixed })}
                onToggleFlat={(handle) => useAssemblyStore.getState().toggleInstanceFlat(handle)}
                flatAvailable={flatAvailable}
                flatInstances={flatInstances}
                onToggleBuiltinVisible={(id, visible) => runCommand('set_builtin_visible', { id, visible })}
                onEditInstance={handleEditInstance}
                onRebindInstance={handleRebindInstance}
                onCommitInstance={handleCommitInstance}
                onCancelInstance={handleCancelInstance}
                onSelectMate={handleSelectMate}
                onEditMate={handleEditMate}
                onCommitMate={handleCommitMate}
                onCancelMate={handleCancelMate}
                onDeleteMate={(featureId) => runCommand('delete_mate', featureId)}
                onRequestRenameMate={requestRenameMate}
              />
            </div>
            {(editingSubject.kind !== 'none' || sectionShowing) && (
              <div className="floating-right">
                {/* The same stack the part editor uses, so the edit card and
                    its status card keep that column's gap and its phone
                    scroll behaviour. The section card is a sibling of the
                    edit card, never a part of it. */}
                <div className="right-overlay-stack">
                  <AssemblyEditPanel
                    editing={editingSubject}
                    instances={instances}
                    mates={mates}
                    status={solveStatus}
                    labelFor={labelFor}
                    docKindOf={knownKind}
                    onCommitInstance={handleCommitInstance}
                    onCancelInstance={handleCancelInstance}
                    onCommitMate={handleCommitMate}
                    onCancelMate={handleCancelMate}
                    onRenameMate={requestRenameMate}
                    renderInstanceEditor={renderInstanceEditor}
                    renderMateEditor={(mate) => renderMateEditor(mate)}
                  />
                  <SectionPanel pick={<SectionAssemblyPick labelFor={labelFor} kindOf={kindOf} />} />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <AssemblyPartPicker
        isOpen={pickerOpen}
        mode={picker ?? undefined}
        replacedKind={picker?.kind === 'rebind' ? knownKind(picker.currentDocId) : undefined}
        selfUuid={uuid}
        session={session}
        entries={partList?.entries ?? null}
        refreshing={partListRefreshing}
        listError={partListError}
        onRefresh={refreshPartListNow}
        cycleReasonFor={cycleReasonFor}
        onClose={closePicker}
        onPick={handlePick}
      />
      {arrayDialog !== null && (
        <AssemblyArrayDialog
          isOpen
          mode={arrayDialog.mode}
          sourceCount={arrayDialog.handles.length}
          onConfirm={handleArrayConfirm}
          onCancel={() => setArrayDialog(null)}
        />
      )}
      {/* One menu for the page-owned surfaces. The tree draws its own beside
          its rows; both resolve their items through the shared builders. */}
      {contextMenu && viewportMenuRows && (
        <TileMenu
          rows={viewportMenuRows}
          position={contextMenu.position}
          onClose={closeContextMenu}
        />
      )}
      <RenameDialog
        isOpen={renameMateTarget !== null}
        title="Rename Mate"
        currentName={renameMateTarget?.currentName ?? ''}
        onRename={handleRenameMateConfirm}
        onCancel={() => setRenameMateTarget(null)}
      />
      <StepImportDialog
        isOpen={stepImport !== null}
        fileName={stepImport?.fileName ?? ''}
        variant="assembly"
        onImport={mode => { void handleStepImportConfirm(mode) }}
        onCancel={() => setStepImport(null)}
      />
      <PartChooserDialog
        isOpen={partChoice !== null}
        docName={partChoice?.docName ?? ''}
        parts={partChoice?.parts ?? []}
        {...(partChoice?.currentPartId !== undefined && { currentPartId: partChoice.currentPartId })}
        onPick={(partId) => {
          const choice = partChoice
          setPartChoice(null)
          if (choice === null) return
          const inst = docRef.current ? findInstance(docRef.current, choice.handle) : undefined
          if (inst && inst.doc_id === choice.docId && inst.part_id === partId) return
          runCommand('set_part_doc', { handle: choice.handle, docId: choice.docId, partId })
        }}
        onCancel={() => setPartChoice(null)}
      />
      <AssemblyExport ref={exportRef} doc={doc} docName={docName} docNames={docNames} partRefs={partRefs} />
      </EditorErrorBoundary>
    </div>
    </CommandRegistryProvider>
  )
}
