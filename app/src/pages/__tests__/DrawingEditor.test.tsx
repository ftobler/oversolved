// @vitest-environment jsdom
//
// The drawing page as a thin shell over the engine: the tree, one canvas pick
// path, one edit-card transaction, and the delete cascade. The projection is a
// real DVP fixture served by a fake projector, so no OCC Worker is involved.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Profiler } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm, type DrawingAnchorResult } from '@/drawing/engine'
import { newDrawingSession } from '@/drawing/session'
import { drawingYamlToJson, saveDrawingYaml } from '@/drawing/persist'
import type { DimensionDef, DrawingDoc } from '@/types/generated/drawing'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { bumpWorkspaceStoreRevision } from '@/workspace/storeEvents'
import type { ProjectionJob, ProjectionProjector } from '@/drawing/projectionHost'
import type { WorkspaceSession } from '@/workspace/session'
import { sha256Hex } from '@/kernel/sha256'
import { decodeDvp, encodeDvp } from '@/kernel/drawing/dvpCodec'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { ToastProvider } from '@/contexts/ToastContext'
import { backendBundle } from '@/adapters/backend'
import { CommandRegistry } from '@/utils/core/commandSpec'
import { downloadBlob } from '@/utils/core/downloadBlob'
import { fitViewBox } from '@/components/drawing/viewBox'
import { iconMaskSrc } from '@/components/shared/iconMask'
import drawingDimensionIcon from '@/assets/icons/drawing-dimension.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'

vi.mock('@/utils/core/downloadBlob', () => ({ downloadBlob: vi.fn() }))

const anchorStub = vi.hoisted(() => ({
  reply: null as ((pick: string, sheetX: number, sheetY: number) => DrawingAnchorResult | null) | null,
  calls: 0,
  // The last session the page opened, so a test can count its edit
  // transactions.
  opened: null as import('@/drawing/session').DrawingSession | null,
}))

vi.mock('@/drawing/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/drawing/session')>()
  return {
    ...actual,
    openDrawingSession: (...args: Parameters<typeof actual.openDrawingSession>) => {
      const opened = actual.openDrawingSession(...args)
      if (opened.ok) anchorStub.opened = opened.session
      if (opened.ok && anchorStub.reply !== null) {
        const reply = anchorStub.reply
        opened.session.handle.anchorAt = (pick, sheetX, sheetY) => {
          anchorStub.calls += 1
          return reply(pick, sheetX, sheetY)
        }
      }
      return opened
    },
  }
})

const backend = vi.hoisted(() => ({
  content: '',
  name: 'Sheet',
  save: vi.fn(async (_id: string, _payload: { content: string }) => {}),
  clone: vi.fn(async () => ({ uuid: 'clone' })),
}))

const anchorSolver = vi.hoisted(() => ({
  solveAssemblyViaWorker: vi.fn(async () => ({
    id: 0,
    kind: 'solveAssembly' as const,
    ok: true as const,
    payload: { transforms: {}, bodies: {}, localAnchors: {} },
  })),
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

// The assembly arm of the host solves through the anchor Worker; a fake empty
// solve keeps the editor test in-process.
vi.mock('@/kernel/worker/anchorSolverClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/kernel/worker/anchorSolverClient')>()
  return { ...actual, solveAssemblyViaWorker: anchorSolver.solveAssemblyViaWorker }
})

import DrawingEditor from '@/pages/DrawingEditor'

const docWasm = loadDocWasmNode()
// The test runner's cwd is the frontend package; the fixture lives beside the
// Rust crate at the repo root.
const fixture = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp'))
const topFixture = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-top.dvp'))

// Opt-in projection warning for the status panel tests; most cases project
// cleanly.
let approximateProjections = false

function fixtureProjector(bytes: Uint8Array): ProjectionProjector {
  return async (job: ProjectionJob) => ({
    projections: job.frames.map(() => new Uint8Array(bytes)),
    resolutions: job.anchors.map(anchor => ({
      ...(anchor.instance !== undefined && { instance: anchor.instance }),
      query: anchor.query,
      status: 'resolved' as const,
      minted: anchor.query,
    })),
    notes: approximateProjections
      ? job.frames.map((_, frame) => ({
        frame,
        code: 'hidden-approximated' as const,
        message: `view ${frame}: exact hidden-line removal failed`,
      }))
      : [],
  })
}

const projector = fixtureProjector(fixture)
const topProjector = fixtureProjector(topFixture)

const PART_TEXT = 'kind: part\nfeatures: []\n'
const ASSEMBLY_TEXT = JSON.stringify({ version: 7, kind: 'assembly', features: [] })
let defaultValue = ''

function drawingYaml(withViews: boolean, source = 'part-1', sourceKind: 'part' | 'assembly' = 'part'): string {
  if (!withViews) return defaultValue
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: source, kind: sourceKind },
    orientation: { named: 'front' }, at: [160, 180],
  })
  session.execute({
    type: 'add_projected_view', id: 'v2', parent: '@v1', from: 'above', offset: 80,
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithOldCut(): string {
  const doc = parseYaml(drawingYaml(true)) as { features: unknown[] }
  doc.features.push({
    kind: 'local_cut', id: 'c1',
    local_cut: {
      view: '@v1',
      boundary: { points: [[0, 0], [10, 0], [10, 10]] },
      depth: { type: 'at', depth: 2 },
      last: 2,
    },
  })
  return stringifyYaml(doc)
}

function drawingYamlWithTwoSheets(withViews = true): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_sheet', id: 's2', size: 'A4', orientation: 'portrait', scale: [1, 1],
  })
  if (withViews) {
    session.execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [120, 120],
    })
    session.execute({
      type: 'add_base_view', id: 'v2', sheet: '@s2',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [100, 100],
    })
  }
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function visibleGroupIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.drawing-visible [data-group-id]')]
    .map(group => group.getAttribute('data-group-id') ?? '')
}

function fixtureEdge(index: number): string {
  return decodeDvp(fixture).edges[index]!.query
}

function drawingYamlWithDimension(aRef?: string, bRef?: string, secondView = false): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  if (secondView) {
    session.execute({
      type: 'add_base_view', id: 'v2', sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [340, 180],
    })
  }
  session.execute({
    type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
    a: { ref: aRef ?? fixtureEdge(5), role: 'mid' },
    b: { ref: bRef ?? fixtureEdge(8), role: 'mid' },
    text_at: [20, -20],
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

/** A 40 mm dimension whose edges are gone, as a save left it. */
function drawingYamlWithLostDimension(): string {
  const doc = parseYaml(drawingYamlWithDimension('missing-query', fixtureEdge(8))) as DrawingDoc
  for (const feature of doc.features) {
    if (feature.kind !== 'dimension') continue
    feature.dimension.last = {
      quantity: 40,
      measurement: { two_points: { a: [0, 15], b: [40, 15], direction: [1, 0], extensions: [[0, 1], [0, 1]] } },
    }
  }
  return stringifyYaml(doc)
}

function drawingYamlWithViewAndNote(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  session.execute({
    type: 'add_note', id: 'n1', attach: { view: '@v1' }, at: [-40, -30], text: 'DEBURR ALL EDGES',
    leader: { at: [0, 0] },
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithParentChildAndSheetNote(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 150],
  })
  session.execute({
    type: 'add_projected_view', id: 'v2', parent: '@v1', from: 'above', offset: 50,
  })
  session.execute({
    type: 'add_note', id: 'n1', attach: { sheet: '@s1' },
    at: [60, 30], text: 'NOTE',
    leader: { at: [0, 0] },
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

interface FramedProjection {
  bytes: Uint8Array
  queries: string[]
  querySet: Set<string>
}

// Give one fixture its own body id and query namespace, so a projection of
// the wrong frame is visible in the rendered picks and its anchors only
// resolve against its own DVP.
function framedFixture(bytes: Uint8Array, id: string): FramedProjection {
  const decoded = decodeDvp(bytes)
  const rename = (query: string): string => query.replaceAll('body_ex1', id)
  const renamed = {
    ...decoded,
    bodies: decoded.bodies.map(row => ({ ...row, id })),
    edges: decoded.edges.map(row => ({ ...row, query: rename(row.query) })),
    vertices: decoded.vertices.map(row => ({ ...row, query: rename(row.query) })),
    faces: decoded.faces.map(row => ({ ...row, query: rename(row.query) })),
  }
  const queries = renamed.edges.map(row => row.query)
  return { bytes: encodeDvp(renamed), queries, querySet: new Set(queries) }
}

function twoFrameProjector(front: FramedProjection, top: FramedProjection): ProjectionProjector {
  return async (job: ProjectionJob) => {
    const projections = job.frames.map((frame) => {
      if (frame.dir[2] === -1) return new Uint8Array(front.bytes)
      if (frame.dir[1] === -1) return new Uint8Array(top.bytes)
      throw new Error(`unexpected frame ${JSON.stringify(frame)}`)
    })
    return {
      projections,
      resolutions: job.anchors.map((anchor) => {
        const known = front.querySet.has(anchor.query) || top.querySet.has(anchor.query)
        return {
          ...(anchor.instance !== undefined && { instance: anchor.instance }),
          query: anchor.query,
          status: known ? 'resolved' as const : 'unresolved' as const,
          ...(known ? { minted: anchor.query } : {}),
        }
      }),
      notes: [],
    }
  }
}

function drawingYamlWithTwoFrames(front: FramedProjection, top: FramedProjection): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 150],
  })
  session.execute({
    type: 'add_base_view', id: 'v2', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'top' }, at: [300, 150],
  })
  session.execute({
    type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_y',
    a: { ref: front.queries[1]!, role: 'mid' },
    b: { ref: front.queries[9]!, role: 'mid' },
    text_at: [0, -20],
  })
  session.execute({
    type: 'add_dimension', id: 'd2', view: '@v2', kind: 'linear', along: 'view_y',
    a: { ref: top.queries[1]!, role: 'mid' },
    b: { ref: top.queries[2]!, role: 'mid' },
    text_at: [0, -20],
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithThreeViews(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  for (const [id, x] of [['v1', 100], ['v2', 160], ['v3', 230]] as const) {
    session.execute({
      type: 'add_base_view', id, sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [x, 150],
    })
  }
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithTwoViewsAndNote(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 150],
  })
  session.execute({
    type: 'add_base_view', id: 'v2', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [240, 150],
  })
  session.execute({
    type: 'add_note', id: 'n1', attach: { sheet: '@s1' },
    at: [60, 30], text: 'NOTE',
    leader: { at: [0, 0] },
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithChainAndDetail(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 150],
  })
  session.execute({
    type: 'add_projected_view', id: 'v2', parent: '@v1', from: 'above', offset: 50,
  })
  // A projected view only projects from a base view, so the grandchild is a
  // section cut through the projected child.
  session.execute({
    type: 'add_section_view', id: 'v3', parent: '@v2',
    line: { type: 'at', orientation: 'vertical', position: 0 }, from: 'right', offset: 50,
  })
  session.execute({
    type: 'add_detail_view', id: 'd1', parent: '@v1',
    center: [0, 0], radius: 40, scale: [2, 1], sheet: '@s1', at: [300, 150],
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithSheetFamily(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_sheet', id: 's2', size: 'A4', orientation: 'portrait', scale: [1, 1],
  })
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 150],
  })
  session.execute({
    type: 'add_note', id: 'n1', attach: { view: '@v1' },
    at: [10, 10], text: 'VIEW NOTE',
    leader: { at: [0, 0] },
  })
  session.execute({
    type: 'add_note', id: 'n2', attach: { sheet: '@s1' },
    at: [20, 20], text: 'SHEET NOTE',
    leader: { at: [0, 0] },
  })
  session.execute({
    type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
    a: { ref: fixtureEdge(5), role: 'mid' },
    b: { ref: fixtureEdge(8), role: 'mid' },
    text_at: [20, -20],
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithLeaderNoteAndSecondView(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  for (const [id, x] of [['v1', 120], ['v2', 300]] as const) {
    session.execute({
      type: 'add_base_view', id, sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [x, 180],
    })
  }
  session.execute({
    type: 'add_note', id: 'n1', attach: { view: '@v1' },
    at: [20, 20], text: 'NOTE', leader: { at: [0, 0] },
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithLeaderNote(anchorRef: string): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  session.execute({
    type: 'add_note', id: 'n1', attach: { view: '@v1' },
    at: [20, 20], text: 'NOTE',
    leader: { anchor: { ref: anchorRef, role: 'whole' }, at: [0, 0] },
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

function drawingYamlWithCentreMark(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  session.execute({
    type: 'add_projected_view', id: 'v2', parent: '@v1', from: 'above', offset: 80,
  })
  session.execute({
    type: 'add_centre_mark', id: 'm1', view: '@v1',
    anchor: { ref: fixtureEdge(12), role: 'center' },
  })
  const text = saveDrawingYaml(session.handle)
  session.dispose()
  return text
}

interface SessionExtra {
  id: string
  name: string
  docKind: 'part' | 'assembly'
  text: string
}

let sessionEntries: Array<{
  id: string
  path: string
  kind: 'document'
  name: string
  docKind: 'part' | 'assembly'
  rev: number
  updatedAt: number
  contentHash: string
}> = []
let sessionTexts = new Map<string, string>()

function installSession(partId = 'part-1', extras: SessionExtra[] = []): void {
  sessionEntries = [
    {
      id: partId, path: 'documents/Bracket.yaml', kind: 'document' as const,
      name: 'Bracket', docKind: 'part', rev: 1, updatedAt: 0,
      contentHash: sha256Hex(PART_TEXT),
    },
    ...extras.map(extra => ({
      id: extra.id, path: `documents/${extra.name}.yaml`, kind: 'document' as const,
      name: extra.name, docKind: extra.docKind, rev: 1, updatedAt: 0,
      contentHash: sha256Hex(extra.text),
    })),
  ]
  sessionTexts = new Map([[partId, PART_TEXT], ...extras.map(extra => [extra.id, extra.text] as const)])
  const session = {
    workspace: 'ws',
    listEntries: vi.fn(async () => sessionEntries.map(entry => ({ ...entry }))),
    savedRevs: vi.fn(async () => new Map()),
    readEntry: vi.fn(async (id: string) => {
      const entry = sessionEntries.find(row => row.id === id)
      if (!entry) throw new Error(`no entry ${id}`)
      return { ...entry, text: sessionTexts.get(id) ?? PART_TEXT }
    }),
    writeEntry: vi.fn(async () => {}),
    resolveFile: vi.fn(async () => undefined),
    referencesOf: vi.fn(async () => []),
    referenceEdges: vi.fn(async () => ({})),
  }
  useWorkspaceSessionStore.setState({ session: session as unknown as WorkspaceSession })
}

function renderEditor(onRender?: (phase: string) => void, project: ProjectionProjector = projector): ReturnType<typeof render> {
  const editor = <DrawingEditor uuid="dwg" workspaceId="ws" projector={project} />
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/workspaces/ws/entries/dwg']}>
        <Routes>
          <Route
            path="/workspaces/:workspaceId/entries/:entryId"
            element={onRender
              ? <Profiler id="editor" onRender={(_id, phase) => { onRender(phase) }}>{editor}</Profiler>
              : editor}
          />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  )
}

function canvasRect(svg: Element): void {
  Object.defineProperty(svg, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }),
  })
}

function viewBoxOf(svg: Element): { x: number; y: number; w: number; h: number } {
  const parts = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
  return { x: parts[0]!, y: parts[1]!, w: parts[2]!, h: parts[3]! }
}

function clientForSheet(svg: Element, x: number, y: number, paperHeight = 297): [number, number] {
  const vb = viewBoxOf(svg)
  return [
    ((x - vb.x) / vb.w) * 800,
    ((paperHeight - y - vb.y) / vb.h) * 600,
  ]
}

async function waitForEdges(container: HTMLElement): Promise<SVGElement> {
  await waitFor(() => {
    expect(container.querySelectorAll('.drawing-visible [data-pick^="e:"]').length).toBeGreaterThan(0)
  })
  return container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
}

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

function mouse(type: string, init: MouseEventInit): MouseEvent {
  // jsdom has no PointerEvent; a MouseEvent carries the coordinates the canvas
  // maps from, and React dispatches it by type.
  return new MouseEvent(type, { bubbles: true, ...init })
}

function clickEdge(edge: Element, clientX = 100, clientY = 100, mods: MouseEventInit = {}): void {
  fireEvent(edge, mouse('pointerdown', { button: 0, clientX, clientY, buttons: 1, ...mods }))
  fireEvent(edge, mouse('pointerup', { clientX, clientY, ...mods }))
}

// A gesture state change rewrites the group innerHTML, so edges are looked up
// fresh before each click rather than kept across a render.
function visibleEdges(container: HTMLElement, viewId?: string): SVGElement[] {
  const group = viewId === undefined ? '' : `[data-group-id="view:${viewId}"] `
  return [...container.querySelectorAll<SVGElement>(`.drawing-visible ${group}[data-pick^="e:"]`)]
}

/** The injected rule that lights one hovered line. */
function hoverStroke(pick: string): string {
  return `.drawing-visible [data-pick="${pick}"][stroke]:not([stroke="none"]) { stroke: var(--hover-ink) !important; }`
}

function rowFor(label: string): HTMLElement {
  const span = [...document.querySelectorAll('.drawing-tree-panel .feature-name')]
    .find(node => node.textContent === label)
  if (!span) throw new Error(`drawing row not found: ${label}`)
  return span.closest('li') as HTMLElement
}

function dimensionPick(container: HTMLElement): SVGElement | null {
  return container.querySelector<SVGElement>('.drawing-visible [data-pick^="d:"]')
}

// A double-click as the browser delivers it: both presses pick, then the
// dblclick opens the card.
function doubleClickPick(pickOf: () => Element | null): void {
  for (let press = 0; press < 2; press++) {
    const pick = pickOf()
    if (pick === null) throw new Error('the pick is not drawn')
    clickEdge(pick)
  }
  fireEvent.doubleClick(pickOf()!)
}

function editPanel(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.drawing-edit-panel')
}

// One Escape press as the keyboard dispatcher sees it, returning how many
// times the cancel_edit command ran for that one keystroke.
function pressEscapeOnce(): number {
  const spy = vi.spyOn(CommandRegistry.prototype, 'execute')
  try {
    fireEvent.keyDown(window, { key: 'Escape' })
    return spy.mock.calls.filter(([id]) => id === 'cancel_edit').length
  } finally {
    spy.mockRestore()
  }
}

function distinctPickCount(container: HTMLElement, prefix: 'd:' | 'n:' | 'm:'): number {
  return new Set(
    [...container.querySelectorAll(`.drawing-visible [data-pick^="${prefix}"]`)]
      .map(element => element.getAttribute('data-pick')),
  ).size
}

beforeAll(() => {
  installDrawingWasm(docWasm)
  const opened = newDrawingSession({ seed: 1 })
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
  vi.mocked(downloadBlob).mockClear()
  backend.content = defaultValue
  backend.name = 'Sheet'
  approximateProjections = false
  anchorStub.reply = null
  anchorStub.calls = 0
  anchorStub.opened = null
})

describe('drawing editor page', () => {
  it('renders the themed paper rect without a literal fill attribute', async () => {
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')

    const paper = container.querySelector('.drawing-paper')
    expect(paper).not.toBeNull()
    expect(paper?.getAttribute('fill')).toBeNull()
    await waitFor(() => expect(container.querySelector('.drawing-visible [data-pick]')).not.toBeNull())
    expect(container.querySelector('.drawing-visible [data-pick]')?.getAttribute('stroke')).toBe('currentColor')
  })

  it('places a leader note from an edge click and a second click, and opens its card', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'n' })
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    clickEdge(edge, 100, 100)
    expect(screen.getByText('Click to place the note')).toBeInTheDocument()
    fireEvent(svg, mouse('pointermove', { clientX: 200, clientY: 180 }))
    await waitFor(() => expect(container.querySelector('.drawing-visible [data-pick^="n:"]')).not.toBeNull())
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 220, clientY: 190 }))

    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect((within(panel).getByRole('textbox') as HTMLTextAreaElement).value).toBe('NOTE')
    // The leader and its underline carry the note's pick.
    await waitFor(() => {
      const group = container.querySelector('.drawing-visible [data-group-id="annotations:v1"]')
      expect(group?.querySelectorAll('line[data-pick^="n:"]')).toHaveLength(2)
    })
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()
  })

  it('still exports an SVG with black ink and a white page', async () => {
    renderEditor()
    await screen.findByText('Sheet 1')

    fireEvent.click(screen.getByLabelText('Export'))
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Download' }, { timeout: 5000 }))
    })
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1))

    const [blob] = vi.mocked(downloadBlob).mock.calls[0] as [Blob, string]
    const svg = await readBlobText(blob)
    expect(svg).toContain('<rect x="0" y="0" width="420" height="297" fill="#ffffff"/>')
    expect(svg).toContain('stroke="#000000"')
    expect(svg).not.toContain('currentColor')
  })

  it('shows only the blank page while the drawing loads, then mounts the editor', async () => {
    let resolveLoad!: (value: Awaited<ReturnType<typeof backendBundle.documents.load>>) => void
    vi.mocked(backendBundle.documents.load).mockReturnValueOnce(
      new Promise<Awaited<ReturnType<typeof backendBundle.documents.load>>>(resolve => { resolveLoad = resolve }),
    )
    const { container } = renderEditor()
    const viewer = container.querySelector('.document-viewer')
    expect(viewer).toBeTruthy()
    expect(viewer).toBeEmptyDOMElement()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText('Loading drawing...')).toBeNull()

    await act(async () => {
      resolveLoad({ kind: 'document', content: backend.content, name: backend.name })
    })
    await screen.findByText('Sheet 1')
  })

  it('shows a refused drawing as the shell plus one document failure dialog', async () => {
    backend.content = 'not: a drawing\n'
    backend.name = 'Broken Sheet'
    renderEditor()

    expect(await screen.findByText('Could not open "Broken Sheet"')).toBeInTheDocument()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    const raw = screen.getByLabelText('Raw document text') as HTMLTextAreaElement
    expect(raw.value).toBe('not: a drawing\n')
    expect(screen.getByRole('button', { name: 'Back to documents' })).toBeInTheDocument()
    // The header and trail are the shell the failure dialog leaves standing;
    // with no session there is no tool row.
    expect(screen.getByLabelText('Undo')).toBeInTheDocument()
    expect(screen.getByLabelText('Save')).toBeInTheDocument()
    expect(screen.getByLabelText('Clone document')).toBeInTheDocument()
    expect(screen.queryByLabelText('Base View')).toBeNull()
    expect(document.querySelector('.editor-toolbar')).toBeNull()
    expect(screen.getByTitle('Workspaces')).toBeInTheDocument()
  })

  it('proceeds past an unreadable feature and opens the drawing without it', async () => {
    backend.content = drawingYamlWithOldCut()
    backend.name = 'Old Sheet'
    renderEditor()

    expect(await screen.findByText('Could not open "Old Sheet"')).toBeInTheDocument()
    expect(screen.getByText('Proceeding skips 1 unreadable feature: local cut 1.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Proceed' }))
    await screen.findByText('Base view 1')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(anchorStub.opened?.doc().features.map(feature => feature.id)).toEqual(['s1', 'v1', 'v2'])
  })

  it('disposes the pending lenient session when the page goes away before Proceed', async () => {
    backend.content = drawingYamlWithOldCut()
    backend.name = 'Old Sheet'
    const { unmount } = renderEditor()

    expect(await screen.findByText('Could not open "Old Sheet"')).toBeInTheDocument()
    const pending = anchorStub.opened
    expect(pending).not.toBeNull()
    const dispose = vi.spyOn(pending!, 'dispose')
    unmount()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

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

    expect((await screen.findAllByText('Bracket 1')).length).toBeGreaterThan(0)
    const edge = await waitForEdges(container)
    const pick = edge.getAttribute('data-pick')!
    const groupBefore = container.querySelector('.drawing-visible [data-group-id^="view:"]')
    const viewId = groupBefore!.getAttribute('data-group-id')!.slice('view:'.length)
    fireEvent.pointerMove(edge)
    const style = container.querySelector('svg style')
    // Hover lights the one edge under the pointer; its view is outlined
    // instead of lit, and stays what a click selects.
    expect(style?.textContent).toContain(hoverStroke(pick))
    expect(style?.textContent?.match(/stroke: var\(--hover-ink\)/g)).toHaveLength(1)
    // Hover is one injected style; the Rust group's DOM node did not move.
    expect(container.querySelector(`.drawing-visible [data-group-id="view:${viewId}"]`)).toBe(groupBefore)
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
    const hidden = within(panel).getByRole('switch', { name: 'Hidden lines' })
    expect(hidden).not.toBeChecked()
    fireEvent.click(hidden)
    expect(hidden).toBeChecked()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).toBeNull())
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())

    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const reopened = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(within(reopened).getByRole('switch', { name: 'Hidden lines' })).not.toBeChecked()
  })

  it('draws a new view without hidden lines until its switch is on, and undo takes them away', async () => {
    backend.content = drawingYaml(true)
    const { container, unmount } = renderEditor(undefined, topProjector)
    await screen.findByText('Base view 1')
    await waitFor(() => expect(container.querySelector('[data-group="view:v1"] [data-pick^="e:"]')).not.toBeNull())
    const dashed = () => container.querySelectorAll('[data-group="view:v1"] [stroke-dasharray]').length
    expect(dashed()).toBe(0)

    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const hidden = within(panel).getByRole('switch', { name: 'Hidden lines' })
    expect(hidden).not.toBeChecked()
    fireEvent.click(hidden)
    expect(hidden).toBeChecked()
    await waitFor(() => expect(dashed()).toBeGreaterThan(0))

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(dashed()).toBe(0))
    // The undo refresh may still be writing its cache entries when the last
    // assertion passes; unmount and let it land in this test's database
    // rather than the next case's fresh one.
    unmount()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  })

  it('keeps each frame geometry and anchors on its own view through a switch and a delete', async () => {
    const front = framedFixture(fixture, 'body_front')
    const top = framedFixture(topFixture, 'body_top')
    backend.content = drawingYamlWithTwoFrames(front, top)
    const { container } = renderEditor(undefined, twoFrameProjector(front, top))
    await screen.findByText('Base view 1')
    const groupEdges = (id: string) => [...container.querySelectorAll<SVGElement>(
      `.drawing-visible [data-group="view:${id}"] [data-pick^="e:"]`,
    )]
    const edgePicks = (id: string) => groupEdges(id).map(edge => edge.getAttribute('data-pick') ?? '')
    const dimensionText = (view: string) =>
      container.querySelector(`.drawing-visible [data-group="dimensions:${view}"] text`)?.textContent ?? ''
    await waitFor(() => {
      expect(groupEdges('v1').length).toBeGreaterThan(0)
      expect(groupEdges('v2').length).toBeGreaterThan(0)
    })
    const assertOwnFrames = () => {
      expect(edgePicks('v1').length).toBeGreaterThan(0)
      expect(edgePicks('v1').every(pick => pick.includes('body_front'))).toBe(true)
      expect(edgePicks('v2').length).toBeGreaterThan(0)
      expect(edgePicks('v2').every(pick => pick.includes('body_top'))).toBe(true)
      expect(dimensionText('v1')).toBe('30')
      expect(dimensionText('v2')).toBe('10')
      const rows = anchorStub.opened!.handle.dimensions()
      expect(rows.find(row => row.id === 'd1')).toMatchObject({ status: 'ok', value: 30 })
      expect(rows.find(row => row.id === 'd2')).toMatchObject({ status: 'ok', value: 10 })
    }
    await waitFor(() => {
      expect(dimensionText('v1')).toBe('30')
      expect(dimensionText('v2')).toBe('10')
    })
    assertOwnFrames()

    // Switching one view's hidden lines reprojects it without borrowing the
    // other frame's bytes or resolution table.
    fireEvent.doubleClick(screen.getByText('Base view 2'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(within(panel).getByRole('switch', { name: 'Hidden lines' }))
    await waitFor(() => expect(
      container.querySelectorAll('[data-group="view:v2"] [stroke-dasharray]').length,
    ).toBeGreaterThan(0))
    await waitFor(assertOwnFrames, { timeout: 5000 })
    fireEvent.click(within(panel).getByTitle('OK'))
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).toBeNull())

    // Deleting the top view leaves the front view's geometry and anchors.
    fireEvent.click(screen.getByLabelText('Base view 2 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    const deleteTop = (await screen.findByText('Delete with dependents')).closest('.dialog-component') as HTMLElement
    fireEvent.click(within(deleteTop).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(container.querySelector('[data-group="view:v2"]')).toBeNull())
    expect(edgePicks('v1').every(pick => pick.includes('body_front'))).toBe(true)
    expect(dimensionText('v1')).toBe('30')
    expect(anchorStub.opened!.handle.dimensions().find(row => row.id === 'd1'))
      .toMatchObject({ status: 'ok', value: 30 })

    // Undo restores the second view with its own frame, then deleting the
    // first view leaves the second's geometry and anchors untouched too.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(container.querySelector('[data-group="view:v2"]')).not.toBeNull())
    fireEvent.click(screen.getByLabelText('Base view 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    const deleteFront = (await screen.findByText('Delete with dependents')).closest('.dialog-component') as HTMLElement
    fireEvent.click(within(deleteFront).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(container.querySelector('[data-group="view:v1"]')).toBeNull())
    expect(edgePicks('v2').length).toBeGreaterThan(0)
    expect(edgePicks('v2').every(pick => pick.includes('body_top'))).toBe(true)
    expect(dimensionText('v2')).toBe('10')
    expect(anchorStub.opened!.handle.dimensions().find(row => row.id === 'd2'))
      .toMatchObject({ status: 'ok', value: 10 })
  })

  it('runs the p, n, t and c shortcuts: a projected ghost, the Note, Text and Centre mark tools', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByText('Base view 1'))
    const svg = screen.getByRole('application')
    canvasRect(svg)

    fireEvent.keyDown(window, { key: 'p' })
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(false))

    fireEvent.keyDown(window, { key: 'c' })
    expect(screen.getByText('Click a circle for a centre mark, or a cylinder edge for a centre line.')).toBeInTheDocument()
    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => {
      expect(screen.queryByText('Click a circle for a centre mark, or a cylinder edge for a centre line.')).toBeNull()
    })

    fireEvent.keyDown(window, { key: 'n' })
    expect(screen.getByText('Click where the note points')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 't' })
    expect(screen.queryByText('Click where the note points')).toBeNull()
    expect(screen.getByText('Click to place the text')).toBeInTheDocument()
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 400, clientY: 300 }))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect((within(panel).getByRole('textbox') as HTMLTextAreaElement).value).toBe('TEXT')
    expect(rowFor('Text 1')).toBeInTheDocument()
    expect(screen.queryByText('Click to place the text')).toBeNull()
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

  it('shows the moved view in the same act as the drag move', async () => {
    backend.content = drawingYaml(true)
    const commits: string[] = []
    let root: HTMLElement | null = null
    const rendered = renderEditor(phase => {
      if (phase !== 'update' || root === null) return
      commits.push(root.querySelector('.drawing-visible [data-group="view:v1"]')?.innerHTML ?? '')
    })
    root = rendered.container
    const { container } = rendered
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    const viewGroup = () => container.querySelector('.drawing-visible [data-group="view:v1"]')!
    const before = viewGroup().innerHTML
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    commits.length = 0
    act(() => {
      svg.dispatchEvent(mouse('pointermove', { clientX: 140, clientY: 100, buttons: 1 }))
    })
    expect(commits.length).toBeGreaterThan(0)
    expect(commits.every(html => html !== before)).toBe(true)
    expect(viewGroup().innerHTML).not.toBe(before)
  })

  it('defers projection host refreshes while a drag preview is open and refreshes once on commit', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    await screen.findByText('Base view 1')
    const workspace = useWorkspaceSessionStore.getState().session as unknown as {
      listEntries: ReturnType<typeof vi.fn>
    }
    await act(async () => { await Promise.resolve() })
    const before = workspace.listEntries.mock.calls.length
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    for (let step = 1; step <= 10; step++) {
      fireEvent(svg, mouse('pointermove', { clientX: 100 + step * 5, clientY: 100, buttons: 1 }))
    }
    expect(workspace.listEntries.mock.calls.length).toBe(before)
    fireEvent(svg, mouse('pointerup', { clientX: 150, clientY: 100 }))
    // One refresh lists twice: once to read the workspace, once to re-check
    // the generation after the cache reads, so two calls is one pass.
    await waitFor(() => expect(workspace.listEntries.mock.calls.length - before).toBe(2))
    expect(workspace.listEntries.mock.calls.length - before).toBe(2)
  })

  it('refreshes the projection host once after a cancelled drag', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    await screen.findByText('Base view 1')
    const workspace = useWorkspaceSessionStore.getState().session as unknown as {
      listEntries: ReturnType<typeof vi.fn>
    }
    await act(async () => { await Promise.resolve() })
    const before = workspace.listEntries.mock.calls.length
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    for (let step = 1; step <= 10; step++) {
      fireEvent(svg, mouse('pointermove', { clientX: 100 + step * 5, clientY: 100, buttons: 1 }))
    }
    expect(workspace.listEntries.mock.calls.length).toBe(before)
    fireEvent(svg, mouse('pointercancel', { clientX: 150, clientY: 100 }))
    // One refresh lists twice: once to read the workspace, once to re-check
    // the generation after the cache reads, so two calls is one pass.
    await waitFor(() => expect(workspace.listEntries.mock.calls.length - before).toBe(2))
    expect(workspace.listEntries.mock.calls.length - before).toBe(2)
  })

  it('refreshes once when a drag commits with the view moved away and back', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    await screen.findByText('Base view 1')
    const workspace = useWorkspaceSessionStore.getState().session as unknown as {
      listEntries: ReturnType<typeof vi.fn>
    }
    await act(async () => { await Promise.resolve() })
    const before = workspace.listEntries.mock.calls.length
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 140, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 100, clientY: 100, buttons: 1 }))
    expect(workspace.listEntries.mock.calls.length).toBe(before)
    fireEvent(svg, mouse('pointerup', { clientX: 100, clientY: 100 }))
    // One refresh lists twice: once to read the workspace, once to re-check
    // the generation after the cache reads, so two calls is one pass.
    await waitFor(() => expect(workspace.listEntries.mock.calls.length - before).toBe(2))
    expect(workspace.listEntries.mock.calls.length - before).toBe(2)
  })

  it('refreshes once when a drag cancelled back at its start moved nothing finally', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    await screen.findByText('Base view 1')
    const workspace = useWorkspaceSessionStore.getState().session as unknown as {
      listEntries: ReturnType<typeof vi.fn>
    }
    await act(async () => { await Promise.resolve() })
    const before = workspace.listEntries.mock.calls.length
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 140, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 100, clientY: 100, buttons: 1 }))
    expect(workspace.listEntries.mock.calls.length).toBe(before)
    fireEvent(svg, mouse('pointercancel', { clientX: 100, clientY: 100 }))
    // One refresh lists twice: once to read the workspace, once to re-check
    // the generation after the cache reads, so two calls is one pass.
    await waitFor(() => expect(workspace.listEntries.mock.calls.length - before).toBe(2))
    expect(workspace.listEntries.mock.calls.length - before).toBe(2)
  })

  it('refreshes once after Escape abandons a drag', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    await screen.findByText('Base view 1')
    const workspace = useWorkspaceSessionStore.getState().session as unknown as {
      listEntries: ReturnType<typeof vi.fn>
    }
    await act(async () => { await Promise.resolve() })
    const before = workspace.listEntries.mock.calls.length
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    for (let step = 1; step <= 10; step++) {
      fireEvent(svg, mouse('pointermove', { clientX: 100 + step * 5, clientY: 100, buttons: 1 }))
    }
    expect(workspace.listEntries.mock.calls.length).toBe(before)
    fireEvent.keyDown(window, { key: 'Escape' })
    // One refresh lists twice: once to read the workspace, once to re-check
    // the generation after the cache reads, so two calls is one pass.
    await waitFor(() => expect(workspace.listEntries.mock.calls.length - before).toBe(2))
    expect(workspace.listEntries.mock.calls.length - before).toBe(2)
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('does not let a following drag swallow the pending post-commit refresh', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    await screen.findByText('Base view 1')
    const workspace = useWorkspaceSessionStore.getState().session as unknown as {
      listEntries: ReturnType<typeof vi.fn>
    }
    await act(async () => { await Promise.resolve() })
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const before = workspace.listEntries.mock.calls.length
    act(() => {
      const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
      fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: 140, clientY: 100, buttons: 1 }))
      fireEvent(svg, mouse('pointerup', { clientX: 140, clientY: 100 }))
      // End the second drag where the first one stopped: the second preview's
      // target is already the live view position, so closing it bumps no
      // version and only the reactive preview state re-runs the refresh.
      const again = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
      fireEvent(again, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: 140, clientY: 100, buttons: 1 }))
    })
    expect(workspace.listEntries.mock.calls.length).toBe(before)
    fireEvent(svg, mouse('pointerup', { clientX: 140, clientY: 100 }))
    // One refresh lists twice: once to read the workspace, once to re-check
    // the generation after the cache reads, so two calls is one pass.
    await waitFor(() => expect(workspace.listEntries.mock.calls.length - before).toBe(2))
    expect(workspace.listEntries.mock.calls.length - before).toBe(2)
  })

  it('never disables Undo during the preview moves of a view drag', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    // Commit one drag first so Undo starts enabled, as it is when the user
    // grabs a view that already has history behind it.
    const firstEdge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(firstEdge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 120, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointerup', { clientX: 120, clientY: 100 }))
    await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())

    const undo = screen.getByLabelText('Undo') as HTMLButtonElement
    const disabledSeen: boolean[] = []
    // Each commit that paints Undo disabled adds the attribute; React removes
    // it again once the registering effect bumps the revision. The observer
    // callback runs after both commits, so replay the transition from oldValue:
    // only the addition names a commit that showed the button disabled.
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.oldValue === null) disabledSeen.push(true)
        else if (record.oldValue === '') disabledSeen.push(false)
      }
    })
    observer.observe(undo, { attributes: true, attributeFilter: ['disabled'], attributeOldValue: true })

    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 140, clientY: 100, buttons: 1 }))
    try {
      for (const clientX of [160, 180, 200, 220, 240]) {
        fireEvent(svg, mouse('pointermove', { clientX, clientY: 100, buttons: 1 }))
        // Let the MutationObserver deliver any commit that flipped the button.
        await act(async () => { await Promise.resolve() })
        expect(undo.disabled).toBe(false)
      }
      expect(disabledSeen).toEqual([])
    } finally {
      observer.disconnect()
      fireEvent(svg, mouse('pointercancel', { clientX: 240, clientY: 100 }))
    }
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

  it('cancels a view drag and releases the canvas when undo runs mid-drag', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const viewGroup = () => container.querySelector('.drawing-visible [data-group="view:v1"]')!
    const beginDrag = (toX: number) => {
      const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
      fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: toX, clientY: 100, buttons: 1 }))
    }
    beginDrag(120)
    fireEvent(svg, mouse('pointerup', { clientX: 120, clientY: 100 }))
    await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
    const afterFirst = viewGroup().innerHTML

    beginDrag(220)
    await waitFor(() => expect(viewGroup().innerHTML).not.toBe(afterFirst))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(viewGroup().innerHTML).toBe(afterFirst))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()

    // The canvas released the drag: a later move while the button is still held
    // previews nothing and the release leaves the one entry in place.
    fireEvent(svg, mouse('pointermove', { clientX: 320, clientY: 100, buttons: 1 }))
    await act(async () => { await Promise.resolve() })
    expect(viewGroup().innerHTML).toBe(afterFirst)
    fireEvent(svg, mouse('pointerup', { clientX: 320, clientY: 100 }))
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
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

  it('changes the sheet orientation through the segmented control and rewinds it on cancel', async () => {
    const { container } = renderEditor()
    fireEvent.doubleClick(await screen.findByText('Sheet 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(within(panel).getByRole('button', { name: 'Landscape' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(panel).getByRole('button', { name: 'Portrait' }))
    expect(within(panel).getByRole('button', { name: 'Portrait' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(panel).getByTitle('Cancel'))

    fireEvent.doubleClick(screen.getByText('Sheet 1'))
    const reopened = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(within(reopened).getByRole('button', { name: 'Landscape' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows an assembly source without a missing mark', async () => {
    installSession('part-1', [{ id: 'asm-1', name: 'Machine', docKind: 'assembly', text: ASSEMBLY_TEXT }])
    backend.content = drawingYaml(true, 'asm-1', 'assembly')
    const { container } = renderEditor()
    const row = (await screen.findByText('Base view 1')).closest('li') as HTMLElement
    await waitForEdges(container)
    await waitFor(() => expect(row.querySelector('.row-badge--error')).toBeNull())
    expect(container.querySelector('svg style')?.textContent ?? '').not.toContain('#ff6b61')
  })

  it('names a new assembly view after the assembly, in the tree and on the sheet', async () => {
    installSession('part-1', [{ id: 'asm-1', name: 'Machine', docKind: 'assembly', text: ASSEMBLY_TEXT }])
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')
    fireEvent.click(screen.getByLabelText('Base View'))
    const tile = await screen.findByText('Machine')
    fireEvent.doubleClick(tile.closest('button')!)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 400, clientY: 300 }))
    await waitFor(() => expect(rowFor('Machine 1')).not.toBeNull())
    expect([...container.querySelectorAll('.drawing-visible text')].map(node => node.textContent))
      .toContain('Machine 1 (1:1)')
  })

  it('marks a view when its source entry is deleted and names the last known source', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    await act(async () => {
      sessionEntries = sessionEntries.filter(entry => entry.id !== 'part-1')
      bumpWorkspaceStoreRevision()
    })
    const row = (await screen.findByText('Base view 1')).closest('li') as HTMLElement
    await waitFor(() => {
      expect(row.querySelector('.row-badge--error')).not.toBeNull()
      expect(row.querySelector('.feature-name')?.getAttribute('title')).toBe("Base view 1: the source 'Bracket' is missing")
    })
    // The whole-drawing list is gone; the mark shows only while its feature is
    // being edited, after the edit card in the right stack.
    expect(container.querySelector('.drawing-status-panel')).toBeNull()
    expect(container.querySelector('.feature-status-panel')).toBeNull()
    const style = container.querySelector('svg style')?.textContent ?? ''
    expect(style).toContain('.drawing-visible [data-group="view:v1"] [data-pick][stroke]:not([stroke="none"]),\n.drawing-visible [data-group="view:v1"] .hatch[stroke]:not([stroke="none"]) { stroke: #ff6b61 !important; }')
    expect(style).toContain('.drawing-visible [data-group="view:v1"] [data-pick][fill="currentColor"],\n.drawing-visible [data-group="view:v1"] .hatch[fill="currentColor"] { fill: #ff6b61 !important; }')

    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const status = await waitFor(() => {
      const found = container.querySelector('.feature-status-panel--error')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(status.textContent).toContain("the source 'Bracket' is missing")
    expect(panel.nextElementSibling).toBe(status)
    expect(row.querySelector('.feature-name')?.getAttribute('title')).toBe("Base view 1: the source 'Bracket' is missing")
    expect(container.querySelector('.drawing-status-panel')).toBeNull()
  })

  it('rebinds a missing source from the Part field', async () => {
    backend.content = drawingYaml(true, 'gone')
    installSession('part-2')
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    // Before editing, the missing source is only in the row tooltip, not a
    // visible panel.
    expect(container.querySelector('.feature-status-panel')).toBeNull()

    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const status = await waitFor(() => {
      const found = container.querySelector('.feature-status-panel--error')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(status.textContent).toContain("the source 'gone' is missing")
    fireEvent.click(within(panel).getByText('Missing part'))
    const tile = await screen.findByText('Bracket')
    fireEvent.doubleClick(tile.closest('button')!)

    await waitFor(() => {
      expect(container.querySelector('.feature-status-panel')).toBeNull()
    })
    await waitForEdges(container)
  })

  it('renames a view named after its old document when its source is replaced', async () => {
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    opened.session.execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' },
      label: 'Bracket', orientation: { named: 'front' }, at: [160, 180],
    })
    backend.content = stringifyYaml(opened.session.doc())
    opened.session.dispose()
    installSession('part-1', [{ id: 'part-2', name: 'Shaft', docKind: 'part', text: PART_TEXT }])
    const { container } = renderEditor()
    const sheetTexts = () =>
      [...container.querySelectorAll('.drawing-visible text')].map(node => node.textContent)
    await waitFor(() => expect(sheetTexts()).toContain('Bracket 1 (1:1)'))

    fireEvent.doubleClick(await screen.findByText('Bracket 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(await within(panel).findByText('Bracket'))
    const tile = await screen.findByText('Shaft')
    fireEvent.doubleClick(tile.closest('button')!)
    await waitFor(() => expect(sheetTexts()).toContain('Shaft 1 (1:1)'))
    expect(rowFor('Shaft 1')).not.toBeNull()
  })

  it('clones through the toolbar seam', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByLabelText('Clone document'))
    await waitFor(() => expect(backend.clone).toHaveBeenCalledWith('dwg'))
  })

  it('rejects a failed clone through the toast, not a banner', async () => {
    backend.content = drawingYaml(true)
    backend.clone.mockRejectedValueOnce(new Error('disk full'))
    renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByLabelText('Clone document'))
    expect(await screen.findByText('disk full')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('disk full')
  })

  it('titles the rename dialog by the picked feature kind', async () => {
    backend.content = drawingYamlWithViewAndNote()
    renderEditor()
    await screen.findByText('Note 1')
    fireEvent.click(screen.getByLabelText('Note 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    expect(await screen.findByRole('heading', { name: 'Rename Note' })).toBeInTheDocument()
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

  it('commits an unrelated open card before deleting another feature', async () => {
    backend.content = drawingYamlWithViewAndNote()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(within(panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:2' }))
    await waitFor(() => expect(within(panel).getByRole('combobox', { name: 'Scale' }).textContent).toContain('1:2'))

    fireEvent.click(screen.getByLabelText('Note 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Note 1')).toBeNull())
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()

    // The scale edit committed first, then the delete, so two undos unwind in
    // that reverse order and keep the view's scale after the first.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await screen.findByText('Note 1')
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const kept = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(within(kept).getByRole('combobox', { name: 'Scale' }).textContent).toContain('1:2')
    fireEvent.click(within(kept).getByTitle('Cancel'))

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const rewound = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(within(rewound).getByRole('combobox', { name: 'Scale' }).textContent).toContain('Sheet scale')
  })

  it('keeps the edited child card open when the parent delete dialog is cancelled', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Projected view 1')
    fireEvent.doubleClick(screen.getByText('Projected view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const hidden = within(panel).getByRole('switch', { name: 'Hidden lines' })
    expect(hidden).not.toBeChecked()
    fireEvent.click(hidden)
    expect(hidden).toBeChecked()

    fireEvent.click(screen.getByLabelText('Base view 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    await screen.findByText('Delete with dependents')
    const dialog = screen.getByText('Delete with dependents').closest('.dialog-component') as HTMLElement
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(rowFor('Base view 1')).toBeTruthy()
    expect(rowFor('Projected view 1')).toBeTruthy()
    const stillOpen = container.querySelector('.drawing-edit-panel') as HTMLElement
    expect(stillOpen).not.toBeNull()
    expect(within(stillOpen).getByRole('switch', { name: 'Hidden lines' })).toBeChecked()
  })

  it('cancels the edited child card and deletes as one entry when the parent dialog confirms', async () => {
    backend.content = drawingYamlWithParentChildAndSheetNote()
    const { container } = renderEditor()
    await screen.findByText('Projected view 1')
    fireEvent.doubleClick(screen.getByText('Projected view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(within(panel).getByRole('switch', { name: 'Hidden lines' }))
    expect(within(panel).getByRole('switch', { name: 'Hidden lines' })).toBeChecked()

    fireEvent.click(screen.getByLabelText('Base view 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    await screen.findByText('Delete with dependents')
    const dialog = screen.getByText('Delete with dependents').closest('.dialog-component') as HTMLElement
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => {
      expect(screen.queryByText('Base view 1')).toBeNull()
      expect(screen.queryByText('Projected view 1')).toBeNull()
    })
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()

    // No stale edit transaction survives the cancelled card: the next card's
    // edit is its own entry, and the delete stays a single entry beneath it.
    fireEvent.doubleClick(screen.getByText('Note 1'))
    const notePanel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const textarea = within(notePanel).getByRole('textbox') as HTMLTextAreaElement
    expect(textarea.value).toBe('NOTE')
    fireEvent.change(textarea, { target: { value: 'CHANGED' } })
    fireEvent.click(within(notePanel).getByTitle('OK'))
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).toBeNull())

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    fireEvent.doubleClick(screen.getByText('Note 1'))
    const reopened = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect((within(reopened).getByRole('textbox') as HTMLTextAreaElement).value).toBe('NOTE')
    fireEvent.click(within(reopened).getByTitle('Cancel'))

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await screen.findByText('Base view 1')
    await screen.findByText('Projected view 1')
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('deletes the edited feature itself and undo restores it without the cancelled edit', async () => {
    backend.content = drawingYamlWithThreeViews()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(container.querySelector('[data-group-id="view:v1"]')).not.toBeNull())
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(within(panel).getByRole('switch', { name: 'Hidden lines' }))
    expect(within(panel).getByRole('switch', { name: 'Hidden lines' })).toBeChecked()

    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(container.querySelector('[data-group-id="view:v1"]')).toBeNull())
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()
    expect(container.querySelectorAll('.drawing-row')).toHaveLength(3)

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(container.querySelector('[data-group-id="view:v1"]')).not.toBeNull())
    await screen.findByText('Base view 1')
    expect(container.querySelectorAll('.drawing-row')).toHaveLength(4)
    expect(screen.getByLabelText('Undo')).toBeDisabled()
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const restored = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(within(restored).getByRole('switch', { name: 'Hidden lines' })).not.toBeChecked()
  })

  it('marks the whole selected view group on the sheet style, not one primitive', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(container.querySelector('[data-group="view:v1"] [data-pick^="e:"]')).not.toBeNull())
    const edge = container.querySelector<SVGElement>('[data-group="view:v1"] [data-pick^="e:"]')!
    const pick = edge.getAttribute('data-pick')!
    clickEdge(edge)

    const style = container.querySelector('svg style')?.textContent ?? ''
    expect(style).toContain('.drawing-visible [data-group="view:v1"] [data-pick][stroke]:not([stroke="none"])')
    expect(style).toContain('stroke: var(--pick) !important;')
    expect(style).not.toContain('stroke-width: 2px')
    expect(style).not.toContain('vector-effect: non-scaling-stroke !important;')
    expect(style).not.toContain(`data-pick="${pick}"`)
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
  })

  it('adds a second view with Ctrl click, hiding the edit card until one is left', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    expect(container.querySelector('.drawing-edit-panel')).not.toBeNull()
    await waitFor(() => expect(container.querySelector('[data-group="view:v2"] [data-pick^="e:"]')).not.toBeNull())

    const secondEdge = () => container.querySelector<SVGElement>('[data-group="view:v2"] [data-pick^="e:"]')!
    clickEdge(secondEdge(), 120, 120, { ctrlKey: true })
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Projected view 1').classList.contains('selected')).toBe(true)
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()

    clickEdge(secondEdge(), 120, 120, { ctrlKey: true })
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Projected view 1').classList.contains('selected')).toBe(false)
    expect(container.querySelector('.drawing-edit-panel')).not.toBeNull()
  })

  it('lasso selects two wholly inside views and skips one crossing the edge', async () => {
    backend.content = drawingYamlWithThreeViews()
    const boxes = {
      v1: { minX: 70, minY: 90, maxX: 110, maxY: 120 },
      v2: { minX: 130, minY: 90, maxX: 170, maxY: 120 },
      v3: { minX: 210, minY: 90, maxX: 250, maxY: 120 },
    }
    const proto = SVGElement.prototype as unknown as { getBBox?: unknown }
    const had = Object.prototype.hasOwnProperty.call(proto, 'getBBox')
    const old = proto.getBBox
    Object.defineProperty(proto, 'getBBox', {
      configurable: true,
      writable: true,
      value(this: SVGElement) {
        const group = this.getAttribute('data-group') ?? ''
        const box = boxes[group.slice('view:'.length) as keyof typeof boxes]
        if (!group.startsWith('view:') || !box) throw new Error('no box')
        return {
          x: box.minX, y: 297 - box.maxY,
          width: box.maxX - box.minX, height: box.maxY - box.minY,
        }
      },
    })
    try {
      const { container } = renderEditor()
      await screen.findByText('Base view 1')
      await waitForEdges(container)
      const svg = screen.getByRole('application')
      canvasRect(svg)
      const vb = viewBoxOf(svg)
      const client = (x: number, y: number): [number, number] => [
        ((x - vb.x) / vb.w) * 800,
        ((297 - y - vb.y) / vb.h) * 600,
      ]
      const [sx, sy] = client(60, 130)
      const [ex, ey] = client(190, 80)
      fireEvent(svg, mouse('pointerdown', { button: 0, clientX: sx, clientY: sy, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: ex, clientY: ey, buttons: 1 }))
      fireEvent(svg, mouse('pointerup', { clientX: ex, clientY: ey }))

      expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
      expect(rowFor('Base view 2').classList.contains('selected')).toBe(true)
      expect(rowFor('Base view 3').classList.contains('selected')).toBe(false)
      const style = container.querySelector('svg style')?.textContent ?? ''
      expect(style).toContain('.drawing-visible [data-group="view:v1"] [data-pick]')
      expect(style).toContain('.drawing-visible [data-group="view:v2"] [data-pick]')
      expect(style).not.toContain('[data-group="view:v3"] [data-pick]')
    } finally {
      if (had) Object.defineProperty(proto, 'getBBox', { configurable: true, writable: true, value: old })
      else delete proto.getBBox
    }
  })

  it('keeps the selection when Escape cancels an in-progress lasso', async () => {
    backend.content = drawingYamlWithThreeViews()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(rowFor('Base view 1'))
    fireEvent.click(rowFor('Base view 2'), { ctrlKey: true })
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Base view 2').classList.contains('selected')).toBe(true)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 50, clientY: 50, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 150, clientY: 120, buttons: 1 }))
    expect(container.querySelector('.drawing-lasso')).not.toBeNull()

    expect(pressEscapeOnce()).toBe(1)
    expect(container.querySelector('.drawing-lasso')).toBeNull()
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Base view 2').classList.contains('selected')).toBe(true)
    fireEvent(svg, mouse('pointerup', { clientX: 150, clientY: 120 }))
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Base view 2').classList.contains('selected')).toBe(true)
  })

  it('deletes two selected views in one undo step', async () => {
    backend.content = drawingYamlWithThreeViews()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(rowFor('Base view 1'))
    fireEvent.click(rowFor('Base view 2'), { ctrlKey: true })
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Base view 2').classList.contains('selected')).toBe(true)
    await waitFor(() => expect(container.querySelector('[data-group-id="view:v1"]')).not.toBeNull())

    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => {
      expect(container.querySelectorAll('.drawing-row')).toHaveLength(2)
      expect(container.querySelector('[data-group-id="view:v1"]')).toBeNull()
      expect(container.querySelector('[data-group-id="view:v2"]')).toBeNull()
    })
    expect(container.querySelector('[data-group-id="view:v3"]')).not.toBeNull()
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(container.querySelectorAll('.drawing-row')).toHaveLength(4))
    expect(container.querySelector('[data-group-id="view:v1"]')).not.toBeNull()
    expect(container.querySelector('[data-group-id="view:v2"]')).not.toBeNull()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('deletes a selected sheet with its selected view and notes in one undo step', async () => {
    backend.content = drawingYamlWithSheetFamily()
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')
    expect(container.querySelectorAll('.drawing-row')).toHaveLength(5)
    fireEvent.click(rowFor('Sheet 1'))
    for (const label of ['Base view 1', 'Note 1', 'Note 2']) {
      fireEvent.click(rowFor(label), { ctrlKey: true })
    }
    for (const label of ['Sheet 1', 'Base view 1', 'Note 1', 'Note 2']) {
      expect(rowFor(label).classList.contains('selected')).toBe(true)
    }

    fireEvent.keyDown(window, { key: 'Delete' })
    await screen.findByText('Delete with dependents')
    const dialog = screen.getByText('Delete with dependents').closest('.dialog-component') as HTMLElement
    expect(dialog.textContent).toMatch(/Delete Sheet 1 with its dependents/)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(container.querySelectorAll('.drawing-row')).toHaveLength(1))
    expect(rowFor('Sheet 1')).toBeTruthy()
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(container.querySelectorAll('.drawing-row')).toHaveLength(5))
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('keeps a dimension error colour over a selected view highlight', async () => {
    backend.content = drawingYamlWithDimension('missing-query', fixtureEdge(8))
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick^="d:"]')).not.toBeNull()
      expect(container.querySelector('svg style')?.textContent ?? '').toContain('#ff6b61')
    })
    fireEvent.click(rowFor('Base view 1'))
    const style = container.querySelector('svg style')?.textContent ?? ''
    const selectionRule = style.indexOf('[data-group="dimensions:v1"] [data-pick]')
    const markRule = style.indexOf('[data-group] [data-pick="d:d1"]')
    expect(selectionRule).toBeGreaterThanOrEqual(0)
    expect(markRule).toBeGreaterThan(selectionRule)
    expect(style).toContain('#ff6b61')
  })

  it('marks a selected view attached notes as related and keeps dimensions off the tree', async () => {
    backend.content = drawingYamlWithViewAndNote()
    renderEditor()
    await screen.findByText('Base view 1')
    expect(screen.queryByText('Dimension 1')).toBeNull()
    expect(rowFor('Note 1').classList.contains('related')).toBe(false)
    fireEvent.click(rowFor('Base view 1'))
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Note 1').classList.contains('related')).toBe(true)
    expect(rowFor('Note 1').classList.contains('selected')).toBe(false)
  })

  it('enables Projected View with any selection once the sheet has a view', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    expect(screen.getByLabelText('Projected View')).not.toBeDisabled()
    fireEvent.click(rowFor('Base view 1'))
    fireEvent.click(rowFor('Projected view 1'), { ctrlKey: true })
    expect(screen.getByLabelText('Projected View')).not.toBeDisabled()
    expect(screen.getByLabelText('Dimension')).not.toBeDisabled()
  })

  it('disables Projected View on a sheet with no view', async () => {
    renderEditor()
    await screen.findByText('Sheet 1')
    expect(screen.getByLabelText('Projected View')).toBeDisabled()
  })

  it('asks for a view, then places from the picked projected view\'s base view', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(visibleEdges(container, 'v2').length).toBeGreaterThan(0))
    const svg = screen.getByRole('application')
    canvasRect(svg)

    fireEvent.click(screen.getByLabelText('Projected View'))
    expect(screen.getByText('Click a view to project from')).toBeInTheDocument()
    expect(svg.classList.contains('placing')).toBe(false)

    // Hover lights the edge under the pointer.
    const edge = visibleEdges(container, 'v2')[0]!
    fireEvent.pointerMove(edge)
    expect(container.querySelector('svg style')?.textContent)
      .toContain(hoverStroke(edge.getAttribute('data-pick')!))

    clickEdge(visibleEdges(container, 'v2')[0]!)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    expect(screen.queryByText('Click a view to project from')).toBeNull()

    const [x, y] = clientForSheet(svg, 280, 180)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: x, clientY: y }))
    await waitFor(() => expect(rowFor('Projected view 2')).toBeTruthy())
    const placed = anchorStub.opened!.doc().features.filter(feature => feature.kind === 'projected_view')
    expect(placed).toHaveLength(2)
    const added = placed.find(feature => feature.id !== 'v2')
    expect(added?.kind === 'projected_view' && added.projected_view.parent).toBe('@v1')
  })

  it('resolves a picked section view and detail view to their root base view', async () => {
    backend.content = drawingYamlWithChainAndDetail()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => {
      expect(visibleEdges(container, 'v3').length).toBeGreaterThan(0)
      expect(container.querySelector('[data-group-id="view:d1"] [data-pick]')).not.toBeNull()
    })
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const session = anchorStub.opened!

    // v1 sits at (120, 150) with its first-angle above view on the sheet below
    // it; the left and upper sheet sides are free, one per pick.
    for (const [pick, sheetAt] of [
      [() => visibleEdges(container, 'v3')[0]!, [40, 150]],
      [() => container.querySelector<SVGElement>('[data-group-id="view:d1"] [data-pick]')!, [120, 230]],
    ] as const) {
      // A pick on the tree selection would skip the pick step; drop it first.
      fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 5, clientY: 5 }))
      fireEvent(svg, mouse('pointerup', { clientX: 5, clientY: 5 }))
      fireEvent.keyDown(window, { key: 'p' })
      expect(screen.getByText('Click a view to project from')).toBeInTheDocument()
      clickEdge(pick())
      await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
      const before = session.doc().features.length
      const [x, y] = clientForSheet(svg, sheetAt[0], sheetAt[1])
      fireEvent(svg, mouse('pointerdown', { button: 0, clientX: x, clientY: y }))
      await waitFor(() => expect(session.doc().features.length).toBe(before + 1))
      const added = session.doc().features.at(-1)
      expect(added?.kind === 'projected_view' && added.projected_view.parent).toBe('@v1')
    }
  })

  it('takes a click on the title of a view, which every other tool sees through', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const seesThrough = () => /\[data-pick\^="vl:"\][^{]*\{[^}]*pointer-events: none/.test(svg.querySelector('style')!.textContent!)
    fireEvent.keyDown(window, { key: 'd' })
    await waitFor(() => expect(seesThrough()).toBe(true))
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'p' })
    await screen.findByText('Click a view to project from')
    expect(seesThrough()).toBe(false)
    clickEdge(container.querySelector<SVGElement>('.drawing-visible [data-pick="vl:v1"]')!)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
  })

  it('keeps the pick armed on empty paper and cancels it with Escape', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.click(screen.getByLabelText('Projected View'))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 5, clientY: 5 }))
    fireEvent(svg, mouse('pointerup', { clientX: 5, clientY: 5 }))
    expect(screen.getByText('Click a view to project from')).toBeInTheDocument()
    expect(svg.classList.contains('placing')).toBe(false)
    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => expect(screen.queryByText('Click a view to project from')).toBeNull())
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('skips the pick with a projected view selected and places from its base view', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.click(rowFor('Projected view 1'))
    fireEvent.keyDown(window, { key: 'p' })
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    expect(screen.queryByText('Click a view to project from')).toBeNull()
    const [x, y] = clientForSheet(svg, 280, 180)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: x, clientY: y }))
    await waitFor(() => expect(rowFor('Projected view 2')).toBeTruthy())
    const added = anchorStub.opened!.doc().features.at(-1)
    expect(added?.kind === 'projected_view' && added.projected_view.parent).toBe('@v1')
  })

  it('places an isometric view exactly at an off-diagonal click', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.click(rowFor('Projected view 1'))
    fireEvent.keyDown(window, { key: 'p' })
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    // v1 sits at (160, 180); the click is up right of it but off the 45 degrees.
    const [x, y] = clientForSheet(svg, 260, 240)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: x, clientY: y }))
    await waitFor(() => expect(rowFor('Projected view 2')).toBeTruthy())
    const added = anchorStub.opened!.doc().features.at(-1)
    const placed = added?.kind === 'projected_view' ? added.projected_view : null
    expect(placed?.from).toBe('above_right')
    expect(placed?.offset).toBeUndefined()
    expect(placed?.shift?.[0]).toBeCloseTo(100, 6)
    expect(placed?.shift?.[1]).toBeCloseTo(60, 6)
  })

  it('refuses a side the base view already has with the existing message', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(visibleEdges(container, 'v1').length).toBeGreaterThan(0))
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.click(screen.getByLabelText('Projected View'))
    clickEdge(visibleEdges(container, 'v1')[0]!)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    // v2 sits on v1's above side; a pointer straight at it asks for that side
    // again.
    const v2 = anchorStub.opened!.doc().features.find(feature => feature.id === 'v2')
    expect(v2?.kind === 'projected_view' && v2.projected_view.from).toBe('above')
    const [x, y] = clientForSheet(svg, 160, 100)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: x, clientY: y }))
    expect(await screen.findByRole('alert')).toHaveTextContent('the above view already exists')
    expect(anchorStub.opened!.doc().features.filter(feature => feature.kind === 'projected_view')).toHaveLength(1)
  })

  it('ignores the second press of a double-click on the picked view', async () => {
    backend.content = drawingYaml(true)
    // jsdom has no layout: each view group measures as a 40 x 30 box around
    // its sheet centre (v1 at (160, 180), v2 on its first-angle above side).
    const centres = { v1: [160, 180], v2: [160, 100] } as const
    const proto = SVGElement.prototype as unknown as { getBBox?: unknown }
    const had = Object.prototype.hasOwnProperty.call(proto, 'getBBox')
    const old = proto.getBBox
    Object.defineProperty(proto, 'getBBox', {
      configurable: true,
      writable: true,
      value(this: SVGElement) {
        const group = this.getAttribute('data-group') ?? ''
        const centre = centres[group.slice('view:'.length) as keyof typeof centres]
        if (!group.startsWith('view:') || !centre) throw new Error('no box')
        return { x: centre[0] - 20, y: 297 - (centre[1] + 15), width: 40, height: 30 }
      },
    })
    try {
      const { container } = renderEditor()
      await screen.findByText('Base view 1')
      await waitFor(() => expect(visibleEdges(container, 'v2').length).toBeGreaterThan(0))
      const svg = screen.getByRole('application')
      canvasRect(svg)
      fireEvent.click(screen.getByLabelText('Projected View'))
      // v2's centre on the sheet: the pick and the repeat press land there.
      const [x, y] = clientForSheet(svg, 160, 100)
      const edge = visibleEdges(container, 'v2')[0]!
      fireEvent(edge, mouse('pointerdown', { button: 0, clientX: x, clientY: y, buttons: 1 }))
      fireEvent(edge, mouse('pointerup', { clientX: x, clientY: y }))
      await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
      fireEvent(svg, mouse('pointerdown', { button: 0, clientX: x, clientY: y }))
      fireEvent(svg, mouse('pointerup', { clientX: x, clientY: y }))
      expect(svg.classList.contains('placing')).toBe(true)
      expect(screen.queryByRole('alert')).toBeNull()
      expect(anchorStub.opened!.doc().features.filter(feature => feature.kind === 'projected_view')).toHaveLength(1)
      // A press outside the picked view and its base view still places.
      const [px, py] = clientForSheet(svg, 280, 180)
      fireEvent(svg, mouse('pointerdown', { button: 0, clientX: px, clientY: py }))
      await waitFor(() => expect(svg.classList.contains('placing')).toBe(false))
      expect(anchorStub.opened!.doc().features.filter(feature => feature.kind === 'projected_view')).toHaveLength(2)
    } finally {
      if (had) Object.defineProperty(proto, 'getBBox', { configurable: true, writable: true, value: old })
      else delete proto.getBBox
    }
  })

  it('lights no note in the pick step', async () => {
    backend.content = drawingYamlWithViewAndNote()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(container.querySelector('.drawing-visible [data-pick^="n:"]')).not.toBeNull())
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const hoverStyle = () => container.querySelector('svg style')?.textContent ?? ''
    fireEvent.pointerMove(container.querySelector('.drawing-visible [data-pick^="n:"]')!)
    expect(hoverStyle()).toContain('var(--hover-ink)')
    fireEvent.keyDown(window, { key: 'p' })
    expect(screen.getByText('Click a view to project from')).toBeInTheDocument()
    expect(hoverStyle()).not.toContain('var(--hover-ink)')
    fireEvent.pointerMove(container.querySelector('.drawing-visible [data-pick^="n:"]')!)
    expect(hoverStyle()).not.toContain('var(--hover-ink)')
    const edge = visibleEdges(container, 'v1')[0]!
    fireEvent.pointerMove(edge)
    expect(hoverStyle()).toContain(hoverStroke(edge.getAttribute('data-pick')!))
  })

  describe('view outlines', () => {
    const proto = SVGElement.prototype as unknown as { getBBox?: unknown }
    const original = Object.getOwnPropertyDescriptor(proto, 'getBBox')
    // Every view group measures 40 x 30 around its first line's start, so a
    // moved view's box moves with its rendered geometry.
    beforeEach(() => {
      Object.defineProperty(proto, 'getBBox', {
        configurable: true,
        writable: true,
        value(this: SVGElement) {
          if (!this.getAttribute('data-group')?.startsWith('view:')) throw new Error('no box')
          const line = this.querySelector('line')!
          return { x: Number(line.getAttribute('x1')), y: 297 - Number(line.getAttribute('y1')), width: 40, height: 30 }
        },
      })
    })
    afterEach(() => {
      if (original) Object.defineProperty(proto, 'getBBox', original)
      else delete proto.getBBox
    })
    const rects = (container: HTMLElement) => [...container.querySelectorAll('.drawing-grab-outline')]
    const views = (container: HTMLElement) => rects(container).map(rect => rect.getAttribute('data-grab'))
    const mount = async () => {
      backend.content = drawingYaml(true)
      const { container } = renderEditor()
      await screen.findByText('Base view 1')
      await waitFor(() => {
        expect(visibleEdges(container, 'v1').length).toBeGreaterThan(0)
        expect(visibleEdges(container, 'v2').length).toBeGreaterThan(0)
      })
      const svg = screen.getByRole('application')
      canvasRect(svg)
      return { container, svg }
    }

    it('outlines a view from its drawing only, as an empty spot inside it lassos', async () => {
      const { container, svg } = await mount()
      const move = (target: Element, at: [number, number]) => {
        const [clientX, clientY] = clientForSheet(svg, ...at)
        fireEvent(target, mouse('pointermove', { clientX, clientY }))
      }
      move(visibleEdges(container, 'v1')[0]!, [160, 180])
      expect(views(container)).toEqual(['v1'])
      move(svg, [160, 180])
      expect(views(container)).toEqual([])
      move(container.querySelector('.drawing-visible [data-pick^="t:"]')!, [160, 180])
      expect(views(container)).toEqual([])
    })

    it.each([
      ['the dimension tool', 'd', null],
      ['the projected-view pick step', 'p', 'Click a view to project from'],
    ])('outlines nothing during %s', async (_name, key, prompt) => {
      const { container } = await mount()
      fireEvent.pointerMove(visibleEdges(container, 'v2')[0]!)
      expect(views(container)).toEqual(['v2'])
      fireEvent.keyDown(window, { key })
      if (prompt !== null) expect(screen.getByText(prompt)).toBeInTheDocument()
      expect(views(container)).toEqual([])
      fireEvent.pointerMove(visibleEdges(container, 'v2')[0]!)
      expect(views(container)).toEqual([])
    })

    it('outlines the dragged view alone while it is dragged, until release or Escape', async () => {
      const { container, svg } = await mount()
      const [x, y] = clientForSheet(svg, 160, 100)
      const press = () => fireEvent(
        visibleEdges(container, 'v2')[0]!,
        mouse('pointerdown', { button: 0, clientX: x, clientY: y, buttons: 1 }),
      )
      const drag = (dy: number) => fireEvent(svg, mouse('pointermove', { clientX: x, clientY: y + dy, buttons: 1 }))
      press()
      drag(20)
      await waitFor(() => expect(views(container)).toEqual(['v2']))
      const yOf = () => Number(rects(container)[0]!.getAttribute('y'))
      const before = yOf()
      drag(60)
      await waitFor(() => expect(yOf()).not.toBe(before))
      fireEvent(svg, mouse('pointerup', { clientX: x, clientY: y + 60 }))
      expect(views(container)).toEqual([])

      press()
      drag(30)
      await waitFor(() => expect(views(container)).toHaveLength(1))
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(views(container)).toEqual([])
    })

    it('outlines each of several dragged views', async () => {
      const { container, svg } = await mount()
      fireEvent.click(screen.getByText('Base view 1'))
      fireEvent.click(container.querySelectorAll('.drawing-row')[2]!, { ctrlKey: true })
      const [x, y] = clientForSheet(svg, 160, 100)
      fireEvent(visibleEdges(container, 'v2')[0]!, mouse('pointerdown', { button: 0, clientX: x, clientY: y, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: x, clientY: y + 20, buttons: 1 }))
      await waitFor(() => expect(views(container)).toEqual(['v1', 'v2']))
      fireEvent.keyDown(window, { key: 'Escape' })
    })
  })

  it('drags two selected views and a selected sheet note by one exact delta and one undo step', async () => {
    backend.content = drawingYamlWithTwoViewsAndNote()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    fireEvent.click(rowFor('Base view 1'))
    fireEvent.click(rowFor('Base view 2'), { ctrlKey: true })
    fireEvent.click(rowFor('Note 1'), { ctrlKey: true })
    for (const label of ['Base view 1', 'Base view 2', 'Note 1']) {
      expect(rowFor(label).classList.contains('selected')).toBe(true)
    }
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const vb = viewBoxOf(svg)
    const dx = 10
    const dxPx = dx * 800 / vb.w
    const edge = container.querySelector<SVGElement>('[data-group-id="view:v1"] [data-pick^="e:"]')!
    const before = {
      v1: container.querySelector('[data-group-id="view:v1"]')!.innerHTML,
      v2: container.querySelector('[data-group-id="view:v2"]')!.innerHTML,
      noteX: Number(/translate\(([-\d.]+)/.exec(container.querySelector('[data-pick="n:n1"]')?.getAttribute('transform') ?? '')?.[1]),
    }
    const firstLineX = (id: string) => Number(
      container.querySelector(`[data-group-id="view:${id}"] line`)!.getAttribute('x1'),
    )
    const v1Before = firstLineX('v1')
    const v2Before = firstLineX('v2')

    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 100 + dxPx, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointerup', { clientX: 100 + dxPx, clientY: 100 }))

    await waitFor(() => expect(firstLineX('v1')).not.toBe(v1Before))
    expect(firstLineX('v1') - v1Before).toBeCloseTo(dx, 6)
    expect(firstLineX('v2') - v2Before).toBeCloseTo(dx, 6)
    const noteXAfter = Number(/translate\(([-\d.]+)/.exec(container.querySelector('[data-pick="n:n1"]')?.getAttribute('transform') ?? '')?.[1])
    expect(noteXAfter - before.noteX).toBeCloseTo(dx, 6)
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
    expect(container.querySelector('[data-group-id="view:v1"]')!.innerHTML).toBe(before.v1)
    expect(container.querySelector('[data-group-id="view:v2"]')!.innerHTML).toBe(before.v2)
  })

  describe('view label drag', () => {
    const labelAt = (container: HTMLElement) => {
      const transform = container.querySelector('[data-pick="vl:v1"]')?.getAttribute('transform') ?? ''
      return (/translate\(([-\d.]+)[ ,]+([-\d.]+)/.exec(transform) ?? []).slice(1).map(Number)
    }
    const viewX = (container: HTMLElement) => Number(
      container.querySelector('[data-group-id="view:v1"] line')!.getAttribute('x1'),
    )

    async function setup() {
      backend.content = drawingYamlWithViewAndNote()
      const { container } = renderEditor()
      await screen.findByText('Base view 1')
      await waitForEdges(container)
      const svg = screen.getByRole('application')
      canvasRect(svg)
      const vb = viewBoxOf(svg)
      const drag = (type: string, mm: number) => {
        const target = type === 'pointerdown' ? container.querySelector('[data-pick="vl:v1"]')! : svg
        fireEvent(target, mouse(type, {
          button: 0, clientX: 300 + mm * (800 / vb.w), clientY: 300, buttons: type === 'pointerup' ? 0 : 1,
        }))
      }
      return { container, drag }
    }

    it('moves the label and not its view as one undo entry, then rides the view', async () => {
      const { container, drag } = await setup()
      const [x0, y0] = labelAt(container)
      const viewX0 = viewX(container)
      drag('pointerdown', 0)
      drag('pointermove', 12)
      drag('pointermove', 10)
      drag('pointerup', 10)
      await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
      expect(labelAt(container)[0]! - x0!).toBeCloseTo(10, 5)
      expect(labelAt(container)[1]).toBeCloseTo(y0!, 5)
      expect(viewX(container)).toBeCloseTo(viewX0, 6)
      expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)

      fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
      await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
      expect(labelAt(container)[0]).toBeCloseTo(x0!, 5)
    })

    it('selects the view on a click and opens its card on a double-click', async () => {
      const { container, drag } = await setup()
      const label = container.querySelector('[data-pick="vl:v1"]')!
      drag('pointerdown', 0)
      fireEvent(label, mouse('pointerup', { clientX: 300, clientY: 300 }))
      await waitFor(() => expect(rowFor('Base view 1').classList.contains('selected')).toBe(true))
      expect(screen.getByLabelText('Undo')).toBeDisabled()
      expect(container.querySelector('.drawing-edit-panel')).toBeNull()
      fireEvent.doubleClick(container.querySelector('[data-pick="vl:v1"]')!)
      await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).not.toBeNull())
    })

    it('records nothing when Escape or a cancelled pointer ends the drag', async () => {
      const { container, drag } = await setup()
      const [x0] = labelAt(container)
      drag('pointerdown', 0)
      drag('pointermove', 10)
      expect(labelAt(container)[0]! - x0!).toBeCloseTo(10, 5)
      expect(pressEscapeOnce()).toBe(1)
      drag('pointerup', 10)
      await waitFor(() => expect(labelAt(container)[0]).toBeCloseTo(x0!, 5))
      expect(screen.getByLabelText('Undo')).toBeDisabled()

      drag('pointerdown', 0)
      drag('pointermove', 10)
      drag('pointercancel', 10)
      await waitFor(() => expect(labelAt(container)[0]).toBeCloseTo(x0!, 5))
      expect(screen.getByLabelText('Undo')).toBeDisabled()
    })
  })

  describe('note drag', () => {
    const noteX = (container: HTMLElement) => Number(
      /translate\(([-\d.]+)/.exec(container.querySelector('[data-pick="n:n1"]')?.getAttribute('transform') ?? '')?.[1],
    )
    const noteY = (container: HTMLElement) => Number(
      /translate\([-\d.]+[ ,]+([-\d.]+)/.exec(container.querySelector('[data-pick="n:n1"]')?.getAttribute('transform') ?? '')?.[1],
    )
    const firstLineX = (container: HTMLElement) => Number(
      container.querySelector('[data-group-id="view:v1"] line')!.getAttribute('x1'),
    )

    async function setup(yaml: string) {
      backend.content = yaml
      const rendered = renderEditor()
      await screen.findByText('Base view 1')
      await waitForEdges(rendered.container)
      const svg = screen.getByRole('application')
      canvasRect(svg)
      const vb = viewBoxOf(svg)
      return { container: rendered.container, svg, pxPerMm: 800 / vb.w, pyPerMm: 600 / vb.h }
    }

    it('moves a sheet note by the exact delta as one undo entry', async () => {
      const { container, svg, pxPerMm, pyPerMm } = await setup(drawingYamlWithTwoViewsAndNote())
      const x0 = noteX(container)
      const y0 = noteY(container)
      const note = container.querySelector<SVGElement>('[data-pick="n:n1"]')!
      fireEvent(note, mouse('pointerdown', { button: 0, clientX: 300, clientY: 300, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: 300 + 10 * pxPerMm, clientY: 300 + 5 * pyPerMm, buttons: 1 }))
      fireEvent(svg, mouse('pointerup', { clientX: 300 + 10 * pxPerMm, clientY: 300 + 5 * pyPerMm }))

      await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
      expect(noteX(container) - x0).toBeCloseTo(10, 6)
      expect(Math.abs(noteY(container) - y0)).toBeCloseTo(5, 6)
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
      await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
      expect(noteX(container)).toBeCloseTo(x0, 6)
      expect(noteY(container)).toBeCloseTo(y0, 6)
    })

    it('moves a view note and leaves its view in place', async () => {
      const { container, svg, pxPerMm } = await setup(drawingYamlWithViewAndNote())
      const x0 = noteX(container)
      const viewX0 = firstLineX(container)
      const note = container.querySelector<SVGElement>('[data-pick="n:n1"]')!
      fireEvent(note, mouse('pointerdown', { button: 0, clientX: 300, clientY: 300, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: 300 + 10 * pxPerMm, clientY: 300, buttons: 1 }))
      fireEvent(svg, mouse('pointerup', { clientX: 300 + 10 * pxPerMm, clientY: 300 }))

      await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
      expect(noteX(container) - x0).toBeCloseTo(10, 6)
      expect(firstLineX(container)).toBeCloseTo(viewX0, 6)
    })

    it('selects without history when the press never travels', async () => {
      const { container } = await setup(drawingYamlWithTwoViewsAndNote())
      const note = container.querySelector<SVGElement>('[data-pick="n:n1"]')!
      fireEvent(note, mouse('pointerdown', { button: 0, clientX: 300, clientY: 300, buttons: 1 }))
      fireEvent(note, mouse('pointerup', { clientX: 300, clientY: 300 }))
      await waitFor(() => expect(rowFor('Note 1').classList.contains('selected')).toBe(true))
      expect(screen.getByLabelText('Undo')).toBeDisabled()
    })

    it('records nothing when Escape or a cancel interrupts the drag', async () => {
      const { container, svg, pxPerMm } = await setup(drawingYamlWithTwoViewsAndNote())
      const x0 = noteX(container)
      const note = () => container.querySelector<SVGElement>('[data-pick="n:n1"]')!
      fireEvent(note(), mouse('pointerdown', { button: 0, clientX: 300, clientY: 300, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: 300 + 10 * pxPerMm, clientY: 300, buttons: 1 }))
      expect(pressEscapeOnce()).toBe(1)
      fireEvent(svg, mouse('pointerup', { clientX: 300 + 10 * pxPerMm, clientY: 300 }))
      expect(screen.getByLabelText('Undo')).toBeDisabled()
      await waitFor(() => expect(noteX(container)).toBeCloseTo(x0, 6))

      fireEvent(note(), mouse('pointerdown', { button: 0, clientX: 300, clientY: 300, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: 300 + 10 * pxPerMm, clientY: 300, buttons: 1 }))
      fireEvent(svg, mouse('pointercancel', { clientX: 300, clientY: 300 }))
      expect(screen.getByLabelText('Undo')).toBeDisabled()
      await waitFor(() => expect(noteX(container)).toBeCloseTo(x0, 6))
    })

    it('cancels a note drag and releases the canvas when undo runs mid-drag', async () => {
      const { container, svg, pxPerMm } = await setup(drawingYamlWithTwoViewsAndNote())
      const x0 = noteX(container)
      const y0 = noteY(container)
      const note = () => container.querySelector<SVGElement>('[data-pick="n:n1"]')!
      const beginDrag = (dxMm: number) => {
        fireEvent(note(), mouse('pointerdown', { button: 0, clientX: 300, clientY: 300, buttons: 1 }))
        fireEvent(svg, mouse('pointermove', { clientX: 300 + dxMm * pxPerMm, clientY: 300, buttons: 1 }))
      }
      beginDrag(10)
      fireEvent(svg, mouse('pointerup', { clientX: 300 + 10 * pxPerMm, clientY: 300 }))
      await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
      const xAfterFirst = noteX(container)
      expect(xAfterFirst - x0).toBeCloseTo(10, 6)

      beginDrag(25)
      await waitFor(() => expect(noteX(container) - xAfterFirst).toBeCloseTo(25, 6))
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
      await waitFor(() => expect(noteX(container)).toBeCloseTo(xAfterFirst, 6))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByLabelText('Undo')).not.toBeDisabled()

      fireEvent(svg, mouse('pointermove', { clientX: 300 + 60 * pxPerMm, clientY: 300, buttons: 1 }))
      await act(async () => { await Promise.resolve() })
      expect(noteX(container)).toBeCloseTo(xAfterFirst, 6)
      fireEvent(svg, mouse('pointerup', { clientX: 300 + 60 * pxPerMm, clientY: 300 }))
      expect(screen.getByLabelText('Undo')).not.toBeDisabled()

      fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
      await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
      expect(noteX(container)).toBeCloseTo(x0, 6)
      expect(noteY(container)).toBeCloseTo(y0, 6)
    })
  })

  describe('note tip drag', () => {
    const noteOf = () => {
      const feature = anchorStub.opened!.doc().features.find(candidate => candidate.id === 'n1')
      if (feature?.kind !== 'note') throw new Error('the note is gone')
      return feature.note
    }
    const tipOf = () => anchorStub.opened!.handle.grabShapes('n1')!.points[0]!.at

    // The element under the pointer, which a real browser finds by hit test.
    function overElement(target: Element): void {
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })
    }
    afterEach(() => { Reflect.deleteProperty(document, 'elementFromPoint') })

    async function setup(yaml: string) {
      backend.content = yaml
      const { container } = renderEditor()
      await screen.findByText('Base view 1')
      await waitForEdges(container)
      const svg = screen.getByRole('application')
      canvasRect(svg)
      const edge = visibleEdges(container, 'v1')[0]!
      const ends = ['x1', 'y1', 'x2', 'y2'].map(name => Number(edge.getAttribute(name)))
      const middle: [number, number] = [(ends[0]! + ends[2]!) / 2, (ends[1]! + ends[3]!) / 2]
      const point = (type: string, at: [number, number], init: MouseEventInit = {}) => {
        const [clientX, clientY] = clientForSheet(svg, at[0], at[1])
        fireEvent(svg, mouse(type, { clientX, clientY, buttons: 1, ...init }))
      }
      // The selected note offers its tip even with nothing drawn there, which
      // is how a lost one is repaired.
      fireEvent.click(rowFor('Note 1'))
      const press = () => point('pointerdown', tipOf(), { button: 0 })
      return { container, svg, edge, ends, middle, press, point }
    }

    it('drops a lost tip on an edge of its view in one undo entry', async () => {
      const { container, edge, middle, press, point } = await setup(drawingYamlWithLeaderNote('missing-query'))
      await waitFor(() => expect(container.querySelector('.row-badge--error')).not.toBeNull())
      const before = noteOf()
      overElement(edge)
      press()
      point('pointermove', middle)
      const style = container.querySelector('svg style')?.textContent ?? ''
      expect(style).toContain(hoverStroke(edge.getAttribute('data-pick')!))
      expect(style).toContain('.drawing-hit [data-pick="n:n1"][data-pick]')
      point('pointerup', middle)

      await waitFor(() => expect(container.querySelector('.row-badge--error')).toBeNull())
      expect(noteOf().leader.anchor?.ref).not.toBe('missing-query')
      expect(noteOf().at).toEqual(before.at)
      expect(container.querySelectorAll('.drawing-visible line[data-pick="n:n1"]')).toHaveLength(2)
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
      await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
      expect(noteOf()).toEqual(before)
    })

    it('drops a tip near the end of an edge where it was let go, not on the end', async () => {
      const { container, edge, ends, press, point } = await setup(drawingYamlWithLeaderNote('missing-query'))
      const [x1, y1, x2, y2] = ends as [number, number, number, number]
      const length = Math.hypot(x2 - x1, y2 - y1)
      const drop: [number, number] = [x1 + (x2 - x1) / length, y1 + (y2 - y1) / length]
      overElement(edge)
      press()
      // The tip starts on the edge's end, too near the drop to count as travel.
      point('pointermove', [30, 270])
      point('pointermove', drop)
      const dot = container.querySelector('.drawing-anchor-dot')
      expect(Number(dot?.getAttribute('cx'))).toBeCloseTo(drop[0], 6)
      expect(Number(dot?.getAttribute('cy'))).toBeCloseTo(drop[1], 6)
      point('pointerup', drop)

      expect(noteOf().leader.anchor?.role).toBe('whole')
      await waitFor(() => expect(tipOf()[0]).toBeCloseTo(drop[0], 3))
      expect(tipOf()[1]).toBeCloseTo(drop[1], 3)
    })

    it('leaves the tip free on empty paper, and over an edge while Alt is held', async () => {
      const { edge, middle, press, point, svg } = await setup(drawingYamlWithLeaderNote('missing-query'))
      overElement(edge)
      press()
      point('pointermove', middle, { altKey: true })
      point('pointerup', middle, { altKey: true })
      expect(noteOf().leader.anchor).toBeUndefined()
      const origin = anchorStub.opened!.handle.viewOrigin('v1')!
      expect(noteOf().leader.at[0]).toBeCloseTo(middle[0] - origin[0], 6)
      expect(noteOf().leader.at[1]).toBeCloseTo(middle[1] - origin[1], 6)

      overElement(svg)
      press()
      point('pointermove', [30, 270])
      point('pointerup', [30, 270])
      expect(noteOf().leader.anchor).toBeUndefined()
      expect(noteOf().leader.at[0]).toBeCloseTo(30 - origin[0], 6)
    })

    it('moves a sheet note into the view its tip lands in without moving its text', async () => {
      const { edge, middle, press, point } = await setup(drawingYamlWithTwoViewsAndNote())
      const before = noteOf()
      expect(before.attach).toEqual({ sheet: '@s1' })
      overElement(edge)
      press()
      point('pointermove', middle)
      point('pointerup', middle)
      const after = noteOf()
      const origin = anchorStub.opened!.handle.viewOrigin('v1')!
      expect(after.attach).toEqual({ view: '@v1' })
      expect(after.leader.anchor).toBeDefined()
      expect(after.at[0] + origin[0]).toBeCloseTo(before.at[0], 6)
      expect(after.at[1] + origin[1]).toBeCloseTo(before.at[1], 6)
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
      await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
      expect(noteOf()).toEqual(before)
    })

    it('stays free over an element of another view', async () => {
      const { container, press, point, middle } = await setup(drawingYamlWithLeaderNoteAndSecondView())
      overElement(visibleEdges(container, 'v2')[0]!)
      press()
      point('pointermove', middle)
      point('pointerup', middle)
      expect(noteOf().attach).toEqual({ view: '@v1' })
      expect(noteOf().leader.anchor).toBeUndefined()
    })

    it('records nothing when Escape ends the drag over an edge', async () => {
      const { edge, middle, press, point } = await setup(drawingYamlWithTwoViewsAndNote())
      const before = noteOf()
      overElement(edge)
      press()
      point('pointermove', middle)
      expect(pressEscapeOnce()).toBe(1)
      point('pointerup', middle)
      expect(noteOf()).toEqual(before)
      expect(screen.getByLabelText('Undo')).toBeDisabled()
    })
  })

  describe('dimension side drag', () => {
    const dimensionOf = () => {
      const feature = anchorStub.opened!.doc().features.find(candidate => candidate.id === 'd1')
      if (feature?.kind !== 'dimension') throw new Error('the dimension is gone')
      return feature.dimension
    }
    const measured = () => anchorStub.opened!.handle.dimensions()[0]!.value
    // A dimension has no row; its selection marks its view's row related.
    const selected = () => rowFor('Base view 1').classList.contains('related')
    const outlines = (container: HTMLElement) =>
      [...container.querySelectorAll('.drawing-grab-outline')].map(rect => rect.getAttribute('data-grab'))
    afterEach(() => { Reflect.deleteProperty(document, 'elementFromPoint') })

    async function setup() {
      backend.content = drawingYamlWithDimension()
      const { container } = renderEditor()
      await screen.findByText('Base view 1')
      await waitFor(() => expect(measured()).toBeGreaterThan(0))
      const svg = screen.getByRole('application')
      canvasRect(svg)
      // The middle of a level edge halves the width the dimension measures.
      // The dimension value can resolve before the canvas paints the edges,
      // so poll for the edge instead of reading it once and crashing on an
      // unpainted view.
      let level: SVGElement | undefined
      await waitFor(() => {
        level = visibleEdges(container, 'v1').find(edge => {
          if (edge.tagName !== 'line') return false
          const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2']
            .map(name => Number(edge.getAttribute(name)))
          return Math.abs(y1! - y2!) < 1e-6 && Math.abs(x1! - x2!) > 30
        })
        expect(level).toBeDefined()
      })
      const [x1, y1, x2] = ['x1', 'y1', 'x2'].map(name => Number(level!.getAttribute(name)))
      const middle: [number, number] = [(x1! + x2!) / 2, y1!]
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => level })
      const point = (type: string, at: [number, number], target: Element = svg) => {
        const [clientX, clientY] = clientForSheet(svg, at[0], at[1])
        fireEvent(target, mouse(type, { button: 0, clientX, clientY, buttons: 1 }))
      }
      const side = anchorStub.opened!.handle.grabShapes('d1')!.points[1]!
      return { container, middle, point, side }
    }

    it('re-picks the side in one undo step and stays the dimension it was', async () => {
      const { container, middle, point, side } = await setup()
      const before = dimensionOf()
      const width = measured()!
      point('pointermove', side.at, dimensionPick(container)!)
      expect(outlines(container)).toEqual(['d1:1'])
      point('pointerdown', side.at, dimensionPick(container)!)
      point('pointermove', middle)
      expect(outlines(container)).toEqual(['d1:1'])
      expect(measured()).toBeCloseTo(width / 2, 6)
      expect(container.querySelector('.drawing-anchor-dot')).not.toBeNull()
      point('pointerup', middle)

      // The drag selected the dimension, which now shows all its marks.
      expect(outlines(container)).toEqual(['d1', 'd1:0', 'd1:1'])
      expect(measured()).toBeCloseTo(width / 2, 6)
      expect(dimensionOf()).toMatchObject({ kind: before.kind, along: before.along, text_at: before.text_at })
      expect(selected()).toBe(true)
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
      await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
      expect(measured()).toBeCloseTo(width, 6)
    })

    it('exports the same files with and without the outline on screen', async () => {
      const { container, point, side } = await setup()
      const { handle } = anchorStub.opened!
      const files = () => [handle.exportSvg('s1'), handle.exportPdf(), handle.exportDxf('s1')]
      const plain = files()
      expect(plain.every(file => file.length > 0)).toBe(true)
      point('pointermove', side.at, dimensionPick(container)!)
      expect(outlines(container)).toEqual(['d1:1'])
      expect(files()).toEqual(plain)
      expect(plain[0]).not.toContain('drawing-grab-outline')
    })

    it('springs back without a trace when Escape ends it', async () => {
      const { container, middle, point, side } = await setup()
      const before = dimensionOf()
      point('pointerdown', side.at, dimensionPick(container)!)
      point('pointermove', middle)
      expect(pressEscapeOnce()).toBe(1)
      expect(outlines(container)).toEqual(['d1', 'd1:0', 'd1:1'])
      point('pointerup', middle)
      expect(dimensionOf()).toEqual(before)
      expect(screen.getByLabelText('Undo')).toBeDisabled()
    })

    it('selects the dimension on a press without travel', async () => {
      const { container, point, side } = await setup()
      expect(selected()).toBe(false)
      point('pointerdown', side.at, dimensionPick(container)!)
      point('pointerup', side.at, dimensionPick(container)!)
      expect(selected()).toBe(true)
      expect(screen.getByLabelText('Undo')).toBeDisabled()
    })
  })

  it('drags a selected grandchild once with its selected ancestor across an unselected parent', async () => {
    backend.content = drawingYamlWithChainAndDetail()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => {
      for (const id of ['v1', 'v2', 'v3']) {
        expect(container.querySelector(`[data-group-id="view:${id}"] [data-pick^="e:"]`)).not.toBeNull()
      }
    })
    fireEvent.click(rowFor('Section view 1'))
    fireEvent.click(rowFor('Base view 1'), { ctrlKey: true })
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(rowFor('Section view 1').classList.contains('selected')).toBe(true)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const vb = viewBoxOf(svg)
    const dx = 10
    const dxPx = dx * 800 / vb.w
    const firstLineX = (id: string) => Number(
      container.querySelector(`[data-group-id="view:${id}"] line`)!.getAttribute('x1'),
    )
    const before = { v1: firstLineX('v1'), v2: firstLineX('v2'), v3: firstLineX('v3') }
    const edge = container.querySelector<SVGElement>('[data-group-id="view:v1"] [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 100 + dxPx, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointerup', { clientX: 100 + dxPx, clientY: 100 }))

    await waitFor(() => expect(firstLineX('v1')).not.toBe(before.v1))
    expect(firstLineX('v1') - before.v1).toBeCloseTo(dx, 6)
    expect(firstLineX('v2') - before.v2).toBeCloseTo(dx, 6)
    expect(firstLineX('v3') - before.v3).toBeCloseTo(dx, 6)
  })

  it('moves a selected detail view with its selected base parent by the same delta', async () => {
    backend.content = drawingYamlWithChainAndDetail()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => {
      expect(container.querySelector('[data-group-id="view:v1"] [data-pick^="e:"]')).not.toBeNull()
      expect(container.querySelector('[data-group-id="view:d1"] line')).not.toBeNull()
    })
    fireEvent.click(rowFor('Base view 1'))
    fireEvent.click(rowFor('Detail view 1'), { ctrlKey: true })
    expect(rowFor('Detail view 1').classList.contains('selected')).toBe(true)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const vb = viewBoxOf(svg)
    const dx = 10
    const dxPx = dx * 800 / vb.w
    const firstLineX = (id: string) => Number(
      container.querySelector(`[data-group-id="view:${id}"] line`)!.getAttribute('x1'),
    )
    const before = { v1: firstLineX('v1'), d1: firstLineX('d1') }
    const edge = container.querySelector<SVGElement>('[data-group-id="view:v1"] [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 100 + dxPx, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointerup', { clientX: 100 + dxPx, clientY: 100 }))

    await waitFor(() => expect(firstLineX('v1')).not.toBe(before.v1))
    expect(firstLineX('v1') - before.v1).toBeCloseTo(dx, 6)
    expect(firstLineX('d1') - before.d1).toBeCloseTo(dx, 6)
  })
})

describe('drawing dimension tool and card', () => {
  it('places a dimension in one undo entry with pick and placement prompts', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByText('Base view 1'))
    const svg = screen.getByRole('application')
    canvasRect(svg)

    await waitForEdges(container)
    fireEvent.keyDown(window, { key: 'd' })
    expect(screen.getByText('Pick an edge, a point or a circle')).toBeInTheDocument()
    const edges = visibleEdges(container)
    expect(edges.length).toBeGreaterThan(1)
    clickEdge(edges[0]!, 100, 100)
    // One edge hangs its length at once and still takes a second element.
    expect(screen.getByText('Place the dimension, or pick a second element')).toBeInTheDocument()
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    // The hanging preview sits under the cursor; clicks go through it to the
    // edge underneath, or the second pick would hit the preview.
    const hangingPick = dimensionPick(container)!.getAttribute('data-pick')!
    const style = () => container.querySelector('svg style')?.textContent ?? ''
    expect(style()).toContain(`.drawing-hit [data-pick="${hangingPick}"][data-pick], .drawing-visible [data-pick="${hangingPick}"] { pointer-events: none !important; }`)
    clickEdge(visibleEdges(container)[1]!, 200, 100)
    expect(screen.getByText('Place the dimension')).toBeInTheDocument()
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 300, clientY: 220 }))

    await waitFor(() => expect(screen.queryByText('Place the dimension')).toBeNull())
    expect(dimensionPick(container)).not.toBeNull()
    // The committed dimension takes clicks again.
    expect(style()).not.toContain(`[data-pick="${hangingPick}"][data-pick]`)
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(dimensionPick(container)).toBeNull())
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('cancels an open dimension preview and drops the tool when undo runs mid-placement', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const placeAt = (clientX: number, clientY: number) => {
      fireEvent.keyDown(window, { key: 'd' })
      clickEdge(visibleEdges(container)[0]!, 100, 100)
      clickEdge(visibleEdges(container)[1]!, 200, 100)
      fireEvent(svg, mouse('pointermove', { clientX, clientY }))
      fireEvent(svg, mouse('pointerdown', { button: 0, clientX, clientY }))
    }
    const dimensionIds = () => new Set(
      [...container.querySelectorAll('.drawing-visible [data-pick^="d:"]')].map(el => el.getAttribute('data-pick')),
    ).size
    placeAt(300, 220)
    await waitFor(() => expect(dimensionIds()).toBe(1))
    const afterFirst = container.querySelector('.drawing-visible [data-group-id^="dimensions:"]')!.innerHTML

    fireEvent.keyDown(window, { key: 'd' })
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    clickEdge(visibleEdges(container)[1]!, 200, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 320, clientY: 240 }))
    await waitFor(() => expect(dimensionIds()).toBe(2))
    expect(screen.getByText('Place the dimension')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => {
      expect(screen.queryByText('Place the dimension')).toBeNull()
      expect(container.querySelector('.drawing-tool-hint')).toBeNull()
      expect(distinctPickCount(container, 'd:')).toBe(1)
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(container.querySelector('.drawing-visible [data-group-id^="dimensions:"]')?.innerHTML).toBe(afterFirst)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 320, clientY: 240 }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(distinctPickCount(container, 'd:')).toBe(1)
  })

  it('places a centre mark from a circle pick, stays armed and keeps it off the tree', async () => {
    backend.content = drawingYaml(true)
    const circle = fixtureEdge(12)
    anchorStub.reply = () => ({
      anchor: { ref: circle, role: 'whole' },
      view: 'v1',
      source: 'part-1',
      generation: 'generation',
      shape: 'circle',
      centre_mark: { ref: circle, role: 'center' },
      origin: [100, 100],
    })
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.click(screen.getByLabelText('Centre mark'))
    expect(screen.getByText('Click a circle for a centre mark, or a cylinder edge for a centre line.')).toBeInTheDocument()
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick^="m:"]')).not.toBeNull()
    })
    expect(screen.getByText('Click a circle for a centre mark, or a cylinder edge for a centre line.')).toBeInTheDocument()
    expect(container.querySelector('.drawing-tree-panel')?.textContent).not.toContain('Centre mark')
    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => {
      expect(screen.queryByText('Click a circle for a centre mark, or a cylinder edge for a centre line.')).toBeNull()
    })
  })

  it('arms the dimension tool with nothing selected, enables its toolbar button and shows no toast', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    await waitFor(() => expect(screen.getByLabelText('Dimension')).not.toBeDisabled())
    fireEvent.keyDown(window, { key: 'd' })

    expect(screen.getByText('Pick an edge, a point or a circle')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Select a view first')).toBeNull()
    expect(screen.queryByText('Dimension 1')).toBeNull()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('disables the Dimension toolbar button and does not arm on a sheet with no view', async () => {
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')
    await waitFor(() => expect(screen.getByLabelText('Dimension')).toBeDisabled())
    fireEvent.keyDown(window, { key: 'd' })

    expect(await screen.findByText('add a view to dimension')).toBeInTheDocument()
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    expect(screen.queryByText('Pick an edge, a point or a circle')).toBeNull()
  })

  it('refuses a second anchor from another view with the first view label and keeps the first pick', async () => {
    backend.content = drawingYaml(true)
    // Each pick its own midpoint: one point picked twice, or two on the same
    // sheet point, would be refused as coincident.
    const seen: string[] = []
    anchorStub.reply = pick => {
      const view = pick.startsWith('e:v2:') ? 'v2' : 'v1'
      if (!seen.includes(pick)) seen.push(pick)
      const nth = seen.indexOf(pick)
      return {
        anchor: { ref: fixtureEdge(view === 'v2' ? 8 : 5 + nth), role: 'mid' },
        view,
        source: 'part-1',
        generation: 'generation',
        shape: 'line',
        point: [100 + 10 * nth, 100],
        origin: [100, 100],
      }
    }
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'd' })
    expect(visibleEdges(container).length).toBeGreaterThan(2)

    const otherViewEdge = container.querySelector<SVGElement>('[data-group-id="view:v2"] [data-pick^="e:"]')!
    const hoverPick = otherViewEdge.getAttribute('data-pick')!
    fireEvent.pointerMove(otherViewEdge)
    const hoverStyle = container.querySelector('svg style')?.textContent ?? ''
    expect(hoverStyle).toContain(hoverStroke(hoverPick))
    expect(hoverStyle).not.toContain('[data-group="view:v2"] [data-pick]')
    // The hover resolution is not a click in the pick sequence below.
    anchorStub.calls = 0

    clickEdge(visibleEdges(container)[0]!, 100, 100)
    expect(screen.getByText('Pick a second element')).toBeInTheDocument()
    const otherEdgeAfterPick = container.querySelector<SVGElement>('[data-group-id="view:v2"] [data-pick^="e:"]')!
    clickEdge(otherEdgeAfterPick, 200, 100)

    expect(await screen.findByText('A dimension stays in one view: pick in Base view 1.')).toBeInTheDocument()
    expect(dimensionPick(container)).toBeNull()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
    expect(anchorStub.calls).toBe(2)

    clickEdge(visibleEdges(container)[1]!, 300, 100)
    expect(screen.getByText('Place the dimension')).toBeInTheDocument()
    expect(anchorStub.calls).toBe(3)
  })

  it('leaves the selection unchanged while arming and selects the new dimension on commit', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const row = rowFor('Base view 1')
    fireEvent.click(row)
    expect(row.classList.contains('selected')).toBe(true)
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'd' })
    expect(row.classList.contains('selected')).toBe(true)
    expect(visibleEdges(container, 'v1').length).toBeGreaterThan(1)
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    expect(row.classList.contains('selected')).toBe(true)
    clickEdge(visibleEdges(container, 'v1')[1]!, 200, 100)
    expect(screen.getByText('Place the dimension')).toBeInTheDocument()
    expect(row.classList.contains('selected')).toBe(true)
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 300, clientY: 220 }))

    await waitFor(() => expect(screen.queryByText('Place the dimension')).toBeNull())
    expect(dimensionPick(container)).not.toBeNull()
    expect(row.classList.contains('selected')).toBe(false)
    expect(row.classList.contains('related')).toBe(true)
  })

  it('steps back on Escape: the first press drops the picks and the preview, the next ends the tool', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByText('Base view 1'))
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)

    fireEvent.keyDown(window, { key: 'd' })
    expect(screen.getByText('Pick an edge, a point or a circle')).toBeInTheDocument()
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    expect(screen.getByText('Place the dimension, or pick a second element')).toBeInTheDocument()
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => expect(dimensionPick(container)).toBeNull())
    expect(screen.getByText('Pick an edge, a point or a circle')).toBeInTheDocument()
    expect(pressEscapeOnce()).toBe(1)
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    expect(screen.queryByText('Dimension 1')).toBeNull()
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(screen.getByLabelText('Undo')).toBeDisabled()

    // With both picks in, the first Escape still only steps back.
    fireEvent.keyDown(window, { key: 'd' })
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    clickEdge(visibleEdges(container)[1]!, 200, 100)
    expect(screen.getByText('Place the dimension')).toBeInTheDocument()
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    expect(pressEscapeOnce()).toBe(1)
    expect(screen.queryByText('Place the dimension')).toBeNull()
    expect(screen.getByText('Pick an edge, a point or a circle')).toBeInTheDocument()
    expect(pressEscapeOnce()).toBe(1)
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    expect(screen.queryByText('Dimension 1')).toBeNull()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('keeps dimensions off the tree after placing one and leaves view and note rows unchanged', async () => {
    backend.content = drawingYamlWithViewAndNote()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const tree = container.querySelector('.drawing-tree-panel') as HTMLElement
    const rowsBefore = [...tree.querySelectorAll('li')].map(row => row.textContent?.trim())
    expect(rowsBefore).toContain('Note 1')
    fireEvent.click(screen.getByText('Base view 1'))
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'd' })
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    clickEdge(visibleEdges(container)[1]!, 200, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 300, clientY: 220 }))

    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    const treeAfter = container.querySelector('.drawing-tree-panel') as HTMLElement
    expect([...treeAfter.querySelectorAll('li')].map(row => row.textContent?.trim())).toEqual(rowsBefore)
    expect(treeAfter.textContent).not.toContain('Dimension')
    expect(treeAfter.querySelector('[aria-label="Dimension 1 options"]')).toBeNull()
    expect(treeAfter.querySelector('[aria-label^="Hide Dimension"]')).toBeNull()
  })

  it('gives a never measured dimension a red mark with its status sentence on hover and under the card', async () => {
    backend.content = drawingYamlWithDimension('missing-query', fixtureEdge(8))
    const { container } = renderEditor()
    await waitFor(() => expect(container.querySelector('.drawing-visible [data-pick^="d:"]')).not.toBeNull())
    expect(container.querySelector('.drawing-visible [data-pick^="d:"]')?.textContent).toBe('?')
    await waitFor(() => {
      const placeholder = container.querySelector('.drawing-visible [data-pick^="d:"]')
      expect(placeholder?.getAttribute('title') ?? '').toContain('lost its reference')
    })

    doubleClickPick(() => dimensionPick(container))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    // The status panel under the card says it; the card does not repeat it.
    expect(panel.textContent).not.toContain('lost its reference')
    expect(container.querySelector('.feature-status-panel--error')?.textContent).toContain('lost its reference')
  })

  it('moves a dimension text as one render group and one undo entry', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await waitFor(() => {
      expect(container.querySelectorAll('.drawing-visible [data-pick^="d:"]').length).toBeGreaterThan(0)
    })
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const group = () => container.querySelector('.drawing-visible [data-group-id="dimensions:v1"]')!
    const rev = () => group().getAttribute('data-group-rev')
    const viewRev = () => container.querySelector('.drawing-visible [data-group-id="view:v1"]')!.getAttribute('data-group-rev')
    const translateOf = (): [number, number] => {
      const text = group().querySelector('text')
      const match = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(text?.getAttribute('transform') ?? '')
      if (match === null) throw new Error('the dimension text has no translate')
      return [Number(match[1]), Number(match[2])]
    }
    // Wait for the resolved measurement: the pending placeholder sits at the
    // unprojected origin, so a drag before it settles would mix two moves.
    await waitFor(() => expect(group().querySelector('text')?.textContent).toBe('40'))
    // Snapshot after the resolution: the resolved group replaced the pending
    // one, and a node captured before it is detached from the event root.
    const before = rev()
    const viewBefore = viewRev()
    const pick = container.querySelector<SVGElement>('.drawing-visible [data-pick^="d:"]')!
    const textBefore = translateOf()
    const [, , vbW] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
    const sheetDx = 60 * (vbW ?? 0) / 800

    fireEvent(pick, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 160, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointerup', { clientX: 160, clientY: 100 }))

    await waitFor(() => expect(rev()).not.toBe(before))
    const textAfter = translateOf()
    expect(Math.abs(textAfter[0] - (textBefore[0] + sheetDx))).toBeLessThan(0.01)
    expect(Math.abs(textAfter[1] - textBefore[1])).toBeLessThan(0.01)
    expect(viewRev()).toBe(viewBefore)
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(rev()).toBe(before))
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('shows the snap guide during a dimension text drag and clears it on release and Escape', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-group-id="dimensions:v1"] text')?.textContent).toBe('40')
    })
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const first = container.querySelector<SVGElement>('.drawing-visible [data-pick^="d:"]')!
    fireEvent(first, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    // Walk the text across its offset in 4 px steps, finer than the 8 px snap
    // reach either side, so the walk cannot step over a 10 mm grid line; its
    // 156 px span covers a grid step at any fit coarser than 15 px per mm.
    let releaseY = 100
    for (let dy = 4; dy <= 160; dy += 4) {
      releaseY = 100 + dy
      fireEvent(svg, mouse('pointermove', { clientX: 140, clientY: releaseY, buttons: 1 }))
      if (container.querySelector('.drawing-snap-guide-line') !== null) break
    }
    await waitFor(() => expect(container.querySelector('.drawing-snap-guide-line')).not.toBeNull())
    // The guide is the only snap feedback: a drag has no tool prompt, so no
    // status box shows a grid step.
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent(svg, mouse('pointerup', { clientX: 140, clientY: releaseY }))
    await waitFor(() => {
      expect(container.querySelector('.drawing-snap-guide-line')).toBeNull()
      expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    })

    const second = container.querySelector<SVGElement>('.drawing-visible [data-pick^="d:"]')!
    fireEvent(second, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    for (let dy = 4; dy <= 160; dy += 4) {
      fireEvent(svg, mouse('pointermove', { clientX: 120, clientY: 100 + dy, buttons: 1 }))
      if (container.querySelector('.drawing-snap-guide-line') !== null) break
    }
    await waitFor(() => expect(container.querySelector('.drawing-snap-guide-line')).not.toBeNull())
    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => {
      expect(container.querySelector('.drawing-snap-guide-line')).toBeNull()
    })
  })

  it('cancels a dimension text drag and releases the canvas when undo runs mid-drag', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-group-id="dimensions:v1"] text')?.textContent).toBe('40')
    })
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const textX = (): number => {
      const text = container.querySelector('.drawing-visible [data-group-id="dimensions:v1"] text')
      const match = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(text?.getAttribute('transform') ?? '')
      if (match === null) throw new Error('the dimension text has no translate')
      return Number(match[1])
    }
    const beginDrag = (fromX: number, toX: number) => {
      const pick = container.querySelector<SVGElement>('.drawing-visible [data-pick^="d:"]')!
      fireEvent(pick, mouse('pointerdown', { button: 0, clientX: fromX, clientY: 100, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: toX, clientY: 100, buttons: 1 }))
    }
    const x0 = textX()
    beginDrag(100, 140)
    fireEvent(svg, mouse('pointerup', { clientX: 140, clientY: 100 }))
    await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
    const xAfterFirst = textX()
    expect(Math.abs(xAfterFirst - x0)).toBeGreaterThan(1)

    beginDrag(100, 180)
    await waitFor(() => expect(Math.abs(textX() - xAfterFirst)).toBeGreaterThan(1))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(Math.abs(textX() - xAfterFirst)).toBeLessThan(0.01))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()

    fireEvent(svg, mouse('pointermove', { clientX: 260, clientY: 100, buttons: 1 }))
    await act(async () => { await Promise.resolve() })
    expect(Math.abs(textX() - xAfterFirst)).toBeLessThan(0.01)
    fireEvent(svg, mouse('pointerup', { clientX: 260, clientY: 100 }))
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())
    expect(textX()).toBeCloseTo(x0, 6)
  })

  it('shows a red dimension as last measured, says why once, and deletes and restores it', async () => {
    backend.content = drawingYamlWithLostDimension()
    const { container } = renderEditor()
    const viewRow = (await screen.findByText('Base view 1')).closest('li') as HTMLElement
    await waitFor(() => {
      expect(viewRow.querySelector('.row-badge--error')).not.toBeNull()
      expect(viewRow.querySelector('.feature-name')?.getAttribute('title') ?? '').toContain('lost its reference')
    })
    const parts = () => [...container.querySelectorAll('.drawing-visible [data-pick="d:d1"]')]
    // Extension lines, the dimension line, two arrowheads and the old value.
    await waitFor(() => expect(parts().map(part => part.tagName).sort())
      .toEqual(['line', 'line', 'line', 'polygon', 'polygon', 'text']))
    expect(parts().find(part => part.tagName === 'text')?.textContent).toBe('40')
    const redRules = () => [...container.querySelectorAll('style')]
      .flatMap(style => (style.textContent ?? '').split('}'))
      .filter(rule => rule.includes('[data-pick="d:d1"]') && rule.includes('#ff6b61'))
    const strokeRule = redRules().find(rule => rule.includes('stroke: #ff6b61'))
    const fillRule = redRules().find(rule => rule.includes('fill: #ff6b61'))
    expect(strokeRule).toBeDefined()
    expect(fillRule).toBeDefined()
    // Each part is painted in the ink the overlay recolours.
    for (const part of parts()) {
      const inkStroke = (part.getAttribute('stroke') ?? 'none') !== 'none'
      expect(inkStroke || part.getAttribute('fill') === 'currentColor').toBe(true)
    }

    doubleClickPick(() => dimensionPick(container))
    const status = await waitFor(() => {
      const found = container.querySelector('.feature-status-panel--error')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    // The fixture answers a reference the view does not draw, so the sentence
    // carries that reason.
    expect(status.textContent).toBe(
      'Dimension 1 in Base view 1 lost its reference: its reference is not in this view. Drag its lost side to a new place, or delete it.',
    )
    expect(container.querySelector('.drawing-edit-panel')?.textContent).not.toContain('lost its reference')

    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(parts()).toHaveLength(0))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(parts()).toHaveLength(6))
    expect(redRules().length).toBeGreaterThan(0)
  })

  it('shows a lost centre mark where it last was, selects it on click, and deletes and restores it', async () => {
    const doc = parseYaml(drawingYamlWithCentreMark().replaceAll(fixtureEdge(12), 'missing-query')) as DrawingDoc
    for (const feature of doc.features) {
      if (feature.kind === 'centre_mark') feature.centre_mark.last = { cross: { centre: [20, 15], radius: 4 } }
    }
    backend.content = stringifyYaml(doc)
    const { container } = renderEditor()
    const strokes = () => container.querySelectorAll('.drawing-visible [data-pick="m:m1"]')
    // Two lines, each three dashes and the unpainted stroke that takes clicks.
    const whole = 8
    await waitFor(() => expect(strokes()).toHaveLength(whole))
    await waitFor(() => expect(strokes()[0]?.getAttribute('title')).toContain('lost its reference'))
    expect([...container.querySelectorAll('style')].some(style =>
      /"m:m1"\][^}]*#ff6b61/.test(style.textContent ?? ''))).toBe(true)

    canvasRect(screen.getByRole('application'))
    clickEdge(hitPick(container, 'm:m1'))
    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(strokes()).toHaveLength(0))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(strokes()).toHaveLength(whole))
  })

  it('saves what a dimension last measured without marking the drawing changed', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await waitFor(() => expect(
      [...container.querySelectorAll('.drawing-visible [data-pick="d:d1"]')].some(part => part.textContent === '40'),
    ).toBe(true))
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
    vi.mocked(backend.save).mockClear()
    fireEvent.click(screen.getByLabelText('Save'))
    await waitFor(() => expect(backend.save).toHaveBeenCalled())
    expect(vi.mocked(backend.save).mock.calls.at(-1)?.[1].content).toContain('two_points')
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
  })

  it('gives a lost note leader a tree badge and a hover tip', async () => {
    backend.content = drawingYamlWithLeaderNote('missing-query')
    const { container } = renderEditor()
    const viewRow = (await screen.findByText('Base view 1')).closest('li') as HTMLElement
    await waitFor(() => {
      expect(viewRow.querySelector('.row-badge--error')).not.toBeNull()
      const title = viewRow.querySelector('.feature-name')?.getAttribute('title') ?? ''
      expect(title).toContain('Note 1')
      expect(title).toContain('Leader target lost')
    })
    await waitFor(() => {
      const note = container.querySelector('.drawing-visible [data-pick="n:n1"]')
      expect(note?.getAttribute('title')).toBe('Leader target lost')
    })
  })

  it('selects a dimension on the sheet, marks its view row related, and deletes it in one entry', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    const row = (await screen.findByText('Base view 1')).closest('li') as HTMLElement
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    expect(row.classList.contains('related')).toBe(false)

    doubleClickPick(() => dimensionPick(container))
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).toHaveTextContent('Dimension 1'))
    expect(row.classList.contains('selected')).toBe(false)
    expect(row.classList.contains('related')).toBe(true)

    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(dimensionPick(container)).toBeNull())
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()
    await waitFor(() => expect(row.classList.contains('related')).toBe(false))
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('evaluates the dimension text beside the field on every keystroke', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    doubleClickPick(() => dimensionPick(container))
    const field = await screen.findByRole('textbox', { name: 'Text' })
    const evaluated = () => container.querySelector('.drawing-edit-panel .feature-field-eval')?.textContent
    await waitFor(() => expect(evaluated()).toBe('= 40'))

    for (const [typed, shown] of [['<> H7', '= 40 H7'], ['TYP', '= TYP'], ['', '= 40']]) {
      fireEvent.change(field, { target: { value: typed } })
      await waitFor(() => expect(evaluated()).toBe(shown))
    }
  })

  it('drops an open dimension preview when a base view picker opens', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByText('Base view 1'))
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'd' })
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    clickEdge(visibleEdges(container)[1]!, 200, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 400, clientY: 220 }))
    await waitFor(() => {
      expect(dimensionPick(container)).not.toBeNull()
    })

    fireEvent.click(screen.getByLabelText('Base View'))
    const tile = await screen.findByText('Bracket')
    fireEvent.doubleClick(tile.closest('button')!)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 400, clientY: 300 }))

    await screen.findAllByText('Bracket 1')
    expect(dimensionPick(container)).toBeNull()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(screen.queryAllByText('Bracket 1')).toHaveLength(0))
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('measures two parallel plate edges as their distance wherever the text goes', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByText('Base view 1'))
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    // Query the edges after arming: the gesture re-renders the groups, so a
    // node captured before it is detached from the delegated event root.
    fireEvent.keyDown(window, { key: 'd' })
    const edges = visibleEdges(container)
    const left = edges.find(edge => (edge.getAttribute('data-pick') ?? '').includes('/left@'))
    if (left === undefined) throw new Error('the plate edges are not drawn')
    clickEdge(left, 100, 100)
    const right = visibleEdges(container).find(edge => (edge.getAttribute('data-pick') ?? '').includes('/right@'))
    if (right === undefined) throw new Error('the plate edges are not drawn')
    clickEdge(right, 200, 100)
    // Two parallel edges are the sketcher's line distance: aligned at any
    // text point, through every interim move.
    fireEvent(svg, mouse('pointermove', { clientX: 750, clientY: 300 }))
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 450 }))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 300, clientY: 450 }))

    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    expect((await placedDimension()).kind).toBe('aligned')
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(dimensionPick(container)).toBeNull())
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  async function pickTwoOutlineElements(
    resultFor: (index: number) => Record<string, unknown>,
  ): Promise<{ container: HTMLElement; svg: Element }> {
    backend.content = drawingYaml(true)
    // The editor opens its session as it mounts, so the stub is installed
    // before the first render and answers the two picks in click order.
    let calls = 0
    anchorStub.reply = () => {
      const index = calls++
      return {
        anchor: {
          ref: `outline-${index}`,
          role: { outline: { extreme: index === 0 ? 'x_min' : 'x_max' } },
        },
        view: 'v1',
        source: 'part-1',
        generation: 'g1',
        ...resultFor(index),
        origin: [160, 180],
      } as DrawingAnchorResult
    }
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByText('Base view 1'))
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'd' })
    const edges = [...container.querySelectorAll<SVGElement>('.drawing-visible [data-pick^="e:"]')]
    clickEdge(edges[0]!, 100, 100)
    // The first pick rewrites the canvas groups, so re-query before the second.
    const edgesAfterPick = [...container.querySelectorAll<SVGElement>('.drawing-visible [data-pick^="e:"]')]
    clickEdge(edgesAfterPick[1]!, 200, 100)
    return { container, svg }
  }

  async function previewAtTextThenPlace(
    container: HTMLElement,
    svg: Element,
  ): Promise<void> {
    const [x, y] = clientForSheet(svg, 170, 175)
    fireEvent(svg, mouse('pointermove', { clientX: x, clientY: y }))
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: x, clientY: y }))
  }

  // The stored dimension once its card is open: the card names no kind.
  async function placedDimension(): Promise<DimensionDef> {
    await waitFor(() => expect(document.querySelector('.drawing-edit-panel')).not.toBeNull())
    const feature = anchorStub.opened!.doc().features.find(candidate => candidate.kind === 'dimension')
    if (feature?.kind !== 'dimension') throw new Error('no dimension was placed')
    return feature.dimension
  }

  it('arms two outline picks and previews linear along the view x from the text drag', async () => {
    const { container, svg } = await pickTwoOutlineElements(index => ({
      shape: 'outline',
      point: index === 0 ? [150, 150] : [190, 150],
    }))
    await previewAtTextThenPlace(container, svg)
    // A front view's sheet x is model X.
    expect(await placedDimension()).toMatchObject({ kind: 'linear', along: [1, 0, 0] })
  })

  it('previews aligned without throwing when an outline answer has no point', async () => {
    const { container, svg } = await pickTwoOutlineElements(() => ({
      shape: 'outline',
    }))
    await previewAtTextThenPlace(container, svg)
    expect((await placedDimension()).kind).toBe('aligned')
  })

  it('resolves dimension hover through anchorAt and lights only that edge and point', async () => {
    backend.content = drawingYaml(true)
    const calls: Array<[string, number, number]> = []
    let answer: DrawingAnchorResult | null = null
    anchorStub.reply = (pick, x, y) => {
      calls.push([pick, x, y])
      return answer
    }
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'd' })

    const edge = visibleEdges(container, 'v1')[0]!
    const pick = edge.getAttribute('data-pick')!
    const [clientX, clientY] = clientForSheet(svg, 50, 60)
    answer = {
      anchor: { ref: 'edge-a', role: 'end' },
      view: 'v1',
      source: 'part-1',
      generation: 'generation',
      shape: 'line',
      point: [50, 60],
      origin: [160, 180],
    }
    fireEvent(edge, mouse('pointermove', { clientX, clientY }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]![0]).toBe(pick)
    expect(calls[0]![1]).toBeCloseTo(50, 1)
    expect(calls[0]![2]).toBeCloseTo(60, 1)

    const style = () => container.querySelector('svg style')?.textContent ?? ''
    expect(style()).toContain(hoverStroke(pick))
    expect(style()).not.toContain('[data-group="view:v1"] [data-pick]')
    const dot = container.querySelector('.drawing-anchor-dot')
    expect(dot).not.toBeNull()
    expect(Number(dot?.getAttribute('cx'))).toBeCloseTo(50, 4)
    expect(Number(dot?.getAttribute('cy'))).toBeCloseTo(60, 4)

    answer = null
    fireEvent(edge, mouse('pointermove', { clientX, clientY }))
    await waitFor(() => expect(style()).not.toContain(`[data-pick="${pick}"]`))
    expect(container.querySelector('.drawing-anchor-dot')).toBeNull()

    answer = {
      anchor: { ref: 'edge-a', role: 'end' },
      view: 'v1',
      source: 'part-1',
      generation: 'generation',
      shape: 'line',
      point: [50, 60],
      origin: [160, 180],
    }
    fireEvent(edge, mouse('pointermove', { clientX, clientY }))
    await waitFor(() => expect(container.querySelector('.drawing-anchor-dot')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Pick an edge, a point or a circle')).toBeNull())
    expect(container.querySelector('.drawing-anchor-dot')).toBeNull()
    expect(style()).not.toContain(`[data-pick="${pick}"]`)
  })

  it('keeps the first dimension anchor pick lit and clears it on Escape', async () => {
    backend.content = drawingYaml(true)
    anchorStub.reply = () => ({
      anchor: { ref: 'edge-a', role: 'mid' },
      view: 'v1',
      source: 'part-1',
      generation: 'generation',
      shape: 'line',
      point: [100, 100],
      origin: [160, 180],
    })
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'd' })
    const edge = visibleEdges(container, 'v1')[0]!
    const pick = edge.getAttribute('data-pick')!
    clickEdge(edge, 100, 100)
    await waitFor(() => expect(screen.getByText('Pick a second element')).toBeInTheDocument())

    const style = () => container.querySelector('svg style')?.textContent ?? ''
    expect(style()).toContain(`.drawing-visible [data-pick="${pick}"][stroke]:not([stroke="none"]) { stroke: var(--pick) !important; }`)
    expect(style()).toContain(`.drawing-visible [data-pick="${pick}"][fill="currentColor"] { fill: var(--pick) !important; }`)
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Pick a second element')).toBeNull())
    expect(style()).not.toContain(`[data-pick="${pick}"]`)
  })
})

describe('drawing placement chain', () => {
  const DIMENSION_PROMPT = 'Pick an edge, a point or a circle'
  const MARK_PROMPT = 'Click a circle for a centre mark, or a cylinder edge for a centre line.'

  async function openWithView(): Promise<{ container: HTMLElement; svg: Element }> {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    return { container, svg }
  }

  // Two picks and an empty click, with the tool already armed.
  function placeDimension(container: HTMLElement, svg: Element, clientX: number, clientY: number): void {
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    clickEdge(visibleEdges(container, 'v1')[1]!, 200, 100)
    fireEvent(svg, mouse('pointermove', { clientX, clientY }))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX, clientY }))
    fireEvent(svg, mouse('pointerup', { clientX, clientY }))
  }

  function dimensionTexts(): Array<string | undefined> {
    return anchorStub.opened!.doc().features.flatMap(feature =>
      feature.kind === 'dimension' ? [feature.dimension.text ?? undefined] : [])
  }

  function textField(): HTMLInputElement {
    return within(editPanel()!).getByLabelText('Text') as HTMLInputElement
  }

  it('places dimension after dimension, committing each open card on the next pick', async () => {
    const { container, svg } = await openWithView()
    fireEvent.keyDown(window, { key: 'd' })
    placeDimension(container, svg, 300, 220)
    await waitFor(() => expect(editPanel()).not.toBeNull())
    expect(screen.getByText(DIMENSION_PROMPT)).toBeInTheDocument()
    expect(editPanel()!.textContent).toContain('Dimension 1')

    fireEvent.change(textField(), { target: { value: 'FIRST' } })
    // The next dimension's first pick is the card's OK.
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    expect(editPanel()).toBeNull()
    expect(dimensionTexts()[0]).toBe('FIRST')
    expect(anchorStub.opened!.history().undo).toHaveLength(2)

    clickEdge(visibleEdges(container, 'v1')[1]!, 200, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 320, clientY: 260 }))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 320, clientY: 260 }))
    await waitFor(() => expect(editPanel()?.textContent).toContain('Dimension 2'))
    expect(screen.getByText(DIMENSION_PROMPT)).toBeInTheDocument()
    expect(dimensionTexts()).toEqual(['FIRST', undefined])

    // Undo walks back one step at a time: the second placement, the first
    // card's edit, then the first placement.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(dimensionTexts()).toEqual(['FIRST']))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(dimensionTexts()).toEqual([undefined]))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(dimensionTexts()).toEqual([]))
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('places centre mark after centre mark, each with its own card and undo entry', async () => {
    anchorStub.reply = pick => {
      const ref = fixtureEdge(pick === firstPick ? 12 : 13)
      return {
        anchor: { ref, role: 'whole' },
        view: 'v1',
        source: 'part-1',
        generation: 'generation',
        shape: 'circle',
        centre_mark: { ref, role: 'center' },
        origin: [100, 100],
      }
    }
    let firstPick = ''
    const { container } = await openWithView()
    firstPick = visibleEdges(container, 'v1')[0]!.getAttribute('data-pick')!
    fireEvent.keyDown(window, { key: 'c' })
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    await waitFor(() => expect(editPanel()?.textContent).toContain('Centre mark 1'))
    expect(screen.getByText(MARK_PROMPT)).toBeInTheDocument()

    clickEdge(visibleEdges(container, 'v1')[1]!, 200, 100)
    await waitFor(() => expect(editPanel()?.textContent).toContain('Centre mark 2'))
    expect(screen.getByText(MARK_PROMPT)).toBeInTheDocument()
    expect(distinctPickCount(container, 'm:')).toBe(2)
    expect(anchorStub.opened!.history().undo).toHaveLength(2)

    // A circle that already has its mark refuses and leaves the card open.
    clickEdge(visibleEdges(container, 'v1')[1]!, 400, 300)
    expect(await screen.findByText('That circle already has a centre mark.')).toBeInTheDocument()
    expect(editPanel()?.textContent).toContain('Centre mark 2')
    expect(anchorStub.opened!.history().undo).toHaveLength(2)

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(distinctPickCount(container, 'm:')).toBe(1))
  })

  it('ends the dimension tool on Escape and keeps the open card with its edit', async () => {
    const { container, svg } = await openWithView()
    fireEvent.keyDown(window, { key: 'd' })
    placeDimension(container, svg, 300, 220)
    await waitFor(() => expect(editPanel()).not.toBeNull())
    fireEvent.change(textField(), { target: { value: 'KEPT' } })

    expect(pressEscapeOnce()).toBe(1)
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    expect(textField().value).toBe('KEPT')
    expect(dimensionTexts()).toEqual(['KEPT'])

    // With no tool left the card answers the key, as every card does.
    expect(pressEscapeOnce()).toBe(1)
    expect(editPanel()).toBeNull()
    expect(dimensionTexts()).toEqual([undefined])
  })

  it('ends the centre mark tool on Escape and keeps the open card', async () => {
    const circle = fixtureEdge(12)
    anchorStub.reply = () => ({
      anchor: { ref: circle, role: 'whole' },
      view: 'v1',
      source: 'part-1',
      generation: 'generation',
      shape: 'circle',
      centre_mark: { ref: circle, role: 'center' },
      origin: [100, 100],
    })
    const { container } = await openWithView()
    fireEvent.keyDown(window, { key: 'c' })
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    await waitFor(() => expect(editPanel()).not.toBeNull())
    expect(pressEscapeOnce()).toBe(1)
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    expect(editPanel()).not.toBeNull()
  })

  it('takes a double-click placement as one press', async () => {
    const { container, svg } = await openWithView()
    fireEvent.keyDown(window, { key: 'd' })
    placeDimension(container, svg, 300, 220)
    await waitFor(() => expect(editPanel()).not.toBeNull())
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 301, clientY: 220 }))
    fireEvent(svg, mouse('pointerup', { clientX: 301, clientY: 220 }))
    expect(screen.getByText(DIMENSION_PROMPT)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(editPanel()).not.toBeNull()
    expect(dimensionTexts()).toHaveLength(1)
  })

  it('deletes the last dimension without banking the one that hangs', async () => {
    const { container, svg } = await openWithView()
    fireEvent.keyDown(window, { key: 'd' })
    placeDimension(container, svg, 300, 220)
    await waitFor(() => expect(editPanel()).not.toBeNull())
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 320, clientY: 260 }))
    expect(dimensionTexts()).toHaveLength(2)

    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(dimensionTexts()).toEqual([]))
    expect(screen.getByText(DIMENSION_PROMPT)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(anchorStub.opened!.history().undo).toHaveLength(2)
  })

  it('drops a hanging dimension instead of banking it when a tree row opens a card', async () => {
    const { container, svg } = await openWithView()
    fireEvent.keyDown(window, { key: 'd' })
    clickEdge(visibleEdges(container, 'v1')[0]!, 100, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    fireEvent.doubleClick(rowFor('Base view 1'))
    await waitFor(() => expect(rowFor('Base view 1').classList.contains('editing')).toBe(true))
    expect(dimensionTexts()).toEqual([])
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
  })
})

describe('drawing gesture reset and Escape order', () => {
  it('cancels an open note preview and drops the note tool when undo runs mid-placement', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const [plainX, plainY] = clientForSheet(svg, 20, 280)
    fireEvent.keyDown(window, { key: 't' })
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: plainX, clientY: plainY }))
    await waitFor(() => expect(distinctPickCount(container, 'n:')).toBe(1))
    const afterFirst = container.querySelector('.drawing-visible')!.innerHTML

    fireEvent.keyDown(window, { key: 'n' })
    expect(screen.getByText('Click where the note points')).toBeInTheDocument()
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    expect(screen.getByText('Click to place the note')).toBeInTheDocument()
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    await waitFor(() => expect(distinctPickCount(container, 'n:')).toBe(2))

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => {
      expect(screen.queryByText('Click to place the note')).toBeNull()
      expect(container.querySelector('.drawing-tool-hint')).toBeNull()
      expect(distinctPickCount(container, 'n:')).toBe(1)
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(container.querySelector('.drawing-visible')!.innerHTML).toBe(afterFirst)
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 300, clientY: 220 }))
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(distinctPickCount(container, 'n:')).toBe(1)
  })

  it('disarms the centre mark tool when undo removes the mark it just placed', async () => {
    backend.content = drawingYaml(true)
    const circle = fixtureEdge(12)
    anchorStub.reply = () => ({
      anchor: { ref: circle, role: 'whole' },
      view: 'v1',
      source: 'part-1',
      generation: 'generation',
      shape: 'circle',
      centre_mark: { ref: circle, role: 'center' },
      origin: [100, 100],
    })
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.keyDown(window, { key: 'c' })
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    await waitFor(() => expect(distinctPickCount(container, 'm:')).toBe(1))
    expect(screen.getByText('Click a circle for a centre mark, or a cylinder edge for a centre line.')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => {
      expect(distinctPickCount(container, 'm:')).toBe(0)
      expect(screen.queryByText('Click a circle for a centre mark, or a cylinder edge for a centre line.')).toBeNull()
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('drops a stuck dimension tool when redo runs with its preview open', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const edge = container.querySelector<SVGElement>('.drawing-visible [data-pick^="e:"]')!
    fireEvent(edge, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointermove', { clientX: 120, clientY: 100, buttons: 1 }))
    fireEvent(svg, mouse('pointerup', { clientX: 120, clientY: 100 }))
    await waitFor(() => expect(screen.getByLabelText('Undo')).not.toBeDisabled())
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(screen.getByLabelText('Undo')).toBeDisabled())

    fireEvent.keyDown(window, { key: 'd' })
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    clickEdge(visibleEdges(container)[1]!, 200, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    await waitFor(() => expect(distinctPickCount(container, 'd:')).toBe(1))
    expect(screen.getByText('Place the dimension')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'y', ctrlKey: true })
    await waitFor(() => expect(screen.queryByText('Place the dimension')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(container.querySelector('.drawing-tool-hint')).toBeNull()
    const dimensions = distinctPickCount(container, 'd:')
    fireEvent(svg, mouse('pointermove', { clientX: 340, clientY: 250 }))
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByText('Place the dimension')).toBeNull()
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 340, clientY: 250 }))
    await act(async () => { await Promise.resolve() })
    expect(distinctPickCount(container, 'd:')).toBe(dimensions)
  })

  it('cancels the note tool preview once and leaves the selection', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    fireEvent.click(rowFor('Base view 1'))
    fireEvent.keyDown(window, { key: 'n' })
    clickEdge(visibleEdges(container)[0]!, 100, 100)
    fireEvent(svg, mouse('pointermove', { clientX: 300, clientY: 220 }))
    expect(screen.getByText('Click to place the note')).toBeInTheDocument()
    await waitFor(() => expect(distinctPickCount(container, 'n:')).toBe(1))

    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => {
      expect(screen.queryByText('Click to place the note')).toBeNull()
      expect(distinctPickCount(container, 'n:')).toBe(0)
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('clears the placement ghost once and leaves the selection', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(rowFor('Base view 1'))
    fireEvent.click(screen.getByLabelText('Base View'))
    const tile = await screen.findByText('Bracket')
    fireEvent.doubleClick(tile.closest('button')!)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))

    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(false))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('closes the open edit card once with nothing else open', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.doubleClick(rowFor('Base view 1'))
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).not.toBeNull())
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)

    expect(pressEscapeOnce()).toBe(1)
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(false)
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('clears a plain selection once without touching history', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(rowFor('Base view 1'))
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(true)

    expect(pressEscapeOnce()).toBe(1)
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })
})

describe('drawing editor layout', () => {
  it('keeps the header to the shell and puts the drawing tools in the second toolbar row', async () => {
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')

    const header = container.querySelector('.app-header') as HTMLElement
    expect(header).not.toBeNull()
    expect(within(header).getByLabelText('Undo')).toBeInTheDocument()
    expect(within(header).getByLabelText('Redo')).toBeInTheDocument()
    expect(within(header).getByLabelText('Save')).toBeInTheDocument()
    expect(within(header).getByLabelText('Clone document')).toBeInTheDocument()
    for (const name of ['Base View', 'Projected View', 'Section View', 'Detail View', 'Local Cut', 'Note', 'Text', 'Dimension', 'Centre mark', 'Export', 'Fit sheet']) {
      expect(within(header).queryByLabelText(name)).toBeNull()
    }

    const tools = container.querySelector('.editor-toolbar') as HTMLElement
    expect(tools).not.toBeNull()
    const labels = within(tools).getAllByRole('button').map(button => button.getAttribute('aria-label'))
    expect(labels).toEqual(['Show panels', 'Add Sheet', 'Base View', 'Projected View', 'Section View', 'Detail View', 'Local Cut', 'Note', 'Text', 'Dimension', 'Centre mark', 'Export', 'Fit sheet'])
    const dimensionIcon = iconMaskSrc(within(tools).getByLabelText('Dimension').querySelector('.icon'))
    const noteIcon = iconMaskSrc(within(tools).getByLabelText('Note').querySelector('.icon'))
    expect(dimensionIcon).toBe(drawingDimensionIcon)
    expect(dimensionIcon).not.toBe(noteIcon)
    expect(noteIcon).toBe(drawingNoteIcon)
  })

  it('floats the tree, edit and status cards over the stage', async () => {
    backend.content = drawingYaml(true, 'gone')
    installSession('part-2')
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const edit = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const status = await waitFor(() => {
      const found = container.querySelector('.feature-status-panel--error')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(edit.nextElementSibling).toBe(status)

    const left = container.querySelector('.floating-left') as HTMLElement
    const right = container.querySelector('.floating-right') as HTMLElement
    const stage = container.querySelector('.viewport-stage') as HTMLElement
    expect(left).not.toBeNull()
    expect(right).not.toBeNull()
    expect(stage).not.toBeNull()
    expect(left.contains(container.querySelector('.drawing-tree-panel'))).toBe(true)
    expect(right.contains(edit)).toBe(true)
    expect(right.contains(status)).toBe(true)
    expect(stage.contains(container.querySelector('svg.drawing-canvas'))).toBe(true)
    expect(container.querySelector('.drawing-workspace')).toBeNull()
    expect(container.querySelector('.drawing-status-panel')).toBeNull()
  })

  it('shows no status card while a healthy feature is edited', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    const row = await screen.findByText('Base view 1')
    await waitForEdges(container)
    fireEvent.doubleClick(row)
    const edit = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(edit.nextElementSibling).toBeNull()
    expect(container.querySelector('.feature-status-panel')).toBeNull()
    expect(container.querySelector('.drawing-status-panel')).toBeNull()
  })

  it('shows a warning status card while a view with an approximation note is edited', async () => {
    approximateProjections = true
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    const row = await screen.findByText('Base view 1')
    await waitForEdges(container)
    expect(container.querySelector('.feature-status-panel')).toBeNull()
    fireEvent.doubleClick(row)
    const edit = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const status = await waitFor(() => {
      const found = container.querySelector('.feature-status-panel--warning')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(status.textContent).toContain('Base view 1')
    expect(status.textContent).toContain('exact hidden-line removal failed')
    expect(edit.nextElementSibling).toBe(status)
    expect(container.querySelector('.drawing-status-panel')).toBeNull()
  })

  it('adds a sheet that becomes active, draws alone, follows its paper and takes the next view', async () => {
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')
    fireEvent.click(screen.getByLabelText('Add Sheet'))
    await waitFor(() => expect(screen.getAllByText('Sheet 2').length).toBeGreaterThan(0))

    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    const groups = visibleGroupIds(container)
    expect(groups.filter(key => key.startsWith('sheet:'))).toHaveLength(1)
    expect(groups).not.toContain('sheet:s1')
    const sheetGroup = groups.find(key => key.startsWith('sheet:'))!
    const newId = sheetGroup.slice('sheet:'.length)
    expect(newId).not.toBe('s1')

    fireEvent.click(within(panel).getByRole('button', { name: 'Portrait' }))
    await waitFor(() => {
      const paper = container.querySelector('.drawing-paper')!
      expect(paper.getAttribute('width')).toBe('297')
      expect(paper.getAttribute('height')).toBe('420')
    })
    fireEvent.click(within(panel).getByTitle('OK'))

    fireEvent.click(screen.getByLabelText('Base View'))
    const tile = await screen.findByText('Bracket')
    fireEvent.doubleClick(tile.closest('button')!)
    const svg = screen.getByRole('application')
    canvasRect(svg)
    await waitFor(() => expect(svg.classList.contains('placing')).toBe(true))
    fireEvent(svg, mouse('pointerdown', { button: 0, clientX: 400, clientY: 300 }))
    await waitFor(() => expect(container.querySelector('.drawing-visible [data-group-id^="view:"]')).not.toBeNull())

    fireEvent.click(screen.getByLabelText('Save'))
    await waitFor(() => expect(backend.save).toHaveBeenCalled())
    const savedCall = vi.mocked(backend.save).mock.calls.at(-1) as unknown as [string, { content: string }]
    const parsed = drawingYamlToJson(savedCall[1].content)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const savedDoc = JSON.parse(parsed.json) as DrawingDoc
    const placed = savedDoc.features.find(feature => feature.kind === 'base_view')
    expect(placed?.kind).toBe('base_view')
    if (placed?.kind === 'base_view') expect(placed.base_view.sheet).toBe(`@${newId}`)
  })

  it('switches the active sheet when a view under another sheet is selected', async () => {
    backend.content = drawingYamlWithTwoSheets(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => {
      const groups = visibleGroupIds(container)
      expect(groups).toContain('sheet:s1')
      expect(groups).toContain('view:v1')
      expect(groups).not.toContain('sheet:s2')
      expect(groups).not.toContain('view:v2')
    })

    fireEvent.click(screen.getByText('Sheet 2'))
    await waitFor(() => {
      const groups = visibleGroupIds(container)
      expect(groups).toContain('sheet:s2')
      expect(groups).toContain('view:v2')
      expect(groups).not.toContain('sheet:s1')
      expect(groups).not.toContain('view:v1')
    })
    await waitFor(() => {
      const paper = container.querySelector('.drawing-paper')!
      expect(paper.getAttribute('width')).toBe('210')
      expect(paper.getAttribute('height')).toBe('297')
    })

    fireEvent.click(screen.getByText('Base view 1'))
    await waitFor(() => {
      const groups = visibleGroupIds(container)
      expect(groups).toContain('sheet:s1')
      expect(groups).toContain('view:v1')
      expect(groups).not.toContain('sheet:s2')
      expect(groups).not.toContain('view:v2')
    })
    expect(container.querySelector('.drawing-paper')?.getAttribute('width')).toBe('420')
    expect(container.querySelector('.drawing-paper')?.getAttribute('height')).toBe('297')
  })

  it('falls back to the first sheet when the active sheet is deleted', async () => {
    backend.content = drawingYamlWithTwoSheets(false)
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')
    fireEvent.click(screen.getByText('Sheet 2'))
    await waitFor(() => expect(visibleGroupIds(container)).toContain('sheet:s2'))

    fireEvent.click(screen.getByLabelText('Sheet 2 options'))
    fireEvent.click(await screen.findByText('Delete'))
    await waitFor(() => expect(screen.queryByText('Sheet 2')).toBeNull())
    await waitFor(() => {
      const groups = visibleGroupIds(container)
      expect(groups).toContain('sheet:s1')
      expect(groups).not.toContain('sheet:s2')
    })
    expect(container.querySelector('.drawing-paper')).not.toBeNull()
  })

  it('opens export on the active sheet', async () => {
    backend.content = drawingYamlWithTwoSheets(false)
    renderEditor()
    await screen.findByText('Sheet 1')
    fireEvent.click(screen.getByText('Sheet 2'))
    fireEvent.click(screen.getByLabelText('Export'))
    const second = await screen.findByRole('radio', { name: 'Sheet 2' })
    expect(second).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Sheet 1' })).not.toBeChecked()
  })

  it('fits the first layout into the free area between the floating cards', async () => {
    backend.content = drawingYaml(true)
    const zero = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    const stage = { left: 120, top: 60, width: 1000, height: 600, right: 1120, bottom: 660, x: 120, y: 60, toJSON: () => ({}) } as DOMRect
    const leftCard = { left: 132, top: 100, width: 280, height: 400, right: 412, bottom: 500, x: 132, y: 100, toJSON: () => ({}) } as DOMRect
    const rightStack = { left: 808, top: 100, width: 300, height: 400, right: 1108, bottom: 500, x: 808, y: 100, toJSON: () => ({}) } as DOMRect
    const svgSpy = vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue(stage)
    const htmlSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const className = typeof this.className === 'string' ? this.className : ''
      if (className.includes('viewport-stage')) return stage
      if (className.includes('drawing-tree-panel')) return leftCard
      if (className.includes('right-overlay-stack')) return rightStack
      return zero
    })
    try {
      const { container } = renderEditor()
      await screen.findByText('Sheet 1')
      const svg = container.querySelector('svg.drawing-canvas') as SVGElement
      expect(svg).not.toBeNull()
      const box = viewBoxOf(svg)
      const expected = fitViewBox([420, 297], { width: 1000, height: 600 }, { left: 292, right: 312 })
      expect(box.x).toBeCloseTo(expected.x, 9)
      expect(box.y).toBeCloseTo(expected.y, 9)
      expect(box.w).toBeCloseTo(expected.w, 9)
      expect(box.h).toBeCloseTo(expected.h, 9)
    } finally {
      htmlSpy.mockRestore()
      svgSpy.mockRestore()
    }
  })
})

// A right press released where it went down: the canvas's menu click.
function rightClick(element: Element, clientX = 120, clientY = 90): void {
  fireEvent(element, mouse('pointerdown', { button: 2, buttons: 2, clientX, clientY }))
  fireEvent(element, mouse('pointerup', { button: 2, clientX, clientY }))
}

function hitPick(container: HTMLElement, pick: string): SVGElement {
  const found = container.querySelector<SVGElement>(`.drawing-hit [data-pick="${pick}"]`)
  if (found === null) throw new Error(`no hit element for ${pick}`)
  return found
}

describe('drawing sheet edit affordances', () => {
  it('opens a view card from a double-click on its edge', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const edge = (await waitForEdges(container)).getAttribute('data-pick')!
    expect(rowFor('Base view 1').classList.contains('editing')).toBe(false)
    clickEdge(hitPick(container, edge))
    fireEvent.doubleClick(hitPick(container, edge))
    await waitFor(() => expect(rowFor('Base view 1').classList.contains('editing')).toBe(true))
    expect(container.querySelector('.drawing-edit-panel')).not.toBeNull()
  })

  it('opens a note card with its text ready to type from a double-click', async () => {
    backend.content = drawingYamlWithViewAndNote()
    const { container } = renderEditor()
    await screen.findByText('Note 1')
    await waitFor(() => expect(container.querySelector('.drawing-hit [data-pick="n:n1"]')).not.toBeNull())
    fireEvent.doubleClick(hitPick(container, 'n:n1'))
    await waitFor(() => expect(rowFor('Note 1').classList.contains('editing')).toBe(true))
    await waitFor(() => expect(document.activeElement?.tagName).toBe('TEXTAREA'))
    expect((document.activeElement as HTMLTextAreaElement).value).toBe('DEBURR ALL EDGES')
  })

  it('opens the sheet card on the double-clicked title field', async () => {
    const { container } = renderEditor()
    await screen.findByText('Sheet 1')
    await waitFor(() => expect(container.querySelector('.drawing-hit [data-pick="t:s1:drawn_by"]')).not.toBeNull())
    fireEvent.doubleClick(hitPick(container, 't:s1:drawn_by'))
    await waitFor(() => expect(rowFor('Sheet 1').classList.contains('editing')).toBe(true))
    const panel = container.querySelector('.drawing-edit-panel') as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByLabelText('Drawn')))
  })

  it.each([
    ['a dimension', () => drawingYamlWithDimension(), 'd:d1'],
    ['a centre mark', () => drawingYamlWithCentreMark(), 'm:m1'],
    ['a note', () => drawingYamlWithViewAndNote(), 'n:n1'],
  ])('selects %s on a click without a card and opens it on a double-click', async (_name, yaml, pick) => {
    backend.content = yaml()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(container.querySelector(`.drawing-hit [data-pick="${pick}"]`)).not.toBeNull())
    const style = () => container.querySelector('svg style')?.textContent ?? ''
    const selected = `.drawing-visible [data-pick="${pick}"][fill="currentColor"]`

    clickEdge(hitPick(container, pick))
    expect(style()).toContain(selected)
    expect(editPanel()).toBeNull()

    doubleClickPick(() => hitPick(container, pick))
    await waitFor(() => expect(editPanel()).not.toBeNull())
    // The open card adds no colour of its own to the sheet.
    expect(style()).toContain(selected)
    expect(style()).toContain('var(--pick)')
    expect(style()).not.toContain('--mutation-light')
  })

  it('opens no card for a dimension text drag and closes the one it had', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(dimensionPick(container)?.closest('[data-group]')?.querySelector('text')?.textContent).toBe('40'))
    const svg = screen.getByRole('application')
    canvasRect(svg)
    const drag = () => {
      fireEvent(dimensionPick(container)!, mouse('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
      fireEvent(svg, mouse('pointermove', { clientX: 160, clientY: 100, buttons: 1 }))
      fireEvent(svg, mouse('pointerup', { clientX: 160, clientY: 100 }))
    }
    drag()
    expect(editPanel()).toBeNull()
    expect(anchorStub.opened!.history().undo.at(-1)).toBe('move dimension text')

    doubleClickPick(() => dimensionPick(container))
    await waitFor(() => expect(editPanel()).not.toBeNull())
    drag()
    expect(editPanel()).toBeNull()
  })

  it('keeps one edit transaction when an edited dimension is double-clicked', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    const session = anchorStub.opened!
    const openEdit = vi.spyOn(session, 'openEdit')
    doubleClickPick(() => dimensionPick(container))
    await waitFor(() => expect(container.querySelector('.drawing-edit-panel')).not.toBeNull())
    expect(openEdit).toHaveBeenCalledTimes(1)
    doubleClickPick(() => dimensionPick(container))
    expect(openEdit).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.drawing-edit-panel')).not.toBeNull()
  })

  it('ignores a double-click while a tool owns the clicks', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const edge = (await waitForEdges(container)).getAttribute('data-pick')!
    fireEvent.keyDown(window, { key: 'n' })
    await waitFor(() => expect(container.querySelector('.drawing-tool-hint')).not.toBeNull())
    fireEvent.doubleClick(hitPick(container, edge))
    expect(rowFor('Base view 1').classList.contains('editing')).toBe(false)
  })

  it('selects an unselected view on a right click and opens its menu', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const edge = (await waitForEdges(container)).getAttribute('data-pick')!
    expect(rowFor('Base view 1').classList.contains('selected')).toBe(false)
    rightClick(hitPick(container, edge))
    await waitFor(() => expect(rowFor('Base view 1').classList.contains('selected')).toBe(true))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map(item => item.getAttribute('aria-label') ?? item.textContent))
      .toEqual(['Edit', 'Open in new tab', 'Replace part', 'Duplicate', 'Rename', 'Hide', 'Delete'])

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }))
    await waitFor(() => expect(rowFor('Base view 1').classList.contains('editing')).toBe(true))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('hides a view from the sheet menu in one undo entry', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const edge = (await waitForEdges(container)).getAttribute('data-pick')!
    expect(screen.getByLabelText('Undo')).toBeDisabled()
    rightClick(hitPick(container, edge))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide' }))
    await waitFor(() => expect(rowFor('Base view 1').classList.contains('invisible')).toBe(true))
    expect(screen.getByLabelText('Undo')).not.toBeDisabled()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(rowFor('Base view 1').classList.contains('invisible')).toBe(false))
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('deletes a note from the sheet menu through the tree delete command', async () => {
    backend.content = drawingYamlWithViewAndNote()
    const { container } = renderEditor()
    await screen.findByText('Note 1')
    await waitFor(() => expect(container.querySelector('.drawing-hit [data-pick="n:n1"]')).not.toBeNull())
    rightClick(hitPick(container, 'n:n1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Note 1')).toBeNull())
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(await screen.findByText('Note 1')).toBeInTheDocument()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('gives a dimension Edit and Delete only on the sheet', async () => {
    backend.content = drawingYamlWithDimension()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitFor(() => expect(dimensionPick(container)).not.toBeNull())
    rightClick(dimensionPick(container)!)
    const menu = await screen.findByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map(item => item.getAttribute('aria-label') ?? item.textContent))
      .toEqual(['Edit', 'Delete'])
  })

  it('opens no menu on empty paper', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    await waitForEdges(container)
    rightClick(container.querySelector('.drawing-paper')!)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('drawing menu open and duplicate', () => {
  it('opens a projected view\'s root base view source in a new tab', async () => {
    backend.content = drawingYaml(true, 'asm-1', 'assembly')
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      renderEditor()
      await screen.findByText('Projected view 1')
      fireEvent.click(screen.getByLabelText('Projected view 1 options'))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in new tab' }))
      expect(open).toHaveBeenCalledWith('/workspaces/ws/entries/asm-1', '_blank')
      expect(screen.queryByRole('menu')).toBeNull()
    } finally {
      open.mockRestore()
    }
  })

  const sourceOf = (id: string) => {
    const view = anchorStub.opened!.doc().features.find(feature => feature.id === id)
    return view?.kind === 'base_view' ? view.base_view.source : undefined
  }

  it('replaces the root source from a projected view\'s row in one undo entry', async () => {
    backend.content = drawingYaml(true)
    installSession('part-1', [{ id: 'part-2', name: 'Shaft', docKind: 'part', text: PART_TEXT }])
    renderEditor()
    await screen.findByText('Projected view 1')
    const execute = vi.spyOn(anchorStub.opened!, 'execute')

    fireEvent.click(screen.getByLabelText('Projected view 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Replace part' }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Replace part' })).toBeInTheDocument()
    const tile = (name: string) => screen.getByText(name).closest('button')!
    await waitFor(() => expect(tile('Bracket')).toHaveClass('selected'))
    fireEvent.click(tile('Shaft'))
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))

    await waitFor(() => expect(sourceOf('v1')).toEqual({ doc_id: 'part-2', kind: 'part' }))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(anchorStub.opened!.history().undo).toHaveLength(1)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(sourceOf('v1')).toEqual({ doc_id: 'part-1', kind: 'part' }))
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('writes nothing when the document the view already draws is confirmed', async () => {
    backend.content = drawingYaml(true)
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    const edge = (await waitForEdges(container)).getAttribute('data-pick')!
    const execute = vi.spyOn(anchorStub.opened!, 'execute')

    rightClick(hitPick(container, edge))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Replace part' }))
    await waitFor(() => expect(screen.getByText('Bracket').closest('button')).toHaveClass('selected'))
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull())
    expect(execute).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('titles the picker Replace assembly for an assembly source', async () => {
    backend.content = drawingYaml(true, 'asm-1', 'assembly')
    installSession('part-1', [{ id: 'asm-1', name: 'Gearbox', docKind: 'assembly', text: ASSEMBLY_TEXT }])
    renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.click(screen.getByLabelText('Base view 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Replace assembly' }))
    expect(screen.getByRole('heading', { name: 'Replace assembly' })).toBeInTheDocument()
  })

  it('commits an open card first, so the replacement is its own undo entry', async () => {
    backend.content = drawingYaml(true)
    installSession('part-1', [{ id: 'part-2', name: 'Shaft', docKind: 'part', text: PART_TEXT }])
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(within(panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:2' }))

    fireEvent.click(screen.getByLabelText('Projected view 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Replace part' }))
    expect(container.querySelector('.drawing-edit-panel')).toBeNull()
    fireEvent.click(screen.getByText('Shaft').closest('button')!)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await waitFor(() => expect(sourceOf('v1')?.doc_id).toBe('part-2'))
    expect(anchorStub.opened!.history().undo).toHaveLength(2)

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(sourceOf('v1')?.doc_id).toBe('part-1'))
    const view = anchorStub.opened!.doc().features.find(feature => feature.id === 'v1')
    expect(view?.kind === 'base_view' && view.base_view.scale).toEqual([1, 2])
  })

  it('duplicates a base view as one undo entry, then selects and edits the copy', async () => {
    backend.content = drawingYaml(true)
    renderEditor()
    await screen.findByText('Base view 1')
    const session = anchorStub.opened!
    const execute = vi.spyOn(session, 'execute')
    fireEvent.click(screen.getByLabelText('Base view 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    expect(execute).toHaveBeenCalledWith({ type: 'duplicate_feature', target: '@v1', offset: [20, -20] })

    const row = await waitFor(() => rowFor('Base view 2'))
    await waitFor(() => expect(row.classList.contains('editing')).toBe(true))
    expect(row.classList.contains('selected')).toBe(true)
    // Children are not copied: still exactly one projected view.
    expect(session.doc().features.filter(feature => feature.kind === 'projected_view')).toHaveLength(1)
    const copied = session.doc().features.find(feature => feature.kind === 'base_view' && feature.id !== 'v1')
    expect(copied?.kind === 'base_view' && copied.base_view.at).toEqual([180, 160])

    // Leaving the untouched card records nothing, so one undo removes the copy.
    fireEvent.click(within(row).getByRole('button', { name: /cancel/i }))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(() => rowFor('Base view 2')).toThrow())
    expect(screen.getByLabelText('Undo')).toBeDisabled()
  })

  it('commits a card open on another feature before duplicating', async () => {
    backend.content = drawingYamlWithViewAndNote()
    const { container } = renderEditor()
    await screen.findByText('Base view 1')
    fireEvent.doubleClick(screen.getByText('Base view 1'))
    const panel = await waitFor(() => {
      const found = container.querySelector('.drawing-edit-panel')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.click(within(panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:2' }))
    await waitFor(() => expect(within(panel).getByRole('combobox', { name: 'Scale' }).textContent).toContain('1:2'))

    fireEvent.click(screen.getByLabelText('Note 1 options'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    const copyRow = await waitFor(() => rowFor('Note 2'))
    await waitFor(() => expect(copyRow.classList.contains('editing')).toBe(true))
    fireEvent.click(within(copyRow).getByRole('button', { name: /cancel/i }))

    // The scale edit committed first, then the copy: one undo takes the copy
    // and keeps the scale, a second rewinds the scale.
    const session = anchorStub.opened!
    const scaleOf = () => {
      const view = session.doc().features.find(feature => feature.id === 'v1')
      return view?.kind === 'base_view' ? view.base_view.scale : undefined
    }
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(() => rowFor('Note 2')).toThrow())
    expect(scaleOf()).toEqual([1, 2])
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(scaleOf()).toBeUndefined())
  })
})
