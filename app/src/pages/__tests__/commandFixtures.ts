import { CommandRegistry } from '@/utils/core/commandSpec'
import { clearEditorCommandRegistry, setEditorCommandRegistry } from '@/hooks/commandRegistry'
import { getSketchState, PART_COMMAND_SPECS, type PartCommandContext } from '@/pages/commandEntries'
import { ASSEMBLY_COMMAND_SPECS, type AssemblyCommandContext } from '@/session/assemblyCommandSpecs'
import { DRAWING_COMMAND_SPECS, type DrawingCommandContext } from '@/session/drawingCommandSpecs'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingDoc } from '@/types/generated/drawing'
import { okResult } from '@/session/result'
import type { DocSession } from '@/session/DocSession'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useAssemblyStore } from '@/stores/assemblyStore'

// Fixture contexts and registries for the command-table suites. The part
// context reads the real L2 stores (they run headless), so command bodies are
// exercised against real state; the assembly context is all stubs, since the
// page's wiring is callbacks only.

export function partContext(overrides: Partial<PartCommandContext> = {}): PartCommandContext {
  return {
    editor: 'part',
    session: null,
    state: getSketchState,
    undo: () => {},
    redo: () => {},
    deleteSelectedFeatures: () => {},
    toggleSketchPlaneVisibility: () => {},
    togglePlaneVisibility: () => {},
    homeView: () => {},
    toggleSheetView: () => {},
    projectSelection: () => false,
    openDerivePicker: () => {},
    addFeature: () => null,
    showMessage: () => {},
    reject: () => {},
    ...overrides,
  }
}

export function assemblyContext(overrides: Partial<AssemblyCommandContext> = {}): AssemblyCommandContext {
  const context: AssemblyCommandContext = {
    editor: 'assembly',
    runOperation: () => {},
    undo: () => {},
    redo: () => {},
    deleteSelected: () => {},
    cancelEdit: () => {},
    homeView: () => {},
    openInsertPart: () => {},
    openPartArray: () => {},
    // Through the assembled context, so an overridden runOperation sees it.
    insertPart: part => { context.runOperation('add_part', part) },
    openExport: () => {},
    mintMateId: () => 'mate-new',
    closeOpenEditor: () => {},
    onMateInserted: () => {},
    deleteSubject: () => {},
    manipulationLive: () => false,
    cancelManipulation: () => {},
    undoDepth: () => 0,
    redoDepth: () => 0,
    ...overrides,
  }
  return context
}

// A part context whose undo/redo availability comes from the store mirror the
// toolbars render from (the production page reads the session). Standalone
// toolbar tests seed the mirror and expect the enabled verdicts to follow.
export function sessionBackedPartContext(overrides: Partial<PartCommandContext> = {}): PartCommandContext {
  const session = {
    historyEntries: () => ({
      undo: usePartEditorStore.getState().undoStack,
      redo: usePartEditorStore.getState().redoStack,
    }),
    canUndo: () => usePartEditorStore.getState().undoStack.length > 0,
    canRedo: () => usePartEditorStore.getState().redoStack.length > 0,
  } as unknown as DocSession
  return partContext({ session, ...overrides })
}

export function storeBackedAssemblyContext(overrides: Partial<AssemblyCommandContext> = {}): AssemblyCommandContext {
  return assemblyContext({
    undoDepth: () => useAssemblyStore.getState().undoStack.length,
    redoDepth: () => useAssemblyStore.getState().redoStack.length,
    ...overrides,
  })
}

const DRAWING_DOC: DrawingDoc = {
  oversolved: 1,
  kind: 'drawing',
  features: [
    { id: 's1', kind: 'sheet', sheet: { size: 'A3', orientation: 'landscape', scale: [1, 1], title_block: { title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '', surface_finish: '', drawn_by: '', checked_by: '', approved_by: '' } } },
    { id: 'v1', kind: 'base_view', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] } },
  ],
}

function drawingSession(): DrawingSession {
  return {
    handle: {},
    version: () => 0,
    doc: () => DRAWING_DOC,
    subscribe: () => () => {},
    execute: () => okResult(['new-id']),
    begin: () => ({ ...okResult(), id: 'txn' }),
    preview: () => okResult(),
    commit: () => okResult(),
    cancel: () => okResult(),
    undo: () => true,
    redo: () => true,
    canUndo: () => true,
    canRedo: () => true,
    history: () => ({ undo: [], redo: [] }),
    openEdit: () => ({ ...okResult(), id: 'edit' }),
    commitEdit: () => okResult(),
    cancelEdit: () => okResult(),
    beginPreview: () => ({ ...okResult(), id: 'preview' }),
    commitPreview: () => okResult(),
    cancelPreview: () => okResult(),
    dispose: () => {},
  } as unknown as DrawingSession
}

export function drawingContext(overrides: Partial<DrawingCommandContext> = {}): DrawingCommandContext {
  return {
    editor: 'drawing',
    session: drawingSession(),
    doc: DRAWING_DOC,
    parts: [{ id: 'part-1', name: 'Bracket' }],
    selection: ['v1'],
    selectedFeature: null,
    sheetId: 's1',
    fromTaken: () => false,
    onExportSvg: () => {},
    onFit: () => {},
    startProjectedView: () => {},
    startSectionView: () => {},
    startDetailView: () => {},
    startLocalCut: () => {},
    startNote: () => {},
    startText: () => {},
    startDimension: () => {},
    startCentreMark: () => {},
    cancelEdit: () => {},
    deleteSelected: () => {},
    onSheetAdded: () => {},
    ...overrides,
  }
}

export function drawingRegistry(context: DrawingCommandContext = drawingContext()): CommandRegistry<DrawingCommandContext> {
  const registry = new CommandRegistry<DrawingCommandContext>(() => context)
  for (const spec of DRAWING_COMMAND_SPECS) registry.register(spec)
  return registry
}

const DRAWING_PARAMS: Readonly<Record<string, unknown>> = {
  add_base_view: {
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' },
    at: [120, 80],
  },
  add_projected_view: { parent: 'v1', from: 'right', offset: 60 },
  add_note: { attach: { view: '@v1' }, at: [0, -20], text: 'NOTE', leader: { at: [0, 0] } },
  add_text: { attach: { view: '@v1' }, at: [0, -20], text: 'TEXT' },
  export_svg: 's1',
}

export function minimalDrawingParams(name: string): unknown {
  return DRAWING_PARAMS[name]
}

export function partRegistry(context: PartCommandContext = partContext()): CommandRegistry<PartCommandContext> {
  const registry = new CommandRegistry<PartCommandContext>(() => context)
  for (const spec of PART_COMMAND_SPECS) registry.register(spec)
  return registry
}

export function assemblyRegistry(context: AssemblyCommandContext = assemblyContext()): CommandRegistry<AssemblyCommandContext> {
  const registry = new CommandRegistry<AssemblyCommandContext>(() => context)
  for (const spec of ASSEMBLY_COMMAND_SPECS) registry.register(spec)
  return registry
}

// Installs the registry as the module-level part table, the way a mounted page
// does, so executeCommand/dispatchKey resolve to the real specs.
export function installPartRegistry(context: PartCommandContext = partContext()): { registry: CommandRegistry<PartCommandContext>; uninstall: () => void } {
  const registry = partRegistry(context)
  setEditorCommandRegistry('part', registry)
  return { registry, uninstall: () => clearEditorCommandRegistry('part', registry) }
}

// The minimal well-formed payload per command. Commands with no params are
// absent: execute passes undefined and noParams accepts it.
const PART_PARAMS: Readonly<Record<string, unknown>> = {
  apply_offset: { distance: 5 },
  fillet_corners: { radius: 5 },
  pattern_entities: { count: 3, pitch: 10 },
  freeze_projection: { mode: 'fixed' },
}

const ASSEMBLY_PARAMS: Readonly<Record<string, unknown>> = {
  add_part: { docId: 'part-1', docRev: 1, partId: 'body_1' },
  duplicate_part: 'handle-1',
  align_part: { handle: 'handle-1' },
  delete_part: 'handle-1',
  set_part_visible: { handle: 'handle-1', visible: true },
  // The origin is never toggleable; a plane keeps this fixture's success path.
  set_builtin_visible: { id: 'AssemblyTop', visible: true },
  set_part_fixed: { handle: 'handle-1', fixed: true },
  set_part_fixed_oneshot: { handle: 'handle-1', fixed: false },
  set_part_position: { handle: 'handle-1', pos: { tx: 0, ty: 0, tz: 0 } },
  set_part_rotation: { handle: 'handle-1', euler: { rx: 0, ry: 0, rz: 0 } },
  set_part_doc: { handle: 'handle-1', docId: 'part-1', partId: 'body_2' },
  delete_mate: 'mate-1',
  update_mate: { id: 'mate-1', patch: { flip: true } },
  reorder_part: { movingHandle: 'handle-1', beforeHandle: null },
  reorder_mate: { movingId: 'mate-1', beforeId: null },
  rename_mate: { id: 'mate-1', label: null },
}

export function minimalPartParams(name: string): unknown {
  return PART_PARAMS[name]
}

export function minimalAssemblyParams(name: string): unknown {
  return ASSEMBLY_PARAMS[name]
}
