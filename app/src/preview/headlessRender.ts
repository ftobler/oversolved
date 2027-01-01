import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { captureThumbnail } from '@/components/Viewport/captureThumbnail'
import { fitToHome } from '@/components/Viewport/cameraController'
import { INITIAL_CAMERA, INITIAL_ZOOM } from '@/components/Viewport/cameraConstants'
import { ENV_HDR_URL, ENV_INTENSITY } from '@/components/Viewport/envConstants'
import { COLOR_PART_EDGE, partSurfaceLook } from '@/components/Geometry3D/constants'
import { buildPartSurfaceGeometry } from '@/components/Geometry3D/partGeometry'
import { assemblyPartMaterialProps } from '@/components/Geometry3D/partMaterial'
import { buildCurveSegments } from '@/utils/edgeSampling'
import type { PartLook, PartResult } from '@/types/cad'
import type { EdgeCurve } from '@/kernel/partBundle'

// Render-only thumbnail scene with no React, no R3F and no editor stores. It
// builds one offscreen WebGLRenderer, draws flat solved bodies in their own
// look with B-rep edges, frames them through the same home-direction fit the
// editor's thumbnail capture uses, and reuses captureThumbnail for the quarter
// sized draw and MAX_SIZE cap.

export interface HeadlessBody {
  vertices: Float32Array
  indices: Uint32Array
  faceIdsPerTriangle: Uint32Array
  edges: EdgeCurve[]
  hiddenEdges?: number[]
  look?: PartLook
}

export interface HeadlessPmrem {
  fromEquirectangular(texture: THREE.Texture): { texture: THREE.Texture }
  dispose(): void
}

export interface HeadlessRenderOptions {
  createRenderer?: (canvas: HTMLCanvasElement) => THREE.WebGLRenderer
  loadHdr?: (url: string) => Promise<THREE.Texture>
  createPmrem?: (renderer: THREE.WebGLRenderer) => HeadlessPmrem
}

const WIDTH = 1024
const HEIGHT = 768

const _euler = new THREE.Euler()

// The PMREM result is a plain render target texture, not a renderer-owned
// program, so one module-level copy can be shared by every headless capture
// instead of re-fetching and re-converting the 1.5 MB HDR per tile. A failed
// load clears the slot so a later capture can retry.
let environmentCache: Promise<THREE.Texture> | null = null

/** Test seam: drop the module-level environment cache so a fake loader runs. */
export function resetHeadlessEnvironmentCacheForTest(): void {
  environmentCache = null
}

function defaultCreateRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  return new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    logarithmicDepthBuffer: true,
  })
}

function defaultLoadHdr(url: string): Promise<THREE.Texture> {
  return new HDRLoader().loadAsync(url)
}

function defaultCreatePmrem(renderer: THREE.WebGLRenderer): HeadlessPmrem {
  return new THREE.PMREMGenerator(renderer)
}

function cachedEnvironment(
  renderer: THREE.WebGLRenderer,
  loadHdr: (url: string) => Promise<THREE.Texture>,
  createPmrem: (renderer: THREE.WebGLRenderer) => HeadlessPmrem,
): Promise<THREE.Texture> {
  if (environmentCache !== null) return environmentCache
  const pending = (async () => {
    const source = await loadHdr(ENV_HDR_URL)
    const pmrem = createPmrem(renderer)
    try {
      return pmrem.fromEquirectangular(source).texture
    } finally {
      source.dispose()
      pmrem.dispose()
    }
  })()
  environmentCache = pending
  pending.catch(() => {
    if (environmentCache === pending) environmentCache = null
  })
  return pending
}

function fitPartsOf(bodies: readonly HeadlessBody[]): Record<string, PartResult> {
  const parts: Record<string, PartResult> = {}
  bodies.forEach((body, index) => {
    const id = `body_${index}`
    parts[id] = {
      id,
      created_by: '',
      modified_by: [],
      mesh: { vertices: body.vertices, faces: body.indices },
    }
  })
  return parts
}

function addFallbackLights(scene: THREE.Scene): void {
  const directional = new THREE.DirectionalLight(0xffffff, 2.5)
  directional.position.set(
    INITIAL_CAMERA.position[0],
    INITIAL_CAMERA.position[1],
    INITIAL_CAMERA.position[2],
  )
  scene.add(directional)
  scene.add(new THREE.AmbientLight(0xffffff, 1.5))
}

export async function renderHeadlessBodies(
  bodies: readonly HeadlessBody[],
  options: HeadlessRenderOptions = {},
): Promise<string | null> {
  const createRenderer = options.createRenderer ?? defaultCreateRenderer
  const loadHdr = options.loadHdr ?? defaultLoadHdr
  const createPmrem = options.createPmrem ?? defaultCreatePmrem

  const scene = new THREE.Scene()
  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const renderable = bodies.filter(body => body.indices.length > 0)
  if (renderable.length === 0) return null

  let canvas: HTMLCanvasElement | null = null
  let renderer: THREE.WebGLRenderer | null = null
  try {
    for (const body of renderable) {
      const geometry = buildPartSurfaceGeometry({ vertices: body.vertices, faces: body.indices })
      geometries.push(geometry)
      const material = new THREE.MeshPhysicalMaterial(
        assemblyPartMaterialProps(partSurfaceLook({ ...body.look })),
      )
      materials.push(material)
      scene.add(new THREE.Mesh(geometry, material))

      const hidden = body.hiddenEdges && body.hiddenEdges.length > 0
        ? new Set(body.hiddenEdges)
        : null
      const edges = hidden === null
        ? body.edges
        : body.edges.filter((_edge, index) => !hidden.has(index))
      const positions = buildCurveSegments(edges)
      if (positions.length > 0) {
        const edgeGeometry = new THREE.BufferGeometry()
        edgeGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
        geometries.push(edgeGeometry)
        const edgeMaterial = new THREE.LineBasicMaterial({ color: COLOR_PART_EDGE })
        materials.push(edgeMaterial)
        scene.add(new THREE.LineSegments(edgeGeometry, edgeMaterial))
      }
    }

    const camera = new THREE.OrthographicCamera(
      -512, 512, 384, -384, INITIAL_CAMERA.near, INITIAL_CAMERA.far,
    )
    camera.position.set(
      INITIAL_CAMERA.position[0],
      INITIAL_CAMERA.position[1],
      INITIAL_CAMERA.position[2],
    )
    camera.zoom = INITIAL_ZOOM

    if (!fitToHome(camera, null, fitPartsOf(renderable), null)) return null

    canvas = document.createElement('canvas')
    canvas.style.width = '1px'
    canvas.style.height = '1px'
    document.body.appendChild(canvas)
    renderer = createRenderer(canvas)
    renderer.setPixelRatio(1)
    renderer.setSize(WIDTH, HEIGHT, false)
    renderer.setClearColor(0x000000, 0)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1
    renderer.outputColorSpace = THREE.SRGBColorSpace

    try {
      scene.environment = await cachedEnvironment(renderer, loadHdr, createPmrem)
      scene.environmentIntensity = ENV_INTENSITY
    } catch {
      addFallbackLights(scene)
    }

    // Match EnvLight's rotation rule so the environment sits in the same
    // orientation in the headless frame as it does in the editor.
    _euler.setFromQuaternion(camera.quaternion, 'YXZ')
    scene.environmentRotation.set(_euler.x, _euler.y, _euler.z)

    return await captureThumbnail(renderer, scene, camera)
  } catch {
    return null
  } finally {
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    if (renderer !== null) {
      renderer.dispose()
      renderer.forceContextLoss()
    }
    canvas?.remove()
  }
}
