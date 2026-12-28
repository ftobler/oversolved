// A handle that is drawn at a constant size on screen must be picked at that
// size too, at every zoom. These tests mount the real handle components on a real
// IdPipeline, move the camera zoom, render the ID layers, and measure what was
// drawn into them: the size on screen, what a point on the drawn shape resolves
// to, and that a zoom registers nothing again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import { useEffect, useRef, type ReactElement } from 'react'
import { render, act, cleanup } from '@testing-library/react'

const seams = vi.hoisted(() => {
  const domElement = document.createElement('canvas')
  Object.defineProperty(domElement, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  })
  return {
    frames: new Set<{ current: () => void }>(),
    camera: null as unknown as THREE.OrthographicCamera,
    gl: { domElement },
  }
})

vi.mock('@react-three/fiber', () => ({
  // Kept and run by `drawAt`, so whatever a component does per frame happens.
  useFrame: (cb: () => void) => {
    const ref = useRef(cb)
    useEffect(() => { ref.current = cb })
    useEffect(() => {
      seams.frames.add(ref)
      return () => { seams.frames.delete(ref) }
    }, [])
  },
  useThree: () => ({ camera: seams.camera, gl: seams.gl, size: { width: 800, height: 600 } }),
}))
vi.mock('@react-three/drei', () => ({ Html: () => null }))
vi.mock('@/components/Viewport/GizmoRing', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AngleDial', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SectionOutline', () => ({ default: () => null }))

import SectionPlaneHandle from '@/components/Viewport/SectionPlaneHandle'
import FeatureHandles from '@/components/Viewport/FeatureHandles'
import GizmoPickLayer from '@/components/Viewport/assembly/GizmoPickLayer'
import { TIP } from '@/components/Viewport/ScreenArrow'
import { getFeatureHandleCallbacks } from '@/components/Viewport/idDispatch/featureHandleCallbacks'
import { useEditorState } from '@/hooks/useEditorState'
import { IdPipeline } from '@/picking/IdPipeline'
import { setLivePipeline } from '@/picking/IdPipelineContext'
import { rgbToId } from '@/picking/idEncoding'
import { probeCameraFrom } from '@/picking/sceneProbe'
import {
  getSceneProbe, publishProbeCamera, publishProbeCanvas, resetSceneProbeStore,
} from '@/picking/sceneProbeStore'
import { IdImage } from '@/picking/__tests__/pickCanvasHarness'
import { DEFAULT_PART_EDITOR_DATA, usePartEditorStore } from '@/stores/partEditorStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import type { FeatureHandleData, PartDoc } from '@/types/cad'
import { GIZMO_PIXELS, RING_PICK_TUBE, RING_RADIUS, gizmoHandleKey } from '@/utils/gizmoPickGeometry'
import { SECTION_HANDLE_KEY, SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY } from '@/viewport/sectionHandle'

type Pixel = [number, number]
type Triple = [number, number, number]

const WIDTH = 800
const HEIGHT = 600
const DEG = Math.PI / 180
const RING_PIXELS = RING_RADIUS * GIZMO_PIXELS
// The first four lie inside the old zoom steps (the triad's were 10%, the rest
// 25%), 0.5 and 4 far outside them.
const ZOOMS = [0.93, 1.08, 0.85, 1.15, 0.5, 4]
// Off the origin, so a scale about the wrong point shows.
const CENTER: Triple = [12, -7, 5]
const FRAME = { normal: [0, 0, 1] as Triple, point: CENTER, u: [1, 0, 0] as Triple, v: [0, 1, 0] as Triple }

let pipeline: IdPipeline
let image: IdImage

function lookFrom(direction: Triple): void {
  const camera = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT / 2, -HEIGHT / 2, -5000, 5000)
  camera.position.set(...direction).multiplyScalar(100)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  seams.camera = camera
}

function toPixel(point: THREE.Vector3): Pixel {
  const p = point.clone().project(seams.camera)
  return [((p.x + 1) / 2) * WIDTH, ((1 - p.y) / 2) * HEIGHT]
}

const pixelOf = (point: Triple): Pixel => toPixel(new THREE.Vector3(...point))
const distance = (a: Pixel, b: Pixel): number => Math.hypot(a[0] - b[0], a[1] - b[1])

/** Every vertex an ID mesh draws, in pixels, with the key its colour decodes to. */
function meshVertices(mesh: THREE.Mesh | THREE.LineSegments): { key: string; id: number; at: Pixel }[] {
  const position = mesh.geometry.getAttribute('position')
  const color = mesh.geometry.getAttribute('aColor') ?? mesh.geometry.getAttribute('color')
  const out: { key: string; id: number; at: Pixel }[] = []
  for (let i = 0; i < position.count; i++) {
    const id = rgbToId(
      Math.round(color.getX(i) * 255), Math.round(color.getY(i) * 255), Math.round(color.getZ(i) * 255))
    out.push({
      id,
      key: pipeline.registry.lookup(id)?.entityKey ?? '',
      at: toPixel(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)),
    })
  }
  return out
}

/** Stands in for WebGL: draws each mesh's segments or triangle sides as lines. */
function rasterRenderer(): THREE.WebGLRenderer {
  const base = {
    autoClear: true,
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 0,
    setClearColor: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: (scene: THREE.Scene) => {
      scene.updateMatrixWorld()
      for (const child of scene.children) {
        const mesh = child as THREE.Mesh | THREE.LineSegments
        const step = (mesh as THREE.LineSegments).isLineSegments ? 2 : 3
        const v = meshVertices(mesh)
        for (let i = 0; i < v.length; i += step) {
          for (let k = 0; k < step; k++) {
            const a = v[i + k].at
            const b = v[i + ((k + 1) % step)].at
            image.line(a[0] - 0.5, a[1] - 0.5, b[0] - 0.5, b[1] - 0.5, v[i].id)
          }
        }
      }
    },
  }
  return { ...base, ...image.renderer() } as unknown as THREE.WebGLRenderer
}

/** One frame at a zoom: the components' own frame work, the probe, the ID render. */
function drawAt(zoom: number): THREE.WebGLRenderer {
  seams.camera.zoom = zoom
  seams.camera.updateProjectionMatrix()
  act(() => { for (const cb of [...seams.frames]) cb.current() })
  publishProbeCamera(probeCameraFrom(seams.camera))
  pipeline.markDirty()
  return renderIfDirty()
}

/** The driver's own render, which draws only what something marked dirty. */
function renderIfDirty(): THREE.WebGLRenderer {
  image = new IdImage(WIDTH, HEIGHT)
  const renderer = rasterRenderer()
  pipeline.renderIfDirty(renderer, seams.camera)
  return renderer
}

/** What the ID layers drew for one handle, in pixels. */
function drawnPixels(key: string): Pixel[] {
  const out: Pixel[] = []
  for (const layer of [pipeline.featureHandleLayer, pipeline.gizmoHandleLayer]) {
    for (const child of layer.scene.children) {
      for (const v of meshVertices(child as THREE.Mesh)) if (v.key === key) out.push(v.at)
    }
  }
  expect(out.length, `nothing registered for ${key}`).toBeGreaterThan(0)
  return out
}

const reach = (key: string, from: Pixel): number =>
  Math.max(...drawnPixels(key).map(p => distance(p, from)))

const nearest = (key: string, to: Pixel): number =>
  Math.min(...drawnPixels(key).map(p => distance(p, to)))

function mount(element: ReactElement): { registrations: () => number } {
  seams.camera.zoom = 1
  seams.camera.updateProjectionMatrix()
  const edge = vi.spyOn(pipeline.featureHandleLayer, 'registerPart')
  const face = vi.spyOn(pipeline.gizmoHandleLayer, 'registerPart')
  render(element)
  return { registrations: () => edge.mock.calls.length + face.mock.calls.length }
}

function mountSection(): { registrations: () => number } {
  useSectionStore.setState({ enabled: true })
  return mount(<SectionPlaneHandle frame={FRAME} modelBounds={null} hoveredKey={null} />)
}

function mountFeatureArrow(kind: 'linear' | 'angular'): { registrations: () => number } {
  const field = kind === 'linear' ? 'distance' : 'angle'
  const feature = kind === 'linear'
    ? { id: 'F1', kind: 'extrude', extrude: { sketch: [], distance: 30 } }
    : { id: 'F1', kind: 'revolve', revolve: { sketch: [], angle: 30 } }
  const handle: FeatureHandleData = {
    kind, field, anchor: CENTER, direction: [1, 0, 0], value: 30, unit_scale: 1, min: 0.1,
  }
  usePartEditorStore.setState({
    ...DEFAULT_PART_EDITOR_DATA,
    doc: { features: [feature] } as unknown as PartDoc,
    solveResults: { F1: { handle } },
  })
  useEditorState.setState({ editingFeatureId: 'F1' })
  return mount(<FeatureHandles />)
}

/** The tip of an arrow drawn TIP pixels long from CENTER. */
function arrowTip(direction: Triple, zoom: number): Pixel {
  return pixelOf(CENTER.map((c, i) => c + direction[i] * TIP / zoom) as Triple)
}

/** A point of the drawn section ring, at a bearing in the plane of `u` and `v`. */
function ringPoint(u: Triple, v: Triple, degrees: number, zoom: number): Pixel {
  const r = RING_PIXELS / zoom
  const c = Math.cos(degrees * DEG) * r
  const s = Math.sin(degrees * DEG) * r
  return pixelOf(CENTER.map((o, i) => o + u[i] * c + v[i] * s) as Triple)
}

beforeEach(() => {
  // A jsdom element has no three.js scale; the components set one per frame.
  Object.defineProperty(HTMLElement.prototype, 'scale', {
    configurable: true, value: { setScalar: () => {}, set: () => {} },
  })
  seams.frames.clear()
  lookFrom([1, 0.8, 0.6])
  pipeline = new IdPipeline({ width: WIDTH, height: HEIGHT })
  setLivePipeline(pipeline)
  resetSceneProbeStore()
  publishProbeCanvas(WIDTH, HEIGHT)
  usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA })
  useEditorState.setState({ editingFeatureId: null, drag: null, dragPending: null, hoveredSelectionId: null })
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
})

afterEach(() => {
  cleanup()
  setLivePipeline(null)
  pipeline.dispose()
  vi.restoreAllMocks()
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scale
})

describe('a handle is picked at the size it is drawn', () => {
  it.each(ZOOMS)('section rings and arrow at zoom %f', zoom => {
    mountSection()
    drawAt(1)
    drawAt(zoom)
    const center = pixelOf(CENTER)
    expect(Math.abs(reach(SECTION_PITCH_RING_KEY, center) - RING_PIXELS)).toBeLessThan(0.5)
    expect(Math.abs(reach(SECTION_YAW_RING_KEY, center) - RING_PIXELS)).toBeLessThan(0.5)
    expect(nearest(SECTION_HANDLE_KEY, center)).toBeLessThan(0.5)
    expect(nearest(SECTION_HANDLE_KEY, arrowTip([0, 0, 1], zoom))).toBeLessThan(0.5)
  })

  it.each(ZOOMS)('a feature arrow with a tail at zoom %f', zoom => {
    mountFeatureArrow('linear')
    drawAt(1)
    drawAt(zoom)
    const tip = arrowTip([1, 0, 0], zoom)
    // The tail is as long as the model says, the head as long as the screen says.
    const tail = pixelOf([CENTER[0] - 30, CENTER[1], CENTER[2]])
    expect(nearest('fhandle:F1:distance', tail)).toBeLessThan(0.5)
    expect(nearest('fhandle:F1:distance', tip)).toBeLessThan(0.5)
    expect(Math.abs(reach('fhandle:F1:distance', tail) - distance(tail, tip))).toBeLessThan(0.5)
  })

  it.each(ZOOMS)('a feature arrow without a tail at zoom %f', zoom => {
    mountFeatureArrow('angular')
    drawAt(1)
    drawAt(zoom)
    const center = pixelOf(CENTER)
    const tip = arrowTip([1, 0, 0], zoom)
    expect(nearest('fhandle:F1:angle', tip)).toBeLessThan(0.5)
    expect(Math.abs(reach('fhandle:F1:angle', center) - distance(center, tip))).toBeLessThan(0.5)
  })

  it.each(ZOOMS)('the part triad at zoom %f', zoom => {
    lookFrom([0, 0, 1])
    mount(<GizmoPickLayer origin={CENTER} orientation={[0, 0, 0, 1]} enabled />)
    drawAt(1)
    drawAt(zoom)
    const outer = (RING_RADIUS + RING_PICK_TUBE) * GIZMO_PIXELS
    expect(Math.abs(reach(gizmoHandleKey('rotate', 'z'), pixelOf(CENTER)) - outer)).toBeLessThan(0.5)
  })
})

describe('a point on the drawn shape resolves to its handle', () => {
  it.each(ZOOMS)('section rings at zoom %f', zoom => {
    mountSection()
    drawAt(1)
    const renderer = drawAt(zoom)
    for (const degrees of [35, 145, 215, 325]) {
      const pitch = ringPoint([0, 1, 0], [0, 0, 1], degrees, zoom)
      const yaw = ringPoint([1, 0, 0], [0, 0, 1], degrees, zoom)
      const at = (p: Pixel) => pipeline.resolveSync(renderer, { x: p[0], y: p[1] })?.entityKey
      expect(at(pitch), `pitch ${degrees}`).toBe(SECTION_PITCH_RING_KEY)
      expect(at(yaw), `yaw ${degrees}`).toBe(SECTION_YAW_RING_KEY)
    }
  })

  it.each(ZOOMS)('both halves of a tailed arrow at zoom %f', zoom => {
    mountFeatureArrow('linear')
    drawAt(1)
    const renderer = drawAt(zoom)
    for (const p of [arrowTip([1, 0, 0], zoom), pixelOf([CENTER[0] - 25, CENTER[1], CENTER[2]])]) {
      expect(pipeline.resolveAllSync(renderer, { x: p[0], y: p[1] }).map(h => h.entityKey))
        .toEqual(['fhandle:F1:distance'])
    }
  })
})

describe('a zoom registers nothing again', () => {
  it.each([
    ['section', mountSection],
    ['feature arrow', () => mountFeatureArrow('linear')],
    ['part triad', () => mount(<GizmoPickLayer origin={CENTER} orientation={[0, 0, 0, 1]} enabled />)],
  ])('%s', (_name, mountHandle) => {
    const { registrations } = mountHandle()
    const before = registrations()
    expect(before).toBeGreaterThan(0)
    for (const zoom of ZOOMS) drawAt(zoom)
    expect(registrations()).toBe(before)
  })

  it('a tailed arrow frees both of its parts with its one id', () => {
    mountFeatureArrow('linear')
    drawAt(1)
    expect(pipeline.registry.size()).toBe(1)
    cleanup()
    expect(pipeline.featureHandleLayer.partCount()).toBe(0)
    expect(pipeline.registry.size()).toBe(0)
  })
})

describe('a handle that moves while zoomed in', () => {
  it('asks for a render itself and is picked at its new place and size', () => {
    mountSection()
    drawAt(4)
    expect(pipeline.isDirty()).toBe(false)

    act(() => useSectionStore.getState().setOffset(20))
    expect(pipeline.isDirty()).toBe(true)
    const renderer = renderIfDirty()
    expect(pipeline.isDirty()).toBe(false)

    const center = pixelOf([CENTER[0], CENTER[1], CENTER[2] + 20])
    expect(distance(center, pixelOf(CENTER))).toBeGreaterThan(50)
    for (const key of [SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY]) {
      expect(Math.abs(reach(key, center) - RING_PIXELS)).toBeLessThan(0.5)
    }
    expect(nearest(SECTION_HANDLE_KEY, center)).toBeLessThan(0.5)
    expect(pipeline.resolveSync(renderer, { x: center[0], y: center[1] })?.entityKey).toBe(SECTION_HANDLE_KEY)
  })
})

describe('the scene probe after a zoom', () => {
  it.each(ZOOMS)('reports the handles where the ID layer draws them, at zoom %f', zoom => {
    mountSection()
    drawAt(1)
    drawAt(zoom)
    const marks = (key: string) => {
      const found = getSceneProbe().pickables.filter(p => p.pickKey === key)
      expect(found).toHaveLength(1)
      return found[0].screenPoints
    }
    const center = pixelOf(CENTER)
    for (const key of [SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY, SECTION_HANDLE_KEY]) {
      for (const p of marks(key)) expect(nearest(key, p)).toBeLessThan(0.01)
    }
    expect(Math.abs(Math.max(...marks(SECTION_PITCH_RING_KEY).map(p => distance(p, center))) - RING_PIXELS))
      .toBeLessThan(0.5)
  })

  it('names a tailed arrow once, from its tail to its tip', () => {
    mountFeatureArrow('linear')
    drawAt(1.15)
    const found = getSceneProbe().pickables.filter(p => p.pickKey === 'fhandle:F1:distance')
    expect(found).toHaveLength(1)
    const points = found[0].screenPoints
    expect(distance(points[0], pixelOf([CENTER[0] - 30, CENTER[1], CENTER[2]]))).toBeLessThan(0.01)
    expect(distance(points[points.length - 1], arrowTip([1, 0, 0], 1.15))).toBeLessThan(0.01)
  })
})

describe('the ring drag after a zoom', () => {
  it.each(ZOOMS)('snaps inside the drawn ring and turns freely outside it, at zoom %f', zoom => {
    // Straight down the pitch axis: the ring is face-on, screen right is -Z.
    lookFrom([1, 0, 0])
    mountSection()
    drawAt(1)
    drawAt(zoom)
    const center = pixelOf(CENTER)
    const at = (fraction: number, degrees: number): Pixel => [
      center[0] + Math.cos(degrees * DEG) * RING_PIXELS * fraction,
      center[1] - Math.sin(degrees * DEG) * RING_PIXELS * fraction,
    ]
    const move = (p: Pixel) => act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: p[0], clientY: p[1] }))
    })
    act(() => { getFeatureHandleCallbacks(SECTION_PITCH_RING_KEY)!.onPointerDown(...at(1, 0)) })
    move(at(0.9, 47))
    expect(Math.abs(useSectionStore.getState().tilt.pitch)).toBeCloseTo(45 * DEG, 6)
    move(at(1.1, 47))
    expect(Math.abs(useSectionStore.getState().tilt.pitch)).toBeCloseTo(47 * DEG, 6)
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
  })
})
