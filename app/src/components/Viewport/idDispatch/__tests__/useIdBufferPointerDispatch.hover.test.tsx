import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import { renderHook, act } from '@testing-library/react'
import { useIdBufferPointerDispatch } from '../useIdBufferPointerDispatch'
import { registerDimCallbacks } from '../dimensionLabelCallbacks'
import { IdPipeline, DIMENSION_LABEL_LAYER_NAME, SKETCH_SURFACE_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, EDGE_LAYER_NAME } from '@/picking'
import { hoverActiveFrom } from '@/picking/highlightActive'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { newIdBufferDispatchFixture, disposeIdBufferDispatchFixture, flushHoverFrame } from './idBufferDispatchHarness'

/** A stand-in renderer with only what IdPipeline.render touches, so a test can
 *  drive the pipeline's clean-render notification without a GPU. */
function goodRenderer(): THREE.WebGLRenderer {
  return {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    autoClear: true,
    getClearColor: () => {},
    getClearAlpha: () => 0,
    setClearColor: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: () => {},
  } as unknown as THREE.WebGLRenderer
}

describe('useIdBufferPointerDispatch', () => {
  let canvas: HTMLCanvasElement
  let pipeline: IdPipeline
  let glRef: { current: unknown }
  beforeEach(() => {
    ({ canvas, pipeline, glRef } = newIdBufferDispatchFixture())
  })
  afterEach(() => {
    disposeIdBufferDispatchFixture(pipeline)
  })

  it('hover stream calls onOver then onOut as the resolved key changes', async () => {
    const onOver = vi.fn()
    const onOut = vi.fn()
    registerDimCallbacks('c1', { onOver, onOut, onClick: () => {}, onDoubleClick: () => {}, onPointerDown: () => {} })

    let nextHit: { layer: string; entityKey: string } | null = {
      layer: DIMENSION_LABEL_LAYER_NAME, entityKey: 'dim:c1',
    }
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => nextHit ? { ...nextHit, id: 1, distancePx: 0 } : null)
    // A clean buffer: a null resolve here means empty space, so the hover clears.
    // A stale (dirty) buffer would retain the highlight instead (see the
    // dedicated stale-hover test below).
    pipeline.target.markClean()

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([DIMENSION_LABEL_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    expect(onOver).toHaveBeenCalledTimes(1)

    // Move away: resolver returns null -> onOut fires. This second move lands in
    // the frame the first one claimed, so it resolves at the frame boundary.
    nextHit = null
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 700, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(onOut).toHaveBeenCalledTimes(1)
  })

  it('coalesces a burst of moves within one frame into one trailing resolve', async () => {
    // The cost this guards: every resolve is a blocking readRenderTargetPixels, so
    // a 120 Hz pointer must not buy 120 GPU stalls per second on a heavy model.
    const resolved: number[] = []
    pipeline.resolveAsync = vi.fn().mockImplementation(async (_gl, cursor: { x: number; y: number }) => {
      resolved.push(cursor.x)
      return null
    }) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([EDGE_LAYER_NAME]),
    }))

    await act(async () => {
      for (const x of [10, 20, 30, 40, 50]) {
        canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: 50 }))
      }
      await Promise.resolve()
    })

    // Leading edge only: the other four moves are still waiting on the frame.
    expect(resolved).toEqual([10])

    await flushHoverFrame()

    // One trailing resolve, at the LATEST cursor -- the intermediate ones are dropped.
    expect(resolved).toEqual([10, 50])
  })

  it('warns and keeps processing moves when applying a hover hit throws', async () => {
    // The former bare `.catch(() => {})` killed the apply silently: no trace,
    // and an adapter bug was indistinguishable from a dead hover stream.
    const onOver = vi.fn()
      .mockImplementationOnce(() => { throw new Error('adapter exploded') })
    const onOut = vi.fn()
    registerDimCallbacks('c1', { onOver, onOut, onClick: () => {}, onDoubleClick: () => {}, onPointerDown: () => {} })

    const hit = { id: 1, layer: DIMENSION_LABEL_LAYER_NAME, entityKey: 'dim:c1', distancePx: 0 }
    pipeline.resolveAsync = vi.fn().mockResolvedValue(hit)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([DIMENSION_LABEL_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    expect(warn).toHaveBeenCalledWith('hover apply failed', expect.any(Error))

    // The state machine must still be alive: the next frame's resolve applies.
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 60, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()

    expect(onOver).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('hover over sketchSurface layer sets hoveredSelectionId', async () => {
    pipeline.resolveAsync = vi.fn().mockResolvedValue({
      id: 1, layer: SKETCH_SURFACE_LAYER_NAME, entityKey: 'sk1/surf:face0', distancePx: 0,
    })

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([SKETCH_SURFACE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })

    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('sk1/surf:face0')
  })

  it('a resolveAsync readback landing after the returned clearHover does not resurrect the hover', async () => {
    // The pointer-leave race this closes: resolveHover launches the GPU
    // readback immediately (not deferred into an rAF the way AssemblyViewport's
    // hover path is), so a caller that only cancels the queued frame cannot
    // stop an already-launched readback from landing late and re-applying a
    // hover for a cursor position the pointer already left.
    let landReadback: (hit: unknown) => void = () => {}
    pipeline.resolveAsync = vi.fn().mockImplementation(
      () => new Promise(resolve => { landReadback = resolve }),
    ) as unknown as typeof pipeline.resolveAsync

    const { result } = renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([SKETCH_SURFACE_LAYER_NAME]),
    }))

    act(() => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
    })

    // The pointer leaves before the readback lands -- this is exactly what
    // Viewport/index.tsx's handlePointerLeave calls.
    act(() => {
      result.current()
    })

    await act(async () => {
      landReadback({ id: 1, layer: SKETCH_SURFACE_LAYER_NAME, entityKey: 'sk1/surf:face0', distancePx: 0 })
      await Promise.resolve()
    })

    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
  })

  it('clears the hover when the pointer leaves the canvas for an overlay', async () => {
    // A constraint tile / dimension label is a DOM sibling of the canvas inside
    // the R3F container, so a move onto one fires pointerleave on the canvas
    // and never reaches the move listener. Without the leave teardown the last
    // canvas hover would freeze under the overlay.
    pipeline.resolveAsync = vi.fn().mockResolvedValue({
      id: 1, layer: SKETCH_SURFACE_LAYER_NAME, entityKey: 'sk1/surf:face0', distancePx: 0,
    })

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([SKETCH_SURFACE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('sk1/surf:face0')

    act(() => {
      canvas.dispatchEvent(new Event('pointerleave'))
    })

    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
  })

  // M1: the dedup cache is this dispatcher's private record of what is hovered.
  // Another writer that nulls the store hover (Part3D teardown on a solve
  // commit, Part.tsx resetTransientState) leaves the cache naming the old
  // primitive, so the next same-pixel move returns at applyHoverHit's guard and
  // the highlight never comes back. The store subscription drops the cache so
  // that move re-resolves.
  it('re-applies the hover after an external writer clears the store hover fields', async () => {
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 1, layer: EDGE_LAYER_NAME, entityKey: 'edgeQ', pickKey: 'b#edge#0', distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([EDGE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('edgeQ')

    act(() => {
      const s = useSketchEditorStore.getState()
      s.setHover(null, null)
    })
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('edgeQ')
  })

  it('re-applies a sketch-vertex hover after an external writer clears it', async () => {
    // The vertex adapter writes hoveredVertexId only, so the M1 branch above,
    // which watches hoveredSelectionId, never sees a vertex hover come and go.
    // After a feature switch clears the store, the cache must still be dropped
    // or the next same-pixel move returns at the dedup guard and the highlight
    // stays gone until the pointer leaves the vertex's reach.
    const VERTEX_KEY = 'vertex:feat1:line1:start'
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 2, layer: SKETCH_VERTEX_LAYER_NAME, entityKey: VERTEX_KEY, distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([SKETCH_VERTEX_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredVertexId).toBe(VERTEX_KEY)

    act(() => {
      useSketchEditorStore.getState().clearSelectionAndHover()
    })
    expect(useSketchEditorStore.getState().hoveredVertexId).toBeNull()

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredVertexId).toBe(VERTEX_KEY)
  })

  // A3: the dedup cache is only correct while the dispatcher is the last writer.
  // A foreign NON-NULL write used to be invisible (M1 watched only non-null to
  // null on hoveredSelectionId), so the store showed the press's primitive
  // while the cache named the earlier hover, and the next same-pixel move
  // returned at the guard: the hovered edge stayed dark under the cursor.
  it('heals a foreign non-null hover write on the next move', async () => {
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 1, layer: EDGE_LAYER_NAME, entityKey: 'qA', pickKey: 'b#edge#0', distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([EDGE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('qA')

    act(() => {
      // Exactly what the draw-plane press publishes: a different primitive's
      // pair, written by a module the dispatcher does not own.
      useSketchEditorStore.getState().setHover('qB', 'b#edge#1')
    })

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    const s = useSketchEditorStore.getState()
    expect(s.hoveredSelectionId).toBe('qA')
    expect(s.hoveredPickKey).toBe('b#edge#0')
  })

  it('a hover write always leaves the pick key paired with its query', async () => {
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 1, layer: EDGE_LAYER_NAME, entityKey: 'qEdge', pickKey: 'b#edge#2', distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([EDGE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    let s = useSketchEditorStore.getState()
    expect(s.hoveredPickKey).toBe('b#edge#2')
    expect(s.hoveredSelectionId).toBe('qEdge')
    // The consumer's view of the pair: the claim lands under the hovered query,
    // never under a sibling the pick key alone would name.
    expect(hoverActiveFrom(s.hoveredPickKey, s.hoveredSelectionId).pickKeys.get('qEdge'))
      .toEqual(new Set(['b#edge#2']))

    // A layer with no per-primitive identity publishes no key at all.
    act(() => { useSketchEditorStore.getState().setHover('qSurface', null) })
    s = useSketchEditorStore.getState()
    expect(s.hoveredSelectionId).toBe('qSurface')
    expect(s.hoveredPickKey).toBeNull()
    expect(hoverActiveFrom(s.hoveredPickKey, s.hoveredSelectionId).pickKeys.size).toBe(0)

    // The solve seam clears the pair together.
    act(() => { useSketchEditorStore.getState().setHover(null, null) })
    s = useSketchEditorStore.getState()
    expect(s.hoveredSelectionId).toBeNull()
    expect(s.hoveredPickKey).toBeNull()
  })

  it('the dispatcher\'s own applies never trip the reconcile', async () => {
    const originalSetHover = useSketchEditorStore.getState().setHover
    const setHover = vi.spyOn(useSketchEditorStore.getState(), 'setHover')
      .mockImplementation((id, key) => originalSetHover(id, key))
    try {
      pipeline.target.markClean()
      pipeline.resolveAsync = vi.fn().mockImplementation(async (_gl, cursor: { x: number }) => ({
        id: 1,
        layer: EDGE_LAYER_NAME,
        entityKey: cursor.x === 60 ? 'qB' : 'qA',
        pickKey: cursor.x === 60 ? 'b#edge#1' : 'b#edge#0',
        distancePx: 0,
      })) as unknown as typeof pipeline.resolveAsync

      renderHook(() => useIdBufferPointerDispatch({
        glRef: glRef as { current: import('three').WebGLRenderer | null },
        consumedLayers: new Set([EDGE_LAYER_NAME]),
      }))

      for (const x of [50, 60, 50]) {
        await act(async () => {
          canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: 50 }))
          await Promise.resolve()
        })
        await flushHoverFrame()
      }

      // Three applies (the non-null writes; each teardown also clears the pair
      // before the adapter re-applies it) and three resolves: a reconcile of the
      // dispatcher's own writes would schedule an extra re-resolve per apply.
      expect(setHover.mock.calls.filter(([id]) => id !== null)).toHaveLength(3)
      expect(pipeline.resolveAsync).toHaveBeenCalledTimes(3)
      expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('qA')
    } finally {
      setHover.mockRestore()
    }
  })

  it('leaves a dimension-label hover alone when a foreign store write lands', async () => {
    const onOver = vi.fn()
    const onOut = vi.fn()
    registerDimCallbacks('c1', { onOver, onOut, onClick: () => {}, onDoubleClick: () => {}, onPointerDown: () => {} })

    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 1, layer: DIMENSION_LABEL_LAYER_NAME, entityKey: 'dim:c1', distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([DIMENSION_LABEL_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(onOver).toHaveBeenCalledTimes(1)

    // A label writes none of the hover fields, so a hover-field write by
    // another module is not a statement about the label: the reconcile must not
    // drop its own class or re-resolve behind it.
    act(() => { useSketchEditorStore.getState().setHover('qElsewhere', null) })
    await flushHoverFrame()

    expect(onOver).toHaveBeenCalledTimes(1)
    expect(onOut).not.toHaveBeenCalled()
    expect(pipeline.resolveAsync).toHaveBeenCalledTimes(1)
  })

  // A4: a foreign clear while the pointer sits still must not wait for a move.
  // The highlight comes back at the last cursor, and a dirty buffer defers that
  // one resolve to the pipeline's clean-render signal instead of reading stale
  // pixels. Pointer-leave cancels the pending retry.
  it('re-resolves the hover at the last cursor after a foreign clear', async () => {
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 1, layer: EDGE_LAYER_NAME, entityKey: 'qA', pickKey: 'b#edge#0', distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([EDGE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('qA')

    act(() => { useSketchEditorStore.getState().setHover(null, null) })
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()

    // No pointer event: the scheduled resolve alone puts it back.
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('qA')
  })

  it('defers the post-clear re-resolve until the dirty buffer renders clean', async () => {
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 1, layer: EDGE_LAYER_NAME, entityKey: 'qA', pickKey: 'b#edge#0', distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([EDGE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('qA')
    const resolvesBefore = vi.mocked(pipeline.resolveAsync).mock.calls.length

    pipeline.markDirty('test')
    act(() => { useSketchEditorStore.getState().setHover(null, null) })
    expect(vi.mocked(pipeline.resolveAsync).mock.calls.length).toBe(resolvesBefore)

    pipeline.render(goodRenderer(), new THREE.Camera())
    await flushHoverFrame()
    expect(vi.mocked(pipeline.resolveAsync).mock.calls.length).toBe(resolvesBefore + 1)
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('qA')
  })

  it('pointer-leave cancels a pending post-clear re-resolve', async () => {
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockImplementation(async () => ({
      id: 1, layer: EDGE_LAYER_NAME, entityKey: 'qA', pickKey: 'b#edge#0', distancePx: 0,
    })) as unknown as typeof pipeline.resolveAsync

    renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([EDGE_LAYER_NAME]),
    }))

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    const resolvesBefore = vi.mocked(pipeline.resolveAsync).mock.calls.length

    pipeline.markDirty('test')
    act(() => { useSketchEditorStore.getState().setHover(null, null) })
    expect(vi.mocked(pipeline.resolveAsync).mock.calls.length).toBe(resolvesBefore)

    act(() => { canvas.dispatchEvent(new Event('pointerleave')) })
    pipeline.render(goodRenderer(), new THREE.Camera())
    await flushHoverFrame()

    expect(vi.mocked(pipeline.resolveAsync).mock.calls.length).toBe(resolvesBefore)
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
  })
})
