// The red overlap mark, end to end short of a GPU. The real components are
// mounted through R3F, then one pixel of the frame is worked out on the CPU:
// every mesh in render order, its hooks run, its fragments put through the
// clip, stencil and depth state its material carries. That pins what the
// constants alone cannot: the count is the number of solids, from both sides.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createRoot, extend, type ReconcilerRoot } from '@react-three/fiber'
import * as THREE from 'three'
import type { ReactNode } from 'react'
import SectionCap from '@/components/Geometry3D/SectionCap'
import SectionOverlapCap from '@/components/Geometry3D/SectionOverlapCap'
import {
  SECTION_OVERLAP_CLEAR_ORDER,
  SECTION_OVERLAP_COUNT_ORDER,
  SECTION_OVERLAP_FILL_ORDER,
} from '@/components/Geometry3D/sectionCaps'
import { COLOR_ERROR } from '@/components/Geometry3D/constants'
import { markColor } from '@/components/Viewport/markColor'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import {
  getSectionClipPlane, isPointClipped, resetSectionClippingForTest, setSectionClipPlane,
} from '@/viewport/sectionClipping'
import { sectionPlaneFromFrame, type SectionTilt } from '@/viewport/sectionPlane'

// <Canvas> registers these itself; a bare root does not.
extend({ Group: THREE.Group, Mesh: THREE.Mesh })

const FRAME = {
  normal: [0, 0, 1] as [number, number, number],
  point: [0, 0, 0] as [number, number, number],
  u: [1, 0, 0] as [number, number, number],
  v: [0, 1, 0] as [number, number, number],
}

interface BodySpec {
  at?: [number, number, number]
  rotation?: [number, number, number]
  size?: number
  doomed?: boolean
  // A see-through body draws a cap but no opaque surface to hide it.
  surface?: boolean
}

const surfaceMaterial = new THREE.MeshBasicMaterial({ name: 'surface' })

function Body({ spec, band }: { spec: BodySpec; band: number }) {
  const size = spec.size ?? 10
  const geometry = new THREE.BoxGeometry(size, size, size)
  return (
    <group position={spec.at ?? [0, 0, 0]} rotation={spec.rotation ?? [0, 0, 0]}>
      {spec.surface !== false && <mesh geometry={geometry} material={surfaceMaterial} />}
      <SectionCap geometry={geometry} color="#00ff00" enabled band={band} countOverlap={!spec.doomed} />
    </group>
  )
}

let root: ReconcilerRoot<HTMLCanvasElement> | null = null
let scene: THREE.Scene

async function mount(children: ReactNode): Promise<void> {
  const canvas = document.createElement('canvas')
  const gl = {
    domElement: canvas, render: () => {}, setPixelRatio: () => {}, setSize: () => {},
    xr: { addEventListener: () => {}, removeEventListener: () => {} }, shadowMap: {},
  } as unknown as THREE.WebGLRenderer
  root = createRoot(canvas)
  await root.configure({ gl, frameloop: 'never', size: { width: 100, height: 100, top: 0, left: 0 } })
  await act(async () => { scene = root!.render(children).getState().scene })
}

function drawnMeshes(): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = []
  scene.traverse(object => { if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh) })
  return meshes.sort((a, b) => a.renderOrder - b.renderOrder)
}

const stencilPasses: Record<number, (ref: number, count: number) => boolean> = {
  [THREE.AlwaysStencilFunc]: () => true,
  [THREE.NotEqualStencilFunc]: (ref, count) => ref !== count,
  [THREE.LessStencilFunc]: (ref, count) => ref < count,
}
const stencilWrites: Record<number, (ref: number, count: number) => number> = {
  [THREE.KeepStencilOp]: (_ref, count) => count,
  [THREE.ReplaceStencilOp]: ref => ref,
  [THREE.IncrementWrapStencilOp]: (_ref, count) => (count + 1) & 255,
  [THREE.DecrementWrapStencilOp]: (_ref, count) => (count + 255) & 255,
}

function cameraFrom(direction: [number, number, number]): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000)
  camera.position.set(...direction).normalize().multiplyScalar(200)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  return camera
}

/** What the pixel that looks at `through` ends up showing. */
function pixel(camera: THREE.Camera, through: [number, number, number], leftover = 0): 'red' | 'cap' | 'surface' | 'empty' {
  scene.updateMatrixWorld(true)
  const direction = camera.getWorldDirection(new THREE.Vector3())
  const origin = new THREE.Vector3(...through).addScaledVector(direction, -200)
  const raycaster = new THREE.Raycaster(origin, direction)
  let count = leftover
  let depth = Infinity
  let shown: 'red' | 'cap' | 'surface' | 'empty' = 'empty'
  const renderer = { clearStencil: () => { count = 0 } } as unknown as THREE.WebGLRenderer

  for (const mesh of drawnMeshes()) {
    const material = mesh.material as THREE.Material
    const group = null as unknown as THREE.Group
    mesh.onBeforeRender(renderer, scene, camera, mesh.geometry, material, group)
    const hits: THREE.Intersection[] = []
    // The prototype's raycast: the caps switch their own off, and it already
    // honours the material's side the way GL's face culling does.
    THREE.Mesh.prototype.raycast.call(mesh, raycaster, hits)
    for (const hit of hits) {
      const clipped = material === surfaceMaterial || (material.clippingPlanes?.length ?? 0) > 0
      if (clipped && isPointClipped(hit.point)) continue
      const stencilOk = !material.stencilWrite || stencilPasses[material.stencilFunc](material.stencilRef, count)
      // The sign of the offset is what matters: coplanar goes to the nearer one.
      const at = hit.distance + (material.polygonOffset ? material.polygonOffsetUnits * 1e-3 : 0)
      const depthOk = !material.depthTest || at <= depth
      if (material.stencilWrite) {
        const op = !stencilOk ? material.stencilFail : depthOk ? material.stencilZPass : material.stencilZFail
        count = stencilWrites[op](material.stencilRef, count)
      }
      if (!stencilOk || !depthOk) continue
      if (material.depthWrite) depth = at
      if (!material.colorWrite) continue
      shown = material === surfaceMaterial ? 'surface'
        : mesh.renderOrder === SECTION_OVERLAP_FILL_ORDER ? 'red' : 'cap'
    }
    mesh.onAfterRender(renderer, scene, camera, mesh.geometry, material, group)
  }
  return shown
}

function cut(offset: number, flipped: boolean, tilt?: SectionTilt): void {
  setSectionClipPlane(sectionPlaneFromFrame(FRAME, offset, flipped, tilt))
}

/** Cameras on the removed and on the kept side of the live plane, off-axis. */
function bothSides(): { removed: THREE.Camera; kept: THREE.Camera } {
  const n = getSectionClipPlane().normal
  const lean = new THREE.Vector3(0.21, 0.13, 0.05)
  const removed = n.clone().negate().add(lean)
  const kept = n.clone().add(lean)
  return { removed: cameraFrom(removed.toArray()), kept: cameraFrom(kept.toArray()) }
}

async function mountBodies(specs: BodySpec[]): Promise<void> {
  await mount(
    <>
      {specs.map((spec, i) => <Body key={i} spec={spec} band={i} />)}
      <SectionOverlapCap />
    </>,
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  resetSectionClippingForTest()
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE, enabled: true, resolved: true })
  cut(0, false)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
  vi.unstubAllGlobals()
})

// Two boxes overlapping for x in 1..5 on the cut plane.
const LEFT: BodySpec = { at: [0, 0, 0] }
const RIGHT: BodySpec = { at: [6, 0, 0] }
const IN_BOTH: [number, number, number] = [3.1, 1.3, 0]
const IN_LEFT: [number, number, number] = [-2.1, 1.3, 0]

describe('section overlap colour', () => {
  it('paints red only where two bodies overlap', async () => {
    await mountBodies([LEFT, RIGHT])
    const { removed } = bothSides()
    expect(pixel(removed, IN_BOTH)).toBe('red')
    expect(pixel(removed, IN_LEFT)).toBe('cap')
    expect(pixel(removed, [30, 1.3, 0])).toBe('empty')
  })

  it('stays red where three bodies share the spot', async () => {
    await mountBodies([LEFT, RIGHT, { at: [3, 0, 0], size: 6 }])
    expect(pixel(bothSides().removed, IN_BOTH)).toBe('red')
  })

  it('leaves two boxes that only share a face alone', async () => {
    await mountBodies([LEFT, { at: [10, 0, 0] }])
    const { removed } = bothSides()
    expect(pixel(removed, [4.9, 1.3, 0])).toBe('cap')
    expect(pixel(removed, [5.1, 1.3, 0])).toBe('cap')
  })

  it.each([
    ['plain', false, undefined],
    ['flipped', true, undefined],
    ['tilted', false, { pitch: 0.4, yaw: -0.3 }],
    ['flipped and tilted', true, { pitch: 0.4, yaw: -0.3 }],
  ])('counts the same from either side of a %s plane', async (_name, flipped, tilt) => {
    cut(0, flipped, tilt)
    await mountBodies([{ ...LEFT, surface: false }, { ...RIGHT, surface: false }])
    // Points on the live plane, whatever its tilt.
    const onPlane = (p: [number, number, number]) =>
      getSectionClipPlane().projectPoint(new THREE.Vector3(...p), new THREE.Vector3()).toArray()
    const { removed, kept } = bothSides()
    for (const camera of [removed, kept]) {
      expect(pixel(camera, onPlane(IN_BOTH))).toBe('red')
      // Unswapped, the kept side reads this single body as 255.
      expect(pixel(camera, onPlane(IN_LEFT))).toBe('cap')
    }
  })

  it('is hidden behind an opaque body seen from the kept side', async () => {
    await mountBodies([LEFT, RIGHT])
    expect(pixel(bothSides().kept, IN_BOTH)).toBe('surface')
  })

  it('follows a posed body', async () => {
    await mountBodies([LEFT, { at: [6, 0, 0], rotation: [0.3, 0.5, 0.2] }])
    expect(pixel(bothSides().removed, IN_BOTH)).toBe('red')
    expect(pixel(bothSides().removed, IN_LEFT)).toBe('cap')
  })

  it('does not count a body the open edit consumes', async () => {
    await mountBodies([LEFT, { ...RIGHT, doomed: true }])
    expect(pixel(bothSides().removed, IN_BOTH)).toBe('cap')
  })

  it('clears a count left over from before it', async () => {
    await mountBodies([])
    expect(pixel(bothSides().removed, IN_BOTH, 7)).toBe('empty')
  })
})

describe('section overlap passes', () => {
  it('fills with the error red, held on its token when the brightness moves', async () => {
    await mountBodies([])
    const fill = () => (drawnMeshes().at(-1)!.material as THREE.ShaderMaterial).uniforms.uColor.value.toArray()
    const before = useViewOptionsStore.getState().brightness
    expect(fill()).toEqual(markColor(COLOR_ERROR, before).toArray())
    await act(async () => { useViewOptionsStore.setState({ brightness: before * 1.5 }) })
    expect(fill()).toEqual(markColor(COLOR_ERROR, before * 1.5).toArray())
    await act(async () => { useViewOptionsStore.setState({ brightness: before }) })
  })

  const orders = () => drawnMeshes().map(mesh => mesh.renderOrder)

  it('adds two count passes per counted body and none for a doomed one', async () => {
    await mountBodies([LEFT, RIGHT, { doomed: true }])
    expect(orders().filter(order => order === SECTION_OVERLAP_COUNT_ORDER)).toHaveLength(4)
  })

  it('never clears the stencil between the bodies it counts', async () => {
    await mountBodies([LEFT, RIGHT])
    const clearStencil = vi.fn()
    const camera = cameraFrom([0, 0, 1])
    for (const mesh of drawnMeshes().filter(m => m.renderOrder === SECTION_OVERLAP_COUNT_ORDER)) {
      const args = [{ clearStencil }, scene, camera, mesh.geometry, mesh.material, null] as never
      mesh.onBeforeRender(...(args as Parameters<THREE.Mesh['onBeforeRender']>))
      mesh.onAfterRender(...(args as Parameters<THREE.Mesh['onAfterRender']>))
    }
    expect(clearStencil).not.toHaveBeenCalled()
  })

  it('cannot be culled or picked', async () => {
    await mountBodies([])
    const meshes = drawnMeshes()
    expect(meshes.map(m => m.renderOrder)).toEqual([SECTION_OVERLAP_CLEAR_ORDER, SECTION_OVERLAP_FILL_ORDER])
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0, 50), new THREE.Vector3(0, 0, -1))
    for (const mesh of meshes) {
      expect(mesh.frustumCulled).toBe(false)
      expect(raycaster.intersectObject(mesh)).toEqual([])
    }
  })

  it('exists only while the section is on and its plane resolves', async () => {
    await mountBodies([])
    expect(orders()).toHaveLength(2)
    await act(async () => { useSectionStore.setState({ resolved: false }) })
    expect(orders()).toHaveLength(0)
  })
})
