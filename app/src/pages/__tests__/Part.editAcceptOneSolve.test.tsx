/**
 * The OK / Cancel press owns the field draft it causes.
 *
 * A real press moves focus to the button, so the focused field's blur commits
 * its draft and the mutation funnel requests a solve built from the live editor
 * state, which is the edit pin. That solve lands before the exit's own request
 * and paints the stack truncated to the edited feature. The press now keeps the
 * field focused (the buttons cancel their own focus move), commits the draft
 * inside its click, and marks that commit as owned by the exit, so the exit
 * re-solve at the restored bar is the one solve for the gesture.
 *
 * Both OK / Cancel pairs (the floating panel header and the tree row) run the
 * same handler, and the suite drives a real page because only the real
 * `usePartDoc` funnel can show whether the draft's apply requested a solve.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { solveViaWorker } from '@/kernel/worker/solverClient'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { executeCommand } from '@/hooks/commandRegistry'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn(),
  cancelSolver: vi.fn(),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

const solveMock = solveViaWorker as ReturnType<typeof vi.fn>

const OK_RESPONSE = { result: {}, bodies: {}, pick_bodies: {}, _build_state: null }

// A feature behind the edited extrude: the edit pin (idx + 1) is what makes the
// draft's own solve discriminate from the exit's full-stack one.
const THREE_FEATURE_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
  - id: ex1
    kind: extrude
    label: Extrude 1
    extrude: { sketch: '$sk1', distance: 10, direction: 'normal' }
  - id: fil1
    kind: fillet
    label: Fillet 1
    edges: []
    radius: 1
`

function distanceInDoc(): unknown {
  const feature = usePartEditorStore.getState().features.find(f => f.id === 'ex1')
  return (feature as { extrude?: { distance?: unknown } } | undefined)?.extrude?.distance
}

function featureIds(): string[] {
  return usePartEditorStore.getState().features.map(f => f.id)
}

function panel(): HTMLElement {
  return document.querySelector('.feature-edit-panel') as HTMLElement
}

/** Loads the three-feature part, opens the extrude's editor and waits for the
 *  enter solve to land, so the next worker call is the press's own. */
async function openExtrudeEditor(): Promise<HTMLElement> {
  render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
  await screen.findByText("extrude 'Extrude 1'", { selector: '.feature-name' })
  fireEvent.click(screen.getByTitle('Feature mode'))
  fireEvent.click(screen.getByTitle('Edit extrude'))
  await waitFor(() => { expect(document.querySelector('.feature-edit-panel')).not.toBeNull() })
  await waitFor(() => { expect(window.__oversolved!.inspect().session.solve.pending).toBe(false) })
  return panel()
}

/** Focuses the distance field for real (the draft starts from the authored
 *  value) and types a new one without leaving it. */
async function typeDistance(value: string): Promise<HTMLElement> {
  const user = userEvent.setup()
  const input = within(panel()).getByLabelText('Distance, millimetres')
  await user.click(input)
  fireEvent.change(input, { target: { value } })
  return input
}

/** A press as the browser delivers it: the button's own default would move
 *  focus, and the click handler must commit the draft itself. */
async function pressExit(button: HTMLElement): Promise<void> {
  await userEvent.setup().click(button)
}

describe('a feature edit exit requests one solve', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    solveMock.mockReset()
    solveMock.mockResolvedValue(OK_RESPONSE)
    partDocStoreMock({ content: THREE_FEATURE_DOC })
    useEditorState.setState({
      normalSelection: new Set(),
      selectedPicks: new Map(),
      activePickField: null,
      modeStack: [],
      editingFeatureId: null,
      pickBoundary: null,
      rollbackPosition: null,
      ghostMode: false,
    })
  })

  it('panel OK: one solve, at the restored bar, with the field value in the document', async () => {
    await openExtrudeEditor()
    const undoBefore = usePartEditorStore.getState().undoStack.length

    await typeDistance('20')
    solveMock.mockClear()
    await pressExit(within(panel()).getByTitle('OK'))
    await waitFor(() => { expect(document.querySelector('.feature-edit-panel')).toBeNull() })

    expect(solveMock).toHaveBeenCalledTimes(1)
    const payload = solveMock.mock.calls[0][0] as {
      features: Array<{ id: string; extrude?: { distance?: unknown } }>
      rollback_position: number
      is_preview: boolean
      pick_boundary?: number
    }
    expect(payload.features.map(f => f.id)).toEqual(['sk1', 'ex1', 'fil1'])
    expect(payload.rollback_position).toBe(3)
    expect(payload.is_preview).toBe(false)
    // The exit solve owns no pick boundary: it rebuilds the whole stack, so the
    // edit-time truncation cannot survive into the model.
    expect('pick_boundary' in payload).toBe(false)
    expect(payload.features.find(f => f.id === 'ex1')?.extrude?.distance).toBe(20)
    expect(distanceInDoc()).toBe(20)

    // The blur landed inside the open session, so OK is still one undo step,
    // and that step carries the field value.
    expect(usePartEditorStore.getState().undoStack.length).toBe(undoBefore + 1)
    await act(async () => { executeCommand('undo') })
    await waitFor(() => { expect(distanceInDoc()).toBe(10) })
    expect(featureIds()).toEqual(['sk1', 'ex1', 'fil1'])
  })

  it('row OK: the same one solve from the pair in the tree row', async () => {
    await openExtrudeEditor()
    const undoBefore = usePartEditorStore.getState().undoStack.length

    await typeDistance('20')
    solveMock.mockClear()
    const row = document.querySelector('.feature-item.editing') as HTMLElement
    await pressExit(within(row).getByTitle('OK'))
    await waitFor(() => { expect(document.querySelector('.feature-edit-panel')).toBeNull() })

    expect(solveMock).toHaveBeenCalledTimes(1)
    const payload = solveMock.mock.calls[0][0] as {
      features: Array<{ id: string; extrude?: { distance?: unknown } }>
      rollback_position: number
      is_preview: boolean
      pick_boundary?: number
    }
    expect(payload.features.map(f => f.id)).toEqual(['sk1', 'ex1', 'fil1'])
    expect(payload.rollback_position).toBe(3)
    expect(payload.is_preview).toBe(false)
    expect('pick_boundary' in payload).toBe(false)
    expect(payload.features.find(f => f.id === 'ex1')?.extrude?.distance).toBe(20)
    expect(distanceInDoc()).toBe(20)

    // The row pair commits the draft inside the same open session, so it is one
    // undo entry carrying the field value, exactly as the panel pair is.
    expect(usePartEditorStore.getState().undoStack.length).toBe(undoBefore + 1)
    await act(async () => { executeCommand('undo') })
    await waitFor(() => { expect(distanceInDoc()).toBe(10) })
    expect(featureIds()).toEqual(['sk1', 'ex1', 'fil1'])
  })

  it('Cancel: the rewind is the one solve and the field value is gone', async () => {
    await openExtrudeEditor()
    const undoBefore = usePartEditorStore.getState().undoStack.length

    await typeDistance('20')
    solveMock.mockClear()
    await pressExit(within(panel()).getByTitle('Cancel'))
    await waitFor(() => { expect(document.querySelector('.feature-edit-panel')).toBeNull() })

    expect(solveMock).toHaveBeenCalledTimes(1)
    // The cancel's restore solve is the full stack under no pick boundary,
    // exactly like OK's: the rewind must not rebuild the edit-time truncation.
    const payload = solveMock.mock.calls[0][0] as {
      features: Array<{ id: string }>
      rollback_position: number
      is_preview: boolean
      pick_boundary?: number
    }
    expect(payload.features.map(f => f.id)).toEqual(['sk1', 'ex1', 'fil1'])
    expect(payload.rollback_position).toBe(3)
    expect('pick_boundary' in payload).toBe(false)
    await waitFor(() => { expect(distanceInDoc()).toBe(10) })
    expect(usePartEditorStore.getState().undoStack.length).toBe(undoBefore)
  })

  it('an ordinary field blur still requests its own preview solve at the edit pin', async () => {
    await openExtrudeEditor()

    await typeDistance('20')
    solveMock.mockClear()
    const taper = within(panel()).getByLabelText('Taper, degrees')
    await userEvent.setup().click(taper)

    // The suppression is a press gesture, not a session mode: leaving the field
    // for another one is the ordinary commit and must keep its own solve.
    await waitFor(() => { expect(solveMock).toHaveBeenCalledTimes(1) })
    const payload = solveMock.mock.calls[0][0] as { rollback_position: number; is_preview: boolean }
    expect(payload.rollback_position).toBe(2)
    expect(payload.is_preview).toBe(true)
    expect(distanceInDoc()).toBe(20)
    expect(document.querySelector('.feature-edit-panel')).not.toBeNull()
  })

  it('OK with no focused field issues one solve and leaves the document alone', async () => {
    await openExtrudeEditor()

    solveMock.mockClear()
    await pressExit(within(panel()).getByTitle('OK'))
    await waitFor(() => { expect(document.querySelector('.feature-edit-panel')).toBeNull() })

    expect(solveMock).toHaveBeenCalledTimes(1)
    expect(distanceInDoc()).toBe(10)
  })

  it('OK with a refused draft issues one solve and leaves the document alone', async () => {
    await openExtrudeEditor()

    await typeDistance('not a number')
    solveMock.mockClear()
    await pressExit(within(panel()).getByTitle('OK'))
    await waitFor(() => { expect(document.querySelector('.feature-edit-panel')).toBeNull() })

    expect(solveMock).toHaveBeenCalledTimes(1)
    expect(distanceInDoc()).toBe(10)
  })
})
