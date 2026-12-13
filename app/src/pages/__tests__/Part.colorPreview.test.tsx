import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { type ReactNode } from 'react'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import Part from '@/pages/Part'
import { Wrapper } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'

// `vi.hoisted`, because the usePartDoc factory below is hoisted above this line
// and reads the spies while building the module.
const mockStartPreviewMode = vi.hoisted(() => vi.fn())
const mockCommitPreview = vi.hoisted(() => vi.fn())
const mockCancelPreview = vi.hoisted(() => vi.fn())
const mockRequestSolve = vi.hoisted(() => vi.fn())
// Holds the undo teardown the page registers, so a test can fire it without
// needing a real undo stack behind the mocked usePartDoc.
const undoTeardown = vi.hoisted(() => ({ current: null as (() => void) | null }))

const STYLED_DOC = vi.hoisted(() => ({
  version: 1,
  kind: 'part',
  features: [],
  part_style: {
    'body-1': { name: 'Test Body', color: '#FF0000', transparency: 0, metalness: 0.3 },
  },
}))
const PARTS = vi.hoisted(() => ({ 'body-1': { id: 'body-1', created_by: 'feature-1', modified_by: [] } }))

vi.mock('../../hooks/usePartDoc', async () =>
  (await import('@/__tests__/test-utils')).partDocMockModule({
    doc: STYLED_DOC,
    bodies: PARTS,
    startPreviewMode: mockStartPreviewMode,
    commitPreview: mockCommitPreview,
    cancelPreview: mockCancelPreview,
    requestSolve: mockRequestSolve,
    registerUndoTeardown: (fn: (() => void) | null) => { undoTeardown.current = fn },
  }))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())

vi.mock('../../components/Toolbar/SketchToolbar', () => ({ default: () => null }))
vi.mock('../../components/layout/AppHeader', () => ({
  default: ({ children, rightContent }: { children: ReactNode; rightContent?: ReactNode }) =>
    <div>{children}{rightContent}</div>,
}))
vi.mock('../../components/layout/MeasurementDisplay', () => ({ default: () => null }))
vi.mock('../../components/dialogs/ExportDialog', () => ({ default: () => null }))
vi.mock('../../components/dialogs/LoadingOverlay', () => ({ default: () => null }))

vi.mock('../../components/dialogs/TileMenu', async () =>
  (await import('@/__tests__/test-utils')).tileMenuMockModule())

vi.mock('../../components/layout/PartDocumentPanel', async () =>
  (await import('@/__tests__/test-utils')).partDocumentPanelMockModule())

describe('Part Color Preview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
    normalSelection: new Set(),
    hoveredSelectionId: null,
    hoveredVertexId: null,
    activeTool: null,
    activePickField: null,
    modeStack: [],
  })
  useSketchUiStore.setState({
  })
  })
  function renderPart() {
    return render(
      <MemoryRouter initialEntries={['/documents/doc-1']}>
        <Routes>
          <Route path="/documents/:uuid" element={<Part />} />
        </Routes>
      </MemoryRouter>,
      { wrapper: Wrapper }
    )
  }

  it('opens color popover from context menu', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))

    expect(screen.getByTestId('context-menu')).toBeInTheDocument()
  })

  it('derives the painted part colours from part_style without a solve', async () => {
    // The colour a body paints with is a document read, never a solve result:
    // a report that says "the colour did not apply" must be able to tell this
    // path from the mesh (bugreports/
    // 20261213_1722_revolve_fails_while_succeeding.md). The viewport half of
    // the pin lives in components/Viewport/__tests__/Viewport.test.tsx.
    renderPart()
    await waitFor(() => {
      expect(useEditorState.getState().partColors).toEqual({ 'body-1': '#FF0000' })
    })
    expect(mockRequestSolve).not.toHaveBeenCalled()
  })

  it('starts preview mode when color popover opens', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))

    expect(mockStartPreviewMode).toHaveBeenCalled()
  })

  it('calls cancelPreview when cancel button is clicked', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))

    const cancelBtn = screen.getByText('Cancel')
    fireEvent.click(cancelBtn)

    expect(mockCancelPreview).toHaveBeenCalled()
  })

  it('calls cancelPreview exactly once when cancel button is clicked twice', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))

    const cancelBtn = screen.getByText('Cancel')
    fireEvent.click(cancelBtn)
    fireEvent.click(cancelBtn)

    expect(mockCancelPreview).toHaveBeenCalledTimes(1)
  })

  it('calls commitPreview when apply button is clicked', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))

    const applyBtn = screen.getByText('Apply')
    fireEvent.click(applyBtn)

    expect(mockCommitPreview).toHaveBeenCalled()
  })

  // A preview that already auto-committed (an escape) reports nothing to
  // cancel. The doc then holds edits the preview no longer owns, so Cancel
  // must close the popover without rewinding it.
  it('cancel after a committed escape does not rewind the doc', async () => {
    mockCancelPreview.mockReturnValue(null)
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))

    fireEvent.click(screen.getByText('Cancel'))

    expect(mockCancelPreview).toHaveBeenCalledTimes(1)
    expect(mockRequestSolve).not.toHaveBeenCalled()
  })

  // The popover once carried its own button copy, which drifted out of step with
  // the app-wide `.btn` system the dialogs use.
  it('uses the shared button classes for its actions', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))

    expect(screen.getByText('Apply').className).toBe('btn btn-primary')
    expect(screen.getByText('Cancel').className).toBe('btn btn-secondary')
  })

  // An undo restores a whole document, so the previewed color is dropped
  // rather than applied or reverted. Leaving the popover on screen would leave
  // Apply/Cancel pointing at a session that no longer exists.
  it('dismisses the popover when undo tears the editor state down', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))
    expect(screen.getByText('Apply')).toBeInTheDocument()

    act(() => { undoTeardown.current?.() })

    expect(screen.queryByText('Apply')).toBeNull()
    expect(mockCancelPreview).not.toHaveBeenCalled()
    expect(mockCommitPreview).not.toHaveBeenCalled()
  })

  // Apply and Cancel each close the popover, and reopening it is a fresh
  // gesture: the second popover's Cancel must reach the hook, not a stale
  // preview from the first pair.
  it('OK-then-Cancel inside an edit keeps the popover tree working', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))
    fireEvent.click(screen.getByText('Apply'))
    expect(mockCommitPreview).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))
    fireEvent.click(screen.getByText('Cancel'))

    expect(mockCancelPreview).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Apply')).toBeNull()
  })

  // cancelPreview returns null whenever no preview is tracked (already
  // committed by an escape, refused mid-session, or resolved at a session
  // start), so the page must close the popover without writing the doc.
  it('cancel after a session exit resolved the preview does not rewind, and the popover still closes', async () => {
    mockCancelPreview.mockReturnValue(null)
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))
    expect(screen.getByText('Apply')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Cancel'))

    expect(mockCancelPreview).toHaveBeenCalledTimes(1)
    expect(mockRequestSolve).not.toHaveBeenCalled()
    expect(screen.queryByText('Apply')).toBeNull()
  })

  it('renders a header icon', async () => {
    renderPart()

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    fireEvent.click(screen.getByText('Color'))

    expect(screen.getByText('palette')).toBeInTheDocument()
  })
})
