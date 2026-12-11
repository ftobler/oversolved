// The sketch toolbar's DXF import at the page seam: the picker reads the file,
// the page parses it before dispatch so a refusal names the cause, and a good
// file lands as one import_dxf mutation against the open sketch. The undo
// contract itself is pinned in utils/__tests__/dxfImportMutation.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { Wrapper } from '@/__tests__/test-utils'
import { usePartEditorStore, DEFAULT_PART_EDITOR_DATA } from '@/stores/partEditorStore'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { useDevSettingsStore } from '@/stores/devSettingsStore'
import { useEditorState } from '@/hooks/useEditorState'
import { MAX_DXF_IMPORT_BYTES } from '@/utils/dxfImport'
import type { PartDoc } from '@/types/cad'

const F = vi.hoisted(() => {
  const doc: PartDoc = {
    version: 1,
    kind: 'part',
    features: [
      { id: 'Origin', kind: 'origin' },
      { id: 'Front', kind: 'plane' },
      { id: 'sketch1', kind: 'sketch', label: 'Sketch 1', plane: '@builtin_plane_front', auto_hidden: true },
    ],
  }
  return { doc, bodies: {}, solve: { sketch1: { solved: {} } } }
})

const h = vi.hoisted(() => ({
  requestSolve: vi.fn(),
  handleMutation: vi.fn<(mutation: unknown) => (
    | { ok: true; createdIds: string[] }
    | { ok: false; code: string; message: string }
  )>(() => ({ ok: true, createdIds: [] })),
  saveDoc: vi.fn(async () => true),
  renameDoc: vi.fn(async () => true),
  setError: vi.fn(),
  startPreviewMode: vi.fn(),
  commitPreview: vi.fn(),
  cancelPreview: vi.fn(),
}))

vi.mock('@/hooks/usePartDoc', async () =>
  (await import('@/__tests__/test-utils')).partDocMockModule({
    doc: F.doc,
    docRef: { current: F.doc },
    bodies: F.bodies,
    solveResults: F.solve,
    requestSolve: h.requestSolve,
    handleMutation: h.handleMutation,
    saveDoc: h.saveDoc,
    renameDoc: h.renameDoc,
    setError: h.setError,
    startPreviewMode: h.startPreviewMode,
    commitPreview: h.commitPreview,
    cancelPreview: h.cancelPreview,
    docName: 'Bracket',
  }))

vi.mock('@/components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('@/components/layout/PartDocumentPanel', () => ({ PartDocumentPanel: () => null }))
vi.mock('@/components/layout/MeasurementDisplay', () => ({ default: () => null }))
vi.mock('@/components/dialogs/LoadingOverlay', () => ({ default: () => null }))
vi.mock('@/components/dialogs/TileMenu', async () =>
  (await import('@/__tests__/test-utils')).tileMenuMockModule())
vi.mock('@/hooks/useWorkspaceName', () => ({ useWorkspaceName: () => 'WS' }))
vi.mock('@/pages/PartExportImport', async () => {
  const React = await import('react')
  return {
    __esModule: true,
    default: React.forwardRef(function PartExportImportMock(_props: unknown, ref: import('react').Ref<unknown>) {
      React.useImperativeHandle(ref, () => ({ openExport: vi.fn() }))
      return null
    }),
  }
})

const DXF = '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n'

// A two-layer sheet: the shape the layer chooser exists for. The rows are
// synthetic, not taken from any practice drawing.
const MULTI_LAYER_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'profile', '10', '0', '20', '0', '11', '10', '21', '0',
  '0', 'LINE', '8', 'profile', '10', '10', '20', '0', '11', '10', '21', '10',
  '0', 'LINE', '8', 'holes', '10', '5', '20', '5', '11', '6', '21', '5',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n') + '\n'

function renderPart() {
  return render(
    <MemoryRouter initialEntries={['/workspaces/ws-1/entries/doc-1']}>
      <Routes>
        <Route path="/workspaces/:workspaceId/entries/:entryId" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

async function pickDxf(file: { name: string; size: number; text: () => Promise<string> }) {
  const created: HTMLInputElement[] = []
  const make = document.createElement.bind(document)
  const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
    const el = make(tag as never, opts)
    if (tag === 'input') created.push(el as HTMLInputElement)
    return el
  }) as typeof document.createElement)
  const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})

  fireEvent.click(screen.getByTitle('Import DXF'))

  const input = created[0]
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => { await input.onchange?.(new Event('change')) })

  createSpy.mockRestore()
  clickSpy.mockRestore()
}

describe('Part DXF import', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    usePartEditorStore.setState({
      ...DEFAULT_PART_EDITOR_DATA,
      features: F.doc.features,
      doc: F.doc,
      parts: F.bodies,
      solveResults: F.solve,
    })
    useEditorState.setState({
      editingFeatureId: 'sketch1',
      rollbackPosition: null,
      pickBoundary: null,
      normalSelection: new Set(),
      hoveredSelectionId: null,
      hoveredVertexId: null,
      hoveredFaceNormal: null,
      hoveredFaceCenter: null,
      activeTool: null,
      activePickField: null,
      modeStack: [],
    })
    useSketchUiStore.setState({ showConstraintTiles: false })
    useDevSettingsStore.setState({ validateOnRebuild: false })
  })

  it('reads the picked file and dispatches one import_dxf against the open sketch', async () => {
    renderPart()
    await pickDxf({ name: 'bracket.dxf', size: DXF.length, text: async () => DXF })

    expect(h.handleMutation).toHaveBeenCalledTimes(1)
    expect(h.handleMutation).toHaveBeenCalledWith({ type: 'import_dxf', featureId: 'sketch1', content: DXF })
    expect(h.setError).not.toHaveBeenCalledWith(expect.stringContaining('Failed'))
  })

  it('reports a malformed file and dispatches nothing', async () => {
    renderPart()
    await pickDxf({ name: 'broken.dxf', size: 12, text: async () => 'not a dxf file' })

    expect(await screen.findByText(/malformed DXF/)).toBeInTheDocument()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })

  it('rejects an oversize file before reading it', async () => {
    renderPart()
    const text = vi.fn(async () => DXF)
    await pickDxf({ name: 'huge.dxf', size: MAX_DXF_IMPORT_BYTES + 1, text })

    expect(await screen.findByText(/too large/)).toBeInTheDocument()
    expect(text).not.toHaveBeenCalled()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })

  it('reports an unreadable file rather than importing it', async () => {
    renderPart()
    await pickDxf({ name: 'broken.dxf', size: 12, text: async () => { throw new Error('io') } })

    expect(await screen.findByText('Failed to read DXF file')).toBeInTheDocument()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })

  it('refuses when the open sketch changed while the picker was open', async () => {
    renderPart()
    await pickDxf({
      name: 'bracket.dxf',
      size: DXF.length,
      text: async () => {
        useEditorState.setState({ editingFeatureId: null })
        return DXF
      },
    })

    expect(await screen.findByText('The open sketch changed; import the DXF again')).toBeInTheDocument()
    expect(h.handleMutation).not.toHaveBeenCalled()
  })

  it('reports a refused import mutation with its own reason', async () => {
    renderPart()
    h.handleMutation.mockReturnValueOnce({ ok: false, code: 'refused', message: 'That DXF has no closed profile.' })
    await pickDxf({ name: 'open.dxf', size: DXF.length, text: async () => DXF })

    expect(await screen.findByText('That DXF has no closed profile.')).toBeInTheDocument()
  })

  it('asks which layers to import and dispatches only the unchecked-away ones', async () => {
    renderPart()
    await pickDxf({ name: 'sheet.dxf', size: MULTI_LAYER_DXF.length, text: async () => MULTI_LAYER_DXF })

    // Both layers are offered, and nothing has landed yet.
    expect(screen.getByText('Import DXF layers from sheet.dxf')).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'profile' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'holes' })).toBeTruthy()
    expect(h.handleMutation).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('checkbox', { name: 'holes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))

    expect(h.handleMutation).toHaveBeenCalledTimes(1)
    expect(h.handleMutation).toHaveBeenCalledWith({
      type: 'import_dxf', featureId: 'sketch1', content: MULTI_LAYER_DXF, layers: ['profile'],
    })
  })

  it('keeps the unfiltered mutation shape when every layer stays checked', async () => {
    renderPart()
    await pickDxf({ name: 'sheet.dxf', size: MULTI_LAYER_DXF.length, text: async () => MULTI_LAYER_DXF })

    fireEvent.click(screen.getByRole('button', { name: 'Import' }))

    expect(h.handleMutation).toHaveBeenCalledWith({
      type: 'import_dxf', featureId: 'sketch1', content: MULTI_LAYER_DXF,
    })
  })

  it('dispatches nothing when the layer chooser is cancelled', async () => {
    renderPart()
    await pickDxf({ name: 'sheet.dxf', size: MULTI_LAYER_DXF.length, text: async () => MULTI_LAYER_DXF })

    // The page has other Cancel-labelled controls; the chooser's own footer is
    // the one this test means.
    const dialog = screen.getByText('Import DXF layers from sheet.dxf').closest('.dialog-component')
    if (!dialog) throw new Error('the layer chooser did not render its shell')
    fireEvent.click(within(dialog as HTMLElement).getByRole('button', { name: 'Cancel' }))

    expect(h.handleMutation).not.toHaveBeenCalled()
    expect(screen.queryByText('Import DXF layers from sheet.dxf')).toBeNull()
  })

  it('imports a single-layer file without asking', async () => {
    renderPart()
    await pickDxf({ name: 'single.dxf', size: DXF.length, text: async () => DXF })

    expect(screen.queryByText(/Import DXF layers/)).toBeNull()
    expect(h.handleMutation).toHaveBeenCalledWith({
      type: 'import_dxf', featureId: 'sketch1', content: DXF,
    })
  })
})
