// The colour a body paints with is derived through identity-keyed memos from
// doc.part_style. A document loaded from IDB already carries part_style, so a
// live reconcile that merely changes its entries in place left the published
// map with the same identity: partColors never recomputed and the viewport kept
// drawing the old colour until reload. This suite runs the REAL usePartDoc
// under the page (stubbing only the document and solver seams) and pins the
// editorState publications the viewport reads.
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { type ReactNode } from 'react'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { usePartEditorCallbacks } from '@/contexts/PartEditorContext'
import type { BuildContextMenuCallbacks } from '@/pages/buildContextMenu'
import type { PartDoc } from '@/types/cad'
import Part from '@/pages/Part'
import { Wrapper } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'

const makeDoc = (): PartDoc => ({
  version: 1,
  kind: 'part',
  features: [{ id: 'extrude-1', kind: 'extrude', label: 'first' }],
  part_style: {
    'body-1': { name: 'Test Body', color: '#FF0000' },
    'body-2': { name: 'Second Body', color: '#0000FF' },
  },
} as unknown as PartDoc)

const docRef = vi.hoisted(() => ({ current: null as PartDoc | null }))
const reSolve = vi.hoisted(() => vi.fn())
const menuCallbacks = vi.hoisted(() => ({ current: null as BuildContextMenuCallbacks | null }))

vi.mock('@/hooks/useDocumentState', async () => {
  const { BUILTIN_FEATURE_DEFAULTS, BUILTIN_FEATURE_IDS } = await import('@/utils/builtins')
  const react = await import('react')
  return {
    BUILTIN_FEATURE_DEFAULTS,
    BUILTIN_FEATURE_IDS,
    useDocumentState: () => {
      const [doc, setDocState] = react.useState(() => docRef.current)
      const setDoc = react.useCallback((d: PartDoc) => {
        docRef.current = d
        setDocState(d)
      }, [])
      return {
        doc, setDoc, docRef, docName: 'test', setDocName: vi.fn(),
        loading: false, error: null, setError: vi.fn(),
        saveDoc: vi.fn(), renameDoc: vi.fn(), cloneDoc: vi.fn(),
      }
    },
  }
})

vi.mock('@/hooks/useSolver', () => ({
  useSolver: () => ({
    solveResults: {}, setSolveResults: vi.fn(),
    bodies: {
      'body-1': { id: 'body-1', created_by: 'extrude-1', modified_by: [] },
      'body-2': { id: 'body-2', created_by: 'extrude-1', modified_by: [] },
    },
    pickBodies: {}, pickStateReady: true,
    solving: false, solveError: null, setSolveError: vi.fn(), solveResult: null,
    featureTimings: {}, reSolve, validation: null,
  }),
}))

vi.mock('@/pages/buildContextMenu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/pages/buildContextMenu')>()
  return {
    ...actual,
    buildContextMenu: (
      input: Parameters<typeof actual.buildContextMenu>[0],
      callbacks: BuildContextMenuCallbacks,
    ) => {
      menuCallbacks.current = callbacks
      return actual.buildContextMenu(input, callbacks)
    },
  }
})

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

vi.mock('../../components/layout/PartDocumentPanel', () => ({
  PartDocumentPanel: () => {
    const { onRightClick, onMutation } = usePartEditorCallbacks()
    return (
      <div>
        <button
          data-testid="context-btn-body-1"
          onClick={(e) => onRightClick([e.clientX, e.clientY], 'body:body-1', 'parts')}
        >menu</button>
        <button
          data-testid="preview-color"
          onClick={() => onMutation({ type: 'set_part_color', bodyId: 'body-1', color: '#00ff00' })}
        >color</button>
        <button
          data-testid="preview-color-2"
          onClick={() => onMutation({ type: 'set_part_color', bodyId: 'body-1', color: '#00aa44' })}
        >color 2</button>
        <button
          data-testid="hide-body"
          onClick={() => onMutation({ type: 'set_body_visibility', bodyId: 'body-1', visible: false })}
        >hide</button>
      </div>
    )
  },
}))

const partColors = () => useEditorState.getState().partColors

function contextCallbacks(): BuildContextMenuCallbacks {
  if (!menuCallbacks.current) throw new Error('context menu was never built')
  return menuCallbacks.current
}

describe('Part color derived from a loaded part_style', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    docRef.current = makeDoc()
    menuCallbacks.current = null
    useEditorState.setState({
      normalSelection: new Set(),
      hoveredSelectionId: null,
      hoveredVertexId: null,
      activeTool: null,
      activePickField: null,
      modeStack: [],
    })
    useSketchUiStore.setState({})
  })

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

  it('updates partColors on two consecutive colour edits of a loaded doc', async () => {
    renderPart()
    await waitFor(() => expect(partColors()).toEqual({ 'body-1': '#FF0000', 'body-2': '#0000FF' }))

    fireEvent.click(screen.getByTestId('preview-color'))
    await waitFor(() => expect(partColors()['body-1']).toBe('#00FF00'))

    fireEvent.click(screen.getByTestId('preview-color-2'))
    await waitFor(() => expect(partColors()['body-1']).toBe('#00AA44'))
  })

  it('updates partColors through the one-part popover Apply (commitPreview)', async () => {
    renderPart()
    await waitFor(() => expect(partColors()['body-1']).toBe('#FF0000'))

    // Trigger the context menu once so the page hands its callbacks over.
    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    act(() => { contextCallbacks().onSetPartColorPopover({ partId: 'body-1', position: [10, 10] }) })
    expect(screen.getByText('Apply')).toBeInTheDocument()

    const input = screen.getByPlaceholderText('#RRGGBB')
    fireEvent.change(input, { target: { value: '#123456' } })
    await waitFor(() => expect(partColors()['body-1']).toBe('#123456'))
    fireEvent.click(screen.getByText('Apply'))
    await waitFor(() => expect(partColors()['body-1']).toBe('#123456'))
  })

  it('updates partColors for every target through the multi-part popover Apply', async () => {
    renderPart()
    await waitFor(() => expect(partColors()).toEqual({ 'body-1': '#FF0000', 'body-2': '#0000FF' }))

    fireEvent.click(screen.getByTestId('context-btn-body-1'))
    act(() => {
      contextCallbacks().onSetPartColorPopover({
        partId: 'body-1', partIds: ['body-1', 'body-2'], position: [10, 10],
      })
    })
    expect(screen.getByText('Apply')).toBeInTheDocument()

    const input = screen.getByPlaceholderText('#RRGGBB')
    fireEvent.change(input, { target: { value: '#ABCDEF' } })
    fireEvent.click(screen.getByText('Apply'))

    await waitFor(() => expect(partColors()).toEqual({ 'body-1': '#ABCDEF', 'body-2': '#ABCDEF' }))
  })

  it('hides a body on a loaded doc without waiting for a solve', async () => {
    renderPart()
    await waitFor(() => expect(usePartEditorStore.getState().visibleParts?.has('body-1')).toBe(true))
    const before = usePartEditorStore.getState().visibleParts

    fireEvent.click(screen.getByTestId('hide-body'))

    await waitFor(() => {
      const visible = usePartEditorStore.getState().visibleParts
      expect(visible).not.toBe(before)
      expect(visible?.has('body-1')).toBe(false)
      expect(visible?.has('body-2')).toBe(true)
    })
  })
})
