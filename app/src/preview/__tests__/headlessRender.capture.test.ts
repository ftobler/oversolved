// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as THREE from 'three'
import { renderHeadlessMeshes, resetHeadlessEnvironmentCacheForTest } from '@/preview/headlessRender'
import type { EdgeCurve } from '@/kernel/partBundle'

// The real captureThumbnail runs here (no module mock): the offscreen scene
// must keep its scratch canvas hidden and out of layout even while the capture
// resizes the drawing buffer down and back up.

const BOX_VERTICES = new Float32Array([
  0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
  0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
])
const BOX_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
])
const EDGE: EdgeCurve = {
  id: 'e',
  kind: 'line',
  point: [0, 0, 0],
  endpoints: [[0, 0, 0], [0, 10, 0]],
}

function boxMesh() {
  return {
    vertices: BOX_VERTICES,
    indices: BOX_INDICES,
    faceIdsPerTriangle: new Uint32Array(BOX_INDICES.length / 3),
    edges: [EDGE],
  }
}

function makeFakeRenderer(canvas: HTMLCanvasElement, seenStyles: string[]) {
  const size = new THREE.Vector2()
  const setSize = vi.fn((width: number, height: number, updateStyle?: boolean) => {
    size.set(width, height)
    canvas.width = width
    canvas.height = height
    if (updateStyle !== false) {
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
    }
  })
  return {
    domElement: canvas,
    setPixelRatio: vi.fn(),
    setSize,
    getSize: (target: THREE.Vector2) => target.copy(size),
    setClearColor: vi.fn(),
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
    localClippingEnabled: true,
    toneMapping: 0,
    toneMappingExposure: 0,
    outputColorSpace: '',
    render: vi.fn(() => {
      seenStyles.push(`${canvas.style.position}|${canvas.style.visibility}|${canvas.style.width}|${canvas.style.height}`)
      expect(document.body.contains(canvas)).toBe(true)
    }),
  }
}

describe('headlessRender offscreen capture canvas', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetHeadlessEnvironmentCacheForTest()
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      width = 1024
      height = 768
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', FakeImage)
    const getContext = vi.fn((kind: string) => (
      kind === '2d'
        ? {
          drawImage: vi.fn(),
          getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) })),
        }
        : null
    ))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(getContext as unknown as HTMLCanvasElement['getContext'])
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    resetHeadlessEnvironmentCacheForTest()
  })

  it('keeps the scratch canvas hidden and offscreen through the real capture resize', async () => {
    const seenStyles: string[] = []
    let capturedCanvas: HTMLCanvasElement | null = null
    let renderer: ReturnType<typeof makeFakeRenderer> | null = null
    const createRenderer = vi.fn((canvas: HTMLCanvasElement) => {
      capturedCanvas = canvas
      renderer = makeFakeRenderer(canvas, seenStyles)
      return renderer as unknown as THREE.WebGLRenderer
    })
    const sourceTexture = new THREE.Texture()
    const target = { texture: new THREE.Texture(), dispose: vi.fn() }
    const pmrem = { fromEquirectangular: vi.fn(() => target), dispose: vi.fn() }

    const result = await renderHeadlessMeshes([boxMesh()], {
      createRenderer,
      loadHdr: vi.fn(async () => sourceTexture),
      createPmrem: () => pmrem,
    })

    expect(result).toBe('data:image/png;base64,AAAA')
    // Both the capture draw and the full-size repaint saw the hidden fixed 1px
    // box, never the 256x192 or 1024x768 CSS size.
    expect(seenStyles).toEqual(['fixed|hidden|1px|1px', 'fixed|hidden|1px|1px'])
    // Every resize kept updateStyle off, so the style stayed the scratch box.
    expect(renderer!.setSize.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(renderer!.setSize.mock.calls.every(call => call[2] === false)).toBe(true)
    const canvas = capturedCanvas!
    expect(canvas.style.position).toBe('fixed')
    expect(canvas.style.top).toBe('-10000px')
    expect(canvas.style.left).toBe('-10000px')
    expect(canvas.style.width).toBe('1px')
    expect(canvas.style.height).toBe('1px')
    expect(canvas.style.visibility).toBe('hidden')
    expect(canvas.isConnected).toBe(false)
    expect(document.body.querySelector('canvas')).toBeNull()
  })
})
