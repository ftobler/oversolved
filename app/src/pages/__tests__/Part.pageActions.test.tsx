// The Part page's callback layer: the Save button, the breadcrumb rename, the
// header debug toggles, the tree's rebuild and rollback hooks, and the body /
// feature / plane right-click actions. Each callback is a thin wrapper around a
// store or hook call, so these mount the real page and drive the seam the real
// component would, then assert the call the orchestration layer owes.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { Wrapper } from '@/__tests__/test-utils'
import { usePartEditorStore, DEFAULT_PART_EDITOR_DATA } from '@/stores/partEditorStore'
import { getSketchCallback, useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useDevSettingsStore } from '@/stores/devSettingsStore'
import { executeCommand } from '@/hooks/commandRegistry'
import { MAX_STEP_IMPORT_BYTES } from '@/persistence/stepImport'
import { useEditorState } from '@/hooks/useEditorState'
import { setSketchSolver, resetSketchSolver } from '@/kernel/features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { PartDoc, PartStyleEntry } from '@/types/cad'
import { builtinPlaneTransform } from '@/utils/geometry/partSnapProjection'

const solveBytes = loadSolver()

const F = vi.hoisted(() => {
  const doc: PartDoc = {
    version: 1,
    kind: 'part',
    features: [
      { id: 'Origin', kind: 'origin' },
      { id: 'Front', kind: 'plane' },
      // extrude1 consumes sketch1, which would auto-hide it; the sketch-edit
      // tests set editingFeatureId directly (no enterEdit force-show), so the
      // spent auto_hidden flag keeps the sketch on screen as the app would.
      { id: 'sketch1', kind: 'sketch', label: 'Sketch 1', plane: '@builtin_plane_front', auto_hidden: true, constraints: [{ id: 'c1', kind: 'superfluous' }] },
      { id: 'extrude1', kind: 'extrude', label: 'Extrude 1', extrude: { sketch: '$sketch1', distance: 10 } },
      { id: 'plane1', kind: 'plane', label: 'Plane 1' },
      // A sketch off the builtin planes: Normal to must frame its solved
      // frame, which no builtin-id lookup can know.
      { id: 'sketch2', kind: 'sketch', label: 'Sketch 2', plane: '@plane1',
        constraints: [{ id: 'proj_face', kind: 'projection', source: '?face', members: { 'u|e_aaaa': 'proj_face.aaaaaaaa' } }] },
      // The reported rename flow: a variable's label is its expression name, so
      // the rename dialog owns the identifier rule.
      { id: 'var1', kind: 'variable', label: 'width', variable: { expression: '10' } },
    ],
    part_style: { 'body-1': { name: 'Body One', color: '#FF0000' } },
  }
  const parts = { 'body-1': { id: 'body-1', created_by: 'extrude1', modified_by: [] } }
  const self = {
    doc,
    bodies: parts,
    solve: {
      sketch1: { solved: {}, constraints: { c1: { superfluous: true } } },
      extrude1: { solved: {} },
      plane1: { plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [1, 2, 3] } },
      sketch2: { solved: {}, plane_transform: { rotation: [0, 0, -1, 0, 1, 0, 1, 0, 0], origin: [4, 5, 6] },
        projection_members: {
          proj_face: {
            members: { 'u|e_aaaa': 'proj_face.aaaaaaaa' },
            entities: [{ id: 'proj_face.aaaaaaaa', kind: 'line', params: [0, 0, 10, 0] }],
            orphans: [],
          },
        } },
    },
  }
  return self
})

const h = vi.hoisted(() => ({
  requestSolve: vi.fn(),
  handleMutation: vi.fn(),
  commitMutationGroup: vi.fn(),
  commitEditSession: vi.fn(),
  cancelEditSession: vi.fn(),
  saveDoc: vi.fn(async () => true),
  renameDoc: vi.fn(async () => true),
  setError: vi.fn(),
  startPreviewMode: vi.fn(),
  commitPreview: vi.fn(),
  cancelPreview: vi.fn(),
  alignFace: vi.fn(),
  alignFrame: vi.fn(),
  exportOpen: vi.fn(),
  registryCreate: vi.fn(async () => ({ id: 'file-1' })),
}))

vi.mock('@/persistence/fileRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence/fileRegistry')>()
  return { ...actual, getFileRegistry: () => ({ create: h.registryCreate }) }
})

vi.mock('@/hooks/usePartDoc', async () =>
  (await import('@/__tests__/test-utils')).partDocMockModule({
    doc: F.doc,
    docRef: { current: F.doc },
    bodies: F.bodies,
    // A getter so a test can swap the solve map and force the Part effect to
    // re-register its session ports.
    solveResults: () => F.solve,
    requestSolve: h.requestSolve,
    handleMutation: h.handleMutation,
    commitMutationGroup: h.commitMutationGroup,
    commitEditSession: h.commitEditSession,
    cancelEditSession: h.cancelEditSession,
    saveDoc: h.saveDoc,
    renameDoc: h.renameDoc,
    setError: h.setError,
    startPreviewMode: h.startPreviewMode,
    commitPreview: h.commitPreview,
    cancelPreview: h.cancelPreview,
    docName: 'Bracket',
  }))

vi.mock('@/pages/PartExportImport', async () => {
  const React = await import('react')
  return {
    __esModule: true,
    default: React.forwardRef(function PartExportImportMock(_props: unknown, ref: import('react').Ref<unknown>) {
      React.useImperativeHandle(ref, () => ({ openExport: h.exportOpen }))
      return null
    }),
  }
})

vi.mock('@/components/Viewport', async () => {
  const React = await import('react')
  return {
    __esModule: true,
    default: React.forwardRef(function MockViewport(
      props: { onRightClick?: (pos: [number, number]) => void; readout?: import('react').ReactNode },
      ref: import('react').Ref<unknown>,
    ) {
      React.useImperativeHandle(ref, () => ({
        autoZoomToFit: vi.fn(),
        cancelPendingFit: vi.fn(),
        captureScreenshotForSaving: vi.fn(),
        capturePreviewThumbnail: vi.fn(),
        alignCameraToFace: h.alignFace,
        alignCameraToFrame: h.alignFrame,
      }))
      return (
        <div data-testid="viewport">
          <button data-testid="viewport-ctx" onClick={() => props.onRightClick?.([0, 0])} />
          <div data-testid="viewport-readout">{props.readout}</div>
        </div>
      )
    }),
  }
})

vi.mock('@/components/layout/PartDocumentPanel', async () => {
  const { usePartEditorStore: useStore } = await import('@/stores/partEditorStore')
  const { usePartEditorCallbacks } = await import('@/contexts/PartEditorContext')
  return {
    PartDocumentPanel: () => {
      const features = useStore(s => s.features)
      const parts = useStore(s => s.parts)
      const { onRightClick, onRebuild, onSetRollbackPosition, onRename, onEditCommit, onEditCancel, onToggleSuppression } = usePartEditorCallbacks()
      return (
        <div data-testid="sidebar">
          {features.map(f => (
            <button key={f.id} data-testid={`feature-ctx-${f.id}`} onClick={() => onRightClick([0, 0], f.id, 'tree')}>{f.id}</button>
          ))}
          {/* The tree row's unsuppress button, as FeatureItemActions calls it. */}
          {features.map(f => (
            <button key={f.id} data-testid={`feature-unsuppress-${f.id}`} onClick={() => onToggleSuppression?.(f.id, false)} />
          ))}
          {Object.keys(parts ?? {}).map(id => (
            <button key={id} data-testid={`body-ctx-${id}`} onClick={() => onRightClick([0, 0], `body:${id}`, 'parts')}>{id}</button>
          ))}
          <button data-testid="sidebar-rebuild" onClick={() => onRebuild?.()} />
          <button data-testid="sidebar-rollback" onClick={() => onSetRollbackPosition(2)} />
          <button data-testid="sidebar-rename" onClick={() => onRename?.('sketch1', 'New Name')} />
          <button data-testid="sidebar-edit-ok" onClick={() => onEditCommit()} />
          <button data-testid="sidebar-edit-cancel" onClick={() => onEditCancel()} />
        </div>
      )
    },
  }
})

vi.mock('@/components/layout/AppHeader', () => ({
  default: ({ children, rightContent, breadcrumb }: { children?: import('react').ReactNode; rightContent?: import('react').ReactNode; breadcrumb?: import('react').ReactNode }) => (
    <div data-testid="header">{breadcrumb}{children}{rightContent}</div>
  ),
}))

vi.mock('@/components/Toolbar/SketchToolbar', () => ({ default: () => null }))
vi.mock('@/components/layout/MeasurementDisplay', () => ({ default: () => null }))
vi.mock('@/components/dialogs/LoadingOverlay', () => ({ default: () => null }))
vi.mock('@/components/dialogs/TileMenu', async () =>
  (await import('@/__tests__/test-utils')).tileMenuMockModule())
vi.mock('@/hooks/useWorkspaceName', () => ({ useWorkspaceName: () => 'WS' }))

const partTree = () => (
  <MemoryRouter initialEntries={['/workspaces/ws-1/entries/doc-1']}>
    <Routes>
      <Route path="/workspaces/:workspaceId/entries/:entryId" element={<Part />} />
    </Routes>
  </MemoryRouter>
)

function renderPart() {
  return render(partTree(), { wrapper: Wrapper })
}

// The header now also carries an Export button, so a menu label can name more
// than one control. The context-menu callers want the item inside the open menu.
const menuItem = (name: string | RegExp) => {
  const buttons = screen.getAllByRole('button', { name })
  return buttons.find(button => button.closest('[data-testid="context-menu"]')) ?? buttons[0]
}

describe('Part page actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.saveDoc.mockResolvedValue(true)
    h.renameDoc.mockResolvedValue(true)
    usePartEditorStore.setState({
    ...DEFAULT_PART_EDITOR_DATA,
    features: F.doc.features,
    doc: F.doc,
    parts: F.bodies,
    solveResults: F.solve,
  })
  useEditorState.setState({
    partStyle: F.doc.part_style,
    editingFeatureId: null,
    rollbackPosition: null,
    pickBoundary: null,
  })
    useEditorState.setState({
    normalSelection: new Set(),
    hoveredSelectionId: null,
    hoveredVertexId: null,
    hoveredFaceNormal: null,
    hoveredFaceCenter: null,
    activeTool: null,
    activePickField: null,
    modeStack: [],
  })
  useSketchUiStore.setState({
    showConstraintTiles: false,
  })
    useDevSettingsStore.setState({ validateOnRebuild: false })
  })

  it('re-registers the freeze ports after a new solve and freezes on the page delete', () => {
    const view = renderPart()
    expect(typeof getSketchCallback('getDoc')).toBe('function')
    expect(typeof getSketchCallback('getProjectionMembers')).toBe('function')

    // A solve publishes a new solve map; the Part effect re-runs and must own
    // the freeze ports again, not leave them to a separate effect it clears.
    F.solve = {
      ...F.solve,
      sketch2: {
        ...F.solve.sketch2,
        projection_members: {
          proj_face: {
            members: { 'u|e_aaaa': 'proj_face.aaaaaaaa' },
            entities: [{ id: 'proj_face.aaaaaaaa', kind: 'line', params: [0, 0, 10, 0] }],
            orphans: [],
          },
        },
      },
    }
    view.rerender(partTree())
    expect(typeof getSketchCallback('getDoc')).toBe('function')
    expect(typeof getSketchCallback('getProjectionMembers')).toBe('function')

    useEditorState.setState({
      activeFeatureId: 'sketch2',
      normalSelection: new Set(['constraint:sketch2:proj_face']),
    })
    act(() => { useEditorState.getState().deleteSelected() })
    expect(h.handleMutation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'delete',
      materialize: [{ id: 'proj_face.aaaaaaaa', kind: 'line', params: [0, 0, 10, 0] }],
    }))
  })

  it('the toolbar Save writes the open document through saveDoc and clears the banner', async () => {
    renderPart()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })

    expect(h.saveDoc).toHaveBeenCalledWith('doc-1', F.doc, expect.any(Function))
    expect(h.setError).toHaveBeenCalledWith(null)
  })

  it('renaming from the header rename button routes to renameDoc with the route entry id', async () => {
    renderPart()

    fireEvent.click(screen.getByRole('button', { name: 'Rename document' }))
    const input = screen.getByLabelText('Name')
    fireEvent.change(input, { target: { value: 'New Bracket' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })

    expect(h.renameDoc).toHaveBeenCalledWith('doc-1', 'New Bracket')
  })

  it('the header toggle opens the debug drawer', () => {
    renderPart()
    expect(document.querySelector('.debug-drawer')).toBeNull()

    fireEvent.click(screen.getByTitle('Toggle debug panel (F2)'))
    expect(document.querySelector('.debug-drawer')).not.toBeNull()

    // The collision render moved into the viewport's view-options dropdown, so
    // the header no longer owns it.
    expect(screen.queryByTitle('Show debug collision rendering')).toBeNull()
  })

  it('the tree Rebuild re-solves the current document with the cache bypassed', async () => {
    renderPart()

    await act(async () => { fireEvent.click(screen.getByTestId('sidebar-rebuild')) })

    expect(h.requestSolve).toHaveBeenCalledWith({ bypassCache: true, validate: false })
  })

  it('a rollback drag writes the position through the set_rollback mutation', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('sidebar-rollback'))

    expect(useEditorState.getState().rollbackPosition).toBe(2)
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_rollback', position: 2 })
  })

  it('the tree rename routes to the rename_feature mutation', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('sidebar-rename'))

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'rename_feature', featureId: 'sketch1', label: 'New Name' })
  })

  it('the feature context menu Rebuild re-solves and closes the menu', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
    fireEvent.click(menuItem('Rebuild'))

    expect(h.requestSolve).toHaveBeenCalledWith()
    expect(screen.queryByTestId('context-menu')).toBeNull()
  })

  it('the feature context menu Suppress toggles suppression through the mutation path', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
    fireEvent.click(menuItem('Suppress'))

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_feature_suppression', featureId: 'extrude1', suppressed: true })
  })

  it('the feature context menu Suppress closes the editor when it is that feature', () => {
    useEditorState.setState({ editingFeatureId: 'extrude1' })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
    fireEvent.click(menuItem('Suppress'))

    // The solve now skips the feature, so an open editor would show a preview
    // that no longer exists.
    expect(useEditorState.getState().editingFeatureId).toBeNull()
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_feature_suppression', featureId: 'extrude1', suppressed: true })
  })

  it('the feature context menu Suppress drops the ids of every suppressed feature from the selection', () => {
    useEditorState.setState({
      normalSelection: new Set([
        'entity:sketch1:e1',
        'vertex:sketch1:e1:start',
        'constraint:sketch1:c1',
        '@sketch1',
        '@plane1',
      ]),
    })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-sketch1'))
    // The right-clicked row is in the selection, so the verb acts on the whole
    // selection: both authored features go, and both feature ids leave it.
    fireEvent.click(menuItem('Suppress 2 features'))

    expect(useEditorState.getState().normalSelection).toEqual(new Set())
  })

  it('the feature context menu Unsuppress toggles a suppressed feature back on', () => {
    const extrude = F.doc.features!.find(f => f.id === 'extrude1') as { suppressed?: boolean }
    extrude.suppressed = true
    try {
      renderPart()
      fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
      fireEvent.click(menuItem('Unsuppress'))

      expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_feature_suppression', featureId: 'extrude1', suppressed: false })
    } finally {
      delete extrude.suppressed
    }
  })

  it('the tree row unsuppress button routes the same mutation the menu Unsuppress does', () => {
    const extrude = F.doc.features!.find(f => f.id === 'extrude1') as { suppressed?: boolean }
    extrude.suppressed = true
    try {
      renderPart()
      fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
      fireEvent.click(menuItem('Unsuppress'))
      const fromMenu = h.handleMutation.mock.calls.at(-1)
      h.handleMutation.mockClear()

      fireEvent.click(screen.getByTestId('feature-unsuppress-extrude1'))

      // One recorded mutation through the doc hook, identical to the menu's.
      expect(h.handleMutation).toHaveBeenCalledTimes(1)
      expect(h.handleMutation.mock.calls[0]).toEqual(fromMenu)
      expect(fromMenu).toEqual([{ type: 'set_feature_suppression', featureId: 'extrude1', suppressed: false }])
    } finally {
      delete extrude.suppressed
    }
  })

  it('the feature context menu Hide on a reference row routes set_feature_visibility false', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-sketch2'))
    fireEvent.click(menuItem('Hide'))

    expect(h.commitMutationGroup).toHaveBeenCalledWith([
      { type: 'set_feature_visibility', featureId: 'sketch2', visible: false },
    ])
  })

  it('the feature context menu Show routes set_feature_visibility true for a hidden reference row', () => {
    const sketch = F.doc.features!.find(f => f.id === 'sketch2') as { visible?: boolean }
    sketch.visible = false
    try {
      renderPart()
      fireEvent.click(screen.getByTestId('feature-ctx-sketch2'))
      fireEvent.click(menuItem('Show'))

      expect(h.commitMutationGroup).toHaveBeenCalledWith([
        { type: 'set_feature_visibility', featureId: 'sketch2', visible: true },
      ])
    } finally {
      delete sketch.visible
    }
  })

  it('the feature context menu Delete removes the feature, clears the selection and closes the menu', () => {
    useEditorState.setState({ normalSelection: new Set(['@plane1']) })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
    fireEvent.click(menuItem('Delete'))

    // The menu's Delete is the Delete key's function: one group, even for the
    // clicked row alone (it is outside the selection, so that row is the set).
    expect(h.commitMutationGroup).toHaveBeenCalledWith([
      { type: 'delete_feature', featureId: 'extrude1' },
    ])
    expect(useEditorState.getState().normalSelection.size).toBe(0)
    expect(screen.queryByTestId('context-menu')).toBeNull()
  })

  it('the feature context menu Rename seeds and commits a rename_feature mutation', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
    fireEvent.click(menuItem('Rename'))

    const box = document.querySelector('.dialog-component') as HTMLElement
    const input = within(box).getByRole('textbox')
    expect(input).toHaveValue('Extrude 1')
    fireEvent.change(input, { target: { value: 'Base Extrude' } })
    fireEvent.click(within(box).getByRole('button', { name: 'Rename' }))

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'rename_feature', featureId: 'extrude1', label: 'Base Extrude' })
  })

  it('a variable rename names the rule, holds OK and accepts the suggested name', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-var1'))
    fireEvent.click(menuItem('Rename'))

    const box = document.querySelector('.dialog-component') as HTMLElement
    const input = within(box).getByRole('textbox')
    expect(within(box).getByText('Rename Expression')).toBeInTheDocument()
    expect(input).toHaveValue('width')

    fireEvent.change(input, { target: { value: 'my-var' } })
    expect(within(box).getByText(/is not a valid name/)).toBeInTheDocument()
    expect(within(box).getByRole('button', { name: 'Rename' })).toBeDisabled()

    fireEvent.change(input, { target: { value: 'my_var' } })
    expect(within(box).queryByText(/is not a valid name/)).toBeNull()
    fireEvent.click(within(box).getByRole('button', { name: 'Rename' }))

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'rename_feature', featureId: 'var1', label: 'my_var' })
  })

  it('keeps the rename dialog open when the applier refuses the confirm', () => {
    h.handleMutation.mockReturnValueOnce({ ok: false, code: 'refused', message: 'refused by the doc' })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-extrude1'))
    fireEvent.click(menuItem('Rename'))
    const box = document.querySelector('.dialog-component') as HTMLElement
    fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'Base Extrude' } })
    fireEvent.click(within(box).getByRole('button', { name: 'Rename' }))

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'rename_feature', featureId: 'extrude1', label: 'Base Extrude' })
    expect(within(box).getByRole('textbox')).toBeInTheDocument()
  })

  it('the sketch-board cleanup removes the open sketch flagged content in one mutation', () => {
    useEditorState.setState({
      editingFeatureId: 'sketch1',
      rollbackPosition: F.doc.features!.length,
    })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-sketch1'))
    fireEvent.click(menuItem(/Remove dangling/))

    expect(h.handleMutation).toHaveBeenCalledWith({
      type: 'remove_dangling_content',
      features: { sketch1: { projections: [], constraints: ['c1'] } },
    })
    expect(screen.queryByTestId('context-menu')).toBeNull()
  })

  it('the sketch-board cleanup leaves another sketch flagged content alone', () => {
    const sketch2 = F.doc.features![5] as { constraints?: { id: string; kind: string }[] }
    const originalConstraints = sketch2.constraints
    const originalSolve = F.solve.sketch2
    sketch2.constraints = [...(originalConstraints ?? []), { id: 'c_other', kind: 'coincident' }]
    F.solve.sketch2 = {
      ...originalSolve,
      constraints: { c_other: { superfluous: true } },
    } as unknown as typeof originalSolve
    useEditorState.setState({
      editingFeatureId: 'sketch1',
      rollbackPosition: F.doc.features!.length,
    })
    try {
      renderPart()
      fireEvent.click(screen.getByTestId('feature-ctx-sketch1'))
      fireEvent.click(menuItem(/Remove dangling/))
      expect(h.handleMutation).toHaveBeenCalledWith({
        type: 'remove_dangling_content',
        features: { sketch1: { projections: [], constraints: ['c1'] } },
      })
    } finally {
      sketch2.constraints = originalConstraints
      F.solve.sketch2 = originalSolve
    }
  })

  it('the sketch-board cleanup includes a constraint the open solve dropped', () => {
    const sketch1 = F.doc.features![2] as { constraints?: { id: string; kind: string }[] }
    const originalConstraints = sketch1.constraints
    const originalSolve = F.solve.sketch1
    sketch1.constraints = [...(originalConstraints ?? []), { id: 'c_dead', kind: 'coincident' }]
    F.solve.sketch1 = {
      ...originalSolve,
      dropped_constraints: [{ id: 'c_dead', kind: 'coincident', reason: 'stale reference' }],
    } as unknown as typeof originalSolve
    useEditorState.setState({
      editingFeatureId: 'sketch1',
      rollbackPosition: F.doc.features!.length,
    })
    try {
      renderPart()
      fireEvent.click(screen.getByTestId('feature-ctx-sketch1'))
      fireEvent.click(menuItem(/Remove dangling/))
      expect(h.handleMutation).toHaveBeenCalledWith({
        type: 'remove_dangling_content',
        features: { sketch1: { projections: [], constraints: ['c1', 'c_dead'] } },
      })
    } finally {
      sketch1.constraints = originalConstraints
      F.solve.sketch1 = originalSolve
    }
  })

  // Runs `check` with other geometry in Sketch 1, counting the solves the page
  // does on the main thread.
  function withSketch1(sketch: object, solve: object, check: (solves: () => number, installSolver: () => void) => void) {
    const sketch1 = F.doc.features![2] as unknown as Record<string, unknown>
    const original = { ...sketch1 }
    const originalSolve = F.solve.sketch1
    let solves = 0
    Object.assign(sketch1, sketch)
    F.solve.sketch1 = solve as typeof originalSolve
    const installSolver = () => setSketchSolver((bytes) => {
      solves++
      return solveBytes!(bytes)
    })
    installSolver()
    try {
      check(() => solves, installSolver)
    } finally {
      resetSketchSolver()
      for (const key of Object.keys(sketch1)) delete sketch1[key]
      Object.assign(sketch1, original)
      F.solve.sketch1 = originalSolve
    }
  }
  const openSketch1Menu = () => {
    fireEvent.click(screen.getByTestId('feature-ctx-sketch1'))
    return menuItem(/Remove dangling/)
  }
  const renderSketch1 = () => {
    useEditorState.setState({ editingFeatureId: 'sketch1', rollbackPosition: F.doc.features!.length })
    return renderPart()
  }

  it.skipIf(!solveBytes)('the board cleanup is live for duplicates alone, and grey without any', () => {
    const line = [0, 0, 10, 0]
    const solved = { solved: {}, constraints: {}, features: { a_: 'underconstrained', b_: 'underconstrained' } }
    withSketch1({
      constraints: [], initial: { a_: line, b_: line },
      entities: [{ id: 'a_', kind: 'line' }, { id: 'b_', kind: 'line' }],
    }, { ...solved, duplicate_entities: [[{ id: 'a_', turn: 0 }, { id: 'b_', turn: 0 }]] }, (solves, installSolver) => {
      const { unmount } = renderSketch1()
      // Before the solver is loaded the click cannot try the merge. It says
      // that, and the item stays live.
      resetSketchSolver()
      fireEvent.click(openSketch1Menu())
      expect(h.handleMutation).not.toHaveBeenCalled()
      expect(screen.queryByText(/duplicates were kept/)).toBeNull()
      expect(screen.getByText(/duplicates could not be checked/)).toBeInTheDocument()
      installSolver()
      const item = openSketch1Menu()
      expect(item).not.toBeDisabled()
      expect(solves(), 'the menu does not solve').toBe(0)
      fireEvent.click(item)
      expect(solves()).toBe(1)
      expect(h.handleMutation).toHaveBeenCalledWith({
        type: 'remove_dangling_content',
        features: { sketch1: {
          projections: [], constraints: [], duplicates: [{ remove: 'b_', keep: 'a_', turn: 0 }],
        } },
      })
      unmount()
      F.solve.sketch1 = solved as unknown as typeof F.solve.sketch1
      renderSketch1()
      expect(openSketch1Menu()).toBeDisabled()
    })
  })

  it.skipIf(!solveBytes)('the board cleanup says when it keeps the duplicates, and is grey after that', () => {
    // The far end of the long line would swing if the two points became one.
    withSketch1({
      constraints: [
        { id: 'c1', kind: 'fixed', target: '$a_xy' },
        { id: 'c2', kind: 'fixed', target: '$b_xy' },
        { id: 'c3', kind: 'coincident', a: '$long_start', b: '@builtin_origin' },
        { id: 'c4', kind: 'coincident', a: '$b_xy', b: '$long_' },
        { id: 'c5', kind: 'length', target: '$long_', value: Math.hypot(100, 0.08) },
      ],
      initial: { a_: [0.01, 0], b_: [0.01, 0.000008], long_: [0, 0, 100, 0.08] },
      entities: [{ id: 'a_', kind: 'point' }, { id: 'b_', kind: 'point' }, { id: 'long_', kind: 'line' }],
    }, {
      solved: {}, constraints: {}, status: 'fully_constrained',
      duplicate_entities: [[{ id: 'a_', turn: 0 }, { id: 'b_', turn: 0 }]],
    }, () => {
      renderSketch1()
      const item = openSketch1Menu()
      expect(item).not.toBeDisabled()
      fireEvent.click(item)
      expect(h.handleMutation).not.toHaveBeenCalled()
      expect(screen.getByText(/duplicates were kept/)).toBeInTheDocument()
      expect(openSketch1Menu()).toBeDisabled()
    })
  })

  it('the board cleanup is enabled for a dormant face with nothing cast', () => {
    // The reported state: the face projection is flagged unresolved, dormant,
    // and holds no cast row, so there is no member to click and Clean up is the
    // only way out. The item must be enabled and emit the removal.
    const sketch2 = F.doc.features![5] as {
      constraints?: { id: string; kind: string; dormant?: boolean }[]
    }
    const originalConstraints = sketch2.constraints
    const originalSolve = F.solve.sketch2
    sketch2.constraints = (originalConstraints ?? []).map(constraint =>
      constraint.id === 'proj_face' ? { ...constraint, dormant: true } : constraint)
    F.solve.sketch2 = {
      ...originalSolve,
      projection_errors: ['proj_face'],
    } as unknown as typeof originalSolve
    useEditorState.setState({
      editingFeatureId: 'sketch2',
      rollbackPosition: F.doc.features!.length,
    })
    try {
      renderPart()
      fireEvent.click(screen.getByTestId('feature-ctx-sketch2'))
      const item = menuItem(/Remove dangling/)
      expect(item).not.toBeDisabled()
      fireEvent.click(item)
      expect(h.handleMutation).toHaveBeenCalledWith({
        type: 'remove_dangling_content',
        features: { sketch2: { projections: ['proj_face'], constraints: [] } },
      })
    } finally {
      sketch2.constraints = originalConstraints
      F.solve.sketch2 = originalSolve
    }
  })

  it('the active sketch menu aligns the camera to its plane and toggles the constraint tiles', () => {
    useEditorState.setState({
    editingFeatureId: 'sketch1',
    rollbackPosition: F.doc.features!.length,
  })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-sketch1'))
    fireEvent.click(menuItem('Normal to'))
    // sketch1 has no solved frame, so its builtin plane supplies one.
    expect(h.alignFrame).toHaveBeenCalledWith(builtinPlaneTransform('@builtin_plane_front'))

    expect(useSketchUiStore.getState().showConstraintTiles).toBe(false)
    fireEvent.click(menuItem('Show Constraints'))
    expect(useSketchUiStore.getState().showConstraintTiles).toBe(true)
  })

  it('a viewport right-click in sketch edit offers Normal to for the sketch', () => {
    useEditorState.setState({
    editingFeatureId: 'sketch1',
    rollbackPosition: F.doc.features!.length,
  })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Normal to'))

    expect(h.alignFrame).toHaveBeenCalledWith(builtinPlaneTransform('@builtin_plane_front'))
  })

  it('Normal to frames a sketch on a user plane by its solved frame', () => {
    useEditorState.setState({
    editingFeatureId: 'sketch2',
    rollbackPosition: F.doc.features!.length,
  })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-sketch2'))
    fireEvent.click(menuItem('Normal to'))

    expect(h.alignFrame).toHaveBeenCalledTimes(1)
    expect(h.alignFrame).toHaveBeenCalledWith(F.solve.sketch2.plane_transform)
  })

  it('Normal to in sketch edit still frames the sketch under a hovered face or a plane row', () => {
    useEditorState.setState({
      editingFeatureId: 'sketch2',
      rollbackPosition: F.doc.features!.length,
      hoveredSelectionId: '?face',
      hoveredFaceNormal: [0, 0, 1],
      hoveredFaceCenter: [0, 0, 5],
    })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Normal to'))
    expect(h.alignFrame).toHaveBeenCalledWith(F.solve.sketch2.plane_transform)
    expect(h.alignFace).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('feature-ctx-plane1'))
    fireEvent.click(menuItem('Normal to'))
    expect(h.alignFrame).toHaveBeenCalledTimes(2)
    expect(h.alignFace).not.toHaveBeenCalled()
  })

  it('freezes a hovered projection tile to fixed from the sketch menu', () => {
    useEditorState.setState({
      editingFeatureId: 'sketch2',
      rollbackPosition: F.doc.features!.length,
      hoveredSelectionId: 'constraint:sketch2:proj_face',
      normalSelection: new Set(),
    })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Convert to fixed'))

    // The menu selects its picked target before the selection-driven command
    // runs, so the command does not depend on a live hover.
    expect(useEditorState.getState().normalSelection.has('constraint:sketch2:proj_face')).toBe(true)
    expect(h.handleMutation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'freeze_projection',
      featureId: 'sketch2',
      target: 'proj_face',
      mode: 'fixed',
    }))
  })

  it('breaks a hovered projection tile free from the sketch menu', () => {
    useEditorState.setState({
      editingFeatureId: 'sketch2',
      rollbackPosition: F.doc.features!.length,
      hoveredSelectionId: 'constraint:sketch2:proj_face',
      normalSelection: new Set(),
    })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Break link (keep free)'))

    expect(useEditorState.getState().normalSelection.has('constraint:sketch2:proj_face')).toBe(true)
    expect(h.handleMutation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'freeze_projection',
      target: 'proj_face',
      mode: 'free',
    }))
  })

  it('a viewport right-click aims Normal to at the one selected plane', () => {
    useEditorState.setState({
    normalSelection: new Set(['@plane1']),
  })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Normal to'))

    expect(h.alignFace).toHaveBeenCalledWith([0, 0, 1], [1, 2, 3])
  })

  it('the active sketch menu Exit Sketch closes the menu', () => {
    useEditorState.setState({
    editingFeatureId: 'sketch1',
    rollbackPosition: F.doc.features!.length,
  })
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-sketch1'))
    fireEvent.click(menuItem('Exit Sketch'))

    expect(screen.queryByTestId('context-menu')).toBeNull()
  })

  it('a viewport face right-click aligns the camera to the hovered face', () => {
    useEditorState.setState({
    hoveredSelectionId: '?face',
    hoveredFaceNormal: [0, 0, 1],
    hoveredFaceCenter: [0, 0, 5],
  })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Normal to'))

    expect(h.alignFace).toHaveBeenCalledWith([0, 0, 1], [0, 0, 5])
  })

  it('a plane menu normal comes from the solved transform and can start a sketch on it', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-plane1'))
    fireEvent.click(menuItem('Normal to'))
    expect(h.alignFace).toHaveBeenCalledWith([0, 0, 1], [1, 2, 3])

    fireEvent.click(screen.getByTestId('feature-ctx-plane1'))
    fireEvent.click(menuItem('New Sketch'))
    expect(h.handleMutation).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'add_sketch', plane: '@plane1' }),
    )
  })

  it('the body context menu Export opens the dialog targeting that body', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('body-ctx-body-1'))
    fireEvent.click(menuItem('Export'))

    expect(h.exportOpen).toHaveBeenCalledWith('body-1', 'Body One')
  })

  it('the body context menu Hide routes set_body_visibility', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('body-ctx-body-1'))
    fireEvent.click(menuItem('Hide'))

    expect(h.commitMutationGroup).toHaveBeenCalledWith([
      { type: 'set_body_visibility', bodyId: 'body-1', visible: false },
    ])
  })

  it('the body context menu Rename seeds the part name and commits rename_part', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('body-ctx-body-1'))
    fireEvent.click(menuItem('Rename'))

    const box = document.querySelector('.dialog-component') as HTMLElement
    const input = within(box).getByRole('textbox')
    expect(input).toHaveValue('Body One')
    fireEvent.change(input, { target: { value: 'Base Part' } })
    fireEvent.click(within(box).getByRole('button', { name: 'Rename' }))

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'rename_part', bodyId: 'body-1', name: 'Base Part' })
  })

  type AddedDelete = { type: string; featureId: string; bodies: string[]; insertAt: number }

  // The parts-row Delete of the clicked part alone still opens the prefilled
  // Delete Part card. The page harness stubs the mutation applier, so the doc
  // never gains the feature; these tests pin the add mutation and the session it
  // opens instead of a post-solve document state.
  function openPartsRowDeleteCard(): AddedDelete {
    renderPart()
    fireEvent.click(screen.getByTestId('body-ctx-body-1'))
    fireEvent.click(menuItem('Delete'))
    const add = h.handleMutation.mock.calls
      .map(([m]) => m as { type?: string })
      .find(m => m.type === 'add_delete_body') as AddedDelete | undefined
    expect(add).toBeDefined()
    return add!
  }

  it('the parts-row Delete opens a prefilled Delete Part edit card instead of committing', () => {
    const add = openPartsRowDeleteCard()

    // The same add-and-edit path the toolbar uses, seeded with this part.
    expect(add.bodies).toEqual(['@body-1'])
    expect(add.featureId).toBeTruthy()
    expect(add).not.toHaveProperty('label')
    expect(h.handleMutation).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'delete_feature' }))
    expect(useEditorState.getState().editingFeatureId).toBe(add.featureId)
    expect(useSketchEditorStore.getState().activePickField).toEqual({
      featureId: add.featureId, field: 'bodies', multi: true, names: 'body',
    })
    expect(screen.queryByTestId('context-menu')).toBeNull()
  })

  it('OK folds the prefilled Delete Part add into one committed session', () => {
    openPartsRowDeleteCard()
    const solvesBefore = h.requestSolve.mock.calls.length

    fireEvent.click(screen.getByTestId('sidebar-edit-ok'))

    expect(h.commitEditSession).toHaveBeenCalledTimes(1)
    expect(h.cancelEditSession).not.toHaveBeenCalled()
    expect(h.requestSolve.mock.calls.length).toBeGreaterThan(solvesBefore)
    // One add mutation, no immediate delete_feature: the solve folds it in.
    expect(h.handleMutation.mock.calls.filter(([m]) => (m as { type?: string }).type === 'add_delete_body'))
      .toHaveLength(1)
    expect(h.handleMutation).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'delete_feature' }))
    expect(useEditorState.getState().editingFeatureId).toBeNull()
    expect(useSketchEditorStore.getState().activePickField).toBeNull()
  })

  it('Cancel rewinds the prefilled Delete Part add with no second mutation', () => {
    openPartsRowDeleteCard()

    fireEvent.click(screen.getByTestId('sidebar-edit-cancel'))

    expect(h.cancelEditSession).toHaveBeenCalledTimes(1)
    expect(h.commitEditSession).not.toHaveBeenCalled()
    expect(h.handleMutation.mock.calls.filter(([m]) => (m as { type?: string }).type === 'add_delete_body'))
      .toHaveLength(1)
    expect(h.handleMutation).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'delete_feature' }))
    expect(useEditorState.getState().editingFeatureId).toBeNull()
    expect(useSketchEditorStore.getState().activePickField).toBeNull()
  })

  it('a viewport right-click over a body face hides that body', () => {
    useEditorState.setState({
      hoveredSelectionId: '@body-1/face/0',
      hoveredFaceNormal: [0, 0, 1],
      hoveredFaceCenter: [0, 0, 5],
    })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Hide'))

    expect(h.commitMutationGroup).toHaveBeenCalledWith([
      { type: 'set_body_visibility', bodyId: 'body-1', visible: false },
    ])
  })

  it('a viewport right-click over a body face opens the color popover for that body', () => {
    useEditorState.setState({
      hoveredSelectionId: '@body-1/face/0',
      hoveredFaceNormal: [0, 0, 1],
      hoveredFaceCenter: [0, 0, 5],
    })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Color'))

    expect(screen.getByPlaceholderText('#RRGGBB')).toBeInTheDocument()
  })

  it('a viewport right-click over a body face exports that body', () => {
    useEditorState.setState({
      hoveredSelectionId: '@body-1/face/0',
      hoveredFaceNormal: [0, 0, 1],
      hoveredFaceCenter: [0, 0, 5],
    })
    renderPart()

    fireEvent.click(screen.getByTestId('viewport-ctx'))
    fireEvent.click(menuItem('Export'))

    expect(h.exportOpen).toHaveBeenCalledWith('body-1', 'Body One')
  })

  it('body color and material setters normalize and route to their mutations', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('body-ctx-body-1'))
    fireEvent.click(menuItem('Color'))

    fireEvent.change(screen.getByPlaceholderText('#RRGGBB'), { target: { value: '#00ff00' } })
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_part_color', bodyId: 'body-1', color: '#00FF00' })

    const [opacity, metalness, roughness, transmission] = screen.getAllByRole('slider') as HTMLInputElement[]
    fireEvent.change(opacity, { target: { value: '0.4' } })
    fireEvent.change(metalness, { target: { value: '0.6' } })
    fireEvent.change(roughness, { target: { value: '0.2' } })
    fireEvent.change(transmission, { target: { value: '0.1' } })

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_part_transparency', bodyId: 'body-1', transparency: 0.4 })
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_part_metalness', bodyId: 'body-1', metalness: 0.6 })
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_part_roughness', bodyId: 'body-1', roughness: 0.2 })
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_part_transmission', bodyId: 'body-1', transmission: 0.1 })
  })

  it('handlePartFinish dispatches set_part_finish for the chosen surface', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('body-ctx-body-1'))
    fireEvent.click(menuItem('Color'))
    fireEvent.click(screen.getByRole('button', { name: 'Smooth' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Textured' }))
    expect(h.handleMutation).toHaveBeenCalledWith({
      type: 'set_part_finish', bodyId: 'body-1', finish: { kind: 'textured' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Textured' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'FDM' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Z up' }))
    expect(h.handleMutation).toHaveBeenCalledWith({
      type: 'set_part_finish', bodyId: 'body-1', finish: { kind: 'fdm', up: 'z' },
    })
  })

  it('a multi-part Apply writes the clicked part finish to every target, including null', () => {
    const partRows = F.bodies as Record<string, (typeof F.bodies)['body-1']>
    const style = F.doc.part_style as Record<string, PartStyleEntry>
    partRows['body-2'] = { id: 'body-2', created_by: 'extrude1', modified_by: [] }
    style['body-2'] = { name: 'Body Two', color: '#0000FF', finish: { kind: 'fdm', up: 'z' } }
    style['body-1'].finish = { kind: 'textured' }
    try {
      usePartEditorStore.setState({ parts: partRows, doc: F.doc })
      useEditorState.setState({ partStyle: style })
      useSketchEditorStore.getState().setNormalSelection(new Set(['@body-1', '@body-2']))
      renderPart()
      fireEvent.click(screen.getByTestId('body-ctx-body-1'))
      fireEvent.click(menuItem('Color 2 parts'))
      fireEvent.change(screen.getByPlaceholderText('#RRGGBB'), { target: { value: '#00ff00' } })
      fireEvent.click(screen.getByText('Apply'))
      expect(h.commitMutationGroup).toHaveBeenCalledWith([
        { type: 'set_part_color', bodyId: 'body-1', color: '#00FF00' },
        { type: 'set_part_finish', bodyId: 'body-1', finish: { kind: 'textured' } },
        { type: 'set_part_color', bodyId: 'body-2', color: '#00FF00' },
        { type: 'set_part_finish', bodyId: 'body-2', finish: { kind: 'textured' } },
      ])
    } finally {
      delete partRows['body-2']
      delete style['body-2']
      delete style['body-1'].finish
      useSketchEditorStore.getState().setNormalSelection(new Set())
    }
  })

  it('a multi-part Apply resets every target to smooth when the clicked part is smooth', () => {
    const partRows = F.bodies as Record<string, (typeof F.bodies)['body-1']>
    const style = F.doc.part_style as Record<string, PartStyleEntry>
    partRows['body-2'] = { id: 'body-2', created_by: 'extrude1', modified_by: [] }
    style['body-2'] = { name: 'Body Two', color: '#0000FF', finish: { kind: 'fdm', up: 'z' } }
    try {
      usePartEditorStore.setState({ parts: partRows, doc: F.doc })
      useEditorState.setState({ partStyle: style })
      useSketchEditorStore.getState().setNormalSelection(new Set(['@body-1', '@body-2']))
      renderPart()
      fireEvent.click(screen.getByTestId('body-ctx-body-1'))
      fireEvent.click(menuItem('Color 2 parts'))
      fireEvent.change(screen.getByPlaceholderText('#RRGGBB'), { target: { value: '#00ff00' } })
      fireEvent.click(screen.getByText('Apply'))
      expect(h.commitMutationGroup).toHaveBeenCalledWith([
        { type: 'set_part_color', bodyId: 'body-1', color: '#00FF00' },
        { type: 'set_part_finish', bodyId: 'body-1', finish: null },
        { type: 'set_part_color', bodyId: 'body-2', color: '#00FF00' },
        { type: 'set_part_finish', bodyId: 'body-2', finish: null },
      ])
    } finally {
      delete partRows['body-2']
      delete style['body-2']
      style['body-1'].finish = undefined
      delete style['body-1'].finish
      useSketchEditorStore.getState().setNormalSelection(new Set())
    }
  })

  it('the header Export opens the export dialog with the document name', () => {
    renderPart()

    fireEvent.click(screen.getByTitle('Feature mode'))
    fireEvent.click(screen.getByTitle('Export'))

    expect(h.exportOpen).toHaveBeenCalledWith(null, 'Bracket')
  })

  // A rollback while a session is open has to re-point the pick boundary at the
  // edited feature, or the solve-side editing invariant fires on the next solve.
  it('a rollback during an edit re-points the pick boundary at that feature', () => {
    useEditorState.setState({
    editingFeatureId: 'extrude1',
  })
    renderPart()

    fireEvent.click(screen.getByTestId('sidebar-rollback'))

    // extrude1 is the second non-builtin feature, so its index is 1.
    expect(useEditorState.getState().pickBoundary).toBe(1)
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'set_rollback', position: 2 })
  })

  it('a builtin plane derives its camera normal locally, without a solve result', () => {
    renderPart()

    fireEvent.click(screen.getByTestId('feature-ctx-Front'))
    fireEvent.click(menuItem('Normal to'))

    expect(h.alignFace).toHaveBeenCalledWith([0, 0, 1], [0, 0, 0])
  })

  it('the plane visibility command routes to the toggle mutation', async () => {
    renderPart()

    await act(async () => { executeCommand('toggle_plane_visibility') })

    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'toggle_plane_visibility' })
  })

  it('the registered getSketch callback answers with the feature solve result', () => {
    renderPart()

    expect(getSketchCallback('getSketch')?.('sketch1')).toBe(F.solve.sketch1.solved)
    expect(getSketchCallback('getSketch')?.('missing')).toBeNull()
  })

  it.skipIf(!solveBytes)('the authoring probe accepts a dimension on a dormant cast member', () => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    const member = 'proj_face.aaaaaaaa'
    const previousDoc = F.doc
    const previousSolve = F.solve
    try {
      // Clone the shared fixture: the test edits this copy, never the hoisted
      // document the other cases read.
      F.doc = structuredClone(previousDoc)
      const sketch2 = F.doc.features!.find(feature => feature.id === 'sketch2') as {
        constraints: Array<Record<string, unknown>>
      }
      const projection = sketch2.constraints.find(constraint => constraint.id === 'proj_face')!
      projection.dormant = true
      projection.cast = { 'u|e_aaaa': { kind: 'line', params: [0, 0, 10, 0] } }
      const solve = structuredClone(previousSolve)
      solve.sketch2.projection_members = {
        proj_face: {
          members: { 'u|e_aaaa': member },
          entities: [{ id: member, kind: 'line', params: [0, 0, 10, 0] }],
          orphans: [],
        },
      }
      F.solve = solve
      usePartEditorStore.setState({
        ...DEFAULT_PART_EDITOR_DATA,
        features: F.doc.features,
        doc: F.doc,
        parts: F.bodies,
        solveResults: F.solve,
      })

      renderPart()
      // A dropped cast member would answer null; a pinned one would answer
      // true. A free cast member makes the dimension a driver: false.
      const verdict = getSketchCallback('checkRedundantAdd')?.({
        featureId: 'sketch2', kind: 'length',
        targets: [`entity:sketch2:${member}`], value: 10,
      })
      expect(verdict).toBe(false)
    } finally {
      F.doc = previousDoc
      F.solve = previousSolve
    }
  })

  // A constraint the store refuses (parallel across a line and a circle) has to
  // say why rather than do nothing, and the refusal must not open a modal.
  it('a refused constraint surfaces one rejection toast, not a dialog', async () => {
    renderPart()
    act(() => {
      useEditorState.setState({
    activeFeatureId: 'sketch1',
    normalSelection: new Set(['entity:sketch1:e1', 'entity:sketch1:e2']),
    entityKindMap: { 'entity:sketch1:e1': 'line', 'entity:sketch1:e2': 'circle' },
  })
    })

    await act(async () => { executeCommand('apply_parallel') })

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(/parallel/i)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  async function importStep(file: { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> }) {
    fireEvent.click(screen.getByTitle('Feature mode'))
    const created: HTMLInputElement[] = []
    const make = document.createElement.bind(document)
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      const el = make(tag as never, opts)
      if (tag === 'input') created.push(el as HTMLInputElement)
      return el
    }) as typeof document.createElement)
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})

    fireEvent.click(screen.getByTitle('Import STEP'))

    const input = created[0]
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => { await input.onchange?.(new Event('change')) })

    createSpy.mockRestore()
    clickSpy.mockRestore()
  }

  it('an imported STEP file is stored and adds an import_step feature', async () => {
    h.registryCreate.mockResolvedValue({ id: 'file-9' })
    renderPart()

    await importStep({ name: 'bracket.step', size: 32, arrayBuffer: async () => new ArrayBuffer(8) })

    expect(h.registryCreate).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'bracket.step', kind: 'step', mime: 'application/step' }),
    )
    // The label drops the extension. The registry write gates the feature, so
    // the mutation may only be dispatched after it resolves.
    expect(h.handleMutation).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'add_import_step', fileId: 'file-9', label: 'bracket' }),
    )
  })

  it('an oversize STEP file is rejected before it is read', async () => {
    renderPart()
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(8))

    await importStep({ name: 'huge.step', size: MAX_STEP_IMPORT_BYTES + 1, arrayBuffer })

    expect(await screen.findByText(/too large/)).toBeInTheDocument()
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })

  it('an unreadable STEP file is reported rather than added', async () => {
    renderPart()

    await importStep({ name: 'broken.step', size: 32, arrayBuffer: async () => { throw new Error('io') } })

    expect(await screen.findByText('Failed to read STEP file')).toBeInTheDocument()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })

  it('an empty STEP file is reported rather than added', async () => {
    renderPart()

    await importStep({ name: 'empty.step', size: 0, arrayBuffer: async () => new ArrayBuffer(0) })

    expect(await screen.findByText('STEP file is empty')).toBeInTheDocument()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })

  it('a store failure on STEP import is reported and adds nothing', async () => {
    h.registryCreate.mockRejectedValue(new Error('quota exceeded'))
    renderPart()

    await importStep({ name: 'bracket.step', size: 32, arrayBuffer: async () => new ArrayBuffer(8) })

    expect(await screen.findByText('quota exceeded')).toBeInTheDocument()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })
})
