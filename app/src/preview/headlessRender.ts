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

// Render-only thumbnail scene with no React, no R3F and no mounted editor. It
// builds one offscreen WebGLRenderer, draws flat solved meshes in their own
// look with B-rep edges, frames them through the same home-direction fit the
// editor's thumbnail capture uses, and reuses captureThumbnail for the quarter
// sized draw and MAX_SIZE cap. captureThumbnail toggles the section and AO
// capture flags around the draw; those are its only editor-state touches and
// are harmless with no scene component mounted.

export interface HeadlessMesh {
  vertices: Float32Array
  indices: Uint32Array
  faceIdsPerTriangle: Uint32Array
  edges: EdgeCurve[]
  hiddenEdges?: number[]
  look?: PartLook
}

export interface HeadlessEnvironmentTarget {
  texture: THREE.Texture
  dispose(): void
}

export interface HeadlessPmrem {
  fromEquirectangular(texture: THREE.Texture): HeadlessEnvironmentTarget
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

// The loaded HDR source can be shared across captures, but the PMREM output is
// a render target texture bound to the renderer that converted it. Each
// capture therefore converts the cached source on its own renderer and owns a
// fresh target, disposed with that renderer. A failed load clears the slot so a
// later capture can retry.
let hdrSourceCache: Promise<THREE.Texture> | null = null

/** Test seam: drop the module-level HDR source cache so a fake loader runs. */
export function resetHeadlessEnvironmentCacheForTest(): void {
  hdrSourceCache = null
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

function cachedHdrSource(loadHdr: (url: string) => Promise<THREE.Texture>): Promise<THREE.Texture> {
  if (hdrSourceCache !== null) return hdrSourceCache
  const pending = Promise.resolve().then(() => loadHdr(ENV_HDR_URL))
  hdrSourceCache = pending
  pending.catch(() => {
    if (hdrSourceCache === pending) hdrSourceCache = null
  })
  return pending
}

function fitPartsOf(meshes: readonly HeadlessMesh[]): Record<string, PartResult> {
  const parts: Record<string, PartResult> = {}
  meshes.forEach((mesh, index) => {
    const id = `body_${index}`
    parts[id] = {
      id,
      created_by: '',
      modified_by: [],
      mesh: { vertices: mesh.vertices, faces: mesh.indices },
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

export async function renderHeadlessMeshes(
  meshes: readonly HeadlessMesh[],
  options: HeadlessRenderOptions = {},
): Promise<string | null> {
  const createRenderer = options.createRenderer ?? defaultCreateRenderer
  const loadHdr = options.loadHdr ?? defaultLoadHdr
  const createPmrem = options.createPmrem ?? defaultCreatePmrem

  const scene = new THREE.Scene()
  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const renderable = meshes.filter(mesh => mesh.indices.length > 0)
  if (renderable.length === 0) return null

  let canvas: HTMLCanvasElement | null = null
  let renderer: THREE.WebGLRenderer | null = null
  let environmentTarget: HeadlessEnvironmentTarget | null = null
  try {
    for (const mesh of renderable) {
      const geometry = buildPartSurfaceGeometry({ vertices: mesh.vertices, faces: mesh.indices })
      geometries.push(geometry)
      const material = new THREE.MeshPhysicalMaterial(
        assemblyPartMaterialProps(partSurfaceLook({ ...mesh.look })),
      )
      materials.push(material)
      scene.add(new THREE.Mesh(geometry, material))

      const hidden = mesh.hiddenEdges && mesh.hiddenEdges.length > 0
        ? new Set(mesh.hiddenEdges)
        : null
      const edges = hidden === null
        ? mesh.edges
        : mesh.edges.filter((_edge, index) => !hidden.has(index))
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
    // Keep the scratch canvas out of layout and hide it while it is attached.
    canvas.style.position = 'fixed'
    canvas.style.top = '-10000px'
    canvas.style.left = '-10000px'
    canvas.style.width = '1px'
    canvas.style.height = '1px'
    canvas.style.visibility = 'hidden'
    canvas.style.pointerEvents = 'none'
    document.body.appendChild(canvas)
    renderer = createRenderer(canvas)
    renderer.setPixelRatio(1)
    renderer.setSize(WIDTH, HEIGHT, false)
    renderer.setClearColor(0x000000, 0)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1
    renderer.outputColorSpace = THREE.SRGBColorSpace

    let pmrem: HeadlessPmrem | null = null
    try {
      const source = await cachedHdrSource(loadHdr)
      pmrem = createPmrem(renderer)
      environmentTarget = pmrem.fromEquirectangular(source)
      scene.environment = environmentTarget.texture
      scene.environmentIntensity = ENV_INTENSITY
    } catch {
      addFallbackLights(scene)
    } finally {
      if (pmrem !== null) {
        try {
          pmrem.dispose()
        } catch {
          // A failed PMREM cleanup must not mask the capture or its fallback.
        }
      }
    }

    // Match EnvLight's rotation rule so the environment sits in the same
    // orientation in the headless frame as it does in the editor.
    _euler.setFromQuaternion(camera.quaternion, 'YXZ')
    scene.environmentRotation.set(_euler.x, _euler.y, _euler.z)

    return await captureThumbnail(renderer, scene, camera, { updateStyle: false })
  } catch {
    return null
  } finally {
    for (const geometry of geometries) {
      try {
        geometry.dispose()
      } catch {
        // Cleanup must keep the promise contract even if a driver throws.
      }
    }
    for (const material of materials) {
      try {
        material.dispose()
      } catch {
        // As above.
      }
    }
    if (environmentTarget !== null) {
      try {
        environmentTarget.dispose()
      } catch {
        // As above.
      }
    }
    if (renderer !== null) {
      try {
        renderer.dispose()
      } catch {
        // As above.
      }
      try {
        renderer.forceContextLoss()
      } catch {
        // As above.
      }
    }
    try {
      canvas?.remove()
    } catch {
      // As above.
    }
  }
}
