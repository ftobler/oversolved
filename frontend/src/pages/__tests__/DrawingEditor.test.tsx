// @vitest-environment jsdom
//
// The drawing page as a thin shell over the engine: the tree, one canvas pick
// path, one edit-card transaction, and the delete cascade. The projection is a
// real DVP fixture served by a fake projector, so no OCC Worker is involved.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession } from '@/drawing/session'
import { saveDrawingYaml } from '@/drawing/persist'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import type { ProjectionJob, ProjectionProjector } from '@/drawing/projectionHost'
import type { WorkspaceSession } from '@/workspace/session'
import { sha256Hex } from '@/kernel/sha256'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'

const backend = vi.hoisted(() => ({
  content: '',
  name: 'Sheet',
  save: vi.fn(async () => {}),
  clone: vi.fn(async () => ({ uuid: 'clone' })),
}))

vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    documents: {
      load: vi.fn(async () => ({ content: backend.content, name: backend.name })),
      save: backend.save,
      rename: vi.fn(async () => {}),
      clone: backend.clone,
    },
  },
}))

import DrawingEditor from '@/pages/DrawingEditor'

const docWasm = loadDocWasmNode()
// The test runner's cwd is the frontend package; the fixture lives beside the
// Rust crate at the repo root.
const fixture = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp'))

const projector: ProjectionProjector = async (job: ProjectionJob) => ({
  projections: job.frames.map(() => new Uint8Array(fixture)),
  resolutions: job.anchors.map(query => ({ query, status: 'resolved' as const, minted: query })),
  notes: [],
})

const PART_TEXT = 'kind: part\nfeatures: []\n'
let defaultValue = ''

function drawingYaml(withViews: boolean, source = 'part-1'): string {
  if (!withViews) return defaultValue
  const opened = newDrawingSession('iso', { seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: source, kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  session.execute({
    type: 'add_projected_view', id: 'v2', parent: '@v1', from: 'above', offset: 80,
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function installSession(partId = 'part-1'): void {
  const entries = [
    {
      id: partId, path: 'documents/Bracket.yaml', kind: 'document' as const,
      name: 'Bracket', docKind: 'part', rev: 1, updatedAt: 0,
      contentHash: sha256Hex(PART_TEXT),
    },
  ]
  const session = {
    workspace: 'ws',
    listEntries: vi.fn(async () => entries),
    savedRevs: vi.fn(async () => new Map()),
    readEntry: vi.fn(async () => ({ ...entries[0], text: PART_TEXT })),
    writeEntry: vi.fn(async () => {}),
    resolveFile: vi.fn(async () => undefined),
    referencesOf: vi.fn(async () => []),
    referenceEdges: vi.fn(async () => ({})),
  }
  useWorkspaceSessionStore.setState({ session: session as unknown as WorkspaceSession })
}

function renderEditor(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={['/workspaces/ws/entries/dwg']}>
      <Routes>
        <Route path="/workspaces/:workspaceId/entries/:entryId" element={<DrawingEditor uuid="dwg" workspaceId="ws" projector={projector} />} />
      </Routes>
    </MemoryRouter>,
  )
}

function canvasRect(svg: Element): void {
  Object.defineProperty(svg, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }),
  })
}

async function waitForEdges(container: HTMLElement): Promise<SVGElement> {
  await waitFor(() => {
    expect(container.querySelectorAll('.drawing-visible [data-pick^="e:"]').length).toBeGreaterThan(0)
  })
  return container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
}

function mouse(type: string, init: MouseEventInit): MouseEvent {
  // jsdom has no PointerEvent; a MouseEvent carries the coordinates the canvas
  // maps from, and React dispatches it by type.
  return new MouseEvent(type, { bubbles: true, ...init })
}

function clickEdge(edge: Element, clientX = 100, clientY = 100): void {
  fireEvent(edge, mouse('pointerdown', { button: 0, clientX, clientY, buttons: 1 }))
  fireEvent(edge, mouse('pointerup', { clientX, clientY }))
}

beforeAll(() => {
  installDrawingWasm(docWasm)
  const opened = newDrawingSession('iso', { seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  defaultValue = saveDrawingYaml(opened.session.handle)
  backend.content = defaultValue
  opened.session.dispose()
})

afterAll(() => {
  useWorkspaceSessionStore.setState({ session: null })
})

beforeEach(() => {
  useUnsavedChangesStore.getState().clearForNewDocument()
  useEditorModeStore.setState({ activeEditor: 'drawing' })
  globalThis.indexedDB = new IDBFactory()
  resetProjectionCacheConnection()
  installSession()
  backend.save.mockClear()
  backend.clone.mockClear()
  backend.content = defaultValue
})

describe('drawing editor page', () => {
  it('shows the sheet, places a base view through the toolbar, and hovers one edge by style', async () => {
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')

    fireEvent.click(screen.getByLabelText('Base View'))
    const tile = await screen.findByText('Bracket')
    fireEvent.doubleClick(tile.closest('button')!)

    const svg = screen.getByRole('application')
    canvasRect(svg)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 400, clientY: 300 }))

    expect((await screen.findAllByText('Base view 1')).length).toBeGreaterThan(0)
    const edge = await waitForEdges(container)
    const pick = edge.getAttribute('data-pick')!
    const groupBefore = container.querySelector('.drawing-visible [data-group-id="view:v1"]')
    fireEvent.pointerMove(edge)
    const style = container.querySelector('svg style')
    expect(style?.textContent).toContain(`data-pick="${pick}"`)
    // Hover is one injected style; the Rust group's DOM node did not move.
    expect(container.querySelector('.drawing-visible [data-group-id="view:v1"]')).toBe(groupBefore)
  })

  it('uses one selection for the tree and the canvas, and only a double click edits', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    const row = (await screen.findByText('Base view 1')).closest('li') as HTMLElement
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()

    fireEvent.click(screen.getByText('Base view 1'))
    expect(row.classList.contains('selected')).toBe(true)
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()

    const edge = await waitForEdges(container)
    clickEdge(edge)
    expect(row.classList.contains('selected')).toBe(true)
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()

    fireEvent.doubleClick(screen.getByText('Base view 1'))
    expect(container.querySelector('.drawing-edit-panel')).not.toBeNull()
  })

  it('closes the card when undo rewinds its open edit', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const hidden = within(panel).getByLabelText('Hidden lines') as HTMLInputElement
    expect(hidden.checked).toBe(true)
    fireEvent.click(hidden)

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).toBeNull())
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())

    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const reopened = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect((within(reopened).getByLabelText('Hidden lines') as HTMLInputElement).checked).toBe(true)
  })

  it('runs the p and n shortcuts: a projected ghost and a note card', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByText('Base view 1'))
    const svg = screen.getByRole('application')
    canvasRect(svg)

    fireEvent.keyDown(window, { key: 'p' })
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(false))

    fireEvent.keyDown(window, { key: 'n' })
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect((within(panel).getByRole('textbox') as HTMLTextAreaElement).value).toBe('NOTE')
  })

  it('yields one undo entry for a view drag and restores the geometry with Ctrl+Z', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    const viewGroup = () => container.querySelector('.drawing-visible [data-group="view:v1"]')!
    const before = viewGroup().innerHTML

    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 140, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointerup', { clientX: 140, clientY: 100 }))

    await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
    expect(viewGroup().innerHTML).not.toBe(before)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
    expect(viewGroup().innerHTML).toBe(before)
  })

  it('abandons a drag on pointercancel without a history entry', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 160, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointercancel', { clientX: 160, clientY: 100 }))
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('rewinds a field change when the edit card is cancelled', async () => {
    const { container } = renderEditor()
    fireEvent.doubleClick(await screen.findByText('Sheet 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const title = within(panel).getByLabelText('Title') as HTMLInputElement
    fireEvent.change(title, { target: { value: 'Changed' } })
    expect(title.value).toBe('Changed')
    fireEvent.click(within(panel).getByTitle('Cancel'))

    fireEvent.doubleClick(screen.getByText('Sheet 1'))
    const reopened = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect((within(reopened).getByLabelText('Title') as HTMLInputElement).value).toBe('')
  })

  it('rebinds a missing source from the Part field', async () => {
    backend.content = drawingYaml(true, 'gone')
    installSession('part-2')
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    expect((await screen.findAllByText(/the part 'gone' is missing/)).length).toBeGreaterThan(0)

    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(within(panel).getByText('Missing part'))
    const tile = await screen.findByText('Bracket')
    fireEvent.doubleClick(tile.closest('button')!)

    await waitFor(() => {
      expect(container.querySelector('.drawing-status-panel')?.textContent ?? '').not.toContain('missing')
    })
    await waitForEdges(container)
  })

  it('clones through the toolbar seam', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByLabelText('Clone document'))
    await waitFor(() => expect(backend.clone).toHaveBeenCalledWith('dwg'))
  })

  it('asks before deleting a parent, names the dependents, and cascades', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByLabelText('Base view 1 options'))
    fireEvent.click(await screen.findByText('Delete'))
    await screen.findByText('Delete with dependents')
    const dialog = screen.getByText('Delete with dependents').closest('.dialog-component') as HTMLElement
    expect(dialog.textContent).toMatch(/projected view/i)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Projected view 1')).toBeNull())
    expect(screen.queryByText('Base view 1')).toBeNull()
  })
})
