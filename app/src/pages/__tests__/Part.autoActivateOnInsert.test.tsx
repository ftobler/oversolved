// Auto-activate on insert: a fresh add hands the user's standing selection to
// the new feature's first pick chip, consumed through the ordinary pick intake
// once the editor mounts. Re-open, manual arm and the pre-seeded kinds keep
// their clear rule.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { executeCommand } from '@/hooks/commandRegistry'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { deriveSelectionDomain } from '@/stores/stateInvariants'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import type { PartFeature } from '@/types/cad'

const mockSolveViaWorker = vi.hoisted(() => vi.fn())

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

const BUILTINS = `  - id: Origin
    kind: origin
  - id: Top
    kind: plane
  - id: Front
    kind: plane
  - id: Right
    kind: plane
`

const SKETCH_DOC = `version: 1
kind: part
features:
${BUILTINS}  - id: sk1
    kind: sketch
    label: Sketch 1
    plane: '@builtin_plane_front'
    entities:
      - id: c1
        kind: circle
    initial:
      c1: [0, 0, 5]
`

const PART_DOC = `${SKETCH_DOC}  - id: ex1
    kind: extrude
    label: Extrude 1
    extrude: { sketch: '$sk1', distance: 10, direction: 'normal' }
`

const PARTS = { body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] } }

const CIRCLE = 'entity:sk1:c1'
const EDGE = '?9;@body_ex1:straightedge'
const FACE = '?9;@body_ex1:flatface'
const CURVED_FACE = '?9;@body_ex1:cylinderface'
const CHIP_OWNED = '?4;@body_ex1:flatface'

function featureList<K extends PartFeature['kind']>(kind: K) {
  return usePartEditorStore.getState().features.filter(
    (f): f is Extract<PartFeature, { kind: K }> => f.kind === kind,
  )
}

function userPlanes() {
  return featureList('plane').filter(f => !['Top', 'Front', 'Right'].includes(f.id))
}

function newSketch() {
  return featureList('sketch').find(f => f.id !== 'sk1')
}

function newExtrude() {
  return featureList('extrude').find(f => f.id !== 'ex1')
}

function selectIds(ids: string[]) {
  const next = new Set(ids)
  act(() => {
    useEditorState.setState({
      normalSelection: next,
      selectedPicks: new Map(),
      chipOwnedSelection: new Set(),
      selectionDomain: deriveSelectionDomain(next),
    })
  })
}

async function mountPart(content = SKETCH_DOC) {
  partDocStoreMock({ content })
  render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
  await screen.findByTitle('Feature mode')
  await waitFor(() => expect(featureList('sketch').some(f => f.id === 'sk1')).toBe(true))
  fireEvent.click(screen.getByTitle('Feature mode'))
}

async function clickEditing(which: 'ok' | 'cancel') {
  const button = await waitFor(() => {
    const el = document.querySelector(`.feature-item.editing .feature-${which}-btn`)
    expect(el).not.toBeNull()
    return el as HTMLElement
  })
  await act(async () => { fireEvent.click(button) })
}

describe('Part - auto-activate on insert seeds the first pick chip', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
      normalSelection: new Set(),
      selectedPicks: new Map(),
      chipOwnedSelection: new Set(),
      selectionDomain: 'sketch_2d',
      activeFeatureId: null,
      activeTool: null,
      activePickField: null,
      modeStack: [],
      editingFeatureId: null,
      pickBoundary: null,
      rollbackPosition: null,
    })
    mockSolveViaWorker.mockResolvedValue({ result: {}, bodies: PARTS, pick_bodies: {}, _build_state: null })
  })

  it('seeds a new extrude profile with a selected sketch circle and keeps the field armed', async () => {
    await mountPart(SKETCH_DOC)
    selectIds([CIRCLE])
    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })

    const extrude = await waitFor(() => {
      const found = newExtrude()
      expect(found?.extrude.sketch).toEqual([CIRCLE])
      return found!
    })
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: extrude.id, field: 'sketch', multi: true,
    })
  })

  it('seeds a new fillet edges with a selected edge and keeps the field armed', async () => {
    await mountPart(PART_DOC)
    selectIds([EDGE])
    await act(async () => { fireEvent.click(screen.getByTitle('Add Fillet')) })

    const fillet = await waitFor(() => {
      const found = featureList('fillet')[0]
      expect(found?.fillet.edges).toEqual([EDGE])
      return found!
    })
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: fillet.id, field: 'edges', multi: true,
    })
  })

  it('seeds a new sketch plane and disarms the single field after it lands', async () => {
    await mountPart(SKETCH_DOC)
    selectIds(['@builtin_plane_top'])
    await act(async () => { fireEvent.click(screen.getByTitle('Sketch')) })

    await waitFor(() => expect(newSketch()?.plane).toBe('@builtin_plane_top'))
    await waitFor(() => expect(useEditorState.getState().activePickField).toBeNull())
    expect(useEditorState.getState().normalSelection.size).toBe(0)
  })

  it('refuses a curved face seed on an extrude, keeps the field armed and toasts', async () => {
    await mountPart(PART_DOC)
    selectIds([CURVED_FACE])
    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })

    await waitFor(() => expect(newExtrude()).toBeDefined())
    await waitFor(() => expect(useEditorState.getState().normalSelection.size).toBe(0))
    const extrude = newExtrude()!
    expect(extrude.extrude.sketch ?? []).toEqual([])
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: extrude.id, field: 'sketch', multi: true,
    })
    expect(await screen.findByText(/Pick refused: a profile face must be flat/)).toBeInTheDocument()
  })

  it('Cancel after a seeded extrude removes the feature', async () => {
    await mountPart(SKETCH_DOC)
    selectIds([CIRCLE])
    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })
    await waitFor(() => expect(newExtrude()?.extrude.sketch).toEqual([CIRCLE]))

    await clickEditing('cancel')
    await waitFor(() => expect(featureList('extrude')).toHaveLength(0))
  })

  it('OK after a seeded extrude commits one undo entry whose undo removes the feature', async () => {
    await mountPart(SKETCH_DOC)
    selectIds([CIRCLE])
    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })
    await waitFor(() => expect(newExtrude()?.extrude.sketch).toEqual([CIRCLE]))

    await clickEditing('ok')
    await waitFor(() => expect(usePartEditorStore.getState().undoStack).toHaveLength(1))
    expect(newExtrude()?.extrude.sketch).toEqual([CIRCLE])

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(featureList('extrude')).toHaveLength(0))
  })

  it('Cancel after a seeded sketch keeps the add and clears only the plane seed', async () => {
    await mountPart(SKETCH_DOC)
    selectIds(['@builtin_plane_top'])
    await act(async () => { fireEvent.click(screen.getByTitle('Sketch')) })
    await waitFor(() => expect(newSketch()?.plane).toBe('@builtin_plane_top'))
    await waitFor(() => expect(usePartEditorStore.getState().undoStack).toHaveLength(2))

    await clickEditing('cancel')
    await waitFor(() => {
      const kept = newSketch()
      expect(kept).toBeDefined()
      expect(kept?.plane).toBeFalsy()
    })
  })

  it('an empty selection adds an extrude with an armed empty profile as today', async () => {
    await mountPart(SKETCH_DOC)
    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })

    const extrude = await waitFor(() => {
      const found = newExtrude()
      expect(found).toBeDefined()
      return found!
    })
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: extrude.id, field: 'sketch', multi: true,
    })
    expect(extrude.extrude.sketch ?? []).toEqual([])
    expect(useEditorState.getState().normalSelection.size).toBe(0)
  })

  it('adding while a previous editor is open leaves the chip-owned id out of the seed', async () => {
    await mountPart(PART_DOC)
    act(() => {
      useEditorState.setState({
        editingFeatureId: 'ex1',
        activePickField: { featureId: 'prev', field: 'faces', multi: true },
        modeStack: ['pick'],
        normalSelection: new Set([CHIP_OWNED, EDGE]),
        selectedPicks: new Map(),
        chipOwnedSelection: new Set([CHIP_OWNED]),
        selectionDomain: deriveSelectionDomain(new Set([CHIP_OWNED, EDGE])),
      })
    })
    await act(async () => { fireEvent.click(screen.getByTitle('Add Fillet')) })

    const fillet = await waitFor(() => {
      const found = featureList('fillet')[0]
      expect(found?.fillet.edges).toEqual([EDGE])
      return found!
    })
    expect(fillet.fillet.edges).not.toContain(CHIP_OWNED)
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: fillet.id, field: 'edges', multi: true,
    })
  })

  it('Add Expression arms nothing and leaves the selection untouched', async () => {
    await mountPart(SKETCH_DOC)
    selectIds([CIRCLE])
    await act(async () => { fireEvent.click(screen.getByTitle('Add Expression')) })

    await waitFor(() => expect(featureList('variable')).toHaveLength(1))
    expect(useEditorState.getState().activePickField).toBeNull()
    expect([...useEditorState.getState().normalSelection]).toEqual([CIRCLE])
  })

  it('Add plane seeds its definition from the face and does not feed the armed plane field', async () => {
    await mountPart(PART_DOC)
    selectIds([FACE])
    await act(async () => { fireEvent.click(screen.getByTitle('Add plane')) })

    const plane = await waitFor(() => {
      const found = userPlanes()[0]
      expect(found).toBeDefined()
      return found!
    })
    await waitFor(() => expect(useEditorState.getState().normalSelection.size).toBe(0))
    expect(plane.definition).toEqual({ mode: 'on_face', face: FACE })
  })
})
