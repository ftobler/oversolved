import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import type { ViewportHandle } from '@/components/Viewport'
import type { PartDoc, PartFeature, PartFinish, Mutation, Sketch, LengthUnit } from '@/types/cad'
import type { ViewOptionKey, ViewOptionValue } from '@/utils/viewOptions'
import { randomId } from '@/utils/yamlMutations'
import { stripSelectionWrapper } from '@/utils/query/selectionId'
import { faceSelectionQuery } from '@/utils/query/faceSelection'
import { parseQuery } from '@/utils/query'
import { selectionSourceFeatureIds } from '@/utils/query/pickOrder'
import { findProjectedEdgeFacts } from '@/picking/partDispatchCallbacks'
import { frameFromPlaneTransform } from '@/kernel/types3d'
import { classifyPendingAdd, redundantWithoutConstraint, decideUnDrive } from '@/kernel/features/constraintProbe'
import { isDrivableConstraintKind } from '@/registry/constraintRegistry'
import { displayedDimensionValue } from '@/utils/geometry/dimensionMeasure'
import { variableRenameProblem, variableNameInput, type SolveResultsByFeature } from '@/kernel/features/variable'
import { PROJECTION_NOT_FROZEN_TITLE, projectionNotFrozenMessage } from '@/kernel/features/projectionMembers'
import { projectedSelectionTargets } from '@/utils/yamlMutations/freezeProjection'
import { executeCommand } from '@/hooks/commandRegistry'
import { resolvedKindsOfSketch } from '@/kernel/features/sketch'
import { docVisibleFeatureIds, visibleFeatureIds } from '@/utils/featureVisibility'
import { useSketchEditorStore, useSketchUiStore, setSketchCallback, clearSketchCallbacks, sketchOwnedDeleteTargets, deleteMutationFor, type PendingConstraint } from '@/stores/sketchEditorStore'
import { useSketchClipboard } from '@/hooks/useSketchClipboard'
import { useEditorState, editorState } from '@/hooks/useEditorState'
import { syncRollbackFromDoc } from '@/stores/editorState'
import { isRefusedResult } from '@/stores/sketchEditorCallbacks'
import { usePartDoc } from '@/hooks/usePartDoc'
import { useViewOptionsDocument } from '@/hooks/useViewOptionsDocument'
import { capturePreview } from '@/persistence/previewStore/capture'
import TileMenu from '@/components/dialogs/TileMenu'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import { PartDocumentPanel } from '@/components/layout/PartDocumentPanel'
import { FeatureEditPanel } from '@/components/layout/FeatureEditPanel'
import { SheetBendTablePanel } from '@/components/layout/SheetBendTablePanel'
import { SectionPanel } from '@/components/Viewport/SectionPanel'
import { SectionCornerButton } from '@/components/Viewport/SectionCornerButton'
import { SectionPartPick } from '@/components/Viewport/SectionPartPick'
import BugReportPanel from '@/components/bugReport/BugReportPanel'
import { planeSelectionFeatureId as derivePlaneSelectionFeatureId } from '@/pages/planePickSelection'
import MeasurementDisplay from '@/components/layout/MeasurementDisplay'
import { PartEditorProvider } from '@/contexts/PartEditorContext'
import { importScaleFor, lengthUnitOf } from '@/utils/lengthUnit'

import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSolverStore } from '@/stores/solverStore'
import { useDevSettingsStore } from '@/stores/devSettingsStore'
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard'
import { confirmDiscardUnsavedChanges, useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { errorMessage } from '@/utils/core/errorMessage'
import '@/pages/Part.css'

import PartToolbar from '@/pages/PartToolbar'
import PartEditorPanel from '@/pages/PartEditorPanel'
import PartDebugPanel from '@/pages/PartDebugPanel'
import PartColorPopover from '@/pages/PartColorPopover'
import PartExportImport, { type PartExportImportHandle } from '@/pages/PartExportImport'
import { usePartCommands } from '@/pages/PartKeyboardShortcuts'
import { useToastSafe } from '@/contexts/ToastContext'
import {
  dxfImportLimitError, dxfLayerOptions, dxfSelectedLayers, dxfWholeFileImports, parseDxfProfile,
  type DxfLayerOption, type DxfProfile,
} from '@/utils/dxfImport'
import { getSketchState, PART_COMMAND_SPECS, type PartCommandContext, type ShowMessagePayload } from '@/pages/commandEntries'
import { projectSelection } from '@/tools/projectSelectionCommand'
import { CommandRegistryProvider, useCommandRegistryWithContext } from '@/contexts/CommandRegistryContext'
import DocumentPicker from '@/components/dialogs/DocumentPicker'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useOpenEntryInNewTab } from '@/hooks/useOpenEntryInNewTab'
import { interpretEntry } from '@/workspace/kinds'
import { sourceRefusal, type SourceGraph } from '@/workspace/refs'
import type { EntryMeta, ReferenceEdges } from '@/workspace/types'
import { DERIVE_FEATURE_EDIT_LOCK } from '@/session/partCommandSpecs'
import { installDriveSurface } from '@/drive/driveSurface'
import { DRIVE_ENABLED } from '@/drive/gate'
import { getCommandJournal, journalSink } from '@/drive/journal'
import type { BridgeActivity, BridgeClient } from '@/drive/bridgeClient'
import type { BridgeUiState, PartBridgeConnectProps } from '@/pages/PartBridgeConnect'
import { attachAutosave, registerRecoveryEditor, useAutosaveStore } from '@/recovery/autosave'
import { discardUnsavedEdits } from '@/recovery/discardUnsavedEdits'
import type { CommandResult } from '@/utils/core/commandSpec'
import { errorResult, okResult, type SessionFailure } from '@/session/result'
import { sheetToggleTarget } from '@/utils/sheetView'
import { hasSheetMetal, sheetEditToClose, sheetMetalGate } from '@/utils/sheetMetalPart'
import { partFeatureToolGate } from '@/utils/sketchTool'
import type { SessionJournalSink } from '@/session/DocSession'
import MessageDialog from '@/components/dialogs/MessageDialog'
import DxfLayerDialog from '@/components/dialogs/DxfLayerDialog'
import { useEditFeature } from '@/pages/useEditFeature'
import { usePartToolbarMode } from '@/pages/usePartToolbarMode'
import { firstPickField, shouldSeedFirstPick } from '@/pages/firstPickField'
import measurementIcon from '@/assets/icons/measurement.svg'
import ViewOptionsButton from '@/components/Viewport/ViewOptionsButton'
import { showGroupStates, showGroupToggleMutations, type ShowGroup } from '@/components/Viewport/viewOptionsShow'

import { buildContextMenu } from './buildContextMenu'
import type { BuildContextMenuInput, BuildContextMenuCallbacks, ContextMenuSurface, NormalToTarget, RenameTarget } from './buildContextMenu'
import { resolveSelectionNormalTarget } from './selectionNormalTarget'
import { resolveVisibilityTargets } from './visibilityTargets'
import { resolveColorTargets, resolveDeleteTargets, resolveSuppressionTargets, planDeleteTargets } from './selectionTargets'
import { faceFrameFromSolve } from '@/viewport/faceFrameFromSolve'
import RenameDialog from '@/components/dialogs/RenameDialog'
import EditorErrorBoundary from '@/components/misc/EditorErrorBoundary'
import { FailureDialog } from '@/components/shared/FailurePanel'
import { suggestedCloneName } from '@/workspace/cloneName'
import { stepImportLimitError } from '@/persistence/stepImport'
import { getFileRegistry } from '@/persistence/fileRegistry'

import { normalizeHexColor } from '@/utils/core/partColors'
import { DEFAULT_LABEL_PREFIXES } from '@/utils/core/displayNames'
import { partIdOfPick } from '@/utils/query/partIdOfPick'
import { computeEffectiveVisibleParts } from '@/utils/partRender'
import { followSketchScale } from '@/components/Viewport/followSketchScale'
import { builtinPlaneTransform, planeTransformNormal } from '@/utils/geometry/partSnapProjection'
import { sketchFrame } from '@/utils/geometry/sketchFrame'
import { builtinSelectionId } from '@/components/Geometry3D/utils'
import { BUILTIN_FEATURE_DEFAULTS } from '@/hooks/usePartDoc'
import { DUPLICATES_KEPT, hasCleanupWork, planSketchCleanup } from '@/kernel/features/sketchCleanup'
import { hasDanglingContentInDoc } from '@/utils/yamlMutations/solveResult'

const BUILT_IN_IDS = new Set(BUILTIN_FEATURE_DEFAULTS.map(f => f.id))

/**
 * The next free generated name for a new expression row. Expression labels are
 * scope names, so count the variable features' own names rather than the
 * solved bodies: two expressions added before any body would otherwise both
 * start at 1 and collide.
 */
function nextExpressionLabel(features: readonly PartFeature[]): string {
  const prefix = DEFAULT_LABEL_PREFIXES.variable ?? 'expression'
  const used = new Set(
    features
      .filter(feature => feature.kind === 'variable')
      .map(feature => (feature.label ?? feature.id).trim()),
  )
  let ordinal = 1
  while (used.has(`${prefix}_${ordinal}`)) ordinal++
  return `${prefix} ${ordinal}`
}

type PartColorPopoverState = {
  // The clicked part, whose stored style seeds the popover's drafts.
  partId: string
  // Every part the Apply writes: the clicked part, or the whole resolved
  // selection when that part is in it.
  partIds: string[]
  position: [number, number]
  session: number
} | null

// The DXF import waiting on the layer chooser: the file text is read once and
// held here, so the confirm re-parses with the chosen layers rather than
// asking for the file again.
type DxfChooser = {
  featureId: string
  content: string
  fileName: string
  options: DxfLayerOption[]
  wholeFileImports: boolean
}

// A new feature belongs in the rollback bar's slot when the user parked it
// mid-stack, and at the end otherwise. The bar can never sit above the
// built-ins, so neither may an insertion. A doc with no built-ins (fixtures,
// hand-authored logs) reserves nothing.
function newFeatureInsertIndex(features: PartFeature[], rollbackPosition: number | null): number {
  const firstUserIndex = features.findIndex(f => !BUILT_IN_IDS.has(f.id))
  const floor = firstUserIndex < 0 ? features.length : firstUserIndex
  return Math.max(floor, Math.min(rollbackPosition ?? features.length, features.length))
}

// The non-builtin count before an absolute feature index: the pick_boundary a
// feature inserted there solves under.
function nonBuiltInCountBefore(features: PartFeature[], index: number): number {
  return features.slice(0, index).filter(f => !BUILT_IN_IDS.has(f.id)).length
}

// The feature kinds that can leave material behind. One of these before the
// insert point means the part has (or should have) a body, so a new extrude is
// an add; only a part with none starts its first body with `new`. Read from the
// document, not the last solve, so a pending or failed solve does not seed the
// wrong operation.
const PART_PRODUCING_KINDS: ReadonlySet<string> = new Set(['extrude', 'revolve', 'sweep', 'wrap', 'import_step'])
function hasPartProducerBefore(features: PartFeature[], index: number): boolean {
  return features.slice(0, index).some(f => !f.suppressed && PART_PRODUCING_KINDS.has(f.kind))
}

// Pin the bar just after the inserted features so the add's solve includes them
// and the downstream stack stays rolled back. At the end of the stack this is
// the end again: applySetRollback drops the key once the position reaches the
// new feature count.
function setRollbackAfterInsertions(firstInsertAt: number, count = 1) {
  editorState.getState().setRollbackPosition(firstInsertAt + count)
}

function extractFeatures(doc: PartDoc | null): PartFeature[] {
  return doc?.features ?? []
}

// The one-line success toast: what landed, what was left out, and whether the
// numbers were converted. The skipped, layer and unit facts are the import's
// contract (utils/dxfImport.ts), so the user learns them at the moment of
// import. A filtered import names the layers it read and counts what stayed
// behind; an unfiltered one says neither, because it took everything.
function dxfImportMessage(profile: DxfProfile, fileName: string, grouped = true): string {
  const count = profile.entities.length
  const picked = profile.pickedLayers
  const source = picked === undefined
    ? `from ${fileName}`
    : `from layers ${picked.join(', ')} in ${fileName}`
  const parts = [`Imported ${count} ${count === 1 ? 'entity' : 'entities'} ${source}`]
  if (grouped) parts.push('as one group; delete the Group constraint to edit freely')
  const skipped = Object.entries(profile.skipped)
  if (skipped.length > 0) {
    parts.push(`skipped ${skipped.map(([kind, n]) => `${n} ${kind}`).join(', ')}`)
  }
  if (picked !== undefined) {
    // Folded like the parser's match: `Part` and `BODY` are one layer.
    const chosen = new Set(picked.map(name => name.toLowerCase()))
    const leftOut = Object.entries(profile.fileLayers)
      .filter(([layer]) => !chosen.has(layer.toLowerCase()))
      .reduce((sum, [, n]) => sum + n, 0)
    if (leftOut > 0) {
      parts.push(`${leftOut} ${leftOut === 1 ? 'entity' : 'entities'} on other layers left out`)
    }
  }
  if (profile.unit.code === 0) parts.push('unitless DXF read in document units')
  else if (profile.scale !== 1) parts.push(`converted from ${profile.unit.name} to the document unit`)
  return parts.join('; ')
}

export default function Part() {
  // The workspace route spells the entry `:entryId`; the older `/documents/:uuid`
  // route the Part suites still mount keeps `uuid`. Both name the same thing, so
  // one local id keeps every existing call site reading the resolved entry.
  const params = useParams<{ entryId?: string; uuid?: string; workspaceId?: string }>()
  const uuid = params.entryId ?? params.uuid
  const workspaceId = params.workspaceId
  const navigate = useNavigate()
  const workspaceSession = useWorkspaceSessionStore(s => s.session)
  const [derivePicker, setDerivePicker] = useState<{ mode: 'insert' } | { mode: 'relink'; featureId: string } | null>(null)
  const [deriveEntries, setDeriveEntries] = useState<EntryMeta[] | null>(null)
  const [deriveReferences, setDeriveReferences] = useState<ReferenceEdges>({})
  const [deriveEntriesRefreshing, setDeriveEntriesRefreshing] = useState(false)
  const [deriveEntriesError, setDeriveEntriesError] = useState<string | null>(null)
  const deriveListReq = useRef(0)
  const deriveGraph = useMemo<SourceGraph>(() => {
    const byId = new Map((deriveEntries ?? []).map(entry => [entry.id, entry]))
    return {
      references: deriveReferences,
      kindOf: (id) => {
        const entry = byId.get(id)
        if (entry === undefined) return null
        const interpreted = interpretEntry({ kind: entry.kind, name: entry.name, docKind: entry.docKind })
        return interpreted.ok ? interpreted.docKind : (entry.docKind ?? null)
      },
      nameOf: id => byId.get(id)?.name,
    }
  }, [deriveEntries, deriveReferences])
  const deriveGraphRef = useRef(deriveGraph)
  deriveGraphRef.current = deriveGraph
  const refreshDeriveEntries = useCallback(async () => {
    const req = ++deriveListReq.current
    if (workspaceSession === null) {
      setDeriveEntries(null)
      setDeriveReferences({})
      setDeriveEntriesError(null)
      setDeriveEntriesRefreshing(false)
      return
    }
    setDeriveEntriesRefreshing(true)
    try {
      const [list, edges] = await Promise.all([
        workspaceSession.listEntries(),
        typeof workspaceSession.referenceEdges === 'function'
          ? workspaceSession.referenceEdges()
          : Promise.resolve({} as ReferenceEdges),
      ])
      if (req !== deriveListReq.current) return
      setDeriveEntries(list)
      setDeriveReferences(edges)
      setDeriveEntriesError(null)
    } catch (e) {
      if (req !== deriveListReq.current) return
      setDeriveEntriesError(errorMessage(e, 'Failed to list workspace documents'))
    } finally {
      if (req === deriveListReq.current) setDeriveEntriesRefreshing(false)
    }
  }, [workspaceSession])
  useEffect(() => { void refreshDeriveEntries() }, [refreshDeriveEntries])
  useEffect(() => () => { deriveListReq.current++ }, [])
  const handleDerivePickerRefresh = useCallback(() => { void refreshDeriveEntries() }, [refreshDeriveEntries])
  const deriveMutationRefusal = useCallback((mutation: Mutation, _doc: PartDoc | null): string | null => {
    if (mutation.type !== 'add_derive_part' && mutation.type !== 'set_derive_source') return null
    const refusal = sourceRefusal('derive', uuid ?? '', mutation.source, deriveGraphRef.current)
    return refusal ?? null
  }, [uuid])
  const openEntryInNewTab = useOpenEntryInNewTab(workspaceId ?? uuid ?? '')
  const toast = useToastSafe()
  // A refused mutation is the user's next instruction, not a crash: the same
  // toast the editor uses for a refused pick.
  const notifyRefusal = useCallback((message: string) => toast.reject(message), [toast])
  const notifyProjectionsRemoved = useCallback((notice: string) => toast.info(notice), [toast])
  // End sheet metal and Toggle flat view are offered only while a tracked
  // sheet exists to act on: on a part without one End could never solve and
  // Toggle has no target. The command carries the same predicate for
  // non-toolbar callers.
  const hasTrackedSheet = usePartEditorStore(s => Object.keys(s.sheets).length > 0)
  // rollbackPosition is owned by the L2 editor-state store (single source of
  // truth). Read here for memos / props; mutate via its setters.
  const rollbackPosition = useEditorState(s => s.rollbackPosition)
  const rollbackInitialized = useRef(false)
  const viewportRef = useRef<ViewportHandle>(null)
  const exportImportRef = useRef<PartExportImportHandle>(null)
  const handleFirstSolve = useCallback(() => {
    if (!uuid) {
      viewportRef.current?.autoZoomToFit()
      return
    }
    // Re-arm auto-fit for this freshly loaded document, then thumbnail the
    // solved scene on the fit's own settled signal. Saving was the only writer
    // of a preview, so a document opened and never saved had none and its row
    // painted a placeholder; the first solve is the earliest moment there is
    // geometry to photograph. The live fit is still the settled one, but the
    // capture re-frames home at the thumbnail margin and restores the camera.
    // Capturing on a fixed tick instead of the settled fit photographed
    // whatever camera happened to be live, often the default one, and an empty
    // frame then replaced a good thumbnail. Best-effort and fire-and-forget:
    // the key is the save path's, and a failed capture never reaches the
    // editor. A null Viewport is an intentional no-op.
    viewportRef.current?.autoZoomToFit(false, () => {
      void capturePreview(viewportRef.current?.capturePreviewThumbnail, workspaceId, uuid)
    })
  }, [uuid, workspaceId])
  const [contextMenu, setContextMenu] = useState<{ position: [number, number]; items: ContextMenuItem[] } | null>(null)
  const [bridgeMount, setBridgeMount] = useState<{
    Component: ComponentType<PartBridgeConnectProps>
    connect: (connectionString: string) => Promise<void>
    disconnect: () => void
  } | null>(null)
  const [bridgeState, setBridgeState] = useState<BridgeUiState>({
    status: 'disconnected',
    tabId: null,
    docId: null,
    error: null,
    activities: [],
    running: false,
    activeCalls: 0,
  })
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null)
  // Non-null while the clone prompt is open; holds the name it was seeded with.
  const [cloneName, setCloneName] = useState<string | null>(null)
  const [partColorPopover, setPartColorPopoverState] = useState<PartColorPopoverState>(null)
  // Mirrors the popover state for the handlers that may be called from a stale
  // closure. The context menu keeps its items in state, so an item built one
  // render ago still holds that render's callbacks; a guard reading the
  // captured `partColorPopover` would see a popover that has since opened as
  // still closed and skip resolving its preview.
  const partColorPopoverRef = useRef<PartColorPopoverState>(null)
  const setPartColorPopover = useCallback((next: PartColorPopoverState) => {
    partColorPopoverRef.current = next
    setPartColorPopoverState(next)
  }, [])
  const colorPopoverSession = useRef(0)

  const [debugOpen, setDebugOpen] = useState(false)
  const [messageDialog, setMessageDialog] = useState<ShowMessagePayload | null>(null)
  const showMessage = useCallback((payload: ShowMessagePayload) => setMessageDialog(payload), [])
  // The pending DXF import the layer chooser is deciding for. Null means no
  // chooser is open; the file content waits here rather than in the dialog so
  // the dialog stays a pure view of the offered layers.
  const [dxfChooser, setDxfChooser] = useState<DxfChooser | null>(null)

  const activePickField = useSketchEditorStore(s => s.activePickField)
  const setActivePickField = useSketchEditorStore(s => s.setActivePickField)
  const selection = useSketchEditorStore(s => s.normalSelection)
  const toggleNormalSelection = useSketchEditorStore(s => s.toggleNormalSelection)

  // The journal sink the session records through. Always on, not gated with the
  // drive surface: the recovery autosave borrows this replayable tail, so the
  // seam must record in production too. The session seam (not the command
  // registry) is what makes drawing and gestures journaled; the session's docId
  // check is the hard lock against a journal spanning two documents.
  const driveJournal = useMemo<SessionJournalSink>(() => journalSink(getCommandJournal()), [])
  // A switch loads a new document into this editor (WorkspacePage keys Part per
  // entry), so the previous document's replayable suffix must go with it: the
  // next entry's baseline is the document just opened.
  useEffect(() => {
    getCommandJournal().reset(uuid ?? null)
  }, [uuid])

  const {
    doc,
    session,
    docRef,
    loading,
    error,
    setError,
    loadFailure,
    setLoadFailure,
    solveResults,
    sketchFrames,
    solving,
    solveError,
    requestSolve,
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
    docName,
    bodies,
    pickStateReady,
    measureGeneration,
    measureSet,
    startPreviewMode,
    commitPreview,
    cancelPreview,
    startEditSession,
    commitEditSession,
    cancelEditSession,
    registerUndoTeardown,
    registerInSessionUndo,
  } = usePartDoc(uuid, {
    onFirstSolve: handleFirstSolve,
    workspace: workspaceId,
    journal: driveJournal,
    // A refused mutation (a projection source that cannot resolve, a reorder
    // that would invert the order) is the user's next instruction, not a crash.
    onRefusal: notifyRefusal,
    onProjectionsRemoved: notifyProjectionsRemoved,
    precheckMutation: deriveMutationRefusal,
  })

  // Ctrl+C / Ctrl+V ride the native clipboard events; the registry never
  // dispatches them. One paste is one mutation, so undo and the journal see a
  // single entry.
  useSketchClipboard({ doc, solveResults, onMutation: handleMutation, reject: toast.reject, info: toast.info })

  // The autosave shadow copy of this document's unsaved edits. It reads the
  // session directly (never React state), so the crash flush and the error
  // boundary always see the live doc, and it borrows the command journal's
  // replayable tail rather than recording one of its own.
  const docNameLive = useRef(docName)
  useEffect(() => { docNameLive.current = docName }, [docName])
  useEffect(() => {
    if (!uuid) return
    const handle = attachAutosave({
      session,
      docId: uuid,
      workspace: workspaceId ?? null,
      getRepro: () => getCommandJournal().repro(),
      getName: () => docNameLive.current,
    })
    registerRecoveryEditor(handle)
    useUnsavedChangesStore.getState().setDiscardHandler(() =>
      discardUnsavedEdits({ workspace: workspaceId ?? null, docId: uuid, autosave: handle }),
    )
    return () => {
      registerRecoveryEditor(null)
      useUnsavedChangesStore.getState().setDiscardHandler(null)
      handle.dispose()
    }
  }, [session, uuid, workspaceId])
  const autosaveStatus = useAutosaveStore(s => s.status)
  const autosaveError = useAutosaveStore(s => s.error)

  // The three failures the old top banner carried. A load refusal with a
  // structured report is the document-scope FailurePanel's job (it keeps the
  // raw text), so it is not repeated here. A store-level save or rename failure
  // is sticky (it must not vanish after the toast life and is not a rejected
  // action); a solve failure is an error toast that the next solve withdraws;
  // an autosave failure is sticky until dismissed. The document keeps its own
  // per-feature marks either way.
  const loadFailureRef = useRef(loadFailure)
  loadFailureRef.current = loadFailure
  const shownError = useRef<string | null>(null)
  useEffect(() => {
    // A load that never produced a document is the document-scope fatal below,
    // not a sticky toast. A save or rename failure while a document is open
    // keeps the toast, because that failure has no place in the document.
    if (error !== null && loadFailureRef.current === null && doc !== null) {
      shownError.current = error
      toast.reject(error, { persist: true })
      return
    }
    // The error cleared (a save succeeded, or a retry started): withdraw the
    // sticky message rather than leave it claiming the failure still stands.
    if (shownError.current !== null) {
      toast.dismiss(shownError.current)
      shownError.current = null
    }
  }, [error, doc, toast])
  const shownSolveError = useRef<string | null>(null)
  useEffect(() => {
    if (solveError !== null) {
      const message = `Solver error: ${solveError}`
      shownSolveError.current = message
      toast.reject(message)
      return
    }
    if (shownSolveError.current !== null) {
      toast.dismiss(shownSolveError.current)
      shownSolveError.current = null
    }
  }, [solveError, toast])
  useEffect(() => {
    if (autosaveStatus === 'error' && autosaveError !== null) {
      toast.reject(`Autosave failed: ${autosaveError}`, { persist: true })
    }
  }, [autosaveStatus, autosaveError, toast])

  const features = useMemo(() => extractFeatures(doc), [doc])
  // The rename dialog's subject decides whether the variable name rule runs and
  // which title the gesture reads; a body has its own label rules.
  const renameFeatureId = renameTarget?.kind === 'feature' ? renameTarget.id : null
  const renameIsVariable = renameFeatureId !== null
    && features.some(f => f.id === renameFeatureId && f.kind === 'variable')
  const planeSelectionFeatureId = derivePlaneSelectionFeatureId(activePickField, features)
  const partStyle = useMemo(() => doc?.part_style ?? {}, [doc])
  const { partLabels, partColors } = useMemo(() => {
    const labels: Record<string, string> = {}
    const colors: Record<string, string> = {}
    for (const [bodyId, style] of Object.entries(partStyle)) {
      if (style.name?.trim()) labels[bodyId] = style.name.trim()
      const normalized = normalizeHexColor(style.color)
      if (normalized) colors[bodyId] = normalized
    }
    return { partLabels: labels, partColors: colors }
  }, [partStyle])


  useEffect(() => {
    if (doc && !rollbackInitialized.current) {
      rollbackInitialized.current = true
      // Reopen the document where the user parked the bar. A saved position past
      // the end (doc hand-edited, features removed) falls back to the end.
      syncRollbackFromDoc(doc)
    }
  }, [doc])

  useEffect(() => {
    // A parked rollback beyond the current feature list is stale (features were
    // deleted or the doc was swapped), so it falls back to the end. Guarded on
    // `doc`: on a keyed remount the first render has features=[] because the new
    // document has not loaded yet, and without the guard the closure's rollback
    // from the PREVIOUS document would clamp it to 0 here, silently skipping the
    // new document's first solve (reSolve then reads rollback 0 and solves
    // nothing).
    if (doc && rollbackPosition !== null && rollbackPosition > features.length) {
      editorState.getState().setRollbackPosition(features.length)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- effect must run only when the feature count changes, not on every features identity
  }, [features.length])

  const handleRebuild = useCallback(() => {
    requestSolve()
    setContextMenu(null)
  }, [requestSolve])

  // Whether the cleanup has work in the sketch that is open. The sketch board
  // asks about its own sketch, so a flag on another one cannot light this item.
  // Asked on every menu, so it never solves; the click does.
  const hasDanglingContent = useCallback((sketchId: string) => {
    const doc = docRef.current
    return doc !== null && hasCleanupWork(doc, sketchId, solveResults)
  }, [docRef, solveResults])

  // The one write-back that is undoable by construction: it is a plain
  // handleMutation, so undo restores the removed constraints and the re-solve
  // does not re-delete them (the generic solve path is pure). Scoped to the open
  // sketch: its per-feature plan is the mutation shape the handler already
  // takes. Without anything to remove there is no mutation and no undo entry.
  const handleRemoveDanglingContent = useCallback((sketchId: string) => {
    const doc = docRef.current
    if (!doc || !solveResults[sketchId]) return
    const { plan, keptDuplicates } = planSketchCleanup(doc, sketchId, solveResults)
    const perFeature = { [sketchId]: plan }
    if (hasDanglingContentInDoc(doc, perFeature)) {
      handleMutation({ type: 'remove_dangling_content', features: perFeature })
    } else if (keptDuplicates) {
      toast.info(DUPLICATES_KEPT[keptDuplicates])
    }
    setContextMenu(null)
  }, [docRef, solveResults, handleMutation, toast])

  const [isRebuilding, setIsRebuilding] = useState(false)

  const handleClearCacheAndRebuild = useCallback(async () => {
    if (!uuid || !docRef.current) return
    setIsRebuilding(true)
    try {
      // Re-solve always flushes the incremental cache (bypassCache) so every
      // feature rebuilds from scratch, with no stale handles from prior solves.
      // Validation (a second, full, cache-less rebuild to diff incremental-vs-full
      // for the badge) doubles the solve, so it is opt-in via the dev-settings flag.
      const validate = useDevSettingsStore.getState().validateOnRebuild
      await requestSolve({ bypassCache: true, validate })
    } catch (e) {
      console.error('Rebuild failed:', e)
    } finally {
      setIsRebuilding(false)
    }
  }, [uuid, requestSolve, docRef])

  const pendingSketchOnFaceId = useRef<string | null>(null)
  const pendingEditSketchId = useRef<string | null>(null)
  const clearPlaneSelection = useCallback(() => {
    setActivePickField(null)
    pendingSketchOnFaceId.current = null
  }, [setActivePickField])

  const {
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
  } = useEditFeature({
    features,
    builtInIds: BUILT_IN_IDS,
    startEditSession,
    commitEditSession,
    cancelEditSession,
    docRef,
    requestSolve,
    clearPlaneSelection,
  })

  // The shown tab follows the open edit and the document's Convert; a manually
  // chosen tab is a peek the hook drops on its own. The thumb is pink while the
  // shown tab is the evaluated one, neutral only during a peek.
  const { mode, isAutomatic, chooseMode } = usePartToolbarMode(editingFeatureId, features)

  // The authored sheet-metal identity gate. The Sheet tab's tools that need a
  // sheet-metal body are disabled with this verdict and their commands report
  // it, so the toolbar, a key binding and the MCP command list agree.
  const sheetGate = useMemo(() => sheetMetalGate(features), [features])

  // A sheet feature edit cannot outlive the Convert: suppressing it, deleting
  // it or undoing it makes the open tool meaningless on the next build. Cancel
  // the edit (its pre-add snapshot is exactly the work that no longer applies)
  // rather than leave an editor open on a part that is no longer sheet metal.
  const sheetEditToCancel = sheetEditToClose(editingFeatureId, features)
  useEffect(() => {
    if (sheetEditToCancel !== null) cancelEditFeature()
  }, [sheetEditToCancel, cancelEditFeature])

  // The page-owned chrome every history move invalidates. The UI store's reset
  // closes the value dialog, and the popover goes because an undo or redo
  // already committed a changed preview as its own entry (usePartDoc's
  // commitOpenWorkBeforeHistory); a popover left open would only be able to
  // commit or revert against a world that no longer exists.
  const resetSketchChrome = useCallback(() => {
    useSketchUiStore.getState().resetTransientState()
    setContextMenu(null)
    setPartColorPopover(null)
  }, [setPartColorPopover])

  // `clearPlacementState` stays explicit ahead of the store resets: unlike the
  // plain wipe it drops the placement bookkeeping (the pending projection ids
  // and the constraint the open editor named), and an undone doc has no place
  // for them anyway -- the session already resolved the gesture the move
  // replaced.
  //
  // The transient half of a move that stays inside the open sketch: the chrome
  // above plus the sketch editor's own sweep. The store keeps the open feature,
  // its armed tool and an armed pick field, because the user is still drawing
  // in the same sketch. A mid-drag undo leaves DragPlane mounted here (the
  // sketch does not unmount); its window pointerup reads the store live and
  // finds the drag the sweep nulled, so the stale gesture cannot commit.
  const resetInSessionEditorState = useCallback(() => {
    useSketchEditorStore.getState().clearPlacementState()
    useSketchEditorStore.getState().resetSessionTransients()
    resetSketchChrome()
  }, [resetSketchChrome])

  // Undo/redo hand the app a document no open session knows anything about, so
  // every piece of transient editor state is dropped before the doc swaps. This
  // is composed here rather than in usePartDoc because half of it (forced
  // visibility, the color popover) only exists on this page. The toolbar needs
  // no help: clearing the edit below is what derives its tab.
  const tearDownEditorState = useCallback(() => {
    resetEditState()
    // Unconditional on purpose, even for an undo that could not have invalidated
    // anything. Deciding per entry would mean re-resolving every selected query
    // against the restored doc on every undo, and a selection that survives one
    // undo but silently dies on the next is worse than one that always clears.
    //
    // Delegated to the store's canonical wipe instead of hand-listing actions
    // here, so this list cannot drift from resetTransientState the way
    // applyUndoRedo's hand-listed reset once did. It covers selection (with the
    // pick field's 'pick' mode entry), dialogs, context menu, drag/pointer
    // state, projection bookkeeping AND the hover residue none of the
    // individual actions touched -- without which a stale hoveredFaceNormal
    // could still feed buildContextMenu's "Normal to" item after its face is
    // gone. The drag half is load-bearing on its own: because the wipe also
    // nulls activeFeatureId, the later setActiveFeatureId(null) effect no
    // longer transitions and this is the only place drag state gets cleared
    // on this path. A mid-drag undo exits the edit that owns the gesture,
    // unmounting DragPlane/FeatureHandles and dropping their window pointerup
    // listener -- so without the wipe the residue either commits onto the
    // restored doc's stale ids or gets stuck non-null forever. Mirrors the
    // assembly editor's identical mid-drag-undo guard.
    useSketchEditorStore.getState().clearPlacementState()
    useSketchEditorStore.getState().resetTransientState()
    resetSketchChrome()
  }, [resetEditState, resetSketchChrome])

  useEffect(() => {
    registerUndoTeardown(tearDownEditorState)
    registerInSessionUndo(resetInSessionEditorState)
    return () => {
      registerUndoTeardown(null)
      registerInSessionUndo(null)
    }
  }, [registerUndoTeardown, registerInSessionUndo, tearDownEditorState, resetInSessionEditorState])

  // The whole rule (consumed sketches hidden, the open editor's own geometry
  // forced back on screen, and the planes drawn while a plane field is armed)
  // lives in visibleFeatureIds so it is tested without the page or the viewport.
  const visibleFeaturesWithEdit = useMemo(
    () => visibleFeatureIds(features, {
      editingFeatureId,
      forcedVisible: editForcedVisible,
      planePickArmed: planeSelectionFeatureId !== null,
    }),
    [features, editForcedVisible, editingFeatureId, planeSelectionFeatureId]
  )

  const effectiveVisibleParts = useMemo(
    () => computeEffectiveVisibleParts(bodies, partStyle),
    [bodies, partStyle],
  )

  const activeSketchFeatureId = useMemo(() => {
    if (!editingFeatureId) return undefined
    const feature = features.find(f => f.id === editingFeatureId)
    if (!feature || feature.kind !== 'sketch') return undefined
    const limit = rollbackPosition ?? features.length
    const sketches = features.slice(0, limit).filter(f => f.kind === 'sketch' && visibleFeaturesWithEdit.has(f.id))
    return sketches.some(f => f.id === editingFeatureId) ? editingFeatureId : undefined
  }, [features, rollbackPosition, visibleFeaturesWithEdit, editingFeatureId])

  // Ghost preview waits for the solve that carries the pick bodies: until it
  // lands there is no "before" state to draw the ghosts from, and the overlay
  // would flash the whole model as new (pink) geometry.
  const ghostMode = useMemo(() => {
    if (!editingFeatureId || !pickStateReady) return false
    const feature = features.find(f => f.id === editingFeatureId)
    return !!feature && feature.kind !== 'sketch' && feature.kind !== 'plane'
  }, [features, editingFeatureId, pickStateReady])

  // The measurement fallback sketch: during sketch edit it is the active solve.
  // Outside edit the readout looks each entity up by the feature id its
  // selection id names and reads that feature's solve result, so no flattened
  // map is built here: seeded entity ids (`c1`, `r1`, ...) collide between
  // sketches, and the flattened map let a pick measure another sketch's entity.
  const measurementSketch = useMemo(() => {
    if (activeSketchFeatureId && solveResults?.[activeSketchFeatureId]?.solved) {
      return solveResults[activeSketchFeatureId].solved
    }
    return {}
  }, [activeSketchFeatureId, solveResults])

  const otherSketches = useMemo(() => {
    const result: Record<string, Sketch> = {}
    for (const feature of features) {
      if (feature.kind !== 'sketch') continue
      if (!visibleFeaturesWithEdit.has(feature.id)) continue
      if (feature.id === activeSketchFeatureId) continue
      const solveResult = solveResults?.[feature.id]
      if (solveResult?.solved) {
        result[feature.id] = solveResult.solved
      }
    }
    return result
  }, [features, visibleFeaturesWithEdit, activeSketchFeatureId, solveResults])

  // The page publishes the doc-derived view data it computes; the session and
  // solver publish their own facts (usePartDoc/useSolver). Each field has one
  // writer, and the removed mirror hook copied none of them from a snapshot.
  useEffect(() => {
    usePartEditorStore.getState().publishDerived({
      visibleFeatures: visibleFeaturesWithEdit,
      visibleParts: effectiveVisibleParts,
      partLabels,
      otherSketches,
      isRebuilding,
    })
  }, [visibleFeaturesWithEdit, effectiveVisibleParts, partLabels, otherSketches, isRebuilding])

  // The editor-derived viewport fields go to L2: ghost mode is an edit-session
  // read, the colors/styles are the live doc's part_style projection and the
  // active sketch id is the viewport's sketch-edit read. This effect is the
  // single writer of activeSketchFeatureId: entering a sketch edit only moves
  // editingFeatureId/rollback/forced visibility, and the memo above turns that
  // into the id on the next commit (verified by the sketch-edit suites).
  useEffect(() => {
    editorState.getState().setViewportDerived({ ghostMode, partColors, partStyle })
    editorState.getState().setActiveSketchFeatureId(activeSketchFeatureId ?? null)
  }, [ghostMode, partColors, partStyle, activeSketchFeatureId])

  const handleExitSketch = useCallback(() => {
    exitEditSketch()
    setContextMenu(null)
  }, [exitEditSketch])

  const handleDeleteFeature = useCallback((featureId: string) => {
    if (BUILT_IN_IDS.has(featureId)) return
    handleMutation({ type: 'delete_feature', featureId })
    useSketchEditorStore.getState().clearNormalSelection()
    setContextMenu(null)
  }, [handleMutation])

  const handleDeleteSelectedFeatures = useCallback((targets?: Iterable<string>) => {
    const store = useSketchEditorStore.getState()
    // The Delete key and the row menu share this one function. The key has no
    // target set of its own, so the live selection is the default; the menu
    // passes the set it resolved, which is the clicked row alone unless that row
    // is part of the selection.
    const sel = new Set(targets ?? store.normalSelection)
    // One classifier for the menu's count and this press: the label can never
    // name a different set from the one removed.
    const plan = planDeleteTargets([...sel], features, bodies)
    // An edit pins the bar just after the edited feature; moving it here would
    // break that invariant, so a delete during an edit keeps the old append
    // behaviour and leaves the bar alone.
    const insertAtBar = editorState.getState().editingFeatureId === null
    const insertBase = newFeatureInsertIndex(features, editorState.getState().rollbackPosition)
    const insertion = (offset: number) => insertAtBar ? { insertAt: insertBase + offset } : {}
    // One Delete action on N targets is one undo step, not N: commitMutationGroup
    // applies every handler to one doc clone and solves once at the end. When no
    // edit pins the bar, the add_delete_* features carry increasing insertAt
    // slots so they land as one contiguous block, in the order listed, at it.
    // A whole-part pick becomes a real delete_body (never a delete_feature aimed
    // at a part id), and every face pick folds into ONE add_delete_face for the
    // whole press: delete_face heals all of them in one feature, the same
    // pattern add_delete_body follows; edges and vertices are not faces and are
    // skipped.
    const threeD: Mutation[] = [
      ...plan.partIds.map((partId, index) => ({
        type: 'add_delete_body' as const,
        featureId: randomId(18),
        bodies: [`@${partId}`],
        label: 'Delete Part',
        ...insertion(index),
      })),
      ...(plan.faceQueries.length > 0
        ? [{
          type: 'add_delete_face' as const,
          featureId: randomId(18),
          faces: plan.faceQueries,
          label: 'Delete Face',
          ...insertion(plan.partIds.length),
        }]
        : []),
      ...plan.featureIds.map(featureId => ({ type: 'delete_feature' as const, featureId })),
    ]

    if (threeD.length === 0) {
      // No 3D work: the sketch half keeps the store's own deleteSelected, which
      // dispatches the delete via onMutation and wipes the selection (a sketch-
      // only press unchanged). A menu target set has nothing removable in it
      // then (its item is greyed for that state), and the store's own selection
      // may be a different set, so it is not a stand-in.
      if (targets === undefined) store.deleteSelected()
      return
    }

    // A mixed selection (sketch entity + a 3D target) is ONE press, ONE entry.
    // Fold the sketch delete the store would make into the same group so a
    // single undo reverts both halves; the store's own dispatch is bypassed
    // here because it would push a separate entry first and then wipe the
    // selection the 3D pass needs, which is what used to strand the 3D half.
    // A 3D-only selection keeps its group exactly as before (no sketch half).
    const sketchDelete = sketchOwnedDeleteTargets(sel, store.activeFeatureId)
    const frozen = sketchDelete.length > 0
      ? deleteMutationFor(store.activeFeatureId, sketchDelete)
      : null
    const mutations: Mutation[] = frozen !== null ? [frozen.mutation, ...threeD] : threeD
    if (frozen?.frozenNothing !== undefined) {
      showMessage({
        title: PROJECTION_NOT_FROZEN_TITLE,
        message: projectionNotFrozenMessage(frozen.frozenNothing),
        variant: 'info',
      })
    }
    // A Delete while rolled back inserts its delete features at the bar and
    // solves them in the same press. Deleting a feature above the bar shifts
    // the inserted block (and the bar) down with the list.
    const addCount = plan.partIds.length + (plan.faceQueries.length > 0 ? 1 : 0)
    if (insertAtBar && addCount > 0) {
      const deletedBeforeBar = plan.featureIds.filter(featureId => {
        const idx = features.findIndex(f => f.id === featureId)
        return idx >= 0 && idx < insertBase
      }).length
      setRollbackAfterInsertions(insertBase - deletedBeforeBar, addCount)
    }
    commitMutationGroup(mutations)
    // The shared post-delete wipe, not a bare clearNormalSelection: a mixed
    // Delete must leave the same post-condition the sketch-only branch's
    // deleteSelected leaves, hovered-constraint residue included.
    useSketchEditorStore.getState().clearSelectionAfterDelete()
  }, [commitMutationGroup, bodies, features, showMessage])

  // The page's read of the part-edit gate. The toolbar is disabled and the
  // command table refuses, but a direct page entry (the parts row's Delete, the
  // tree's new sketch on a plane, a STEP import whose picker outlived the
  // header gate) reaches the same verdict here, so no path can take the
  // document off the open sketch. The refusal is a toast for those entries; a
  // command caller reads the same verdict as its Result.
  const partEditRefusal = useCallback((): SessionFailure | null => {
    const verdict = partFeatureToolGate(editorState.getState().activeFeatureId)
    if (verdict === true) return null
    toast.reject(verdict)
    return errorResult('refused', verdict)
  }, [toast])

  // Adding a feature while another feature's editor is open must close that
  // editor first (the one-open-editor discipline enterEditFeature enforces).
  // Otherwise the new add is swallowed into the open session and Cancel or an
  // undo rolls both features back together. Deliberately no re-solve here: the
  // add's own funnel issues the single solve, and resetEditState only drops the
  // transient UI. commitEditSession runs before resetEditState because its
  // aggregate label names the store's editingFeatureId, which the reset clears.
  //
  // A sketch edit is never committed by an add: every add is refused at the
  // gate above before it can land, because the sketch's own OK or Cancel is the
  // only way out of it. An open non-sketch form still commits first, as before.
  const closeOpenEditorForAdd = useCallback(() => {
    if (editorState.getState().editingFeatureId === null) return
    if (partFeatureToolGate(editorState.getState().activeFeatureId) !== true) return
    dropEditDialog()
    commitEditSession()
    resetEditState()
  }, [dropEditDialog, commitEditSession, resetEditState])

  const handleAddFeature = useCallback((kind: string, extra?: Record<string, unknown>) => {
    if (!doc) return
    const refused = partEditRefusal()
    if (refused !== null) return refused
    // One pre-arm snapshot of the user's selection: closeOpenEditorForAdd tears
    // down a previous chip and setActivePickField clears the store selection, so
    // both the direct seeds below and the new feature's chip seed read this
    // rather than the render closure. Chip-owned ids belong to the previous chip,
    // not to the user's selection.
    const preArm = editorState.getState()
    const rawSelection = [...preArm.normalSelection]
    const chipOwned = new Set(preArm.chipOwnedSelection)
    const chipSeed = rawSelection.filter(id => !chipOwned.has(id))
    closeOpenEditorForAdd()
    const fid = randomId(18)
    // A snake_case kind reads poorly as a tree row; the shared prefix table in
    // displayNames is what the tree also reads to recognise this generated label.
    // A delete_body leans on applyAddDeleteBody's own `Delete Part` default
    // rather than the generic kind-plus-number row name, so the toolbar's add
    // and the Delete key label a new row the same way.
    const label = kind === 'delete_body'
      ? undefined
      : kind === 'variable'
        ? nextExpressionLabel(features)
        : `${DEFAULT_LABEL_PREFIXES[kind] ?? kind} ${Object.keys(bodies).length + 1}`
    const insertAt = newFeatureInsertIndex(features, editorState.getState().rollbackPosition)
    const store = editorState.getState()
    // Start the edit session against the PRE-add doc and let it suppress the
    // add: OK then folds the add and any in-session field edits into one
    // aggregate step, and Cancel rewinds the add away. Starting the session
    // after the dispatch would pin the post-add doc, so Cancel would leave the
    // new feature standing.
    startEditSession(true)
    // Pin the bar just past the new feature so the mutation-triggered reSolve
    // includes it, and pre-stage pick_boundary as if the new feature were the
    // edit target. The new feature lands at the bar (or the end when none is
    // parked), so the solve is cached under that key. When the user later
    // clicks Edit on the new feature, enterEditFeature recomputes the same
    // pick_boundary and the cache hit is free.
    setRollbackAfterInsertions(insertAt)
    store.setPickBoundary(nonBuiltInCountBefore(features, insertAt))
    // Starting the Delete Face tool with faces already selected pre-fills them,
    // the same convenience handleAddPlane gives the on-face plane. Other kinds
    // that take their faces as a list seed nothing.
    const seedFaces = kind === 'delete_face'
      ? rawSelection.map(faceSelectionQuery).filter((q): q is string => q !== null)
      : []
    // Convert starts from an armed face: the picked face is the one that stays
    // fixed. With nothing picked the form opens waiting for it.
    const seedFixedFace = kind === 'sheet_metal_start'
      ? rawSelection.map(faceSelectionQuery).find((q) => q !== null)
      : undefined
    // An add extrude extends an existing body, so on an empty part the editor
    // would seed a feature that cannot solve. Start the part with `new`; once a
    // body exists the add default is the one the user expects. The document
    // check keeps that honest before the first solve lands (and across
    // rollback), where `bodies` is still empty.
    const addExtra = kind === 'extrude' && extra?.operation === undefined &&
      Object.keys(bodies).length === 0 && !hasPartProducerBefore(features, insertAt)
      ? { ...extra, operation: 'new' }
      : extra
    const result = handleMutation({
      type: `add_${kind}`, featureId: fid, ...(label === undefined ? {} : { label }), ...addExtra,
      ...(seedFaces.length > 0 ? { faces: seedFaces } : {}),
      ...(seedFixedFace !== undefined ? { fixed_face: seedFixedFace } : {}),
      insertAt,
    } as Mutation)
    // Move Face starts from what the user already has selected: pre-fill the
    // pick list with the selected flat faces, the way Add Plane takes a face
    // from the selection. A non-flat pick cannot be pre-filled (planarity is a
    // kernel classification), so it is simply left for the pick field.
    if (kind === 'move_face') {
      for (const id of rawSelection) {
        if (!id.startsWith('?')) continue
        try {
          const q = parseQuery(id)
          if (q.kind === 'ancestry' && q.typeRestriction === 'flatface') {
            handleMutation({ type: 'add_move_face_ref', featureId: fid, faceQuery: stripSelectionWrapper(id) })
          }
        } catch {
          // not a pickable ancestry query; the pick field is the way in
        }
      }
    }
    // enterEditFeature would bail because React hasn't re-rendered with the
    // new feature yet (features.findIndex(f => f.id === fid) returns -1), so
    // the id is set eagerly; the session started above already owns commit and
    // cancel, so unlike the old no-session path Cancel now removes the add.
    store.setEditingFeatureId(fid)
    const firstPick = firstPickField(kind, addExtra)
    if (firstPick) {
      // The three kinds seeded inside the handler already hold their first pick;
      // a command extra can pre-seed one too, and a refused add has no editor to
      // consume a seed. Every other fresh add hands the user's selection to its
      // new chip through the ordinary intake.
      const seededByAdd = kind === 'delete_face' || kind === 'move_face' || kind === 'sheet_metal_start'
      const seed = !seededByAdd && shouldSeedFirstPick(firstPick, addExtra) && !isRefusedResult(result)
        ? chipSeed
        : undefined
      setActivePickField({ featureId: fid, ...firstPick }, seed)
    }
    // The Result rides back to the command spec so a programmatic caller sees
    // the created feature id.
    return result
  }, [doc, features, handleMutation, bodies, setActivePickField, startEditSession, closeOpenEditorForAdd, partEditRefusal])

  const handleOpenDerivePicker = useCallback(() => {
    if (!docRef.current) return
    if (partEditRefusal() !== null) return
    if (editorState.getState().editingFeatureId !== null) {
      toast.reject(DERIVE_FEATURE_EDIT_LOCK)
      return
    }
    setDerivePicker({ mode: 'insert' })
  }, [docRef, partEditRefusal, toast])

  const handleDeriveRelink = useCallback((featureId: string) => {
    setDerivePicker({ mode: 'relink', featureId })
  }, [])

  const handleOpenDeriveSource = useCallback((_featureId: string, docId: string) => {
    if (docId !== '') openEntryInNewTab(docId)
  }, [openEntryInNewTab])

  const handleDerivePick = useCallback((sourceId: string) => {
    const target = derivePicker
    setDerivePicker(null)
    if (target === null) return
    if (partEditRefusal() !== null) return
    const refusal = sourceRefusal('derive', uuid ?? '', sourceId, deriveGraphRef.current)
    if (refusal !== undefined) {
      toast.reject(refusal)
      return
    }
    if (target.mode === 'insert') {
      if (editorState.getState().editingFeatureId !== null) {
        toast.reject(DERIVE_FEATURE_EDIT_LOCK)
        return
      }
      handleAddFeature('derive_part', { source: sourceId })
      return
    }
    const result = handleMutation({ type: 'set_derive_source', featureId: target.featureId, source: sourceId })
    if (result && !result.ok) toast.reject(result.message)
  }, [derivePicker, partEditRefusal, uuid, toast, handleAddFeature, handleMutation])

  const handleAddPlane = useCallback(() => {
    if (!doc) return
    if (partEditRefusal() !== null) return
    closeOpenEditorForAdd()
    const featureId = randomId(18)
    const planeCount = (doc.features ?? []).filter(f => f.kind === 'plane' && !BUILT_IN_IDS.has(f.id)).length
    const label = `plane ${planeCount + 1}`
    const faceQuery = [...selection].map(faceSelectionQuery).find((q) => q !== null)
    const definition = faceQuery
      ? { mode: 'on_face', face: faceQuery } as const
      : undefined
    const insertAt = newFeatureInsertIndex(features, editorState.getState().rollbackPosition)
    setRollbackAfterInsertions(insertAt)
    startEditSession(true)
    handleMutation({ type: 'add_plane', featureId, label, definition, insertAt })
    editorState.getState().setEditingFeatureId(featureId)
    const firstPick = firstPickField('plane')
    if (firstPick) setActivePickField({ featureId, ...firstPick })
  }, [doc, features, handleMutation, selection, setActivePickField, startEditSession, closeOpenEditorForAdd, partEditRefusal])

  const handleAddSketch = useCallback(() => {
    if (!doc) return
    if (partEditRefusal() !== null) return
    // Capture the user's selection before closeOpenEditorForAdd / the arm wipe
    // it; a picked plane becomes the new sketch's plane through the chip intake.
    const preArm = editorState.getState()
    const chipOwned = new Set(preArm.chipOwnedSelection)
    const chipSeed = [...preArm.normalSelection].filter(id => !chipOwned.has(id))
    closeOpenEditorForAdd()
    const featureId = randomId(18)
    const sketchCount = (doc.features ?? []).filter(f => f.kind === 'sketch').length
    const label = `sketch ${sketchCount + 1}`
    const insertAt = newFeatureInsertIndex(features, editorState.getState().rollbackPosition)
    setRollbackAfterInsertions(insertAt)
    const result = handleMutation({ type: 'add_sketch', featureId, label, insertAt })
    setActivePickField({ featureId, field: 'plane' }, isRefusedResult(result) ? undefined : chipSeed)
  }, [doc, features, handleMutation, setActivePickField, closeOpenEditorForAdd, partEditRefusal])

  const handleNewSketchOnPlane = useCallback((plane: string) => {
    if (!doc) return
    if (partEditRefusal() !== null) return
    closeOpenEditorForAdd()
    const featureId = randomId(18)
    const sketchCount = (doc.features ?? []).filter(f => f.kind === 'sketch').length
    const label = `sketch ${sketchCount + 1}`
    const insertAt = newFeatureInsertIndex(features, editorState.getState().rollbackPosition)
    setRollbackAfterInsertions(insertAt)
    handleMutation({ type: 'add_sketch', featureId, label, plane, insertAt })
    // The command consumed this pick as the sketch's plane; carried in, it would
    // keep the face painted as selected. Other picks still carry in.
    editorState.getState().dropFromNormalSelection([plane])
    // enterEditSketch resolves the feature out of `features`, which React has
    // not re-rendered with the new sketch yet. Defer to the effect below.
    pendingEditSketchId.current = featureId
  }, [doc, features, handleMutation, closeOpenEditorForAdd, partEditRefusal])

  const handleImportStep = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.step,.stp'
    input.onchange = async () => {
      const file = input.files?.[0]
      // Picker cancelled: no file, no action, nothing to report.
      if (!file) return
      // The picker left an async window after the header button was enabled: a
      // sketch edit can open while the dialog is up. The import is a part-level
      // add, so the same partFeatureToolGate lock the button and command table
      // read refuses here too, before any read or registry write.
      if (partEditRefusal() !== null) return
      // Same up-front cap as the library-level STEP import: reject before the
      // read allocates the ArrayBuffer the kernel then parses.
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
      // The read awaited too: a sketch edit can open while the bytes are read,
      // so check before the registry write and leave no entry to clean up.
      if (partEditRefusal() !== null) return
      const featureId = randomId(18)
      const label = file.name.replace(/\.(step|stp)$/i, '')
      // The registry create is a write that can fail (quota, a closed DB). It
      // used to reject unhandled on the native input's onchange, so a failed
      // import was silent and the feature never appeared.
      try {
        const entry = await getFileRegistry().create({
          name: file.name,
          kind: 'step',
          mime: 'application/step',
          bytes,
        })
        // Import is an add path: close any open editor first, exactly like
        // extrude/hole/transform/sketch. Otherwise the add lands inside the open
        // session's suppressed aggregate and the rollback mirror (gated on
        // editingFeatureId === null) never writes doc.rollback, stranding the
        // imported feature past the bar. It sits after the registry create so a
        // failed read (the size cap, the arrayBuffer rejection, the empty-file
        // check) or a failed registry write leaves the open session alone: both
        // return before this line. A malformed STEP is NOT protected here and
        // cannot be -- nothing parses the bytes at import time; the parse runs
        // at solve time (kernel/features/importStep.ts), so a bad file lands as
        // a feature whose solve errors like any other.
        // The read and the registry create both awaited, so re-check the gate
        // before the mutation: a sketch edit can open during either window, and
        // the import must neither commit it nor land inside it. The entry was
        // just written, so drop it again or it stays unreferenced in the store.
        if (partEditRefusal() !== null) {
          await getFileRegistry().remove(entry.id)
          return
        }
        closeOpenEditorForAdd()
        const liveFeatures = docRef.current?.features ?? features
        const insertAt = newFeatureInsertIndex(liveFeatures, editorState.getState().rollbackPosition)
        setRollbackAfterInsertions(insertAt)
        // STEP is a millimetre format; an inch document brings the file in at
        // inch numbers so the part keeps its physical size (the reader has
        // already normalised the file to mm). The scale is stored like any
        // authored import scale, so a later unit switch reinterprets it too.
        const scale = importScaleFor(lengthUnitOf(docRef.current?.length_unit))
        handleMutation({ type: 'add_import_step', featureId, fileId: entry.id, label, insertAt, scale })
      } catch (e) {
        toast.reject(errorMessage(e, 'Failed to import STEP'))
      }
    }
    input.click()
  }, [handleMutation, features, toast, closeOpenEditorForAdd, partEditRefusal, docRef])

  const handleExportStep = useCallback(() => {
    exportImportRef.current?.openExport(null, docName || 'export')
  }, [docName])

  // The sketch toolbar's import. The file is parsed before dispatch so the
  // toast names the exact refusal (an unsupported entity, a bad unit) instead
  // of the session swallowing a no-op; the mutation itself parses again at the
  // document boundary, so a direct caller cannot skip the contract.
  //
  // A drawing whose geometry sits on several importable layers offers the
  // layer chooser first: one sheet holding every profile of a part is the
  // OpenSCAD `import(layer = ...)` idiom, and the filter also keeps decoration
  // (a HATCH, a block) on an unpicked layer from refusing the import.
  const commitDxfImport = useCallback((
    featureId: string,
    content: string,
    fileName: string,
    layers?: string[],
  ) => {
    // The picker and the layer chooser are async windows: the open sketch can
    // change or vanish by the time the file is read or the user confirms.
    // Dispatching then would land in the wrong sketch (or no-op) while the
    // toast claimed it landed, so the target is re-read from the live editor
    // and document.
    if (editorState.getState().editingFeatureId !== featureId) {
      toast.reject('The open sketch changed; import the DXF again')
      return
    }
    const target = docRef.current?.features?.some(f => f.id === featureId && f.kind === 'sketch')
    if (!target) {
      toast.reject('The sketch is no longer open')
      return
    }
    let profile: DxfProfile
    try {
      profile = parseDxfProfile(content, lengthUnitOf(docRef.current?.length_unit), {
        layers,
      })
    } catch (e) {
      toast.reject(errorMessage(e, 'Failed to import DXF'))
      return
    }
    const result = handleMutation({
      type: 'import_dxf',
      featureId,
      content,
      ...(layers !== undefined && { layers }),
    })
    // The sink reports a refusal it recognises; a null or failed Result still
    // ends here, so this branch owns the message instead of returning silently.
    if (result === null) {
      toast.reject('The sketch is no longer open')
      return
    }
    if (!result.ok) {
      toast.reject(result.message)
      return
    }
    toast.succeed(dxfImportMessage(profile, fileName))
  }, [handleMutation, toast, docRef])

  const handleImportDxf = useCallback(() => {
    const featureId = editorState.getState().editingFeatureId
    if (!featureId) {
      toast.reject('Open a sketch before importing a DXF')
      return
    }
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.dxf'
    input.onchange = async () => {
      const file = input.files?.[0]
      // Picker cancelled: no file, no action, nothing to report.
      if (!file) return
      const tooBig = dxfImportLimitError(file.size)
      if (tooBig) {
        toast.reject(tooBig)
        return
      }
      let content: string
      try {
        content = await file.text()
      } catch {
        toast.reject('Failed to read DXF file')
        return
      }
      if (content.trim() === '') {
        toast.reject('DXF file is empty')
        return
      }
      // The layer map comes from the file, not from a successful whole-file
      // parse: the unfiltered parse is exactly what refuses a drawing whose
      // decoration layer is unsupported, and choosing layers is how it
      // imports. Only the layers that import on their own are offered.
      const unit = lengthUnitOf(docRef.current?.length_unit)
      let options: DxfLayerOption[]
      try {
        options = dxfLayerOptions(content, unit)
      } catch (e) {
        toast.reject(errorMessage(e, 'Failed to import DXF'))
        return
      }
      const wholeFileImports = dxfWholeFileImports(content, unit)
      if (options.length > 1) {
        setDxfChooser({ featureId, content, fileName: file.name, options, wholeFileImports })
        return
      }
      // One importable layer needs no question. With none, the unfiltered
      // import reports why the file is refused.
      const only = options.map(option => option.layer)
      const layers = only.length === 1 ? dxfSelectedLayers(only, only, wholeFileImports) : null
      commitDxfImport(featureId, content, file.name, layers ?? undefined)
    }
    input.click()
  }, [commitDxfImport, toast, docRef])

  // The chooser's confirm: an all-checked choice is the unfiltered mutation it
  // always was, unless a layer that was not offered would refuse the file.
  const handleDxfLayers = useCallback((checked: string[]) => {
    const pending = dxfChooser
    if (!pending) return
    setDxfChooser(null)
    const layers = dxfSelectedLayers(
      pending.options.map(option => option.layer), checked, pending.wholeFileImports,
    )
    commitDxfImport(pending.featureId, pending.content, pending.fileName, layers ?? undefined)
  }, [dxfChooser, commitDxfImport])

  const handleSetLengthUnit = useCallback((unit: LengthUnit) => {
    handleMutation({ type: 'set_length_unit', unit })
  }, [handleMutation])

  // The View options dropdown's rows are document edits: they go through the
  // page's mutation path so they record one undo entry and save like any other
  // change. The projection back into the store happens on the doc effect.
  const handleSetViewOption = useCallback((key: ViewOptionKey, value: ViewOptionValue) => {
    handleMutation({ type: 'set_view_option', key, value })
  }, [handleMutation])
  useViewOptionsDocument(doc, handleSetViewOption)

  const handleToggleSketchPlaneVisibility = useCallback(() => {
    handleMutation({ type: 'toggle_sketch_plane_visibility' })
  }, [handleMutation])

  const handleTogglePlaneVisibility = useCallback(() => {
    handleMutation({ type: 'toggle_plane_visibility' })
  }, [handleMutation])

  // The flat-view command's target: the open feature's sheet, else the single
  // selected tracked body, else the only tracked sheet. It keeps the selection
  // fallback while an edit is open, unlike the bend table card. The page owns
  // this because it alone reads the selection and the solve's sheets map.
  const handleToggleSheetView = useCallback((): CommandResult => {
    const sheets = usePartEditorStore.getState().sheets
    const editingFeatureId = useEditorState.getState().editingFeatureId
    const selection = useSketchEditorStore.getState().normalSelection
    const partResults = usePartEditorStore.getState().parts
    const selectedPart = selection.size === 1 ? partIdOfPick([...selection][0], partResults) : null
    const editingFeature = editingFeatureId === null
      ? undefined
      : features.find(f => f.id === editingFeatureId)
    const editingResult = editingFeatureId === null ? undefined : solveResults?.[editingFeatureId]
    const editingFeaturePartId = editingResult?.body_id ?? editingResult?.body_ids?.[0] ?? null
    const outcome = sheetToggleTarget(sheets, {
      editingFeatureId,
      editingFeatureKind: editingFeature?.kind ?? null,
      editingFeaturePartId,
      selectedPart,
    })
    if (!outcome.ok) {
      return { ok: false, code: 'unsupported', message: outcome.message }
    }
    const start = features.find(f => f.id === outcome.start)
    const view = start !== undefined && start.kind === 'sheet_metal_start' && start.sheet_view === 'flat'
      ? 'folded'
      : 'flat'
    handleMutation({ type: 'set_sheet_view', featureId: outcome.start, view })
    return okResult()
  }, [features, handleMutation, solveResults])

  // The Sheet tab's flat-view button runs the command through the registry so
  // the button and the drive surface share one path. A click does not inspect a
  // command Result, so a refusal goes to the page's self-clearing refusal toast.
  const handleToggleFlatView = useCallback(() => {
    const result = executeCommand('toggle_sheet_view')
    if (!result.ok) notifyRefusal(result.message)
  }, [notifyRefusal])

  // The authoring gate for a new constraint: the probe runs the real solver on
  // a draft copy of the active sketch feature, so a redundant add is refused
  // before `applyConstraint` creates a mutation, unless it is a satisfied
  // geometric row worth holding ('hold'). An unsatisfied draft ('conflict') is
  // refused too. `null` reports an add the mutation layer would drop (the
  // caller emits nothing, including no planned projection). docRef is a ref,
  // so the callback never goes stale.
  const checkRedundantAdd = useCallback((pending: PendingConstraint) => {
    // The stored kind is the pick-time one; the solve's render sketch carries
    // the resolved kinds (a circle seen edge-on is a line), and the bake wrote
    // the params in that resolved kind. Without adopting it the probe would read
    // the 4 line params as a circle and bind a `center` ref to the line's start.
    const resolvedKinds = resolvedKindsOfSketch(solveResults?.[pending.featureId]?.solved)
    // A face projection's members are solve-time rows; the probe needs them to
    // lower a target that names one instead of dropping it as stale.
    const projectionMembers = solveResults?.[pending.featureId]?.projection_members
    const derivedMembers = projectionMembers === undefined
      ? undefined
      : Object.values(projectionMembers).flatMap(report => report.entities)
    const verdict = classifyPendingAdd(docRef.current, pending, resolvedKinds, derivedMembers, solveResults)
    return verdict === 'redundant' ? true
      : verdict === 'conflict' ? 'conflict'
        : verdict === 'redundant_satisfied' ? 'hold'
          : verdict === 'dropped' ? null : false
  }, [docRef, solveResults])

  // The edit dialog asks the same question as the placement dialog, but about a
  // row already in the document. The pure probe owns the answer, so the dialog
  // and its context-menu twin cannot drift apart.
  const checkConstraintDriven = useCallback((featureId: string, constraintId: string) => {
    const resolvedKinds = resolvedKindsOfSketch(solveResults?.[featureId]?.solved)
    const projectionMembers = solveResults?.[featureId]?.projection_members
    const derivedMembers = projectionMembers === undefined
      ? undefined
      : Object.values(projectionMembers).flatMap(report => report.entities)
    return redundantWithoutConstraint(docRef.current, featureId, constraintId, resolvedKinds, derivedMembers, solveResults)
  }, [docRef, solveResults])

  useEffect(() => {
    // The sink returns the session Result: the dimension placement reads the
    // ids its insert created and cancels only on a reported refusal. The
    // feature-handle drag waits on the separate idle port below, because a
    // Result is not a promise.
    setSketchCallback('onMutation', handleMutation)
    setSketchCallback('awaitSolveIdle', () => session.idle())
    setSketchCallback('onMutationBatch', commitMutationGroup)
    setSketchCallback('beginPlacement', beginPlacement)
    setSketchCallback('commitPlacement', commitPlacement)
    setSketchCallback('cancelPlacement', cancelPlacement)
    // A first length dimension scaled the sketch: the reducer reports the
    // factor, and the camera follows about the same world point so the drawing
    // stays where it was while the numbers change. The helper resolves the
    // sketch frame every other camera move reads; no frame or no viewport is a
    // no-op.
    setSketchCallback('followSketchScale', (featureId, factor, centreLocal) => {
      followSketchScale(
        viewportRef.current,
        docRef.current,
        solveResults,
        sketchFrames,
        featureId,
        factor,
        centreLocal,
      )  // camera-only; intentional no-op when Viewport absent
    })
    setSketchCallback('onRebuild', handleRebuild)
    setSketchCallback('onExitSketch', handleExitSketch)
    setSketchCallback('checkRedundantAdd', checkRedundantAdd)
    setSketchCallback('checkConstraintDriven', checkConstraintDriven)
    // How the dimension confirm path surfaces an authoring refusal of its own
    // (the gate above answers, but the refusal has no command caller to return
    // a reason to): the same MessageDialog the command rejections use.
    setSketchCallback('showMessage', showMessage)
    // Used by finalizeDimensionPlacement to pre-fill the value-edit dialog
    // with the current natural measurement.
    setSketchCallback('getSketch', (featureId: string) => {
      return solveResults?.[featureId]?.solved ?? null
    })
    // The projection planner needs the document feature's projection
    // constraints with the held entity's declared kind: the solved map carries
    // geometry only, so a source projected but not yet solved would otherwise
    // be stacked again (or degrade a circular edge to a line).
    setSketchCallback('getProjectedSources', (featureId: string) => {
      const feature = docRef.current?.features?.find((f) => f.id === featureId)
      if (feature?.kind !== 'sketch') return null
      const kinds = new Map((feature.entities ?? []).map((e) => [e.id, e.kind]))
      const out = []
      for (const c of feature.constraints ?? []) {
        if (c.kind !== 'projection' || typeof c.target !== 'string') continue
        const entityId = c.target.startsWith('$') ? c.target.slice(1) : c.target
        out.push({ source: c.source, entityId, kind: kinds.get(entityId) ?? null })
      }
      return out
    })
    // The constraint command projects a picked body edge by the kind it will
    // have in this sketch (a tilted circle is an ellipse) and refuses an end-on
    // line; the solve's own frame is what decides both.
    setSketchCallback('resolveProjectedEdge', (query: string, featureId: string) => {
      const feature = docRef.current?.features?.find(f => f.id === featureId)
      const frame = sketchFrame(
        solveResults?.[featureId],
        sketchFrames?.[featureId],
        feature?.kind === 'sketch' ? feature.plane : undefined,
        undefined,
        true,
      )
      if (!frame) return null
      return findProjectedEdgeFacts(query, frameFromPlaneTransform(frame.plane_transform))
    })
    // The feature arrow asks this before restoring a field on unmount: writing
    // into a session OK or Cancel already closed would be a second undo entry
    // or a dirty rewound document.
    setSketchCallback('isEditSessionOpen', () => session.transactions().some(txn => txn.kind === 'edit'))
    // The delete action's freeze route reads the live document and the solved
    // member rows through this same registration. It must live here with the
    // ports the teardown clears: a separate effect would not re-run when this
    // one is cleared for another dependency change.
    setSketchCallback('getDoc', () => docRef.current)
    setSketchCallback('getProjectionMembers', (featureId: string) =>
      (solveResults?.[featureId]?.projection_members ?? null))
    return () => {
      clearSketchCallbacks()
    }
  }, [handleMutation, commitMutationGroup, beginPlacement, commitPlacement, cancelPlacement, handleRebuild, handleExitSketch, checkRedundantAdd, checkConstraintDriven, showMessage, solveResults, sketchFrames, docRef, session])

  // The sketch editor store is module-level and survives a Part unmount, so a
  // remounted Part (WorkspacePage keys it by entry) would otherwise inherit the
  // previous document's picks, drags and modes. A stale pick field alone can
  // re-enter edit mode off the next document (the planeSelectionFeatureId
  // effect), and a stale dimension gesture trips validateWithRepair on B's first
  // pick, so the whole transient set is reset here. This is a separate
  // unmount-only effect, not part of the callback effect above: that one re-runs
  // on every solve (solveResults is a dep), and resetting the store there would
  // wipe the user's session mid-edit. resetTransientState uses a plain set, not
  // the validation-running actions, because it tears down a half-open state that
  // would itself failLoud under validation.
  useEffect(() => {
    return () => {
      useSketchEditorStore.getState().resetTransientState()
      useSketchUiStore.getState().resetTransientState()
      // The part-side FSM and derived fields describe the document that was
      // open; a remounted Part must not inherit them (the old mirror's unmount
      // reset, now owned by the store it belonged to).
      editorState.getState().resetEditorState()
      // Same for the published session/solver facts: until the new session
      // publishes its own doc and solve, a keyed remount would otherwise read
      // the previous document's facts from this store.
      usePartEditorStore.getState().resetPublishedState()
    }
  }, [])

  useEffect(() => {
    useSketchEditorStore.getState().setActiveFeatureId(activeSketchFeatureId ?? null)
  }, [activeSketchFeatureId])

  useEffect(() => {
    useSolverStore.getState().setIsSolving(solving)
  }, [solving])


  // Undo/redo must never move the camera. Disarm any pending (deferred) fit
  // first so the doc/body change they trigger cannot reframe the viewport.
  const handleUndoNoFit = useCallback(() => {
    viewportRef.current?.cancelPendingFit()  // camera-only; intentional no-op when Viewport absent
    handleUndo()
  }, [handleUndo])
  const handleRedoNoFit = useCallback(() => {
    viewportRef.current?.cancelPendingFit()  // camera-only; intentional no-op when Viewport absent
    handleRedo()
  }, [handleRedo])

  // The live command context the registry hands every spec: the session and
  // the page's action callbacks, so the command table itself is static data.
  const commandContext = useMemo<PartCommandContext>(() => ({
    editor: 'part',
    session,
    state: getSketchState,
    undo: handleUndoNoFit,
    redo: handleRedoNoFit,
    deleteSelectedFeatures: handleDeleteSelectedFeatures,
    toggleSketchPlaneVisibility: handleToggleSketchPlaneVisibility,
    togglePlaneVisibility: handleTogglePlaneVisibility,
    homeView: () => viewportRef.current?.autoZoomToFit(true),  // camera-only; intentional no-op when Viewport absent
    toggleSheetView: handleToggleSheetView,
    hasTrackedSheet: () =>
      Object.keys(usePartEditorStore.getState().sheets).length > 0,
    hasSheetMetal: () => hasSheetMetal(usePartEditorStore.getState().features),
    projectSelection,
    openDerivePicker: handleOpenDerivePicker,
    addFeature: (kind, extra) => handleAddFeature(kind, extra) ?? null,
    reject: toast.reject,
    showMessage,
  }), [
    session, handleUndoNoFit, handleRedoNoFit, handleDeleteSelectedFeatures,
    handleToggleSketchPlaneVisibility, handleTogglePlaneVisibility, handleToggleSheetView, handleOpenDerivePicker, handleAddFeature, toast, showMessage,
  ])
  // One registry per mount with its context read live, so a context rebuild on
  // an edit never swaps the table the registered specs and toolbar read from.
  // The journal no longer wraps the registry: recording moved to the session
  // mutation seam, which also sees drawing and gestures (they never pass a
  // command) and keeps the solver write-back out.
  const commandRegistry = useCommandRegistryWithContext(commandContext)
  usePartCommands(commandRegistry)

  // The Show rows describe the document, so their check state comes from the
  // same derivation the viewport draws from, not from the edit overrides.
  const docVisible = useMemo(() => docVisibleFeatureIds(features), [features])
  const viewShowStates = useMemo(() => showGroupStates(features, docVisible), [features, docVisible])
  // One undo step per row. Every group writes the same `set_feature_visibility`
  // the tree eye calls, so an unchecked row means "show every member": using
  // the keyboard's toggle here would hide the remaining ones instead when only
  // part of the group was hidden.
  const handleToggleShowGroup = useCallback((group: ShowGroup) => {
    const mutations = showGroupToggleMutations(features, docVisible, group)
    if (mutations.length === 0) return
    commitMutationGroup(mutations)
  }, [commitMutationGroup, features, docVisible])

  // Q6: the drive surface is a dev/test affordance. The gate constant is folded
  // by the bundler, so in a production build this effect body is dead code and
  // the bridge module is never referenced.
  useEffect(() => {
    if (!DRIVE_ENABLED) return
    return installDriveSurface({
      registry: commandRegistry,
      specs: PART_COMMAND_SPECS,
      inspectSession: () => ({
        ...session.inspect(),
        docHash: session.docHash(),
        authoredHash: session.authoredHash(),
      }),
      editorState: getSketchState,
      idle: () => session.idle(),
      // The bridge is a user edit like any other: handleMutation clears the
      // stale solve error and mirrors the dirty decision, which a raw
      // session.execute leaves undone.
      executeMutation: mutation => handleMutation(mutation),
      doc: () => session.getDoc(),
      solveResults: () => usePartEditorStore.getState().solveResults as SolveResultsByFeature,
      screenshot: () => viewportRef.current?.captureScreenshotForSaving() ?? Promise.resolve(null),
      journal: { repro: () => getCommandJournal().repro() },
    })
  }, [commandRegistry, session, handleMutation])

  // The live MCP bridge is dev/test only like the drive surface beside it:
  // the gate is checked directly here so the bundler folds the effect body
  // away and the dynamic imports drop both the client and the connect UI from
  // a production build (the dist-scan gate checks that).
  useEffect(() => {
    if (!DRIVE_ENABLED) return
    // The direct expression in this same module folds to false before the
    // bundler discovers the dynamic imports, so a production build emits
    // neither the client nor the connect UI chunk.
    if (!import.meta.env.DEV && import.meta.env.MODE !== 'test') return
    let cancelled = false
    let client: BridgeClient | null = null
    const recordActivity = (activity: BridgeActivity): void => {
      if (cancelled) return
      setBridgeState(prev => {
        const terminal = activity.kind !== 'start'
        const activities = terminal ? [...prev.activities, activity].slice(-20) : prev.activities
        const activeCalls = Math.max(
          0,
          prev.activeCalls + (activity.kind === 'start' ? 1 : terminal ? -1 : 0),
        )
        return { ...prev, activities, activeCalls, running: activeCalls > 0 }
      })
    }
    void Promise.all([
      import('@/drive/bridgeClient'),
      import('@/pages/PartBridgeConnect'),
    ]).then(([clientModule, uiModule]) => {
      if (cancelled) return
      const connect = async (connectionString: string): Promise<void> => {
        if (cancelled) return
        if (client !== null) {
          const old = client
          client = null
          old.disconnect()
        }
        setBridgeState(prev => ({
          ...prev,
          status: 'connecting',
          tabId: null,
          docId: null,
          error: null,
          running: false,
          activeCalls: 0,
        }))
        const next = clientModule.createBridgeClient({
          onActivity: recordActivity,
          onClose: reason => {
            if (cancelled || client !== next) return
            client = null
            setBridgeState(prev => ({
              ...prev,
              status: 'disconnected',
              tabId: null,
              docId: null,
              running: false,
              activeCalls: 0,
              error: reason,
            }))
          },
        })
        client = next
        try {
          const info = await next.connect(connectionString)
          if (cancelled) {
            next.disconnect()
            return
          }
          if (client !== next) return
          setBridgeState(prev => ({
            ...prev,
            status: 'connected',
            tabId: info.tabId,
            docId: info.docId,
            error: null,
          }))
        } catch (e) {
          // A connect that was superseded or cancelled by Disconnect must not
          // write an error into the newer state.
          if (client !== next) return
          client = null
          next.disconnect()
          if (cancelled) return
          setBridgeState(prev => ({
            ...prev,
            status: 'disconnected',
            tabId: null,
            docId: null,
            running: false,
            activeCalls: 0,
            error: e instanceof Error ? e.message : String(e),
          }))
        }
      }
      const disconnect = (): void => {
        if (client !== null) {
          const old = client
          client = null
          old.disconnect()
        }
        if (cancelled) return
        setBridgeState(prev => ({
          ...prev,
          status: 'disconnected',
          tabId: null,
          docId: null,
          running: false,
          activeCalls: 0,
          error: null,
        }))
      }
      setBridgeMount({ Component: uiModule.PartBridgeConnect, connect, disconnect })
    })
    return () => {
      cancelled = true
      if (client !== null) {
        const old = client
        client = null
        old.disconnect()
      }
    }
  }, [])

  const handleSave = async () => {
    if (!uuid || !doc) return false
    const success = await saveDoc(uuid, doc, viewportRef.current?.capturePreviewThumbnail)  // preview capture is optional; save proceeds without Viewport
    if (success) setError(null)
    // The toolbar flashes its saved check off this, so a failed save must
    // resolve false rather than vanish into a void promise.
    return success
  }

  // Declared after handleSave so the header's "Save & Exit" gets the real
  // function rather than a temporal-dead-zone reference.
  useUnsavedChangesGuard(handleSave)

  const handleClone = () => {
    if (!uuid) return
    setCloneName(suggestedCloneName(docName))
  }

  const handleCloneConfirm = async (name: string) => {
    if (!uuid) return
    setCloneName(null)
    try {
      const data = await cloneDoc(uuid, name)
      // The clone is taken from the stored document, so walking onto it would
      // leave this editor's unsaved edits behind: another exit from the entry
      // route, and it asks like every other one.
      const target = `/workspaces/${workspaceId ?? uuid}/entries/${data.uuid}`
      if (confirmDiscardUnsavedChanges(() => navigate(target))) navigate(target)
    } catch (e) {
      toast.reject(errorMessage(e, 'Failed to clone document'))
    }
  }

  // User-initiated rollback drag: update the store, then persist the position
  // into the document. handleMutation writes doc.rollback from the store, marks
  // the doc dirty, and re-solves, so the bar survives a save/reload round trip.
  const handleUserRollbackChange = useCallback((pos: number | null) => {
    const store = editorState.getState()
    store.setRollbackPosition(pos)
    if (store.editingFeatureId && doc) {
      // An edit is active; keep pickBoundary in sync so the invariant
      // in reSolve (assertEditingInvariant) doesn't fire.
      const fts = extractFeatures(doc)
      const nonBuiltIns = fts.filter(f => !BUILT_IN_IDS.has(f.id))
      const idx = nonBuiltIns.findIndex(f => f.id === store.editingFeatureId)
      store.setPickBoundary(idx >= 0 ? idx : null)
    } else {
      store.setPickBoundary(null)
    }
    handleMutation({ type: 'set_rollback', position: pos })
  }, [handleMutation, doc])

  const toggleVisibility = useCallback((featureId: string) => {
    const feature = features.find(f => f.id === featureId)
    // A suppressed feature is absent from the drawn set by rule, so the eye
    // must read its stored flag instead: the setting is kept for the day it is
    // unsuppressed, and the drawn set would make every press write "true".
    const shown = feature?.suppressed === true
      ? feature.visible !== false
      : visibleFeaturesWithEdit.has(featureId)
    handleMutation({ type: 'set_feature_visibility', featureId, visible: !shown })
    setContextMenu(null)
  }, [handleMutation, features, visibleFeaturesWithEdit])

  const applySuppression = useCallback((featureIds: readonly string[], suppressed: boolean) => {
    if (featureIds.length === 0) return
    // A suppressed feature has no solve and cannot be edited, so its editor
    // cannot outlive the suppression. Cancel first: the open preview would
    // otherwise stay pinned to a feature the next build has already skipped.
    const editing = editorState.getState().editingFeatureId
    if (suppressed && editing !== null && featureIds.includes(editing)) cancelEditFeature()
    const mutations: Mutation[] = featureIds.map(featureId => ({
      type: 'set_feature_suppression', featureId, suppressed,
    }))
    // The menu's whole set is one undo entry; the row eye's single write keeps
    // the single-mutation funnel it has always used.
    if (mutations.length === 1) handleMutation(mutations[0])
    else commitMutationGroup(mutations)
    if (suppressed) {
      // The features stop drawing the moment the mutation commits, so any of
      // their ids still selected would point at nothing. Drop them and leave the
      // rest of the selection standing; a pick chip's stored values are
      // document data and stay until the feature reports them failed.
      const store = useSketchEditorStore.getState()
      const known = new Set((doc?.features ?? []).map(f => f.id))
      store.dropFromNormalSelection(
        [...store.normalSelection].filter(id =>
          selectionSourceFeatureIds(id, known).some(featureId => featureIds.includes(featureId))),
      )
    }
    setContextMenu(null)
  }, [handleMutation, commitMutationGroup, doc, cancelEditFeature])

  const toggleSuppression = useCallback((featureId: string, suppressed: boolean) => {
    applySuppression([featureId], suppressed)
  }, [applySuppression])

  const handleFeatureRename = useCallback((featureId: string, label: string) => {
    const trimmed = label.trim()
    if (!trimmed) return
    return handleMutation({ type: 'rename_feature', featureId, label: trimmed })
  }, [handleMutation])

  const handlePartRename = useCallback((partId: string, label: string) => {
    const trimmed = label.trim()
    if (!trimmed) return
    return handleMutation({ type: 'rename_part', bodyId: partId, name: trimmed })
  }, [handleMutation])

  // The context menu only names what is being renamed; the dialog collects the
  // label and routes it back to the kind's own mutation.
  const handleRenameConfirm = useCallback((name: string) => {
    if (!renameTarget) return
    const result = renameTarget.kind === 'body'
      ? handlePartRename(renameTarget.id, name)
      : handleFeatureRename(renameTarget.id, name)
    // A refusal is not a finished gesture: the toast carries the reason and the
    // dialog keeps the typed name so the user can fix it.
    if (result && !result.ok && result.code === 'refused') return
    setRenameTarget(null)
  }, [renameTarget, handlePartRename, handleFeatureRename])

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v))

  const handlePartColor = useCallback((partId: string, color: string) => {
    const normalized = normalizeHexColor(color)
    if (!normalized) return
    handleMutation({ type: 'set_part_color', bodyId: partId, color: normalized })
  }, [handleMutation])

  const handlePartTransparency = useCallback((partId: string, transparency: number) => {
    handleMutation({ type: 'set_part_transparency', bodyId: partId, transparency: clamp01(transparency) })
  }, [handleMutation])

  const handlePartMetalness = useCallback((partId: string, metalness: number) => {
    handleMutation({ type: 'set_part_metalness', bodyId: partId, metalness: clamp01(metalness) })
  }, [handleMutation])

  const handlePartRoughness = useCallback((partId: string, roughness: number) => {
    handleMutation({ type: 'set_part_roughness', bodyId: partId, roughness: clamp01(roughness) })
  }, [handleMutation])

  const handlePartTransmission = useCallback((partId: string, transmission: number) => {
    handleMutation({ type: 'set_part_transmission', bodyId: partId, transmission: clamp01(transmission) })
  }, [handleMutation])

  const handlePartFinish = useCallback((partId: string, finish: PartFinish | null) => {
    handleMutation({ type: 'set_part_finish', bodyId: partId, finish })
  }, [handleMutation])

  const handleColorCancel = useCallback(() => {
    if (!partColorPopoverRef.current) return
    cancelPreview()  // rewinds the doc itself; null means it had already committed
    setPartColorPopover(null)
  }, [cancelPreview, setPartColorPopover])

  const handleColorApply = useCallback((mutation: Mutation) => {
    const popover = partColorPopoverRef.current
    const targets = popover?.partIds ?? []
    // A color Apply over several parts is one write per part in one undo group.
    // The sliders wrote into the live preview for the clicked part, so that
    // style is what the user is applying: read it before the rewind, then write
    // it, colour included, to every target. Without this the rewind drops the
    // material edits and the group carries only the colour. One part keeps the
    // plain preview commit every other color edit uses.
    if (mutation.type === 'set_part_color' && targets.length > 1 && popover !== null) {
      const applied = docRef.current?.part_style?.[popover.partId]
      cancelPreview()
      const mutations: Mutation[] = []
      for (const partId of targets) {
        mutations.push({ type: 'set_part_color', bodyId: partId, color: mutation.color })
        if (applied?.transparency !== undefined) {
          mutations.push({ type: 'set_part_transparency', bodyId: partId, transparency: applied.transparency })
        }
        if (applied?.metalness !== undefined) {
          mutations.push({ type: 'set_part_metalness', bodyId: partId, metalness: applied.metalness })
        }
        if (applied?.roughness !== undefined) {
          mutations.push({ type: 'set_part_roughness', bodyId: partId, roughness: applied.roughness })
        }
        if (applied?.transmission !== undefined) {
          mutations.push({ type: 'set_part_transmission', bodyId: partId, transmission: applied.transmission })
        }
        // The finish is unconditional: Apply makes every target look like the
        // clicked part, including resetting a finished target to smooth.
        mutations.push({ type: 'set_part_finish', bodyId: partId, finish: applied?.finish ?? null })
      }
      commitMutationGroup(mutations)
    } else {
      commitPreview(mutation)
    }
    setPartColorPopover(null)
  }, [cancelPreview, commitMutationGroup, commitPreview, docRef, setPartColorPopover])

  // Opening the popover puts the document into preview mode (unless an edit
  // session owns the doc: startPreviewMode refuses then, so there is no preview
  // to strand and the popover's edits land as session edits), and only a commit
  // or a cancel takes it out again. So the closing side must go through
  // handleColorCancel rather than just dropping the popover state: a bare
  // setPartColorPopover(null) leaves the preview live behind a closed popover,
  // where the abandoned color stays in the doc, later color edits are swallowed
  // with no undo entry, and the next unrelated edit escape-commits the
  // abandoned preview as an entry of its own. handleColorCancel's
  // no-popover-open guard is the wanted behaviour here: nothing open means this
  // path started no preview. A truthy `opts` with a null docRef lands here too,
  // where no preview can start, and any preview an earlier popover left open is
  // resolved rather than stranded.
  const handleSetPartColorPopover = useCallback((opts: {
    partId: string
    partIds?: readonly string[]
    position: [number, number]
  } | null) => {
    if (opts && docRef.current) {
      startPreviewMode(docRef.current)
      colorPopoverSession.current++
      setPartColorPopover({
        partId: opts.partId,
        partIds: [...(opts.partIds ?? [opts.partId])],
        position: opts.position,
        session: colorPopoverSession.current,
      })
    } else {
      handleColorCancel()
    }
  }, [docRef, startPreviewMode, handleColorCancel, setPartColorPopover])

  // "Normal to" picks its frame by target kind: the open sketch keeps its own
  // y-up frame, while a plane or flat face keeps the nearest 90 degree roll.
  const handleNormalTo = useCallback((target: NormalToTarget) => {
    if (target.kind === 'sketch') {
      if (!activeSketchFeatureId || !features) return

      const activeSketch = features.find(f => f.id === activeSketchFeatureId)
      if (!activeSketch || activeSketch.kind !== 'sketch') return

      // The sketch's own solved frame covers every plane kind (builtin, user
      // plane, face); the remembered frame keeps a sketch framable after its
      // result was pruned, and the builtin fallback covers one the solve has no
      // frame for yet. No frame at all means no camera move.
      const frame = sketchFrame(
        solveResults?.[activeSketchFeatureId],
        sketchFrames?.[activeSketchFeatureId],
        activeSketch.plane,
        activeSketch.edit_frame,
        true,
      )
      if (!frame) return

      viewportRef.current?.alignCameraToFrame(frame.plane_transform)  // camera-only; intentional no-op when Viewport absent
      return
    }
    if (target.kind === 'face') {
      viewportRef.current?.alignCameraToFace(target.normal, target.center)
      return
    }

    // Built-in planes never reach the kernel, so only user-defined ones carry a
    // solved plane_transform; the built-ins are derived locally from their query.
    const transform = BUILT_IN_IDS.has(target.featureId)
      ? builtinPlaneTransform(builtinSelectionId(target.featureId))
      : solveResults?.[target.featureId]?.plane_transform
    if (!transform) return
    const [ox, oy, oz] = transform.origin
    viewportRef.current?.alignCameraToFace(planeTransformNormal(transform), [ox, oy, oz])
  }, [activeSketchFeatureId, features, solveResults, sketchFrames])

  useEffect(() => {
    if (planeSelectionFeatureId) {
      // A plane pick armed while its sketch is already the open editor is an
      // in-editor field edit (the PlaneSelector chip, or the auto-arm an empty
      // sketch opens with), not a new sketch waiting for its first plane:
      // remembering it as pending would let abandoning the pick (a drawing tool,
      // Escape) close the session the user is working in.
      if (editingFeatureId !== planeSelectionFeatureId) {
        pendingSketchOnFaceId.current = planeSelectionFeatureId
        // Enter edit mode as soon as the sketch appears in the feature list so
        // the PlaneSelector pick-chip is visible and active immediately.
        const feature = features.find(f => f.id === planeSelectionFeatureId)
        if (feature?.kind === 'sketch') {
          // A plane pick for a fresh sketch can fire while another feature's
          // session is still open (e.g. picking a plane for a new sketch while
          // an extrude edit is mid-gesture). enterEditSketch -> enterEditFeature
          // closes that other session itself before opening this one (the
          // one-open-editor guard in useEditFeature.ts), so no manual
          // close-then-open juggling is needed here. A sketch entered via
          // plane-on-face goes through enterEditSketch (per-action undo), not
          // enterEditFeature directly (which would suppress every draw into
          // one aggregate step).
          enterEditSketch(planeSelectionFeatureId)
        }
      }
    } else if (pendingSketchOnFaceId.current) {
      const fid = pendingSketchOnFaceId.current
      pendingSketchOnFaceId.current = null
      const feature = features.find(f => f.id === fid)
      if (feature?.kind === 'sketch') {
        if (!feature.plane && editingFeatureId === fid) {
          // The pick was abandoned (Escape/cancel_draw, or the chip toggled
          // off) before a plane landed. Nothing else resolves this session,
          // so close it here rather than stranding editingFeatureId with only
          // the floating edit panel's OK/Cancel left to escape it. A landed
          // plane needs no toolbar switch: the open edit already owns the tab.
          cancelEditFeature()
        }
      }
    }
  }, [planeSelectionFeatureId, editingFeatureId, features, enterEditSketch, cancelEditFeature])

  // A sketch created with its plane already bound needs no pick step, so it
  // drops straight into sketch edit once the new feature reaches `features`.
  useEffect(() => {
    const featureId = pendingEditSketchId.current
    if (!featureId) return
    if (!features.some(f => f.id === featureId)) return
    pendingEditSketchId.current = null
    enterEditSketch(featureId)
  }, [features, enterEditSketch])

  const handleRightClick = useCallback((
    pos: [number, number],
    targetId?: string,
    surface: ContextMenuSurface = 'viewport',
    pickedSelectionId?: string,
  ) => {
    const store = useSketchEditorStore.getState()
    // The freeze items act on the picked sketch entity or constraint tile, then
    // on the current selection for a bare viewport right-click. A feature-tree
    // target is a feature, never a projected element, so it offers neither.
    const picked = pickedSelectionId ?? (targetId ? null : store.hoveredSelectionId)
    // A picked target already in the selection acts on the whole selection;
    // otherwise the picked one is the target and the callback selects it.
    const candidates = picked !== null
      ? (store.normalSelection.has(picked) ? store.normalSelection : new Set([picked]))
      : targetId
        ? new Set<string>()
        : store.normalSelection
    const activeFeature = activeSketchFeatureId
      ? features.find(feature => feature.id === activeSketchFeatureId)
      : undefined
    const projectedTargetIds = activeFeature?.kind === 'sketch'
      ? projectedSelectionTargets(activeFeature, candidates)
      : []
    // The driven toggle acts on one selected dimension tile. The authored row
    // is the truth for its role; the solve's render block supplies the current
    // measurement when the edit dialog needs one.
    let drivenTarget: BuildContextMenuInput['drivenTarget']
    if (activeFeature?.kind === 'sketch' && candidates.size === 1) {
      const parts = [...candidates][0].split(':')
      if (parts[0] === 'constraint' && parts[1] === activeFeature.id) {
        const constraintId = parts.slice(2).join(':')
        const row = (activeFeature.constraints ?? []).find(c => c.id === constraintId)
        if (row && isDrivableConstraintKind(row.kind)) {
          drivenTarget = { featureId: activeFeature.id, constraintId, driven: row.driven === true }
        }
      }
    }
    // The body a viewport click acts on, with the hover winning over the
    // selection: the same precedence resolveSurfaceTarget uses, so a face hover
    // aims New Sketch at the face and the part's own verbs at the body under it.
    // A tree row names its own feature and no body (its Hide already covers the
    // bodies it made), and a plane or an ambiguous pick names none.
    const targetPartId = targetId
      ? null
      : store.hoveredSelectionId
        ? partIdOfPick(store.hoveredSelectionId, bodies)
        : store.normalSelection.size === 1
          ? partIdOfPick([...store.normalSelection][0], bodies)
          : null
    // The item the right-click names, as a selection id, is what decides whether
    // the verb acts on the selection: a parts row's `body:<id>` is stored as
    // `@<id>`, and a built-in tree row by its fixed query id.
    const clickedSelectionId = targetId
      ? targetId.startsWith('body:')
        ? `@${targetId.slice('body:'.length)}`
        : BUILT_IN_IDS.has(targetId) ? builtinSelectionId(targetId) : `@${targetId}`
      : picked
    // Hide and Show act on the whole selection when the clicked item is part of
    // it, and on that item alone otherwise (the freeze items' rule). The page
    // resolves it here so the menu builder stays store-free.
    const visibilityTargets = resolveVisibilityTargets({
      selection: store.normalSelection,
      clickedSelectionId,
      features,
      parts: bodies,
      visibleFeatures: visibleFeaturesWithEdit,
      visibleParts: effectiveVisibleParts,
    })
    // The other bulk verbs follow the same rule, resolved here for the same
    // reason: each answer is already narrowed to what will change.
    const suppressionTargets = resolveSuppressionTargets({
      selection: store.normalSelection,
      clickedSelectionId,
      features,
      builtInIds: BUILT_IN_IDS,
      activeSketchFeatureId: activeSketchFeatureId ?? undefined,
    })
    const deleteTargets = resolveDeleteTargets({
      selection: store.normalSelection,
      clickedSelectionId,
      features,
      parts: bodies,
    })
    const colorTargets = resolveColorTargets({
      selection: store.normalSelection,
      clickedSelectionId,
      features,
      parts: bodies,
    })
    const input: BuildContextMenuInput = {
      pos,
      targetId,
      targetPartId,
      hoveredSelectionId: store.hoveredSelectionId,
      hoveredFaceNormal: store.hoveredFaceNormal,
      hoveredFaceCenter: store.hoveredFaceCenter,
      // The tree names its own target, so only a viewport right-click pays for
      // resolving the selection.
      selectedNormalTarget: targetId
        ? null
        : resolveSelectionNormalTarget(store.normalSelection, store.selectedPicks, features, BUILT_IN_IDS, (query, pickKey) => faceFrameFromSolve(bodies, query, pickKey)),
      surface,
      features,
      visibleFeatures: visibleFeaturesWithEdit,
      activeSketchFeatureId: activeSketchFeatureId ?? undefined,
      showConstraintTiles: useSketchUiStore.getState().showConstraintTiles,
      partLabels,
      orderedPartIds: Object.keys(bodies),
      builtInIds: BUILT_IN_IDS,
      visibleParts: effectiveVisibleParts,
      hasDanglingContent,
      projectedTargetIds,
      visibilityTargets,
      suppressionTargets,
      deleteTargets,
      colorTargets,
      ...(drivenTarget && { drivenTarget }),
    }
    const callbacks: BuildContextMenuCallbacks = {
      onRebuild: handleRebuild,
      onRemoveDanglingContent: handleRemoveDanglingContent,
      onToggleSuppression: toggleSuppression,
      onExitSketch: handleExitSketch,
      onDeleteFeature: handleDeleteFeature,
      // The parts-row Delete of the clicked part alone opens the toolbar's
      // add-and-edit flow for a delete_body seeded with that part, rather than
      // committing on the spot as the Delete key does. A resolved set wider than
      // that part goes through onDeleteTargets below and is deleted directly.
      onDeletePart: (partId) => {
        handleAddFeature('delete_body', { bodies: [`@${partId}`] })
        setContextMenu(null)
      },
      onRequestRename: setRenameTarget,
      onNormalTo: handleNormalTo,
      onToggleConstraintTiles: () => {
        const s = useSketchUiStore.getState()
        s.setShowConstraintTiles(!s.showConstraintTiles)
      },
      onSetPartColorPopover: handleSetPartColorPopover,
      onExportPart: (partId, name) => exportImportRef.current?.openExport(partId, name),
      onSetSuppression: applySuppression,
      // The menu's Delete is the Delete key: one function, one behaviour, and
      // the set it resolved is the clicked row's or the whole selection's.
      onDeleteTargets: (ids) => {
        handleDeleteSelectedFeatures(ids)
        setContextMenu(null)
      },
      onSetVisibility: (targets, visible) => {
        // One state written on every target, never a flip: a mixed selection
        // ends uniform instead of inverting. The re-check keeps a stale menu
        // (state changed behind it) from rewriting what already matches, and
        // the whole set is one commitMutationGroup, so one undo reverts it.
        const mutations: Mutation[] = []
        for (const partId of targets.parts) {
          const shown = effectiveVisibleParts === undefined || effectiveVisibleParts.has(partId)
          if (shown !== visible) mutations.push({ type: 'set_body_visibility', bodyId: partId, visible })
        }
        for (const featureId of targets.features) {
          const feature = features.find(f => f.id === featureId)
          const shown = feature?.suppressed === true
            ? feature.visible !== false
            : visibleFeaturesWithEdit.has(featureId)
          if (shown !== visible) mutations.push({ type: 'set_feature_visibility', featureId, visible })
        }
        if (mutations.length > 0) commitMutationGroup(mutations)
        setContextMenu(null)
      },
      onNewSketchOnPlane: handleNewSketchOnPlane,
      onOpenDeriveSource: (featureId, docId) => {
        handleOpenDeriveSource(featureId, docId)
        setContextMenu(null)
      },
      onRelinkDerive: (featureId) => {
        handleDeriveRelink(featureId)
        setContextMenu(null)
      },
      onSetSheetView: (featureId, view) => {
        handleMutation({ type: 'set_sheet_view', featureId, view })
        setContextMenu(null)
      },
      onFreezeProjection: (mode, targets) => {
        // The command is selection-driven, so land the picked target first and
        // then dispatch: no hover is needed once the menu item fires.
        useSketchEditorStore.getState().setNormalSelection(new Set(targets))
        executeCommand('freeze_projection', { mode })
        setContextMenu(null)
      },
      onToggleConstraintDriven: (featureId, constraintId, driven) => {
        if (!driven) {
          const resolvedKinds = resolvedKindsOfSketch(solveResults?.[featureId]?.solved)
          const projectionMembers = solveResults?.[featureId]?.projection_members
          // A face projection's members are solve-time rows, not document rows.
          // The probe needs them to lower a constraint naming a derived member;
          // without them it would call the add dropped and allow the un-drive.
          const derivedMembers = projectionMembers === undefined
            ? undefined
            : Object.values(projectionMembers).flatMap(report => report.entities)
          const decision = decideUnDrive(docRef.current, featureId, constraintId, resolvedKinds, derivedMembers, solveResults)
          if (!decision.allowed) {
            toast.reject(decision.reason!)
            setContextMenu(null)
            return
          }
        }
        // The applier stores the number the label shows. Passing an angle's
        // raw theta here would restate a supplement-wedge row as its other
        // pair's number.
        const render = solveResults[featureId]?.constraints?.[constraintId]?.render
        const value = render === undefined ? undefined : displayedDimensionValue(render) ?? undefined
        handleMutation({
          type: 'set_constraint_driven', featureId, constraintId, driven,
          ...(value !== undefined && { value }),
        })
        setContextMenu(null)
      },
    }
    const { items } = buildContextMenu(input, callbacks)
    setContextMenu({ position: pos, items })
  }, [handleRebuild, handleRemoveDanglingContent, toggleSuppression, applySuppression, handleExitSketch,
    handleDeleteFeature, handleDeleteSelectedFeatures, handleAddFeature, handleNormalTo,
    handleNewSketchOnPlane, handleOpenDeriveSource, handleDeriveRelink, features, visibleFeaturesWithEdit, activeSketchFeatureId, partLabels, hasDanglingContent, bodies,
    effectiveVisibleParts, viewportRef, handleSetPartColorPopover, handleMutation, commitMutationGroup,
    solveResults, docRef, toast])

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      if (e.key !== 'F2' && e.code !== 'F2') return
      // The debug panel is open to whoever is running the app -- it is their own
      // machine and their own documents, so there is nobody to withhold it from.
      e.preventDefault()
      setDebugOpen(prev => !prev)
    }
    window.addEventListener('keydown', handleKeyPress)
    return () => window.removeEventListener('keydown', handleKeyPress)
  }, [])

  const partEditorCallbacks = useMemo(() => ({
    onToggleSelect: toggleNormalSelection,
    onEnterEditSketch: enterEditSketch,
    onExitEditSketch: exitEditSketch,
    onEnterEditFeature: enterEditFeature,
    onExitEditFeature: exitEditFeature,
    onEditCommit: commitEditFeature,
    onEditCancel: cancelEditFeature,
    onToggleVisibility: toggleVisibility,
    onToggleSuppression: toggleSuppression,
    onRightClick: handleRightClick,
    onRename: handleFeatureRename,
    onRequestRename: setRenameTarget,
    onMutation: handleMutation,
    onMutationBatch: commitMutationGroup,
    onSetRollbackPosition: handleUserRollbackChange,
    onRebuild: handleClearCacheAndRebuild,
    onDeriveRelink: handleDeriveRelink,
    onOpenDeriveSource: handleOpenDeriveSource,
  }), [toggleNormalSelection, enterEditSketch, exitEditSketch,
    enterEditFeature, exitEditFeature, commitEditFeature, cancelEditFeature,
    toggleVisibility, toggleSuppression, handleRightClick, handleFeatureRename,
    handleMutation, commitMutationGroup, handleUserRollbackChange,
    handleClearCacheAndRebuild, handleDeriveRelink, handleOpenDeriveSource])

  // A refused document has no panels to show: the editor shell (title,
  // breadcrumb, save and clone) still mounts, and the one FailurePanel dialog
  // carries the refusal and the raw text. The document panels stay out, so the
  // editor does not look live over a document it never loaded. A store read
  // failure has no structured report and no bytes, but it is the same fatal:
  // there is no document to edit.
  const documentFailure = loadFailure
    ?? (error !== null && doc === null
      ? { docName: '', field: 'document', message: error }
      : null)
  const toolbar = (
    <PartToolbar
      docName={documentFailure?.docName || docName}
      onRename={(name) => renameDoc(uuid!, name)}
      handleSave={handleSave}
      handleClone={handleClone}
      onImport={handleImportStep}
      onExport={handleExportStep}
      rightContent={
        <>
          <button
            className={`toolbar-btn ${debugOpen ? 'active' : ''}`}
            aria-label="Toggle debug panel"
            title="Toggle debug panel (F2)"
            onClick={() => setDebugOpen(v => !v)}
          >
            <span className="material-icons-outlined">terminal</span>
          </button>
        </>
      }
    />
  )

  if (documentFailure) {
    return (
      <CommandRegistryProvider value={commandRegistry}>
        <div className="document-viewer">
          {toolbar}
          <FailureDialog
            scope="document"
            failure={documentFailure}
            onClose={() => { setLoadFailure(null); setError(null) }}
            onBack={() => navigate(workspaceId ? `/workspaces/${workspaceId}` : '/workspaces')}
          />
        </div>
      </CommandRegistryProvider>
    )
  }

  const BridgeConnect = bridgeMount?.Component ?? null
  return (
    <CommandRegistryProvider value={commandRegistry}>
    <div className="document-viewer">
      {toolbar}
      {BridgeConnect !== null && bridgeMount !== null && (
        <BridgeConnect
          state={bridgeState}
          onConnect={bridgeMount.connect}
          onDisconnect={bridgeMount.disconnect}
        />
      )}
      {/* Below the shell on purpose: a throw in the editor body must leave the
          title, the breadcrumb and the way out standing. */}
      <EditorErrorBoundary scope="editor" subject="part editor">

      {/* One provider for both overlays and the editor chrome between them:
          the part panels and the toolbar all answer the same callbacks. */}
      <PartEditorProvider value={partEditorCallbacks}>
        <PartEditorPanel
          mode={mode}
          setMode={chooseMode}
          isAutomatic={isAutomatic}
          loading={loading}
          planeSelectionFeatureId={planeSelectionFeatureId}
          handleAddFeature={handleAddFeature}
          onToggleFlatView={handleToggleFlatView}
          handleOpenDerivePicker={handleOpenDerivePicker}
          canAddSheetEnd={hasTrackedSheet}
          canToggleFlatView={hasTrackedSheet}
          sheetGate={sheetGate}
          handleAddSketch={handleAddSketch}
          handleAddPlane={handleAddPlane}
          handleImportDxf={handleImportDxf}
          canImportDxf={activeSketchFeatureId !== undefined}
          viewportRef={viewportRef}
          handleRightClick={handleRightClick}
          viewportReadout={
            <MeasurementDisplay sketch={measurementSketch} measurementIcon={measurementIcon} solveResults={solveResults} parts={bodies} lengthUnit={lengthUnitOf(doc?.length_unit)} generation={measureGeneration} measureSet={measureSet} />
          }
          viewportViewOptions={
            <>
              <SectionCornerButton />
              <ViewOptionsButton
                show={viewShowStates}
                onToggleShow={handleToggleShowGroup}
                lengthUnit={doc ? lengthUnitOf(doc.length_unit) : undefined}
                onSetLengthUnit={handleSetLengthUnit}
              />
            </>
          }
          rightPanel={
            <PartDebugPanel debugOpen={debugOpen} />
          }
          leftOverlay={<PartDocumentPanel />}
          rightOverlay={(
            <div className="right-overlay-stack">
              <FeatureEditPanel />
              {/* The sheet card, after the feature card: shown for the sheet
                  the open feature backs, or with no editor open the tracked
                  body the selection names. */}
              <SheetBendTablePanel />
              {/* Its own card: the section is viewer state, so it stays open
                  and independent while a feature editor is open beside it. */}
              <SectionPanel pick={<SectionPartPick />} lengthUnit={lengthUnitOf(doc?.length_unit)} />
              <BugReportPanel canPick />
            </div>
          )}
        />
      </PartEditorProvider>

      {contextMenu && (
        <TileMenu
          items={contextMenu.items}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
        />
      )}
      <RenameDialog
        isOpen={renameTarget !== null}
        title={renameTarget?.kind === 'body'
          ? 'Rename Part'
          : renameIsVariable ? 'Rename Expression' : 'Rename Feature'}
        currentName={renameTarget?.currentName ?? ''}
        validate={renameFeatureId !== null && renameIsVariable
          ? name => variableRenameProblem(features, renameFeatureId, name)
          : undefined}
        normalize={renameIsVariable ? variableNameInput : undefined}
        onRename={handleRenameConfirm}
        onCancel={() => setRenameTarget(null)}
      />
      <RenameDialog
        isOpen={cloneName !== null}
        title="Clone Document"
        label="New name"
        icon="content_copy"
        confirmLabel="Clone"
        currentName={cloneName ?? ''}
        onRename={handleCloneConfirm}
        onCancel={() => setCloneName(null)}
      />
      <DxfLayerDialog
        isOpen={dxfChooser !== null}
        fileName={dxfChooser?.fileName ?? ''}
        layers={dxfChooser?.options ?? []}
        onImport={handleDxfLayers}
        onCancel={() => setDxfChooser(null)}
      />
      <PartColorPopover
        popover={partColorPopover}
        onColorSet={handlePartColor}
        onTransparencySet={handlePartTransparency}
        onMetalnessSet={handlePartMetalness}
        onRoughnessSet={handlePartRoughness}
        onTransmissionSet={handlePartTransmission}
        onFinishSet={handlePartFinish}
        onCancel={handleColorCancel}
        onApply={handleColorApply}
      />
      <PartExportImport ref={exportImportRef} uuid={uuid!} onSetLengthUnit={handleSetLengthUnit} />
      <DocumentPicker
        isOpen={derivePicker !== null}
        title={derivePicker?.mode === 'relink' ? 'Relink source part' : 'Derive part'}
        confirmLabel={derivePicker?.mode === 'relink' ? 'Relink' : 'Derive'}
        selfUuid={uuid ?? ''}
        hideSelf={false}
        session={workspaceSession}
        entries={deriveEntries}
        refreshing={deriveEntriesRefreshing}
        listError={deriveEntriesError}
        onRefresh={handleDerivePickerRefresh}
        sourceKinds={['part']}
        disabledReasonFor={docId => sourceRefusal('derive', uuid ?? '', docId, deriveGraph)}
        onClose={() => setDerivePicker(null)}
        onPick={sourceId => { void handleDerivePick(sourceId) }}
      />
      <MessageDialog
        isOpen={messageDialog !== null}
        title={messageDialog?.title ?? ''}
        message={messageDialog?.message ?? ''}
        variant={messageDialog?.variant ?? 'info'}
        onClose={() => setMessageDialog(null)}
      />
      </EditorErrorBoundary>
    </div>
    </CommandRegistryProvider>
  )
}
