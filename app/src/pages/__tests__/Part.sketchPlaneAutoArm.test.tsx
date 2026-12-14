/**
 * A sketch saved without a plane opens its editor with the Plane chip already
 * armed: the plane is the only next step the sketch has, so the user should not
 * have to click the empty chip first. Switching to a drawing tool abandons that
 * pick, and abandoning an in-editor plane pick must NOT close the session the
 * user is working in (the plane-on-face FSM's cancel rule belongs to a fresh
 * sketch still waiting for its first plane, `Part.planeOnFace.test.tsx`).
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { initializeTools } from '@/tools'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

const SKETCH_NO_PLANE_DOC = `version: 11
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
`

function renderPart() {
  return render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  useEditorState.setState({
    editingFeatureId: null,
    rollbackPosition: null,
    pickBoundary: null,
    activePickField: null,
    modeStack: [],
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
  })
  useSketchEditorStore.getState().setActiveTool(null)
})

describe('Part - a sketch without a plane opens with its Plane chip armed', () => {
  beforeAll(() => { initializeTools() })

  it('arms the plane and keeps the editor open when a drawing tool takes the pick over', async () => {
    partDocStoreMock({ content: SKETCH_NO_PLANE_DOC })
    renderPart()
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))

    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())
    fireEvent.click(screen.getByTitle('Edit sketch'))
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe('sk1'))
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: 'sk1', field: 'plane',
    })
    // The store arm reaches the visible Plane chip, the same chip
    // Part.planePickChip.test.tsx renders.
    const chip = document.querySelector('.feature-pick-chip')
    expect(chip).not.toBeNull()
    expect(chip!.classList.contains('picking')).toBe(true)

    // The user reaches for the line tool instead of picking a plane.
    await act(async () => { useSketchEditorStore.getState().setActiveTool('line') })

    expect(useSketchEditorStore.getState().activePickField).toBeNull()
    expect(document.querySelector('.feature-pick-chip')!.classList.contains('picking')).toBe(false)
    expect(useEditorState.getState().editingFeatureId).toBe('sk1')
    expect(screen.getByTitle('Sketch mode').className).toContain('active')
  })
})
