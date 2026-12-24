// The section gizmo owns viewer-state drags: past the click threshold the
// offset arrow maps cursor travel along the (tilted) normal onto `offset`, and
// the pitch/yaw rings turn the plane through the shared ring-drag law. Neither
// may produce a Mutation or a solve request, and both must release the camera
// orbit lock on release and unmount.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import { render, act, cleanup } from '@testing-library/react'
import { useSketchEditorStore, setSketchCallback } from '@/stores/sketchEditorStore'
import { DEFAULT_PART_EDITOR_DATA, usePartEditorStore } from '@/stores/partEditorStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { markColor } from '@/components/Viewport/markColor'
import { COLOR_HOVER, COLOR_PREVIEW_EDGE } from '@/utils/core/partColors'
import { TRIAD_COLOR, TRIAD_COLOR_HOVER } from '@/utils/core/gizmoColors'
import { TurntableControls } from '@/components/Viewport/turntable'
import { createPointerClaims } from '@/viewport/pointerClaim'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { computeVertexBounds } from '@/utils/geometry/vertexBounds'
import type { PartResult } from '@/types/cad'

interface HandleCallbacks {
  onPointerDown: (x: number, y: number) => void
  onDoubleClick: (x: number, y: number) => void
}

const seams = vi.hoisted(() => {
  const domElement = document.createElement('canvas')
  Object.defineProperty(domElement, 'clientWidth', { value: 800 })
  Object.defineProperty(domElement, 'clientHeight', { value: 600 })
  Object.defineProperty(domElement, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  })
  return {
    registrations: [] as Array<Record<string, unknown>>,
    callbacks: new Map<string, HandleCallbacks>(),
    // The dial and the ring lines are drei renderers; their props are all this
    // test needs to see.
    dial: null as Record<string, unknown> | null,
    rings: [] as Record<string, unknown>[],
    // The outline is a presentational leaf: capturing its props is how the
    // fitted geometry, centre and pose stay visible without a WebGL scene.
    outline: null as Record<string, unknown> | null,
    closestParam: vi.fn(),
    camera: null as unknown as THREE.OrthographicCamera,
    gl: { domElement },
  }
})

installPointerEventStub('touch')

vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  useThree: () => ({
    camera: seams.camera,
    gl: seams.gl,
  }),
}))

vi.mock('@/picking', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/picking')>()),
  useFeatureHandleIdRegistration: (args: Record<string, unknown>) => { seams.registrations.push(args) },
}))

vi.mock('@/components/Viewport/idDispatch/featureHandleCallbacks', () => ({
  registerFeatureHandleCallbacks: (key: string, cb: HandleCallbacks) => {
    seams.callbacks.set(key, cb)
    return () => { if (seams.callbacks.get(key) === cb) seams.callbacks.delete(key) }
  },
}))

vi.mock('@/components/Viewport/GizmoRing', () => ({
  default: (props: Record<string, unknown>) => { seams.rings.push(props); return null },
}))
vi.mock('@/components/Viewport/assembly/AngleDial', () => ({
  default: (props: Record<string, unknown>) => { seams.dial = props; return null },
}))
vi.mock('@/components/Viewport/SectionOutline', () => ({
  default: (props: Record<string, unknown>) => { seams.outline = props; return null },
}))

// The bounds union is the expensive half of the fit; this counts how often it
// runs so a drag can be shown to leave it alone.
vi.mock('@/utils/geometry/vertexBounds', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/geometry/vertexBounds')>()
  return { ...actual, computeVertexBounds: vi.fn(actual.computeVertexBounds) }
})

vi.mock('@/utils/gizmoMath', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/gizmoMath')>()),
  closestParamOnAxis: (...a: unknown[]) => seams.closestParam(...a),
}))

import SharedSectionHandle from '@/components/Viewport/SectionPlaneHandle'
import PartSectionHandle from '@/components/Viewport/PartSectionHandle'
import { usePartSectionFrame, useSectionPipelineEffects } from '@/viewport/useSection'
import { getSectionClipPlane, isSectionClippingActive } from '@/viewport/sectionClipping'
import {
  SECTION_HANDLE_FEATURE_ID, SECTION_HANDLE_KEY, SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY,
} from '@/viewport/sectionHandle'
import { builtinSectionFrame, sectionOutlineRect, tiltedSectionFrame } from '@/viewport/sectionPlane'
import { GIZMO_PIXELS, RING_RADIUS } from '@/utils/gizmoPickGeometry'

/** The gizmo as the part viewport mounts it, frame and stores included. */
function SectionPlaneHandle() {
  return <PartSectionHandle frame={usePartSectionFrame()} />
}

const DEG = Math.PI / 180
const RING_WORLD_RADIUS = RING_RADIUS * GIZMO_PIXELS

/** The latest registration for a handle. The arrow carries no explicit key. */
function registration(key: string): Record<string, unknown> | undefined {
  return [...seams.registrations].reverse().find(r => (key === SECTION_HANDLE_KEY ? r.field === 'offset' : r.key === key))
}

function registeredKeys(): string[] {
  return seams.registrations
    .filter(r => r.enabled === true)
    .map(r => (r.key as string | undefined) ?? SECTION_HANDLE_KEY)
}

function pointerMove(clientX: number, clientY: number): void {
  act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY })) })
}

// A solved body whose vertices are the eight corners of an axis-aligned cube.
function cubePart(partId: string, size: number): PartResult {
  const vertices: [number, number, number][] = []
  for (const x of [0, size]) for (const y of [0, size]) for (const z of [0, size]) vertices.push([x, y, z])
  return {
    id: partId,
    created_by: 'extrude_1',
    modified_by: [],
    mesh: { vertices, faces: [] },
  }
}

// The outline's own width and height, in the rectangle's local axes.
function outlineSize(): { u: number; v: number } {
  expect(seams.outline, 'no outline drawn').not.toBeNull()
  const geometry = seams.outline!.geometry as THREE.BufferGeometry
  const array = geometry.getAttribute('position').array as ArrayLike<number>
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < array.length; i += 3) {
    if (array[i] < minX) minX = array[i]
    if (array[i] > maxX) maxX = array[i]
    if (array[i + 1] < minY) minY = array[i + 1]
    if (array[i + 1] > maxY) maxY = array[i + 1]
  }
  return { u: maxX - minX, v: maxY - minY }
}

function outlineCenter(): number[] {
  return seams.outline!.center as number[]
}

// A camera looking straight at the front plane's pitch ring (about +X), so the
// ring is face-on and screen pixels map one-to-one onto world units.
function aimAtPitchRing(): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
  camera.position.set(100, 0, 0)
  camera.up.set(0, 1, 0)
  camera.lookAt(0, 0, 0)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
  seams.camera = camera
  return camera
}

// Screen position of a point on the y/z plane the camera faces: screen right
// is -Z, screen up is +Y.
function screenAt(y: number, z: number): [number, number] {
  return [400 - z, 300 - y]
}

// The canvas's own pixel frame for an arbitrary camera: what the ring's
// screen-space sample projects with.
function screenOf(camera: THREE.Camera, point: [number, number, number]): [number, number] {
  const v = new THREE.Vector3(...point).project(camera)
  return [((v.x + 1) / 2) * 800, ((1 - v.y) / 2) * 600]
}

function pixelDistance(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

/** The colour prop React handed the offset arrow's material (a three Color). */
function arrowMarkColor(container: HTMLElement): THREE.Color {
  const material = container.querySelector('meshbasicmaterial')
  if (!material) throw new Error('no arrow material rendered')
  const key = Object.getOwnPropertyNames(material).find(k => k.startsWith('__reactProps'))
  if (!key) throw new Error('material carries no React props')
  return (material as unknown as Record<string, Record<string, unknown>>)[key].color as THREE.Color
}

beforeEach(() => {
  seams.registrations = []
  seams.callbacks = new Map()
  seams.dial = null
  seams.rings = []
  seams.outline = null
  seams.closestParam.mockReset()
  vi.mocked(computeVertexBounds).mockClear()
  seams.camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
  seams.camera.position.set(20, 20, 100)
  seams.camera.updateProjectionMatrix()
  useSketchEditorStore.setState({ isPointerDown: false, hoveredSelectionId: null })
  usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA })
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
  setSketchCallback('onMutation', null)
})

afterEach(() => {
  cleanup()
  setSketchCallback('onMutation', null)
})

describe('SectionPlaneHandle', () => {
  it('runs on injected inputs alone, which is how the assembly mounts it', () => {
    // Nothing here comes from a document store: the part editor holds no parts,
    // so the outline can only have been fitted to the bounds passed in.
    useSectionStore.setState({ enabled: true, offset: 2 })
    const onPressChange = vi.fn()
    render(
      <SharedSectionHandle
        frame={{ normal: [1, 0, 0], point: [10, 0, 0], u: [0, 1, 0], v: [0, 0, 1] }}
        modelBounds={{ min: [0, 0, 0], max: [40, 40, 40] }}
        hoveredKey={SECTION_PITCH_RING_KEY}
        onPressChange={onPressChange}
      />,
    )

    expect((registration(SECTION_HANDLE_KEY)!.start as number[])[0]).toBeCloseTo(12, 9)
    expect(registeredKeys()).toEqual(expect.arrayContaining([SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY]))
    expect(seams.rings.slice(-2).map(ring => ring.color)).toEqual([TRIAD_COLOR_HOVER, TRIAD_COLOR])
    expect(outlineSize().u).toBeLessThan(120)

    act(() => { seams.callbacks.get(SECTION_HANDLE_KEY)!.onPointerDown(100, 100) })
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
    expect(onPressChange.mock.calls).toEqual([[true], [false]])
    expect(useSketchEditorStore.getState().isPointerDown).toBe(false)
  })

  it('leaves the shared clip plane alone when it unmounts, and the cut still follows the store', () => {
    // The gizmo publishes the plane a second time, beside the viewport's own
    // effects. Hiding the controls unmounts it, and the cut must not notice.
    const noHover = () => {}
    function PartViewport({ handle }: { handle: boolean }) {
      const frame = usePartSectionFrame()
      useSectionPipelineEffects(frame, noHover)
      return handle ? <PartSectionHandle frame={frame} /> : null
    }
    useSectionStore.setState({ enabled: true, offset: 7, flipped: true, tilt: { pitch: 0.3, yaw: -0.2 } })
    const { rerender } = render(<PartViewport handle />)
    expect(seams.callbacks.size).toBe(3)
    const before = getSectionClipPlane().clone()
    expect(before.constant).not.toBe(0)

    rerender(<PartViewport handle={false} />)
    expect(seams.callbacks.size).toBe(0)
    expect(isSectionClippingActive()).toBe(true)
    expect(getSectionClipPlane().equals(before)).toBe(true)
    expect(useSectionStore.getState().resolved).toBe(true)

    act(() => useSectionStore.getState().setOffset(9))
    expect(getSectionClipPlane().equals(before)).toBe(false)
  })

  it('registers the arrow on the feature-handle layer under its own key', () => {
    useSectionStore.setState({ enabled: true, offset: 2 })
    render(<SectionPlaneHandle />)

    expect(SECTION_HANDLE_KEY).toBe(`fhandle:${SECTION_HANDLE_FEATURE_ID}:offset`)
    expect(registration(SECTION_HANDLE_KEY)).toMatchObject({
      featureId: SECTION_HANDLE_FEATURE_ID,
      field: 'offset',
      enabled: true,
    })
    // The grab segment starts on the plane (builtin front at z = offset).
    expect((registration(SECTION_HANDLE_KEY)!.start as number[])[2]).toBeCloseTo(2, 9)
  })

  it('registers the two tilt rings as closed chains, and no roll ring', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)

    expect(registeredKeys()).toEqual(
      expect.arrayContaining([SECTION_HANDLE_KEY, SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY]),
    )
    expect(registeredKeys()).toHaveLength(3)
    expect(seams.registrations.some(r => String(r.key).includes('roll'))).toBe(false)
    for (const key of [SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY]) {
      // A closed chain: RING_SEGMENTS + 1 points, the first repeated.
      expect((registration(key)!.points as unknown[]).length).toBe(65)
    }
    expect(seams.callbacks.has(SECTION_PITCH_RING_KEY)).toBe(true)
    expect(seams.callbacks.has(SECTION_YAW_RING_KEY)).toBe(true)
  })

  it('does not register the rings while the section is off or capturing', () => {
    render(<SectionPlaneHandle />)
    expect(registeredKeys()).toEqual([])

    cleanup()
    seams.registrations = []
    useSectionStore.setState({ enabled: true, capturing: true })
    render(<SectionPlaneHandle />)
    expect(registeredKeys()).toEqual([])
    expect(seams.callbacks.size).toBe(0)
  })

  it('drags offset without a mutation or a solve request', () => {
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    const before = usePartEditorStore.getState()
    useSectionStore.setState({ enabled: true, offset: 2 })
    render(<SectionPlaneHandle />)

    seams.closestParam.mockReturnValueOnce(5).mockReturnValueOnce(7)
    act(() => { seams.callbacks.get(SECTION_HANDLE_KEY)!.onPointerDown(100, 100) })
    expect(useSketchEditorStore.getState().isPointerDown).toBe(true)

    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 130, clientY: 100 })) })
    expect(useSectionStore.getState().offset).toBe(4)

    seams.closestParam.mockReturnValue(8)
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 140, clientY: 100 })) })
    expect(useSectionStore.getState().offset).toBe(5)

    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
    expect(useSketchEditorStore.getState().isPointerDown).toBe(false)
    expect(onMutation).not.toHaveBeenCalled()
    // The document is untouched: a section drag is viewer state.
    expect(usePartEditorStore.getState().doc).toBe(before.doc)
    expect(usePartEditorStore.getState().solveResults).toBe(before.solveResults)
  })

  it('drags the arrow along the tilted normal, converting the offset back to the source normal', () => {
    // A 45 degree pitch: one world unit of travel along n' moves the cut by
    // one, which is 1/cos(45) along the source normal.
    useSectionStore.setState({ enabled: true, offset: 0, tilt: { pitch: 45 * DEG, yaw: 0 } })
    render(<SectionPlaneHandle />)

    seams.closestParam.mockReturnValueOnce(5).mockReturnValueOnce(5).mockReturnValueOnce(7)
    act(() => { seams.callbacks.get(SECTION_HANDLE_KEY)!.onPointerDown(100, 100) })
    pointerMove(130, 100)
    expect(useSectionStore.getState().offset).toBeCloseTo(0, 9)
    pointerMove(140, 100)
    // The store holds the offset at three decimals.
    expect(useSectionStore.getState().offset).toBe(2.828)
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 45 * DEG, yaw: 0 })
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
  })

  it('turns the pitch ring a snapped quarter of its own swing, leaving offset and yaw alone', () => {
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    const before = usePartEditorStore.getState()
    aimAtPitchRing()
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)

    // Grab the pitch ring at +Y, drag 45 degrees toward +Z (well inside the
    // ring, so the 15 degree snap is armed).
    const [grabX, grabY] = screenAt(RING_WORLD_RADIUS, 0)
    const arm = 0.6 * RING_WORLD_RADIUS
    const [moveX, moveY] = screenAt(arm * Math.cos(45 * DEG), arm * Math.sin(45 * DEG))

    act(() => { seams.callbacks.get(SECTION_PITCH_RING_KEY)!.onPointerDown(grabX, grabY) })
    expect(useSketchEditorStore.getState().isPointerDown).toBe(true)
    pointerMove(moveX, moveY)

    // The dial shares the held pitch ring's exact drawn colour (hover), while
    // the yaw ring beside it stays at the base triad colour.
    const rings = seams.rings.slice(-2)
    expect(rings[0].color).toBe(TRIAD_COLOR_HOVER)
    expect(rings[1].color).toBe(TRIAD_COLOR)
    expect(seams.dial?.ringColor).toBe(rings[0].color)

    const tilt = useSectionStore.getState().tilt
    expect(tilt.pitch).toBeCloseTo(45 * DEG, 9)
    expect(tilt.yaw).toBe(0)
    expect(useSectionStore.getState().offset).toBe(0)

    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
    expect(useSketchEditorStore.getState().isPointerDown).toBe(false)
    expect(onMutation).not.toHaveBeenCalled()
    expect(usePartEditorStore.getState().doc).toBe(before.doc)
  })

  it('turns the pitch ring by the cursor angle at a shallow view angle too', () => {
    // The section's rings ride the triad's screen-space law. This camera puts
    // the pitch ring nearly edge-on, where the old ray-plane bearing turned a
    // pixel of cursor into many world units; a 45 degree sweep of the cursor
    // must still be a 45 degree tilt.
    const camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
    camera.position.set(10, 20, 100)
    camera.up.set(0, 1, 0)
    camera.lookAt(0, 0, 0)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld(true)
    seams.camera = camera
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)

    const center = screenOf(camera, [0, 0, 0])
    const points = registration(SECTION_PITCH_RING_KEY)!.points as [number, number, number][]
    const grab = points
      .map(p => screenOf(camera, p))
      .reduce((best, p) => (pixelDistance(center, p) > pixelDistance(center, best) ? p : best))
    const radius = pixelDistance(center, grab)
    const bearing = Math.atan2(center[1] - grab[1], grab[0] - center[0])
    const moved = [
      center[0] + radius * Math.cos(bearing + 45 * DEG),
      center[1] - radius * Math.sin(bearing + 45 * DEG),
    ] as [number, number]

    act(() => { seams.callbacks.get(SECTION_PITCH_RING_KEY)!.onPointerDown(grab[0], grab[1]) })
    pointerMove(moved[0], moved[1])

    expect(useSectionStore.getState().tilt.pitch).toBeCloseTo(45 * DEG, 9)
    expect(useSectionStore.getState().tilt.yaw).toBe(0)
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
  })

  it('Escape mid-drag puts the ring back where the press found it', () => {
    aimAtPitchRing()
    useSectionStore.setState({ enabled: true, tilt: { pitch: 10 * DEG, yaw: 0 } })
    render(<SectionPlaneHandle />)

    const [grabX, grabY] = screenAt(RING_WORLD_RADIUS, 0)
    const arm = 0.6 * RING_WORLD_RADIUS
    const [moveX, moveY] = screenAt(arm * Math.cos(45 * DEG), arm * Math.sin(45 * DEG))

    act(() => { seams.callbacks.get(SECTION_PITCH_RING_KEY)!.onPointerDown(grabX, grabY) })
    pointerMove(moveX, moveY)
    expect(useSectionStore.getState().tilt.pitch).toBeCloseTo(10 * DEG + 45 * DEG, 9)

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 10 * DEG, yaw: 0 })
    expect(useSketchEditorStore.getState().isPointerDown).toBe(false)
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
  })

  it('a touch drag moves the offset and leaves the camera where it was', () => {
    // The reported bug: the arrow's drag never closed the orbit gate, and the
    // claim is what closes it at the press. The moves land before React commits
    // the arrow's local dragging state, so only the claim can protect them.
    useSectionStore.setState({ enabled: true, offset: 2 })
    const camera = seams.camera
    const controls = new TurntableControls(camera, seams.gl.domElement)
    controls.azimuth = 0.4
    controls.elevation = 0.3
    controls.update()
    const claims = createPointerClaims()
    controls.pointerClaimed = id => claims.isClaimed(id)
    const before = { position: camera.position.toArray(), quaternion: camera.quaternion.toArray() }

    render(<SectionPlaneHandle />)
    seams.closestParam.mockReturnValueOnce(5).mockReturnValueOnce(7)

    act(() => {
      // The controller saw the press first, as the canvas listener order does.
      seams.gl.domElement.dispatchEvent(new PointerEvent('pointerdown', {
        pointerType: 'touch', pointerId: 33, isPrimary: true, button: 0,
        clientX: 100, clientY: 100, bubbles: true, cancelable: true,
      }))
      // The dispatcher routes the same press to the arrow and claims the pointer.
      seams.callbacks.get(SECTION_HANDLE_KEY)!.onPointerDown(100, 100)
      claims.claim(33)
      document.dispatchEvent(new PointerEvent('pointermove', {
        pointerType: 'touch', pointerId: 33, clientX: 130, clientY: 100, bubbles: true,
      }))
    })

    expect(useSectionStore.getState().offset).toBe(4)
    expect({ position: camera.position.toArray(), quaternion: camera.quaternion.toArray() }).toEqual(before)

    act(() => {
      document.dispatchEvent(new PointerEvent('pointerup', {
        pointerType: 'touch', pointerId: 33, clientX: 130, clientY: 100, bubbles: true,
      }))
    })
    controls.dispose()
  })

  it('leaves offset alone until the drag passes the click threshold', () => {
    useSectionStore.setState({ enabled: true, offset: 2 })
    render(<SectionPlaneHandle />)

    act(() => { seams.callbacks.get(SECTION_HANDLE_KEY)!.onPointerDown(100, 100) })
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 102, clientY: 101 })) })
    expect(useSectionStore.getState().offset).toBe(2)
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
  })

  it('does not register the arrow while the section is off', () => {
    render(<SectionPlaneHandle />)
    expect(registration(SECTION_HANDLE_KEY)).toMatchObject({ enabled: false })
    expect(seams.callbacks.size).toBe(0)
  })

  it('hides the arrow and its grab segment while a thumbnail capture runs', () => {
    useSectionStore.setState({ enabled: true, capturing: true })
    render(<SectionPlaneHandle />)
    expect(registration(SECTION_HANDLE_KEY)).toMatchObject({ enabled: false })
    expect(seams.callbacks.size).toBe(0)
  })

  it('fits the outline to a 10 mm part with its margin, not to the fixed square', () => {
    usePartEditorStore.setState({ parts: { body_1: cubePart('body_1', 10) } })
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)

    const { u, v } = outlineSize()
    // 10 mm plus the 10% (floored at 1) margin on each side.
    expect(u).toBeCloseTo(12, 6)
    expect(v).toBeCloseTo(12, 6)
    expect(outlineCenter()[0]).toBeCloseTo(5, 6)
    expect(outlineCenter()[1]).toBeCloseTo(5, 6)
    expect(outlineCenter()[2]).toBeCloseTo(0, 6)
  })

  it('rebuilds the outline when the model grows', () => {
    usePartEditorStore.setState({ parts: { body_1: cubePart('body_1', 10) } })
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)
    const small = seams.outline!.geometry

    act(() => { usePartEditorStore.setState({ parts: { body_1: cubePart('body_1', 1000) } }) })

    expect(outlineSize().u).toBeCloseTo(1200, 6)
    expect(outlineSize().v).toBeCloseTo(1200, 6)
    expect(seams.outline!.geometry).not.toBe(small)
  })

  it('does not re-measure the bodies while the offset drags', () => {
    usePartEditorStore.setState({ parts: { body_1: cubePart('body_1', 10) } })
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)
    expect(vi.mocked(computeVertexBounds)).toHaveBeenCalledTimes(1)

    seams.closestParam.mockReturnValueOnce(5).mockReturnValueOnce(7)
    act(() => { seams.callbacks.get(SECTION_HANDLE_KEY)!.onPointerDown(100, 100) })
    pointerMove(130, 100)

    expect(useSectionStore.getState().offset).toBe(2)
    expect(outlineCenter()[2]).toBeCloseTo(2, 6)
    // The rectangle moved with the plane, but the vertex lists were not read
    // again: only the eight-corner projection depends on the offset.
    expect(vi.mocked(computeVertexBounds)).toHaveBeenCalledTimes(1)
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
  })

  it('keeps the 120 default square when there is no geometry', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)

    const { u, v } = outlineSize()
    expect(u).toBeCloseTo(120, 6)
    expect(v).toBeCloseTo(120, 6)
    expect(outlineCenter()).toEqual([0, 0, 0])
  })

  it('ignores a hidden part while a visible one is drawn', () => {
    usePartEditorStore.setState({
      parts: { big: cubePart('big', 1000), small: cubePart('small', 10) },
      visibleParts: new Set(['small']),
    })
    useSectionStore.setState({ enabled: true })
    render(<SectionPlaneHandle />)
    expect(outlineSize().u).toBeCloseTo(12, 6)

    act(() => { usePartEditorStore.setState({ visibleParts: new Set(['big']) }) })
    expect(outlineSize().u).toBeCloseTo(1200, 6)
  })

  it("draws the fitted rectangle on the tilted plane's own axes", () => {
    usePartEditorStore.setState({ parts: { body_1: cubePart('body_1', 10) } })
    const tilt = { pitch: 45 * DEG, yaw: 0 }
    useSectionStore.setState({ enabled: true, tilt })
    render(<SectionPlaneHandle />)

    const tilted = tiltedSectionFrame(builtinSectionFrame('front'), tilt)
    const rect = sectionOutlineRect(
      { min: [0, 0, 0], max: [10, 10, 10] },
      [0, 0, 0],
      tilted.u,
      tilted.v,
    )!
    const { u, v } = outlineSize()
    // The buffer keys on the rounded extents, so the span can differ from the
    // exact fit by under the rounding step.
    expect(u).toBeCloseTo(2 * rect.halfU, 2)
    expect(v).toBeCloseTo(2 * rect.halfV, 2)
    for (let i = 0; i < 3; i++) expect(outlineCenter()[i]).toBeCloseTo(rect.center[i], 6)

    // The drawn local X/Y are the very axes the fit measured in.
    const quaternion = seams.outline!.quaternion as THREE.Quaternion
    const localX = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion)
    const localY = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion)
    for (let i = 0; i < 3; i++) {
      expect(localX.getComponent(i)).toBeCloseTo(tilted.u[i], 6)
      expect(localY.getComponent(i)).toBeCloseTo(tilted.v[i], 6)
    }
  })
})

describe('SectionPlaneHandle mark colour', () => {
  beforeEach(() => { useViewOptionsStore.setState({ brightness: 1 }) })
  afterEach(() => { useViewOptionsStore.setState({ brightness: 1 }) })

  it('draws the offset arrow at rest with the preview outline colour', () => {
    useSectionStore.setState({ enabled: true })
    const { container } = render(<SectionPlaneHandle />)
    expect(arrowMarkColor(container).equals(markColor(COLOR_PREVIEW_EDGE))).toBe(true)
  })

  it('brightens the arrow to hover white while it is hovered', () => {
    useSectionStore.setState({ enabled: true })
    const { container } = render(<SectionPlaneHandle />)
    act(() => { useSketchEditorStore.setState({ hoveredSelectionId: SECTION_HANDLE_KEY }) })
    expect(arrowMarkColor(container).equals(markColor(COLOR_HOVER))).toBe(true)
  })
})
