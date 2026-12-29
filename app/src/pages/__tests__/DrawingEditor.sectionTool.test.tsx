// @vitest-environment jsdom
//
// The Section View tool, the cut line as an object of its own and the card's
// Not cut field, through the real page and the real engine. The projection is a
// DVP fixture served by a fake projector, so no OCC Worker is involved.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { saveDrawingYaml } from '@/drawing/persist'
import type { DrawingDoc, SectionLine, SectionViewDef } from '@/types/generated/drawing'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import type { ProjectionJob, ProjectionProjector } from '@/drawing/projectionHost'
import type { WorkspaceSession } from '@/workspace/session'
import { sha256Hex } from '@/kernel/sha256'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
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
const VIEW_AT: [number, number] = [160, 180]
const PART_TEXT = 'kind: part\nfeatures: []\n'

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

const hole = () => {
  const projection = decodeDvp(fixture)
  const visible = new Set(projection.segments
    .filter(segment => segment.sourceKind === 0 && (segment.cls & 1) !== 0)
    .map(segment => segment.source))
  const circle = projection.edges.find((edge, index) => 'radius' in edge.geom && visible.has(index))
  if (circle === undefined || !('center' in circle.geom)) throw new Error('the fixture has a visible hole')
  return { query: circle.query, center: circle.geom.center }
}

function drawingYaml(line?: SectionLine, stored: Partial<SectionViewDef> = {}): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: VIEW_AT,
  })
  if (line) {
    session.execute({ type: 'add_section_view', id: 'v3', parent: '@v1', line, from: 'left', offset: 100 })
  }
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  // `last` is only ever written by a save, so it goes into the file.
  const doc = parseYaml(text) as DrawingDoc
  for (const feature of doc.features) {
    if (feature.kind === 'section_view') Object.assign(feature.section_view, stored)
  }
  return stringifyYaml(doc)
}

const at = (position: number): SectionLine => ({ type: 'at', orientation: 'vertical', position })

function section(): SectionViewDef | undefined {
  const feature = page.session!.doc().features.find(row => row.kind === 'section_view')
  return feature?.kind === 'section_view' ? feature.section_view : undefined
}

function mouse(type: string, init: MouseEventInit): MouseEvent {
  return new MouseEvent(type, { bubbles: true, ...init })
}

async function mount(line?: SectionLine, stored?: Partial<SectionViewDef>) {
  page.content = drawingYaml(line, stored)
  const { container } = render(
    <ToastProvider>
      <MemoryRouter>
        <DrawingEditor uuid="dwg" workspaceId="ws" projector={projector} />
      </MemoryRouter>
    </ToastProvider>,
  )
  await waitFor(() => {
    expect(container.querySelector('.drawing-visible [data-group-id="view:v1"] [data-pick^="e:"]')).not.toBeNull()
    if (line) expect(container.querySelector('.drawing-visible [data-pick="cl:v3"]')).not.toBeNull()
  })
  const svg = screen.getByRole('application')
  Object.defineProperty(svg, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }),
  })
  const send = (type: string, sheet: [number, number], target: Element = svg, mods: MouseEventInit = {}) => {
    const [x, y, w, h] = svg.getAttribute('viewBox')!.trim().split(/\s+/).map(Number) as [number, number, number, number]
    fireEvent(target, mouse(type, {
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: ((sheet[0] - x) / w) * 800,
      clientY: ((297 - sheet[1] - y) / h) * 600,
      ...mods,
    }))
  }
  const click = (sheet: [number, number], target?: Element, mods?: MouseEventInit) => {
    send('pointerdown', sheet, target, mods)
    send('pointerup', sheet, target, mods)
  }
  const cutLine = () => container.querySelector('.drawing-visible [data-pick="cl:v3"]')!
  return { container, send, click, cutLine }
}

/** The sheet point the line's drag starts from. */
const onLine = () => page.session!.handle.pickInfo('cl:v3')!.at!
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

describe('the Section View tool on the page', () => {
  it('starts with s, places with two clicks and opens the card as one undo step', async () => {
    const { click, send, container } = await mount()
    fireEvent.keyDown(window, { key: 's' })
    await screen.findByText('Click where to cut')
    click([VIEW_AT[0] + 3, VIEW_AT[1]], undefined, { altKey: true })
    await screen.findByText('Click to place the section')
    send('pointermove', [VIEW_AT[0] + 90, VIEW_AT[1]])
    expect(container.querySelector('.drawing-section-frame')).not.toBeNull()
    expect(section()).toBeUndefined()

    click([VIEW_AT[0] + 90, VIEW_AT[1]])
    expect(section()).toMatchObject({ parent: '@v1', from: 'left', line: { type: 'at', orientation: 'vertical' } })
    await waitFor(() => expect(card()).toHaveTextContent('Direction'))
    expect(container.querySelector('.drawing-section-frame')).toBeNull()
    expect(container.querySelector('.drawing-section-line')).toBeNull()

    fireEvent.click(undoable())
    await waitFor(() => expect(section()).toBeUndefined())
    expect(undoable()).toBeDisabled()
  })

  it('goes back one step on each Escape', async () => {
    const { click } = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Section View' }))
    await screen.findByText('Click where to cut')
    click(VIEW_AT)
    await screen.findByText('Click to place the section')
    fireEvent.keyDown(window, { key: 'Escape' })
    await screen.findByText('Click where to cut')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Click where to cut')).toBeNull())
    expect(section()).toBeUndefined()
  })

  it('ends when another tool starts', async () => {
    await mount()
    fireEvent.keyDown(window, { key: 's' })
    await screen.findByText('Click where to cut')
    fireEvent.keyDown(window, { key: 'n' })
    await waitFor(() => expect(screen.queryByText('Click where to cut')).toBeNull())
  })
})

describe('the cut line', () => {
  it('selects its section on a click and opens the card on a double-click', async () => {
    const { click, cutLine } = await mount(at(5))
    click(onLine(), cutLine())
    await waitFor(() => expect(rowOf('Section view 1')).toHaveClass('selected'))
    expect(card()).toBeNull()
    fireEvent.doubleClick(cutLine())
    await waitFor(() => expect(card()).toHaveTextContent('Direction'))
  })

  it('moves with the pointer and cuts again on release, as one undo step', async () => {
    const { send, container, cutLine } = await mount(at(5))
    const [x, y] = onLine()
    const jobsBefore = jobs.length
    const version = page.session!.version()
    send('pointerdown', [x, y], cutLine())
    send('pointermove', [x + 9, y], undefined, { altKey: true })
    send('pointermove', [x + 6, y], undefined, { altKey: true })
    expect(container.querySelector('.drawing-section-line.dragged')).not.toBeNull()
    expect(page.session!.version()).toBe(version)
    expect(jobs).toHaveLength(jobsBefore)

    send('pointerup', [x + 6, y], undefined, { altKey: true })
    expect(section()?.line).toEqual({ type: 'at', orientation: 'vertical', position: expect.closeTo(11, 5) })
    expect(container.querySelector('.drawing-section-line')).toBeNull()
    await waitFor(() => expect(jobs).toHaveLength(jobsBefore + 1))

    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(section()?.line).toEqual(at(5)))
    expect(undoable()).toBeDisabled()
  })

  it('snaps to the hole and lets go of it again', async () => {
    const { send, cutLine } = await mount(at(5))
    const { query, center } = hole()
    const holeX = page.session!.handle.viewOrigin('v1')![0] + center[0]
    const [x, y] = onLine()
    send('pointerdown', [x, y], cutLine())
    send('pointermove', [holeX + 6, y])
    send('pointermove', [holeX + 0.2, y])
    expect(document.querySelector('.drawing-section-overlay .drawing-anchor-dot')).not.toBeNull()
    send('pointerup', [holeX + 0.2, y])
    expect(section()?.line).toMatchObject({ type: 'through', anchor: { ref: query } })

    await waitFor(() => expect(onLine()[0]).toBeCloseTo(holeX, 4))
    send('pointerdown', [holeX, y], cutLine())
    send('pointermove', [holeX + 6, y], undefined, { altKey: true })
    send('pointerup', [holeX + 6, y], undefined, { altKey: true })
    expect(section()?.line.type).toBe('at')
  })

  it('stores nothing when Escape ends the drag', async () => {
    const { send, container, cutLine } = await mount(at(5))
    const [x, y] = onLine()
    send('pointerdown', [x, y], cutLine())
    send('pointermove', [x + 9, y])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.drawing-section-line')).toBeNull()
    send('pointerup', [x + 9, y])
    expect(section()?.line).toEqual(at(5))
    expect(undoable()).toBeDisabled()
  })

  it('lights together with its section', async () => {
    const { send, cutLine } = await mount(at(5))
    send('pointermove', onLine(), cutLine(), { buttons: 0 })
    await waitFor(() => expect(styleText()).toMatch(/view:v3"\][^{]*\{[^}]*var\(--hover-ink\)/))
    expect(styleText()).toMatch(/\[data-pick="cl:v3"\][^{]*\{[^}]*var\(--hover-ink\)/)
  })

  it('turns red with a reason when its target is gone, and can be dragged to a new place', async () => {
    const { query } = hole()
    lost = new Set([query])
    const { send, cutLine } = await mount(
      { type: 'through', orientation: 'vertical', anchor: { ref: query, role: 'center' } },
      { last: 5 },
    )
    expect(await screen.findByTitle(/Section line lost its target\. Drag the line to a new place\./)).toBeInTheDocument()
    expect(styleText()).toMatch(/\[data-pick="cl:v3"\][^{]*\{[^}]*#ff6b61/)
    expect(styleText()).toMatch(/\[data-pick="sl:v3:start"\][^{]*\{[^}]*#ff6b61/)
    expect(styleText()).toMatch(/\[data-pick="sl:v3:end"\][^{]*\{[^}]*#ff6b61/)
    // The section is cut where the line last ran, never drawn uncut.
    expect(jobs.flatMap(job => job.frames).filter(frame => frame.section === undefined)).toHaveLength(1)

    const [x, y] = onLine()
    send('pointerdown', [x, y], cutLine())
    send('pointermove', [x + 9, y], undefined, { altKey: true })
    send('pointerup', [x + 9, y], undefined, { altKey: true })
    expect(section()?.line.type).toBe('at')
    await waitFor(() => expect(onLine()[0]).toBeCloseTo(x + 9, 5))
    await waitFor(() => expect(screen.queryByTitle(/lost its target/)).toBeNull())
    expect(styleText()).not.toContain('#ff6b61')
  })
})

describe('the ends of the cut line', () => {
  const grips = () => page.session!.handle.sectionGrips('v3')!
  const circles = () => document.querySelectorAll('.drawing-section-overlay .drawing-grab-outline')
  const dots = () => document.querySelectorAll('.drawing-section-overlay .drawing-anchor-dot')
  const centre = (element: Element) => {
    const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(name => Number(element.getAttribute(name)))
    return [x + width / 2, 297 - (y + height / 2)]
  }

  async function selected(stored?: Partial<SectionViewDef>) {
    const mounted = await mount(at(5), stored)
    mounted.click(onLine(), mounted.cutLine())
    await waitFor(() => expect(circles()).toHaveLength(2))
    return mounted
  }

  it('shows only while the section is selected and no tool owns the clicks', async () => {
    const { click } = await selected()
    expect(dots()).toHaveLength(0)
    fireEvent.keyDown(window, { key: 'n' })
    await waitFor(() => expect(circles()).toHaveLength(0))
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(circles()).toHaveLength(2))
    click([20, 20])
    await waitFor(() => expect(circles()).toHaveLength(0))
  })

  it('draws the two ends as hollow grab circles in the pick colour', async () => {
    await selected()
    const ends = grips()
    const shown = [...circles()]
    for (const [index, circle] of shown.entries()) {
      expect(circle.getAttribute('fill')).toBe('none')
      expect(circle.getAttribute('stroke')).toBe('var(--pick)')
      expect(circle.getAttribute('stroke-width')).toBe('1')
      expect(circle.getAttribute('pointer-events')).toBe('none')
      const [x, y] = centre(circle)
      expect(x).toBeCloseTo(ends[index]![0], 9)
      expect(y).toBeCloseTo(ends[index]![1], 9)
    }
  })

  it('stops the section where an end is dragged to, cut again on release as one undo step', async () => {
    const { send, container } = await selected()
    const [x, y] = grips()[1]
    const jobsBefore = jobs.length
    const version = page.session!.version()
    send('pointerdown', [x, y])
    send('pointermove', [x, y - 5], undefined, { altKey: true })
    send('pointermove', [x, y - 9], undefined, { altKey: true })
    expect(container.querySelector('.drawing-section-line.dragged')).not.toBeNull()
    expect(page.session!.version()).toBe(version)
    expect(jobs).toHaveLength(jobsBefore)
    send('pointerup', [x, y - 9], undefined, { altKey: true })
    // At 1:1 a model unit is a millimetre of the sheet.
    const origin = page.session!.handle.viewOrigin('v1')!
    expect(section()?.ends).toEqual({ end: expect.closeTo(y - 9 - origin[1], 5) })
    expect(grips()[1][1]).toBeCloseTo(y - 9, 5)
    await waitFor(() => expect(jobs.length).toBeGreaterThan(jobsBefore))
    const frame = jobs.slice(jobsBefore).flatMap(job => job.frames).find(row => row.section?.ends !== undefined)
    expect(frame?.section?.ends).toMatchObject({ axis: 1, end: expect.closeTo(y - 9 - origin[1], 5) })

    fireEvent.click(undoable())
    await waitFor(() => expect(section()?.ends).toBeUndefined())
    expect(undoable()).toBeDisabled()
  })

  it('shows only the dragged end with the snap dot beside it', async () => {
    const { send } = await selected()
    const { center } = hole()
    const origin = page.session!.handle.viewOrigin('v1')!
    const holeAt: [number, number] = [origin[0] + center[0], origin[1] + center[1]]
    const [x, y] = grips()[1]
    send('pointerdown', [x, y])
    send('pointermove', [x, holeAt[1] + 4])
    send('pointermove', [x, holeAt[1] + 0.2])
    expect(circles()).toHaveLength(1)
    expect(dots()).toHaveLength(1)
    const [gripX, gripY] = centre(circles()[0]!)
    expect(gripX).toBeCloseTo(x, 5)
    expect(gripY).toBeCloseTo(holeAt[1], 5)
    const dot = dots()[0]!
    const dotAt: [number, number] = [Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy'))]
    expect(Math.hypot(dotAt[0] - gripX, dotAt[1] - gripY)).toBeGreaterThan(1)
    send('pointerup', [x, holeAt[1] + 0.2])
    expect(section()?.ends?.end).toBeCloseTo(center[1], 5)
  })

  it('takes the end from the release point and not the last move', async () => {
    const { send } = await selected()
    const { center } = hole()
    const holeY = page.session!.handle.viewOrigin('v1')![1] + center[1]
    const [x, y] = grips()[1]
    send('pointerdown', [x, y])
    send('pointermove', [x, holeY + 5])
    send('pointerup', [x, holeY + 0.2])
    expect(section()?.ends?.end).toBeCloseTo(center[1], 5)
  })

  it('takes the Alt key from the release and not the last move', async () => {
    const { send } = await selected()
    const { center } = hole()
    const holeY = page.session!.handle.viewOrigin('v1')![1] + center[1]
    const [x, y] = grips()[1]
    send('pointerdown', [x, y])
    send('pointermove', [x, holeY + 0.2])
    expect(circles()).toHaveLength(1)
    expect(dots()).toHaveLength(1)
    send('pointerup', [x, holeY + 0.2], undefined, { altKey: true })
    expect(section()?.ends?.end).toBeCloseTo(center[1] + 0.2, 5)
  })

  it('is complete again past the edge of the view, and on a double-click', async () => {
    const { send } = await selected({ ends: { start: 2, end: 8 } })
    const [low, high] = grips()
    send('pointerdown', low)
    send('pointermove', [low[0], low[1] - 200], undefined, { altKey: true })
    send('pointerup', [low[0], low[1] - 200], undefined, { altKey: true })
    expect(section()?.ends).toEqual({ end: 8 })

    await waitFor(() => expect(undoable()).not.toBeDisabled())
    send('dblclick', high)
    expect(section()?.ends).toBeUndefined()
    expect(card()).toBeNull()
    // A side that is complete leaves the double click to the line.
    await waitFor(() => expect(circles()).toHaveLength(2))
    send('dblclick', grips()[1], document.querySelector('.drawing-visible [data-pick="cl:v3"]')!)
    await waitFor(() => expect(card()).toHaveTextContent('Direction'))
  })

  it('clears an end dragged past the far edge', async () => {
    const { send } = await selected({ ends: { start: 2, end: 8 } })
    const [low] = grips()
    send('pointerdown', low)
    send('pointermove', [low[0], low[1] + 200], undefined, { altKey: true })
    send('pointerup', [low[0], low[1] + 200], undefined, { altKey: true })
    expect(section()?.ends).toEqual({ end: 8 })
  })

  it('stores no crossing ends and says why, and nothing on Escape', async () => {
    const { send } = await selected({ ends: { start: 2, end: 8 } })
    const [low, high] = grips()
    send('pointerdown', low)
    send('pointermove', [low[0], high[1] + 1], undefined, { altKey: true })
    expect(document.querySelector('.drawing-section-overlay.refused')).not.toBeNull()
    expect(circles()).toHaveLength(1)
    expect(circles()[0]!.getAttribute('stroke')).toBe('var(--error-text)')
    expect(dots()).toHaveLength(0)
    send('pointerup', [low[0], high[1] + 1], undefined, { altKey: true })
    expect(await screen.findByText('The two ends of the section line cross.')).toBeInTheDocument()
    expect(section()?.ends).toEqual({ start: 2, end: 8 })

    send('pointerdown', low)
    send('pointermove', [low[0], low[1] + 5], undefined, { altKey: true })
    fireEvent.keyDown(window, { key: 'Escape' })
    send('pointerup', [low[0], low[1] + 5], undefined, { altKey: true })
    expect(section()?.ends).toEqual({ start: 2, end: 8 })
    expect(undoable()).toBeDisabled()
  })
})

describe('the labels and title of a section', () => {
  it('drags a cut-line label alone and leaves the line and ends alone', async () => {
    const { container, send } = await mount(at(5))
    const label = (which: 'start' | 'end') => page.session!.handle.pickInfo(`sl:v3:${which}`)!.at!
    const pick = container.querySelector('.drawing-visible [data-pick="sl:v3:start"]')!
    const start = label('start')
    const to: [number, number] = [start[0] + 12, start[1] - 8]
    send('pointerdown', start, pick)
    send('pointermove', to)
    send('pointerup', to)
    expect(section()?.line).toEqual(at(5))
    expect(section()?.ends).toBeUndefined()
    expect(section()?.line_labels?.start).toBeDefined()
    expect(label('start')[0]).toBeCloseTo(to[0], 5)
    expect(label('start')[1]).toBeCloseTo(to[1], 5)
    await waitFor(() => expect(undoable()).not.toBeDisabled())
    fireEvent.click(undoable())
    await waitFor(() => expect(section()?.line_labels).toBeUndefined())
    expect(undoable()).toBeDisabled()
  })

  it('drags its title alone, and selection colours it with the section', async () => {
    const { container, send, click, cutLine } = await mount(at(5))
    const title = container.querySelector('.drawing-visible [data-pick="vl:v3"]')!
    const before = page.session!.handle.pickInfo('vl:v3')!.at!
    const to: [number, number] = [before[0] + 10, before[1] - 25]
    send('pointerdown', before, title)
    send('pointermove', to)
    send('pointerup', to)
    expect(section()?.label_offset).toBeDefined()
    expect(page.session!.handle.pickInfo('vl:v3')!.at![0]).toBeCloseTo(to[0], 5)
    expect(page.session!.handle.pickInfo('vl:v3')!.at![1]).toBeCloseTo(to[1], 5)

    click(onLine(), cutLine())
    await waitFor(() => expect(rowOf('Section view 1')).toHaveClass('selected'))
    expect(styleText()).toMatch(/\[data-group="annotations:v3"\][^{]*\{[^}]*var\(--pick\)/)
    expect(container.querySelector('.drawing-visible [data-pick="vl:v3"]')).not.toBeNull()
  })
})

describe('the parts a section leaves whole', () => {
  it('adds the part under a click while the field is armed, and Escape only disarms it', async () => {
    const { click, container, cutLine } = await mount(at(5), { uncut: ['gone'] })
    fireEvent.doubleClick(cutLine())
    await waitFor(() => expect(card()).toHaveTextContent('Not cut'))
    expect(card()).toHaveTextContent('Missing part')
    expect(card()).toHaveTextContent('A listed part is no longer in the source.')

    fireEvent.click(within(card()!).getByText('Missing part'))
    await screen.findByText('Click an edge of a part in the section or its parent')
    // Empty paper names no part, so nothing is added.
    click([20, 20])
    expect(section()?.uncut).toEqual(['gone'])
    const edge = container.querySelector('.drawing-visible [data-group-id="view:v1"] [data-pick^="e:"]')!
    click([100, 100], edge)
    expect(section()?.uncut).toHaveLength(2)
    expect(section()?.uncut?.[0]).toBe('gone')

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Click an edge of a part in the section or its parent')).toBeNull())
    expect(card()).not.toBeNull()
    expect(section()?.uncut).toHaveLength(2)
  })
})
