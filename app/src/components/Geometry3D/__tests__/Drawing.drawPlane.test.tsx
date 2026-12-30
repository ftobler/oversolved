import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'
import * as THREE from 'three'
import { useSketchEditorStore, setSketchCallback } from '@/stores/sketchEditorStore'
import { toolRegistry } from '@/registry/toolRegistry'
import type { Tool } from '@/registry/toolRegistry'
import { takeDrawToolClickConsumed } from '@/components/Viewport/idDispatch/drawToolClickGuard'
import { sketchFrame } from '@/utils/geometry/sketchFrame'
import { planeRotationFromTransform } from '@/components/Geometry3D/utils'

/**
 * DrawPlane owns two seams: the window-level hover that projects the cursor onto
 * the sketch plane, and the mesh pointer-down that commits a drawing-tool click.
 * The commit resolves the id buffer at the click pixel rather than trusting the
 * async hover (#274: a lagging hover made edge picks flaky) and fails loud when
 * the ray never meets the plane. Both are interaction contracts, pinned here at
 * the component seam.
 *
 * The projection is mocked to state the world hit directly; the real
 * sanitizePointerEvent maps it through an identity group, so an off-plane z is
 * still exercised through the real guard.
 */

const proj = vi.hoisted(() => ({ point: null as { x: number; y: number; z: number } | null, calls: 0 }))
vi.mock('@/components/Geometry3D/dragMathPlane', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Geometry3D/dragMathPlane')>()
  return {
    ...actual,
    projectCursorToSketchPlane: () => {
      proj.calls++
      return proj.point
        ? ({ x: proj.point.x, y: proj.point.y, z: proj.point.z } as unknown as THREE.Vector3)
        : null
    },
  }
})

const pick = vi.hoisted(() => ({ hit: null as { entityKey: string; layer?: string } | null, calls: 0 }))
vi.mock('@/components/Viewport/idDispatch/useIdBufferPointerDispatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Viewport/idDispatch/useIdBufferPointerDispatch')>()
  return { ...actual, resolvePickAtEvent: () => { pick.calls++; return pick.hit } }
})

const loud = vi.hoisted(() => ({ messages: [] as string[] }))
vi.mock('@/stores/stateInvariants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/stateInvariants')>()
  return { ...actual, failLoud: (message: string) => { loud.messages.push(message) } }
})

const r3f = vi.hoisted(() => ({ camera: null as unknown, canvas: null as unknown }))
vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: r3f.camera, gl: { domElement: r3f.canvas } }),
}))
vi.mock('@react-three/drei', () => ({ Line: () => null }))
vi.mock('@/components/Geometry3D/VertexDots', () => ({ Dot: () => null }))
vi.mock('@/components/Geometry3D/dimensions', () => ({ DashedLine: () => null }))
// The effect itself needs a live camera; record the cursor it is handed instead,
// which is where the tool decides whether the alignment guide exists at all.
const align = vi.hoisted(() => ({ cursors: [] as unknown[] }))
vi.mock('@/components/interaction/useAlignmentSnapEffect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/interaction/useAlignmentSnapEffect')>()
  return { ...actual, useAlignmentSnapEffect: (cursor: unknown) => { align.cursors.push(cursor) } }
})

import { DrawPlane } from '@/components/Geometry3D/Drawing'
import { createDrawingTool } from '@/tools/DrawingTool'
import { useEditorState } from '@/hooks/useEditorState'
import { SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME } from '@/picking/layerNames'
import type { Mutation } from '@/types/cad'

function makeCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.getBoundingClientRect = () => ({
    x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 600, width: 800, height: 600,
    toJSON() { return {} },
  })
  return c
}

const groupRef = { current: new THREE.Group() }

function move(clientX: number, clientY: number, buttons = 0): void {
  act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY, buttons })) })
}

// A window-level press, the path DrawPlane listens on for the placement point.
function press(clientX: number, clientY: number, button = 0): void {
  act(() => { window.dispatchEvent(new MouseEvent('pointerdown', { clientX, clientY, buttons: 1, button })) })
}

// A real pointerdown carrying clientX: testing-library's synthetic pointer event
// does not populate clientX under jsdom, and the commit handler reads it.
function clickDrawMesh(el: Element, clientX = 100, clientY = 100, button = 0): void {
  act(() => { el.dispatchEvent(new MouseEvent('pointerdown', { clientX, clientY, bubbles: true, button })) })
}

function doubleClickDrawMesh(el: Element, clientX = 100, clientY = 100): void {
  act(() => { el.dispatchEvent(new MouseEvent('dblclick', { clientX, clientY, bubbles: true, button: 0 })) })
}

function stubTool(
  id: string,
  onPointerDown?: Tool['handlers']['onPointerDown'],
  category: Tool['category'] = 'drawing',
): Tool {
  return {
    id: id as Tool['id'], label: id, category,
    activate() {}, deactivate() {},
    handlers: onPointerDown ? { onPointerDown } : {},
  }
}

beforeEach(() => {
  toolRegistry.reset()
  takeDrawToolClickConsumed()
  setSketchCallback('onMutation', null)
  setSketchCallback('onMutationBatch', null)
  proj.point = null
  proj.calls = 0
  pick.hit = null
  pick.calls = 0
  loud.messages.length = 0
  align.cursors.length = 0
  r3f.camera = new THREE.OrthographicCamera(-10, 10, 10, -10, -100, 100)
  r3f.canvas = makeCanvas()
  useEditorState.setState({
    activeTool: null,
    activeFeatureId: 'S1',
    drawPoints: [],
    drawHover: null,
    drawConstruction: false,
    dimensionPicks: [],
    dimensionCursorWorld: null,
    hoveredSelectionId: null,
    hoveredVertexId: null,
    hoveredVertexPosition: null,
    hoveredSnapKind: null,
    normalSelection: new Set(),
    isPointerDown: false,
    modeStack: [],
  })
})

describe('DrawPlane alignment guide', () => {
  // The rectangles keep the raw cursor when an axis snap is active, so their
  // guide would be a false promise: the effect gets no cursor and shows
  // nothing. The n-gon honours it on the centre-to-corner spoke.
  it.each(['rect', 'center_rect'])('%s hands the alignment effect no cursor', (tool) => {
    toolRegistry.register(stubTool(tool))
    useEditorState.setState({
    activeTool: tool as Tool['id'],
    drawPoints: [[0, 0]],
    drawHover: [4, 1],
  })
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    expect(align.cursors.length).toBeGreaterThan(0)
    expect(align.cursors.every(c => c === null)).toBe(true)
  })

  it.each(['line', 'ngon'])('%s hands the alignment effect the draw hover', (tool) => {
    toolRegistry.register(stubTool(tool))
    useEditorState.setState({
    activeTool: tool as Tool['id'],
    drawPoints: [[0, 0]],
    drawHover: [4, 1],
  })
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    expect(align.cursors.at(-1)).toEqual([4, 1])
  })

  it('a named vertex hands the alignment effect no cursor', () => {
    // The commit lets the vertex beat the axis, so an alignment guide would
    // promise a snap the click never makes.
    toolRegistry.register(stubTool('line'))
    useEditorState.setState({
      activeTool: 'line',
      drawPoints: [[0, 0]],
      drawHover: [4, 1],
      hoveredVertexId: 'vertex:S1:V1:end',
      hoveredSnapKind: 'vertex',
    })
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    expect(align.cursors.length).toBeGreaterThan(0)
    expect(align.cursors.every(c => c === null)).toBe(true)
  })
})

describe('DrawPlane press alignment snap', () => {
  // A touch press (or a click with no move before it) never runs the hover
  // effect, so the press itself must resolve the axis from its own pixel
  // instead of reading a missing or stale store snap.
  it.each([
    { tool: 'line', first: [0, 0] as [number, number], second: [10, 0.05] as [number, number] },
    { tool: 'ngon', first: [0, 0] as [number, number], second: [8, 1] as [number, number] },
  ])('$tool snaps to the axis without a move before the press', ({ tool, first, second }) => {
    toolRegistry.register(createDrawingTool({ entityKind: tool as Tool['id'], paramCount: 4 }))
    const onMutation = vi.fn()
    const onMutationBatch = vi.fn()
    setSketchCallback('onMutation', onMutation)
    setSketchCallback('onMutationBatch', onMutationBatch)
    useEditorState.setState({
      activeTool: tool as Tool['id'],
      modeStack: [`tool:${tool}`],
      drawPoints: [],
      drawSnapRefs: [],
      drawHover: null,
      alignmentSnapPoint: null,
      alignmentSnapKind: null,
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
      hoveredSelectionId: null,
    })
    const { container } = render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)
    const mesh = container.querySelector('mesh')!

    act(() => {
      pick.hit = null
      proj.point = { x: first[0], y: first[1], z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })
    act(() => {
      pick.hit = null
      proj.point = { x: second[0], y: second[1], z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 101, clientY: 101, bubbles: true, button: 0 }))
    })

    expect(onMutation).not.toHaveBeenCalled()
    expect(onMutationBatch).toHaveBeenCalledOnce()
    const ms = onMutationBatch.mock.calls[0][0] as Mutation[]
    expect(ms[0].type).toBe(tool === 'line' ? 'add_entity' : 'add_ngon')
    expect(ms[1]).toMatchObject({ type: 'add_constraint', kind: 'horizontal' })
    const corner = ms[0].type === 'add_entity'
      ? [ms[0].params[2], ms[0].params[3]]
      : ms[0].type === 'add_ngon'
        ? ms[0].corner
        : null
    expect(corner).toEqual([second[0], 0])
  })
})

describe('DrawPlane hover projection', () => {
  it('stores the projected local point while a drawing tool is armed', () => {
    toolRegistry.register(stubTool('line'))
    useEditorState.setState({
    activeTool: 'line',
  })
    proj.point = { x: 2, y: 3, z: 0 }
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    move(100, 100)

    expect(useSketchEditorStore.getState().drawHover).toEqual([2, 3])
  })

  it('does not write hover from a non-active sketch plane', () => {
    // Every visible sketch mounts a DrawPlane and attaches the window listener.
    // An inactive sketch projects the cursor onto ITS plane, so it must not
    // overwrite the hover the active sketch's plane owns.
    toolRegistry.register(stubTool('line'))
    useEditorState.setState({
    activeTool: 'line',
  })
    proj.point = { x: 2, y: 3, z: 0 }
    render(<DrawPlane featureId="S1" activeFeatureId="S2" sketchGroupRef={groupRef} />)

    move(100, 100)

    expect(useSketchEditorStore.getState().drawHover).toBeNull()
  })

  it('clears the hover while a non-primary button is held', () => {
    toolRegistry.register(stubTool('line'))
    useEditorState.setState({
    activeTool: 'line',
    drawHover: [9, 9],
  })
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    move(100, 100, 2)

    expect(useSketchEditorStore.getState().drawHover).toBeNull()
  })

  it('clears the hover and the dimension cursor when the ray misses the plane', () => {
    toolRegistry.register(stubTool('dimension'))
    useEditorState.setState({
    activeTool: 'dimension',
    drawHover: [9, 9],
    dimensionPicks: [{ kind: 'vertex' } as never],
    dimensionCursorWorld: [1, 1],
  })
    proj.point = null
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    move(100, 100)

    const s = useSketchEditorStore.getState()
    expect(s.drawHover).toBeNull()
    expect(s.dimensionCursorWorld).toBeNull()
  })

  it('mirrors the cursor for an open dimension placement gesture', () => {
    toolRegistry.register(stubTool('dimension'))
    useEditorState.setState({
    activeTool: 'dimension',
    dimensionPicks: [{ kind: 'vertex' } as never],
  })
    proj.point = { x: 7, y: 8, z: 0 }
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    move(100, 100)

    expect(useSketchEditorStore.getState().dimensionCursorWorld).toEqual([7, 8])
  })

  it('records the dimension cursor before the first pick lands', () => {
    // The moves that bring the cursor to the line happen while no pick is
    // settled yet. Gating the record on picks would leave the store null at
    // the moment the first pick arrives, and nothing would refresh it.
    toolRegistry.register(stubTool('dimension', undefined, 'dimension'))
    useEditorState.setState({
    activeTool: 'dimension',
    dimensionPicks: [],
  })
    proj.point = { x: 7, y: 8, z: 0 }
    render(<DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />)

    move(100, 100)

    expect(useSketchEditorStore.getState().dimensionCursorWorld).toEqual([7, 8])
  })

  it('records the press point for a placement click that never moved', () => {
    // The reported bug: pick the line, then click to place without moving. The
    // click is the placement point, so the press has to record it; waiting for
    // a pointermove left the finalize with no pos and the label at the
    // renderer's default offset.
    toolRegistry.register(stubTool('dimension', undefined, 'dimension'))
    useEditorState.setState({
    activeTool: 'dimension',
    dimensionPicks: [{ kind: 'line' } as never],
  })
    proj.point = { x: 3, y: 4, z: 0 }
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )

    clickDrawMesh(container.querySelector('mesh')!, 200, 300)

    expect(useSketchEditorStore.getState().dimensionCursorWorld).toEqual([3, 4])
  })

  it('does not record a press point from a non-active sketch plane', () => {
    toolRegistry.register(stubTool('dimension', undefined, 'dimension'))
    useEditorState.setState({
    activeTool: 'dimension',
    dimensionPicks: [{ kind: 'line' } as never],
  })
    proj.point = { x: 3, y: 4, z: 0 }
    render(<DrawPlane featureId="S1" activeFeatureId="S2" sketchGroupRef={groupRef} />)

    press(200, 300)

    expect(useSketchEditorStore.getState().dimensionCursorWorld).toBeNull()
  })
})

describe('DrawPlane commit click', () => {
  it('resolves the project pick at the click pixel instead of the stale hover', () => {
    const onPointerDown = vi.fn()
    toolRegistry.register(stubTool('project', onPointerDown))
    useEditorState.setState({
    activeTool: 'project',
    hoveredSelectionId: 'stale-hover',
  })
    pick.hit = { entityKey: 'edge@fresh' }
    proj.point = { x: 4, y: 5, z: 0 }
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )

    clickDrawMesh(container.querySelector('mesh')!)

    expect(pick.calls).toBe(1)
    expect(onPointerDown).toHaveBeenCalledTimes(1)
    const context = onPointerDown.mock.calls[0][2]
    expect(context.hoveredSelectionId).toBe('edge@fresh')
    expect(context.drawPoints).toEqual([])
    // Every drawing tool claims the click so the canvas does not also toggle
    // selection on the entity the gesture just acted on.
    expect(takeDrawToolClickConsumed()).toBe(true)
  })

  it('lowers a foreign sketch line and endpoint from the press hit into one projection each', () => {
    // DrawPlane seam, not a full page flow. Two halves meet here: the press
    // pixel resolves to A's composite id, and the real project tool is handed
    // the other-sketches geometry, so a line and an endpoint each land one live
    // projection on B. That the ids exist to be hit at all is pinned by
    // Geometry3D.projectPickRegistration (the registration gate); the lowering
    // itself by projectSelection.test.ts and the drawLogic project cases.
    toolRegistry.register(createDrawingTool({ entityKind: 'project', paramCount: 4 }))
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    useEditorState.setState({
      activeTool: 'project',
      activeFeatureId: 'B',
      modeStack: ['tool:project'],
      hoveredSelectionId: null,
    })
    const otherSketches = {
      A: { L1: { start: [0, 0], end: [10, 0] } },
    } as unknown as Record<string, import('@/types/cad').Sketch>
    const { container } = render(
      <DrawPlane featureId="B" activeFeatureId="B" sketch={{}} otherSketches={otherSketches} sketchGroupRef={groupRef} />,
    )
    const mesh = container.querySelector('mesh')!
    proj.point = { x: 4, y: 5, z: 0 }

    act(() => {
      pick.hit = { layer: SKETCH_ENTITY_LAYER_NAME, entityKey: 'entity:A:L1' }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })

    expect(onMutation).toHaveBeenCalledOnce()
    expect(onMutation).toHaveBeenCalledWith({
      type: 'add_projected_entity', featureId: 'B', kind: 'line', source: '@A/L1',
    })
    onMutation.mockClear()

    act(() => {
      pick.hit = { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:A:L1:end' }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 101, clientY: 101, bubbles: true, button: 0 }))
    })

    expect(onMutation).toHaveBeenCalledOnce()
    expect(onMutation).toHaveBeenCalledWith({
      type: 'add_projected_entity', featureId: 'B', kind: 'point', source: '@A/L1/end',
    })
  })

  it('resolves the press pixel for every drawing tool, not only project', () => {
    // The async hover lags a frame and can name a different pixel's hit. Every
    // draw tool now reads the pixel it was pressed on; the hover survives only
    // for the preview.
    const onPointerDown = vi.fn()
    toolRegistry.register(stubTool('line', onPointerDown))
    useEditorState.setState({
    activeTool: 'line',
    hoveredSelectionId: 'entity:S1:STALE',
  })
    pick.hit = { layer: SKETCH_ENTITY_LAYER_NAME, entityKey: 'entity:S1:L2' }
    proj.point = { x: 4, y: 5, z: 0 }
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )

    clickDrawMesh(container.querySelector('mesh')!)

    expect(pick.calls).toBe(1)
    expect(onPointerDown.mock.calls[0][2].hoveredSelectionId).toBe('entity:S1:L2')
  })

  it('does not fall back to the async hover when the press pixel resolves nothing', () => {
    const onPointerDown = vi.fn()
    toolRegistry.register(stubTool('line', onPointerDown))
    useEditorState.setState({
    activeTool: 'line',
    hoveredVertexId: 'vertex:S1:L1:end',
    hoveredVertexPosition: [10, 0],
    hoveredSnapKind: 'vertex',
    hoveredSelectionId: 'entity:S1:L1',
  })
    pick.hit = null
    proj.point = { x: 4, y: 5, z: 0 }
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )

    clickDrawMesh(container.querySelector('mesh')!)

    const context = onPointerDown.mock.calls[0][2]
    expect(context.hoveredVertexId).toBeNull()
    expect(context.hoveredVertexPosition).toBeNull()
    expect(context.hoveredSelectionId).toBeNull()
  })

  it('reads the store and the press pixel at click time, not the last render', () => {
    // Both clicks land inside one act scope, so React flushes no re-render
    // between them and the second handler still carries the first render's
    // closures. It must see the point the first click wrote, and the pixel the
    // press resolved now, or a line restarts instead of continuing (and snaps
    // to an earlier pixel's hit).
    const seen: { drawPoints: unknown; hoveredVertexId: unknown }[] = []
    toolRegistry.register(stubTool('line', (_e, pt, ctx) => {
      const c = ctx as import('@/tools/DrawingTool').DrawingToolContext
      seen.push({ drawPoints: c.drawPoints, hoveredVertexId: c.hoveredVertexId })
      c.setDrawPoints([...c.drawPoints, [pt[0], pt[1]]])
      return null
    }))
    useEditorState.setState({
    activeTool: 'line',
  })
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )
    const mesh = container.querySelector('mesh')!

    act(() => {
      proj.point = { x: 1, y: 0, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
      pick.hit = { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S1:V1:end' }
      proj.point = { x: 6, y: 0, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })

    expect(seen).toEqual([
      { drawPoints: [], hoveredVertexId: null },
      { drawPoints: [[1, 0]], hoveredVertexId: 'vertex:S1:V1:end' },
    ])
  })

  it('commits the vertex at the press pixel, never the one the store still names', () => {
    // #draw-snap-coincident C1: the press resolved vertex Y while the lagging
    // hover named vertex X (or nothing). The commit must follow the pixel.
    toolRegistry.register(createDrawingTool({ entityKind: 'line', paramCount: 4 }))
    const onMutationBatch = vi.fn()
    setSketchCallback('onMutationBatch', onMutationBatch)
    useEditorState.setState({
      activeTool: 'line',
      drawPoints: [],
      drawSnapRefs: [],
      // The stale hover names the segment's own start vertex.
      hoveredVertexId: 'vertex:S1:L1:start',
      hoveredVertexPosition: [0, 0],
      hoveredSnapKind: 'vertex',
      hoveredSelectionId: null,
    })
    const sketch = { L1: { start: [0, 0], end: [10, 0] } } as unknown as import('@/types/cad').Sketch
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} sketch={sketch} />,
    )
    const mesh = container.querySelector('mesh')!

    act(() => {
      pick.hit = null
      proj.point = { x: 0, y: 0, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })
    act(() => {
      pick.hit = { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S1:L1:end' }
      proj.point = { x: 10.2, y: 0.1, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 101, clientY: 101, bubbles: true, button: 0 }))
    })

    expect(onMutationBatch).toHaveBeenCalledOnce()
    const mutations = onMutationBatch.mock.calls[0][0] as import('@/types/cad').Mutation[]
    const add = mutations[0]
    expect(add.type).toBe('add_entity')
    if (add.type === 'add_entity') expect(add.params).toEqual([0, 0, 10, 0])
    const constraint = mutations[1]
    expect(constraint.type).toBe('add_constraint')
    if (constraint.type === 'add_constraint') {
      expect(constraint.kind).toBe('coincident')
      expect(constraint.targets[1]).toBe('vertex:S1:L1:end')
    }
    // The indicator is rewritten from the same resolution, so it cannot keep
    // promising the stale vertex after the press.
    expect(useSketchEditorStore.getState().hoveredVertexId).toBe('vertex:S1:L1:end')
    expect(useSketchEditorStore.getState().hoveredVertexPosition).toEqual([10, 0])
  })

  it('keeps snapping after a solve commit clears the hover between clicks', () => {
    // C2: a segment commits, the solve lands and Part3D's teardown nulls the
    // hover, then the user clicks again with no move. The press pixel is the
    // only evidence, so the next segment still ends on its vertex.
    toolRegistry.register(createDrawingTool({ entityKind: 'line', paramCount: 4 }))
    const onMutationBatch = vi.fn()
    setSketchCallback('onMutationBatch', onMutationBatch)
    useEditorState.setState({
      activeTool: 'line',
      drawPoints: [],
      drawSnapRefs: [],
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
      hoveredSelectionId: null,
    })
    const sketch = {
      A: { start: [0, 0], end: [0, 1] },
      B: { start: [10, 0], end: [10, 1] },
      C: { start: [10, 10], end: [10, 11] },
    } as unknown as import('@/types/cad').Sketch
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} sketch={sketch} />,
    )
    const mesh = container.querySelector('mesh')!

    act(() => {
      pick.hit = { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S1:A:start' }
      proj.point = { x: 0, y: 0, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })
    act(() => {
      pick.hit = { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S1:B:start' }
      proj.point = { x: 10, y: 0, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 101, clientY: 101, bubbles: true, button: 0 }))
    })
    // The solve commit's hover teardown, between two presses.
    act(() => {
      useEditorState.setState({
        hoveredVertexId: null,
        hoveredVertexPosition: null,
        hoveredSnapKind: null,
        hoveredSelectionId: null,
      })
    })
    act(() => {
      pick.hit = { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S1:C:start' }
      proj.point = { x: 10.2, y: 10.1, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 102, clientY: 102, bubbles: true, button: 0 }))
    })

    expect(onMutationBatch).toHaveBeenCalledTimes(2)
    const second = onMutationBatch.mock.calls[1][0] as import('@/types/cad').Mutation[]
    const constraint = second.find(m => m.type === 'add_constraint')
    expect(constraint).toBeDefined()
    if (constraint?.type === 'add_constraint') {
      expect(constraint.kind).toBe('coincident')
      expect(constraint.targets[1]).toBe('vertex:S1:C:start')
    }
    const add = second[0]
    expect(add.type).toBe('add_entity_with_constraint')
    if (add.type === 'add_entity_with_constraint') {
      // The chain's start follows the segment before it, not a lost hover.
      expect(add.snapVertexId).toBe('vertex:S1:B:start')
    }
  })

  it('forwards drawConstruction from the store into the tool context', () => {
    toolRegistry.register(createDrawingTool({ entityKind: 'line', paramCount: 4 }))
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    useEditorState.setState({
      activeTool: 'line',
      drawPoints: [[0, 0]],
      drawSnapRefs: [null],
      drawConstruction: true,
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
      hoveredSelectionId: null,
    })
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )
    const mesh = container.querySelector('mesh')!

    act(() => {
      pick.hit = null
      proj.point = { x: 5, y: 3, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })

    expect(onMutation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'add_entity', kind: 'line', construction: true,
    }))
  })

  it('commits a face sketch point in the face frame, not Front', () => {
    // The pruned window: this solve's result is gone, the remembered frame still
    // places the group. A click at a world point on the face must commit the
    // face-local coordinates, not the Front ones the world origin would give.
    const face = {
      rotation: [1, 0, 0, 0, 0, -1, 0, 1, 0],
      origin: [2, 4, 6],
    }
    const frame = sketchFrame(undefined, { plane_transform: face, originLocal: [1, 2], plane: '?1;@sketch0abc:flatface' }, '?1;@sketch0abc:flatface')
    expect(frame).toBeDefined()
    const group = new THREE.Group()
    const [rx, ry, rz] = planeRotationFromTransform(frame!.plane_transform)
    group.rotation.set(rx, ry, rz)
    group.position.set(...frame!.plane_transform.origin as [number, number, number])
    group.updateMatrixWorld(true)

    const local: [number, number] = [5, 3]
    const world = group.localToWorld(new THREE.Vector3(local[0], local[1], 0))
    // Front's local frame is the world frame, so the two answers differ.
    expect(Math.abs(world.x - local[0]) + Math.abs(world.y - local[1])).toBeGreaterThan(1)

    const onPointerDown = vi.fn()
    toolRegistry.register(stubTool('line', onPointerDown))
    useEditorState.setState({ activeTool: 'line', activeFeatureId: 'S1' })
    proj.point = { x: world.x, y: world.y, z: world.z }
    const { container } = render(
      <DrawPlane
        featureId="S1"
        activeFeatureId="S1"
        sketchGroupRef={{ current: group }}
      />,
    )

    clickDrawMesh(container.querySelector('mesh')!)

    const point = onPointerDown.mock.calls[0][1] as [number, number]
    expect(point[0]).toBeCloseTo(local[0], 4)
    expect(point[1]).toBeCloseTo(local[1], 4)
  })

  it('fails loud and drops the click when the ray misses the plane', () => {
    const onPointerDown = vi.fn()
    toolRegistry.register(stubTool('line', onPointerDown))
    useEditorState.setState({
    activeTool: 'line',
  })
    proj.point = null
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )

    clickDrawMesh(container.querySelector('mesh')!)

    expect(onPointerDown).not.toHaveBeenCalled()
    expect(takeDrawToolClickConsumed()).toBe(false)
    expect(loud.messages).toEqual([
      expect.stringContaining('cursor ray does not meet the sketch plane'),
    ])
  })

  it('fails loud and drops the click when the hit is off the sketch plane', () => {
    const onPointerDown = vi.fn()
    toolRegistry.register(stubTool('line', onPointerDown))
    useEditorState.setState({
    activeTool: 'line',
  })
    proj.point = { x: 4, y: 5, z: 5 }  // sanitize rejects |z| > 1
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )

    clickDrawMesh(container.querySelector('mesh')!)

    expect(onPointerDown).not.toHaveBeenCalled()
    expect(loud.messages).toEqual([
      expect.stringContaining('did not sanitize to a sketch point'),
    ])
  })

  it('renders no draw plane for a non-active sketch', () => {
    toolRegistry.register(stubTool('line'))
    useEditorState.setState({
    activeTool: 'line',
  })
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S2" sketchGroupRef={groupRef} />,
    )
    expect(container.querySelector('mesh')).toBeNull()
  })
})

describe('DrawPlane stamp-down', () => {
  // A right click is the camera's button and is resolved on pointer-up by the
  // Viewport (so a right-drag orbit never commits). The draw plane itself only
  // owns the rule that no non-primary press ever places a point; the
  // double click is the explicit finish the click path cannot cover when the
  // pointer drifted between the two presses.
  it('never places a point on a non-primary press', () => {
    const onPointerDown = vi.fn()
    toolRegistry.register(stubTool('fit_spline', onPointerDown))
    useEditorState.setState({
      activeTool: 'fit_spline',
      modeStack: ['tool:fit_spline'],
      drawPoints: [[0, 0]],
    })
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )
    const mesh = container.querySelector('mesh')!

    clickDrawMesh(mesh, 100, 100, 2)
    clickDrawMesh(mesh, 100, 100, 1)

    expect(onPointerDown).not.toHaveBeenCalled()
    expect(useSketchEditorStore.getState().drawPoints).toEqual([[0, 0]])
  })

  it('a double click commits the points staged by its two presses exactly once', () => {
    // The real tool, not a stub: the first press stages a point, the second
    // stages the next, and the double click stamps the two of them down. The
    // click path cannot finish here because the second press did not land on
    // the last point.
    toolRegistry.register(createDrawingTool({ entityKind: 'fit_spline', paramCount: 4 }))
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    useEditorState.setState({
      activeTool: 'fit_spline',
      modeStack: ['tool:fit_spline'],
      drawPoints: [],
      drawSnapRefs: [],
    })
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )
    const mesh = container.querySelector('mesh')!

    act(() => {
      proj.point = { x: 0, y: 0, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })
    act(() => {
      proj.point = { x: 2, y: 1, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 101, clientY: 101, bubbles: true, button: 0 }))
    })
    expect(onMutation).not.toHaveBeenCalled()

    doubleClickDrawMesh(mesh)

    expect(onMutation).toHaveBeenCalledOnce()
    expect(onMutation.mock.calls[0][0]).toMatchObject({
      type: 'add_entity', kind: 'fit_spline', params: [0, 0, 2, 1],
    })
    expect(useSketchEditorStore.getState().drawPoints).toEqual([])
  })

  it('a clean double-click finish leaves no stray point behind', () => {
    // Press 1 lands on the last fit point and finishes through the click path;
    // press 2 is the second half of the double click and would open a fresh
    // one-point gesture. The dblclick must drop that point, not leave a preview
    // dot that Enter cannot finish.
    toolRegistry.register(createDrawingTool({ entityKind: 'fit_spline', paramCount: 4 }))
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    useEditorState.setState({
      activeTool: 'fit_spline',
      modeStack: ['tool:fit_spline'],
      drawPoints: [[0, 0], [1, 1], [2, 0]],
      drawSnapRefs: [],
    })
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )
    const mesh = container.querySelector('mesh')!

    act(() => {
      proj.point = { x: 2, y: 0, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })
    expect(onMutation).toHaveBeenCalledOnce()
    expect(useSketchEditorStore.getState().drawPoints).toEqual([])

    act(() => {
      proj.point = { x: 5, y: 5, z: 0 }
      mesh.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, button: 0 }))
    })
    expect(useSketchEditorStore.getState().drawPoints).toEqual([[5, 5]])

    doubleClickDrawMesh(mesh)

    expect(onMutation).toHaveBeenCalledOnce()
    expect(useSketchEditorStore.getState().drawPoints).toEqual([])
  })

  it('a double click on a tool that cannot be stamped commits nothing', () => {
    toolRegistry.register(stubTool('line', vi.fn()))
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    useEditorState.setState({
      activeTool: 'line',
      modeStack: ['tool:line'],
      drawPoints: [[0, 0], [1, 1]],
    })
    const { container } = render(
      <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />,
    )

    doubleClickDrawMesh(container.querySelector('mesh')!)

    expect(onMutation).not.toHaveBeenCalled()
    expect(useSketchEditorStore.getState().drawPoints).toEqual([[0, 0], [1, 1]])
  })
})

describe('DrawPlane window listener registration', () => {
  it('attaches the window pointer listeners only for the active sketch', () => {
    toolRegistry.register(stubTool('line'))
    useEditorState.setState({
    activeTool: 'line',
  })
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(
      <>
        <DrawPlane featureId="S1" activeFeatureId="S1" sketchGroupRef={groupRef} />
        <DrawPlane featureId="S2" activeFeatureId="S1" sketchGroupRef={groupRef} />
      </>,
    )
    // One listener each: the inactive plane must not register, or N visible
    // sketches stack N identical projections per pointer move. The press is
    // registered beside the move because the placement click has no move.
    const moves = addSpy.mock.calls.filter(([type]) => type === 'pointermove').length
    const presses = addSpy.mock.calls.filter(([type]) => type === 'pointerdown').length
    expect({ moves, presses }).toEqual({ moves: 1, presses: 1 })

    unmount()

    const removed = removeSpy.mock.calls.map(([type]) => type)
    expect(removed).toEqual(expect.arrayContaining(['pointermove', 'pointerdown']))
    addSpy.mockRestore()
    removeSpy.mockRestore()
  })
})
