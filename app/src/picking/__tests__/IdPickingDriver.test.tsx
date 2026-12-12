import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'
import * as THREE from 'three'

// Capture the frame callback and let the mocked useThree expose a renderer and
// size the test controls. The driver's whole job is this per-frame body, so the
// R3F seam has to be mocked to reach it without a Canvas.
const r3f = vi.hoisted(() => ({
  gl: null as unknown,
  size: { width: 800, height: 600 },
  frame: null as ((state: { camera: THREE.Camera }) => void) | null,
  invalidate: null as unknown,
}))

const toast = vi.hoisted(() => ({
  warn: null as unknown,
}))

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ gl: r3f.gl, size: r3f.size, invalidate: r3f.invalidate }),
  useFrame: (cb: (state: { camera: THREE.Camera }) => void) => { r3f.frame = cb },
}))

// The pipeline has no store access, so the driver is the one that forwards a
// latched layer to the user-visible warn channel.
vi.mock('@/contexts/ToastContext', () => ({
  useToastSafe: () => toast,
}))

import IdPickingDriver from '../IdPickingDriver'
import { getLivePipeline, setLivePipeline } from '../IdPipelineContext'
import { FACE_LAYER_NAME } from '../FaceIdLayer'

function fakeGl(withDrawingBuffer: boolean): THREE.WebGLRenderer {
  const gl: Record<string, unknown> = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    autoClear: true,
    getClearColor: () => {},
    getClearAlpha: () => 0,
    setClearColor: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: () => {},
    getViewport: () => new THREE.Vector4(),
    setViewport: () => {},
    getScissor: () => new THREE.Vector4(),
    setScissor: () => {},
    getScissorTest: () => false,
    setScissorTest: () => {},
    readRenderTargetPixels: () => {},
    domElement: document.createElement('canvas'),
  }
  if (withDrawingBuffer) {
    gl.getDrawingBufferSize = (v: THREE.Vector2) => v.set(800, 600)
  }
  return gl as unknown as THREE.WebGLRenderer
}

function orthoCamera(): THREE.OrthographicCamera {
  const cam = new THREE.OrthographicCamera(-100, 100, 100, -100, -1000, 1000)
  cam.position.set(0, 0, 100)
  cam.updateMatrixWorld(true)
  cam.updateProjectionMatrix()
  return cam
}

describe('IdPickingDriver frame loop', () => {
  beforeEach(() => {
    r3f.invalidate = vi.fn()
    toast.warn = vi.fn()
  })

  afterEach(() => { setLivePipeline(null) })

  // An OrbitControls wheel-zoom on an orthographic camera scales only the
  // projection matrix; a world-matrix-only snapshot missed it and left the ID
  // buffer stale. This pins that a projection-only change dirties and repaints,
  // and that an unchanged camera does not.
  it('an orthographic dolly marks the pipeline dirty and repaints exactly once', () => {
    r3f.gl = fakeGl(true)
    r3f.size = { width: 800, height: 600 }
    const camera = orthoCamera()
    render(<IdPickingDriver />)
    const pipeline = getLivePipeline()!
    expect(pipeline).not.toBeNull()

    act(() => { r3f.frame!({ camera }) })
    const afterFirst = pipeline.getRenderCount()
    expect(afterFirst).toBe(1)

    act(() => {
      camera.zoom = 2
      camera.updateProjectionMatrix()
      r3f.frame!({ camera })
    })
    expect(pipeline.getRenderCount()).toBe(afterFirst + 1)

    // The pose is now recorded: a frame with no camera movement must not repaint.
    act(() => { r3f.frame!({ camera }) })
    expect(pipeline.getRenderCount()).toBe(afterFirst + 1)
  })

  it('falls back to the CSS size when the renderer has no drawing-buffer query', () => {
    r3f.gl = fakeGl(false)
    r3f.size = { width: 640, height: 480 }
    render(<IdPickingDriver />)
    const pipeline = getLivePipeline()!

    expect(pipeline.target.getWidth()).toBe(640)
    expect(pipeline.target.getHeight()).toBe(480)
  })

  it('clamps an unmeasured (zero) canvas size to a 1x1 target', () => {
    // R3F reports 0 before the canvas has measured; a zero-size WebGLRenderTarget
    // is invalid, so the fallback must floor at one pixel.
    r3f.gl = fakeGl(false)
    r3f.size = { width: 0, height: 0 }
    render(<IdPickingDriver />)
    const pipeline = getLivePipeline()!

    expect(pipeline.target.getWidth()).toBe(1)
    expect(pipeline.target.getHeight()).toBe(1)
  })

  it('installs invalidate as the frame requester on mount and clears it on unmount', () => {
    r3f.gl = fakeGl(true)
    r3f.size = { width: 800, height: 600 }
    const invalidate = vi.fn()
    r3f.invalidate = invalidate
    const view = render(<IdPickingDriver />)
    const pipeline = getLivePipeline()!

    // markDirty only requests from a clean target, so settle the mount's dirty
    // state first (as the mount frame would).
    pipeline.target.markClean()
    pipeline.markDirty('registration')
    expect(invalidate).toHaveBeenCalledTimes(1)

    view.unmount()
    invalidate.mockClear()
    // The unmounted pipeline must not reach the canvas it no longer owns.
    pipeline.target.markClean()
    pipeline.markDirty('after-unmount')
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('re-installs the requester on the fresh pipeline after a Suspense-style reveal', () => {
    r3f.gl = fakeGl(true)
    r3f.size = { width: 800, height: 600 }
    const invalidate = vi.fn()
    r3f.invalidate = invalidate

    const view = render(<IdPickingDriver />)
    const first = getLivePipeline()!
    view.unmount()

    render(<IdPickingDriver />)
    const second = getLivePipeline()!
    expect(second).not.toBe(first)

    invalidate.mockClear()
    second.target.markClean()
    second.markDirty('registration')
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it('does not request a frame from the camera-change mark inside useFrame', () => {
    r3f.gl = fakeGl(true)
    r3f.size = { width: 800, height: 600 }
    const invalidate = vi.fn()
    r3f.invalidate = invalidate
    render(<IdPickingDriver />)
    const pipeline = getLivePipeline()!
    const camera = orthoCamera()

    // Settle the mount frame first so only the camera change can dirty below.
    act(() => { r3f.frame!({ camera }) })
    expect(pipeline.isDirty()).toBe(false)
    invalidate.mockClear()

    act(() => {
      camera.zoom = 2
      camera.updateProjectionMatrix()
      r3f.frame!({ camera })
    })

    // The in-frame mark is consumed by tryRender in the same frame; an
    // invalidate issued here would cost two more frames.
    expect(invalidate).not.toHaveBeenCalled()
    expect(pipeline.getLastDirtyReason()).toBe('camera-projection')
    expect(pipeline.getRenderCount()).toBe(2)
    expect(pipeline.isDirty()).toBe(false)
  })

  it('forwards a latched layer to the warn channel exactly once', () => {
    r3f.gl = fakeGl(true)
    r3f.size = { width: 800, height: 600 }
    const warn = vi.fn()
    toast.warn = warn
    render(<IdPickingDriver />)
    const pipeline = getLivePipeline()!

    pipeline.faceLayer.registerPart({
      partKey: 'b1',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      triangleToFace: new Uint32Array([0]),
      faceQueries: ['face@q'],
    })
    const faceScene = pipeline.faceLayer.scene
    ;(r3f.gl as unknown as Record<string, unknown>).render = (scene: THREE.Scene) => {
      if (scene === faceScene) throw new Error('layer render exploded')
    }
    const warnConsole = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const camera = orthoCamera()
      act(() => { r3f.frame!({ camera }) })
      expect(warn).not.toHaveBeenCalled()
      act(() => { r3f.frame!({ camera }) })
      expect(pipeline.getLatchedLayers()).toEqual([FACE_LAYER_NAME])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Picking on faces stopped'))
    } finally {
      warnConsole.mockRestore()
    }
  })
})
