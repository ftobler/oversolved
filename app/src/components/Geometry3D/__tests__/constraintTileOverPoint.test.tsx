import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import type * as THREE from 'three'
import type { Sketch, Constraints } from '@/types/cad'
import { IdPipeline, SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, FACE_LAYER_NAME } from '@/picking'
import { setLivePipeline } from '@/picking/IdPipelineContext'
import { IdImage } from '@/picking/__tests__/pickCanvasHarness'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { initializeTools } from '@/tools'

// Report 20261227_2124: with a line selected, the tiles of one of its joints lay
// on the line's other end in a slanted view, and the point could be neither
// hovered nor clicked. The tile runs against the real dispatcher and the real
// resolver over a painted ID image; only the drei projection is mocked.

installPointerEventStub('mouse')

vi.mock('@react-three/fiber', () => ({ useThree: () => ({}) }))
vi.mock('@react-three/drei', () => ({
  Html: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/utils/geometry/sketchHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/geometry/sketchHelpers')>()),
  getIconUrl: (kind: string) => (kind.startsWith('symbol_') ? `/icons/${kind}.svg` : undefined),
}))

import { ConstraintOverlays } from '@/components/Geometry3D/Constraints'
import { tileHandedOn } from '@/components/Viewport/idDispatch/tilePointRoute'
import { PART_EDITOR_CONSUMED_LAYERS, useIdBufferPointerDispatch } from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'

const LINE = 'entity:S1:line1'
const END = 'vertex:S1:line1:start'
const TILE = 'constraint:S1:c1'
const POINT = { clientX: 100, clientY: 100 }
const NEAR = { clientX: 104, clientY: 100 }  // inside the 5 px reach
const OFF_POINT = { clientX: 110, clientY: 100 }  // on the tile, past the reach; the line runs here
const ON_FACE = { clientX: 100, clientY: 112 }
const MOUSE = { pointerId: 1, isPrimary: true, pointerType: 'mouse' }

const sketch = { line1: { start: [0, 0], end: [10, 0] } } as unknown as Sketch
const constraints = {
  c1: { render: { kind: 'symbol_midpoint', at: [10, 0], entities: ['line1'] }, residual: 0 },
} as unknown as Constraints

let pipeline: IdPipeline
let canvas: HTMLCanvasElement
let image: IdImage
const pane = {
  down: vi.fn<(target: EventTarget, button: number) => void>(),
  up: vi.fn<(target: EventTarget, button: number) => void>(),
  menu: vi.fn(),
}

function Pane({ onTileMenu }: { onTileMenu: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { host.current!.append(canvas) }, [])
  const glRef = useRef({ ...imageRenderer, domElement: canvas } as unknown as THREE.WebGLRenderer)
  useIdBufferPointerDispatch({ glRef, consumedLayers: PART_EDITOR_CONSUMED_LAYERS })
  return (
    <div
      onPointerDown={e => pane.down(e.target, e.button)}
      onPointerUp={e => pane.up(e.target, e.button)}
      onContextMenu={e => { e.preventDefault(); pane.menu() }}
    >
      <div ref={host} />
      <ConstraintOverlays constraints={constraints} sketch={sketch} extent={10} featureId="S1" onSelectionContextMenu={onTileMenu} />
    </div>
  )
}

let imageRenderer: THREE.WebGLRenderer

function renderPane(onTileMenu = vi.fn()) {
  const view = render(<Pane onTileMenu={onTileMenu} />)
  return { tile: view.getByRole('button'), view, onTileMenu }
}

const store = () => useSketchEditorStore.getState()

async function settleHover() {
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    await Promise.resolve()
  })
}

async function moveOnTile(tile: HTMLElement, at: { clientX: number; clientY: number }) {
  fireEvent.pointerMove(tile, { ...MOUSE, ...at })
  fireEvent.mouseEnter(tile, at)
  await settleHover()
}

function clickTile(tile: HTMLElement, at: { clientX: number; clientY: number }) {
  fireEvent.pointerDown(tile, { ...MOUSE, ...at, button: 0, buttons: 1 })
  fireEvent.pointerUp(tile, { ...MOUSE, ...at, button: 0 })
  fireEvent.click(tile, { ...at, button: 0 })
}

beforeEach(() => {
  initializeTools()  // the drag tool arms a point drag
  canvas = document.createElement('canvas')
  canvas.width = 200
  canvas.height = 200
  canvas.getBoundingClientRect = () => ({
    x: 0, y: 0, top: 0, left: 0, right: 200, bottom: 200, width: 200, height: 200, toJSON: () => ({}),
  })
  pipeline = new IdPipeline({ width: 200, height: 200 })
  image = new IdImage(200, 200)
  const face = pipeline.registry.allocate(FACE_LAYER_NAME, '@face')
  const line = pipeline.registry.allocate(SKETCH_ENTITY_LAYER_NAME, LINE)
  const end = pipeline.registry.allocate(SKETCH_VERTEX_LAYER_NAME, END)
  image.disc(100, 115, 6, face).line(100, 100, 180, 100, line).mark(100, 100, end)
  imageRenderer = image.renderer()
  pipeline.target.markClean()
  setLivePipeline(pipeline)
  for (const spy of Object.values(pane)) spy.mockClear()
  useEditorState.setState({
    activeTool: null, drag: null, dragPending: null, activeFeatureId: 'S1',
    normalSelection: new Set([LINE]),  // what keeps the tile up
    hoveredSelectionId: null, hoveredVertexId: null, hoveredVertexPosition: null,
    hoveredConstraintEntityIds: new Set(),
  })
  useSketchUiStore.setState({ showConstraintTiles: true })
})

afterEach(() => {
  cleanup()
  setLivePipeline(null)
  pipeline.dispose()
})

describe('constraint tile over a sketch point', () => {
  it.each([['on the point', POINT], ['within its reach', NEAR]])('hover and click %s go to the point', async (_name, at) => {
    const { tile } = renderPane()
    await moveOnTile(tile, at)
    expect(store().hoveredVertexId).toBe(END)
    expect(store().hoveredConstraintEntityIds.size).toBe(0)
    expect(tile.style.background).toBe('transparent')

    clickTile(tile, at)
    expect(store().normalSelection.has(END)).toBe(true)
    expect(store().normalSelection.has(TILE)).toBe(false)
  })

  it('lights the point when the tile appears below a resting pointer, which sends no move', async () => {
    const { tile } = renderPane()
    fireEvent.mouseEnter(tile, POINT)
    await settleHover()
    expect(store().hoveredVertexId).toBe(END)
    expect(tile.style.background).toBe('transparent')
  })

  it('names the tile on the handed-on hover when the pointer comes from the canvas', () => {
    // React builds this mouseenter from the canvas' own mouseout, so the native
    // event's target is the canvas, not the tile. The pick readout needs the tile.
    const { tile } = renderPane()
    const from: (Element | null)[] = []
    canvas.addEventListener('pointermove', e => { from.push(tileHandedOn(e)) })
    fireEvent.mouseOut(canvas, { relatedTarget: tile, ...POINT })
    expect(from).toEqual([tile])
  })

  it.each([['over the line', OFF_POINT], ['over a face', ON_FACE]])('past the reach, %s, the tile keeps hover and click', async (_name, at) => {
    const { tile } = renderPane()
    await moveOnTile(tile, at)
    expect(store().hoveredVertexId).toBeNull()
    expect(store().hoveredSelectionId).toBeNull()
    expect([...store().hoveredConstraintEntityIds]).toEqual(['line1'])

    clickTile(tile, at)
    expect([...store().normalSelection]).toEqual([TILE])
  })

  it('hands the highlight over both ways inside one tile, and drops it on leaving', async () => {
    const { tile } = renderPane()
    await moveOnTile(tile, OFF_POINT)
    fireEvent.pointerMove(tile, { ...MOUSE, ...POINT })
    await settleHover()
    expect(store().hoveredVertexId).toBe(END)
    expect(store().hoveredConstraintEntityIds.size).toBe(0)

    fireEvent.pointerMove(tile, { ...MOUSE, ...OFF_POINT })
    expect(store().hoveredVertexId).toBeNull()
    expect([...store().hoveredConstraintEntityIds]).toEqual(['line1'])

    fireEvent.pointerMove(tile, { ...MOUSE, ...POINT })
    await settleHover()
    fireEvent.pointerLeave(tile, MOUSE)
    fireEvent.mouseLeave(tile)
    expect(store().hoveredVertexId).toBeNull()
    expect(store().hoveredConstraintEntityIds.size).toBe(0)
  })

  it('starts the drag of the point, and the gesture stays the point\'s past its reach', () => {
    const { tile } = renderPane()
    fireEvent.pointerDown(tile, { ...MOUSE, ...POINT, button: 0, buttons: 1 })
    expect(store().dragPending).toMatchObject({ type: 'vertex', entityId: 'line1', vertexKey: 'start' })
    expect(pane.down).toHaveBeenCalledTimes(1)
    expect(pane.down).toHaveBeenCalledWith(canvas, 0)

    // The drag listens on the window and must see the one handed-on move.
    const seen: EventTarget[] = []
    const onMove = (e: Event) => { seen.push(e.target!) }
    window.addEventListener('pointermove', onMove)
    fireEvent.pointerMove(tile, { ...MOUSE, ...OFF_POINT, buttons: 1 })
    window.removeEventListener('pointermove', onMove)
    expect(seen).toEqual([canvas])
  })

  it('a press on the tile stays the tile\'s when it slides onto the point', () => {
    const { tile } = renderPane()
    fireEvent.pointerDown(tile, { ...MOUSE, ...OFF_POINT, button: 0, buttons: 1 })
    fireEvent.pointerMove(tile, { ...MOUSE, ...POINT, buttons: 1 })
    fireEvent.pointerUp(tile, { ...MOUSE, ...POINT, button: 0 })
    fireEvent.click(tile, { ...POINT, button: 0 })
    expect([...store().normalSelection]).toEqual([TILE])
    expect(pane.down).not.toHaveBeenCalled()
  })

  it('right-click on the point is the pane\'s, elsewhere the tile\'s', () => {
    const { tile, onTileMenu } = renderPane()
    const rightClick = (at: { clientX: number; clientY: number }) => {
      fireEvent.pointerDown(tile, { ...MOUSE, ...at, button: 2, buttons: 2 })
      const passed = fireEvent.contextMenu(tile, { ...at, button: 2 })
      fireEvent.pointerUp(tile, { ...MOUSE, ...at, button: 2 })
      return passed
    }
    expect(rightClick(POINT)).toBe(false)  // the platform menu stays away
    expect(pane.down).toHaveBeenCalledWith(canvas, 2)
    expect(pane.up).toHaveBeenCalledWith(canvas, 2)
    expect(pane.menu).toHaveBeenCalledTimes(1)
    expect(onTileMenu).not.toHaveBeenCalled()
    expect(store().normalSelection.has(TILE)).toBe(false)

    rightClick(OFF_POINT)
    expect(onTileMenu).toHaveBeenCalledTimes(1)
    expect(store().normalSelection.has(TILE)).toBe(true)
  })

  it('a touch press on the point reaches the pane, whose hold opens the menu, not the tile\'s', () => {
    vi.useFakeTimers()
    try {
      const { tile, onTileMenu } = renderPane()
      const touch = { ...MOUSE, pointerType: 'touch', ...POINT, button: 0 }
      fireEvent.pointerDown(tile, touch)
      act(() => { vi.advanceTimersByTime(1000) })
      fireEvent.pointerUp(tile, touch)
      expect(pane.down).toHaveBeenCalledWith(canvas, 0)
      expect(pane.up).toHaveBeenCalledWith(canvas, 0)
      expect(onTileMenu).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a drawing tool gets its press on the covered point too', () => {
    const { tile } = renderPane()
    act(() => { useEditorState.setState({ activeTool: 'line' }) })
    fireEvent.pointerDown(tile, { ...MOUSE, ...POINT, button: 0, buttons: 1 })
    expect(pane.down).toHaveBeenCalledWith(canvas, 0)
  })

  it('a tile over a shared corner still hands the pixel to the canonical group anchor', async () => {
    const ALIAS = 'vertex:S1:line2:end'
    pipeline.sketchVertexLayer.registerPart({
      partKey: 'S1',
      vertices: [[0, 0, 0], [0, 0, 0]],
      vertexQueries: [END, ALIAS],
    })
    const aliasId = pipeline.registry.lookupKey(SKETCH_VERTEX_LAYER_NAME, ALIAS)!
    image.mark(100, 100, aliasId)
    pipeline.target.markClean()
    const { tile } = renderPane()
    await moveOnTile(tile, POINT)
    expect(store().hoveredVertexId).toBe(END)
    expect(tile.style.background).toBe('transparent')
    clickTile(tile, POINT)
    expect([...store().normalSelection].sort()).toEqual([END, LINE].sort())
    expect(store().normalSelection.has(ALIAS)).toBe(false)
  })

  it('a buffer in rebuild keeps the last answer instead of flipping to the tile', async () => {
    const { tile } = renderPane()
    await moveOnTile(tile, POINT)
    pipeline.markDirty()
    fireEvent.pointerMove(tile, { ...MOUSE, ...POINT })
    expect(store().hoveredConstraintEntityIds.size).toBe(0)
    clickTile(tile, POINT)
    expect(store().normalSelection.has(TILE)).toBe(false)
  })
})
