/**
 * Rubber-band select tests.
 *
 * Two responsibilities are pinned here:
 *  1. The band must mirror the id-buffer dispatcher's swallow semantics: a
 *     crossing sweep over featureHandle / dimensionLabel pixels commits
 *     nothing, no matter how lax the tool's allowedLayers filter is (idle
 *     select has allowedLayers === null, i.e. no filter).
 *  2. A committed box REPLACES the current selection (Option A, 2026-08-05):
 *     the boxed set is the whole selection. It is query-only, never
 *     per-primitive, so no pickKey is minted and selectionDomain is re-derived.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type * as THREE from 'three'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { IdPipeline } from '@/picking/IdPipeline'
import { getLivePipeline, setLivePipeline } from '@/picking/IdPipelineContext'
import {
  FACE_LAYER_NAME, DIMENSION_LABEL_LAYER_NAME, EDGE_LAYER_NAME, VERTEX_LAYER_NAME,
  SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME,
  SKETCH_SURFACE_LAYER_NAME,
} from '@/picking/layerNames'
import { FEATURE_HANDLE_LAYER_NAME } from '@/picking/layerNames'
import { PART_EDITOR_CONSUMED_LAYERS } from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'
import { takeBandClickConsumed } from '@/components/Viewport/idDispatch/bandClickGuard'
import { useRubberBandSelect } from '../useRubberBandSelect'
import { useEditorState } from '@/hooks/useEditorState'
import { useEdgeIdRegistration } from '@/picking/useEdgeIdRegistration'
import { useVertexIdRegistration } from '@/picking/useVertexIdRegistration'
import type { EdgeData } from '@/types/cad'

const PIPELINE_W = 100
const PIPELINE_H = 100

// A gl whose readRenderTargetPixels paints every requested pixel with the RGB
// encoding of `entityId`, so a crossing sweep over the rect collects that one
// entity.
function glForEntityId(entityId: number) {
  const readRenderTargetPixels = vi.fn(
    (_target: unknown, _x: number, _y: number, w: number, h: number, buf: Uint8Array) => {
      const r = (entityId >> 16) & 0xFF
      const g = (entityId >> 8) & 0xFF
      const b = entityId & 0xFF
      for (let i = 0; i < w * h; i++) {
        buf[i * 4] = r
        buf[i * 4 + 1] = g
        buf[i * 4 + 2] = b
        buf[i * 4 + 3] = 255
      }
    },
  )
  const canvas = {
    clientWidth: PIPELINE_W,
    clientHeight: PIPELINE_H,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: PIPELINE_W, height: PIPELINE_H }),
  } as unknown as HTMLCanvasElement
  const gl = { domElement: canvas, readRenderTargetPixels } as unknown as THREE.WebGLRenderer
  return { gl, readRenderTargetPixels }
}

// A gl that paints each read pixel by `paint(col, row)` (read-buffer coords,
// row 0 = bottom, matching readRenderTargetPixels). `null` paints empty space.
// Lets a test split one box between two entity ids.
function glForPaint(paint: (col: number, row: number) => number | null) {
  const readRenderTargetPixels = vi.fn(
    (_target: unknown, _x: number, _y: number, w: number, h: number, buf: Uint8Array) => {
      for (let row = 0; row < h; row++) {
        for (let col = 0; col < w; col++) {
          const id = paint(col, row)
          const i = (row * w + col) * 4
          if (id === null) {
            buf[i + 3] = 0
          } else {
            buf[i] = (id >> 16) & 0xFF
            buf[i + 1] = (id >> 8) & 0xFF
            buf[i + 2] = id & 0xFF
            buf[i + 3] = 255
          }
        }
      }
    },
  )
  const canvas = {
    clientWidth: PIPELINE_W,
    clientHeight: PIPELINE_H,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: PIPELINE_W, height: PIPELINE_H }),
  } as unknown as HTMLCanvasElement
  const gl = { domElement: canvas, readRenderTargetPixels } as unknown as THREE.WebGLRenderer
  return { gl, readRenderTargetPixels }
}

function pointerEvent(
  x: number,
  y: number,
  buttons = 1,
  pointerType: string = 'mouse',
): React.PointerEvent {
  // buttons defaults to pressed-left: the value every real pointermove while
  // dragging carries. Tests pass 0 explicitly for the stranded-release case.
  // pointerType defaults to mouse: real mouse events always carry it, so the
  // existing sweeps keep simulating ordinary mice.
  return { clientX: x, clientY: y, button: 0, buttons, pointerType } as unknown as React.PointerEvent
}

function resetStore(): void {
  useEditorState.setState({
    activeTool: null,
    activeFeatureId: null,
    activePickField: null,
    isRotating: false,
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    selectionDomain: 'sketch_2d',
  })
}

// Drive the full box drag (down, move, up) with the given gl.
function sweepWith(gl: THREE.WebGLRenderer): void {
  const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
  const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
  // Production commits only ever run against a settled buffer: the picking
  // driver re-renders the ID target every frame, so clean is the normal state.
  getLivePipeline()?.target.markClean()
  act(() => {
    result.current.onPointerDown(pointerEvent(10, 10))
    result.current.onPointerMove(pointerEvent(40, 40))
    result.current.onPointerUp()
  })
}

// Sweep a box from (10,10) to (40,40) with idle select active, driving the hook
// with the PRODUCTION consumed set (the same PART_EDITOR_CONSUMED_LAYERS the
// Viewport builds, featureHandle and dimensionLabel included).
function sweep(entityId: number): void {
  const { gl } = glForEntityId(entityId)
  sweepWith(gl)
}

function selectedKeys(): string[] {
  return [...useSketchEditorStore.getState().normalSelection]
}

beforeEach(resetStore)

describe('useRubberBandSelect band start gates', () => {
  it('does not start on a non-left button', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    const started = result.current.onPointerDown(
      { clientX: 10, clientY: 10, button: 2 } as unknown as React.PointerEvent,
    )
    expect(started).toBe(false)
  })

  it('does not start while the camera is rotating', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    useEditorState.setState({
    isRotating: true,
  })
    expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(false)
  })

  it('starts on a left-click on empty space while idle', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
  })

  // The drag flag means "a box is open", not "a press is live". A stationary
  // press arms the band but opens nothing, and the Viewport publishes this flag
  // at pointer-up for the sketch backplane's empty-click deselect: raising it on
  // the press made every in-sketch click look like the tail of a sweep, and
  // deselection by clicking the background died.
  it('a press that never opens a box leaves the drag flag down', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    act(() => { result.current.onPointerDown(pointerEvent(10, 10)) })
    expect(result.current.state.isDraggingRef.current).toBe(false)
    // A sub-threshold twitch is still no box.
    act(() => { result.current.onPointerMove(pointerEvent(12, 12)) })
    expect(result.current.state.isDraggingRef.current).toBe(false)
  })

  // L27: band-start reads the async hover state as its geometry guard, and
  // touch/pen first contact has no hover resolved yet -- a finger landing on a
  // body would open a box over geometry instead of selecting it. Until a sync
  // resolve is designed, only mouse pointers start a band.
  it('does not start for touch contact', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    expect(result.current.onPointerDown(pointerEvent(10, 10, 1, 'touch'))).toBe(false)
    expect(result.current.state.isDraggingRef.current).toBe(false)
  })

  it('does not start for pen contact', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    expect(result.current.onPointerDown(pointerEvent(10, 10, 1, 'pen'))).toBe(false)
  })

  it('a mouse press on empty space still starts and commits a band', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const entityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      p.markDirty('edit')
      p.target.markClean()  // the driver's next-frame re-render
      sweep(entityId)  // helper events carry pointerType 'mouse'
      expect(selectedKeys()).toEqual(['sk1/eB'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('the hook has no id-buffer gate of its own: a mouse press on empty space always arms', () => {
    // Post-M1: idBufferHitExists is gone. The hook arms on any left mouse press
    // that clears the button/rotation/pointerType checks; deciding whether the
    // press is "over geometry" is the Viewport's job (shouldOpenRubberBand's
    // hasHover), not this hook's. This test pins that the hook does not silently
    // re-grow a geometry gate.
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
  })
})

describe('useRubberBandSelect replace semantics (Option A)', () => {
  it('a fresh box replaces the current selection with the boxed set', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const bId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      // A pre-existing selection outside the box must not survive the box.
      useSketchEditorStore.getState().toggleNormalSelection('sk1/eA')
      sweep(bId)
      expect(selectedKeys()).toEqual(['sk1/eB'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('a box never deselects a covered entity it re-covers', () => {
    // Regression: the old per-entity toggle loop deselected an already-selected
    // covered entity (edge A, then a box over A+B gave {B}).
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const eId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/e3')
      useSketchEditorStore.getState().toggleNormalSelection('sk1/e3')
      sweep(eId)
      expect(selectedKeys()).toEqual(['sk1/e3'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('a box over two entities selects exactly those two', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const aId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eA')
      const bId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      // Read-buffer rows are bottom-up (row 0 = bottom of the box), so
      // `row < 15` paints the BOTTOM half with A and the top half with B.
      const { gl } = glForPaint((_col, row) => (row < 15 ? aId : bId))
      sweepWith(gl)
      expect(selectedKeys().sort()).toEqual(['sk1/eA', 'sk1/eB'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('recomputes selectionDomain from the boxed set', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const faceId = p.registry.allocate(FACE_LAYER_NAME, '@feat1/face/0')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      expect(useSketchEditorStore.getState().selectionDomain).toBe('sketch_2d')
      sweep(faceId)
      expect(useSketchEditorStore.getState().selectionDomain).toBe('body_3d')
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('collapses a shared sketch corner to one canonical vertex key plus touched entities', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      p.sketchVertexLayer.registerPart({
        partKey: 'S1',
        vertices: [[0, 0, 0], [0, 0, 0]],
        vertexQueries: ['vertex:S1:L1:end', 'vertex:S1:L2:start'],
      })
      const aliasId = p.registry.lookupKey(SKETCH_VERTEX_LAYER_NAME, 'vertex:S1:L2:start')!
      const entityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'entity:S1:L1')
      const { gl } = glForPaint((_col, row) => (row < 8 ? entityId : aliasId))
      sweepWith(gl)
      expect(selectedKeys().sort()).toEqual(['entity:S1:L1', 'vertex:S1:L1:end'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('mints no pickKey: the boxed selection is query-only', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const faceId = p.registry.allocate(FACE_LAYER_NAME, '@feat1/face/0')
      sweep(faceId)
      const s = useSketchEditorStore.getState()
      expect(s.normalSelection.has('@feat1/face/0')).toBe(true)
      expect(s.selectedPicks.size).toBe(0)
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

describe('useRubberBandSelect sketch-edit box', () => {
  // While a sketch is edited the box collects only that sketch's own entities
  // and vertices: body faces, edges, vertices, the area surface, the origin and
  // another visible sketch's keys are ignored however their pixels sit under
  // the box. Clicks keep the full layer filter so they still reach B-rep.
  it('commits only the active sketch entities and vertices while editing', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const faceId = p.registry.allocate(FACE_LAYER_NAME, '@feat1/face/0')
      const edgeId = p.registry.allocate(EDGE_LAYER_NAME, '@feat1/edge/0')
      const vertexId = p.registry.allocate(VERTEX_LAYER_NAME, '@feat1/vertex/0')
      const entityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'entity:sk1:l1')
      const otherEntityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'entity:sk2:l1')
      const sketchVertexId = p.registry.allocate(SKETCH_VERTEX_LAYER_NAME, 'vertex:sk1:l1:start')
      const originId = p.registry.allocate(ORIGIN_LAYER_NAME, 'origin')
      const surfaceId = p.registry.allocate(SKETCH_SURFACE_LAYER_NAME, 'entity:sk1:area')
      useEditorState.setState({ activeFeatureId: 'sk1', activeTool: null })
      const bands = [
        faceId, edgeId, vertexId, entityId, otherEntityId, sketchVertexId, originId, surfaceId,
      ]
      const { gl } = glForPaint((_col, row) => bands[Math.floor(row / 4)] ?? null)
      sweepWith(gl)
      expect(selectedKeys().sort()).toEqual(['entity:sk1:l1', 'vertex:sk1:l1:start'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('commits body faces and edges as before outside a sketch edit', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const faceId = p.registry.allocate(FACE_LAYER_NAME, '@feat1/face/0')
      const edgeId = p.registry.allocate(EDGE_LAYER_NAME, '@feat1/edge/0')
      useEditorState.setState({ activeFeatureId: null, activeTool: null })
      const { gl } = glForPaint((_col, row) => (row < 15 ? faceId : edgeId))
      sweepWith(gl)
      expect(selectedKeys().sort()).toEqual(['@feat1/edge/0', '@feat1/face/0'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('leaves the selection untouched when a sketch-edit box covers only B-rep', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const faceId = p.registry.allocate(FACE_LAYER_NAME, '@feat1/face/0')
      const edgeId = p.registry.allocate(EDGE_LAYER_NAME, '@feat1/edge/0')
      useEditorState.setState({ activeFeatureId: 'sk1', activeTool: null })
      useEditorState.getState().toggleNormalSelection('entity:sk1:kept')
      const { gl } = glForPaint((_col, row) => (row < 15 ? faceId : edgeId))
      sweepWith(gl)
      expect(selectedKeys()).toEqual(['entity:sk1:kept'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('a pick field armed during a sketch edit keeps the normal layer filter', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const faceId = p.registry.allocate(FACE_LAYER_NAME, '@feat1/face/0')
      useEditorState.setState({
        activeFeatureId: 'sk1',
        activeTool: null,
        activePickField: { featureId: 'ex1', field: 'plane' },
      })
      sweep(faceId)
      expect(selectedKeys()).toEqual(['@feat1/face/0'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

describe('useRubberBandSelect stale-buffer guard', () => {
  // Manual drive, NOT sweepWith: that helper settles the buffer first, which
  // is exactly the state under test here.
  function rawSweep(entityId: number): void {
    const { gl } = glForEntityId(entityId)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    act(() => {
      result.current.onPointerDown(pointerEvent(10, 10))
      result.current.onPointerMove(pointerEvent(40, 40))
      result.current.onPointerUp()
    })
  }

  it('commits nothing while the id buffer is dirty at pointer-up', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const bId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      useSketchEditorStore.getState().toggleNormalSelection('sk1/keep')
      p.markDirty('edit')  // pixels predate the edit; a commit would read stale ids
      rawSweep(bId)
      expect(selectedKeys()).toEqual(['sk1/keep'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('commits the boxed entity once the buffer is clean again', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const bId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      p.markDirty('edit')
      p.target.markClean()  // the driver's next-frame re-render
      sweep(bId)
      expect(selectedKeys()).toEqual(['sk1/eB'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

describe('useRubberBandSelect degenerate-rect exit', () => {
  it('releases the drag flag when the scaled box rounds away at the buffer edge', () => {
    // Browser zoom under 100% leaves the drawing buffer smaller than the CSS
    // size, so a band starting ~1px inside the right edge scales to exactly
    // the buffer width: rw rounds down to 0 and the commit exits early. That
    // exit must still release isDraggingRef, or Viewport's onPointerMissed
    // suppresses empty-space deselect for every later stationary click.
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const { gl } = glForEntityId(0)
      ;(gl.domElement as unknown as { clientWidth: number }).clientWidth = PIPELINE_W * 2
      const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
      const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
      getLivePipeline()?.target.markClean()
      act(() => {
        expect(result.current.onPointerDown(pointerEvent(199.5, 10))).toBe(true)
        result.current.onPointerMove(pointerEvent(260, 40))
        result.current.onPointerUp()
      })
      expect(result.current.state.isDraggingRef.current).toBe(false)
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

describe('useRubberBandSelect off-pane release guards', () => {
  // Manual drive, not sweepWith: these tests need the drag to be LIVE when
  // the stranded move or the cancel arrives.
  function liveDrag(entityId: number) {
    const { gl } = glForEntityId(entityId)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const result = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS)).result
    getLivePipeline()?.target.markClean()
    return result
  }

  it('drops a stranded band when a move arrives with no button held', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const entityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      useSketchEditorStore.getState().toggleNormalSelection('sk1/keep')
      const result = liveDrag(entityId)
      act(() => {
        expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
        result.current.onPointerMove(pointerEvent(40, 40))
        expect(result.current.state.isDraggingRef.current).toBe(true)
        // The release landed outside the pane, so moves keep arriving with
        // the pre-capture ghost box under the free cursor. That is the strand.
        result.current.onPointerMove(pointerEvent(60, 60, 0))
      })
      expect(result.current.state.isDraggingRef.current).toBe(false)
      expect(result.current.state.dragging).toBe(false)
      // A late up after the drop must stay inert, and the old selection must
      // have survived untouched.
      act(() => { result.current.onPointerUp() })
      expect(selectedKeys()).toEqual(['sk1/keep'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('onPointerCancel abandons the band without committing and frees the next drag', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const entityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      const result = liveDrag(entityId)
      act(() => {
        expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
        result.current.onPointerMove(pointerEvent(40, 40))
        result.current.onPointerCancel()
      })
      expect(result.current.state.isDraggingRef.current).toBe(false)
      expect(selectedKeys()).toEqual([])
      // The gesture the browser tore away must not wedge the hook: the next
      // press starts a fresh band and commits normally.
      act(() => {
        expect(result.current.onPointerDown(pointerEvent(20, 20))).toBe(true)
        result.current.onPointerMove(pointerEvent(60, 60))
        result.current.onPointerUp()
      })
      expect(selectedKeys()).toEqual(['sk1/eB'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

describe('useRubberBandSelect Escape cancel', () => {
  it('abandons an open band on Escape and leaves the selection untouched', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const entityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/eB')
      useSketchEditorStore.getState().toggleNormalSelection('sk1/keep')
      const { gl } = glForEntityId(entityId)
      const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
      const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
      getLivePipeline()?.target.markClean()
      act(() => {
        expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
        result.current.onPointerMove(pointerEvent(40, 40))
        expect(result.current.state.isDraggingRef.current).toBe(true)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      })
      expect(result.current.state.isDraggingRef.current).toBe(false)
      expect(result.current.state.dragging).toBe(false)
      // A late release after the cancel must stay inert: the band is gone.
      act(() => { result.current.onPointerUp() })
      expect(selectedKeys()).toEqual(['sk1/keep'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('Escape with no band is a no-op and does not raise the band click guard', () => {
    takeBandClickConsumed()
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    useSketchEditorStore.getState().toggleNormalSelection('sk1/keep')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(result.current.state.isDraggingRef.current).toBe(false)
    expect(selectedKeys()).toEqual(['sk1/keep'])
    expect(takeBandClickConsumed()).toBe(false)
  })
})

describe('useRubberBandSelect commit readback equivalence', () => {
  // A gl backed by a synthetic framebuffer in TARGET pixel coordinates
  // (bottom-origin rows, matching readRenderTargetPixels), so a test can
  // paint exact geometry and the hook's chunked reads slice it faithfully.
  function glForFramebuffer(w: number, h: number, paint: (col: number, row: number) => number | null) {
    const fb = new Uint8Array(w * h * 4)
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const id = paint(col, row)
        const i = (row * w + col) * 4
        if (id !== null) {
          fb[i] = (id >> 16) & 0xFF
          fb[i + 1] = (id >> 8) & 0xFF
          fb[i + 2] = id & 0xFF
          fb[i + 3] = 255
        }
      }
    }
    const readRenderTargetPixels = vi.fn(
      (_target: unknown, gx: number, gy: number, rw: number, rh: number, buf: Uint8Array) => {
        for (let r = 0; r < rh; r++) {
          for (let c = 0; c < rw; c++) {
            const si = ((gy + r) * w + (gx + c)) * 4
            const di = (r * rw + c) * 4
            buf[di] = fb[si]
            buf[di + 1] = fb[si + 1]
            buf[di + 2] = fb[si + 2]
            buf[di + 3] = fb[si + 3]
          }
        }
      },
    )
    const canvas = {
      clientWidth: w,
      clientHeight: h,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }),
    } as unknown as HTMLCanvasElement
    return { gl: { domElement: canvas, readRenderTargetPixels } as unknown as THREE.WebGLRenderer, readRenderTargetPixels }
  }

  it('a small band selects exactly the entities its pixels touch', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const aId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/lineA')
      const bId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/lineB')
      const cId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/outside')
      // A horizontal stroke and a vertical stroke crossing the band, plus a
      // speck outside it that must stay unselected. Painted conditions are in
      // top-origin canvas coords; `ty` converts from framebuffer rows.
      const { gl } = glForFramebuffer(PIPELINE_W, PIPELINE_H, (col, row) => {
        const ty = PIPELINE_H - 1 - row
        if (ty === 20 && col >= 10 && col <= 60) return aId
        if (col === 30 && ty >= 10 && ty <= 60) return bId
        if (col >= 80 && col <= 82 && ty >= 80 && ty <= 82) return cId
        return null
      })
      const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
      const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
      getLivePipeline()?.target.markClean()
      act(() => {
        result.current.onPointerDown(pointerEvent(10, 10))
        result.current.onPointerMove(pointerEvent(60, 60))
        result.current.onPointerUp()
      })
      expect(selectedKeys().sort()).toEqual(['sk1/lineA', 'sk1/lineB'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('a band over the read budget chunks its reads and still visits every pixel', () => {
    // 1190x890 device px exceeds BAND_READ_BUDGET_PIXELS, so the commit runs
    // through planBandReads' chunk path. The isolated 3x3 speck is exactly the
    // content any strided subsampling would lose; equivalence here pins that
    // chunking changed the working set only, never the selected set.
    const W = 1200
    const H = 900
    const p = new IdPipeline({ width: W, height: H })
    setLivePipeline(p)
    try {
      const aId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/wideLine')
      const bId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/tallLine')
      const cId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/speck')
      const dId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/outside')
      // Painted conditions are in top-origin canvas coords; `ty` converts
      // from framebuffer rows. The band is css (5,5)-(1195,895).
      const { gl, readRenderTargetPixels } = glForFramebuffer(W, H, (col, row) => {
        const ty = H - 1 - row
        if (ty === 450 && col >= 10 && col <= 1190) return aId
        if (col === 600 && ty >= 10 && ty <= 890) return bId
        if (col >= 900 && col <= 902 && ty >= 700 && ty <= 702) return cId
        if (col <= 2 && ty <= 2) return dId
        return null
      })
      const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
      const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
      getLivePipeline()?.target.markClean()
      act(() => {
        result.current.onPointerDown(pointerEvent(5, 5))
        result.current.onPointerMove(pointerEvent(1195, 895))
        result.current.onPointerUp()
      })
      expect(selectedKeys().sort()).toEqual(['sk1/speck', 'sk1/tallLine', 'sk1/wideLine'])
      // The budget was actually exceeded: more than one read ran.
      expect(readRenderTargetPixels.mock.calls.length).toBeGreaterThan(1)
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

describe('useRubberBandSelect honors the dispatcher swallow semantics', () => {
  it('a sweep over a featureHandle pixel with idle select collects nothing', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const handleId = p.registry.allocate(FEATURE_HANDLE_LAYER_NAME, 'fhandle:extrude1')
      sweep(handleId)
      expect(selectedKeys()).toEqual([])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('a sweep over a dimension-label pixel collects nothing', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const dimId = p.registry.allocate(DIMENSION_LABEL_LAYER_NAME, 'dim:c1')
      sweep(dimId)
      expect(selectedKeys()).toEqual([])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('a sweep over sketch entities still selects them', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const entityId = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'sk1/e3')
      sweep(entityId)
      expect(selectedKeys()).toEqual(['sk1/e3'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })

  it('a sweep over B-rep geometry still selects it under idle select', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      const faceId = p.registry.allocate(FACE_LAYER_NAME, '@feat1/face/0')
      sweep(faceId)
      expect(selectedKeys()).toEqual(['@feat1/face/0'])
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

// The visible-box transition is the capture trigger. A press that never becomes
// a box must keep its own click target (the gizmo, the empty-space deselect),
// so onPointerMove only reports the transition once, exactly when the box opens.
describe('band visibility transition drives capture', () => {
  function liveHook() {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    return result
  }

  it('onPointerMove returns false while the box is still under the 4px threshold', () => {
    const result = liveHook()
    act(() => {
      expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
      // A 3px nudge is below the box threshold: still an ordinary click.
      expect(result.current.onPointerMove(pointerEvent(12, 11))).toBe(false)
      expect(result.current.onPointerMove(pointerEvent(13, 12))).toBe(false)
    })
  })

  it('onPointerMove returns true exactly once, on the move that first opens the box', () => {
    const result = liveHook()
    act(() => {
      expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
      expect(result.current.onPointerMove(pointerEvent(12, 11))).toBe(false)
      // Crossing 4px opens the box: this move is the one transition.
      expect(result.current.onPointerMove(pointerEvent(20, 12))).toBe(true)
    })
  })

  it('onPointerMove keeps returning false for every later move of the same box', () => {
    const result = liveHook()
    act(() => {
      expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
      expect(result.current.onPointerMove(pointerEvent(20, 12))).toBe(true)
      expect(result.current.onPointerMove(pointerEvent(30, 30))).toBe(false)
      expect(result.current.onPointerMove(pointerEvent(40, 40))).toBe(false)
    })
  })

  it('a fresh gesture after endDrag reports the transition again', () => {
    const result = liveHook()
    act(() => {
      expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
      expect(result.current.onPointerMove(pointerEvent(20, 12))).toBe(true)
      result.current.onPointerUp()
    })
    act(() => {
      // A second drag must report its own open transition; a latched flag
      // surviving endDrag would hide it.
      expect(result.current.onPointerDown(pointerEvent(50, 50))).toBe(true)
      expect(result.current.onPointerMove(pointerEvent(60, 52))).toBe(true)
    })
  })

   it('a move with no button held drops the band and reports no transition', () => {
    const result = liveHook()
    act(() => {
      expect(result.current.onPointerDown(pointerEvent(10, 10))).toBe(true)
      expect(result.current.onPointerMove(pointerEvent(20, 12))).toBe(true)
    })
    act(() => {
      // The release landed outside the pane; the next move carries no button.
      expect(result.current.onPointerMove(pointerEvent(60, 60, 0))).toBe(false)
    })
    expect(result.current.state.isDraggingRef.current).toBe(false)
  })
})

// Pin that the band click guard is raised ONLY for a visibly-open box, never
// for a plain or sub-threshold press. The guard is what stops a sweep's trailing
// click from toggling the sub-shape under its end cursor, but it must stay
// silent for a stationary empty click or that click's deselect is eaten.
describe('the band flag and a plain click', () => {
  beforeEach(() => { takeBandClickConsumed() })

  it('a stationary press does not raise the band click guard', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    act(() => {
      result.current.onPointerDown(pointerEvent(10, 10))
      result.current.onPointerUp()
    })
    expect(takeBandClickConsumed()).toBe(false)
  })

  it('a 3px press does not raise the band click guard', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    act(() => {
      result.current.onPointerDown(pointerEvent(10, 10))
      result.current.onPointerMove(pointerEvent(13, 10))
      result.current.onPointerUp()
    })
    expect(takeBandClickConsumed()).toBe(false)
  })

  it('an opened box still raises the band click guard', () => {
    const { gl } = glForEntityId(0)
    const glRef = { current: gl } as React.RefObject<THREE.WebGLRenderer | null>
    const { result } = renderHook(() => useRubberBandSelect(glRef, PART_EDITOR_CONSUMED_LAYERS))
    getLivePipeline()?.target.markClean()
    act(() => {
      result.current.onPointerDown(pointerEvent(10, 10))
      result.current.onPointerMove(pointerEvent(70, 70))
      result.current.onPointerUp()
    })
    expect(takeBandClickConsumed()).toBe(true)
  })
})

// A cylinder seen end-on: the kernel's own shape, replayed through the real
// registration hooks. `hiddenSeamsReal.test.ts` pins the same fixture at the kernel
// level (one line seam at index 0, two rim circles at 1 and 2, both vertices
// hidden); this half pins what a rubber band can then collect.
describe('useRubberBandSelect over a body with a hidden seam', () => {
  const EDGES: EdgeData[] = [
    { kind: 'line', start: [0, 0, -5], end: [0, 0, 5] },  // the seam
    { kind: 'circle', center: [0, 0, 5], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: 2 * Math.PI },
    { kind: 'circle', center: [0, 0, -5], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: 2 * Math.PI },
  ]
  const QUERIES = ['?seam', '?rimTop', '?rimBottom']
  const VERTICES: [number, number, number][] = [[0, 0, 5], [0, 0, -5]]
  const VERTEX_QUERIES = ['?vSeamTop', '?vSeamBottom']

  it('selects the two rim circles and no seam edge or hidden vertex', () => {
    const p = new IdPipeline({ width: PIPELINE_W, height: PIPELINE_H })
    setLivePipeline(p)
    try {
      renderHook(() => {
        useEdgeIdRegistration({
          featureId: 'f1', partId: 'b1', edges: EDGES, edgeQueries: QUERIES,
          hiddenEdges: new Set([0]),
        })
        useVertexIdRegistration({
          featureId: 'f1', partId: 'b1', vertices: VERTICES, vertexQueries: VERTEX_QUERIES,
          hiddenVertices: new Set([0, 1]),
        })
      })

      const rimTop = p.registry.lookupKey(EDGE_LAYER_NAME, 'f1/b1#edge#1')!
      const rimBottom = p.registry.lookupKey(EDGE_LAYER_NAME, 'f1/b1#edge#2')!
      // Neither the seam edge nor either seam vertex was registered at all.
      expect(p.registry.lookupKey(EDGE_LAYER_NAME, 'f1/b1#edge#0')).toBeUndefined()
      expect(p.vertexLayer.partCount()).toBe(0)

      // Paint three bands: one per rim plus an id-less stretch where a seam
      // would have been drawn, then sweep the whole box.
      const { gl } = glForPaint((_col, row) => (row < 10 ? rimTop : row < 20 ? rimBottom : null))
      sweepWith(gl)
      expect(selectedKeys().sort()).toEqual(['?rimBottom', '?rimTop'])
      for (const key of selectedKeys()) {
        expect(VERTEX_QUERIES).not.toContain(key)
        expect(key).not.toBe('?seam')
      }
    } finally {
      setLivePipeline(null)
      p.dispose()
    }
  })
})

