import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Anchor, DrawingDoc, ProjectedSide, SourceRef } from '@/types/generated/drawing'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import {
  skippedFeaturesHint,
  skippedFeaturesNotice,
  type DocLoadError,
  type SkippedFeature,
} from '@/persistence/docSchema'
import EditorErrorBoundary from '@/components/misc/EditorErrorBoundary'
import { FailureDialog } from '@/components/shared/FailurePanel'
import { backendBundle } from '@/adapters/backend'
import { errorMessage } from '@/utils/core/errorMessage'
import { downloadBlob } from '@/utils/core/downloadBlob'
import { useDocPersistence } from '@/hooks/useDocPersistence'
import { useReportEditorState } from '@/hooks/useReportEditorState'
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard'
import {
  confirmDiscardUnsavedChanges,
  useUnsavedChangesStore,
} from '@/stores/unsavedChangesStore'
import { MISSING_FEATURE_LABEL } from '@/stores/reportContext'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useToast } from '@/contexts/ToastContext'
import { subscribeWorkspaceStore, workspaceStoreRevision } from '@/workspace/storeEvents'
import { discardUnsavedEdits } from '@/recovery/discardUnsavedEdits'
import { cryptoGenerationSeed } from '@/drive/seededIds'
import { CommandRegistryProvider, useCommandRegistryWithContext, useCommandRevision } from '@/contexts/CommandRegistryContext'
import { executeCommand } from '@/hooks/commandRegistry'
import type {
  DrawingAnchorHover,
  DrawingEngineGroup,
  DrawingEngineStatus,
  DrawingPickInfo,
  DrawingRewindReason,
  DrawingSnapOptions,
} from '@/drawing/engine'
import { ensureDrawingWasm } from '@/drawing/newDocument'
import { openDrawingSession, type DrawingSession } from '@/drawing/session'
import { drawingPreviewPng } from '@/drawing/preview'
import { createProjectionHost, type ProjectionHost, type ProjectionHostState, type ProjectionJob, type ProjectionProjector } from '@/drawing/projectionHost'
import { projectViewsViaWorker } from '@/kernel/worker/solverClient'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { drawingStatuses } from '@/drawing/status'
import {
  effectiveProjection,
  featureById,
  featureKindName,
  featureLabel,
  groupsForSheet,
  isView,
  paperOf,
  PROJECTED_VIEW_PICK_PROMPT,
  projectionParent,
  resolveActiveSheet,
  sheetFeatures,
  sheetOfFeature,
  sourceOfView,
  takenFrom,
  viewPlacement,
} from '@/drawing/viewModel'
import {
  clear as clearDrawingSelection,
  deleteCascade,
  deleteRoots,
  lassoSelect,
  prune,
  replace,
  isTextPick,
  targetOfPick,
  toggle,
  type DrawingSelection,
  type SelectRegion,
} from '@/drawing/selection'
import {
  projectedPlacement,
  type DrawingCommandContext,
  type DrawingPartChoice,
} from '@/session/drawingCommandSpecs'
import { useDrawingCommands } from '@/pages/DrawingKeyboardShortcuts'
import { useDimensionEndDrag } from '@/pages/hooks/useDimensionEndDrag'
import { useNoteDrag } from '@/pages/hooks/useNoteDrag'
import { TEXT_TOOL_PROMPT, useNoteTool } from '@/pages/hooks/useNoteTool'
import { useCentreMarkTool } from '@/pages/hooks/useCentreMarkTool'
import { useDetailCircleDrag } from '@/pages/hooks/useDetailCircleDrag'
import { useDetailLabelDrag } from '@/pages/hooks/useDetailLabelDrag'
import { useDetailTool } from '@/pages/hooks/useDetailTool'
import { useDimensionTool } from '@/pages/hooks/useDimensionTool'
import { useLocalCutBorder, useLocalCutHints } from '@/pages/hooks/useLocalCutBorder'
import { useLocalCutTool } from '@/pages/hooks/useLocalCutTool'
import { useSectionLabelDrag } from '@/pages/hooks/useSectionLabelDrag'
import { useSectionLineDrag } from '@/pages/hooks/useSectionLineDrag'
import { useSectionTool } from '@/pages/hooks/useSectionTool'
import { useUncutPick } from '@/pages/hooks/useUncutPick'
import { useViewDrag } from '@/pages/hooks/useViewDrag'
import { useViewLabelDrag } from '@/pages/hooks/useViewLabelDrag'
import DrawingToolbar, { DrawingToolRow } from '@/pages/DrawingToolbar'
import { DrawingCanvas, type DrawingCanvasHandle, type DrawingGhost } from '@/components/drawing/DrawingCanvas'
import type { FitObstruction } from '@/components/drawing/viewBox'
import { DrawingTree } from '@/components/drawing/DrawingTree'
import { DrawingEditPanel } from '@/components/drawing/DrawingEditPanel'
import AssemblyPartPicker, { type AssemblyPartPickerMode } from '@/components/dialogs/AssemblyPartPicker'
import ExportDialog from '@/components/dialogs/ExportDialog'
import type { ExportRequest } from '@/components/dialogs/ExportDialog'
import RenameDialog from '@/components/dialogs/RenameDialog'
import MessageDialog from '@/components/dialogs/MessageDialog'
import TileMenu from '@/components/dialogs/TileMenu'
import { drawingContextMenuItems } from '@/drawing/contextMenuItems'
import { useOpenEntryInNewTab } from '@/hooks/useOpenEntryInNewTab'
import '@/pages/Part.css'
import '@/pages/Drawing.css'

// The Projected View tool runs in two steps: `projected_pick` waits for a view
// click, then `projected` places around that view's base view. `parent` is set
// only from `projectionParent`, so it is always a base view. `picked` is the
// view the pick step took: a press inside it or the parent is not a placement
// (the second press of a double-click on the picked view must not drop a view
// onto it).
type Placement =
  | { kind: 'base'; source: SourceRef }
  | { kind: 'projected_pick' }
  | { kind: 'projected'; parent: string; picked: string }

/** A tool whose clicks collect points or elements off the sheet. */
interface AnchorTool {
  anchorHover?: DrawingAnchorHover | null
  onAnchorHover(pick: string | null, at?: [number, number], options?: DrawingSnapOptions): void
  onAnchorPick(pick: string | null, at: [number, number], options: DrawingSnapOptions): void
}

type PickerState =
  | { kind: 'base' }
  | { kind: 'rebind'; viewId: string; currentDocId: string }

/** Where a menu Duplicate puts its copy, in sheet millimetres (+y up): down
 *  and right of the original. The engine clamps it inside the sheet frame. */
const DUPLICATE_OFFSET_MM: [number, number] = [20, -20]

const EMPTY_HOST_STATE: ProjectionHostState = {
  revision: 0,
  errors: new Map(),
  missing: new Map(),
  notes: new Map(),
}

/** The OCC Worker lane the browser uses. The host itself takes its projector
 *  and pin by injection so a headless node run can use the same module. */
function workerProjector(job: ProjectionJob): ReturnType<ProjectionProjector> {
  return projectViewsViaWorker(
    job.spec,
    job.generation,
    job.frames,
    job.anchors,
    job.unitScale,
    job.files,
    job.source,
    job.derivedSources,
  ).then(reply => reply === null ? null : {
    projections: reply.projections,
    resolutions: reply.resolutions,
    notes: reply.notes,
    errors: reply.errors,
  })
}

/**
 * The drawing editor. It reads the entry, opens the Rust engine, keeps the
 * engine's projection requests fed through the host/cache, and renders the
 * engine's own render groups in one canvas. All document changes go through
 * the session; the canvas and the cards are the only UI on top.
 */
export default function DrawingEditor({
  uuid,
  workspaceId,
  projector,
}: {
  uuid: string
  workspaceId?: string
  // Test seam: a fake in-process projection. Production leaves it undefined so
  // the real OCC Worker lane runs.
  projector?: ProjectionProjector
}) {
  const navigate = useNavigate()
  const toast = useToast()
  const [session, setSession] = useState<DrawingSession | null>(null)
  const [docName, setDocName] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // The refusal in the form the one failure surface reads: the field, the
  // sentence and the bytes when the store gave any.
  const [loadFailure, setLoadFailure] = useState<DocLoadError | null>(null)
  // Features a lenient open would drop, when the strict open refused the
  // document: the failure dialog then offers Proceed, which installs
  // `proceedRef`'s already-open session.
  const [proceedSkipped, setProceedSkipped] = useState<SkippedFeature[] | null>(null)
  const proceedRef = useRef<{ session: DrawingSession; skipped: SkippedFeature[] } | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportSheetId, setExportSheetId] = useState<string | null>(null)
  const [entries, setEntries] = useState<EntryMeta[]>([])
  const [paper, setPaper] = useState<[number, number]>([420, 297])
  const [hostState, setHostState] = useState<ProjectionHostState>(EMPTY_HOST_STATE)
  const [selection, setSelection] = useState<DrawingSelection>([])
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  // The card field focused when its card opens: a note's text ('text'), a new
  // local cut's Depth ('depth') or the title-block field a double-clicked cell
  // names. `seq` numbers each request so a repeated one still refocuses.
  const [openFocus, setOpenFocus] = useState<{ id: string; field: string; seq: number } | null>(null)
  const focusSeqRef = useRef(0)
  const [sheetMenu, setSheetMenu] = useState<{ id: string; position: [number, number] } | null>(null)
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ ids: string[]; message: string } | null>(null)
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const [hoveredPick, setHoveredPick] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // The phone drawer's open flag, the part and assembly editors' twin: below
  // the breakpoint Part.css hides the left card until the toolbar toggle
  // opens it as a drawer. Above it the flag is inert.
  const [panelsOpen, setPanelsOpen] = useState(false)
  const canvasRef = useRef<DrawingCanvasHandle>(null)
  const docRef = useRef<DrawingDoc | null>(null)
  const previousSheetRef = useRef<string | null>(null)
  const savedHashRef = useRef<string | null>(null)
  const hostRef = useRef<ProjectionHost | null>(null)
  const editTxnRef = useRef<string | null>(null)
  const editingIdRef = useRef<string | null>(null)
  const selectionRef = useRef<DrawingSelection>([])
  const placementRef = useRef<Placement | null>(null)
  // The session captures its onReset at open time; the ref reaches the latest
  // teardown closure after the tools and canvas handles exist.
  const onResetRef = useRef<(reason: DrawingRewindReason) => void>(() => {})
  const gestureResetRef = useRef(false)
  placementRef.current = placement
  selectionRef.current = selection

  // A rewind through the engine (undo, redo or a cancel) closes the open card:
  // its transaction no longer describes the live history, so keeping the card
  // would let the next field edit write into a stale aggregate.
  const resetEditState = useCallback(() => {
    editTxnRef.current = null
    editingIdRef.current = null
    setEditingId(null)
    setOpenFocus(null)
  }, [])

  const ws = useWorkspaceSessionStore(s => s.session)
  const workspaceRev = useSyncExternalStore(subscribeWorkspaceStore, workspaceStoreRevision)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setLoadFailure(null)
    setProceedSkipped(null)
    void (async () => {
      // The store's bytes, when the load reached that far: a refusal keeps them
      // for the read-only body and the raw export.
      let stored: { name: string; content: string } | null = null
      try {
        if (!await ensureDrawingWasm()) throw new Error('the drawing document package is not available in this build')
        const data = await backendBundle.documents.load(uuid)
        if (cancelled) return
        stored = data
        setDocName(data.name)
        const seed = cryptoGenerationSeed()
        const opened = openDrawingSession(data.content, { seed, onReset: reason => onResetRef.current(reason) })
        if (!opened.ok) throw new Error(opened.message)
        if (cancelled) {
          opened.session.dispose()
          return
        }
        savedHashRef.current = opened.session.handle.hash()
        setSession(opened.session)
        setLoading(false)
      } catch (e) {
        if (cancelled) return
        const message = errorMessage(e, 'Failed to load drawing')
        setError(message)
        setLoadFailure({
          docName: stored?.name ?? '',
          field: 'document',
          message,
          rawText: stored?.content,
        })
        setLoading(false)
        if (stored !== null) {
          const recovered = openDrawingSession(stored.content, {
            seed: cryptoGenerationSeed(),
            onReset: reason => onResetRef.current(reason),
            skipUnreadable: true,
          })
          if (recovered.ok) {
            proceedRef.current = { session: recovered.session, skipped: recovered.skipped }
            setProceedSkipped(recovered.skipped)
          }
        }
      }
    })()
    return () => {
      cancelled = true
      const pending = proceedRef.current
      if (pending) {
        proceedRef.current = null
        pending.session.dispose()
      }
      setSession(previous => {
        previous?.dispose()
        return null
      })
    }
  }, [uuid, resetEditState])

  const handleProceed = useCallback(() => {
    const pending = proceedRef.current
    if (!pending) return
    proceedRef.current = null
    setProceedSkipped(null)
    setError(null)
    setLoadFailure(null)
    savedHashRef.current = pending.session.handle.hash()
    setSession(pending.session)
    setLoading(false)
    if (pending.skipped.length > 0) toast.warn(skippedFeaturesNotice(pending.skipped))
  }, [toast])

  const version = useSyncExternalStore(
    useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]),
    useCallback(() => session?.version() ?? 0, [session]),
  )
  const previewOpen = useSyncExternalStore(
    useCallback((listener: () => void) => session?.subscribePreview(listener) ?? (() => {}), [session]),
    useCallback(() => session?.inPreview() ?? false, [session]),
  )
  const doc = session ? session.doc() : null
  docRef.current = doc

  // The active sheet is editor state, never document state. When a delete or
  // undo removes it, the first remaining sheet takes over.
  const activeSheet = doc ? resolveActiveSheet(doc, activeSheetId) : undefined
  const sheetId = activeSheet?.id ?? null

  useEffect(() => {
    if (!doc) return
    const resolved = resolveActiveSheet(doc, activeSheetId)?.id ?? null
    if (resolved !== activeSheetId) setActiveSheetId(resolved)
  }, [doc, activeSheetId])

  const { saveDoc, renameDoc, cloneDoc } = useDocPersistence<DrawingDoc>({
    docRef, setError, setDocName, workspace: workspaceId,
  })

  // A load refusal is the terminal panel below (it has no session to edit); a
  // save or rename failure after the drawing opened is sticky until it clears.
  const shownError = useRef<string | null>(null)
  useEffect(() => {
    if (error !== null && session !== null) {
      shownError.current = error
      toast.reject(error, { persist: true })
      return
    }
    if (shownError.current !== null) {
      toast.dismiss(shownError.current)
      shownError.current = null
    }
  }, [error, session, toast])

  const handleSave = useCallback(async () => {
    if (!uuid || !session) return false
    const current = docRef.current
    if (!current) return false
    const sheet = resolveActiveSheet(current, activeSheetId)?.id
    const hash = session.handle.hash()
    const preview = sheet === undefined ? undefined : async () => {
      try {
        const png = await drawingPreviewPng(session.handle.exportSvg(sheet))
        return png ? `data:image/png;base64,${png}` : null
      } catch {
        return null
      }
    }
    const saved = await saveDoc(uuid, session.handle.savedDoc(), preview)
    if (saved && session.handle.hash() === hash) {
      savedHashRef.current = hash
      useUnsavedChangesStore.getState().setDirty(false)
    }
    return saved
  }, [uuid, session, saveDoc, activeSheetId])

  useUnsavedChangesGuard(handleSave)

  useEffect(() => {
    if (!uuid) return
    useUnsavedChangesStore.getState().setDiscardHandler(() =>
      discardUnsavedEdits({ workspace: workspaceId ?? null, docId: null }),
    )
    return () => { useUnsavedChangesStore.getState().setDiscardHandler(null) }
  }, [uuid, workspaceId])

  // Dirty follows the engine's own document hash, so undo back to the saved
  // content clears it without a second text comparison.
  useEffect(() => {
    if (!session) return
    useUnsavedChangesStore.getState().setDirty(session.handle.hash() !== savedHashRef.current)
  }, [session, version])

  useEffect(() => {
    if (!ws) { setEntries([]); return }
    let cancelled = false
    setRefreshing(true)
    ws.listEntries()
      .then(list => { if (!cancelled) setEntries(list) })
      .catch(() => { /* the host reports a list failure per view */ })
      .finally(() => { if (!cancelled) setRefreshing(false) })
    return () => { cancelled = true }
  }, [ws, workspaceRev])

  useEffect(() => {
    if (!session) return
    const host = createProjectionHost({
      engine: session.handle,
      workspace: ws,
      projector: projector ?? workerProjector,
      occPinTag: OCC_PIN_TAG,
    })
    hostRef.current = host
    const unsubscribe = host.subscribe(() => setHostState(host.state()))
    setHostState(host.state())
    return () => {
      unsubscribe()
      host.dispose()
      hostRef.current = null
    }
  }, [session, ws, projector])

  useEffect(() => {
    // A preview gesture moves geometry without changing which projections are
    // requested. Reactive preview state is a dependency so a close that bumps no
    // version (a move away and back, an unchanged cancel) re-runs this effect
    // and refreshes once, and a new preview opening before the next effect
    // leaves the next close to refresh instead of swallowing the pending work.
    if (!hostRef.current) return
    if (previewOpen || session?.inPreview()) return
    void hostRef.current.refresh()
  }, [session, version, workspaceRev, entries, previewOpen])

  const sheetOptions = useMemo(
    () => doc
      ? sheetFeatures(doc).map(sheet => ({ id: sheet.id, name: featureLabel(doc, sheet) }))
      : [],
    [doc],
  )

  // Derive during render so a preview move and the groups that show it land in
  // one commit, instead of an effect painting the previous frame first. The
  // engine only mutates its own derived caches here, never the document.
  const { groups, engineStatuses } = useMemo<{
    groups: DrawingEngineGroup[]
    engineStatuses: DrawingEngineStatus[]
  }>(() => {
    if (!session || !doc) return { groups: [], engineStatuses: [] }
    const statuses = session.handle.derive()
    return { groups: session.handle.render('interactive'), engineStatuses: statuses }
    // version and hostState.revision are reactivity keys for the handle's
    // state, not arguments the callback reads itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- engine state identities invalidate the derived result
  }, [session, version, hostState.revision, doc])

  const visibleGroups = useMemo(
    () => doc ? groupsForSheet(doc, groups, sheetId) : [],
    [doc, groups, sheetId],
  )

  // The page is the active sheet's drawn size; derive it from the document,
  // not from an exported SVG, and change the state only when the paper moved so
  // a pan or zoom survives every ordinary edit.
  useEffect(() => {
    if (!activeSheet) return
    const next = paperOf(activeSheet.sheet)
    setPaper(previous =>
      previous[0] === next[0] && previous[1] === next[1] ? previous : next)
  }, [activeSheet])

  // A deliberate switch to another sheet re-fits because the paper may differ;
  // ordinary edits keep the same sheet id and leave a panned view alone.
  useEffect(() => {
    if (sheetId === null) return
    const previous = previousSheetRef.current
    previousSheetRef.current = sheetId
    if (previous !== null && previous !== sheetId) canvasRef.current?.fit()
  }, [sheetId])

  const parts = useMemo<DrawingPartChoice[]>(() =>
    entries
      .filter(entry => entry.kind === 'document' && (entry.docKind === 'part' || entry.docKind === 'assembly'))
      .map(entry => ({ id: entry.id, name: entry.name })), [entries])

  const nameOf = useCallback((docId: string) => entries.find(entry => entry.id === docId)?.name, [entries])

  // The views whose picture is no longer true, drawn red: the source is missing,
  // a rule the host owns, or a section's cut line lost its target.
  const failedViewIds = useMemo(() => {
    const lost = new Set(engineStatuses.filter(row => row.status === 'error').map(row => row.id))
    return new Set([
      ...hostState.missing.keys(),
      ...engineStatuses.filter(row => row.kind === 'section_view' && lost.has(row.id)).map(row => row.id),
    ])
  }, [hostState.missing, engineStatuses])

  const labelOf = useCallback((id: string) => {
    const feature = doc ? featureById(doc, id) : undefined
    return feature ? featureLabel(doc as DrawingDoc, feature) : 'View'
  }, [doc])

  const statuses = useMemo(() => drawingStatuses({
    engine: engineStatuses,
    errors: hostState.errors,
    missing: hostState.missing,
    notes: hostState.notes,
    labelOf,
  }), [engineStatuses, hostState, labelOf])

  const selectedFeature = selection.length === 1 ? selection[0] ?? null : null
  const selectedView = useMemo(() => {
    if (!doc || selection.length !== 1) return null
    const feature = featureById(doc, selection[0]!)
    return feature && isView(feature) ? feature.id : null
  }, [doc, selection])

  // A delete or undo can remove a selected feature; never keep an id the live
  // document no longer has.
  useEffect(() => {
    if (!doc) return
    setSelection(previous => {
      const next = prune(doc, previous)
      return next.length === previous.length ? previous : next
    })
  }, [doc])

  const closeEdit = useCallback((commit: boolean) => {
    const txn = editTxnRef.current
    editTxnRef.current = null
    editingIdRef.current = null
    setEditingId(null)
    setOpenFocus(null)
    if (!session || txn === null) return
    if (commit) session.commitEdit(txn)
    else session.cancelEdit(txn)
  }, [session])

  // One selection write: a card stays open on its feature when it is still the
  // sole selection (hidden under a multi-selection that includes it, so
  // dropping the extra row reopens it), and commits when the selection leaves
  // it for another single feature or empties.
  const applySelection = useCallback((next: DrawingSelection) => {
    const editing = editingIdRef.current
    if (editing !== null) {
      const stillSole = next.length === 1 && next[0] === editing
      const hiddenInMulti = next.length > 1 && next.includes(editing)
      if (!stillSole && !hiddenInMulti) closeEdit(true)
    }
    setSelection(next)
  }, [closeEdit])

  // A plain selection: a row click or a canvas pick. Ctrl/Cmd toggles one row;
  // plain replaces. The card open on another feature commits, so the next
  // command can never fold into a suppressed edit the user has left behind.
  const selectFeature = useCallback((id: string | null, toggleClick = false) => {
    if (id === null) {
      applySelection(clearDrawingSelection())
      return
    }
    if (toggleClick) {
      applySelection(toggle(selectionRef.current, id))
      return
    }
    applySelection(replace(id))
  }, [applySelection])

  const selectRange = useCallback((ids: readonly string[], replaceRange: readonly string[]) => {
    const next = new Set(selectionRef.current)
    for (const id of replaceRange) {
      if (!ids.includes(id)) next.delete(id)
    }
    for (const id of ids) next.add(id)
    applySelection([...next])
  }, [applySelection])

  // A tree row under another sheet makes its sheet active; that is a
  // deliberate jump, so the sheet-switch effect re-fits the canvas.
  const selectTreeFeature = useCallback((id: string, toggleClick = false) => {
    if (doc) {
      const targetSheet = sheetOfFeature(doc, id)
      if (targetSheet !== null && targetSheet !== sheetId) setActiveSheetId(targetSheet)
    }
    selectFeature(id, toggleClick)
  }, [doc, sheetId, selectFeature])

  // `selectText` readies a note's text for typing; `focusField` focuses a
  // named card field (a new local cut's depth, or a title-block field from its
  // double-clicked cell).
  const beginEdit = useCallback((id: string, options?: { selectText?: boolean; focusField?: string }) => {
    if (!session) return
    // Read from the session: a tool opens the card of what it just placed,
    // before the page has rendered that change.
    const targetSheet = sheetOfFeature(session.doc(), id)
    if (targetSheet !== null && targetSheet !== sheetId) setActiveSheetId(targetSheet)
    const field = options?.selectText ? 'text' : options?.focusField
    if (editingIdRef.current === id) {
      if (field !== undefined) setOpenFocus({ id, field, seq: ++focusSeqRef.current })
      return
    }
    if (editingIdRef.current !== null) closeEdit(true)
    applySelection(replace(id))
    const started = session.openEdit()
    if (!started.ok || started.id === undefined) return
    editTxnRef.current = started.id
    editingIdRef.current = id
    setEditingId(id)
    setOpenFocus(field !== undefined ? { id, field, seq: ++focusSeqRef.current } : null)
  }, [session, closeEdit, applySelection, sheetId])

  const onSheetAdded = useCallback((id: string) => {
    setActiveSheetId(id)
    beginEdit(id)
  }, [beginEdit])

  const reject = useCallback((message: string) => toast.reject(message), [toast])
  const seedNoteAnchor = useCallback((view: string, anchor: Anchor) => {
    hostRef.current?.seedAnchors(view, [{
      query: anchor.ref,
      ...(anchor.instance !== undefined && { instance: anchor.instance }),
    }])
  }, [])
  const noteTool = useNoteTool({
    session,
    sheetId,
    seedAnchors: seedNoteAnchor,
    beginEdit,
    reject,
  })
  const centreMarkTool = useCentreMarkTool({
    session,
    seedAnchors: seedNoteAnchor,
    editingIdRef,
    closeEdit,
    beginEdit,
    reject,
  })
  const selectOnly = useCallback((id: string) => setSelection(replace(id)), [])
  const dimensionTool = useDimensionTool({
    session,
    doc,
    sheetId,
    seedAnchors: seedNoteAnchor,
    labelOf,
    closeEdit,
    select: selectOnly,
    beginEdit,
    reject,
  })
  // The view a sheet pick lands in, or null for a note, a dimension, a centre
  // mark, the title block or empty paper.
  const viewOfPick = useCallback((pick: string | null): string | null => {
    if (pick === null || !session || !doc) return null
    const target = targetOfPick(session.handle.pickInfo(pick))
    const feature = target === null ? undefined : featureById(doc, target)
    return feature !== undefined && isView(feature) ? feature.id : null
  }, [session, doc])
  // The view the pointer is over, for its outline: the picked element's own
  // view (its pick reaches a little past the geometry), else the view whose box
  // holds the point, so an empty spot inside a view counts. The title block
  // covers whatever lies under it.
  const viewUnder = useCallback((pick: string | null, at: [number, number]): string | null => {
    if (!session || sheetId === null) return null
    if (pick !== null && session.handle.pickInfo(pick)?.kind === 'title') return null
    return viewOfPick(pick) ?? session.handle.viewAt(sheetId, at[0], at[1])?.view ?? null
  }, [session, sheetId, viewOfPick])
  const sectionTool = useSectionTool({
    session,
    sheetId,
    viewUnder,
    seedAnchors: seedNoteAnchor,
    beginEdit,
    reject,
  })
  const detailTool = useDetailTool({ session, sheetId, viewUnder, beginEdit, reject })
  const detailCircleDrag = useDetailCircleDrag({
    session,
    sheetId,
    selection,
    closeEdit,
    select: selectOnly,
    reject,
  })
  const uncutPick = useUncutPick({ session, editingId, reject })
  const localCutTool = useLocalCutTool({
    session,
    sheetId,
    viewUnder,
    beginEdit,
    reject,
  })
  const sectionCancel = sectionTool.cancel
  const sectionEscape = sectionTool.escape
  const detailCancel = detailTool.cancel
  const detailEscape = detailTool.escape
  const detailCircleCancel = detailCircleDrag.cancel
  const uncutCancel = uncutPick.cancel
  const localCutCancel = localCutTool.cancel
  const localCutEscape = localCutTool.escape
  // Another tool or row action ends every section, detail and local cut
  // gesture that owns the clicks.
  const cancelSectionTools = useCallback((): boolean => {
    const ended = [sectionCancel(), detailCancel(), localCutCancel(), uncutCancel()]
    return ended.includes(true)
  }, [sectionCancel, detailCancel, localCutCancel, uncutCancel])
  const dimensionCancel = dimensionTool.cancel
  const dimensionEscape = dimensionTool.escape
  const dimensionStart = dimensionTool.start
  const dimensionPlacing = dimensionTool.placing
  const onDimensionPlace = dimensionTool.onPlace
  // Every anchor tool shares one hover path: while one is armed the plain hover
  // is dropped and the tool resolves the pick itself.
  const activeAnchorTool: AnchorTool | null = noteTool.armed
    ? noteTool
    : centreMarkTool.armed
      ? centreMarkTool
      : dimensionTool.mode
        ? dimensionTool
        : sectionTool.armed
          ? sectionTool
          : detailTool.armed
            ? detailTool
            : localCutTool.armed
              ? localCutTool
              : uncutPick.armed
                ? uncutPick
                : null
  const anchorMode = activeAnchorTool !== null
  // Whether a tool owns the sheet's clicks: the same tools and placement the
  // gesture teardown cancels. The canvas then leaves a double-click or a
  // stationary right release to the tool.
  const toolActive = anchorMode || dimensionPlacing || noteTool.placing || placement !== null
  // What the selected feature shows on this sheet to drag it into shape by: the
  // border of a local cut, the ends of a section line. Only while no tool wants
  // the clicks. Its card may be open: reshaping is part of that edit then.
  const selectedOnSheet = useMemo(() => {
    const feature = !doc || toolActive || selectedFeature === null ? undefined : featureById(doc, selectedFeature)
    if (!doc || (feature?.kind !== 'local_cut' && feature?.kind !== 'section_view')) return null
    return feature.visible !== false && sheetOfFeature(doc, feature.id) === sheetId ? feature : null
  }, [doc, toolActive, selectedFeature, sheetId])
  const reshaped = (kind: 'local_cut' | 'section_view') => selectedOnSheet?.kind === kind ? selectedOnSheet.id : null
  const sectionLineDrag = useSectionLineDrag({
    session,
    sectionId: reshaped('section_view'),
    revision: groups,
    seedAnchors: seedNoteAnchor,
    closeEdit,
    select: selectOnly,
    reject,
  })
  useEffect(() => {
    if (anchorMode) setHoveredPick(null)
  }, [anchorMode])
  const onCanvasHover = useCallback((pick: string | null, at?: [number, number], options?: DrawingSnapOptions) => {
    if (activeAnchorTool !== null) {
      activeAnchorTool.onAnchorHover(pick, at, options)
      return
    }
    // The projected-view pick step lights only what it would take: a view.
    if (placementRef.current?.kind === 'projected_pick') {
      setHoveredPick(viewOfPick(pick) === null ? null : pick)
      return
    }
    setHoveredPick(pick)
  }, [activeAnchorTool, viewOfPick])
  const canvasViewCenter = useCallback(
    (viewId: string) => canvasRef.current?.viewCenter(viewId) ?? null,
    [],
  )
  const viewDrag = useViewDrag({
    session,
    doc,
    selectionRef,
    setSelection,
    editingIdRef,
    setEditingId,
    editTxnRef,
    closeEdit,
    viewCenter: canvasViewCenter,
    reject,
  })

  // One teardown for every in-progress gesture: the canvas lasso or drag,
  // each tool mode and preview, the placement ghost and the view-drag hook.
  // An undo has already cancelled the engine preview when this runs, so tools
  // and drag ends must tolerate a dead transaction (the refusal is ignored,
  // never toasted).
  const dropGestures = useCallback((): boolean => {
    let any = false
    if (canvasRef.current?.cancelGesture()) any = true
    if (centreMarkTool.cancel()) any = true
    if (noteTool.cancel()) any = true
    if (dimensionCancel()) any = true
    if (cancelSectionTools()) any = true
    if (placementRef.current !== null) {
      setPlacement(null)
      any = true
    }
    if (viewDrag.cancel()) any = true
    if (sectionLineDrag.cancel()) any = true
    if (detailCircleCancel()) any = true
    return any
  }, [centreMarkTool, noteTool, dimensionCancel, cancelSectionTools, viewDrag, sectionLineDrag, detailCircleCancel])

  // A tool or drag cancel asks the engine to drop its preview, and the engine
  // calls onReset back synchronously. The flag keeps that callback from
  // re-entering the teardown that is already dropping the same gesture.
  const cancelGestures = useCallback((): boolean => {
    if (gestureResetRef.current) return false
    gestureResetRef.current = true
    try {
      return dropGestures()
    } finally {
      gestureResetRef.current = false
    }
  }, [dropGestures])

  // Undo and redo settle the engine's open placement before moving history
  // and then call this: every gesture and the open edit card belong to the
  // document the move replaced.
  const resetHistoryState = useCallback(() => {
    if (gestureResetRef.current) return
    gestureResetRef.current = true
    try {
      resetEditState()
      dropGestures()
    } finally {
      gestureResetRef.current = false
    }
  }, [resetEditState, dropGestures])
  const handleSessionReset = useCallback((reason: DrawingRewindReason) => {
    if (reason === 'history') {
      resetHistoryState()
      return
    }
    // A cancelled transaction is a gesture's own rewind: replacing a preview
    // mid-gesture must keep that gesture running, and the cancel teardown
    // already owns its local state. Only the card a rewind invalidated is
    // reset here.
    if (gestureResetRef.current) return
    resetEditState()
  }, [resetHistoryState, resetEditState])
  onResetRef.current = handleSessionReset

  const startCentreMark = useCallback(() => {
    if (!session) return
    dimensionCancel()
    noteTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    setPlacement(null)
    centreMarkTool.start()
  }, [session, dimensionCancel, noteTool, cancelSectionTools, closeEdit, centreMarkTool])

  const startSectionView = useCallback(() => {
    if (!session) return
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    setPlacement(null)
    sectionTool.start()
  }, [session, dimensionCancel, noteTool, centreMarkTool, cancelSectionTools, closeEdit, sectionTool])

  const startDetailView = useCallback(() => {
    if (!session) return
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    setPlacement(null)
    detailTool.start()
  }, [session, dimensionCancel, noteTool, centreMarkTool, cancelSectionTools, closeEdit, detailTool])

  const startLocalCut = useCallback(() => {
    if (!session) return
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    setPlacement(null)
    localCutTool.start()
  }, [session, dimensionCancel, noteTool, centreMarkTool, cancelSectionTools, closeEdit, localCutTool])

  const startDimension = useCallback(() => {
    // One entry point: any preview or anchor collection in flight is dropped
    // first.
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    if (!dimensionStart()) return
    setPlacement(null)
  }, [dimensionCancel, dimensionStart, noteTool, centreMarkTool, cancelSectionTools])

  const noteDrag = useNoteDrag({
    session,
    doc,
    seedAnchors: seedNoteAnchor,
    closeEdit,
    select: selectOnly,
    reject,
  })

  const dimensionEndDrag = useDimensionEndDrag({
    session,
    doc,
    seedAnchors: seedNoteAnchor,
    closeEdit,
    select: selectOnly,
    reject,
  })
  // The selection can hold a feature of another sheet, whose points mean
  // nothing on this one. A pick is what the pointer is on, so it is on this one,
  // wherever the view it belongs to is.
  const grabShapes = useCallback((key: string) => (
    session && doc && (session.handle.pickInfo(key) !== null || sheetOfFeature(doc, key) === sheetId)
      ? session.handle.grabShapes(key)
      : null
  ), [session, doc, sheetId])

  const viewLabelDrag = useViewLabelDrag({ session, closeEdit, select: selectOnly, reject })
  const detailLabelDrag = useDetailLabelDrag({ session, closeEdit, select: selectOnly, reject })
  const sectionLabelDrag = useSectionLabelDrag({ session, closeEdit, select: selectOnly, reject })

  const dimensionMarks = useMemo(() => {
    const marks = new Map<string, 'error' | 'pending'>()
    const tips = new Map<string, string>()
    for (const row of engineStatuses) {
      if (row.kind !== 'dimension' && row.kind !== 'centre_mark') continue
      if (row.status === 'error') marks.set(row.id, 'error')
      else if (row.status === 'pending') marks.set(row.id, 'pending')
      else continue
      tips.set(row.id, row.message ?? `${labelOf(row.id)} is no longer valid`)
    }
    return { marks, tips }
  }, [engineStatuses, labelOf])

  const noteTips = useMemo(() => {
    const tips = new Map<string, string>()
    for (const row of engineStatuses) {
      if (row.kind !== 'note') continue
      if (row.status === 'error' || row.status === 'pending') {
        tips.set(
          row.id,
          row.message ?? (row.status === 'error' ? 'Leader target lost' : 'Leader target pending'),
        )
      }
    }
    return tips
  }, [engineStatuses])

  const cancelEditOrPlacement = useCallback(() => {
    // The cancel_edit command is Escape's only owner. A gesture owns the press
    // when one is in progress and stops there, so ending a tool leaves the card
    // of its last placement open with its edits; otherwise the card and then
    // the selection answer it. The dimension tool takes two presses, as in the
    // sketcher: the first drops its picks, the next ends the tool. The section
    // and detail and local cut tools likewise go back one click at a time.
    if (dimensionEscape()) return
    if (sectionEscape()) return
    if (detailEscape()) return
    if (localCutEscape()) return
    if (cancelGestures()) return
    closeEdit(false)
    setSelection(clearDrawingSelection())
  }, [dimensionEscape, sectionEscape, detailEscape, localCutEscape, cancelGestures, closeEdit])

  // An execute commits an open preview, so a row or key action that runs while
  // a dimension, note or detail hangs at the cursor drops it first. The
  // dimension tool stays armed: the action is on another feature, not a tool
  // change.
  const dropHangingPreview = useCallback(() => {
    dimensionEscape()
    if (noteTool.placing) noteTool.cancel()
    if (detailTool.placing) detailTool.cancel()
  }, [dimensionEscape, noteTool, detailTool])

  const deleteFeatures = useCallback((ids: readonly string[]) => {
    if (!session) return
    dropHangingPreview()
    const roots = doc ? deleteRoots(doc, ids) : [...ids]
    if (roots.length === 0) return
    const cascade = doc ? deleteCascade(doc, roots) : new Set(roots)
    const edited = editingIdRef.current
    const editedRemoved = edited !== null && cascade.has(edited)
    // An unrelated card commits like every other row action. A card on a
    // feature the delete removes stays open until the delete actually runs, so
    // cancelling the dependents dialog keeps the card and its edits; with no
    // cascade confirm it is dropped right before the execute.
    if (!editedRemoved) closeEdit(true)
    else if (cascade.size === roots.length) closeEdit(false)
    const mutations = roots.map(id => ({ type: 'delete_feature', target: `@${id}`, cascade: false }))
    const result = roots.length === 1
      ? session.execute(mutations[0])
      : session.executeGroup(mutations)
    if (result.ok) {
      setSelection(previous => prune(session.doc(), previous))
      return
    }
    const label = doc ? labelOf(roots[0]!) : roots[0]!
    const message = roots.length === 1
      ? `Delete ${label} with its dependents? ${result.message}`
      : `Delete ${roots.length} selected features with their dependents? ${result.message}`
    setDeleteTarget({ ids: roots, message })
  }, [session, dropHangingPreview, closeEdit, doc, labelOf])

  const deleteFeature = useCallback((id: string) => {
    deleteFeatures([id])
  }, [deleteFeatures])

  const openExport = useCallback((sheet?: string) => {
    if (!session) return
    setExportSheetId(sheet ?? sheetId)
    setExportOpen(true)
  }, [session, sheetId])

  const handleExportDownload = useCallback(async (request: ExportRequest) => {
    if (!session) return
    try {
      const name = request.fileName
      if (request.format === 'pdf') {
        const bytes = session.handle.exportPdf()
        downloadBlob(new Blob([bytes as BlobPart], { type: 'application/pdf' }), name)
      } else if (request.format === 'dxf' || request.format === 'svg') {
        const sheet = request.sheet ?? sheetId
        if (!sheet) throw new Error('The drawing has no sheet to export.')
        if (request.format === 'dxf') {
          const bytes = session.handle.exportDxf(sheet)
          downloadBlob(new Blob([bytes as BlobPart], { type: 'application/dxf' }), name)
        } else {
          const svg = session.handle.exportSvg(sheet)
          downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), name)
        }
      }
      const notes = session.handle.exportNotes()
      if (notes.length > 0) toast.warn(notes.join(' '))
      setExportOpen(false)
    } catch (e) {
      toast.reject(errorMessage(e, 'Failed to export the drawing'))
      setExportOpen(false)
    }
  }, [session, sheetId, toast])

  // The note and the text tool are one hook, so arming either ends the other.
  const readyTextTool = useCallback((): boolean => {
    if (!session || sheetId === null) return false
    dimensionCancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    setPlacement(null)
    return true
  }, [session, sheetId, dimensionCancel, centreMarkTool, cancelSectionTools, closeEdit])
  const startNote = useCallback(() => {
    if (readyTextTool()) noteTool.start()
  }, [readyTextTool, noteTool])
  const startText = useCallback(() => {
    if (readyTextTool()) noteTool.startText()
  }, [readyTextTool, noteTool])

  const addSheet = useCallback(() => {
    if (!session) return
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    setPlacement(null)
    const result = executeCommand('add_sheet')
    if (!result.ok) toast.reject(result.message)
  }, [session, dimensionCancel, noteTool, centreMarkTool, cancelSectionTools, closeEdit, toast])

  // A single selected view skips the pick step: placement starts from that
  // view's base view at once. Otherwise, or when the selected view cannot be
  // projected from here, the tool waits for a view click.
  const startProjectedView = useCallback(() => {
    if (!doc) return
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    if (selectedView !== null) {
      const resolved = projectionParent(doc, selectedView, sheetId)
      if (resolved.ok) {
        setPlacement({ kind: 'projected', parent: resolved.parent, picked: selectedView })
        return
      }
      toast.reject(resolved.message)
    }
    // The pointer may already rest on a note or a dimension the pick step
    // would not take; its plain hover goes until the next move filters it.
    setHoveredPick(null)
    setPlacement({ kind: 'projected_pick' })
  }, [doc, selectedView, sheetId, closeEdit, dimensionCancel, noteTool, centreMarkTool, cancelSectionTools, toast])

  // The card's Not cut chip: arming it ends any tool that owns the sheet's
  // clicks, and leaves the card it belongs to open.
  const toggleUncutPick = useCallback(() => {
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    sectionCancel()
    detailCancel()
    localCutCancel()
    setPlacement(null)
    uncutPick.toggle()
  }, [dimensionCancel, noteTool, centreMarkTool, sectionCancel, detailCancel, localCutCancel, uncutPick])

  const partNameOf = useCallback((cut: string, path: string, paths: readonly string[]) => {
    const source = doc === null ? null : sourceOfView(doc, cut)
    return source === null ? undefined : hostRef.current?.partName(source, path, paths)
  }, [doc])

  // The pick step's click: a view moves on to placement around its base view;
  // a click on anything else leaves the tool armed.
  const onProjectedPick = useCallback((pick: string | null) => {
    if (placementRef.current?.kind !== 'projected_pick' || !doc) return
    const view = viewOfPick(pick)
    if (view === null) return
    const resolved = projectionParent(doc, view, sheetId)
    if (!resolved.ok) {
      toast.reject(resolved.message)
      return
    }
    setHoveredPick(null)
    setPlacement({ kind: 'projected', parent: resolved.parent, picked: view })
  }, [doc, sheetId, viewOfPick, toast])



  // Measured against the stage at fit time, not cached: querying the stage's
  // DOM lets the canvas's first layout fit see the cards before React refs
  // attach, and card changes must never refit a panned sheet.
  const fitInsets = useCallback((stage: HTMLElement): FitObstruction => {
    const stageRect = stage.getBoundingClientRect()
    if (!(stageRect.width > 0) || !(stageRect.height > 0)) return { left: 0, right: 0 }
    let left = 0
    let right = 0
    const leftCard = stage.querySelector<HTMLElement>('.drawing-tree-panel')?.getBoundingClientRect()
    if (leftCard && leftCard.width > 0 && leftCard.height > 0) {
      left = Math.max(0, leftCard.right - stageRect.left)
    }
    const rightStack = stage.querySelector<HTMLElement>('.right-overlay-stack')?.getBoundingClientRect()
    if (rightStack && rightStack.width > 0 && rightStack.height > 0) {
      right = Math.max(0, stageRect.right - rightStack.left)
    }
    return { left, right }
  }, [])

  const commandContext = useMemo<DrawingCommandContext>(() => ({
    editor: 'drawing',
    session,
    doc,
    parts,
    selection,
    selectedFeature,
    sheetId,
    fromTaken: (parent, from: ProjectedSide) => doc ? takenFrom(doc, parent).has(from) : false,
    onExportSvg: openExport,
    onFit: () => canvasRef.current?.fit(),
    cancelEdit: cancelEditOrPlacement,
    deleteSelected: () => { if (selection.length > 0) deleteFeatures(selection) },
    startProjectedView,
    startSectionView,
    startDetailView,
    startLocalCut,
    startNote,
    startText,
    startDimension,
    startCentreMark,
    onSheetAdded,
  }), [session, doc, parts, selection, selectedFeature, sheetId, openExport, cancelEditOrPlacement, deleteFeatures, startProjectedView, startSectionView, startDetailView, startLocalCut, startNote, startText, startDimension, startCentreMark, onSheetAdded])

  const commandRegistry = useCommandRegistryWithContext(commandContext)
  useDrawingCommands(commandRegistry)
  useCommandRevision(commandRegistry)

  const pickPart = useCallback((mode: PickerState) => {
    // Opening any picker leaves the in-progress tool gesture: a preview must
    // never be banked by the next, unrelated mutation.
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    setPicker(mode)
  }, [dimensionCancel, noteTool, centreMarkTool, cancelSectionTools])

  // The menu's Replace belongs to no card, so an open one commits first and the
  // replacement is an undo step of its own. The card's Part field opens the same
  // picker without this: there the pick is part of the card's edit.
  const replaceSource = useCallback((viewId: string, currentDocId: string) => {
    pickPart({ kind: 'rebind', viewId, currentDocId })
    closeEdit(true)
  }, [pickPart, closeEdit])

  const onPickerPick = useCallback((docId: string) => {
    const current = picker
    setPicker(null)
    if (!current) return
    const kind = entries.find(entry => entry.id === docId)?.docKind === 'assembly' ? 'assembly' : 'part'
    if (current.kind === 'base') {
      setPlacement({ kind: 'base', source: { doc_id: docId, kind } })
      return
    }
    // Confirming the document the view already draws is a plain close, not an
    // undo step that changes nothing.
    if (!session || docId === current.currentDocId) return
    const view = featureById(session.doc(), current.viewId)
    const oldName = view?.kind === 'base_view' ? nameOf(view.base_view.source.doc_id) : undefined
    const newName = nameOf(docId)
    const source: SourceRef = { doc_id: docId, kind }
    // The drawing stores no document names, so the reducer needs both to tell
    // a view named after its old document from one the user named. A deleted
    // source has no name left to compare, and the view keeps its own.
    const result = session.execute({
      type: 'set_view_field',
      target: `@${current.viewId}`,
      field: 'source',
      value: oldName !== undefined && newName !== undefined
        ? { source, old_name: oldName, new_name: newName }
        : source,
    })
    if (!result.ok) toast.reject(result.message)
  }, [entries, nameOf, picker, session, toast])

  const onPlace = useCallback((at: [number, number], options?: DrawingSnapOptions) => {
    if (noteTool.placing) {
      noteTool.onPlace(at)
      return
    }
    if (dimensionPlacing) {
      onDimensionPlace(at, options)
      return
    }
    const current = placementRef.current
    // The pick step has no ghost, so it never places; its click is the pick.
    if (!current || current.kind === 'projected_pick') return
    if (current.kind === 'projected') {
      const inside = (canvasRef.current?.selectionBoxes() ?? []).some(box =>
        (box.id === current.parent || box.id === current.picked)
        && at[0] >= box.minX && at[0] <= box.maxX && at[1] >= box.minY && at[1] <= box.maxY)
      if (inside) return
    }
    closeEdit(true)
    setPlacement(null)
    if (current.kind === 'base') {
      const result = executeCommand('add_base_view', { source: current.source, orientation: { named: 'front' }, at })
      if (!result.ok) {
        toast.reject(result.message)
        return
      }
      if (result.createdIds[0]) beginEdit(result.createdIds[0])
      return
    }
    if (!doc) return
    // The stored centre, not the measured box: the new view is stored relative
    // to it, so an isometric lands exactly where it was dropped.
    const parentAt = viewPlacement(doc, current.parent)
    if (!parentAt) {
      toast.reject('the parent view could not be located on the sheet')
      return
    }
    const projected = projectedPlacement(parentAt, effectiveProjection(doc), at)
    const result = executeCommand('add_projected_view', {
      parent: current.parent,
      from: projected.from,
      ...projected.place,
    })
    if (!result.ok) {
      toast.reject(result.message)
      return
    }
    if (result.createdIds[0]) beginEdit(result.createdIds[0])
  }, [doc, beginEdit, closeEdit, dimensionPlacing, onDimensionPlace, noteTool, toast])

  // A click only selects, whatever the feature: its card opens on a
  // double-click, so selecting and editing never differ by kind.
  const onPick = useCallback((_pick: string, info: DrawingPickInfo | null, additive = false) => {
    const feature = targetOfPick(info)
    if (feature === null) return
    selectFeature(feature, additive)
  }, [selectFeature])

  // A sheet double-click opens the picked feature's card, the tree row's
  // double-click on the sheet. A note or text opens with its words ready to type and a
  // title cell opens the sheet with that field focused. The canvas already
  // skips it while a tool owns the clicks.
  const onEditPick = useCallback((_pick: string, info: DrawingPickInfo | null) => {
    const feature = targetOfPick(info)
    if (feature === null) return
    if (info !== null && isTextPick(info)) beginEdit(feature, { selectText: true })
    else if (info?.kind === 'title' && info.field !== undefined) beginEdit(feature, { focusField: info.field })
    else beginEdit(feature)
  }, [beginEdit])

  // The row commands the tree and the sheet menu share, so one action runs the
  // same command from either surface.
  const editFeature = useCallback((id: string) => {
    // Every tool ends first: opening an edit over a hanging dimension would
    // commit its preview.
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    beginEdit(id)
  }, [dimensionCancel, noteTool, centreMarkTool, cancelSectionTools, beginEdit])
  const toggleFeatureVisible = useCallback((id: string, visible: boolean) => {
    if (!session) return
    dropHangingPreview()
    closeEdit(true)
    const result = session.execute({ type: 'set_feature_visible', target: `@${id}`, visible })
    if (!result.ok) toast.reject(result.message)
  }, [session, dropHangingPreview, closeEdit, toast])
  const openRename = useCallback((id: string, name: string) => setRenameTarget({ id, name }), [])
  const openEntryInNewTab = useOpenEntryInNewTab(workspaceId ?? uuid)
  // The copy lands down and right of the original, then opens its card
  // selected, so the user can drag it into place at once. A card open on
  // another feature commits first, so the copy never folds into that edit.
  const duplicateFeature = useCallback((id: string) => {
    if (!session) return
    dimensionCancel()
    noteTool.cancel()
    centreMarkTool.cancel()
    cancelSectionTools()
    closeEdit(true)
    const result = session.execute({
      type: 'duplicate_feature',
      target: `@${id}`,
      offset: DUPLICATE_OFFSET_MM,
    })
    if (!result.ok) {
      toast.reject(result.message)
      return
    }
    const created = result.createdIds[0]
    if (created === undefined) return
    // The copy shares the original's sheet. The snapshot this callback holds
    // predates the copy, so the sheet comes from the original.
    const targetSheet = doc ? sheetOfFeature(doc, id) : null
    if (targetSheet !== null && targetSheet !== sheetId) setActiveSheetId(targetSheet)
    beginEdit(created)
  }, [session, dimensionCancel, noteTool, centreMarkTool, cancelSectionTools, closeEdit, toast, doc, sheetId, beginEdit])

  // A stationary right release or a touch hold on the sheet: like a tree row's
  // right click, an unselected target is selected first (which commits an
  // unrelated open card), then its menu opens at the pointer.
  const onContextPick = useCallback((_pick: string, info: DrawingPickInfo | null, client: [number, number]) => {
    const feature = targetOfPick(info)
    if (feature === null) return
    if (!selectionRef.current.includes(feature)) selectFeature(feature)
    setSheetMenu({ id: feature, position: client })
  }, [selectFeature])

  const onBackgroundPick = useCallback(() => {
    selectFeature(null)
  }, [selectFeature])

  const onLassoSelect = useCallback((region: SelectRegion, additive: boolean) => {
    const boxes = canvasRef.current?.selectionBoxes() ?? []
    const ids = lassoSelect(boxes, region)
    if (additive) applySelection(replace([...selectionRef.current, ...ids]))
    else applySelection(replace(ids))
  }, [applySelection])

  const handleDeleteConfirm = useCallback(() => {
    const target = deleteTarget
    setDeleteTarget(null)
    if (!target || !session) return
    dropHangingPreview()
    const edited = editingIdRef.current
    if (edited !== null) {
      const cascade = doc ? deleteCascade(doc, target.ids) : new Set(target.ids)
      if (cascade.has(edited)) closeEdit(false)
      else closeEdit(true)
    }
    const mutations = target.ids.map(id => ({ type: 'delete_feature', target: `@${id}`, cascade: true }))
    const result = mutations.length === 1
      ? session.execute(mutations[0])
      : session.executeGroup(mutations)
    if (!result.ok) {
      toast.reject(result.message)
      return
    }
    setSelection(previous => prune(session.doc(), previous))
  }, [deleteTarget, session, dropHangingPreview, doc, closeEdit, toast])

  const handleRenameConfirm = useCallback((name: string) => {
    const target = renameTarget
    setRenameTarget(null)
    if (!target || !session) return
    dropHangingPreview()
    closeEdit(true)
    const result = session.execute({ type: 'rename_feature', target: `@${target.id}`, label: name })
    if (!result.ok) toast.reject(result.message)
  }, [renameTarget, session, dropHangingPreview, closeEdit, toast])

  const handleClone = useCallback(async () => {
    if (!uuid) return
    try {
      const data = await cloneDoc(uuid)
      const target = `/workspaces/${workspaceId ?? uuid}/entries/${data.uuid}`
      if (confirmDiscardUnsavedChanges(() => navigate(target))) navigate(target)
    } catch (e) {
      toast.reject(errorMessage(e, 'Failed to clone the drawing'))
    }
  }, [uuid, workspaceId, cloneDoc, navigate, toast])

  const placementParentAt: [number, number] | null = placement?.kind === 'projected' && doc
    ? viewPlacement(doc, placement.parent)
    : null
  const ghost: DrawingGhost | null = placement === null || placement.kind === 'projected_pick'
    ? null
    : placement.kind === 'base'
      ? { kind: 'base', size: [40, 25] }
      : {
          kind: 'projected',
          size: [40, 25],
          ...(doc !== null && placementParentAt !== null
            ? { snap: { parentAt: placementParentAt, angle: effectiveProjection(doc) } }
            : {}),
        }
  const localCutBorder = useLocalCutBorder({ session, cutId: reshaped('local_cut'), revision: groups, reject })
  const hoveredCutId = useMemo(() => {
    if (session === null || hoveredPick === null || toolActive) return null
    const info = session.handle.pickInfo(hoveredPick)
    return info?.kind === 'local_cut' ? info.feature ?? null : null
    // version and hostState.revision are reactivity keys for pickInfo's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- engine state identities invalidate the answer
  }, [session, hoveredPick, toolActive, version, hostState.revision])
  const localCutHints = useLocalCutHints({
    session,
    sheetId,
    revision: groups,
    selectedCutId: reshaped('local_cut'),
    hoveredCutId,
  })

  useReportEditorState(() => {
    const edited = doc && editingId !== null ? featureById(doc, editingId) : undefined
    const editing = editingId === null
      ? null
      : { id: editingId, label: doc && edited ? featureLabel(doc, edited) : MISSING_FEATURE_LABEL }
    // The open card's Not cut chip takes its value from the sheet. It is a pick
    // field to the reader, not a tool.
    const armedChip = uncutPick.armed ? 'not cut' : null
    const tools: [boolean, string][] = [
      [noteTool.armed || noteTool.placing, noteTool.prompt === TEXT_TOOL_PROMPT ? 'text' : 'note'],
      [centreMarkTool.armed, 'centre mark'],
      [dimensionTool.active, 'dimension'],
      [sectionTool.armed, 'section view'],
      [detailTool.armed || detailTool.placing, 'detail view'],
      [localCutTool.armed, 'local cut'],
      [placement?.kind === 'base', 'base view'],
      [placement !== null, 'projected view'],
    ]
    return {
      editing,
      tool: tools.find(([active]) => active)?.[1] ?? null,
      pickField: editing && armedChip ? { ...editing, field: armedChip } : null,
    }
  })

  // Open paints the bare dark page, matching the assembly editor and the route
  // wait: a spinner this brief only flashes before the toolbar and sheet mount.
  if (loading) return <div className="document-viewer" />
  if (!session) {
    // A failed load has no sheet to draw. The header and trail still mount so
    // the user can leave, and the one document-scope FailurePanel dialog holds
    // the refusal and its raw bytes. No session means no tool row either.
    return (
      <CommandRegistryProvider value={commandRegistry}>
      <div className="document-viewer">
        <DrawingToolbar
          docName={docName}
          onRename={name => renameDoc(uuid, name)}
          handleSave={handleSave}
          handleClone={() => { void handleClone() }}
        />
        <FailureDialog
          scope="document"
          failure={loadFailure}
          detail={loadFailure ? null : (error ?? 'The drawing could not be loaded.')}
          onBack={() => navigate(workspaceId ? `/workspaces/${workspaceId}` : '/workspaces')}
          onProceed={proceedSkipped ? handleProceed : undefined}
          proceedHint={proceedSkipped ? skippedFeaturesHint(proceedSkipped) : null}
        />
      </div>
      </CommandRegistryProvider>
    )
  }

  const pickerMode: AssemblyPartPickerMode | undefined = picker === null
    ? undefined
    : picker.kind === 'base'
      ? { kind: 'insert' }
      : { kind: 'rebind', handle: picker.viewId, currentDocId: picker.currentDocId }
  const replacedView = doc !== null && picker?.kind === 'rebind' ? featureById(doc, picker.viewId) : undefined
  // The card and its row highlight show only while the edited feature is the
  // sole selection; a multi-selection hides the card and dropping back to the
  // edited row shows it again.
  const shownEditingId = editingId !== null && selection.length === 1 && selection[0] === editingId
    ? editingId
    : null
  const renameFeature = doc !== null && renameTarget !== null
    ? featureById(doc, renameTarget.id)
    : undefined
  const passThroughPicks = dimensionTool.previewPick !== null
    ? [dimensionTool.previewPick]
    : dimensionEndDrag.ownPicks.length > 0 ? dimensionEndDrag.ownPicks : noteDrag.ownPicks
  const toolPrompt = noteTool.prompt ?? centreMarkTool.prompt ?? dimensionTool.prompt
    ?? sectionTool.prompt ?? detailTool.prompt ?? localCutTool.prompt ?? uncutPick.prompt
    ?? (placement?.kind === 'projected_pick' ? PROJECTED_VIEW_PICK_PROMPT : null)

  return (
    <CommandRegistryProvider value={commandRegistry}>
      <div className="document-viewer">
        <DrawingToolbar
          docName={docName}
          onRename={name => renameDoc(uuid, name)}
          handleSave={handleSave}
          handleClone={() => { void handleClone() }}
          undoLabel={session.history().undo.at(-1)}
          redoLabel={session.history().redo.at(-1)}
        />
        {/* Below the shell: a throw in the drawing body keeps the toolbar, the
            breadcrumb and the way out standing. */}
        <EditorErrorBoundary scope="editor" subject="drawing editor">
        <div className={`doc-container${panelsOpen ? ' panels-open' : ''}`}>
          <div className="doc-editor">
            <DrawingToolRow
              panelsOpen={panelsOpen}
              onTogglePanels={() => setPanelsOpen(v => !v)}
              onAddSheet={addSheet}
              onBaseView={() => pickPart({ kind: 'base' })}
              onProjectedView={() => { executeCommand('start_projected_view') }}
              onSectionView={() => { executeCommand('start_section_view') }}
              onDetailView={() => { executeCommand('start_detail_view') }}
              onLocalCut={() => { executeCommand('start_local_cut') }}
              onNote={() => { executeCommand('start_note') }}
              onText={() => { executeCommand('start_text') }}
              onDimension={() => { executeCommand('start_dimension') }}
              onCentreMark={() => { executeCommand('start_centre_mark') }}
              onExportSvg={() => { if (sheetId) executeCommand('export_svg', sheetId) }}
              onFit={() => canvasRef.current?.fit()}
              canProject={commandRegistry.enabled('start_projected_view') === true}
              canSection={commandRegistry.enabled('start_section_view') === true}
              canDetail={commandRegistry.enabled('start_detail_view') === true}
              canLocalCut={commandRegistry.enabled('start_local_cut') === true}
              canNote={sheetId !== null}
              canDimension={commandRegistry.enabled('start_dimension') === true}
              canCentreMark={commandRegistry.enabled('start_centre_mark') === true}
            />
            <div className="viewport-stage">
              <DrawingCanvas
                ref={canvasRef}
                groups={visibleGroups}
                paper={paper}
                hovered={anchorMode ? uncutPick.hovered : hoveredPick}
                anchorHover={anchorMode ? activeAnchorTool?.anchorHover ?? null : noteDrag.anchorHover ?? dimensionEndDrag.anchorHover}
                armedPicks={dimensionTool.armedPicks}
                passThroughPicks={passThroughPicks}
                selection={selection}
                failedViews={failedViewIds}
                pickInfo={pick => session.handle.pickInfo(pick)}
                viewAt={id => doc ? viewPlacement(doc, id) : null}
                onHover={onCanvasHover}
                grabShapes={grabShapes}
                onPick={onPick}
                onEditPick={onEditPick}
                onContextPick={onContextPick}
                toolActive={toolActive}
                onBackgroundPick={onBackgroundPick}
                onLassoSelect={onLassoSelect}
                onViewDragStart={viewDrag.onDragStart}
                onViewDragMove={viewDrag.onDragMove}
                onViewDragEnd={viewDrag.onDragEnd}
                onViewLabelDragStart={viewLabelDrag.onDragStart}
                onViewLabelDragMove={viewLabelDrag.onDragMove}
                onViewLabelDragEnd={viewLabelDrag.onDragEnd}
                onSectionLineDragStart={sectionLineDrag.onDragStart}
                onSectionLineDragMove={sectionLineDrag.onDragMove}
                onSectionLineDragEnd={sectionLineDrag.onDragEnd}
                onSectionLabelDragStart={sectionLabelDrag.onDragStart}
                onSectionLabelDragMove={sectionLabelDrag.onDragMove}
                onSectionLabelDragEnd={sectionLabelDrag.onDragEnd}
                sheetDrag={localCutBorder.sheetDrag ?? sectionLineDrag.sheetDrag}
                sectionOverlay={sectionTool.overlay ?? sectionLineDrag.overlay
                  ?? localCutTool.overlay ?? localCutBorder.overlay}
                cutBorderOverlays={localCutHints}
                onDetailCircleDragStart={detailCircleDrag.onDragStart}
                onDetailCircleDragMove={detailCircleDrag.onDragMove}
                onDetailCircleDragEnd={detailCircleDrag.onDragEnd}
                onDetailLabelDragStart={detailLabelDrag.onDragStart}
                onDetailLabelDragMove={detailLabelDrag.onDragMove}
                onDetailLabelDragEnd={detailLabelDrag.onDragEnd}
                detailOverlay={detailTool.overlay}
                detailMiddles={detailCircleDrag.middles}
                draggedViews={viewDrag.views}
                onDimensionDragStart={dimensionTool.onDragStart}
                onDimensionDragMove={dimensionTool.onDragMove}
                onDimensionDragEnd={dimensionTool.onDragEnd}
                onDimensionEndDragStart={dimensionEndDrag.onDragStart}
                onDimensionEndDragMove={dimensionEndDrag.onDragMove}
                onDimensionEndDragEnd={dimensionEndDrag.onDragEnd}
                onNoteDragStart={noteDrag.onDragStart}
                onNoteDragMove={noteDrag.onDragMove}
                onNoteDragEnd={noteDrag.onDragEnd}
                dimensionMarks={dimensionMarks.marks}
                dimensionTips={dimensionMarks.tips}
                noteTips={noteTips}
                onAnchorPick={activeAnchorTool?.onAnchorPick
                  ?? (placement?.kind === 'projected_pick' ? onProjectedPick : undefined)}
                picksViews={placement?.kind === 'projected_pick'}
                placingText={dimensionPlacing || noteTool.placing}
                snapGuide={dimensionTool.snapGuide}
                onTextMove={(at, options) => {
                  if (noteTool.placing) noteTool.onTextMove(at)
                  else dimensionTool.onTextMove(at, options)
                }}
                ghost={ghost}
                onPlace={onPlace}
                fitInsets={fitInsets}
              />
              {toolPrompt !== null && (
                <div className="drawing-tool-hint" role="status">
                  <span>{toolPrompt}</span>
                </div>
              )}
              {/* Both overlay columns are positioning-only and click-through,
                  so the gaps between the cards still pan, zoom and pick on the
                  sheet; each card opts back in through Glass.css. */}
              <div className="floating-left">
                {doc && (
                  <DrawingTree
                    doc={doc}
                    statuses={statuses}
                    selection={selection}
                    editingId={shownEditingId}
                    onSelect={(id, toggleClick) => selectTreeFeature(id, toggleClick)}
                    onSelectRange={selectRange}
                    onEdit={editFeature}
                    onOpenSourceNewTab={openEntryInNewTab}
                    onReplaceSource={replaceSource}
                    onDuplicate={duplicateFeature}
                    onRename={openRename}
                    onToggleVisible={toggleFeatureVisible}
                    onDelete={deleteFeature}
                    onReorderSheet={(id, fromIndex, slot) => {
                      dropHangingPreview()
                      closeEdit(true)
                      const target = slot > fromIndex ? slot - 1 : slot
                      const result = session.execute({ type: 'move_feature', target: `@${id}`, index: target })
                      if (!result.ok) toast.reject(result.message)
                    }}
                    onCommitEdit={() => closeEdit(true)}
                    onCancelEdit={() => closeEdit(false)}
                  />
                )}
              </div>
              <div className="floating-right">
                <div className="right-overlay-stack">
                  <DrawingEditPanel
                    doc={doc}
                    editingId={shownEditingId}
                    session={session}
                    statuses={statuses}
                    parts={parts}
                    nameOf={nameOf}
                    onPickPart={(viewId, currentDocId) => pickPart({ kind: 'rebind', viewId, currentDocId })}
                    onRename={(id, name) => setRenameTarget({ id, name })}
                    onCommit={() => closeEdit(true)}
                    onCancel={() => closeEdit(false)}
                    reject={reject}
                    uncutParts={{ picking: uncutPick.armed, onTogglePick: toggleUncutPick, nameOf: partNameOf }}
                    focus={openFocus !== null && openFocus.id === shownEditingId ? openFocus : null}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        <ExportDialog
          isOpen={exportOpen}
          defaultName={docName || 'drawing'}
          formats={['svg', 'pdf', 'dxf']}
          sheets={sheetOptions}
          {...(exportSheetId !== null ? { defaultSheetId: exportSheetId } : {})}
          onDownload={handleExportDownload}
          onCancel={() => setExportOpen(false)}
        />

        <AssemblyPartPicker
          isOpen={picker !== null}
          {...(pickerMode ? { mode: pickerMode } : {})}
          {...(replacedView?.kind === 'base_view' ? { replacedKind: replacedView.base_view.source.kind } : {})}
          selfUuid={uuid}
          session={ws as WorkspaceSession | null}
          entries={entries}
          refreshing={refreshing}
          sourceKinds={['part', 'assembly']}
          onRefresh={() => { /* the workspace revision subscription refreshes */ }}
          onClose={() => setPicker(null)}
          onPick={onPickerPick}
        />

        <RenameDialog
          isOpen={renameTarget !== null}
          title={renameFeature !== undefined ? `Rename ${featureKindName(renameFeature)}` : 'Rename'}
          currentName={renameTarget?.name ?? ''}
          onRename={handleRenameConfirm}
          onCancel={() => setRenameTarget(null)}
        />

        <MessageDialog
          isOpen={deleteTarget !== null}
          title="Delete with dependents"
          message={deleteTarget?.message ?? ''}
          variant="error"
          onClose={() => setDeleteTarget(null)}
          onConfirm={handleDeleteConfirm}
          confirmLabel="Delete"
        />

        {/* The sheet's right-click menu: the tree row's items from the same
            builder, run through the same handlers. The open menu holds the
            modal key lock and an outside press closes it, so no history move
            can run under it; the target guard is only a safety net. */}
        {sheetMenu !== null && doc !== null && featureById(doc, sheetMenu.id) !== undefined && (
          <TileMenu
            items={drawingContextMenuItems(doc, sheetMenu.id, {
              onEdit: id => { setSheetMenu(null); editFeature(id) },
              onOpenSourceNewTab: docId => { setSheetMenu(null); openEntryInNewTab(docId) },
              onReplaceSource: (viewId, docId) => { setSheetMenu(null); replaceSource(viewId, docId) },
              onDuplicate: id => { setSheetMenu(null); duplicateFeature(id) },
              onRename: (id, name) => { setSheetMenu(null); openRename(id, name) },
              onToggleVisible: (id, visible) => { setSheetMenu(null); toggleFeatureVisible(id, visible) },
              onDelete: id => { setSheetMenu(null); deleteFeature(id) },
            })}
            position={sheetMenu.position}
            onClose={() => setSheetMenu(null)}
          />
        )}
        </EditorErrorBoundary>
      </div>
    </CommandRegistryProvider>
  )
}
