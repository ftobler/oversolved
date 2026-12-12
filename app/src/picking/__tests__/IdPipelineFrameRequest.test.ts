// The demand-loop contract: a dirty mark from outside a frame asks for the
// frame that renders it, a failed layer asks for its own retry, and a latched
// layer comes back when its content changes instead of staying off for the
// session. Before this, all three rode on a frame nobody requested, so a
// registration that landed after a frame left every later resolve null.
import { describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import { IdPipeline } from '../IdPipeline'
import { FACE_LAYER_NAME } from '../FaceIdLayer'

function registerOneFace(p: IdPipeline, partKey: string): void {
  p.faceLayer.registerPart({
    partKey,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    triangleToFace: new Uint32Array([0]),
    faceQueries: ['face@q'],
  })
}

function goodRenderer(rendered?: THREE.Scene[]): THREE.WebGLRenderer {
  return {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    autoClear: true,
    getClearColor: () => {},
    getClearAlpha: () => 0,
    setClearColor: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: (scene: THREE.Scene) => { rendered?.push(scene) },
  } as unknown as THREE.WebGLRenderer
}

function failingRenderer(failScene: THREE.Scene): THREE.WebGLRenderer {
  return {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    autoClear: true,
    getClearColor: () => {},
    getClearAlpha: () => 0,
    setClearColor: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: (scene: THREE.Scene) => {
      if (scene === failScene) throw new Error('layer render exploded')
    },
  } as unknown as THREE.WebGLRenderer
}

const CAMERA = new THREE.Camera()

describe('IdPipeline frame requests', () => {
  it('asks for one frame per clean-to-dirty edge, not per mark', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    const request = vi.fn()
    p.setRequestFrame(request)
    p.target.markClean()

    p.markDirty('first')
    expect(request).toHaveBeenCalledTimes(1)

    // A burst of registrations while the buffer is already dirty is one frame.
    p.markDirty('second')
    expect(request).toHaveBeenCalledTimes(1)

    p.render(goodRenderer(), CAMERA)
    expect(p.isDirty()).toBe(false)

    p.markDirty('third')
    expect(request).toHaveBeenCalledTimes(2)
    p.dispose()
  })

  it('never requests a frame for the driver\'s in-frame mark', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    const request = vi.fn()
    p.setRequestFrame(request)
    p.target.markClean()

    // The camera-change mark is consumed by tryRender in the same frame; asking
    // from inside a frame would cost two more frames (see sceneInvalidation).
    p.markDirty('camera-projection', { inFrame: true })

    expect(request).not.toHaveBeenCalled()
    expect(p.isDirty()).toBe(true)
    p.dispose()
  })

  it('requests a frame when the section toggles (the pick image changed, the camera did not)', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    const request = vi.fn()
    p.setRequestFrame(request)
    p.target.markClean()

    p.setSectionActive(true)

    expect(request).toHaveBeenCalledTimes(1)
    // The stencil swap dirties its own target too; the mark must not lose the
    // request to that internal dirty flag.
    expect(p.isDirty()).toBe(true)
    expect(p.getLastDirtyReason()).toBe('section')
    p.dispose()
  })

  it('requests one retry frame after a layer throws, and none after a clean render', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerOneFace(p, 'b1')
    const request = vi.fn()
    p.setRequestFrame(request)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      p.target.markDirty()
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(p.isDirty()).toBe(true)
      expect(request).toHaveBeenCalledTimes(1)

      request.mockClear()
      p.render(goodRenderer(), CAMERA)
      expect(p.isDirty()).toBe(false)
      expect(request).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      p.dispose()
    }
  })

  it('latches after two failures, reports the transition once and stops retrying', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerOneFace(p, 'b1')
    const request = vi.fn()
    p.setRequestFrame(request)
    const onLatched = vi.fn()
    p.onLayerLatched = onLatched
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      p.target.markDirty()
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(p.isDirty()).toBe(true)
      expect(request).toHaveBeenCalledTimes(1)

      request.mockClear()
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(p.getLatchedLayers()).toEqual([FACE_LAYER_NAME])
      expect(onLatched).toHaveBeenCalledTimes(1)
      expect(onLatched).toHaveBeenCalledWith(FACE_LAYER_NAME, expect.any(Error))
      // The amputation is deliberate, so the buffer may go clean and no retry
      // frame is asked for it.
      expect(p.isDirty()).toBe(false)
      expect(request).not.toHaveBeenCalled()

      // Subsequent renders skip the latched layer: no second report, no retry.
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(onLatched).toHaveBeenCalledTimes(1)
      expect(request).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      p.dispose()
    }
  })

  it('a registration on a latched layer clears the latch, resets the streak and requests a frame', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerOneFace(p, 'b1')
    const request = vi.fn()
    p.setRequestFrame(request)
    const onLatched = vi.fn()
    p.onLayerLatched = onLatched
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      p.target.markDirty()
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(p.getLatchedLayers()).toEqual([FACE_LAYER_NAME])

      request.mockClear()
      onLatched.mockClear()
      registerOneFace(p, 'b2')

      expect(p.getLatchedLayers()).toEqual([])
      expect(request).toHaveBeenCalledTimes(1)
      expect(onLatched).not.toHaveBeenCalled()

      // The re-admitted layer renders again, and its failure streak starts over:
      // one throw is a transient, not an immediate re-latch.
      const rendered: THREE.Scene[] = []
      p.render(goodRenderer(rendered), CAMERA)
      expect(rendered).toContain(p.faceLayer.scene)
      expect(p.isDirty()).toBe(false)

      // A render only runs from a dirty buffer in production, so dirty it the
      // way the next requested frame would.
      p.target.markDirty()
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(p.getLatchedLayers()).toEqual([])
      expect(p.isDirty()).toBe(true)
    } finally {
      warn.mockRestore()
      p.dispose()
    }
  })

  it('notifies render-complete only after a pass that leaves the buffer clean', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerOneFace(p, 'b1')
    const complete = vi.fn()
    const unsubscribe = p.subscribeRenderComplete(complete)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      p.target.markDirty()
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(complete).not.toHaveBeenCalled()

      p.render(goodRenderer(), CAMERA)
      expect(complete).toHaveBeenCalledTimes(1)

      unsubscribe()
      p.target.markDirty()
      p.render(goodRenderer(), CAMERA)
      expect(complete).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
      p.dispose()
    }
  })

  it('behaves as before when no requester is installed (headless and existing tests)', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerOneFace(p, 'b1')
    p.target.markClean()

    p.markDirty('headless')
    expect(p.isDirty()).toBe(true)

    p.render(goodRenderer(), CAMERA)
    expect(p.isDirty()).toBe(false)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      p.target.markDirty()
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      p.render(failingRenderer(p.faceLayer.scene), CAMERA)
      expect(p.getLatchedLayers()).toEqual([FACE_LAYER_NAME])
      expect(p.isDirty()).toBe(false)
    } finally {
      warn.mockRestore()
      p.dispose()
    }
  })
})
