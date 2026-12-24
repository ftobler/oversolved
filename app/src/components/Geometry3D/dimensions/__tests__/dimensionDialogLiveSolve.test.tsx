// The dimension value dialog writes every valid draft live, so the sketch
// re-solves while the box is still open. Driven end to end over the real
// session engine and the real Rust sketch solver: a label double-click opens
// the gesture that adopts the row, typing writes into it, Escape rewinds it,
// OK banks it as one entry, and a second double-click banks the first.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { render, renderHook, act, fireEvent, screen, cleanup } from '@testing-library/react'
import ContextMenuDialog from '@/components/dialogs/ContextMenuDialog'
import { useSketchEditorStore, useSketchUiStore, setSketchCallback } from '@/stores/sketchEditorStore'
import { clearSketchCallbacks } from '@/stores/sketchEditorCallbacks'
import { useEditorState } from '@/hooks/useEditorState'
import { useDimInteraction, type DimInteraction } from '../useDimInteraction'
import { createDocSession, type DocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology, solveSketch } from '@/kernel/features/sketch'
import type { Repository } from '@/kernel/query'
import type { PartSolid } from '@/kernel/types3d'
import type { PartDoc, SketchData, SketchFeature } from '@/types/cad'
import { initializeTools } from '@/tools'
import { MutationRefusal } from '@/utils/yamlMutations/helpers'

const solveBytes = loadSolver()
const repo = { query: () => null, elements: new Map() } as unknown as Repository

// An 18 mm square pinned at its bottom-left corner: `w` sizes the bottom edge,
// `ht` the right one.
const SQUARE = () => makeDoc(makeSketch('sk1', {
  plane: '@builtin_plane_front',
  entities: ['b', 'r', 't', 'l'].map(id => ({ id, kind: 'line' })),
  initial: { b: [0, 0, 18, 0], r: [18, 0, 18, 18], t: [18, 18, 0, 18], l: [0, 18, 0, 0] },
  constraints: [
    { id: 'k1', kind: 'coincident', a: '$bend', b: '$rstart' },
    { id: 'k2', kind: 'coincident', a: '$rend', b: '$tstart' },
    { id: 'k3', kind: 'coincident', a: '$tend', b: '$lstart' },
    { id: 'k4', kind: 'coincident', a: '$lend', b: '$bstart' },
    { id: 'h', kind: 'horizontal', target: '$b' },
    { id: 'v', kind: 'vertical', target: '$r' },
    { id: 'h2', kind: 'horizontal', target: '$t' },
    { id: 'v2', kind: 'vertical', target: '$l' },
    { id: 'w', kind: 'length', target: '$b', value: 18 },
    { id: 'ht', kind: 'length', target: '$r', value: 18 },
    { id: 'anchor', kind: 'fixed', target: '$bstart', x: 0, y: 0 },
  ],
}) as SketchFeature)

const WIDTH: DimInteraction = { featureId: 'sk1', entityId: 'b', constraintId: 'w', promptLabel: 'Length' }
const HEIGHT: DimInteraction = { featureId: 'sk1', entityId: 'r', constraintId: 'ht', promptLabel: 'Length' }

interface Harness {
  session: DocSession
  doc: { current: PartDoc | null }
  solve: ReturnType<typeof createFakeSolveScheduler<PartDoc>>
}

function makeHarness(): Harness {
  const cell: { current: PartDoc | null } = { current: SQUARE() }
  const solve = createFakeSolveScheduler<PartDoc>()
  const solveResults: { current: Record<string, SketchData> } = { current: {} }
  const session = createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve,
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => ({ editingFeatureId: 'sk1', rollbackPosition: null }),
    dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
  })
  // The page's ports, as the action-matrix harness wires them.
  // A refusal comes back as a failed result, as usePartDoc returns it.
  setSketchCallback('onMutation', m => {
    try {
      return session.execute(m)
    } catch (e) {
      if (!(e instanceof MutationRefusal)) throw e
      return { ok: false, code: 'refused', message: e.message }
    }
  })
  setSketchCallback('getDoc', () => cell.current)
  setSketchCallback('beginPlacement', opts => {
    session.begin('placement', opts?.adopt !== undefined ? { adopt: opts.adopt } : {})
  })
  setSketchCallback('commitPlacement', () => {
    const placement = session.transactions().find(txn => txn.kind === 'placement')
    if (placement) session.commit(placement.id)
  })
  setSketchCallback('cancelPlacement', () => {
    const placement = session.transactions().find(txn => txn.kind === 'placement')
    if (placement) session.cancel(placement.id)
  })
  return { session, doc: cell, solve }
}

function sketchOf(doc: PartDoc | null): SketchFeature {
  return doc!.features!.find(f => f.id === 'sk1') as SketchFeature
}

function valueOf(doc: PartDoc | null, id: string): unknown {
  return sketchOf(doc).constraints?.find(c => c.id === id)?.value
}

/** One square edge's solved length for the document as it stands. */
function solvedLength(doc: PartDoc | null, edge: 'b' | 'r'): number {
  const out = solveSketch(sketchOf(doc) as unknown as Record<string, unknown>, repo, {} as Record<string, PartSolid>)
  const [x0, y0, x1, y1] = (out.geometry as Record<string, number[]>)[edge]
  return Math.hypot(x1 - x0, y1 - y0)
}

const solvedWidth = (doc: PartDoc | null) => solvedLength(doc, 'b')

function openLabel(interaction: DimInteraction, value: number) {
  const { result } = renderHook(() => useDimInteraction(interaction.constraintId, value, interaction, true, undefined, 'length'))
  act(() => result.current.onDoubleClick({ stopPropagation: vi.fn(), clientX: 10, clientY: 10 }))
  return screen.getByRole('textbox', { name: /Length/ }) as HTMLInputElement
}

describe.skipIf(!solveBytes)('the dimension dialog solves live (real session and solver)', () => {
  beforeAll(() => {
    initializeTools()
    setSketchSolver(solveBytes!)
    setSketchTopology(loadTopology())
  })
  afterAll(() => {
    setSketchSolver(null)
    setSketchTopology(null)
  })

  beforeEach(() => {
    useEditorState.setState({
      editingFeatureId: 'sk1',
      activeFeatureId: 'sk1',
      pendingPlacementConstraintId: null,
      pendingPlacementAdopted: false,
      pendingBrepProjectionIds: [],
    })
    useSketchUiStore.setState({ pendingDialog: null })
    render(<ContextMenuDialog />)
  })

  afterEach(() => {
    cleanup()
    clearSketchCallbacks()
    useEditorState.setState({ editingFeatureId: null, activeFeatureId: null })
  })

  it('re-solves on a typed value before OK, and Escape puts the square back', () => {
    const h = makeHarness()
    const input = openLabel(WIDTH, 18)
    expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBe('w')
    const requests = h.solve.calls.length

    act(() => { fireEvent.change(input, { target: { value: '14' } }) })

    // The draft is on the row and a solve was asked for, with the dialog still
    // open: the sketch the solver sees is 14 wide.
    expect(useSketchUiStore.getState().pendingDialog).not.toBeNull()
    expect(valueOf(h.doc.current, 'w')).toBe(14)
    expect(h.solve.calls.length).toBeGreaterThan(requests)
    expect(solvedWidth(h.doc.current)).toBeCloseTo(14, 6)
    expect(h.session.historyEntries().undo).toHaveLength(0)

    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })

    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBeNull()
    expect(valueOf(h.doc.current, 'w')).toBe(18)
    expect(solvedWidth(h.doc.current)).toBeCloseTo(18, 6)
    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(h.session.transactions()).toEqual([])
  })

  it('OK keeps the live value as one undo entry', () => {
    const h = makeHarness()
    const input = openLabel(WIDTH, 18)
    act(() => { fireEvent.change(input, { target: { value: '1' } }) })
    act(() => { fireEvent.change(input, { target: { value: '14' } }) })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'OK' })) })

    expect(valueOf(h.doc.current, 'w')).toBe(14)
    expect(solvedWidth(h.doc.current)).toBeCloseTo(14, 6)
    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['set w value in sk1'])
    expect(h.session.transactions()).toEqual([])
    expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBeNull()

    expect(h.session.undo()).toBe(true)
    expect(valueOf(h.doc.current, 'w')).toBe(18)
  })

  it('OK writes a changed value and a new name as one undo entry', () => {
    const h = makeHarness()
    const input = openLabel(WIDTH, 18)
    const nameInput = screen.getByPlaceholderText('name') as HTMLInputElement
    act(() => { fireEvent.change(input, { target: { value: '14' } }) })
    act(() => { fireEvent.change(nameInput, { target: { value: 'slot_len' } }) })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'OK' })) })

    const width = () => sketchOf(h.doc.current).constraints?.find(c => c.id === 'w')
    expect(valueOf(h.doc.current, 'w')).toBe(14)
    expect(width()?.name).toBe('slot_len')
    expect(h.session.historyEntries().undo).toHaveLength(1)
    expect(h.session.transactions()).toEqual([])
    expect(h.session.undo()).toBe(true)
    expect(valueOf(h.doc.current, 'w')).toBe(18)
    expect(width()?.name).toBeUndefined()
  })

  it('a height that names the width follows it live, and a loop is refused', () => {
    const h = makeHarness()
    h.session.execute({ type: 'set_constraint_name', featureId: 'sk1', constraintId: 'w', name: 'a' })
    const before = h.session.historyEntries().undo.length

    const height = openLabel(HEIGHT, 18)
    act(() => { fireEvent.change(height, { target: { value: 'a*2' } }) })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'OK' })) })
    expect(valueOf(h.doc.current, 'ht')).toBe('a*2')
    expect(h.session.historyEntries().undo).toHaveLength(before + 1)
    h.session.execute({ type: 'set_constraint_name', featureId: 'sk1', constraintId: 'ht', name: 'b' })

    const width = openLabel(WIDTH, 18)
    act(() => { fireEvent.change(width, { target: { value: '15' } }) })
    expect(solvedLength(h.doc.current, 'b')).toBeCloseTo(15, 6)
    expect(solvedLength(h.doc.current, 'r')).toBeCloseTo(30, 6)

    act(() => { fireEvent.change(width, { target: { value: 'b' } }) })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'OK' })) })
    // The refused text never reached the row, and the box stays open on it.
    expect(useSketchUiStore.getState().pendingDialog).not.toBeNull()
    expect(valueOf(h.doc.current, 'w')).toBe(15)
  })

  it('a refused Driven switch stays off and keeps the typed value', () => {
    const h = makeHarness()
    h.session.execute({ type: 'set_constraint_name', featureId: 'sk1', constraintId: 'w', name: 'a' })
    h.session.execute({ type: 'set_constraint_value', featureId: 'sk1', constraintId: 'ht', value: 'a*2' })
    const input = openLabel(WIDTH, 18)
    act(() => { fireEvent.change(input, { target: { value: '14' } }) })
    act(() => { fireEvent.click(screen.getByRole('switch', { name: 'Driven' })) })
    expect(screen.getByRole('switch', { name: 'Driven' }).getAttribute('aria-checked')).toBe('false')
    expect(input.value).toBe('14')
    expect(valueOf(h.doc.current, 'w')).toBe(14)
    expect(sketchOf(h.doc.current).constraints?.find(c => c.id === 'w')?.driven).toBeUndefined()
  })

  it('a refused draft keeps the last valid preview on the row', () => {
    const h = makeHarness()
    const input = openLabel(WIDTH, 18)
    act(() => { fireEvent.change(input, { target: { value: '14' } }) })
    act(() => { fireEvent.change(input, { target: { value: '14-' } }) })
    expect(valueOf(h.doc.current, 'w')).toBe(14)
    expect(input.className).not.toContain('feature-field-input--error')
  })

  it('a second label double-click banks the open edit and opens its own', () => {
    const h = makeHarness()
    const first = openLabel(WIDTH, 18)
    act(() => { fireEvent.change(first, { target: { value: '14' } }) })

    const second = openLabel(HEIGHT, 18)

    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['set w value in sk1'])
    expect(valueOf(h.doc.current, 'w')).toBe(14)
    expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBe('ht')
    expect(h.session.transactions().map(txn => txn.kind)).toEqual(['placement'])
    // The new box opens on its own value, not the first box's draft: both
    // labels read 18, and a carried "14" would be written onto `ht` on OK.
    expect(second.value).toBe('18')
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'OK' })) })
    expect(valueOf(h.doc.current, 'ht')).toBe(18)
    expect(h.session.historyEntries().undo).toHaveLength(1)
  })

  it('an outside edit banks the gesture and the next keystroke reopens one', () => {
    const h = makeHarness()
    const input = openLabel(WIDTH, 18)
    act(() => { fireEvent.change(input, { target: { value: '14' } }) })
    // The dialog is non-modal: an edit elsewhere lands while it is open.
    act(() => { h.session.execute({ type: 'rename_feature', featureId: 'sk1', label: 'Renamed' }) })
    act(() => { fireEvent.change(input, { target: { value: '13' } }) })
    act(() => { fireEvent.change(input, { target: { value: '12' } }) })
    expect(h.session.historyEntries().undo.map(e => e.label))
      .toEqual(['set w value in sk1', 'rename sk1 to Renamed'])

    // Escape rewinds only what the reopened gesture wrote.
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(valueOf(h.doc.current, 'w')).toBe(14)
    expect(h.session.historyEntries().undo).toHaveLength(2)
    expect(h.session.transactions()).toEqual([])
  })

  it('a tool switch cancels an open label edit back to the opening value', () => {
    const h = makeHarness()
    const input = openLabel(WIDTH, 18)
    act(() => { fireEvent.change(input, { target: { value: '14' } }) })
    act(() => { useSketchEditorStore.getState().setActiveTool('line') })
    expect(valueOf(h.doc.current, 'w')).toBe(18)
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    expect(useSketchEditorStore.getState().pendingPlacementConstraintId).toBeNull()
    expect(h.session.historyEntries().undo).toHaveLength(0)
    act(() => { useSketchEditorStore.getState().setActiveTool(null) })
  })
})
