// @vitest-environment jsdom
//
// The Detail View tool, and the circle, its label and the title as objects of
// their own, through the real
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
  const drawn = (pick: string) => container.querySelector(`.drawing-visible [data-pick="${pick}"]`)!
  const line = () => drawn('dc:d1')
  const middle = () => container.querySelector('.drawing-detail-middle')
  return { container, send, click, drag, drawn, line, middle }
}

const undoable = () => screen.getByLabelText('Undo')
const card = () => document.querySelector<HTMLElement>('.drawing-edit-panel')
const styleText = () => [...document.querySelectorAll('style')].map(node => node.textContent).join('\n')
const circle = () => page.session!.handle.pickInfo('dc:d1')!
const placeOf = (pick: string) => page.session!.handle.pickInfo(pick)!.at!
const near = (at: [number, number]) => [expect.closeTo(at[0], 6), expect.closeTo(at[1], 6)]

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
    expect(styleText()).toMatch(/\[data-pick="dl:d1"\][^{]*\{[^}]*var\(--hover-ink\)/)
    expect(styleText()).not.toMatch(/dc:"\][^{]*\{[^}]*pointer-events: none/)
    fireEvent.keyDown(window, { key: 'z' })
    await waitFor(() => expect(styleText()).toMatch(/dc:"\][^{]*\{[^}]*pointer-events: none/))
    expect(styleText()).toMatch(/dl:"\][^{]*\{[^}]*pointer-events: none/)
    expect(styleText()).toMatch(/vl:"\][^{]*\{[^}]*pointer-events: none/)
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

  it('is moved by its middle once selected', async () => {
    const { send, click, drag, line, middle } = await mount(true)
    click([VIEW_AT[0] + 8, VIEW_AT[1]], line())
    await waitFor(() => expect(middle()).not.toBeNull())
    const to: [number, number] = [VIEW_AT[0] + 6, VIEW_AT[1] - 4]
    drag(VIEW_AT, to, middle()!)
    send('pointerup', to)
    expect(detail()?.center).toEqual([expect.closeTo(MIDDLE[0] + 6), expect.closeTo(MIDDLE[1] - 4)])
    expect(detail()?.radius).toBe(8)
    expect(detail()?.at).toEqual(FREE)

    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(detail()?.center[0]).toBeCloseTo(MIDDLE[0]))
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

describe('the label beside the circle', () => {
  it('moves alone and then keeps its direction and gap, as one undo step', async () => {
    const { send, drag, drawn, middle } = await mount(true)
    const stored = detail()
    const start = placeOf('dl:d1')
    // Held off its middle, so a jump to the pointer would show.
    const from: [number, number] = [start[0] + 1, start[1] - 1]
    const to: [number, number] = [VIEW_AT[0] - 19, VIEW_AT[1] - 1]
    drag(from, to, drawn('dl:d1'))
    expect(placeOf('dl:d1')).toEqual(near([VIEW_AT[0] - 20, VIEW_AT[1]]))
    send('pointerup', to)
    // 20 mm to the left of the middle, 12 off the line of 8.
    expect(detail()).toEqual({ ...stored, circle_label: { angle: expect.closeTo(180), gap: expect.closeTo(12) } })
    await waitFor(() => expect(middle()).not.toBeNull())

    page.session!.execute({ type: 'set_detail_field', target: '@d1', field: 'radius', value: { radius: 10 } })
    expect(placeOf('dl:d1')).toEqual(near([VIEW_AT[0] - 22, VIEW_AT[1]]))
    page.session!.undo()
    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(detail()).toEqual(stored))
    expect(placeOf('dl:d1')).toEqual(near(start))
    expect(undoable()).toBeDisabled()
  })

  it('selects the detail on a click, opens its card on a double-click and writes nothing', async () => {
    const { click, drawn, middle } = await mount(true)
    click(placeOf('dl:d1'), drawn('dl:d1'))
    await waitFor(() => expect(middle()).not.toBeNull())
    expect(undoable()).toBeDisabled()
    fireEvent.doubleClick(drawn('dl:d1'))
    await waitFor(() => expect(card()).toHaveTextContent('Radius'))
  })

  it('shows a box around its own words, not around the title', async () => {
    const { container, send, drawn } = await mount(true)
    send('pointermove', placeOf('dl:d1'), drawn('dl:d1'), { buttons: 0 })
    const boxes = () => [...container.querySelectorAll('.drawing-grab-outline')].map(box => box.getAttribute('data-grab'))
    await waitFor(() => expect(boxes()).toEqual(['dl:d1']))
    send('pointermove', placeOf('vl:d1'), drawn('vl:d1'), { buttons: 0 })
    await waitFor(() => expect(boxes()).toEqual(['d1']))
  })

  it('shows that box too when the detail stands on another sheet', async () => {
    const { container, send, drawn } = await mount(true)
    page.session!.execute({ type: 'set_detail_field', target: '@d1', field: 'sheet', value: { sheet: '@s2' } })
    await waitFor(() => expect(container.querySelector('.drawing-visible [data-pick="vl:d1"]')).toBeNull())
    send('pointermove', placeOf('dl:d1'), drawn('dl:d1'), { buttons: 0 })
    await waitFor(() => expect(container.querySelector('.drawing-grab-outline')?.getAttribute('data-grab')).toBe('dl:d1'))
  })

  // The wide reach of the middle lies over the label there.
  describe('on the middle of a selected detail', () => {
    async function onTheMiddle(beside = 0) {
      const page_ = await mount(true)
      page.session!.execute({
        type: 'set_detail_field', target: '@d1', field: 'circle_label', value: { circle_label: { angle: 0, gap: beside - 8 } },
      })
      page_.click([VIEW_AT[0] + 8, VIEW_AT[1]], page_.line())
      await waitFor(() => expect(page_.middle()).not.toBeNull())
      expect(placeOf('dl:d1')).toEqual(near([VIEW_AT[0] + beside, VIEW_AT[1]]))
      const [reach, dot] = page_.middle()!.querySelectorAll('circle')
      const boxes = () => [...page_.container.querySelectorAll('.drawing-grab-outline')].map(box => box.getAttribute('data-grab'))
      return { ...page_, reach: reach!, dot: dot!, boxes }
    }
    const onLabel: [number, number] = [VIEW_AT[0] + 1, VIEW_AT[1] - 2]

    it('is what a press on its words takes, not the circle', async () => {
      const { send, drag, reach, boxes } = await onTheMiddle()
      const stored = detail()
      send('pointermove', onLabel, reach, { buttons: 0 })
      await waitFor(() => expect(boxes()).toEqual(['dl:d1']))
      const to: [number, number] = [onLabel[0], onLabel[1] + 20]
      drag(onLabel, to, reach)
      send('pointerup', to)
      expect(detail()).toEqual({ ...stored, circle_label: { angle: expect.closeTo(90), gap: expect.closeTo(12) } })
    })

    it.each<[string, 'dot' | 'reach', number, [number, number]]>([
      ['the dot', 'dot', 0, VIEW_AT],
      ['the reach beside the words', 'reach', 4, [VIEW_AT[0] - 3, VIEW_AT[1]]],
    ])('leaves %s to move the circle', async (_name, part, beside, from) => {
      const parts = await onTheMiddle(beside)
      parts.send('pointermove', from, parts[part], { buttons: 0 })
      expect(parts.boxes()).toEqual([])
      const to: [number, number] = [from[0] + 6, from[1]]
      parts.drag(from, to, parts[part])
      parts.send('pointerup', to)
      expect(detail()?.center).toEqual([expect.closeTo(MIDDLE[0] + 6), expect.closeTo(MIDDLE[1])])
      expect(detail()?.circle_label).toEqual({ angle: 0, gap: beside - 8 })
    })
  })

  it('goes back when Escape ends the drag', async () => {
    const { send, drag, drawn } = await mount(true)
    const start = placeOf('dl:d1')
    drag(start, VIEW_AT, drawn('dl:d1'))
    expect(placeOf('dl:d1')).toEqual(near(VIEW_AT))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(placeOf('dl:d1')).toEqual(near(start))
    send('pointerup', VIEW_AT)
    expect(detail()?.circle_label).toBeUndefined()
    expect(undoable()).toBeDisabled()
  })
})

describe('the title of a detail', () => {
  it('moves alone and then travels with the detail', async () => {
    const { send, drag, drawn } = await mount(true)
    const stored = detail()
    const start = placeOf('vl:d1')
    const to: [number, number] = [start[0] + 15, start[1] - 40]
    drag(start, to, drawn('vl:d1'))
    send('pointerup', to)
    expect(detail()).toEqual({ ...stored, label_offset: near([to[0] - FREE[0], to[1] - FREE[1]]) })

    page.session!.execute({ type: 'move_view', target: '@d1', to: [FREE[0] - 30, FREE[1] + 5] })
    expect(placeOf('vl:d1')).toEqual(near([to[0] - 30, to[1] + 5]))
    page.session!.undo()
    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(detail()).toEqual(stored))
    expect(undoable()).toBeDisabled()
  })
})
