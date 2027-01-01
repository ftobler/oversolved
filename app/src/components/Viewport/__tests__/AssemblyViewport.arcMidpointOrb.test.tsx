// An arc edge reveals its centre and mid-sweep point before its end vertices.
// Plain hover cues the centre ball; Shift latches the set so the midpoint ball
// can be picked, and a plain armed click on that ball also commits it, both
// with the edge's borrowed axis. A face whose boundary owns the arc reveals the
// same midpoint with the face's own axis.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, fireEvent, act } from '@testing-library/react'
import { EDGE_LAYER_NAME, FACE_LAYER_NAME } from '@/picking'

const EDGE_A = 'p1:body_0:edge:2'
const FACE_A = 'p1:body_0:face:0'
const REF_CENTRE = { part: 'p1', anchor: 'a_centre' }
const REF_MID = { part: 'p1', anchor: 'a_mid' }
const REF_END0 = { part: 'p1', anchor: 'a_end0' }
const REF_END1 = { part: 'p1', anchor: 'a_end1' }
const REF_FACE = { part: 'p1', anchor: 'a_face' }

const { pipeline, fakeGl, fakeCamera } = vi.hoisted(() => {
  const canvas = {
    width: 64,
    height: 64,
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 64, bottom: 64, width: 64, height: 64, toJSON() { return {} } }),
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  // World xy maps to CSS pixels on the 64 px canvas.
  const fakeCamera = {
    matrixWorldInverse: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    projectionMatrix: {
      elements: [1 / 32, 0, 0, 0, 0, -1 / 32, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1],
    },
  }
  return {
    pipeline: {
      resolveAllSync: vi.fn(() => [] as unknown[]),
      isDirty: vi.fn(() => false),
      isDisposed: () => false,
    },
    fakeGl: { domElement: canvas },
    fakeCamera,
  }
})

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: unknown; onCreated?: (s: unknown) => void }) => {
    useEffect(() => { onCreated?.({ gl: fakeGl, scene: {} }) }, [onCreated])
    return children as React.ReactNode
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { camera: null, gl: fakeGl, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
    return selector ? selector(state) : state
  },
}))
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({
  // Named so react-hooks/rules-of-hooks sees a component, not a bare `default`.
  default: function IdPickingDriverStub({ onReady }: { onReady?: (p: unknown) => void }) {
    useEffect(() => { onReady?.(pipeline) }, [onReady])
    return null
  },
}))
vi.mock('@/components/Viewport/SceneController', () => ({
  // Named so react-hooks/rules-of-hooks sees a component, not a bare `default`.
  default: function SceneControllerStub({ cameraRef }: { cameraRef?: { current: unknown } }) {
    useEffect(() => { if (cameraRef) cameraRef.current = fakeCamera }, [cameraRef])
    return null
  },
}))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({
  default: ({ gizmos, hoveredKey }: { gizmos: { key: string }[]; hoveredKey?: string | null }) => (
    <div
      data-testid="anchor-orbs"
      data-keys={gizmos.map(g => g.key).join(',')}
      data-hovered={hoveredKey ?? ''}
    />
  ),
}))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({
  default: ({ hovered }: { hovered: string | null }) => (
    <div data-testid="brep-highlight" data-hovered={hovered ?? ''} />
  ),
}))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

import AssemblyViewport from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('')

let frames: Array<() => void> = []
function flushFrames() {
  const callbacks = frames
  frames = []
  for (const cb of callbacks) cb()
}

beforeEach(() => {
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(() => cb(0))
    return frames.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  pipeline.resolveAllSync.mockReset()
  pipeline.resolveAllSync.mockImplementation(() => [])
  pipeline.isDirty.mockReset()
  pipeline.isDirty.mockImplementation(() => false)
  const store = useAssemblyStore.getState()
  store.setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  store.setActiveMateField(null)
  store.clearPickCandidates()
  store.clearHover()
  store.setHoveredEntity(null)
  store.clearSelection()
  useAssemblyStore.setState({
    entityMateRefs: {
      [EDGE_A]: [REF_CENTRE, REF_MID],
      [FACE_A]: [REF_FACE],
    },
    entityRevealRefs: {
      [EDGE_A]: [REF_CENTRE, REF_MID, REF_END0, REF_END1],
      [FACE_A]: [REF_FACE, REF_CENTRE, REF_MID, REF_END0, REF_END1],
    },
    localAnchors: {
      p1: {
        a_centre: { kind: 'circle', point: [20, 20, 0], axis: [0, 0, 1] },
        a_mid: { kind: 'point', point: [40, 20, 0], axis: [0, 0, 1] },
        a_end0: { kind: 'point', point: [20, 30, 0], axis: [0, 0, 1] },
        a_end1: { kind: 'point', point: [20, 10, 0], axis: [0, 0, 1] },
        a_face: { kind: 'plane', point: [10, 10, 0], axis: [0, 0, 1] },
      },
    },
  })
})

function move(container: HTMLElement, shiftKey = false, clientX = 32, clientY = 32) {
  const root = container.firstElementChild as HTMLElement
  act(() => {
    fireEvent.pointerMove(root, { clientX, clientY, buttons: 0, shiftKey })
    flushFrames()
  })
}

function hits(hitList: { layer: string; entityKey: string }[]) {
  pipeline.resolveAllSync.mockImplementation(() => hitList)
}

function armRef() {
  act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' }) })
}

function orbs(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[data-testid="anchor-orbs"]')
}

function shiftKey(type: 'keydown' | 'keyup') {
  act(() => {
    if (type === 'keydown') fireEvent.keyDown(window, { key: 'Shift' })
    else fireEvent.keyUp(window, { key: 'Shift' })
  })
}

function pointerDownAt(container: HTMLElement, clientX: number, clientY: number, shift = false) {
  const root = container.firstElementChild as HTMLElement
  root.hasPointerCapture = () => false
  root.releasePointerCapture = () => {}
  act(() => {
    fireEvent.pointerDown(root, {
      button: 0, isPrimary: true, pointerId: 1, clientX, clientY, shiftKey: shift,
    })
  })
}

describe('AssemblyViewport arc midpoint orb', () => {
  it('plain hover on an arc edge draws centre then midpoint then ends and cues the centre', () => {
    hits([{ layer: EDGE_LAYER_NAME, entityKey: EDGE_A }])
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)

    expect(orbs(container)?.dataset.keys).toBe(
      'p1|a_centre,p1|a_mid|a_centre,p1|a_end0|a_centre,p1|a_end1|a_centre',
    )
    expect(orbs(container)?.dataset.hovered).toBe('p1|a_centre')
    expect(useAssemblyStore.getState().hoverLatched).toBe(false)
  })

  it('Shift latches the arc orbs and picking the midpoint commits it with the centre axis', () => {
    hits([{ layer: EDGE_LAYER_NAME, entityKey: EDGE_A }])
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')
    const readsBefore = pipeline.resolveAllSync.mock.calls.length

    move(container, true, 40, 20)

    expect(orbs(container)?.dataset.hovered).toBe('p1|a_mid|a_centre')
    pointerDownAt(container, 40, 20, true)
    expect(useAssemblyStore.getState().activePickCandidate()).toEqual({
      part: 'p1', anchor: 'a_mid', axis_anchor: 'a_centre',
    })
    expect(pipeline.resolveAllSync.mock.calls.length).toBe(readsBefore)
  })

  it('a plain armed click on the midpoint orb commits the same midpoint ref', () => {
    hits([{ layer: EDGE_LAYER_NAME, entityKey: EDGE_A }])
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    const readsBefore = pipeline.resolveAllSync.mock.calls.length

    pointerDownAt(container, 40, 20)

    expect(useAssemblyStore.getState().activePickCandidate()).toEqual({
      part: 'p1', anchor: 'a_mid', axis_anchor: 'a_centre',
    })
    expect(pipeline.resolveAllSync.mock.calls.length).toBe(readsBefore)
  })

  it('a face beside the arc reveals the midpoint with the face anchor as its axis', () => {
    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_A }])
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)

    expect(orbs(container)?.dataset.keys).toBe(
      'p1|a_face,p1|a_centre|a_face,p1|a_mid|a_face,p1|a_end0|a_face,p1|a_end1|a_face',
    )
    expect(orbs(container)?.dataset.hovered).toBe('p1|a_face')

    shiftKey('keydown')
    move(container, true, 40, 20)
    expect(orbs(container)?.dataset.hovered).toBe('p1|a_mid|a_face')
  })
})
