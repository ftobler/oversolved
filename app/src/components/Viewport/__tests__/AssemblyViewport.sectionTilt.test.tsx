// The assembly carries the part editor's whole section gizmo. A press on the
// arrow or a ring moves the cut and nothing else: no part is grabbed, the
// selection survives the release and its click, and no menu opens. The armed
// section chip reads a click off the face and plane layers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect } from 'react'
import { render, act, cleanup, fireEvent } from '@testing-library/react'
import * as THREE from 'three'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import { DEFAULT_ASSEMBLY_EDITOR_DATA, useAssemblyStore } from '@/stores/assemblyStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'

const h = vi.hoisted(() => {
  const domElement = document.createElement('canvas')
  domElement.width = 800
  domElement.height = 600
  Object.defineProperty(domElement, 'clientWidth', { value: 800 })
  Object.defineProperty(domElement, 'clientHeight', { value: 600 })
  Object.defineProperty(domElement, 'getBoundingClientRect', {
    value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON() { return {} } }),
  })
  return {
    camera: null as THREE.OrthographicCamera | null,
    gl: { domElement },
    scene: null as THREE.Scene | null,
    registrations: [] as Array<Record<string, unknown>>,
    // What the pick layer holds right now: the arrow by its field, a ring by its key.
    registered: new Set<string>(),
    missed: null as (() => void) | null,
    invalidate: vi.fn(),
    highlight: null as Record<string, unknown> | null,
    pipeline: {
      resolveAllSync: vi.fn((..._args: unknown[]) => [] as unknown[]),
      markDirty: vi.fn(), setSectionActive: vi.fn(), isDisposed: () => false, isDirty: () => false,
    },
  }
})

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated, onPointerMissed }: {
    children: unknown; onCreated?: (s: unknown) => void; onPointerMissed?: () => void
  }) => {
    useEffect(() => {
      onCreated?.({ gl: h.gl, scene: h.scene, camera: h.camera })
    }, [onCreated])
    useEffect(() => { h.missed = onPointerMissed ?? null })
    return children as React.ReactNode
  },
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera: h.camera,
      gl: h.gl,
      scene: h.scene,
      invalidate: h.invalidate,
      size: { width: 800, height: 600 },
    }
    return selector ? selector(state) : state
  },
  useFrame: () => {},
}))

vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({
  default: function IdPickingDriverStub({ onReady }: { onReady?: (p: unknown) => void }) {
    useEffect(() => { onReady?.(h.pipeline) }, [onReady])
    return null
  },
}))
vi.mock('@/components/Viewport/SceneController', () => ({
  default: function SceneControllerStub({ cameraRef }: { cameraRef: { current: unknown } }) {
    useEffect(() => { cameraRef.current = h.camera }, [cameraRef])
    return null
  },
}))
vi.mock('@/components/Viewport/GizmoRing', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SectionOutline', () => ({ default: () => null }))
vi.mock('@/components/Geometry3D/SectionOverlapCap', () => ({
  default: () => <div data-testid="section-overlap-cap" />,
}))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AngleDial', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({
  // The mesh's own press handler, which runs after the viewport's capture.
  default: ({ onGrab }: { onGrab: (point: number[], event: unknown) => void }) => (
    <div data-testid="part" onPointerDown={e => onGrab([0, 0, 0], { pointerId: e.pointerId, button: e.button })} />
  ),
}))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({
  default: (props: Record<string, unknown>) => { h.highlight = props; return null },
}))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

vi.mock('@/picking', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/picking')>()),
  useFeatureHandleIdRegistration: (args: Record<string, unknown>) => {
    h.registrations.push(args)
    const key = String(args.key ?? args.field)
    const enabled = args.enabled === true
    useEffect(() => {
      if (!enabled) return
      h.registered.add(key)
      return () => { h.registered.delete(key) }
    }, [key, enabled])
  },
}))

import AssemblyViewport from '@/components/Viewport/AssemblyViewport'
import { FACE_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME, PLANE_LAYER_NAME } from '@/picking'
import type { IdPipeline } from '@/picking/IdPipeline'
import { setLivePipeline } from '@/picking/IdPipelineContext'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { getSectionClipPlane, isSectionClippingActive } from '@/viewport/sectionClipping'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { SECTION_HANDLE_KEY, SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY } from '@/viewport/sectionHandle'

installPointerEventStub('mouse')

const FACE = { layer: FACE_LAYER_NAME, entityKey: 'inst_a|0|face|0' }
const ROUND = { layer: FACE_LAYER_NAME, entityKey: 'inst_a|0|face|1' }
const ARROW = { layer: FEATURE_HANDLE_LAYER_NAME, entityKey: SECTION_HANDLE_KEY }
const FLAT_REF = { part: 'inst_a', anchor: 'flat' }

beforeEach(() => {
  h.camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
  h.camera.position.set(100, 0, 0)
  h.camera.lookAt(0, 0, 0)
  h.camera.updateProjectionMatrix()
  h.camera.updateMatrixWorld(true)
  h.scene = new THREE.Scene()
  h.registrations = []
  h.pipeline.resolveAllSync.mockReset()
  h.pipeline.resolveAllSync.mockImplementation(() => [])
  const instance = { handle: 'inst_a', doc_id: 'doc_a', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } }
  useAssemblyStore.getState().setSnapshot({
    ...DEFAULT_ASSEMBLY_EDITOR_DATA,
    doc: { kind: 'assembly', features: [{ id: 'f0', kind: 'part_instance', instance }] },
    instances: [instance],
    transforms: { inst_a: { ...IDENTITY_TRANSFORM } },
  })
  seedSolvedAssemblyParts({ 'inst_a:body_0': { id: 'inst_a:body_0', created_by: 'inst_a', modified_by: [], mesh: {} } } as never)
  useAssemblyStore.setState({ manipulation: null, gizmoDrag: null, subject: null })
  useAssemblyStore.setState({
    pickGeometryPose: {}, bodies: {}, entitySelection: new Set(['kept']), activeMateField: null,
    entityMateRefs: { [FACE.entityKey]: [FLAT_REF], [ROUND.entityKey]: [{ part: 'inst_a', anchor: 'bore' }] },
    localAnchors: {
      inst_a: {
        flat: { kind: 'plane', point: [0, 0, 3], axis: [0, 0, 1] },
        bore: { kind: 'cylinder',point: [0, 0, 0], axis: [0, 0, 1] },
      },
    },
  } as never)
  useViewOptionsStore.setState({})
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE, enabled: true, tilt: { pitch: 0.5, yaw: 0.2 } })
})

function mount(): HTMLElement {
  const root = render(<AssemblyViewport />).container.firstElementChild as HTMLElement
  root.setPointerCapture = vi.fn()
  root.releasePointerCapture = vi.fn()
  root.hasPointerCapture = () => true
  return root
}
const at = (x: number, y: number, button = 0) => ({ clientX: x, clientY: y, button, pointerId: 1, isPrimary: true })
const hits = (...list: unknown[]) => { h.pipeline.resolveAllSync.mockImplementation(() => list) }

describe('the red overlap mark in the assembly', () => {
  it('is mounted once and follows Shading, like the caps it paints over', () => {
    const shading = useViewOptionsStore.getState().shading
    const marks = (root: HTMLElement) => root.querySelectorAll('[data-testid="section-overlap-cap"]')
    act(() => useViewOptionsStore.setState({ shading: true }))
    const root = mount()
    expect(marks(root)).toHaveLength(1)
    act(() => useViewOptionsStore.setState({ shading: false }))
    expect(marks(root)).toHaveLength(0)
    act(() => useViewOptionsStore.setState({ shading }))
  })
})

describe('the section gizmo in the assembly', () => {
  it('keeps the tilt and registers the arrow and both rings', () => {
    mount()
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 0.5, yaw: 0.2 })
    const keys = h.registrations.filter(r => r.enabled).map(r => r.key ?? SECTION_HANDLE_KEY)
    expect(keys).toEqual(expect.arrayContaining([SECTION_HANDLE_KEY, SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY]))
  })

  it.each([
    ['Shift', { shiftKey: true }],
    ['Ctrl', { ctrlKey: true }],
  ])('%s+press on the section arrow still grabs the handle outside mate aiming', (_name, mods) => {
    const root = mount()
    hits(ARROW, FACE)
    act(() => { fireEvent.pointerDown(root, { ...at(400, 300), ...mods }) })
    expect(useSectionStore.getState().handleHeld).toBe(true)
    act(() => { fireEvent.pointerUp(root, at(400, 300)) })
    expect(useSectionStore.getState().handleHeld).toBe(false)
  })

  it('the capture guard declines only a Shift press while a mate chip is armed', () => {
    const root = mount()
    hits(ARROW, FACE)
    act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' }) })
    act(() => { fireEvent.pointerDown(root, { ...at(400, 300), shiftKey: true }) })
    expect(useSectionStore.getState().handleHeld).toBe(false)
    act(() => { fireEvent.pointerUp(root, at(400, 300)) })

    // Ctrl is not a mate-aiming guard: the section handle still takes the press.
    act(() => { fireEvent.pointerDown(root, { ...at(400, 300), ctrlKey: true }) })
    expect(useSectionStore.getState().handleHeld).toBe(true)
    act(() => { fireEvent.pointerUp(root, at(400, 300)) })
  })

  it('drags the cut from the arrow, grabs no part and leaves the selection alone', () => {
    useSectionStore.setState({ tilt: { pitch: 0, yaw: 0 } })
    const root = mount()
    const part = root.querySelector('[data-testid="part"]')!
    // The control: without a handle on top the same press grabs the part.
    hits(FACE)
    act(() => { fireEvent.pointerDown(part, at(400, 300)) })
    expect(useAssemblyStore.getState().manipulation).not.toBeNull()
    act(() => { fireEvent.pointerCancel(root, at(400, 300)) })
    expect(useAssemblyStore.getState().manipulation).toBeNull()

    hits(ARROW, FACE)
    act(() => { fireEvent.pointerDown(part, at(400, 300)) })
    expect(useSectionStore.getState().handleHeld).toBe(true)
    // Front looks along +Z, which is screen left for a camera on +X.
    act(() => { fireEvent.pointerMove(root, { ...at(380, 300), buttons: 1 }) })
    act(() => { fireEvent.pointerMove(root, { ...at(360, 300), buttons: 1 }) })
    expect(useSectionStore.getState().offset).not.toBe(0)
    expect(useAssemblyStore.getState().manipulation).toBeNull()

    act(() => { fireEvent.pointerUp(root, at(360, 300)) })
    act(() => { h.missed?.() })
    expect(useSectionStore.getState().handleHeld).toBe(false)
    expect([...useAssemblyStore.getState().entitySelection]).toEqual(['kept'])
  })

  it('a click on the arrow behind an earlier click still clears nothing', () => {
    const root = mount()
    // An earlier plain click leaves the click tracker reading "stationary left".
    act(() => { fireEvent.pointerDown(root, at(10, 10)); fireEvent.pointerUp(root, at(10, 10)) })
    hits(ARROW)
    act(() => { fireEvent.pointerDown(root, at(400, 300)); fireEvent.pointerUp(root, at(400, 300)) })
    act(() => { h.missed?.() })
    expect([...useAssemblyStore.getState().entitySelection]).toEqual(['kept'])
    expect(useSectionStore.getState().offset).toBe(0)
  })

  it('is not grabbed through a control lying over it', () => {
    // The cube and the options card stop their own releases, so a handle taken
    // through them would never be let go.
    const root = mount()
    hits(ARROW)
    act(() => { fireEvent.pointerDown(root.querySelector('.viewport-hud')!, at(400, 300)) })
    expect(useSectionStore.getState().handleHeld).toBe(false)
  })

  it('is not grabbed by a second finger, and the next press still works', () => {
    const root = mount()
    const part = root.querySelector('[data-testid="part"]')!
    const second = { ...at(400, 300), pointerId: 2, isPrimary: false }
    act(() => { fireEvent.pointerDown(root, at(10, 10)) })
    hits(ARROW)
    act(() => { fireEvent.pointerDown(root, second) })
    expect(useSectionStore.getState().handleHeld).toBe(false)
    act(() => { fireEvent.pointerUp(root, at(10, 10)); fireEvent.pointerUp(root, second) })

    hits(FACE)
    act(() => { fireEvent.pointerDown(part, { ...at(400, 300), pointerId: 3 }) })
    expect(useAssemblyStore.getState().manipulation).not.toBeNull()
    act(() => { fireEvent.pointerCancel(root, { ...at(400, 300), pointerId: 3 }) })
  })

  it('a pointer released while another holds the handle leaves the viewport usable', () => {
    // A mouse and a touch are both primary, so the handle can be taken while the
    // gesture machine still counts another pointer as its opener.
    const root = mount()
    const part = root.querySelector('[data-testid="part"]')!
    act(() => { fireEvent.pointerDown(root, at(10, 10)) })
    hits(ARROW)
    act(() => { fireEvent.pointerDown(root, { ...at(400, 300), pointerId: 2 }) })
    expect(useSectionStore.getState().handleHeld).toBe(true)
    act(() => { fireEvent.pointerUp(root, at(10, 10)) })
    expect(useSectionStore.getState().handleHeld).toBe(true)
    act(() => { fireEvent.pointerUp(root, { ...at(400, 300), pointerId: 2 }) })
    expect(useSectionStore.getState().handleHeld).toBe(false)

    hits(FACE)
    act(() => { fireEvent.pointerDown(part, { ...at(400, 300), pointerId: 3 }) })
    expect(useAssemblyStore.getState().manipulation).not.toBeNull()
    act(() => { fireEvent.pointerCancel(root, { ...at(400, 300), pointerId: 3 }) })
  })

  it('lights nothing behind a hovered handle', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
    const root = mount()
    hits(ARROW, FACE)
    act(() => { fireEvent.pointerMove(root, { ...at(400, 300), buttons: 0 }) })
    expect(useAssemblyStore.getState().hoveredEntity).toBeNull()
    vi.unstubAllGlobals()
  })
})

describe('hiding the section controls in the assembly', () => {
  afterEach(() => { cleanup(); setLivePipeline(null) })

  it('unregisters the gizmo, redraws the pick buffer and keeps the cut', () => {
    useSectionStore.setState({ offset: 6 })
    setLivePipeline(h.pipeline as unknown as IdPipeline)
    mount()
    expect(h.registered.size).toBe(3)
    const plane = getSectionClipPlane().clone()
    useAssemblyStore.getState().setHoveredEntity(FACE.entityKey)
    h.pipeline.markDirty.mockClear()

    act(() => useSectionStore.getState().closeControls())
    expect(h.registered.size).toBe(0)
    expect(isSectionClippingActive()).toBe(true)
    expect(getSectionClipPlane().equals(plane)).toBe(true)
    expect(h.pipeline.markDirty).toHaveBeenCalledWith('section')
    expect(useAssemblyStore.getState().hoveredEntity).toBeNull()

    act(() => useSectionStore.getState().openControls())
    expect(h.registered.size).toBe(3)
    expect(getSectionClipPlane().equals(plane)).toBe(true)
  })

  it('a press where the arrow stood grabs the part behind it', () => {
    const root = mount()
    const part = root.querySelector('[data-testid="part"]')!
    // The arrow lies over the face for as long as it is registered.
    h.pipeline.resolveAllSync.mockImplementation(() => (h.registered.has('offset') ? [ARROW, FACE] : [FACE]))
    act(() => { fireEvent.pointerDown(part, at(400, 300)) })
    expect(useSectionStore.getState().handleHeld).toBe(true)
    expect(useAssemblyStore.getState().manipulation).toBeNull()
    act(() => { fireEvent.pointerUp(root, at(400, 300)) })

    act(() => useSectionStore.getState().closeControls())
    act(() => { fireEvent.pointerDown(part, at(400, 300)) })
    expect(useSectionStore.getState().handleHeld).toBe(false)
    expect(useAssemblyStore.getState().manipulation).not.toBeNull()
    act(() => { fireEvent.pointerCancel(root, at(400, 300)) })
  })
})

describe('the armed section chip in the assembly', () => {
  const click = (root: HTMLElement) => act(() => {
    fireEvent.pointerDown(root, at(200, 200))
    fireEvent.pointerUp(root, at(200, 200))
    h.missed?.()
  })

  beforeEach(() => { useSectionStore.setState({ picking: true, tilt: { pitch: 0, yaw: 0 } }) })

  it('takes a flat face by its reference, from the face and plane layers', () => {
    const root = mount()
    hits(FACE)
    click(root)
    expect(useSectionStore.getState().plane).toEqual({ kind: 'mate_ref', ref: FLAT_REF })
    expect(useSectionStore.getState().picking).toBe(false)
    // Neither the pick nor the click behind it touches the measurement set.
    expect([...useAssemblyStore.getState().entitySelection]).toEqual(['kept'])
    const options = h.pipeline.resolveAllSync.mock.calls.at(-1)![2] as { allowedLayers: ReadonlySet<string> }
    expect([...options.allowedLayers].sort()).toEqual([FACE_LAYER_NAME, PLANE_LAYER_NAME].sort())
  })

  it('refuses a curved face and stays armed; a miss disarms', () => {
    const root = mount()
    hits(ROUND)
    click(root)
    expect(useSectionStore.getState().plane).toEqual({ kind: 'builtin', id: 'front' })
    expect(useSectionStore.getState().picking).toBe(true)

    hits()
    click(root)
    expect(useSectionStore.getState().picking).toBe(false)
    expect([...useAssemblyStore.getState().entitySelection]).toEqual(['kept'])
  })

  it('lights the held face while armed, and clicking it again removes it', () => {
    useSectionStore.setState({ plane: { kind: 'mate_ref', ref: FLAT_REF }, lastBuiltin: 'top' })
    const root = mount()
    expect([...h.highlight!.selection as Set<string>]).toEqual([FACE.entityKey])
    hits(FACE)
    click(root)
    expect(useSectionStore.getState().plane).toEqual({ kind: 'builtin', id: 'top' })
  })
})
