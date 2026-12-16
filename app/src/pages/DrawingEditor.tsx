import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Anchor, DimKind, DrawingDoc, Side, SourceRef } from '@/types/generated/drawing'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import type { DocLoadError } from '@/persistence/docSchema'
import EditorErrorBoundary from '@/components/misc/EditorErrorBoundary'
import { FailureDialog } from '@/components/shared/FailurePanel'
import { backendBundle } from '@/adapters/backend'
import { errorMessage } from '@/utils/core/errorMessage'
import { downloadBlob } from '@/utils/core/downloadBlob'
import { useDocPersistence } from '@/hooks/useDocPersistence'
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard'
import {
  confirmDiscardUnsavedChanges,
  useUnsavedChangesStore,
} from '@/stores/unsavedChangesStore'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useToast } from '@/contexts/ToastContext'
import { subscribeWorkspaceStore, workspaceStoreRevision } from '@/workspace/storeEvents'
import { discardUnsavedEdits } from '@/recovery/discardUnsavedEdits'
import { cryptoGenerationSeed } from '@/drive/seededIds'
import { CommandRegistryProvider, useCommandRegistryWithContext, useCommandRevision } from '@/contexts/CommandRegistryContext'
import { executeCommand } from '@/hooks/commandRegistry'
import type {
  DrawingAnchorResult,
  DrawingEngineGroup,
  DrawingEngineStatus,
  DrawingPickInfo,
} from '@/drawing/engine'
import { ensureDrawingWasm } from '@/drawing/newDocument'
import { openDrawingSession, type DrawingSession } from '@/drawing/session'
import { drawingPreviewPng } from '@/drawing/preview'
import { createProjectionHost, type ProjectionHost, type ProjectionHostState, type ProjectionJob, type ProjectionProjector } from '@/drawing/projectionHost'
import { projectViewsViaWorker } from '@/kernel/worker/solverClient'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { drawingStatuses } from '@/drawing/status'
import {
  bareRef,
  centreMarkView,
  dimensionView,
  effectiveProjection,
  featureById,
  featureLabel,
  groupsForSheet,
  isView,
  noteTarget,
  noteTargetIsSheet,
  paperOf,
  resolveActiveSheet,
  sheetFeatures,
  sheetOfFeature,
  takenFrom,
  viewPlacement,
} from '@/drawing/viewModel'
import {
  clear as clearDrawingSelection,
  deleteRoots,
  lassoSelect,
  prune,
  replace,
  targetOfPick,
  toggle,
  viewMoveRoots,
  viewsMovedByRoots,
  type DrawingSelection,
  type SelectRegion,
} from '@/drawing/selection'
import {
  hasViewOnSheet,
  projectedFromForSheetSide,
  sheetSideOfOffset,
  type DrawingCommandContext,
  type DrawingPartChoice,
} from '@/session/drawingCommandSpecs'
import { useDrawingCommands } from '@/pages/DrawingKeyboardShortcuts'
import { useNoteTool } from '@/pages/hooks/useNoteTool'
import { CENTRE_MARK_REJECT, useCentreMarkTool } from '@/pages/hooks/useCentreMarkTool'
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
import { LoadingState } from '@/components/shared/LoadingState'
import '@/pages/Part.css'
import '@/pages/Drawing.css'

type Placement =
  | { kind: 'base'; source: SourceRef }
  | { kind: 'projected'; parent: string }

type PickerState =
  | { kind: 'base' }
  | { kind: 'rebind'; viewId: string; currentDocId: string }

/** One anchor the dimension tool has collected, with its sheet point. */
interface AnchorPick {
  anchor: Anchor
  view: string
  point?: [number, number]
  shape?: string
  origin?: [number, number]
}

/** Two anchors waiting for the text placement that decides the kind. */
interface ArmedDimension {
  view: string
  a: Anchor
  b?: Anchor
  aPoint?: [number, number]
  bPoint?: [number, number]
  fixedKind?: DimKind
  origin: [number, number]
}

/** What the canvas re-pick gesture repairs: one dimension slot, a note leader
 *  or a centre mark target. */
type RepickState =
  | { kind: 'dimension'; id: string; view: string; which: 'a' | 'b' }
  | { kind: 'note'; id: string; view: string }
  | { kind: 'centre_mark'; id: string; view: string }

/** One view drag's snapshot: the preview transaction, the dragged view's start
 *  centre, the selection's movable view roots and selected notes that do not
 *  ride a moving view. Captured at drag start so every preview is one delta
 *  from the same baseline, never accumulating across pointer moves. */
interface ViewDragState {
  viewId: string
  startAt: [number, number]
  roots: Array<{ id: string; at: [number, number] }>
  notes: Array<{ id: string; at: [number, number] }>
  label: string
}

/** The kind a text point names: a perpendicular drag reads linear, a diagonal
 *  drag reads aligned, the same rule the sketch dimension tool uses. */
function kindForPlacement(
  a: [number, number] | undefined,
  b: [number, number] | undefined,
  text: [number, number],
): DimKind {
  if (a === undefined || b === undefined) return 'aligned'
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const midpoint: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const ox = text[0] - midpoint[0]
  const oy = text[1] - midpoint[1]
  if (Math.abs(dx) >= Math.abs(dy)) {
    return Math.abs(oy) >= Math.abs(ox) ? 'linear_h' : 'aligned'
  }
  return Math.abs(ox) >= Math.abs(oy) ? 'linear_v' : 'aligned'
}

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
  ).then(reply => reply === null ? null : {
    projections: reply.projections,
    resolutions: reply.resolutions,
    notes: reply.notes,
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
  const [exportOpen, setExportOpen] = useState(false)
  const [exportSheetId, setExportSheetId] = useState<string | null>(null)
  const [entries, setEntries] = useState<EntryMeta[]>([])
  const [paper, setPaper] = useState<[number, number]>([420, 297])
  const [groups, setGroups] = useState<DrawingEngineGroup[]>([])
  const [engineStatuses, setEngineStatuses] = useState<DrawingEngineStatus[]>([])
  const [hostState, setHostState] = useState<ProjectionHostState>(EMPTY_HOST_STATE)
  const [selection, setSelection] = useState<DrawingSelection>([])
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [selectTextId, setSelectTextId] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ ids: string[]; message: string } | null>(null)
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const [hoveredPick, setHoveredPick] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [dimensionMode, setDimensionMode] = useState(false)
  const [dimensionPlacing, setDimensionPlacing] = useState(false)
  // The hint advances once one line anchor is collected, before the second
  // pick tells the user the one-view rule.
  const [dimensionPicked, setDimensionPicked] = useState(false)
  const [repick, setRepick] = useState<RepickState | null>(null)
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
  const viewDragRef = useRef<ViewDragState | null>(null)
  const dimensionPicksRef = useRef<AnchorPick[]>([])
  const dimensionArmedRef = useRef<ArmedDimension | null>(null)
  const dimensionTxnRef = useRef<{ txn: string; id: string; view: string; kind: DimKind } | null>(null)
  const dimensionDragRef = useRef<{
    txn: string
    id: string
    view: string
    origin: [number, number]
    grab: [number, number]
  } | null>(null)
  const noteDragRef = useRef<{ txn: string; id: string; at: [number, number] } | null>(null)
  const placementRef = useRef<Placement | null>(null)
  placementRef.current = placement
  selectionRef.current = selection

  // A rewind through the engine (undo, redo or a cancel) closes the open card:
  // its transaction no longer describes the live history, so keeping the card
  // would let the next field edit write into a stale aggregate.
  const resetEditState = useCallback(() => {
    editTxnRef.current = null
    editingIdRef.current = null
    setEditingId(null)
    setSelectTextId(null)
  }, [])

  const ws = useWorkspaceSessionStore(s => s.session)
  const workspaceRev = useSyncExternalStore(subscribeWorkspaceStore, workspaceStoreRevision)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setLoadFailure(null)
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
        const opened = openDrawingSession(data.content, { seed: cryptoGenerationSeed(), onReset: resetEditState })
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
      }
    })()
    return () => {
      cancelled = true
      setSession(previous => {
        previous?.dispose()
        return null
      })
    }
  }, [uuid, resetEditState])

  const version = useSyncExternalStore(
    useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]),
    useCallback(() => session?.version() ?? 0, [session]),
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
    const saved = await saveDoc(uuid, current, preview)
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
    void hostRef.current?.refresh()
  }, [session, version, workspaceRev, entries])

  const sheetOptions = useMemo(
    () => doc
      ? sheetFeatures(doc).map(sheet => ({ id: sheet.id, name: featureLabel(doc, sheet) }))
      : [],
    [doc],
  )

  useEffect(() => {
    if (!session || !doc) { setGroups([]); setEngineStatuses([]); return }
    setEngineStatuses(session.handle.derive())
    setGroups(session.handle.render('interactive'))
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

  // The host owns the missing-source rule; the canvas and the tree both read
  // its state rather than keeping an editor-local copy.
  const missingViewIds = useMemo(() => new Set(hostState.missing.keys()), [hostState.missing])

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
    setSelectTextId(null)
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

  const beginEdit = useCallback((id: string, options?: { selectText?: boolean }) => {
    if (!session) return
    if (doc) {
      const targetSheet = sheetOfFeature(doc, id)
      if (targetSheet !== null && targetSheet !== sheetId) setActiveSheetId(targetSheet)
    }
    if (editingIdRef.current === id) {
      if (options?.selectText) setSelectTextId(id)
      return
    }
    if (editingIdRef.current !== null) closeEdit(true)
    applySelection(replace(id))
    const started = session.openEdit()
    if (!started.ok || started.id === undefined) return
    editTxnRef.current = started.id
    editingIdRef.current = id
    setEditingId(id)
    setSelectTextId(options?.selectText ? id : null)
  }, [session, closeEdit, applySelection, doc, sheetId])

  const onSheetAdded = useCallback((id: string) => {
    setActiveSheetId(id)
    beginEdit(id)
  }, [beginEdit])

  const cancelDimension = useCallback(() => {
    const txn = dimensionTxnRef.current
    if (session && txn) session.cancelPreview(txn.txn)
    dimensionTxnRef.current = null
    dimensionArmedRef.current = null
    dimensionPicksRef.current = []
    setDimensionPicked(false)
    setDimensionPlacing(false)
    setDimensionMode(false)
    setRepick(null)
  }, [session])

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
    reject,
  })

  const startCentreMark = useCallback(() => {
    if (!session) return
    cancelDimension()
    noteTool.cancel()
    closeEdit(true)
    setPlacement(null)
    centreMarkTool.start()
  }, [session, cancelDimension, noteTool, closeEdit, centreMarkTool])

  const startDimension = useCallback(() => {
    // One entry point: any preview, anchor collection or re-pick in flight is
    // dropped first.
    cancelDimension()
    noteTool.cancel()
    centreMarkTool.cancel()
    if (!hasViewOnSheet(doc, sheetId)) {
      toast.reject('add a view to dimension')
      return
    }
    closeEdit(true)
    setPlacement(null)
    setRepick(null)
    dimensionPicksRef.current = []
    dimensionArmedRef.current = null
    setDimensionPicked(false)
    setDimensionPlacing(false)
    setDimensionMode(true)
  }, [doc, sheetId, closeEdit, cancelDimension, noteTool, centreMarkTool, toast])

  const armDimension = useCallback((armed: ArmedDimension) => {
    dimensionArmedRef.current = armed
    dimensionPicksRef.current = []
    setDimensionPicked(false)
    setDimensionMode(false)
    setDimensionPlacing(true)
  }, [])

  // The first text point opens the preview: one undo entry for the whole
  // gesture, and the kind comes from where the text was dragged.
  const ensureDimensionTxn = useCallback(
    (at: [number, number]): { txn: string; id: string; view: string; kind: DimKind } | null => {
      if (!session) return null
      const armed = dimensionArmedRef.current
      if (armed === null) return null
      const local: [number, number] = [at[0] - armed.origin[0], at[1] - armed.origin[1]]
      // The kind follows the final text point. A move that changes it replaces
      // the still-uncommitted preview: nothing was recorded, so the gesture
      // still banks one entry. The anchor points are absolute sheet points, so
      // the deciding point is too; only the stored text is view-local.
      const kind = armed.fixedKind ?? kindForPlacement(armed.aPoint, armed.bPoint, at)
      const existing = dimensionTxnRef.current
      if (existing !== null) {
        if (existing.kind === kind) return existing
        session.cancelPreview(existing.txn)
        dimensionTxnRef.current = null
      }
      const started = session.beginPreview()
      if (!started.ok || started.id === undefined) {
        toast.reject(started.ok ? 'The dimension could not be placed.' : started.message)
        return null
      }
      const added = session.preview({
        type: 'add_dimension',
        view: `@${armed.view}`,
        kind,
        a: armed.a,
        ...(armed.b !== undefined ? { b: armed.b } : {}),
        text_at: local,
      })
      if (!added.ok || added.createdIds[0] === undefined) {
        session.cancelPreview(started.id)
        toast.reject(added.ok ? 'The dimension could not be placed.' : added.message)
        dimensionArmedRef.current = null
        setDimensionPlacing(false)
        return null
      }
      const info = { txn: started.id, id: added.createdIds[0], view: armed.view, kind }
      dimensionTxnRef.current = info
      return info
    },
    [session, toast],
  )

  const onDimensionTextMove = useCallback((at: [number, number]) => {
    if (!session) return
    const info = ensureDimensionTxn(at)
    const armed = dimensionArmedRef.current
    if (!info || armed === null) return
    session.preview({
      type: 'move_dimension_text',
      target: `@${info.id}`,
      to: [at[0] - armed.origin[0], at[1] - armed.origin[1]],
    })
  }, [session, ensureDimensionTxn])

  const placeDimension = useCallback((at: [number, number]) => {
    if (!session) return
    const info = ensureDimensionTxn(at)
    if (info === null) {
      cancelDimension()
      return
    }
    const committed = session.commitPreview(info.txn, 'add dimension')
    dimensionTxnRef.current = null
    dimensionArmedRef.current = null
    setDimensionPlacing(false)
    if (!committed.ok) {
      toast.reject(committed.message)
      return
    }
    setSelection(replace(info.id))
  }, [session, ensureDimensionTxn, cancelDimension, toast])

  const handleAnchorPick = useCallback((pick: string | null, at: [number, number]) => {
    if (!session) return
    if (repick !== null) {
      if (pick === null) return
      const result = session.handle.anchorAt(pick, at[0], at[1])
      if (result === null) {
        toast.reject('That element cannot be anchored.')
        return
      }
      if (result.view !== repick.view) {
        toast.reject(repick.kind === 'note'
          ? "Re-pick an element in the note's view."
          : repick.kind === 'centre_mark'
            ? "Re-pick an element in the centre mark's view."
            : 'Re-pick an element in the dimension own view.')
        return
      }
      if (repick.kind === 'centre_mark') {
        const anchor = result.centre_mark
          ?? (result.shape === 'circle' ? { ...result.anchor, role: 'center' as const } : null)
        if (anchor === null) {
          toast.reject(CENTRE_MARK_REJECT)
          return
        }
        hostRef.current?.seedAnchors(result.view, [{
          query: anchor.ref,
          ...(anchor.instance !== undefined && { instance: anchor.instance }),
        }])
        const done = session.execute({
          type: 'reattach_anchor',
          target: `@${repick.id}`,
          anchor,
        })
        if (!done.ok) {
          toast.reject(done.message)
          return
        }
        setRepick(null)
        return
      }
      hostRef.current?.seedAnchors(result.view, [{
        query: result.anchor.ref,
        ...(result.anchor.instance !== undefined && { instance: result.anchor.instance }),
      }])
      const done = session.execute(repick.kind === 'note'
        ? {
            type: 'reattach_anchor',
            target: `@${repick.id}`,
            which: 'a',
            anchor: result.anchor,
          }
        : {
            type: 'reattach_anchor',
            target: `@${repick.id}`,
            which: repick.which,
            anchor: result.anchor,
          })
      if (!done.ok) {
        toast.reject(done.message)
        return
      }
      setRepick(null)
      return
    }
    const picks = dimensionPicksRef.current
    if (pick === null) {
      // An empty click after one line anchor finishes the pick set; a circle
      // finished on its own.
      if (picks.length === 1 && picks[0].origin !== undefined) {
        armDimension({
          view: picks[0].view,
          a: picks[0].anchor,
          aPoint: picks[0].point,
          fixedKind: 'aligned',
          origin: picks[0].origin,
        })
      } else {
        dimensionPicksRef.current = []
        setDimensionPicked(false)
        setDimensionMode(false)
      }
      return
    }
    const result: DrawingAnchorResult | null = session.handle.anchorAt(pick, at[0], at[1])
    if (result === null || result.origin === undefined) {
      toast.reject('That element cannot be dimensioned.')
      return
    }
    if (picks.length === 0) {
      hostRef.current?.seedAnchors(result.view, [{
        query: result.anchor.ref,
        ...(result.anchor.instance !== undefined && { instance: result.anchor.instance }),
      }])
      if (result.shape === 'circle') {
        armDimension({
          view: result.view,
          a: result.anchor,
          fixedKind: 'diameter',
          origin: result.origin,
        })
        return
      }
      dimensionPicksRef.current = [{
        anchor: result.anchor,
        view: result.view,
        ...(result.point !== undefined && { point: result.point }),
        ...(result.shape !== undefined && { shape: result.shape }),
        origin: result.origin,
      }]
      setDimensionPicked(true)
      return
    }
    const first = picks[0]
    if (result.view !== first.view) {
      toast.reject(`A dimension stays in one view: pick in ${labelOf(first.view)}.`)
      return
    }
    hostRef.current?.seedAnchors(result.view, [{
      query: result.anchor.ref,
      ...(result.anchor.instance !== undefined && { instance: result.anchor.instance }),
    }])
    armDimension({
      view: first.view,
      a: first.anchor,
      b: result.anchor,
      ...(first.point !== undefined && { aPoint: first.point }),
      ...(result.point !== undefined && { bPoint: result.point }),
      origin: first.origin ?? result.origin,
    })
  }, [session, repick, armDimension, toast, labelOf])

  const onDimensionDragStart = useCallback((id: string, at: [number, number]) => {
    if (!session || !doc) return
    const feature = featureById(doc, id)
    if (feature === undefined || feature.kind !== 'dimension') return
    const view = dimensionView(feature)
    const origin = session.handle.viewOrigin(view)
    if (origin === null) return
    closeEdit(true)
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      toast.reject(started.ok ? 'The dimension could not be moved.' : started.message)
      return
    }
    // Keep the grab offset: the pointer can land anywhere on the glyph, and
    // the text must not jump under it.
    const textAt = feature.dimension.text_at
    dimensionDragRef.current = {
      txn: started.id,
      id,
      view,
      origin,
      grab: [origin[0] + textAt[0] - at[0], origin[1] + textAt[1] - at[1]],
    }
    setSelection(replace(id))
  }, [session, doc, closeEdit, toast])

  const onDimensionDragMove = useCallback((at: [number, number]) => {
    if (!session) return
    const drag = dimensionDragRef.current
    if (drag === null) return
    session.preview({
      type: 'move_dimension_text',
      target: `@${drag.id}`,
      to: [at[0] + drag.grab[0] - drag.origin[0], at[1] + drag.grab[1] - drag.origin[1]],
    })
  }, [session])

  const onDimensionDragEnd = useCallback((moved: boolean) => {
    if (!session) return
    const drag = dimensionDragRef.current
    dimensionDragRef.current = null
    if (drag === null) return
    if (moved) {
      const result = session.commitPreview(drag.txn, 'move dimension text')
      if (!result.ok) toast.reject(result.message)
    } else {
      session.cancelPreview(drag.txn)
    }
  }, [session, toast])

  // A note drag moves only the note's own `at`. A view note's `at` is relative
  // to its view's annotation origin, which does not move during the gesture, so
  // the sheet delta applies unchanged in either frame.
  const onNoteDragStart = useCallback((id: string) => {
    if (!session || !doc) return
    const feature = featureById(doc, id)
    if (feature === undefined || feature.kind !== 'note') return
    closeEdit(true)
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      toast.reject(started.ok ? 'The note could not be moved.' : started.message)
      return
    }
    noteDragRef.current = { txn: started.id, id, at: [feature.note.at[0], feature.note.at[1]] }
    setSelection(replace(id))
  }, [session, doc, closeEdit, toast])

  const onNoteDragMove = useCallback((delta: [number, number]) => {
    if (!session) return
    const drag = noteDragRef.current
    if (drag === null) return
    session.preview({
      type: 'set_note_field',
      target: `@${drag.id}`,
      field: 'at',
      value: [drag.at[0] + delta[0], drag.at[1] + delta[1]],
    })
  }, [session])

  const onNoteDragEnd = useCallback((moved: boolean) => {
    if (!session) return
    const drag = noteDragRef.current
    noteDragRef.current = null
    if (drag === null) return
    if (moved) {
      const result = session.commitPreview(drag.txn, 'move note')
      if (!result.ok) toast.reject(result.message)
    } else {
      session.cancelPreview(drag.txn)
    }
  }, [session, toast])

  const dimensionMarks = useMemo(() => {
    const marks = new Map<string, 'error' | 'pending'>()
    const tips = new Map<string, string>()
    for (const row of engineStatuses) {
      if (row.kind !== 'dimension') continue
      if (row.status === 'error') marks.set(row.id, 'error')
      else if (row.status === 'pending') marks.set(row.id, 'pending')
      else continue
      tips.set(row.id, row.message ?? `${labelOf(row.id)} cannot be measured`)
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
    // An active lasso consumes Escape before the shared cancel path clears the
    // selection behind it. The canvas owns the gesture state; this runs when
    // the command listener wins the keydown race.
    if (canvasRef.current?.cancelLasso()) return
    if (centreMarkTool.cancel()) return
    if (noteTool.cancel()) return
    if (
      dimensionMode
      || dimensionArmedRef.current !== null
      || dimensionTxnRef.current !== null
      || repick !== null
    ) {
      cancelDimension()
      return
    }
    if (placementRef.current !== null) {
      setPlacement(null)
      return
    }
    setDimensionMode(false)
    setRepick(null)
    closeEdit(false)
    setSelection(clearDrawingSelection())
  }, [closeEdit, cancelDimension, dimensionMode, repick, noteTool, centreMarkTool])

  const deleteFeatures = useCallback((ids: readonly string[]) => {
    if (!session) return
    const roots = doc ? deleteRoots(doc, ids) : [...ids]
    if (roots.length === 0) return
    closeEdit(false)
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
  }, [session, closeEdit, doc, labelOf])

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
        const notes = session.handle.exportNotes()
        if (notes.length > 0) toast.warn(notes.join(' '))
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
      setExportOpen(false)
    } catch (e) {
      toast.reject(errorMessage(e, 'Failed to export the drawing'))
      setExportOpen(false)
    }
  }, [session, sheetId, toast])

  const startNote = useCallback(() => {
    if (!session || sheetId === null) return
    cancelDimension()
    centreMarkTool.cancel()
    closeEdit(true)
    setPlacement(null)
    noteTool.start()
  }, [session, sheetId, cancelDimension, centreMarkTool, closeEdit, noteTool])

  const addSheet = useCallback(() => {
    if (!session) return
    cancelDimension()
    noteTool.cancel()
    centreMarkTool.cancel()
    closeEdit(true)
    setPlacement(null)
    const result = executeCommand('add_sheet')
    if (!result.ok) toast.reject(result.message)
  }, [session, cancelDimension, noteTool, centreMarkTool, closeEdit, toast])

  const startProjectedView = useCallback(() => {
    if (selectedView === null) return
    cancelDimension()
    noteTool.cancel()
    centreMarkTool.cancel()
    closeEdit(true)
    setPlacement({ kind: 'projected', parent: selectedView })
  }, [selectedView, closeEdit, cancelDimension, noteTool, centreMarkTool])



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
    selectedView,
    sheetId,
    fromTaken: (parent, from: Side) => doc ? takenFrom(doc, parent).has(from) : false,
    onExportSvg: openExport,
    onFit: () => canvasRef.current?.fit(),
    cancelEdit: cancelEditOrPlacement,
    deleteSelected: () => { if (selection.length > 0) deleteFeatures(selection) },
    startProjectedView,
    startNote,
    startDimension,
    startCentreMark,
    onSheetAdded,
  }), [session, doc, parts, selection, selectedFeature, selectedView, sheetId, openExport, cancelEditOrPlacement, deleteFeatures, startProjectedView, startNote, startDimension, startCentreMark, onSheetAdded])

  const commandRegistry = useCommandRegistryWithContext(commandContext)
  useDrawingCommands(commandRegistry)
  useCommandRevision(commandRegistry)

  const pickPart = useCallback((mode: PickerState) => {
    // Opening any picker leaves the in-progress tool gesture: a preview must
    // never be banked by the next, unrelated mutation.
    cancelDimension()
    noteTool.cancel()
    centreMarkTool.cancel()
    setPicker(mode)
  }, [cancelDimension, noteTool, centreMarkTool])

  const onPickerPick = useCallback((docId: string) => {
    const current = picker
    setPicker(null)
    if (!current) return
    const kind = entries.find(entry => entry.id === docId)?.docKind === 'assembly' ? 'assembly' : 'part'
    if (current.kind === 'base') {
      setPlacement({ kind: 'base', source: { doc_id: docId, kind } })
      return
    }
    if (!session) return
    const result = session.execute({ type: 'set_view_field', target: `@${current.viewId}`, field: 'source', value: { doc_id: docId, kind } })
    if (!result.ok) toast.reject(result.message)
  }, [entries, picker, session, toast])

  const onPlace = useCallback((at: [number, number]) => {
    if (noteTool.placing) {
      noteTool.onPlace(at)
      return
    }
    if (dimensionArmedRef.current !== null) {
      placeDimension(at)
      return
    }
    const current = placementRef.current
    if (!current) return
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
    const parentAt = canvasRef.current?.viewCenter(current.parent) ?? viewPlacement(doc, current.parent)
    if (!parentAt) {
      toast.reject('the parent view could not be located on the sheet')
      return
    }
    const dx = at[0] - parentAt[0]
    const dy = at[1] - parentAt[1]
    const side = sheetSideOfOffset(dx, dy)
    const from = projectedFromForSheetSide(effectiveProjection(doc), side)
    const along = side === 'left' || side === 'right' ? Math.abs(dx) : Math.abs(dy)
    const result = executeCommand('add_projected_view', {
      parent: current.parent,
      from,
      offset: Math.max(20, along),
    })
    if (!result.ok) {
      toast.reject(result.message)
      return
    }
    if (result.createdIds[0]) beginEdit(result.createdIds[0])
  }, [doc, beginEdit, closeEdit, placeDimension, noteTool, toast])

  const onPick = useCallback((_pick: string, info: DrawingPickInfo | null, additive = false) => {
    const feature = targetOfPick(info)
    if (feature === null) return
    selectFeature(feature, additive)
    // A dimension or centre mark has no tree row, so its sheet pick is the way
    // into its card; an additive Ctrl/Cmd pick keeps the multi-selection.
    if (!additive && (info?.kind === 'dimension' || info?.kind === 'centre_mark')) beginEdit(feature)
  }, [selectFeature, beginEdit])

  const onBackgroundPick = useCallback(() => {
    selectFeature(null)
  }, [selectFeature])

  const onLassoSelect = useCallback((region: SelectRegion, additive: boolean) => {
    const boxes = canvasRef.current?.selectionBoxes() ?? []
    const ids = lassoSelect(boxes, region)
    if (additive) applySelection(replace([...selectionRef.current, ...ids]))
    else applySelection(replace(ids))
  }, [applySelection])

  const onViewDragStart = useCallback((viewId: string) => {
    if (!session || !doc) return
    if (editingIdRef.current !== null) closeEdit(true)
    const current = selectionRef.current.includes(viewId)
      ? selectionRef.current
      : replace(viewId)
    const roots: Array<{ id: string; at: [number, number] }> = []
    for (const id of viewMoveRoots(doc, current)) {
      const at = viewPlacement(doc, id)
      if (at !== null) roots.push({ id, at })
    }
    const movedViews = viewsMovedByRoots(doc, roots.map(root => root.id))
    const notes: Array<{ id: string; at: [number, number] }> = []
    for (const id of current) {
      const feature = featureById(doc, id)
      if (feature === undefined || feature.kind !== 'note') continue
      const attach = bareRef(noteTarget(feature))
      if (movedViews.has(attach)) continue
      notes.push({ id: feature.id, at: feature.note.at })
    }
    const startAt = canvasRef.current?.viewCenter(viewId) ?? viewPlacement(doc, viewId)
    if (startAt === null) return
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) {
      toast.reject(started.ok ? 'The view could not be moved.' : started.message)
      return
    }
    editTxnRef.current = started.id
    editingIdRef.current = null
    setEditingId(null)
    if (current !== selectionRef.current) {
      selectionRef.current = current
      setSelection(current)
    }
    viewDragRef.current = {
      viewId,
      startAt,
      roots,
      notes,
      label: roots.length + notes.length > 1 ? 'move views' : 'move view',
    }
  }, [session, doc, closeEdit, toast])

  const onViewDragMove = useCallback((to: [number, number]) => {
    const txn = editTxnRef.current
    const drag = viewDragRef.current
    if (!session || txn === null || drag === null) return
    const dx = to[0] - drag.startAt[0]
    const dy = to[1] - drag.startAt[1]
    for (const root of drag.roots) {
      session.preview({
        type: 'move_view',
        target: `@${root.id}`,
        to: [root.at[0] + dx, root.at[1] + dy],
      })
    }
    for (const note of drag.notes) {
      session.preview({
        type: 'set_note_field',
        target: `@${note.id}`,
        field: 'at',
        value: [note.at[0] + dx, note.at[1] + dy],
      })
    }
  }, [session])

  const onViewDragEnd = useCallback((moved: boolean) => {
    const txn = editTxnRef.current
    const drag = viewDragRef.current
    editTxnRef.current = null
    viewDragRef.current = null
    if (!session || txn === null) return
    if (moved) {
      const result = session.commitPreview(txn, drag?.label ?? 'move view')
      if (!result.ok) toast.reject(result.message)
    } else {
      session.cancelPreview(txn)
    }
  }, [session, toast])

  const handleDeleteConfirm = useCallback(() => {
    const target = deleteTarget
    setDeleteTarget(null)
    if (!target || !session) return
    const mutations = target.ids.map(id => ({ type: 'delete_feature', target: `@${id}`, cascade: true }))
    const result = mutations.length === 1
      ? session.execute(mutations[0])
      : session.executeGroup(mutations)
    if (!result.ok) {
      toast.reject(result.message)
      return
    }
    setSelection(previous => prune(session.doc(), previous))
  }, [deleteTarget, session, toast])

  const handleRenameConfirm = useCallback((name: string) => {
    const target = renameTarget
    setRenameTarget(null)
    if (!target || !session) return
    closeEdit(true)
    const result = session.execute({ type: 'rename_feature', target: `@${target.id}`, label: name })
    if (!result.ok) toast.reject(result.message)
  }, [renameTarget, session, closeEdit, toast])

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

  const ghost: DrawingGhost | null = placement === null ? null : {
    kind: placement.kind === 'base' ? 'base' : 'projected',
    size: [40, 25],
  }

  if (loading) return <div className="document-viewer"><LoadingState label="Loading drawing..." /></div>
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
  // The card and its row highlight show only while the edited feature is the
  // sole selection; a multi-selection hides the card and dropping back to the
  // edited row shows it again.
  const shownEditingId = editingId !== null && selection.length === 1 && selection[0] === editingId
    ? editingId
    : null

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
              onNote={() => { executeCommand('start_note') }}
              onDimension={() => { executeCommand('start_dimension') }}
              onCentreMark={() => { executeCommand('start_centre_mark') }}
              onExportSvg={() => { if (sheetId) executeCommand('export_svg', sheetId) }}
              onFit={() => canvasRef.current?.fit()}
              canProject={selectedView !== null}
              canNote={sheetId !== null}
              canDimension={commandRegistry.enabled('start_dimension') === true}
              canCentreMark={commandRegistry.enabled('start_centre_mark') === true}
            />
            <div className="viewport-stage">
              <DrawingCanvas
                ref={canvasRef}
                groups={visibleGroups}
                paper={paper}
                hovered={hoveredPick}
                selection={selection}
                editingId={shownEditingId}
                missingViews={missingViewIds}
                pickInfo={pick => session.handle.pickInfo(pick)}
                viewAt={id => doc ? viewPlacement(doc, id) : null}
                onHover={setHoveredPick}
                onPick={onPick}
                onBackgroundPick={onBackgroundPick}
                onLassoSelect={onLassoSelect}
                onViewDragStart={onViewDragStart}
                onViewDragMove={onViewDragMove}
                onViewDragEnd={onViewDragEnd}
                onDimensionDragStart={onDimensionDragStart}
                onDimensionDragMove={onDimensionDragMove}
                onDimensionDragEnd={onDimensionDragEnd}
                onNoteDragStart={onNoteDragStart}
                onNoteDragMove={onNoteDragMove}
                onNoteDragEnd={onNoteDragEnd}
                dimensionMarks={dimensionMarks.marks}
                dimensionTips={dimensionMarks.tips}
                noteTips={noteTips}
                onAnchorPick={noteTool.armed
                  ? noteTool.onAnchorPick
                  : centreMarkTool.armed
                    ? centreMarkTool.onAnchorPick
                    : dimensionMode || repick !== null
                      ? handleAnchorPick
                      : undefined}
                placingText={dimensionPlacing || noteTool.placing}
                onTextMove={(at) => {
                  if (noteTool.placing) noteTool.onTextMove(at)
                  else onDimensionTextMove(at)
                }}
                ghost={ghost}
                onPlace={onPlace}
                fitInsets={fitInsets}
                onEscape={() => {
                  if (centreMarkTool.active) {
                    centreMarkTool.cancel()
                    return
                  }
                  if (noteTool.active) {
                    noteTool.cancel()
                    return
                  }
                  if (dimensionMode || dimensionArmedRef.current !== null || dimensionTxnRef.current !== null) {
                    cancelDimension()
                    return
                  }
                  setPlacement(null)
                }}
              />
              {(noteTool.prompt !== null || centreMarkTool.prompt !== null || dimensionMode || dimensionPlacing) && (
                <div className="drawing-tool-hint" role="status">
                  {noteTool.prompt ?? centreMarkTool.prompt ?? (dimensionPlacing
                    ? 'Place the dimension text'
                    : dimensionPicked
                      ? 'Pick a second element in the same view, or click empty paper for its length'
                      : 'Pick an edge or point in a view')}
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
                    onEdit={(id) => {
                      noteTool.cancel()
                      centreMarkTool.cancel()
                      beginEdit(id)
                    }}
                    onRename={(id, name) => setRenameTarget({ id, name })}
                    onToggleVisible={(id, visible) => {
                      closeEdit(true)
                      const result = session.execute({ type: 'set_feature_visible', target: `@${id}`, visible })
                      if (!result.ok) toast.reject(result.message)
                    }}
                    onDelete={deleteFeature}
                    onReorderSheet={(id, fromIndex, slot) => {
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
                    onRepick={(id, which) => {
                      const feature = doc ? featureById(doc, id) : undefined
                      if (feature === undefined || feature.kind !== 'dimension') return
                      noteTool.cancel()
                      centreMarkTool.cancel()
                      setRepick({ kind: 'dimension', id, view: dimensionView(feature), which })
                    }}
                    onRepickNote={(id) => {
                      const feature = doc ? featureById(doc, id) : undefined
                      if (feature === undefined || feature.kind !== 'note' || noteTargetIsSheet(feature)) return
                      noteTool.cancel()
                      centreMarkTool.cancel()
                      setRepick({ kind: 'note', id, view: bareRef(noteTarget(feature)) })
                    }}
                    onRepickCentreMark={(id) => {
                      const feature = doc ? featureById(doc, id) : undefined
                      if (feature === undefined || feature.kind !== 'centre_mark') return
                      noteTool.cancel()
                      centreMarkTool.cancel()
                      setRepick({ kind: 'centre_mark', id, view: centreMarkView(feature) })
                    }}
                    selectText={selectTextId === shownEditingId}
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
          title="Rename Row"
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
        </EditorErrorBoundary>
      </div>
    </CommandRegistryProvider>
  )
}
