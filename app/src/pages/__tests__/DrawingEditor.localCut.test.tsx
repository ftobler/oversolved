// @vitest-environment jsdom
//
// The Local Cut tool, the border of a selected cut and its card, through the
// real page and the real engine. The projection is a DVP fixture served by a
// fake projector, so no OCC Worker is involved.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { saveDrawingYaml } from '@/drawing/persist'
import type { LocalCutDef } from '@/types/generated/drawing'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { decodeDvp, encodeDvp } from '@/kernel/drawing/dvpCodec'
import type { ProjectionJob, ProjectionProjector } from '@/drawing/projectionHost'
import type { WorkspaceSession } from '@/workspace/session'
import { sha256Hex } from '@/kernel/sha256'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { captureReportContext } from '@/stores/reportContext'
import { ToastProvider } from '@/contexts/ToastContext'
import { LOCAL_CUT_BORDER_PROMPT, LOCAL_CUT_CLOSE_PROMPT } from '../hooks/useLocalCutTool'

const page = vi.hoisted(() => ({
  content: '',
  session: null as DrawingSession | null,
}))

vi.mock('@/drawing/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/drawing/session')>()
  return {
    ...actual,
    openDrawingSession: (...args: Parameters<typeof actual.openDrawingSession>) => {
      const opened = actual.openDrawingSession(...args)
      if (opened.ok) page.session = opened.session
      return opened
    },
  }
})

vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    documents: {
      load: vi.fn(async () => ({ content: page.content, name: 'Sheet' })),
      save: vi.fn(async () => {}),
      rename: vi.fn(async () => {}),
      clone: vi.fn(async () => ({ uuid: 'clone' })),
    },
  },
}))

import DrawingEditor from '@/pages/DrawingEditor'

type P = [number, number]

const fixture = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp'))
const tracedFixture = (() => {
  const decoded = decodeDvp(fixture)
  return encodeDvp({
    ...decoded,
    segments: [
      ...decoded.segments,
      { cls: 0x21, sourceKind: 2, source: 0, curve: 0, params: [10, 10, 10, 25] },
    ],
  })
})()
const VIEW_AT: P = [160, 180]
const PART_TEXT = 'kind: part\nfeatures: []\n'
const AROUND: P[] = [[150, 172], [170, 172], [170, 188], [150, 188]]

let jobs: ProjectionJob[] = []
let served = new Uint8Array(fixture)
const projector: ProjectionProjector = async (job) => {
  jobs.push(job)
  return {
    projections: job.frames.map(() => new Uint8Array(served)),
    resolutions: job.anchors.map(anchor => ({
      query: anchor.query,
      status: 'resolved' as const,
      minted: anchor.query,
    })),
    notes: [],
  }
}

const BORDER: P[] = [[10, 10], [30, 10], [30, 25], [10, 25]]

function drawingYaml(
  depth?: number,
  uncut?: string[],
  unit?: 'mm' | 'inch',
): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: VIEW_AT,
  })
  if (unit !== undefined) {
    session.execute({ type: 'set_drawing_field', field: 'length_unit', value: unit })
  }
  if (depth !== undefined) {
    const added = session.execute({
      type: 'add_local_cut', id: 'c1', view: '@v1', boundary: BORDER, depth, ...(uncut && { uncut }),
    })
    if (!added.ok) throw new Error(added.message)
  }
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function cut(): LocalCutDef | undefined {
  const feature = page.session!.doc().features.find(row => row.kind === 'local_cut')
  return feature?.kind === 'local_cut' ? feature.local_cut : undefined
}

async function mount(depth?: number, uncut?: string[], unit?: 'mm' | 'inch', traced = false) {
  served = new Uint8Array(traced ? tracedFixture : fixture)
  page.content = drawingYaml(depth, uncut, unit)
  const { container } = render(
    <ToastProvider>
      <MemoryRouter>
        <DrawingEditor uuid="dwg" workspaceId="ws" projector={projector} />
      </MemoryRouter>
    </ToastProvider>,
  )
  await waitFor(() => {
    expect(container.querySelector('.drawing-visible [data-group-id="view:v1"] [data-pick^="e:"]')).not.toBeNull()
  })
  const svg = screen.getByRole('application')
  Object.defineProperty(svg, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }),
  })
  const send = (type: string, sheet: P, target: Element = svg, mods: MouseEventInit = {}) => {
    const [x, y, w, h] = svg.getAttribute('viewBox')!.trim().split(/\s+/).map(Number) as [number, number, number, number]
    fireEvent(target, new MouseEvent(type, {
      bubbles: true,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: ((sheet[0] - x) / w) * 800,
      clientY: ((297 - sheet[1] - y) / h) * 600,
      ...mods,
    }))
  }
  const click = (sheet: P, target: Element = svg, mods: MouseEventInit = {}) => {
    send('pointerdown', sheet, target, mods)
    send('pointerup', sheet, target, mods)
  }
  return { container, svg, send, click }
}

const handles = () => page.session!.handle.localCutBorderOf('c1')!.handles
const undoable = () => screen.getByLabelText('Undo')
const rowOf = (label: string) => [...document.querySelectorAll('.drawing-tree-panel .feature-name')]
  .find(node => node.textContent === label)!.closest('li')!
const card = () => document.querySelector<HTMLElement>('.drawing-edit-panel')

beforeAll(() => { installDrawingWasm(loadDocWasmNode()) })
afterAll(() => { useWorkspaceSessionStore.setState({ session: null }) })
beforeEach(() => {
  useEditorModeStore.setState({ activeEditor: 'drawing' })
  globalThis.indexedDB = new IDBFactory()
  resetProjectionCacheConnection()
  jobs = []
  page.session = null
  const entry = {
    id: 'part-1', path: 'documents/Bracket.yaml', kind: 'document' as const,
    name: 'Bracket', docKind: 'part', rev: 1, updatedAt: 0, contentHash: sha256Hex(PART_TEXT),
  }
  useWorkspaceSessionStore.setState({
    session: {
      workspace: 'ws',
      listEntries: vi.fn(async () => [{ ...entry }]),
      savedRevs: vi.fn(async () => new Map()),
      readEntry: vi.fn(async () => ({ ...entry, text: PART_TEXT })),
      writeEntry: vi.fn(async () => {}),
      resolveFile: vi.fn(async () => undefined),
      referencesOf: vi.fn(async () => []),
      referenceEdges: vi.fn(async () => ({})),
    } as unknown as WorkspaceSession,
  })
})

describe('the Local Cut tool on the page', () => {
  it('cuts on close, opens the card with Depth selected, as one undo step', async () => {
    const select = vi.spyOn(HTMLInputElement.prototype, 'select')
    const { click } = await mount()
    const button = screen.getByRole('button', { name: 'Local Cut' })
    fireEvent.click(button)
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    AROUND.forEach(at => click(at))
    await screen.findByText(LOCAL_CUT_CLOSE_PROMPT)
    // The button has the focus after its click; Enter must not press it again.
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(false)
    await waitFor(() => expect(cut()).toBeDefined())
    expect(cut()).toEqual({
      view: '@v1',
      boundary: page.session!.handle.localCutBorder('v1', AROUND)!.boundary,
      depth: 5,
    })
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
    const input = screen.getByLabelText('Depth') as HTMLInputElement
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(input).toHaveDisplayValue('5')
    expect(select.mock.contexts).toContain(input)
    select.mockRestore()
    expect(rowOf('Local cut 1')).toHaveClass('selected')
    await waitFor(() => expect(jobs.flatMap(job => job.frames).some(frame => frame.cuts?.length === 1)).toBe(true))

    fireEvent.click(undoable())
    await waitFor(() => expect(cut()).toBeUndefined())
    expect(undoable()).toBeDisabled()
  })

  it('makes no rectangle from a drag over the sheet', async () => {
    const { send, click } = await mount()
    fireEvent.keyDown(window, { key: 'l' })
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    const origin = page.session!.handle.viewOrigin('v1')!
    send('pointerdown', AROUND[0])
    send('pointermove', VIEW_AT)
    send('pointermove', AROUND[2])
    send('pointerup', AROUND[2])
    expect(cut()).toBeUndefined()
    expect(page.session!.handle.viewOrigin('v1')).toEqual(origin)
    // The press put down one corner; two more clicks and Enter close the border.
    click(AROUND[1])
    click(AROUND[2])
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(cut()).toBeDefined())
    expect(Array.isArray(cut()!.boundary)).toBe(true)
    expect(cut()!.boundary).toHaveLength(3)
  })

  it('goes back corner by corner on each Escape', async () => {
    const { click } = await mount()
    fireEvent.keyDown(window, { key: 'l' })
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    AROUND.slice(0, 3).forEach(at => click(at))
    await screen.findByText(LOCAL_CUT_CLOSE_PROMPT)
    fireEvent.keyDown(window, { key: 'Escape' })
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    expect(document.querySelectorAll('.drawing-section-overlay .drawing-anchor-dot')).toHaveLength(2)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelectorAll('.drawing-section-overlay .drawing-anchor-dot')).toHaveLength(1)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('.drawing-section-overlay')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText(LOCAL_CUT_BORDER_PROMPT)).toBeNull())
    expect(cut()).toBeUndefined()
  })

  it('ends when another tool starts', async () => {
    const { click } = await mount()
    fireEvent.keyDown(window, { key: 'l' })
    AROUND.forEach(at => click(at))
    fireEvent.keyDown(window, { key: 's' })
    await screen.findByText('Click where to cut')
    expect(document.querySelector('.drawing-section-overlay')).toBeNull()
  })
})

describe('the border of a local cut', () => {
  it('shows its points while selected and is reshaped as one undo step', async () => {
    const { send, container } = await mount(5)
    // This projection has no break line, so the cut shows its dashed dim border.
    expect(container.querySelector('.drawing-section-overlay.dim.dashed')).not.toBeNull()
    expect(container.querySelector('.drawing-section-overlay.picked')).toBeNull()
    fireEvent.click(rowOf('Local cut 1'))
    await waitFor(() => expect(container.querySelectorAll('.drawing-section-overlay.picked .drawing-anchor-dot')).toHaveLength(4))
    expect(container.querySelector('.drawing-section-overlay.picked.dashed')).not.toBeNull()
    const version = page.session!.version()
    const [x, y] = handles()[2]
    send('pointerdown', [x, y])
    send('pointermove', [x + 3, y + 3])
    send('pointermove', [x + 6, y + 2])
    expect(page.session!.version()).toBe(version)
    send('pointerup', [x + 6, y + 2])
    expect(cut()?.boundary).toEqual([
      [10, 10],
      [30, 10],
      [expect.closeTo(36, 5), expect.closeTo(27, 5)],
      [10, 25],
    ])
    expect(rowOf('Local cut 1')).toHaveClass('selected')

    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(cut()?.boundary).toEqual(BORDER))
    expect(undoable()).toBeDisabled()
  })

  it('stores nothing when Escape ends the drag, and a press without travel is a click', async () => {
    const { send, click, container } = await mount(5)
    fireEvent.click(rowOf('Local cut 1'))
    await waitFor(() => expect(container.querySelector('.drawing-section-overlay.picked')).not.toBeNull())
    const [x, y] = handles()[2]
    send('pointerdown', [x, y])
    send('pointermove', [x + 6, y])
    fireEvent.keyDown(window, { key: 'Escape' })
    send('pointerup', [x + 6, y])
    expect(cut()?.boundary).toEqual(BORDER)
    expect(rowOf('Local cut 1')).toHaveClass('selected')

    const border = container.querySelector<SVGElement>('.drawing-hit [data-pick="lc:c1"]')!
    click([x, y], border)
    expect(rowOf('Local cut 1')).toHaveClass('selected')
    expect(cut()?.boundary).toEqual(BORDER)
    expect(undoable()).toBeDisabled()
  })

  it('shows no dashed or hover hint for a hidden cut', async () => {
    const { container, send, svg } = await mount(5)
    expect(container.querySelector('.drawing-section-overlay.dim.dashed')).not.toBeNull()
    act(() => { page.session!.execute({ type: 'set_feature_visible', target: '@c1', visible: false }) })
    await waitFor(() => expect(container.querySelector('.drawing-section-overlay')).toBeNull())
    expect(container.querySelector('[data-pick="lc:c1"]')).toBeNull()
    send('pointermove', [150, 182], svg, { buttons: 0 })
    await waitFor(() => expect(container.querySelector('.drawing-section-overlay')).toBeNull())
  })

  it('is selected by a click, added by Ctrl-click and opened by a double-click', async () => {
    const { container, send } = await mount(5)
    const border = () => container.querySelector<SVGElement>('.drawing-hit [data-pick="lc:c1"]')!
    expect(border()).not.toBeNull()
    expect(border().getAttribute('pointer-events')).toBeNull()
    const side: P = [150, 182]

    send('pointerdown', side, border())
    send('pointerup', side, border())
    await waitFor(() => expect(rowOf('Local cut 1')).toHaveClass('selected'))
    expect(container.querySelector('.drawing-section-overlay.picked .drawing-anchor-dot')).not.toBeNull()

    const edge = container.querySelector<SVGElement>('.drawing-hit [data-pick^="e:"]')!
    send('pointerdown', [160, 182], edge)
    send('pointerup', [160, 182], edge)
    await waitFor(() => expect(rowOf('Base view 1')).toHaveClass('selected'))
    send('pointerdown', side, border(), { ctrlKey: true })
    send('pointerup', side, border(), { ctrlKey: true })
    await waitFor(() => expect(rowOf('Local cut 1')).toHaveClass('selected'))
    expect(rowOf('Base view 1')).toHaveClass('selected')

    fireEvent.doubleClick(border())
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
  })

  it('keeps the inside of the border free for the part edges under it', async () => {
    const { container, send } = await mount(5)
    const edge = container.querySelector<SVGElement>('.drawing-hit [data-pick^="e:"]')!
    send('pointerdown', [160, 182], edge)
    send('pointerup', [160, 182], edge)
    await waitFor(() => expect(rowOf('Base view 1')).toHaveClass('selected'))
    expect(rowOf('Local cut 1')).not.toHaveClass('selected')
    const style = container.querySelector('svg style')!.textContent
    expect(style).toContain('.drawing-hit [data-pick] { stroke-width: 14px !important; vector-effect: non-scaling-stroke; pointer-events: stroke !important; }')
    expect(style).not.toMatch(/\[data-pick="lc:c1"\][^{]*\{[^}]*pointer-events:\s*all/)
  })

  it('lights a traced border on hover and hides it when the pointer leaves', async () => {
    const { container, send, svg } = await mount(5, undefined, undefined, true)
    expect(page.session!.handle.pickInfo('lc:c1')?.traced).toBe(true)
    expect(container.querySelector('.drawing-section-overlay')).toBeNull()
    const border = container.querySelector<SVGElement>('.drawing-hit [data-pick="lc:c1"]')!
    send('pointermove', [150, 182], border, { buttons: 0 })
    await waitFor(() => expect(container.querySelector('.drawing-section-overlay.hover')).not.toBeNull())
    expect(container.querySelector('.drawing-section-overlay.hover.dashed')).toBeNull()
    send('pointermove', [250, 250], svg, { buttons: 0 })
    await waitFor(() => expect(container.querySelector('.drawing-section-overlay.hover')).toBeNull())
  })

  it('shows an untraced border unhovered and keeps its dash on hover', async () => {
    const { container, send } = await mount(5)
    expect(container.querySelector('.drawing-section-overlay.dim.dashed .drawing-anchor-dot')).toBeNull()
    const border = container.querySelector<SVGElement>('.drawing-hit [data-pick="lc:c1"]')!
    send('pointermove', [150, 182], border, { buttons: 0 })
    await waitFor(() => expect(container.querySelector('.drawing-section-overlay.hover.dashed')).not.toBeNull())
  })

  it('steps aside while the dimension tool looks for an element', async () => {
    const { container } = await mount(5)
    const style = () => container.querySelector('svg style')!.textContent!
    expect(style()).not.toContain('[data-pick^="lc:"]')
    fireEvent.keyDown(window, { key: 'd' })
    await waitFor(() => expect(style()).toContain(
      '.drawing-hit [data-pick^="lc:"][data-pick], .drawing-visible [data-pick^="lc:"] { pointer-events: none !important; }',
    ))
  })

  it('never drags the view on a press that travels along an unselected border', async () => {
    const { container, send } = await mount(5)
    const origin = page.session!.handle.viewOrigin('v1')
    const border = container.querySelector<SVGElement>('.drawing-hit [data-pick="lc:c1"]')!
    send('pointerdown', [150, 182], border)
    send('pointermove', [250, 220], border, { buttons: 1 })
    send('pointerup', [250, 220], border)
    expect(page.session!.handle.viewOrigin('v1')).toEqual(origin)
    expect(rowOf('Local cut 1')).toHaveClass('selected')
  })
})

describe('the card of a local cut', () => {
  it('typing a depth writes one entry and refuses zero', async () => {
    await mount(5)
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
    // One part has nothing to leave whole.
    expect(card()).not.toHaveTextContent('Not cut')
    const input = screen.getByLabelText('Depth') as HTMLInputElement
    expect(input).toHaveDisplayValue('5')
    const before = page.session!.history().undo.length

    fireEvent.change(input, { target: { value: '0' } })
    expect(cut()?.depth).toBe(5)
    expect(input).toHaveDisplayValue('0')
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('title', 'Value refused: the depth must be greater than zero')
    expect(input).toHaveAttribute('aria-description', 'Value refused: the depth must be greater than zero')
    fireEvent.change(input, { target: { value: '-1' } })
    expect(cut()?.depth).toBe(5)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(input, { target: { value: '7' } })
    expect(cut()?.depth).toBe(7)
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(input).not.toHaveAttribute('title')
    fireEvent.click(within(card()!).getByTitle('OK'))
    await waitFor(() => expect(card()).toBeNull())
    expect(page.session!.history().undo.length).toBe(before + 1)
    fireEvent.click(undoable())
    await waitFor(() => expect(cut()?.depth).toBe(5))
  })

  it('waits for the view scale instead of showing model units as drawing units', async () => {
    await mount(5)
    const scale = vi.spyOn(page.session!.handle, 'localCutUnitScale').mockReturnValue(null)
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
    expect(within(card()!).getByText('Waiting for the view')).toBeInTheDocument()
    expect(screen.queryByLabelText('Depth')).toBeNull()
    scale.mockRestore()
  })

  it('converts a depth typed in an inch drawing', async () => {
    await mount(5, undefined, 'inch')
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
    const input = screen.getByLabelText('Depth') as HTMLInputElement
    expect(Number(input.value)).toBeCloseTo(5 / 25.4, 9)
    fireEvent.change(input, { target: { value: '1' } })
    expect(cut()?.depth).toBeCloseTo(25.4, 9)
  })

  it('tells a bug report the open card and the tool', async () => {
    await mount(5)
    expect(captureReportContext()).toEqual({ editing: null, tool: null, pickField: null })
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
    const editing = { id: 'c1', label: 'Local cut 1' }
    expect(captureReportContext()).toEqual({ editing, tool: null, pickField: null })

    fireEvent.keyDown(window, { key: 'l' })
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    expect(captureReportContext()).toEqual({ editing: null, tool: 'local cut', pickField: null })
  })

  it('tells a bug report when the feature of the open card is gone', async () => {
    await mount(5)
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
    act(() => { page.session!.execute({ type: 'delete_feature', target: '@c1', cascade: false }) })
    expect(cut()).toBeUndefined()
    expect(captureReportContext().editing).toEqual({ id: 'c1', label: 'a feature no longer in the document' })
  })

  it('adds the part under a click to Not cut', async () => {
    const { click, container } = await mount(5, ['gone'])
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Not cut'))
    fireEvent.click(within(card()!).getByText('Missing part'))
    await screen.findByText('Click an edge of a part in the view')
    click([100, 100], container.querySelector('.drawing-visible [data-group-id="view:v1"] [data-pick^="e:"]')!)
    expect(cut()?.uncut).toEqual(['gone', expect.any(String)])
  })
})

describe('deleting', () => {
  it('takes the cut off its view and leaves the view', async () => {
    await mount(5)
    fireEvent.click(rowOf('Local cut 1'))
    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(cut()).toBeUndefined())
    expect(rowOf('Base view 1')).toBeInTheDocument()
  })
})
