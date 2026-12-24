// Page-level flow: the plane row's context board. Its New Sketch slot adds a
// sketch already bound to that plane (no pick step) and drops straight into
// sketch edit. The board itself exists for every plane row; this suite drives
// the tree-row door - the tridot - on a built-in datum plane and on a
// user-defined plane, because the user asked the feature for the tree, not the
// viewport. The last suite covers the viewport's own door, a selected body face.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'
import { NEEDS_CLOSED_SKETCH } from '@/utils/sketchTool'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('../../components/Viewport', async () => {
  const React = await import('react')
  return {
    __esModule: true,
    default: React.forwardRef(function MockViewport(
      props: { onRightClick?: (pos: [number, number]) => void },
      ref: React.Ref<unknown>,
    ) {
      React.useImperativeHandle(ref, () => ({
        autoZoomToFit: vi.fn(),
        alignCameraToFrame: vi.fn(),
        alignCameraToFace: vi.fn(),
        captureScreenshotForSaving: vi.fn(),
      }))
      return <button data-testid="viewport-ctx" onClick={() => props.onRightClick?.([0, 0])} />
    }),
  }
})

vi.mock('@/components/dialogs/TileMenu', async () =>
  (await import('@/__tests__/test-utils')).tileMenuMockModule())

const feature = (id: string) => usePartEditorStore.getState().features.find(f => f.id === id)
const sketchPlane = (id: string) => {
  const found = feature(id)
  return found?.kind === 'sketch' ? found.plane : undefined
}

const USER_PLANE_DOC = `version: 1
kind: part
features:
  - id: Origin
    kind: origin
  - id: Top
    kind: plane
  - id: Front
    kind: plane
  - id: Right
    kind: plane
  - id: p1
    kind: plane
    label: bracket base
`

const SKETCH_DOC = `version: 1
kind: part
features:
  - id: Origin
    kind: origin
  - id: Top
    kind: plane
  - id: Front
    kind: plane
  - id: Right
    kind: plane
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

const menuItem = (name: string) => {
  const button = screen.getAllByRole('button', { name }).find(b => b.closest('[data-testid="context-menu"]'))
  expect(button).toBeDefined()
  return button!
}

// The row's doors, both openers of one board: its tridot, and its own
// right-click. The row is found through its stable tree handle.
function rowElement(id: string) {
  const row = document.querySelector(`[data-oversolved-handle="tree:feature:${id}"]`)
  expect(row).toBeTruthy()
  return row as HTMLElement
}

function rowContextButton(id: string) {
  const dots = rowElement(id).querySelector('.feature-context-btn')
  expect(dots).toBeTruthy()
  return dots as HTMLElement
}

async function openBoardByTridot(planeRowId: string) {
  await act(async () => { fireEvent.click(rowContextButton(planeRowId)) })
}

async function openBoardByRightClick(planeRowId: string) {
  await act(async () => { fireEvent.contextMenu(rowElement(planeRowId), { clientX: 120, clientY: 200 }) })
}

async function pickNewSketch() {
  await act(async () => { fireEvent.click(menuItem('New Sketch')) })
  return waitFor(() => {
    const id = useEditorState.getState().editingFeatureId
    expect(id).not.toBeNull()
    return id!
  })
}

describe('Part - the plane row board opens a sketch on that plane', () => {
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

  it('New Sketch on the Front row lands the sketch on the built-in plane', async () => {
    partDocStoreMock()
    renderPart()
    await screen.findByTitle('Feature mode')

    await openBoardByTridot('Front')
    const sketchId = await pickNewSketch()
    await waitFor(() => expect(sketchPlane(sketchId)).toBe('@builtin_plane_front'))
    expect(feature(sketchId)?.kind).toBe('sketch')
  })

  it('the Front row responds to a real right-click, the same board as its tridot', async () => {
    partDocStoreMock()
    renderPart()
    await screen.findByTitle('Feature mode')

    await openBoardByRightClick('Front')
    const sketchId = await pickNewSketch()
    await waitFor(() => expect(sketchPlane(sketchId)).toBe('@builtin_plane_front'))
    expect(feature(sketchId)?.kind).toBe('sketch')
  })

  it('New Sketch on a user plane row lands the sketch on that plane', async () => {
    partDocStoreMock({ content: USER_PLANE_DOC })
    renderPart()
    await screen.findByTitle('Feature mode')

    await openBoardByRightClick('p1')
    const sketchId = await pickNewSketch()
    await waitFor(() => expect(sketchPlane(sketchId)).toBe('@p1'))
    expect(feature(sketchId)?.kind).toBe('sketch')
  })

  // The board is built when the menu opens; a sketch edit can start afterwards
  // (another door, an undo, a deferred add) while the menu is still up. The
  // item's direct page handler must read the part-edit gate itself, not trust
  // the board it was built into.
  it('refuses New Sketch from a board opened before the sketch edit started', async () => {
    partDocStoreMock({ content: SKETCH_DOC })
    renderPart()
    await screen.findByTitle('Feature mode')

    await openBoardByTridot('Front')
    expect(menuItem('New Sketch')).toBeDefined()

    fireEvent.click(screen.getByTitle('Edit sketch'))
    await waitFor(() => expect(useEditorState.getState().activeFeatureId).toBe('sk1'))

    await act(async () => { fireEvent.click(menuItem('New Sketch')) })

    await waitFor(() => expect(screen.getByText(NEEDS_CLOSED_SKETCH)).toBeInTheDocument())
    expect(useEditorState.getState().editingFeatureId).toBe('sk1')
    // The direct entry refused: no second sketch landed on the plane.
    expect(usePartEditorStore.getState().features.filter(f => f.kind === 'sketch')).toHaveLength(1)
  })
})

describe('Part - New Sketch on a selected body face', () => {
  const FACE = '?1;@u|f@body_ex1:flatface'
  const EDGE = '?1;@u|e@body_ex1:straightedge'

  it('drops the face it sketches on from the selection and carries the other picks in', async () => {
    partDocStoreMock()
    renderPart()
    await screen.findByTitle('Feature mode')
    act(() => {
      useEditorState.setState({
        normalSelection: new Set([FACE, EDGE]),
        chipOwnedSelection: new Set(),
        activePickField: null,
        activeFeatureId: null,
        editingFeatureId: null,
        rollbackPosition: null,
        hoveredSelectionId: FACE,
        hoveredFaceNormal: [0, 0, 1],
        hoveredFaceCenter: [0, 0, 10],
      })
    })

    await act(async () => { fireEvent.click(screen.getByTestId('viewport-ctx')) })
    const sketchId = await pickNewSketch()
    await waitFor(() => expect(useEditorState.getState().activeFeatureId).toBe(sketchId))
    expect(sketchPlane(sketchId)).toBe(FACE)
    expect(useEditorState.getState().normalSelection).toEqual(new Set([EDGE]))
  })
})
