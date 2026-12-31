// Shift freezes the anchor orbs under the cursor so the cursor can travel onto
// the one the user wants and click it. The freeze survives cursor moves but is
// released by Shift up and by a lost keyup (window blur), because a frozen hover
// must never outlive the Shift press that asked for it.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, fireEvent, act } from '@testing-library/react'
import { FACE_LAYER_NAME } from '@/picking'

const FACE_A = 'p1:body_0:face:1'
const FACE_B = 'p1:body_0:face:2'
const FACE_C = 'p1:body_0:face:3'
const FACE_OTHER = 'p1:body_0:face:4'
const REF_A = { part: 'p1', anchor: 'a1' }
const REF_B = { part: 'p1', anchor: 'a2' }
const REF_C = { part: 'p1', anchor: 'a3' }
const REF_OTHER = { part: 'p1', anchor: 'a4' }

const { pipeline, fakeGl, fakeCamera } = vi.hoisted(() => {
  const canvas = {
    width: 64,
    height: 64,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 64, bottom: 64, width: 64, height: 64, toJSON() { return {} } }),
  }
  // Treat world xy as CSS pixels on the 64 px canvas, so orb points below name
  // the cursor position that lands on them.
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
    const state = { camera: fakeCamera, gl: fakeGl, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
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

// Deferred frames like the real scheduler: a queued readback resolves when the
// test flushes the frame, so a later move gets its own schedule.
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
      [FACE_A]: [REF_A],
      [FACE_B]: [REF_B],
      [FACE_C]: [REF_C],
      [FACE_OTHER]: [REF_OTHER],
    },
    localAnchors: {
      p1: {
        a1: { kind: 'plane', point: [10, 10, 0], axis: [0, 0, 1] },
        a2: { kind: 'plane', point: [50, 10, 0], axis: [0, 0, 1] },
        a3: { kind: 'plane', point: [50, 50, 0], axis: [0, 0, 1] },
        a4: { kind: 'plane', point: [10, 50, 0], axis: [0, 0, 1] },
      },
    },
  })
})

const THREE_HITS = [
  { layer: FACE_LAYER_NAME, entityKey: FACE_A },
  { layer: FACE_LAYER_NAME, entityKey: FACE_B },
  { layer: FACE_LAYER_NAME, entityKey: FACE_C },
]

function move(container: HTMLElement, shiftKey = false, clientX = 32, clientY = 32, ctrlKey = false) {
  const root = container.firstElementChild as HTMLElement
  act(() => {
    fireEvent.pointerMove(root, { clientX, clientY, buttons: 0, shiftKey, ctrlKey })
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

describe('AssemblyViewport Shift hover latch', () => {
  it('Shift keydown with three orbs drawn keeps three, not one', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    expect(orbs(container)?.dataset.keys).toBe('p1|a1,p1|a2,p1|a3')

    shiftKey('keydown')

    expect(useAssemblyStore.getState().hoverLatched).toBe(true)
    expect(orbs(container)?.dataset.keys).toBe('p1|a1,p1|a2,p1|a3')
  })

  it('a move away while Shift is held keeps the frozen orbs', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')

    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_OTHER }])
    move(container, true)

    expect(orbs(container)?.dataset.keys).toBe('p1|a1,p1|a2,p1|a3')
    expect(useAssemblyStore.getState().hoverHits.map(h => h.entityKey)).toEqual([FACE_A, FACE_B, FACE_C])
  })

  it('Shift keyup then a move re-resolves the hover', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')

    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_OTHER }])
    shiftKey('keyup')
    expect(useAssemblyStore.getState().hoverLatched).toBe(false)
    move(container)

    expect(useAssemblyStore.getState().hoveredEntity).toBe(FACE_OTHER)
    expect(orbs(container)?.dataset.keys).toBe('p1|a4')
  })

  it('window blur unlatches a hover whose Shift keyup was lost', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')
    expect(useAssemblyStore.getState().hoverLatched).toBe(true)

    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(useAssemblyStore.getState().hoverLatched).toBe(false)

    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_OTHER }])
    move(container)
    expect(orbs(container)?.dataset.keys).toBe('p1|a4')
  })

  it('moving onto an orb while latched highlights it with no readback', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')
    const readsBefore = pipeline.resolveAllSync.mock.calls.length

    move(container, true, 50, 10)

    expect(useAssemblyStore.getState().hoveredOrbKey).toBe('p1|a2')
    expect(orbs(container)?.dataset.hovered).toBe('p1|a2')
    expect(pipeline.resolveAllSync.mock.calls.length).toBe(readsBefore)
  })

  it('Shift+click on a latched orb aims that reference without a readback', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')
    const readsBefore = pipeline.resolveAllSync.mock.calls.length
    const root = container.firstElementChild as HTMLElement

    act(() => {
      fireEvent.pointerDown(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 50, clientY: 10, shiftKey: true,
      })
    })

    const store = useAssemblyStore.getState()
    expect(store.pickCandidates.map(c => c.anchor)).toEqual(['a1', 'a2', 'a3'])
    expect(store.pickIndex).toBe(1)
    expect(store.activePickCandidate()).toEqual(REF_B)
    expect(pipeline.resolveAllSync.mock.calls.length).toBe(readsBefore)
  })

  it('Shift+click off every orb while latched falls through to the pixel candidates', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')
    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_OTHER }])
    const readsBefore = pipeline.resolveAllSync.mock.calls.length
    const root = container.firstElementChild as HTMLElement

    act(() => {
      fireEvent.pointerDown(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 32, clientY: 32, shiftKey: true,
      })
    })

    expect(useAssemblyStore.getState().activePickCandidate()).toEqual(REF_OTHER)
    expect(pipeline.resolveAllSync.mock.calls.length).toBe(readsBefore + 1)
  })

  it('a readback queued before Shift latched cannot replace the frozen hover', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    const root = container.firstElementChild as HTMLElement
    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_OTHER }])

    act(() => { fireEvent.pointerMove(root, { clientX: 32, clientY: 32, buttons: 0 }) })
    shiftKey('keydown')
    act(() => { flushFrames() })

    const store = useAssemblyStore.getState()
    expect(store.hoverHits.map(h => h.entityKey)).toEqual([FACE_A, FACE_B, FACE_C])
    expect(store.hoveredEntity).toBe(FACE_A)
    expect(orbs(container)?.dataset.keys).toBe('p1|a1,p1|a2,p1|a3')
  })

  it('a Ctrl move while a mate chip is armed does not latch', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container, false, 32, 32, true)

    expect(useAssemblyStore.getState().hoverLatched).toBe(false)
    expect(orbs(container)?.dataset.keys).toBe('p1|a1,p1|a2,p1|a3')
    expect(orbs(container)?.dataset.hovered).toBe('p1|a1')
  })

  it('plain hover cues the default orb, the first candidate a click will commit', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)

    expect(orbs(container)?.dataset.keys).toBe('p1|a1,p1|a2,p1|a3')
    expect(orbs(container)?.dataset.hovered).toBe('p1|a1')
    expect(useAssemblyStore.getState().hoverLatched).toBe(false)
  })

  it('while latched, moving off every orb clears the cue and moving onto an orb cues only it', () => {
    hits(THREE_HITS)
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    shiftKey('keydown')

    move(container, true, 32, 32)
    expect(orbs(container)?.dataset.hovered).toBe('')

    move(container, true, 50, 10)
    expect(orbs(container)?.dataset.hovered).toBe('p1|a2')
  })

  it.each([
    ['Shift', { shiftKey: true }],
    ['Ctrl', { ctrlKey: true }],
  ])('%s+click on a part with no mate chip armed selects it without latching or aiming', (_name, mods) => {
    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_OTHER }])
    const { container } = render(<AssemblyViewport />)
    const root = container.firstElementChild as HTMLElement
    root.hasPointerCapture = () => false
    root.releasePointerCapture = () => {}

    act(() => {
      fireEvent.pointerDown(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 32, clientY: 32, ...mods,
      })
    })

    let store = useAssemblyStore.getState()
    expect(store.hoverLatched).toBe(false)
    expect(store.pickCandidates).toEqual([])

    act(() => {
      fireEvent.pointerUp(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 32, clientY: 32, ...mods,
      })
    })
    store = useAssemblyStore.getState()
    expect(store.entitySelection.has(FACE_OTHER)).toBe(true)
  })
})

describe('AssemblyViewport reveal orbs', () => {
  const NINE_ANCHORS = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9']
  const NINE_POINTS: Record<string, [number, number, number]> = {
    a1: [10, 10, 0], a2: [50, 10, 0], a3: [50, 50, 0],
    a4: [10, 50, 0], a5: [30, 10, 0], a6: [30, 50, 0],
    a7: [10, 30, 0], a8: [50, 30, 0], a9: [20, 20, 0],
  }

  function setNineReveal() {
    const anchors: Record<string, { kind: 'plane'; point: [number, number, number]; axis: [number, number, number] }> = {}
    for (const id of NINE_ANCHORS) anchors[id] = { kind: 'plane', point: NINE_POINTS[id], axis: [0, 0, 1] }
    useAssemblyStore.setState({
      entityRevealRefs: {
        [FACE_A]: NINE_ANCHORS.map(anchor => ({ part: 'p1', anchor })),
      },
      localAnchors: { p1: anchors },
    })
  }

  // FACE_A owns a1; every other ball it reveals borrows a1's axis, and its key
  // says so.
  const NINE_KEYS = NINE_ANCHORS.map(a => (a === 'a1' ? 'p1|a1' : `p1|${a}|a1`)).join(',')

  it('plain hover on a revealed face cues its own first ball, not another orb', () => {
    setNineReveal()
    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_A }])
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)

    expect(orbs(container)?.dataset.keys).toBe(NINE_KEYS)
    expect(orbs(container)?.dataset.hovered).toBe('p1|a1')
    expect(useAssemblyStore.getState().hoverLatched).toBe(false)
  })

  it('a latched face hover holds all 9 box orbs and a plain click on one aims it', () => {
    setNineReveal()
    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_A }])
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    expect(orbs(container)?.dataset.keys).toBe(NINE_KEYS)
    shiftKey('keydown')
    expect(useAssemblyStore.getState().hoverLatched).toBe(true)
    expect(orbs(container)?.dataset.keys).toBe(NINE_KEYS)

    const readsBefore = pipeline.resolveAllSync.mock.calls.length
    const root = container.firstElementChild as HTMLElement
    act(() => {
      fireEvent.pointerDown(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 50, clientY: 50,
      })
    })

    const store = useAssemblyStore.getState()
    expect(store.activePickCandidate()).toEqual({ part: 'p1', anchor: 'a3', axis_anchor: 'a1' })
    expect(pipeline.resolveAllSync.mock.calls.length).toBe(readsBefore)
  })

  it('a plain armed click on an orb aims it without a latch; off the orbs the pixel decides', () => {
    setNineReveal()
    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_A }])
    armRef()
    const { container } = render(<AssemblyViewport />)
    move(container)
    const root = container.firstElementChild as HTMLElement
    root.hasPointerCapture = () => false
    root.releasePointerCapture = () => {}
    const readsBefore = pipeline.resolveAllSync.mock.calls.length

    act(() => {
      fireEvent.pointerDown(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 20,
      })
    })
    expect(useAssemblyStore.getState().activePickCandidate()).toEqual({ part: 'p1', anchor: 'a9', axis_anchor: 'a1' })
    expect(pipeline.resolveAllSync.mock.calls.length).toBe(readsBefore)
    act(() => {
      fireEvent.pointerUp(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 20,
      })
    })

    hits([{ layer: FACE_LAYER_NAME, entityKey: FACE_OTHER }])
    act(() => {
      fireEvent.pointerDown(root, {
        button: 0, isPrimary: true, pointerId: 1, clientX: 40, clientY: 40,
      })
    })
    expect(useAssemblyStore.getState().activePickCandidate()).toEqual(REF_OTHER)
  })
})
