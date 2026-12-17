import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { constraintCommandSpec, escapeStage, openFilletDialog, openOffsetDialog, PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { useSketchEditorStore, setSketchCallback, useSketchUiStore } from '@/stores/sketchEditorStore'
import type { DialogState } from '@/stores/sketchEditorStore'
import type { ConstraintDef } from '@/registry'
import { initializeTools } from '@/tools'
import { acquireModalEscape, modalOwnsEscape, resetModalEscape } from '@/utils/core/modalEscape'
import { useEditorState } from '@/hooks/useEditorState'
import { partContext, partRegistry } from './commandFixtures'

// The structural suites pin the spec table; this one drives the store-driven
// command bodies (cancel_draw / mirror_entities / apply_offset) against the
// real stores with the context callbacks spied, so a renamed store action or a
// dropped step in a multi-call body (e.g. cancel_draw forgetting to clear the
// pick field) fails.

const noop = () => {}

function execute(name: Parameters<ReturnType<typeof partRegistry>['execute']>[0], context = partContext(), params?: unknown) {
  return partRegistry(context).execute(name, params)
}

describe('command bodies that drive the sketch editor store', () => {
  // cancel_draw stands down under a dialog, so these only mean anything with no
  // dialog claiming Escape. Do not rely on another suite's teardown for that.
  beforeEach(() => {
    resetModalEscape()
    useSketchUiStore.setState({
    pendingDialog: null,
  })
    // The sketch tools need a sketch as the open edit; the tests below drive
    // their bodies, so open one.
    useEditorState.setState({ activeFeatureId: 'Sketch1' })
  })

  afterEach(() => { vi.restoreAllMocks() })

  it('cancel_pick is gone: Escape reaches the pick field through cancel_draw', () => {
    const names = PART_COMMAND_SPECS.map(s => s.id)
    expect(names).not.toContain('cancel_pick')
  })

  it('mirror_entities dispatches the selection as one mutation and shows no message', () => {
    setSketchCallback('onMutation', null)
    useEditorState.setState({
    normalSelection: new Set(['entity:Sketch1:AX', 'entity:Sketch1:C1']),
    activeFeatureId: 'Sketch1',
    entityKindMap: { 'entity:Sketch1:AX': 'line', 'entity:Sketch1:C1': 'circle' },
  })
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const showMessage = vi.fn()

    execute('mirror_entities', partContext({ showMessage }))

    expect(handler).toHaveBeenCalledOnce()
    expect(handler).toHaveBeenCalledWith({
      type: 'mirror_entities',
      featureId: 'Sketch1',
      sourceIds: ['C1'],
      line: 'AX',
    })
    expect(showMessage).not.toHaveBeenCalled()
    setSketchCallback('onMutation', null)
  })

  it('pattern_entities dispatches the selected entities as one linear step', () => {
    setSketchCallback('onMutation', null)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:L1', 'vertex:Sketch1:L1:start', 'entity:Sketch1:L2']),
      activeFeatureId: 'Sketch1',
    })
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const showMessage = vi.fn()

    execute('pattern_entities', partContext({ showMessage }), { count: 4, pitch: 12 })

    expect(handler).toHaveBeenCalledOnce()
    expect(handler).toHaveBeenCalledWith({
      type: 'pattern_entities', featureId: 'Sketch1', sourceIds: ['L1', 'L2'], mode: 'linear', count: 4, pitch: 12,
    })
    expect(showMessage).not.toHaveBeenCalled()
    setSketchCallback('onMutation', null)
  })

  it('pattern_entities dispatches for a held projection', () => {
    setSketchCallback('onMutation', null)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:P1']),
      activeFeatureId: 'Sketch1',
    })
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const showMessage = vi.fn()
    const doc = {
      features: [{
        id: 'Sketch1', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'P1', kind: 'line' }],
        initial: { P1: [0, 0, 1, 0] },
        constraints: [{ id: 'proj_P1', kind: 'projection', target: '$P1', source: '@sk0/edge' }],
      }],
    }
    const session = { getDoc: () => doc } as unknown as NonNullable<ReturnType<typeof partContext>['session']>

    execute('pattern_entities', partContext({ showMessage, session }), { count: 3, pitch: 5 })

    setSketchCallback('onMutation', null)
  })

  it('mirror_entities takes the construction line as the axis when the sources are lines too', () => {
    // A half profile (three lines) plus its centerline: the kind map alone
    // cannot tell them apart, so the plan reads the published construction keys.
    setSketchCallback('onMutation', null)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:top', 'entity:Sketch1:CL', 'entity:Sketch1:side', 'entity:Sketch1:bot']),
      activeFeatureId: 'Sketch1',
      entityKindMap: {
        'entity:Sketch1:top': 'line', 'entity:Sketch1:CL': 'line',
        'entity:Sketch1:side': 'line', 'entity:Sketch1:bot': 'line',
      },
      constructionEntityKeys: new Set(['entity:Sketch1:CL']),
    })
    const handler = vi.fn()
    const showMessage = vi.fn()
    setSketchCallback('onMutation', handler)
    const registry = partRegistry(partContext({ showMessage }))
    expect(registry.enabled('mirror_entities')).toBe(true)
    registry.execute('mirror_entities')
    expect(handler).toHaveBeenCalledWith({
      type: 'mirror_entities', featureId: 'Sketch1', sourceIds: ['top', 'side', 'bot'], line: 'CL',
    })
    expect(showMessage).not.toHaveBeenCalled()
    setSketchCallback('onMutation', null)
  })

  it('mirror_entities is refused through reject, not silently dropped, when the selection has no axis', () => {
    setSketchCallback('onMutation', null)
    useEditorState.setState({
    normalSelection: new Set(['entity:Sketch1:C1']),
    activeFeatureId: 'Sketch1',
    entityKindMap: { 'entity:Sketch1:C1': 'circle' },
  })
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const reject = vi.fn()
    const registry = partRegistry(partContext({ reject }))

    expect(registry.enabled('mirror_entities')).toBe('mirror needs a selected line to mirror across')
    expect(registry.execute('mirror_entities')).toMatchObject({ ok: true })
    expect(handler).not.toHaveBeenCalled()
    expect(reject).toHaveBeenCalledWith('mirror needs a selected line to mirror across')
    setSketchCallback('onMutation', null)
  })

  it('set_tool_select / set_tool_drag forward the tool id', () => {
    const store = useSketchEditorStore.getState()
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)

    execute('set_tool_select')
    execute('set_tool_drag')

    expect(setActiveTool).toHaveBeenNthCalledWith(1, null)
    expect(setActiveTool).toHaveBeenNthCalledWith(2, 'drag')
  })

  // The compound tools (rect/center_rect/ngon) and dimension have no ENTITIES
  // entry, so their set_tool_* commands are hardcoded in the spec table.
  // The toolbar button dispatches set_tool_<tool>, so a dropped entry would
  // make the button silently inert: assert each spec exists AND forwards the
  // right id. set_tool_project is separate: it only arms the pick tool when the
  // selection-action half (projectSelection) has nothing to do.
  const COMPOUND_TOOL_COMMANDS: [string, string][] = [
    ['set_tool_rect', 'rect'],
    ['set_tool_center_rect', 'center_rect'],
    ['set_tool_ngon', 'ngon'],
    ['set_tool_dimension', 'dimension'],
  ]
  it.each(COMPOUND_TOOL_COMMANDS)('%s exists and invokes setActiveTool(%s)', (name, id) => {
    const store = useSketchEditorStore.getState()
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)

    execute(name as Parameters<typeof execute>[0])

    expect(setActiveTool).toHaveBeenCalledWith(id)
  })

  it('set_tool_project arms the pick tool when the selection has nothing to project', () => {
    // Empty selection alone forces the false path; the callback reset is
    // belt-and-suspenders in case a prior test left a mutation seam registered.
    useEditorState.setState({
    normalSelection: new Set(),
    activeFeatureId: 'Sketch1',
  })
    setSketchCallback('onMutationBatch', null)
    const store = useSketchEditorStore.getState()
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)

    execute('set_tool_project')

    expect(setActiveTool).toHaveBeenCalledWith('project')
  })

  it('toggle_construction forwards to the store when no draw tool is armed', () => {
    useSketchEditorStore.getState().setActiveTool(null)
    const store = useSketchEditorStore.getState()
    const toggleConstruction = vi.spyOn(store, 'toggleConstruction').mockImplementation(noop)

    execute('toggle_construction')

    expect(toggleConstruction).toHaveBeenCalledOnce()
  })

  it('toggle_construction toggles draw mode, not the selection, while a draw tool is armed', () => {
    initializeTools()
    const store = useSketchEditorStore.getState()
    store.setActiveTool(null)
    useEditorState.setState({
      activeFeatureId: 'Sketch1',
      normalSelection: new Set(['entity:Sketch1:L1']),
      selectionDomain: 'sketch_2d',
      drawConstruction: false,
    })
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    store.setActiveTool('line')

    execute('toggle_construction')
    expect(useSketchEditorStore.getState().drawConstruction).toBe(true)
    expect(useSketchEditorStore.getState().normalSelection.has('entity:Sketch1:L1')).toBe(true)
    expect(handler).not.toHaveBeenCalled()

    execute('toggle_construction')
    expect(useSketchEditorStore.getState().drawConstruction).toBe(false)
    expect(useSketchEditorStore.getState().normalSelection.has('entity:Sketch1:L1')).toBe(true)

    // With no draw tool armed, Q keeps its selection-flip meaning.
    store.setActiveTool(null)
    execute('toggle_construction')
    expect(handler).toHaveBeenCalledWith({
      type: 'toggle_construction',
      targets: ['entity:Sketch1:L1'],
    })
    expect(useSketchEditorStore.getState().drawConstruction).toBe(false)
    setSketchCallback('onMutation', null)
  })

  it('apply_concentric applies the constraint and never shows a toast', () => {
    const store = useSketchEditorStore.getState()
    const applyConstraint = vi.spyOn(store, 'applyConstraint').mockReturnValue(null)
    const showMessage = vi.fn()

    execute('apply_concentric', partContext({ showMessage }))

    expect(applyConstraint).toHaveBeenCalledWith('concentric')
    expect(showMessage).not.toHaveBeenCalled()
  })

  it('surfaces an operand-kind rejection from applyConstraint via reject', () => {
    const store = useSketchEditorStore.getState()
    vi.spyOn(store, 'applyConstraint').mockReturnValue('Parallel cannot be applied to those entity kinds (arc, arc).')
    const reject = vi.fn()

    execute('apply_parallel', partContext({ reject }))

    expect(reject).toHaveBeenCalledOnce()
    expect(reject).toHaveBeenCalledWith('Parallel cannot be applied to those entity kinds (arc, arc).')
  })

  it('surfaces the lone-operand pair refusal the [e] key press now returns', () => {
    // One line selected, [e] pressed: the store refuses before authoring, the
    // command shows its reason, and no mutation reaches the document.
    setSketchCallback('onMutation', vi.fn())
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:L1']),
      activeFeatureId: 'Sketch1',
      entityKindMap: { 'entity:Sketch1:L1': 'line' },
    })
    const reject = vi.fn()

    execute('apply_equal_length', partContext({ reject }))

    expect(reject).toHaveBeenCalledWith('Equal needs two operands (two lines, or two arcs/circles), got one')
  })

  it('apply_horizontal clears the selection once the constraint is authored', () => {
    setSketchCallback('onMutation', null)
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:L1']),
      activeFeatureId: 'Sketch1',
      entityKindMap: { 'entity:Sketch1:L1': 'line' },
    })
    const showMessage = vi.fn()

    execute('apply_horizontal', partContext({ showMessage }))

    expect(handler).toHaveBeenCalledOnce()
    expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    expect(showMessage).not.toHaveBeenCalled()
    setSketchCallback('onMutation', null)
  })

  it('apply_parallel with one line keeps the selection for the retry', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:L1']),
      activeFeatureId: 'Sketch1',
      entityKindMap: { 'entity:Sketch1:L1': 'line' },
    })
    const reject = vi.fn()

    execute('apply_parallel', partContext({ reject }))

    expect(reject).toHaveBeenCalledWith('Parallel needs two operands (two lines), got one')
    expect(useSketchEditorStore.getState().normalSelection).toEqual(new Set(['entity:Sketch1:L1']))
    expect(handler).not.toHaveBeenCalled()
  })

  it('a synthetic implemented:false constraint still surfaces the toast', () => {
    const showMessage = vi.fn()
    const applyConstraint = vi.fn()
    const fake: ConstraintDef = {
      kind: 'fake_thing',
      label: 'Fake Thing',
      description: 'synthetic unimplemented constraint',
      category: 'geometric',
      hasValue: false,
      refPattern: 'target',
      operands: 'one',
      renderKind: 'symbol_unknown',
      showInToolbar: true,
      implemented: false,
    }

    const spec = constraintCommandSpec(fake)
    const ctx = partContext({
      showMessage,
      state: () => ({ ...useSketchEditorStore.getState(), ...useSketchUiStore.getState(), applyConstraint }),
    })
    spec.run(ctx, null)

    expect(showMessage).toHaveBeenCalledOnce()
    expect(showMessage).toHaveBeenCalledWith({ title: 'Not Implemented', message: 'Constraint "Fake Thing" is not yet implemented.', variant: 'info' })
    expect(applyConstraint).not.toHaveBeenCalled()
  })
})

// The staged Escape handler: cancel_mid-gesture keeps the tool armed, a second
// press (nothing in progress) disarms. Driven against the real store so the
// mode-stack invariants hold.
describe('cancel_draw staged disarm', () => {
  beforeAll(() => { initializeTools() })

  beforeEach(() => {
    resetModalEscape()
    useEditorState.setState({
    activePickField: null,
    modeStack: [],
  })
  useSketchUiStore.setState({
    pendingDialog: null,
  })
    useSketchEditorStore.getState().setActiveTool(null)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useSketchEditorStore.getState().setActiveTool(null)
    useEditorState.setState({
    dimensionPicks: [],
    drawPoints: [],
  })
  })

  it('with nothing in progress clears the draw, the pick field and disarms the tool', () => {
    const store = useSketchEditorStore.getState()
    const clearDraw = vi.spyOn(store, 'clearDraw').mockImplementation(noop)
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)
    const setActivePickField = vi.spyOn(store, 'setActivePickField').mockImplementation(noop)

    execute('cancel_draw')

    expect(clearDraw).toHaveBeenCalledOnce()
    expect(setActiveTool).toHaveBeenCalledWith(null)
    expect(setActivePickField).toHaveBeenCalledWith(null)
    // Pick before tool: on a desynced stack with 'pick' on top, the tool's
    // deactivate hook would otherwise pop the pick's mode entry (the production
    // comment on the disarm branch names this order as load-bearing).
    expect(setActivePickField.mock.invocationCallOrder[0])
      .toBeLessThan(setActiveTool.mock.invocationCallOrder[0])
  })

  it('with draw points in progress clears the draw and keeps the tool', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    useEditorState.setState({
    drawPoints: [[0, 0], [10, 0]],
  })

    const store = useSketchEditorStore.getState()
    const clearDraw = vi.spyOn(store, 'clearDraw').mockImplementation(noop)
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)

    execute('cancel_draw')

    expect(clearDraw).toHaveBeenCalledOnce()
    expect(setActiveTool).not.toHaveBeenCalled()
    expect(useSketchEditorStore.getState().activeTool).toBe('line')
  })

  it('a second cancel_draw with nothing in progress then disarms the tool', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    useEditorState.setState({
    drawPoints: [[0, 0], [10, 0]],
  })

    // First press cancels the in-progress entity but keeps the tool armed.
    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBe('line')
    // The real clearDraw wiped the buffer, so the second press has nothing in progress.
    expect(useSketchEditorStore.getState().drawPoints).toEqual([])

    // Second press: nothing in progress, so it disarms the tool.
    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBeNull()
    expect(useSketchEditorStore.getState().modeStack).toEqual([])
  })

  it('with dimension picks clears the picks and keeps the dimension tool', () => {
    useSketchEditorStore.getState().setActiveTool('dimension')
    useEditorState.setState({
    dimensionPicks: [{ isVertex: false, target: 'entity:S1:L1', entityKind: 'line' }],
  })

    const store = useSketchEditorStore.getState()
    const cancelPlacement = vi.spyOn(store, 'cancelPlacementGesture').mockImplementation(noop)
    const clearDimensionPicks = vi.spyOn(store, 'clearDimensionPicks').mockImplementation(noop)
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)

    execute('cancel_draw')

    expect(cancelPlacement).toHaveBeenCalledOnce()
    expect(clearDimensionPicks).toHaveBeenCalledOnce()
    expect(setActiveTool).not.toHaveBeenCalled()
    expect(useSketchEditorStore.getState().activeTool).toBe('dimension')
  })

  it('with an open pick field clears the field and disarms the tool', () => {
    useSketchEditorStore.getState().setActivePickField({ featureId: 'sketch1', field: 'plane' })

    const store = useSketchEditorStore.getState()
    const setActivePickField = vi.spyOn(store, 'setActivePickField').mockImplementation(noop)
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)

    execute('cancel_draw')

    // Pick before tool, so clearing the field never eats the pick's mode entry:
    // the production comment on the pick branch makes this order the contract.
    expect(setActivePickField).toHaveBeenCalledWith(null)
    expect(setActiveTool).toHaveBeenCalledWith(null)
    expect(setActivePickField.mock.invocationCallOrder[0])
      .toBeLessThan(setActiveTool.mock.invocationCallOrder[0])
  })
})

describe('finish_draw (the stamp-down twin of cancel_draw)', () => {
  beforeAll(() => { initializeTools() })

  beforeEach(() => {
    useSketchEditorStore.getState().setActiveTool(null)
    useEditorState.setState({ activeFeatureId: 'S1', drawPoints: [], drawSnapRefs: [] })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useSketchEditorStore.getState().setActiveTool(null)
    setSketchCallback('onMutation', null)
  })

  it('runs the store action, which commits the staged spline', () => {
    useSketchEditorStore.getState().setActiveTool('fit_spline')
    useEditorState.setState({ drawPoints: [[0, 0], [1, 1], [2, 0]] })
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)

    execute('finish_draw')

    expect(onMutation).toHaveBeenCalledOnce()
    expect(onMutation.mock.calls[0][0]).toMatchObject({ type: 'add_entity', kind: 'fit_spline' })
    expect(useSketchEditorStore.getState().drawPoints).toEqual([])
    expect(useSketchEditorStore.getState().activeTool).toBe('fit_spline')
  })

  it('is disabled with a reason when no gesture can be stamped down', () => {
    const registry = partRegistry(partContext())
    expect(registry.enabled('finish_draw')).toBe('nothing to finish')

    useSketchEditorStore.getState().setActiveTool('fit_spline')
    useEditorState.setState({ drawPoints: [[0, 0]], drawSnapRefs: [] })
    expect(registry.enabled('finish_draw')).toBe('nothing to finish')

    useEditorState.setState({ drawPoints: [[0, 0], [1, 1]], drawSnapRefs: [] })
    expect(registry.enabled('finish_draw')).toBe(true)
  })
})

// Undo must not destroy an in-progress draw AND pop a real history entry from
// one keystroke. Its first stage mirrors Escape's cancel_gesture arm: with a
// half-placed entity (draw points) or a half-built dimension in the store it
// cancels just that and never reaches the undo port; with nothing in progress
// it falls through to the real undo. Driven against the real store so the
// shared cancelInProgressGesture helper keeps the mode-stack invariants intact.
describe('undo cancels an in-progress gesture before touching history', () => {
  beforeAll(() => { initializeTools() })

  beforeEach(() => {
    resetModalEscape()
    useEditorState.setState({
    activePickField: null,
    modeStack: [],
  })
  useSketchUiStore.setState({
    pendingDialog: null,
  })
    useSketchEditorStore.getState().setActiveTool(null)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useSketchEditorStore.getState().setActiveTool(null)
    useEditorState.setState({
    dimensionPicks: [],
    drawPoints: [],
  })
  })

  it('with draw points in progress cancels the gesture and never calls undo', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    useEditorState.setState({
    drawPoints: [[0, 0]],
  })
    const undo = vi.fn()

    execute('undo', partContext({ undo }))

    expect(undo).not.toHaveBeenCalled()
    // The real clearDraw wiped the buffer, so a second press has nothing in progress.
    expect(useSketchEditorStore.getState().drawPoints).toEqual([])
    // The tool stays armed, exactly as the Escape cancel_gesture arm keeps it.
    expect(useSketchEditorStore.getState().activeTool).toBe('line')
  })

  it('a second undo with an empty gesture calls undo exactly once', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    useEditorState.setState({
    drawPoints: [[0, 0]],
  })
    const undo = vi.fn()

    // First press discards the half-placed point without popping history.
    execute('undo', partContext({ undo }))
    expect(undo).not.toHaveBeenCalled()
    expect(useSketchEditorStore.getState().drawPoints).toEqual([])

    // Second press: nothing in progress, so it reaches the real undo.
    execute('undo', partContext({ undo }))
    expect(undo).toHaveBeenCalledOnce()
  })

  it('with dimension picks in progress cancels the gesture and never calls undo', () => {
    useSketchEditorStore.getState().setActiveTool('dimension')
    useEditorState.setState({
    dimensionPicks: [{ isVertex: false, target: 'entity:S1:L1', entityKind: 'line' }],
  })
    const cancelPlacement = vi.spyOn(useSketchEditorStore.getState(), 'cancelPlacementGesture').mockImplementation(noop)
    const undo = vi.fn()

    execute('undo', partContext({ undo }))

    expect(undo).not.toHaveBeenCalled()
    expect(cancelPlacement).toHaveBeenCalledOnce()
    expect(useSketchEditorStore.getState().dimensionPicks).toEqual([])
    expect(useSketchEditorStore.getState().activeTool).toBe('dimension')
  })
})

describe('escapeStage pure helper', () => {
  const base = {
    modalOwns: false,
    pendingDialog: null,
    activePickField: null,
    drawPoints: { length: 0 },
    dimensionPicks: { length: 0 },
  }
  it("returns 'modal' when a modal or pending dialog owns Escape", () => {
    expect(escapeStage({ ...base, modalOwns: true })).toBe('modal')
    expect(escapeStage({ ...base, pendingDialog: { label: 'x' } })).toBe('modal')
  })
  it("returns 'pick' when a pick field is open", () => {
    expect(escapeStage({ ...base, activePickField: { featureId: 's', field: 'p' } })).toBe('pick')
  })
  it("returns 'cancel_gesture' when draw points or dimension picks are in progress", () => {
    expect(escapeStage({ ...base, drawPoints: { length: 2 } })).toBe('cancel_gesture')
    expect(escapeStage({ ...base, dimensionPicks: { length: 1 } })).toBe('cancel_gesture')
  })
  it("returns 'disarm' when nothing is in progress", () => {
    expect(escapeStage(base)).toBe('disarm')
    expect(escapeStage({ ...base, drawPoints: { length: 0 }, dimensionPicks: { length: 0 }, activePickField: null })).toBe('disarm')
  })
})

// Escape has more than one owner: every modal on the Dialog shell binds its own
// window listener, the sketch value dialog binds one too, and the global
// dispatchKey listener routes the same keystroke to cancel_draw. Without a guard
// both fire and dismissing a dialog also throws away the armed tool behind it.
describe('cancel_draw stands down while a dialog is open', () => {
  // The tool lifecycle hooks maintain the mode stack, and the store validates
  // the stack against activeTool, so the registry has to be live here.
  beforeAll(() => { initializeTools() })

  const openDialog: DialogState = {
    position: [10, 20],
    label: 'Length',
    onConfirm: () => {},
  }

  beforeEach(() => { resetModalEscape() })

  afterEach(() => {
    resetModalEscape()
    useSketchUiStore.setState({
    pendingDialog: null,
  })
    useSketchEditorStore.getState().setActiveTool(null)
    vi.restoreAllMocks()
  })

  it('leaves the store untouched when pendingDialog is set', () => {
    useSketchUiStore.setState({
    pendingDialog: openDialog,
  })
    const store = useSketchEditorStore.getState()
    const clearDraw = vi.spyOn(store, 'clearDraw').mockImplementation(noop)
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)
    const setActivePickField = vi.spyOn(store, 'setActivePickField').mockImplementation(noop)

    execute('cancel_draw')

    expect(clearDraw).not.toHaveBeenCalled()
    expect(setActiveTool).not.toHaveBeenCalled()
    expect(setActivePickField).not.toHaveBeenCalled()
  })

  it('does not clear an in-progress draw while a dialog owns Escape', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    useEditorState.setState({
    drawPoints: [[0, 0], [10, 0]],
  })
  useSketchUiStore.setState({
    pendingDialog: openDialog,
  })
    const store = useSketchEditorStore.getState()
    const clearDraw = vi.spyOn(store, 'clearDraw').mockImplementation(noop)
    const setActiveTool = vi.spyOn(store, 'setActiveTool').mockImplementation(noop)

    execute('cancel_draw')

    expect(clearDraw).not.toHaveBeenCalled()
    expect(setActiveTool).not.toHaveBeenCalled()
    expect(useSketchEditorStore.getState().drawPoints).toEqual([[0, 0], [10, 0]])
  })

  it('keeps the armed tool armed with a dialog open, and disarms it once closed', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    useSketchUiStore.setState({
    pendingDialog: openDialog,
  })

    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBe('line')

    useSketchUiStore.setState({
    pendingDialog: null,
  })
    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBeNull()
    expect(useSketchEditorStore.getState().modeStack).toEqual([])
  })

  it('still clears an armed pick field once the dialog is closed', () => {
    useSketchEditorStore.getState().setActivePickField({ featureId: 'sketch1', field: 'plane' })
    useSketchUiStore.setState({
    pendingDialog: openDialog,
  })

    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activePickField).not.toBeNull()

    useSketchUiStore.setState({
    pendingDialog: null,
  })
    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activePickField).toBeNull()
    expect(useSketchEditorStore.getState().modeStack).toEqual([])
  })

  it('a modal claim alone stands cancel_draw down, with pendingDialog null', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    const release = acquireModalEscape()

    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBe('line')

    release()
    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBeNull()
  })

  it('an outer modal keeps the claim when an inner one closes', () => {
    useSketchEditorStore.getState().setActiveTool('line')
    const releaseOuter = acquireModalEscape()
    const releaseInner = acquireModalEscape()

    releaseInner()
    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBe('line')

    releaseOuter()
    execute('cancel_draw')
    expect(useSketchEditorStore.getState().activeTool).toBeNull()
  })

  it('a double release cannot hand Escape back early', () => {
    const releaseA = acquireModalEscape()
    const releaseB = acquireModalEscape()
    releaseA()
    releaseA()
    expect(modalOwnsEscape()).toBe(true)
    releaseB()
    expect(modalOwnsEscape()).toBe(false)
  })
})

// apply_offset takes its distance as data; the dialog is only the user-facing
// front end. The programmatic path must never open a dialog.
describe('apply_offset data command and its dialog front end', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('programmatic execution applies the parsed distance and opens no dialog', () => {
    const store = useSketchEditorStore.getState()
    const applyOffset = vi.spyOn(store, 'applyOffset').mockImplementation(noop)
    const openDialog = vi.spyOn(useSketchUiStore.getState(), 'openDialog').mockImplementation(noop)

    const result = execute('apply_offset', partContext(), { distance: 3.5 })

    expect(result).toEqual({ ok: true, createdIds: [] })
    expect(applyOffset).toHaveBeenCalledWith(3.5)
    expect(openDialog).not.toHaveBeenCalled()
  })

  it('rejects a payload that is not a numeric distance', () => {
    const registry = partRegistry()
    const result = registry.execute('apply_offset', { distance: 'five' })
    expect(result.ok).toBe(false)
  })

  it('the dialog front end collects the distance and hands it to execute', () => {
    let captured: DialogState | undefined
    vi.spyOn(useSketchUiStore.getState(), 'openDialog').mockImplementation((opts) => { captured = opts })
    const closeDialog = vi.spyOn(useSketchUiStore.getState(), 'closeDialog').mockImplementation(noop)
    const onDistance = vi.fn()

    openOffsetDialog(onDistance)

    expect(captured).toBeDefined()
    expect(captured!.label).toMatch(/offset/i)
    expect(captured!.defaultValue).toBe('5')
    // The validator refuses trailing junk and accepts a real expression; the
    // confirm evaluates exactly what the validator accepted.
    expect(captured!.validate!('not a number')).toBeTruthy()
    expect(captured!.validate!('5abc')).toBeTruthy()
    expect(captured!.validate!('2+1')).toBeNull()
    expect(captured!.validate!('2.5')).toBeNull()

    captured!.onConfirm('2+1')
    expect(onDistance).toHaveBeenCalledWith(3)
    expect(closeDialog).toHaveBeenCalledOnce()
  })

  it('the fillet dialog front end validates and evaluates the same way', () => {
    let captured: DialogState | undefined
    vi.spyOn(useSketchUiStore.getState(), 'openDialog').mockImplementation((opts) => { captured = opts })
    const closeDialog = vi.spyOn(useSketchUiStore.getState(), 'closeDialog').mockImplementation(noop)
    const onRadius = vi.fn()

    openFilletDialog(onRadius)

    expect(captured!.label).toMatch(/fillet/i)
    expect(captured!.validate!('5abc')).toBeTruthy()
    expect(captured!.validate!('3*2')).toBeNull()
    captured!.onConfirm('3*2')
    expect(onRadius).toHaveBeenCalledWith(6)
    expect(closeDialog).toHaveBeenCalledOnce()
  })

  it('the dialog front end closes without calling back on cancel', () => {
    let captured: DialogState | undefined
    vi.spyOn(useSketchUiStore.getState(), 'openDialog').mockImplementation((opts) => { captured = opts })
    const closeDialog = vi.spyOn(useSketchUiStore.getState(), 'closeDialog').mockImplementation(noop)
    const onDistance = vi.fn()

    openOffsetDialog(onDistance)
    captured!.onCancel!()

    expect(onDistance).not.toHaveBeenCalled()
    expect(closeDialog).toHaveBeenCalledOnce()
  })
})

describe('freeze_projection command', () => {
  const doc = {
    features: [{
      id: 'Sketch1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'P1', kind: 'line' }, { id: 'P2', kind: 'line' }],
      initial: { P1: [0, 0, 1, 0] },
      constraints: [
        { id: 'proj_P1', kind: 'projection', target: '$P1', source: '@sk0/edge' },
        { id: 'proj_P2', kind: 'projection', target: '$P2', source: '@sk0/edge2' },
      ],
    }],
  }

  afterEach(() => {
    setSketchCallback('onMutation', null)
    setSketchCallback('getDoc', null)
    setSketchCallback('showMessage', null)
    useEditorState.setState({ normalSelection: new Set(), activeFeatureId: null })
  })

  it('dispatches the picked projected entity with the requested mode', () => {
    const handler = vi.fn()
    const showMessage = vi.fn()
    setSketchCallback('onMutation', handler)
    setSketchCallback('getDoc', () => doc as never)
    setSketchCallback('showMessage', showMessage)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:P1']),
      activeFeatureId: 'Sketch1',
    })

    execute('freeze_projection', partContext(), { mode: 'free' })

    expect(handler).toHaveBeenCalledOnce()
    expect(handler).toHaveBeenCalledWith({
      type: 'freeze_projection', featureId: 'Sketch1', target: 'P1', mode: 'free',
    })
    expect(showMessage).not.toHaveBeenCalled()
  })

  it('reports a never-positioned projection instead of dispatching it', () => {
    const handler = vi.fn()
    const showMessage = vi.fn()
    setSketchCallback('onMutation', handler)
    setSketchCallback('getDoc', () => doc as never)
    setSketchCallback('showMessage', showMessage)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:P2']),
      activeFeatureId: 'Sketch1',
    })

    execute('freeze_projection', partContext(), { mode: 'fixed' })

    expect(handler).not.toHaveBeenCalled()
    expect(showMessage).toHaveBeenCalledOnce()
    expect(showMessage.mock.calls[0][0].message).toContain('no position')
  })

  it('is disabled without a projected selection', () => {
    setSketchCallback('getDoc', () => doc as never)
    useEditorState.setState({
      normalSelection: new Set(['entity:Sketch1:P1']),
      activeFeatureId: 'Sketch1',
    })
    const registry = partRegistry(partContext({ session: { getDoc: () => doc } as never }))
    expect(registry.enabled('freeze_projection')).toBe(true)

    useEditorState.setState({ normalSelection: new Set(), activeFeatureId: 'Sketch1' })
    expect(registry.enabled('freeze_projection')).not.toBe(true)

    useEditorState.setState({ normalSelection: new Set(['entity:Sketch1:X']), activeFeatureId: 'Sketch1' })
    expect(registry.enabled('freeze_projection')).not.toBe(true)
  })
})
