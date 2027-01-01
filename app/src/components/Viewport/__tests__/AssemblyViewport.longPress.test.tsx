// A touch or pen hold in the assembly viewport is the part menu's other opener:
// the same stationary-release decision the right button takes, at the finger's
// own pixel. A hold that travels is the camera orbit and opens nothing, and a
// two-finger gesture is never a menu.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect } from 'react'
import { render, fireEvent, act } from '@testing-library/react'
import { FACE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME } from '@/picking'

const { pipeline, fakeGl } = vi.hoisted(() => {
  const canvas = {
    width: 64,
    height: 64,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 64, bottom: 64, width: 64, height: 64, toJSON() { return {} } }),
  }
  return {
    pipeline: { resolveAllSync: vi.fn(() => [] as unknown[]) },
    fakeGl: { domElement: canvas },
  }
})

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: unknown; onCreated?: (s: unknown) => void }) => {
    useEffect(() => { onCreated?.({ gl: fakeGl, scene: { traverse: () => {} } }) }, [onCreated])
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
  default: function IdPickingDriverStub({ onReady }: { onReady?: (p: unknown) => void }) {
    useEffect(() => { onReady?.(pipeline) }, [onReady])
    return null
  },
}))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

import AssemblyViewport from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA, setAssemblyCallbacks } from '@/stores/assemblyStore'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { assemblyEntityKey } from '@/utils/anchorCandidates'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('mouse')

const htmlProto = HTMLElement.prototype as unknown as Record<string, (pointerId: number) => unknown>
htmlProto.setPointerCapture = () => {}
htmlProto.releasePointerCapture = () => {}
htmlProto.hasPointerCapture = () => false

function seedDoc() {
  return {
    kind: 'assembly' as const,
    features: [{
      id: 'f0',
      kind: 'part_instance' as const,
      instance: { handle: 'p1', doc_id: 'doc-p1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } },
    }],
  }
}

const noop = () => true

function touch(el: Element | Window, type: string, init: Record<string, unknown> = {}) {
  fireEvent(el, new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerType: 'touch', isPrimary: true, pointerId: 1, button: 0, ...init,
  }))
}

function hold(ms = 350) {
  act(() => { vi.advanceTimersByTime(ms) })
}

beforeEach(() => {
  const doc = seedDoc()
  pipeline.resolveAllSync.mockReset()
  pipeline.resolveAllSync.mockImplementation(() => (
    [{ layer: FACE_LAYER_NAME, entityKey: assemblyEntityKey('p1', 0, 'face', 2) }] as unknown[]
  ))

  useAssemblyStore.getState().setSnapshot({
    ...DEFAULT_ASSEMBLY_EDITOR_DATA,
    doc,
    instances: [{ handle: 'p1', doc_id: 'doc-p1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } }],
  })
  useAssemblyStore.getState().selectPart(null)
  useAssemblyStore.getState().closeContextMenu()
  useAssemblyStore.getState().setActiveMateField(null)
  useAssemblyStore.setState({ entitySelection: new Set(), manipulation: null })

  setAssemblyCallbacks({ mutateDoc: noop, mutateDocSession: noop, requestSolve: noop })
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('AssemblyViewport touch long press', () => {
  it('opens the clicked part menu on a hold released in place and selects it', () => {
    const { container } = render(<AssemblyViewport />)
    const el = container.firstChild as Element

    touch(el, 'pointerdown', { clientX: 32, clientY: 32 })
    hold()
    touch(el, 'pointerup', { clientX: 32, clientY: 32 })

    const store = useAssemblyStore.getState()
    expect(store.contextMenu).toEqual({
      position: [32, 32],
      subject: { kind: 'part', handle: 'p1' },
    })
    expect(store.subject).toEqual({ kind: 'part', handle: 'p1', from: 'viewport' })
    // The hold owns the release: it opens a menu, it does not also toggle the
    // measured entity under the finger.
    expect(store.entitySelection.size).toBe(0)
  })

  it('opens the same subject a right-click opens', () => {
    const { container } = render(<AssemblyViewport />)
    const el = container.firstChild as Element

    act(() => {
      fireEvent.pointerDown(el, { button: 2, isPrimary: true, pointerId: 1, clientX: 32, clientY: 32 })
      fireEvent.pointerUp(el, { button: 2, isPrimary: true, pointerId: 1, clientX: 32, clientY: 32 })
    })
    const fromRightClick = useAssemblyStore.getState().contextMenu
    useAssemblyStore.getState().closeContextMenu()

    touch(el, 'pointerdown', { clientX: 32, clientY: 32 })
    hold()
    touch(el, 'pointerup', { clientX: 32, clientY: 32 })

    expect(useAssemblyStore.getState().contextMenu).toEqual(fromRightClick)
  })

  it('opens nothing for a hold that travels, which is the camera orbit', () => {
    const { container } = render(<AssemblyViewport />)
    const el = container.firstChild as Element

    touch(el, 'pointerdown', { clientX: 32, clientY: 32 })
    hold()
    touch(el, 'pointermove', { clientX: 52, clientY: 32 })
    touch(el, 'pointerup', { clientX: 52, clientY: 32 })

    expect(useAssemblyStore.getState().contextMenu).toBeNull()
  })

  it('opens nothing for a two-finger gesture', () => {
    const { container } = render(<AssemblyViewport />)
    const el = container.firstChild as Element

    touch(el, 'pointerdown', { clientX: 32, clientY: 32 })
    hold()
    touch(el, 'pointerdown', { pointerId: 2, isPrimary: false, clientX: 40, clientY: 40 })
    touch(el, 'pointerup', { clientX: 32, clientY: 32 })

    expect(useAssemblyStore.getState().contextMenu).toBeNull()
  })

  it('opens nothing when a gizmo handle is on top', () => {
    pipeline.resolveAllSync.mockImplementation(() => (
      [{ layer: GIZMO_HANDLE_LAYER_NAME, entityKey: 'gizmo:translate:x' }] as unknown[]
    ))
    const { container } = render(<AssemblyViewport />)
    const el = container.firstChild as Element

    touch(el, 'pointerdown', { clientX: 32, clientY: 32 })
    hold()
    touch(el, 'pointerup', { clientX: 32, clientY: 32 })

    expect(useAssemblyStore.getState().contextMenu).toBeNull()
  })

  it('leaves a short tap as a measurement select', () => {
    const { container } = render(<AssemblyViewport />)
    const el = container.firstChild as Element

    touch(el, 'pointerdown', { clientX: 32, clientY: 32 })
    touch(el, 'pointerup', { clientX: 32, clientY: 32 })

    expect(useAssemblyStore.getState().entitySelection.has(assemblyEntityKey('p1', 0, 'face', 2))).toBe(true)
    expect(useAssemblyStore.getState().contextMenu).toBeNull()
  })

  it('swallows the platform context menu during the hold', () => {
    const { container } = render(<AssemblyViewport />)
    const el = container.firstChild as Element

    touch(el, 'pointerdown', { clientX: 32, clientY: 32 })
    hold()
    expect(fireEvent.contextMenu(el)).toBe(false)
    touch(el, 'pointerup', { clientX: 32, clientY: 32 })

    expect(useAssemblyStore.getState().contextMenu).not.toBeNull()
  })

  it('opens nothing for a hold on the HUD controls', () => {
    const { container } = render(<AssemblyViewport />)
    const hud = container.querySelector('.viewport-hud')
    expect(hud).not.toBeNull()

    touch(hud!, 'pointerdown', { clientX: 32, clientY: 32 })
    hold()
    touch(hud!, 'pointerup', { clientX: 32, clientY: 32 })

    expect(useAssemblyStore.getState().contextMenu).toBeNull()
    expect(useAssemblyStore.getState().subject).toBeNull()
  })
})
