// While a sketch is the open edit every Feature and Sheet tool is closed: an
// add would have to commit the half-authored sketch to exist, and flat view
// writes the persisted sheet view. This pins the page half of the rule: the
// buttons are greyed, the command refuses without writing anything, and the
// edit stays open. A non-sketch feature edit keeps its commit-then-add
// behaviour, which this bug deliberately does not widen.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor, fireEvent, screen, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { executeCommand } from '@/hooks/commandRegistry'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { BUILTIN_FEATURE_IDS } from '@/hooks/usePartDoc'
import { useEditorState } from '@/hooks/useEditorState'
import { NEEDS_CLOSED_SKETCH } from '@/utils/sketchTool'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule({ cancelPendingFit: vi.fn() }))

const SKETCH_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
`

// The built-ins (Origin + three planes) are always prepended on load, so the
// assertions scope to user features.
const userFeatures = () =>
  usePartEditorStore.getState().features.filter(f => !BUILTIN_FEATURE_IDS.has(f.id))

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

function toolButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('.editor-toolbar button:not(.mode-btn):not(.panels-toggle)')]
}

async function renderWithOpenSketch() {
  partDocStoreMock({ content: SKETCH_DOC })
  renderPart()
  await screen.findByTitle('Feature mode')
  fireEvent.click(screen.getByTitle('Feature mode'))
  await screen.findByText("sketch 'Sketch 1'")
  fireEvent.click(screen.getByTitle('Edit sketch'))
  await waitFor(() => expect(useEditorState.getState().activeFeatureId).toBe('sk1'))
  // The evaluated tab is Sketch while the edit is open; the Feature tab below
  // is the manual peek the user in the report took.
  fireEvent.click(screen.getByTitle('Feature mode'))
}

describe('Part - feature adds while a sketch is the open edit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    useEditorState.setState({
      activeFeatureId: null,
      editingFeatureId: null,
      pickBoundary: null,
      rollbackPosition: null,
    })
  })

  it('greys every Feature and Sheet tool, leaving the mode tabs alone', async () => {
    await renderWithOpenSketch()

    const featureTools = toolButtons()
    expect(featureTools).toHaveLength(23)
    for (const button of featureTools) {
      expect(button.disabled, button.title).toBe(true)
      expect(button.title, button.title).not.toContain(NEEDS_CLOSED_SKETCH)
    }
    // The mode tabs stay clickable: a look at another tab is not an edit.
    expect(screen.getByTitle('Sketch mode')).toBeEnabled()
    expect(screen.getByTitle('Sheet metal mode')).toBeEnabled()

    fireEvent.click(screen.getByTitle('Sheet metal mode'))
    const sheetTools = toolButtons()
    expect(sheetTools.map(button => button.title))
      .toEqual(['Convert to sheet metal', 'Edge flange', 'Bend', 'End sheet metal', 'Toggle flat view'])
    for (const button of sheetTools) {
      expect(button.disabled, button.title).toBe(true)
    }
  })

  it('refuses an add command without writing and without closing the sketch', async () => {
    await renderWithOpenSketch()
    const before = userFeatures().map(f => f.kind)

    const result = executeCommand('add_extrude')

    expect(result).toMatchObject({ ok: false, code: 'refused', message: NEEDS_CLOSED_SKETCH })
    expect(userFeatures().map(f => f.kind)).toEqual(before)
    expect(useEditorState.getState().editingFeatureId).toBe('sk1')
    expect(useEditorState.getState().activeFeatureId).toBe('sk1')
  })

  it('refuses flat view with the sketch lock before its sheet lock', async () => {
    await renderWithOpenSketch()
    // This bare part has no sheet metal either; the sketch gate runs first, so
    // the refusal names the open sketch.
    const result = executeCommand('toggle_sheet_view')
    expect(result).toMatchObject({ ok: false, code: 'refused', message: NEEDS_CLOSED_SKETCH })
  })

  it('adds nothing from a greyed tool', async () => {
    await renderWithOpenSketch()
    const before = userFeatures().map(f => f.kind)

    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })
    await act(async () => { fireEvent.click(screen.getByTitle('Sketch')) })

    expect(userFeatures().map(f => f.kind)).toEqual(before)
    expect(useEditorState.getState().editingFeatureId).toBe('sk1')
  })
})

describe('Part - feature adds while a non-sketch edit is open', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    useEditorState.setState({
      activeFeatureId: null,
      editingFeatureId: null,
      pickBoundary: null,
      rollbackPosition: null,
    })
  })

  it('keeps commit-then-add: the open extrude commits and the command adds its feature', async () => {
    partDocStoreMock()
    renderPart()
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))

    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })
    await waitFor(() => expect(userFeatures().map(f => f.kind)).toEqual(['extrude']))
    expect(useEditorState.getState().editingFeatureId).not.toBeNull()

    await act(async () => { executeCommand('add_hole') })
    await waitFor(() => expect(userFeatures().map(f => f.kind)).toEqual(['extrude', 'hole']))
    // The extrude's form committed as its own entry before the hole started;
    // the hole's add sits in its open session.
    expect(usePartEditorStore.getState().undoStack).toHaveLength(1)
  })
})
