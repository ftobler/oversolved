// A hidden built-in plane is drawn only while selected, without changing the
// document or `visibleFeatures`. These page-level tests pin the paths around
// that rule: the tree eye still writes visible: true, New Sketch drops the
// plane it uses from the selection, and the Plane field of an open sketch
// leaves a hidden plane hidden once its pick clears.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'
import { hiddenSelectedBuiltinPlanes } from '@/utils/featureVisibility'
import { editReferencesFor } from '@/components/editors/editReferences'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())

vi.mock('@/components/dialogs/TileMenu', async () =>
  (await import('@/__tests__/test-utils')).tileMenuMockModule())

const HIDDEN_PLANES_DOC = `version: 1
kind: part
features:
  - id: Origin
    kind: origin
  - id: Top
    kind: plane
    visible: false
  - id: Front
    kind: plane
    visible: false
  - id: Right
    kind: plane
    visible: false
  - id: sk1
    kind: sketch
    plane: '@builtin_plane_front'
`

const shown = (id: string) => usePartEditorStore.getState().visibleFeatures.has(id)
const feature = (id: string) => usePartEditorStore.getState().features.find(f => f.id === id)
const sketchPlane = (id: string) => {
  const found = feature(id)
  return found?.kind === 'sketch' ? found.plane : undefined
}

function rowElement(id: string): HTMLElement {
  const row = document.querySelector(`[data-oversolved-handle="tree:feature:${id}"]`)
  if (row === null) throw new Error(`no feature row for ${id}`)
  return row as HTMLElement
}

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

const menuItem = (name: string) => {
  const button = screen.getAllByRole('button', { name }).find(b => b.closest('[data-testid="context-menu"]'))
  expect(button).toBeDefined()
  return button!
}

function selectedHiddenPlanes(): ReadonlySet<string> {
  const editor = useEditorState.getState()
  const features = usePartEditorStore.getState().features
  const selected = new Set(editor.normalSelection)
  for (const ref of editReferencesFor(editor.editingFeatureId, features)) selected.add(ref)
  return hiddenSelectedBuiltinPlanes(features, selected)
}

describe('Part - hidden selected planes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
      normalSelection: new Set(),
      chipOwnedSelection: new Set(),
      activePickField: null,
      modeStack: [],
      editingFeatureId: null,
      pickBoundary: null,
      rollbackPosition: null,
    })
    useSketchEditorStore.setState({
      normalSelection: new Set(),
      hoveredSelectionId: null,
    })
  })

  it('keeps a hidden selected plane reading hidden in the tree, and its eye writes visible: true', async () => {
    partDocStoreMock({ content: HIDDEN_PLANES_DOC })
    renderPart()
    await screen.findByTitle('Feature mode')
    await waitFor(() => expect(shown('sk1')).toBe(true))
    expect(shown('Front')).toBe(false)

    fireEvent.click(screen.getByTitle('Feature mode'))
    act(() => { useEditorState.setState({ normalSelection: new Set(['@builtin_plane_front']) }) })
    const row = rowElement('Front')
    const eye = row.querySelector('.feature-visibility-btn')
    expect(eye?.getAttribute('aria-label')).toBe('Show')

    await act(async () => { fireEvent.click(eye!) })
    await waitFor(() => expect(shown('Front')).toBe(true))
    expect(usePartEditorStore.getState().doc?.features?.find(f => f.id === 'Front')?.visible).not.toBe(false)
    await waitFor(() => expect(row.querySelector('.feature-visibility-btn')?.getAttribute('aria-label')).toBe('Hide'))
  })

  it('hiding a selected plane closes its eye but keeps it on screen until deselected', async () => {
    partDocStoreMock()
    renderPart()
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(shown('Front')).toBe(true))

    act(() => { useEditorState.setState({ normalSelection: new Set(['@builtin_plane_front']) }) })
    const row = rowElement('Front')
    await act(async () => { fireEvent.click(row.querySelector('.feature-visibility-btn')!) })
    await waitFor(() => expect(shown('Front')).toBe(false))
    expect(feature('Front')?.visible).toBe(false)
    await waitFor(() => expect(row.querySelector('.feature-visibility-btn')?.getAttribute('aria-label')).toBe('Show'))
    expect(selectedHiddenPlanes().has('Front')).toBe(true)

    act(() => { useEditorState.setState({ normalSelection: new Set() }) })
    expect(selectedHiddenPlanes().has('Front')).toBe(false)
  })

  it('drops a selected plane from the selection when the first New Sketch hides the planes', async () => {
    partDocStoreMock()
    renderPart()
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(feature('Front')).toBeDefined())

    act(() => { useEditorState.setState({ normalSelection: new Set(['@builtin_plane_front']) }) })
    await act(async () => { fireEvent.click(rowElement('Front').querySelector('.feature-context-btn')!) })
    await act(async () => { fireEvent.click(menuItem('New Sketch')) })
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).not.toBeNull())

    await waitFor(() => expect(feature('Front')?.visible).toBe(false))
    expect(useEditorState.getState().normalSelection.has('@builtin_plane_front')).toBe(false)
    expect(selectedHiddenPlanes().has('Front')).toBe(false)
    expect(shown('Front')).toBe(false)
  })

  it('picking a hidden plane in the Plane field of an open sketch leaves it hidden after the pick', async () => {
    partDocStoreMock({ content: HIDDEN_PLANES_DOC })
    renderPart()
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(shown('sk1')).toBe(true))
    expect(shown('Top')).toBe(false)

    fireEvent.click(screen.getByTitle('Edit sketch'))
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe('sk1'))
    const chip = document.querySelector('.feature-pick-chip')
    expect(chip).not.toBeNull()
    await act(async () => { fireEvent.click(chip!) })
    await waitFor(() => expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: 'sk1', field: 'plane',
    }))
    await waitFor(() => expect(shown('Top')).toBe(true))

    act(() => { useSketchEditorStore.getState().toggleNormalSelection('@builtin_plane_top') })
    await waitFor(() => expect(sketchPlane('sk1')).toBe('@builtin_plane_top'))
    await waitFor(() => expect(useEditorState.getState().activePickField).toBeNull())
    await waitFor(() => expect(shown('Top')).toBe(false))
    expect(useEditorState.getState().normalSelection.has('@builtin_plane_top')).toBe(false)
    expect(selectedHiddenPlanes().size).toBe(0)
    expect(feature('Top')?.visible).toBe(false)
  })
})
