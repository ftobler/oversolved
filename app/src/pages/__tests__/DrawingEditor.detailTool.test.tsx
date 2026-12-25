// @vitest-environment jsdom
//
// The Detail View tool and the circle as an object of its own, through the real
// page and the real engine. The projection is a DVP fixture served by a fake
// projector, so no OCC Worker is involved.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { saveDrawingYaml } from '@/drawing/persist'
import type { DetailViewDef } from '@/types/generated/drawing'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import type { ProjectionProjector } from '@/drawing/projectionHost'
import type { WorkspaceSession } from '@/workspace/session'
import { sha256Hex } from '@/kernel/sha256'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { ToastProvider } from '@/contexts/ToastContext'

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

const fixture = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp'))
const VIEW_AT: [number, number] = [120, 180]
const FREE: [number, number] = [300, 180]
const PART_TEXT = 'kind: part\nfeatures: []\n'
// The model point of the fixture's plate that the parent's middle shows.
const MIDDLE: [number, number] = [20, 15]

let jobs = 0
const projector: ProjectionProjector = async (job) => {
  jobs += 1
  return {
    projections: job.frames.map(() => new Uint8Array(fixture)),
    resolutions: job.anchors.map(({ query }) => ({ query, status: 'resolved' as const, minted: query })),
    notes: [],
  }
}

function drawingYaml(withDetail: boolean): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: VIEW_AT,
  })
  session.execute({ type: 'add_sheet', id: 's2', size: 'A3', orientation: 'landscape', scale: [1, 1] })
  if (withDetail) {
    session.execute({
      type: 'add_detail_view', id: 'd1', parent: '@v1', center: MIDDLE, radius: 8,
      scale: [2, 1], sheet: '@s1', at: FREE,
    })
  }
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function detail(): DetailViewDef | undefined {
  const feature = page.session!.doc().features.find(row => row.kind === 'detail_view')
  return feature?.kind === 'detail_view' ? feature.detail_view : undefined
}

async function mount(withDetail = false) {
  page.content = drawingYaml(withDetail)
  const { container } = render(
    <ToastProvider>
      <MemoryRouter>
        <DrawingEditor uuid="dwg" workspaceId="ws" projector={projector} />
      </MemoryRouter>
    </ToastProvider>,
  )
  await waitFor(() => {
    expect(container.querySelector('.drawing-visible [data-group-id="view:v1"] [data-pick^="e:"]')).not.toBeNull()
    if (withDetail) expect(container.querySelector('.drawing-visible [data-pick="dc:d1"]')).not.toBeNull()
  })
  const svg = screen.getByRole('application')
  Object.defineProperty(svg, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }),
  })
  const send = (type: string, sheet: [number, number], target: Element = svg, init: MouseEventInit = {}) => {
    const [x, y, w, h] = svg.getAttribute('viewBox')!.trim().split(/\s+/).map(Number) as [number, number, number, number]
    fireEvent(target, new MouseEvent(type, {
      bubbles: true,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: ((sheet[0] - x) / w) * 800,
      clientY: ((297 - sheet[1] - y) / h) * 600,
      ...init,
    }))
  }
  const click = (sheet: [number, number], target?: Element) => {
    send('pointerdown', sheet, target)
    send('pointerup', sheet, target)
  }
  const drag = (from: [number, number], to: [number, number], target: Element) => {
    send('pointerdown', from, target)
    send('pointermove', [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2])
    send('pointermove', to)
  }
  const marks = (selector: string) => container.querySelector(`.drawing-visible [data-pick="dc:d1"]${selector}`)
  const line = () => (marks(':not(text)') ?? container.querySelector('.drawing-visible [data-pick="dc:d1"] :not(text)'))!
  const letter = () => (marks('') && [...container.querySelectorAll('.drawing-visible text')]
    .find(node => node.closest('[data-pick="dc:d1"]') !== null))!
  const middle = () => container.querySelector('.drawing-detail-middle')
  return { container, send, click, drag, line, letter, middle }
}

const undoable = () => screen.getByLabelText('Undo')
const card = () => document.querySelector<HTMLElement>('.drawing-edit-panel')
const styleText = () => [...document.querySelectorAll('style')].map(node => node.textContent).join('\n')
const circle = () => page.session!.handle.pickInfo('dc:d1')!

beforeAll(() => { installDrawingWasm(loadDocWasmNode()) })
afterAll(() => { useWorkspaceSessionStore.setState({ session: null }) })
beforeEach(() => {
  useEditorModeStore.setState({ activeEditor: 'drawing' })
  globalThis.indexedDB = new IDBFactory()
  resetProjectionCacheConnection()
  jobs = 0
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

describe('the Detail View tool on the page', () => {
  it('starts with z, takes three clicks and opens the card as one undo step', async () => {
    const { click, send, container } = await mount()
    const jobsBefore = jobs
    fireEvent.keyDown(window, { key: 'z' })
    await screen.findByText('Click the middle of the detail')
    click(VIEW_AT)
    await screen.findByText('Click to set the size')
    send('pointermove', [VIEW_AT[0] + 6, VIEW_AT[1]], undefined, { buttons: 0 })
    await waitFor(() => expect(container.querySelector('.drawing-detail-circle')).not.toBeNull())
    click([VIEW_AT[0] + 6, VIEW_AT[1]])
    await screen.findByText('Click to place the detail')
    send('pointermove', [FREE[0] - 20, FREE[1]], undefined, { buttons: 0 })
    expect(detail()?.at[0]).toBeCloseTo(FREE[0] - 20)
    click(FREE)

    expect(detail()).toMatchObject({ parent: '@v1', scale: [2, 1], sheet: '@s1', radius: expect.closeTo(6) })
    await waitFor(() => expect(card()).toHaveTextContent('Radius'))
    expect(container.querySelector('.drawing-detail-circle')).toBeNull()
    expect(jobs).toBe(jobsBefore)

    fireEvent.click(undoable())
    await waitFor(() => expect(detail()).toBeUndefined())
    expect(undoable()).toBeDisabled()
  })

  it('places the detail on a sheet opened before the last click, and stays there', async () => {
    const { click } = await mount()
    fireEvent.keyDown(window, { key: 'z' })
    await screen.findByText('Click the middle of the detail')
    click(VIEW_AT)
    await screen.findByText('Click to set the size')
    click([VIEW_AT[0] + 6, VIEW_AT[1]])
    await screen.findByText('Click to place the detail')
    const rows = [...document.querySelectorAll('.drawing-tree-panel .feature-name')]
    fireEvent.click(rows.find(node => node.textContent === 'Sheet 2')!)
    await waitFor(() => expect(document.querySelector('.drawing-visible [data-group-id="view:v1"]')).toBeNull())
    await screen.findByText('Click to place the detail')
    click(FREE)
    expect(detail()?.sheet).toBe('@s2')
    await waitFor(() => expect(card()).toHaveTextContent('Radius'))
    expect(document.querySelector('.drawing-visible [data-group-id="view:v1"]')).toBeNull()
  })

  it('goes back on Escape and ends when another tool starts', async () => {
    const { click } = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Detail View' }))
    await screen.findByText('Click the middle of the detail')
    click(VIEW_AT)
    await screen.findByText('Click to set the size')
    fireEvent.keyDown(window, { key: 'Escape' })
    await screen.findByText('Click the middle of the detail')
    fireEvent.keyDown(window, { key: 's' })
    await screen.findByText('Click where to cut')
    expect(screen.queryByText('Click the middle of the detail')).toBeNull()
    fireEvent.keyDown(window, { key: 'z' })
    await screen.findByText('Click the middle of the detail')
    expect(screen.queryByText('Click where to cut')).toBeNull()
  })
})

describe('the circle of a detail', () => {
  it('selects its detail on a click and opens the card on a double-click', async () => {
    const { click, line, middle } = await mount(true)
    expect(middle()).toBeNull()
    click([VIEW_AT[0] + 8, VIEW_AT[1]], line())
    await waitFor(() => expect(middle()).not.toBeNull())
    expect(card()).toBeNull()
    fireEvent.doubleClick(line())
    await waitFor(() => expect(card()).toHaveTextContent('Radius'))
  })

  it('lights together with its detail, and takes no click from a tool', async () => {
    const { send, line } = await mount(true)
    send('pointermove', [VIEW_AT[0] + 8, VIEW_AT[1]], line(), { buttons: 0 })
    await waitFor(() => expect(styleText()).toMatch(/view:d1"\][^{]*\{[^}]*var\(--hover-ink\)/))
    expect(styleText()).toMatch(/\[data-pick="dc:d1"\][^{]*\{[^}]*var\(--hover-ink\)/)
    expect(styleText()).not.toMatch(/dc:"\][^{]*\{[^}]*pointer-events: none/)
    fireEvent.keyDown(window, { key: 'z' })
    await waitFor(() => expect(styleText()).toMatch(/dc:"\][^{]*\{[^}]*pointer-events: none/))
  })

  it('is resized by its line, live and as one undo step', async () => {
    const { send, drag, line } = await mount(true)
    const jobsBefore = jobs
    drag([VIEW_AT[0] + 8, VIEW_AT[1]], [VIEW_AT[0] + 12.0123, VIEW_AT[1]], line())
    expect(detail()?.radius).toBe(12)
    expect(circle().radius).toBeCloseTo(12)
    send('pointerup', [VIEW_AT[0] + 12, VIEW_AT[1]])
    expect(detail()?.center).toEqual(MIDDLE)
    expect(jobs).toBe(jobsBefore)

    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(detail()?.radius).toBe(8))
    expect(undoable()).toBeDisabled()
  })

  it('never gets smaller than 2 mm on the sheet', async () => {
    const { send, drag, line } = await mount(true)
    drag([VIEW_AT[0] + 8, VIEW_AT[1]], VIEW_AT, line())
    send('pointerup', VIEW_AT)
    expect(detail()?.radius).toBeCloseTo(2)
  })

  it('is moved by its letter, and by its middle once selected', async () => {
    const { send, drag, letter, middle } = await mount(true)
    const at: [number, number] = [VIEW_AT[0] + 10, VIEW_AT[1] + 10]
    drag(at, [at[0] + 6, at[1] - 4], letter())
    expect(detail()?.center).toEqual([expect.closeTo(MIDDLE[0] + 6), expect.closeTo(MIDDLE[1] - 4)])
    send('pointerup', [at[0] + 6, at[1] - 4])
    expect(detail()?.radius).toBe(8)

    // The drag selected the detail, which offers the middle.
    await waitFor(() => expect(middle()).not.toBeNull())
    const from = circle().at!
    drag(from, VIEW_AT, middle()!)
    send('pointerup', VIEW_AT)
    expect(detail()?.center).toEqual([expect.closeTo(MIDDLE[0]), expect.closeTo(MIDDLE[1])])
    expect(detail()?.at).toEqual(FREE)

    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(detail()?.center[0]).toBeCloseTo(MIDDLE[0] + 6))
  })

  it('stays as it was when Escape ends the drag', async () => {
    const { send, drag, line } = await mount(true)
    drag([VIEW_AT[0] + 8, VIEW_AT[1]], [VIEW_AT[0] + 12, VIEW_AT[1]], line())
    fireEvent.keyDown(window, { key: 'Escape' })
    send('pointerup', [VIEW_AT[0] + 12, VIEW_AT[1]])
    expect(detail()?.radius).toBe(8)
    expect(undoable()).toBeDisabled()
  })
})
