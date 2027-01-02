// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import type { EdgeCurve } from '@/kernel/partBundle'
import type { PartLook } from '@/types/cad'
import { INITIAL_CAMERA } from '@/components/Viewport/cameraConstants'
import { ENV_HDR_URL, ENV_INTENSITY } from '@/components/Viewport/envConstants'
import { COLOR_PART_DEFAULT } from '@/components/Geometry3D/constants'
import {
  renderHeadlessMeshes,
  resetHeadlessEnvironmentCacheForTest,
  type HeadlessMesh,
  type HeadlessPmrem,
  type HeadlessRenderOptions,
} from '@/preview/headlessRender'
import { fitToHome } from '@/components/Viewport/cameraController'

const h = vi.hoisted(() => ({ capture: vi.fn() }))

vi.mock('@/components/Viewport/captureThumbnail', () => ({ captureThumbnail: h.capture }))

vi.mock('@/components/Viewport/cameraController', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Viewport/cameraController')>()
  return { ...actual, fitToHome: vi.fn(actual.fitToHome) }
})

const BOX_VERTICES = new Float32Array([
  0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
  0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
])
const BOX_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
])

function lineEdge(id: string, a: [number, number, number], b: [number, number, number]): EdgeCurve {
  return {
    id,
    kind: 'line',
    point: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    endpoints: [a, b],
  }
}

function boxMesh(overrides: Partial<HeadlessMesh> = {}): HeadlessMesh {
  return {
    vertices: BOX_VERTICES,
    indices: BOX_INDICES,
    faceIdsPerTriangle: new Uint32Array(BOX_INDICES.length / 3),
    edges: [lineEdge('left', [0, 0, 0], [0, 10, 0])],
    ...overrides,
  }
}

interface FakeRenderer {
  domElement: HTMLCanvasElement
  setPixelRatio: ReturnType<typeof vi.fn>
  setSize: ReturnType<typeof vi.fn>
  setClearColor: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  forceContextLoss: ReturnType<typeof vi.fn>
  toneMapping: number
  toneMappingExposure: number
  outputColorSpace: string
}

function fakeRenderers() {
  const renderers: FakeRenderer[] = []
  const createRenderer = vi.fn((canvas: HTMLCanvasElement) => {
    const renderer: FakeRenderer = {
      domElement: canvas,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      setClearColor: vi.fn(),
      dispose: vi.fn(),
      forceContextLoss: vi.fn(),
      toneMapping: 0,
      toneMappingExposure: 0,
      outputColorSpace: '',
    }
    renderers.push(renderer)
    return renderer as unknown as THREE.WebGLRenderer
  })
  return { createRenderer, renderers }
}

interface FakePmrem extends HeadlessPmrem {
  fromEquirectangular: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}

interface FakeTarget {
  texture: THREE.Texture
  dispose: ReturnType<typeof vi.fn>
}

function fakeHdr() {
  const source = new THREE.Texture()
  const loadHdr = vi.fn(async () => source)
  const targets: FakeTarget[] = []
  const pmrems: FakePmrem[] = []
  const createPmrem = vi.fn((_renderer: THREE.WebGLRenderer): HeadlessPmrem => {
    const target: FakeTarget = { texture: new THREE.Texture(), dispose: vi.fn() }
    const pmrem: FakePmrem = {
      fromEquirectangular: vi.fn(() => target),
      dispose: vi.fn(),
    }
    targets.push(target)
    pmrems.push(pmrem)
    return pmrem
  })
  return { source, loadHdr, createPmrem, targets, pmrems }
}

function optionsWithHdr(): { options: HeadlessRenderOptions; hdr: ReturnType<typeof fakeHdr>; fake: ReturnType<typeof fakeRenderers> } {
  const fake = fakeRenderers()
  const hdr = fakeHdr()
  return {
    options: { createRenderer: fake.createRenderer, loadHdr: hdr.loadHdr, createPmrem: hdr.createPmrem },
    hdr,
    fake,
  }
}

function capturedScene(): THREE.Scene {
  return h.capture.mock.calls.at(-1)![1] as THREE.Scene
}

function capturedCamera(): THREE.OrthographicCamera {
  return h.capture.mock.calls.at(-1)![2] as THREE.OrthographicCamera
}

describe('headlessRender', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetHeadlessEnvironmentCacheForTest()
    h.capture.mockResolvedValue('data:image/png;base64,AAAA')
  })

  afterEach(() => {
    resetHeadlessEnvironmentCacheForTest()
  })

  it('builds a box mesh and B-rep edges in the body look, defaulting a missing look', async () => {
    const { options } = optionsWithHdr()
    const look: PartLook = { color: '#ff0000', metalness: 1 }
    const result = await renderHeadlessMeshes([
      boxMesh({ look }),
      boxMesh(),
    ], options)

    expect(result).toBe('data:image/png;base64,AAAA')
    const scene = capturedScene()
    const meshes = scene.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh)
    const lines = scene.children.filter((child): child is THREE.LineSegments => child instanceof THREE.LineSegments)
    expect(meshes).toHaveLength(2)
    expect(lines).toHaveLength(2)

    const positions = meshes[0].geometry.getAttribute('position').array
    expect(Array.from(positions)).toEqual(Array.from(BOX_VERTICES))
    expect(Array.from(meshes[0].geometry.getIndex()!.array)).toEqual(Array.from(BOX_INDICES))

    const materials = meshes.map(mesh => mesh.material as THREE.MeshPhysicalMaterial)
    expect(materials[0].color.getHexString()).toBe(new THREE.Color('#ff0000').getHexString())
    expect(materials[0].metalness).toBe(1)
    expect(materials[1].color.getHexString()).toBe(new THREE.Color(COLOR_PART_DEFAULT).getHexString())

    // One line edge, sampled to one segment pair.
    expect(Array.from(lines[0].geometry.getAttribute('position').array))
      .toEqual([0, 0, 0, 0, 10, 0])
  })

  it('filters hidden edges by their source index before sampling', async () => {
    const { options } = optionsWithHdr()
    const edges = [
      lineEdge('hidden', [0, 0, 0], [10, 0, 0]),
      lineEdge('shown', [0, 0, 0], [0, 10, 0]),
    ]
    await renderHeadlessMeshes([boxMesh({ edges, hiddenEdges: [0] })], options)

    const lines = capturedScene().children.filter(
      (child): child is THREE.LineSegments => child instanceof THREE.LineSegments,
    )
    expect(Array.from(lines[0].geometry.getAttribute('position').array))
      .toEqual([0, 0, 0, 0, 10, 0])
  })

  it('frames the camera through fitToHome at the thumbnail margin', async () => {
    const { options } = optionsWithHdr()
    await renderHeadlessMeshes([boxMesh()], options)

    const fitMock = vi.mocked(fitToHome)
    expect(fitMock).toHaveBeenCalledTimes(1)
    const [cameraArg, controlsArg, partsArg, sceneArg] = fitMock.mock.calls[0]
    expect(cameraArg).toBeInstanceOf(THREE.OrthographicCamera)
    expect(controlsArg).toBeNull()
    expect(sceneArg).toBeNull()
    expect(Object.values(partsArg!)).toHaveLength(1)
    expect(Array.from(Object.values(partsArg!)[0].mesh!.vertices as Float32Array))
      .toEqual(Array.from(BOX_VERTICES))

    const camera = capturedCamera()
    const home = new THREE.Vector3(...INITIAL_CAMERA.position).normalize()
    const direction = camera.position.clone().sub(new THREE.Vector3(5, 5, 5)).normalize()
    expect(direction.x).toBeCloseTo(home.x, 6)
    expect(direction.y).toBeCloseTo(home.y, 6)
    expect(direction.z).toBeCloseTo(home.z, 6)

    const actual = await vi.importActual<typeof import('@/components/Viewport/cameraController')>(
      '@/components/Viewport/cameraController',
    )
    const baseline = new THREE.OrthographicCamera(-512, 512, 384, -384, INITIAL_CAMERA.near, INITIAL_CAMERA.far)
    baseline.position.set(...INITIAL_CAMERA.position)
    baseline.zoom = 80
    expect(actual.fitToHome(baseline, null, { body_0: { mesh: { vertices: BOX_VERTICES, faces: BOX_INDICES } } as never }, null)).toBe(true)
    expect(camera.zoom).toBeCloseTo(baseline.zoom, 9)
  })

  it('returns null when there is no indexed body or the fit fails', async () => {
    const { options, fake } = optionsWithHdr()
    expect(await renderHeadlessMeshes([boxMesh({ indices: new Uint32Array(0) })], options)).toBeNull()
    expect(fake.createRenderer).not.toHaveBeenCalled()

    vi.mocked(fitToHome).mockReturnValueOnce(false)
    expect(await renderHeadlessMeshes([boxMesh()], options)).toBeNull()
    expect(fake.createRenderer).not.toHaveBeenCalled()
    expect(h.capture).not.toHaveBeenCalled()
  })

  it('sets the transparent clear and editor tone mapping on a 1x1 offscreen canvas', async () => {
    const { options, fake } = optionsWithHdr()
    h.capture.mockImplementationOnce(async (gl) => {
      const canvas = (gl as unknown as FakeRenderer).domElement
      expect(document.body.contains(canvas)).toBe(true)
      expect(canvas.style.width).toBe('1px')
      expect(canvas.style.height).toBe('1px')
      return 'data:image/png;base64,AAAA'
    })

    await renderHeadlessMeshes([boxMesh()], options)
    expect(fake.renderers).toHaveLength(1)
    const renderer = fake.renderers[0]
    expect(renderer.setPixelRatio).toHaveBeenCalledWith(1)
    expect(renderer.setSize).toHaveBeenCalledWith(1024, 768, false)
    expect(renderer.setClearColor).toHaveBeenCalledWith(0x000000, 0)
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping)
    expect(renderer.toneMappingExposure).toBe(1)
    expect(renderer.outputColorSpace).toBe(THREE.SRGBColorSpace)

    const camera = capturedCamera()
    expect(camera.left).toBe(-512)
    expect(camera.right).toBe(512)
    expect(camera.top).toBe(384)
    expect(camera.bottom).toBe(-384)
    expect(document.body.querySelector('canvas')).toBeNull()
  })

  it('disposes geometry, materials and the renderer and loses the context after a capture', async () => {
    const { options, fake } = optionsWithHdr()
    const geometryDisposes: ReturnType<typeof vi.fn>[] = []
    const materialDisposes: ReturnType<typeof vi.fn>[] = []
    h.capture.mockImplementationOnce(async (_gl, scene) => {
      (scene as THREE.Scene).traverse((object: THREE.Object3D) => {
        const drawable = object as Partial<THREE.Mesh>
        if (drawable.geometry) {
          drawable.geometry.dispose = vi.fn()
          geometryDisposes.push(drawable.geometry.dispose as ReturnType<typeof vi.fn>)
        }
        if (drawable.material) {
          const material = drawable.material as THREE.Material
          material.dispose = vi.fn()
          materialDisposes.push(material.dispose as ReturnType<typeof vi.fn>)
        }
      })
      return 'data:image/png;base64,AAAA'
    })

    await renderHeadlessMeshes([boxMesh()], options)

    expect(geometryDisposes.length).toBe(2)
    expect(materialDisposes.length).toBe(2)
    for (const dispose of [...geometryDisposes, ...materialDisposes]) {
      expect(dispose).toHaveBeenCalled()
    }
    const renderer = fake.renderers[0]
    expect(renderer.dispose).toHaveBeenCalled()
    expect(renderer.forceContextLoss).toHaveBeenCalled()
    expect(renderer.dispose.mock.invocationCallOrder[0])
      .toBeLessThan(renderer.forceContextLoss.mock.invocationCallOrder[0])
    expect(document.body.querySelector('canvas')).toBeNull()
  })

  it('returns null on a throwing capture but still cleans up the scene and renderer', async () => {
    const { options, fake } = optionsWithHdr()
    const geometryDisposes: ReturnType<typeof vi.fn>[] = []
    h.capture.mockImplementationOnce(async (_gl, scene) => {
      (scene as THREE.Scene).traverse((object: THREE.Object3D) => {
        const drawable = object as Partial<THREE.Mesh>
        if (drawable.geometry) {
          drawable.geometry.dispose = vi.fn()
          geometryDisposes.push(drawable.geometry.dispose as ReturnType<typeof vi.fn>)
        }
      })
      throw new Error('context lost')
    })

    await expect(renderHeadlessMeshes([boxMesh()], options)).resolves.toBeNull()
    for (const dispose of geometryDisposes) expect(dispose).toHaveBeenCalled()
    expect(fake.renderers[0].dispose).toHaveBeenCalled()
    expect(fake.renderers[0].forceContextLoss).toHaveBeenCalled()
    expect(document.body.querySelector('canvas')).toBeNull()
  })

  it('passes captureThumbnail null through unchanged', async () => {
    const { options } = optionsWithHdr()
    h.capture.mockResolvedValueOnce(null)
    expect(await renderHeadlessMeshes([boxMesh()], options)).toBeNull()
    expect(h.capture).toHaveBeenCalledTimes(1)
  })

  it('loads the HDR once and runs PMREM per renderer, disposing each target with its renderer', async () => {
    const { options, hdr, fake } = optionsWithHdr()
    const result = await renderHeadlessMeshes([boxMesh()], options)
    expect(result).toBe('data:image/png;base64,AAAA')
    expect(hdr.loadHdr).toHaveBeenCalledWith(ENV_HDR_URL)
    expect(hdr.createPmrem).toHaveBeenCalledTimes(1)
    expect(hdr.createPmrem).toHaveBeenCalledWith(fake.renderers[0])
    expect(hdr.pmrems[0].fromEquirectangular).toHaveBeenCalledWith(hdr.source)
    expect(hdr.pmrems[0].dispose).toHaveBeenCalled()
    expect(hdr.targets[0].dispose).toHaveBeenCalled()
    expect(hdr.targets[0].dispose.mock.invocationCallOrder[0])
      .toBeLessThan(fake.renderers[0].dispose.mock.invocationCallOrder[0])

    const firstScene = capturedScene()
    expect(firstScene.environment).toBe(hdr.targets[0].texture)
    expect(firstScene.environmentIntensity).toBe(ENV_INTENSITY)
    const euler = new THREE.Euler().setFromQuaternion(capturedCamera().quaternion, 'YXZ')
    expect(firstScene.environmentRotation.x).toBeCloseTo(euler.x, 12)
    expect(firstScene.environmentRotation.y).toBeCloseTo(euler.y, 12)
    expect(firstScene.environmentRotation.z).toBeCloseTo(euler.z, 12)

    await renderHeadlessMeshes([boxMesh()], options)
    expect(hdr.loadHdr).toHaveBeenCalledTimes(1)
    expect(hdr.createPmrem).toHaveBeenCalledTimes(2)
    expect(hdr.createPmrem).toHaveBeenLastCalledWith(fake.renderers[1])
    expect(hdr.pmrems[1].fromEquirectangular).toHaveBeenCalledWith(hdr.source)
    expect(hdr.pmrems[1].dispose).toHaveBeenCalled()
    expect(hdr.targets[1].dispose).toHaveBeenCalled()
    const secondScene = capturedScene()
    expect(secondScene.environment).toBe(hdr.targets[1].texture)
    expect(secondScene.environment).not.toBe(firstScene.environment)
    expect(secondScene.environment).not.toBeNull()
  })

  it('keeps the capture result when cleanup throws', async () => {
    const source = new THREE.Texture()
    const target = {
      texture: new THREE.Texture(),
      dispose: vi.fn(() => { throw new Error('target dispose failed') }),
    }
    const pmrem: HeadlessPmrem = {
      fromEquirectangular: vi.fn(() => target),
      dispose: vi.fn(() => { throw new Error('pmrem dispose failed') }),
    }
    const fake = fakeRenderers()
    const createRenderer = vi.fn((canvas: HTMLCanvasElement) => {
      const renderer = fake.createRenderer(canvas) as unknown as FakeRenderer
      renderer.dispose.mockImplementation(() => { throw new Error('renderer dispose failed') })
      renderer.forceContextLoss.mockImplementation(() => { throw new Error('context loss failed') })
      return renderer as unknown as THREE.WebGLRenderer
    })
    h.capture.mockImplementationOnce(async (_gl, scene) => {
      (scene as THREE.Scene).traverse((object: THREE.Object3D) => {
        const drawable = object as Partial<THREE.Mesh>
        if (drawable.geometry) {
          drawable.geometry.dispose = vi.fn(() => { throw new Error('geometry dispose failed') })
        }
        if (drawable.material) {
          const material = drawable.material as THREE.Material
          material.dispose = vi.fn(() => { throw new Error('material dispose failed') })
        }
      })
      return 'data:image/png;base64,AAAA'
    })

    const result = await renderHeadlessMeshes([boxMesh()], {
      createRenderer,
      loadHdr: vi.fn(async () => source),
      createPmrem: () => pmrem,
    })

    expect(result).toBe('data:image/png;base64,AAAA')
    expect(target.dispose).toHaveBeenCalled()
    expect(fake.renderers[0].dispose).toHaveBeenCalled()
    expect(fake.renderers[0].forceContextLoss).toHaveBeenCalled()
  })

  it('falls back to directional and ambient lights when the HDR load fails', async () => {
    const fake = fakeRenderers()
    const loadHdr = vi.fn(async () => { throw new Error('404') })
    const createPmrem = vi.fn(() => { throw new Error('unused') })
    const result = await renderHeadlessMeshes([boxMesh()], {
      createRenderer: fake.createRenderer,
      loadHdr,
      createPmrem,
    })

    expect(result).toBe('data:image/png;base64,AAAA')
    const scene = capturedScene()
    expect(scene.environment).toBeNull()
    expect(scene.children.some(child => child instanceof THREE.DirectionalLight)).toBe(true)
    expect(scene.children.some(child => child instanceof THREE.AmbientLight)).toBe(true)
  })
})
