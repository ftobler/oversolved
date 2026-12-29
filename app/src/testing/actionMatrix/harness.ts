// The headless harness behind one action-matrix entry: a fresh DocSession over
// a corpus document, the real part command table registered against the real
// stores, and a PartCommandContext whose callbacks perform the same session
// calls Part.tsx's handlers do. Nothing here calls a mutation handler or a
// spec body directly: every entry goes registry.execute -> spec.run -> context
// callback -> DocSession, the path a user's click or keypress takes.
//
// The page callbacks that need solved bodies or React lifecycle (the 3D half
// of delete_selected, the add-feature edit-session wrapper) are bounded to the
// document-only equivalent, with the divergence named at each callback. The
// matrix targets come from the document itself, so body picks cannot occur.
import type { PartDoc, PartFeature, Mutation, Sketch, SketchData } from '@/types/cad'
import { createDocSession, type DocSession, type EditorFacts } from '@/session/DocSession'
import type { SolveScheduler } from '@/session/SolveScheduler'
import type { DirtyFacts } from '@/session/dirty'
import type { Result, SessionFailure } from '@/session/result'
import { CommandRegistry, type CommandResult } from '@/utils/core/commandSpec'
import type { CommandName } from '@/utils/core/commandNames'
import {
  PART_COMMAND_SPECS,
  getSketchState,
  type PartCommandContext,
  type PartCommandSpec,
  type ShowMessagePayload,
} from '@/pages/commandEntries'
import { useEditorState } from '@/hooks/useEditorState'
import { clearSketchCallbacks, setSketchCallback, useSketchUiStore } from '@/stores/sketchEditorStore'
import { sketchOwnedDeleteTargets, deleteMutationFor } from '@/stores/editorState'
import { randomId } from '@/utils/yamlMutations/helpers'
import { initializeTools } from '@/tools'
import type { MatrixTarget } from './corpus'

// The canonical wipes, not a hand-listed copy: the helper in
// stores/__tests__/helpers imports vitest at module top (so vite-node cannot
// load it), and hand-listing fields is what let the two lists drift.
function resetMatrixStores(): void {
  useEditorState.getState().resetTransientState()
  useSketchUiStore.getState().resetTransientState()
  clearSketchCallbacks()
}

// The solver the session schedules into: the fake one from the session suites,
// or the real solveLocally-backed one. Same shape as the fuzz driver's.
export interface MatrixSolver {
  scheduler: SolveScheduler<PartDoc>
  settle(): void
}

export interface MatrixHarness {
  session: DocSession
  registry: CommandRegistry<PartCommandContext>
  // Every showMessage the run produced, in order: the long-explanation modal
  // notices (a constraint not yet implemented), not a refusal sink.
  messages: ShowMessagePayload[]
  // Every reject the run produced, in order: the action refusals (a refused
  // constraint, mirror, fillet or pattern), which the classifier reads as the
  // entry's refusal.
  refusals: string[]
  // Session failures observed on the sketch mutation seam. The UI surfaces
  // these through failLoud (a throw in test mode, a warning in dev), which the
  // matrix cannot use: the regeneration script runs through vite-node
  // (MODE=development) while the suites run through vitest (MODE=test), and a
  // mode-dependent handler would make the committed baseline depend on how it
  // was generated. Recording the Result keeps both runs identical; the runner
  // turns the first failure into a failed entry, so a store-driven command
  // cannot hide a failed mutation behind the ok its body returns.
  mutationFailures: SessionFailure[]
  // The exact callbacks the store seam is wired to, exposed so the contract
  // test can drive the failure path without a corpus row.
  handleMutation(mutation: Mutation): Result
  handleMutationBatch(mutations: Mutation[]): Result
  // Registers a spec after the real table (used by the contract-test seam).
  register(spec: PartCommandSpec): void
  // Runs one command and settles the session: fake schedulers have to flush,
  // real ones settle on their own, so this is the one await point per entry.
  run(command: CommandName, params?: unknown): Promise<CommandResult>
  dispose(): void
}

// Installs the target's selection into the real stores, exactly the state the
// UI would hold when the user's click precedes the command. entityKindMap is
// populated for the whole document because applyConstraint reads kinds for the
// selected entity ids.
export function installTarget(spec: PartDoc, target: MatrixTarget): void {
  const entityKindMap: Record<string, string> = {}
  const constructionEntityKeys = new Set<string>()
  for (const feature of spec.features ?? []) {
    if (feature.kind !== 'sketch') continue
    for (const entity of feature.entities ?? []) {
      entityKindMap[`entity:${feature.id}:${entity.id}`] = entity.kind
      if (entity.construction === true) constructionEntityKeys.add(`entity:${feature.id}:${entity.id}`)
    }
  }
  useEditorState.setState({
    normalSelection: target.kind === 'none' ? new Set<string>() : new Set<string>(target.selection ?? [target.id]),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    activeFeatureId: target.featureId,
    entityKindMap,
    constructionEntityKeys,
  })
}

export function createMatrixHarness(spec: PartDoc, solver: MatrixSolver): MatrixHarness {
  // A fresh tool registry and a store reset per entry: a command leaving the
  // mode stack or a callback behind must not leak into the next entry.
  initializeTools()
  resetMatrixStores()
  const initialDoc = structuredClone(spec)
  const cell: { current: PartDoc | null } = { current: initialDoc }
  const facts: EditorFacts = {
    editingFeatureId: null,
    // The page syncs the rollback bar from the loaded doc (syncRollbackFromDoc),
    // so a mutation's mirror writes back the doc's own position.
    rollbackPosition: initialDoc.rollback ?? null,
  }
  const dirty: DirtyFacts = { dirty: false, saves: 0, savedHash: null }
  const solveResults: { current: Record<string, SketchData> } = { current: {} }
  const session = createDocSession({
    cloneDoc: doc => structuredClone(doc),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve: solver.scheduler,
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => ({ editingFeatureId: facts.editingFeatureId, rollbackPosition: facts.rollbackPosition }),
    dirtyFacts: () => dirty,
  })

  // The sketch store's mutation seam, the same registration Part.tsx performs
  // on mount; a store-driven command body (constraints, offset, delete) lands
  // through here. Part.tsx's handleMutation reports a non-ok Result through
  // failLoud; the harness records it instead (see mutationFailures) so vitest
  // and the vite-node regeneration script classify a run identically.
  const mutationFailures: SessionFailure[] = []
  const record = (result: Result): Result => {
    if (!result.ok) mutationFailures.push(result)
    return result
  }
  const handleMutation = (mutation: Mutation): Result => record(session.execute(mutation))
  const handleMutationBatch = (mutations: Mutation[]): Result => record(session.executeGroup(mutations))
  setSketchCallback('onMutation', handleMutation)
  setSketchCallback('onMutationBatch', ms => { handleMutationBatch(ms) })
  setSketchCallback('onRebuild', () => {})
  setSketchCallback('onExitSketch', () => {})
  setSketchCallback('getSketch', featureId => {
    const feature = cell.current?.features?.find(f => f.id === featureId)
    return feature?.kind === 'sketch' ? feature as unknown as Sketch : null
  })
  // The delete action's freeze route reads the live doc and the solved member
  // rows through the same ports usePartDoc registers in the app.
  setSketchCallback('getDoc', () => cell.current)
  setSketchCallback('getProjectionMembers', featureId =>
    (solveResults.current[featureId]?.projection_members ?? null))
  setSketchCallback('getProjectedSources', featureId => {
    const feature = cell.current?.features?.find(f => f.id === featureId)
    if (feature?.kind !== 'sketch') return null
    const kinds = new Map((feature.entities ?? []).map(e => [e.id, e.kind]))
    const out = []
    for (const c of feature.constraints ?? []) {
      if (c.kind !== 'projection' || typeof c.target !== 'string') continue
      const entityId = c.target.startsWith('$') ? c.target.slice(1) : c.target
      out.push({ source: c.source, entityId, kind: kinds.get(entityId) ?? null })
    }
    return out
  })
  setSketchCallback('beginPlacement', (opts) => {
    const opened = session.begin('placement', opts?.adopt !== undefined ? { adopt: opts.adopt } : {})
    return opened.ok ? opened.id : null
  })
  setSketchCallback('commitPlacement', () => {
    const placement = session.transactions().find(txn => txn.kind === 'placement')
    if (placement) session.commit(placement.id)
  })
  setSketchCallback('cancelPlacement', () => {
    const placement = session.transactions().find(txn => txn.kind === 'placement')
    if (placement) session.cancel(placement.id)
  })

  const messages: ShowMessagePayload[] = []
  const refusals: string[] = []
  const features = (): PartFeature[] => cell.current?.features ?? []

  // Part.tsx's handleDeleteSelectedFeatures without solved bodies: the doc-only
  // target set never contains a body pick, so the 3D branch collapses to the
  // feature deletes the tree performs; a sketch selection keeps the store's own
  // deleteSelected. The mixed selection is still one executeGroup, one undo
  // entry, as the page folds it.
  const deleteSelectedFeatures = (): void => {
    const store = useEditorState.getState()
    const selection = store.normalSelection
    const featureDeletes: Mutation[] = []
    for (const id of selection) {
      if (!id.startsWith('@') || id.startsWith('@builtin_')) continue
      const ref = id.slice(1)
      if (features().some(f => f.id === ref)) featureDeletes.push({ type: 'delete_feature', featureId: ref })
    }
    const sketchDelete = sketchOwnedDeleteTargets(selection, store.activeFeatureId)
    if (featureDeletes.length > 0) {
      const group: Mutation[] = sketchDelete.length > 0
        ? [deleteMutationFor(store.activeFeatureId, sketchDelete).mutation, ...featureDeletes]
        : featureDeletes
      session.executeGroup(group)
      store.clearSelectionAfterDelete()
      return
    }
    store.deleteSelected()
  }

  // Part.tsx's handleAddFeature minus the React lifecycle (edit-session open,
  // rollback and pick-field staging): the document effect is the same mutation
  // with a freshly minted id and the same label shape. One deliberate
  // difference: the page seeds `operation: new` for the first extrude of an
  // empty part, while this harness has no solved body store to decide that
  // from; Part.commandIntegration.test.tsx covers the seed.
  const addFeature = (kind: string, extra?: Record<string, unknown>): Result => {
    const featureId = randomId(18)
    const label = `${kind} ${(features()?.length ?? 0) + 1}`
    return session.execute({ type: `add_${kind}`, featureId, label, ...extra } as Mutation)
  }

  const context: PartCommandContext = {
    editor: 'part',
    session,
    state: getSketchState,
    undo: () => { session.undo() },
    redo: () => { session.redo() },
    deleteSelectedFeatures,
    toggleSketchPlaneVisibility: () => { session.execute({ type: 'toggle_sketch_plane_visibility' }) },
    togglePlaneVisibility: () => { session.execute({ type: 'toggle_plane_visibility' }) },
    // Camera-only and there is no camera here: the sweep sees it run and write
    // nothing.
    homeView: () => {},
    toggleSheetView: () => {
      const starts = (features() ?? []).filter(f => f.kind === 'sheet_metal_start')
      if (starts.length !== 1) {
        return { ok: false, code: 'unsupported', message: 'no single sheet to toggle flat view' }
      }
      const start = starts[0] as { id: string; sheet_view?: string }
      session.execute({
        type: 'set_sheet_view', featureId: start.id, view: start.sheet_view === 'flat' ? 'folded' : 'flat',
      })
    },
    projectSelection: () => false,
    openDerivePicker: () => {},
    addFeature,
    reject: message => { refusals.push(message) },
    showMessage: payload => { messages.push(payload) },
  }

  const registry = new CommandRegistry<PartCommandContext>(() => context)
  for (const commandSpec of PART_COMMAND_SPECS) registry.register(commandSpec)

  return {
    session,
    registry,
    messages,
    refusals,
    mutationFailures,
    handleMutation,
    handleMutationBatch,
    register(spec) {
      registry.register(spec)
    },
    async run(command, params) {
      const result = registry.execute(command, params)
      solver.settle()
      await session.idle()
      return result
    },
    dispose() {
      clearSketchCallbacks()
      useSketchUiStore.getState().resetTransientState()
    },
  }
}
