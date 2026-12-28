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
import type { CutDepth, LocalCutDef } from '@/types/generated/drawing'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import type { ProjectionJob, ProjectionProjector } from '@/drawing/projectionHost'
import type { WorkspaceSession } from '@/workspace/session'
import { sha256Hex } from '@/kernel/sha256'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { captureReportContext } from '@/stores/reportContext'
import { ToastProvider } from '@/contexts/ToastContext'
import { LOCAL_CUT_BORDER_PROMPT, LOCAL_CUT_CLOSE_PROMPT, LOCAL_CUT_DEPTH_PROMPT } from '../hooks/useLocalCutTool'
import { SECTION_CUT_PROMPT } from '../hooks/useSectionTool'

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
const VIEW_AT: P = [160, 180]
const PART_TEXT = 'kind: part\nfeatures: []\n'
const AROUND: P[] = [[150, 172], [170, 172], [170, 188], [150, 188]]

let jobs: ProjectionJob[] = []
// The queries the source no longer has.
let lost = new Set<string>()
const projector: ProjectionProjector = async (job) => {
  jobs.push(job)
  return {
    projections: job.frames.map(() => new Uint8Array(fixture)),
    resolutions: job.anchors.map(anchor => lost.has(anchor.query)
      ? { query: anchor.query, status: 'unresolved' as const }
      : { query: anchor.query, status: 'resolved' as const, minted: anchor.query }),
    notes: [],
  }
}

const RECT = { rect: [[10, 10], [30, 25]] as [P, P] }

function drawingYaml(depth?: CutDepth, uncut?: string[]): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: VIEW_AT,
  })
  if (depth) {
    const added = session.execute({
      type: 'add_local_cut', id: 'c1', view: '@v1', boundary: RECT, depth, ...(uncut && { uncut }),
    })
    if (!added.ok) throw new Error(added.message)
  }
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

const FIXED: CutDepth = { type: 'at', depth: 5 }

function cut(): LocalCutDef | undefined {
  const feature = page.session!.doc().features.find(row => row.kind === 'local_cut')
  return feature?.kind === 'local_cut' ? feature.local_cut : undefined
}

async function mount(depth?: CutDepth, uncut?: string[]) {
  page.content = drawingYaml(depth, uncut)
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
  const send = (type: string, sheet: P, target: Element = svg) => {
    const [x, y, w, h] = svg.getAttribute('viewBox')!.trim().split(/\s+/).map(Number) as [number, number, number, number]
    fireEvent(target, new MouseEvent(type, {
      bubbles: true,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: ((sheet[0] - x) / w) * 800,
      clientY: ((297 - sheet[1] - y) / h) * 600,
    }))
  }
  const click = (sheet: P, target?: Element) => {
    send('pointerdown', sheet, target)
    send('pointerup', sheet, target)
  }
  return { container, send, click }
}

/** The rim of the hole as the canvas draws it, and a sheet point on it. */
function rim(container: HTMLElement): { node: Element; at: P } {
  const circle = decodeDvp(fixture).edges.find(edge => 'radius' in edge.geom)
  if (circle === undefined || !('center' in circle.geom)) throw new Error('the fixture has a hole')
  const { handle } = page.session!
  const [ox, oy] = handle.viewOrigin('v1')!
  const at: P = [ox + circle.geom.center[0] + 4, oy + circle.geom.center[1]]
  for (const node of container.querySelectorAll('.drawing-hit [data-pick^="e:"]')) {
    const depth = handle.localCutDepth('v1', node.getAttribute('data-pick')!, at[0], at[1])
    if (depth?.type === 'through' && depth.anchor.role === 'center') return { node, at }
  }
  throw new Error('the hole is not drawn')
}

const handles = () => page.session!.handle.localCutBorderOf('c1')!.handles
const undoable = () => screen.getByLabelText('Undo')
const rowOf = (label: string) => [...document.querySelectorAll('.drawing-tree-panel .feature-name')]
  .find(node => node.textContent === label)!.closest('li')!
const card = () => document.querySelector<HTMLElement>('.drawing-edit-panel')
const styleText = () => [...document.querySelectorAll('style')].map(node => node.textContent).join('\n')

beforeAll(() => { installDrawingWasm(loadDocWasmNode()) })
afterAll(() => { useWorkspaceSessionStore.setState({ session: null }) })
beforeEach(() => {
  useEditorModeStore.setState({ activeEditor: 'drawing' })
  globalThis.indexedDB = new IDBFactory()
  resetProjectionCacheConnection()
  jobs = []
  lost = new Set()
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
  it('cuts after a closed border and a clicked depth, as one undo step', async () => {
    const { click, container } = await mount()
    const button = screen.getByRole('button', { name: 'Local Cut' })
    fireEvent.click(button)
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    AROUND.forEach(at => click(at))
    await screen.findByText(LOCAL_CUT_CLOSE_PROMPT)
    // The button has the focus after its click; Enter must not press it again.
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(false)
    await screen.findByText(LOCAL_CUT_DEPTH_PROMPT)
    expect(cut()).toBeUndefined()

    const { node, at } = rim(container)
    click(at, node)
    expect(cut()).toMatchObject({ view: '@v1', depth: { type: 'through', anchor: { role: 'center' } } })
    await waitFor(() => expect(card()).toHaveTextContent('Depth'))
    expect(card()).toHaveTextContent('Circle')
    expect(rowOf('Local cut 1')).toHaveClass('selected')
    await waitFor(() => expect(jobs.flatMap(job => job.frames).some(frame => frame.cuts?.length === 1)).toBe(true))

    fireEvent.click(undoable())
    await waitFor(() => expect(cut()).toBeUndefined())
    expect(undoable()).toBeDisabled()
  })

  it('takes a rectangle dragged over the sheet', async () => {
    const { send, click, container } = await mount()
    fireEvent.keyDown(window, { key: 'l' })
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    send('pointerdown', AROUND[0])
    send('pointermove', VIEW_AT)
    send('pointermove', AROUND[2])
    expect(container.querySelector('.drawing-section-overlay .drawing-section-line')).not.toBeNull()
    send('pointerup', AROUND[2])
    await screen.findByText(LOCAL_CUT_DEPTH_PROMPT)
    const { node, at } = rim(container)
    click(at, node)
    expect(cut()?.boundary).toHaveProperty('rect')
  })

  it('goes back one step on each Escape', async () => {
    const { click } = await mount()
    fireEvent.keyDown(window, { key: 'l' })
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    AROUND.slice(0, 3).forEach(at => click(at))
    fireEvent.keyDown(window, { key: 'Enter' })
    await screen.findByText(LOCAL_CUT_DEPTH_PROMPT)
    fireEvent.keyDown(window, { key: 'Escape' })
    await screen.findByText(LOCAL_CUT_CLOSE_PROMPT)
    fireEvent.keyDown(window, { key: 'Escape' })
    await screen.findByText(LOCAL_CUT_BORDER_PROMPT)
    for (let i = 0; i < 3; i++) fireEvent.keyDown(window, { key: 'Escape' })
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
    const { send, container } = await mount(FIXED)
    expect(container.querySelector('.drawing-section-overlay')).toBeNull()
    fireEvent.click(rowOf('Local cut 1'))
    await waitFor(() => expect(container.querySelectorAll('.drawing-section-overlay.picked .drawing-anchor-dot')).toHaveLength(4))
    const version = page.session!.version()
    const [x, y] = handles()[2]
    send('pointerdown', [x, y])
    send('pointermove', [x + 3, y + 3])
    send('pointermove', [x + 6, y + 2])
    expect(page.session!.version()).toBe(version)
    send('pointerup', [x + 6, y + 2])
    expect(cut()?.boundary).toEqual({ rect: [[10, 10], [expect.closeTo(36, 5), expect.closeTo(27, 5)]] })
    expect(rowOf('Local cut 1')).toHaveClass('selected')

    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(cut()?.boundary).toEqual(RECT))
    expect(undoable()).toBeDisabled()
  })

  it('stores nothing when Escape ends the drag, and a press without travel is a click', async () => {
    const { send, click, container } = await mount(FIXED)
    fireEvent.click(rowOf('Local cut 1'))
    await waitFor(() => expect(container.querySelector('.drawing-section-overlay.picked')).not.toBeNull())
    const [x, y] = handles()[2]
    send('pointerdown', [x, y])
    send('pointermove', [x + 6, y])
    fireEvent.keyDown(window, { key: 'Escape' })
    send('pointerup', [x + 6, y])
    expect(cut()?.boundary).toEqual(RECT)
    expect(rowOf('Local cut 1')).toHaveClass('selected')

    click([x, y])
    await waitFor(() => expect(rowOf('Local cut 1')).not.toHaveClass('selected'))
    expect(container.querySelector('.drawing-section-overlay')).toBeNull()
    expect(undoable()).toBeDisabled()
  })
})

describe('the card of a local cut', () => {
  it('sets a new depth from its chip and stays open', async () => {
    const { click, container } = await mount(FIXED)
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Fixed'))
    // One part has nothing to leave whole.
    expect(card()).not.toHaveTextContent('Not cut')
    fireEvent.click(within(card()!).getByText('Fixed'))
    await screen.findByText(LOCAL_CUT_DEPTH_PROMPT)
    const { node, at } = rim(container)
    click(at, node)
    expect(cut()?.depth.type).toBe('through')
    await waitFor(() => expect(card()).toHaveTextContent('Circle'))
    expect(screen.queryByText(LOCAL_CUT_DEPTH_PROMPT)).toBeNull()
  })

  it('tells a bug report the open card, its armed chip and the tool', async () => {
    await mount(FIXED)
    expect(captureReportContext()).toEqual({ editing: null, tool: null, pickField: null })
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Fixed'))
    fireEvent.click(within(card()!).getByText('Fixed'))
    await screen.findByText(LOCAL_CUT_DEPTH_PROMPT)
    const editing = { id: 'c1', label: 'Local cut 1' }
    expect(captureReportContext()).toEqual({ editing, tool: null, pickField: { ...editing, field: 'depth' } })

    fireEvent.keyDown(window, { key: 's' })
    await screen.findByText(SECTION_CUT_PROMPT)
    expect(captureReportContext()).toEqual({ editing: null, tool: 'section view', pickField: null })
  })

  it('tells a bug report when the feature of the open card is gone', async () => {
    await mount(FIXED)
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Fixed'))
    act(() => { page.session!.execute({ type: 'delete_feature', target: '@c1', cascade: false }) })
    expect(cut()).toBeUndefined()
    expect(captureReportContext().editing).toEqual({ id: 'c1', label: 'a feature no longer in the document' })
  })

  it('adds the part under a click to Not cut', async () => {
    const { click, container } = await mount(FIXED, ['gone'])
    fireEvent.doubleClick(rowOf('Local cut 1'))
    await waitFor(() => expect(card()).toHaveTextContent('Not cut'))
    fireEvent.click(within(card()!).getByText('Missing part'))
    await screen.findByText('Click an edge of a part in the view')
    click([100, 100], container.querySelector('.drawing-visible [data-group-id="view:v1"] [data-pick^="e:"]')!)
    expect(cut()?.uncut).toEqual(['gone', expect.any(String)])
    // The Depth chip takes over the clicks.
    fireEvent.click(within(card()!).getByText('Fixed'))
    await screen.findByText(LOCAL_CUT_DEPTH_PROMPT)
    expect(screen.queryByText('Click an edge of a part in the view')).toBeNull()
  })

  it('turns red with a reason when what sets its depth is gone', async () => {
    const circle = decodeDvp(fixture).edges.find(edge => 'radius' in edge.geom)!
    lost = new Set([circle.query])
    await mount({ type: 'through', anchor: { ref: circle.query, role: 'center' } })
    expect((await screen.findAllByTitle(/Click a new depth\./)).length).toBeGreaterThan(0)
    expect(styleText()).toMatch(/view:v1"\][^{]*\{[^}]*#ff6b61/)
  })
})

describe('deleting', () => {
  it('takes the cut off its view and leaves the view', async () => {
    await mount(FIXED)
    fireEvent.click(rowOf('Local cut 1'))
    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(cut()).toBeUndefined())
    expect(rowOf('Base view 1')).toBeInTheDocument()
  })
})
