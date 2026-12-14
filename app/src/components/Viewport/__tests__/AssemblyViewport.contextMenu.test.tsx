// Bug/feature: a stationary right release in the assembly viewport opens the
// clicked part's menu, the same items the tree's tridot shows. A right drag is
// the camera orbit and must open nothing. The decision itself is unit-tested in
// utils/assemblyRightClick; this proves the wrapper wires it to the store.
//
// The scene furniture is mocked away, as in the neighbouring viewport tests.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, fireEvent, act } from '@testing-library/react'
import { FACE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME } from '@/picking'

const { pipeline, fakeGl } = vi.hoisted(() => {
  const canvas = {
    width: 64,
    height: 64,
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

  setAssemblyCallbacks({ mutateDoc: noop, mutateDocSession: noop, requestSolve: noop })
})

function rightClick(el: Element, from: [number, number] = [32, 32], to: [number, number] = from) {
  act(() => { fireEvent.pointerDown(el, { button: 2, isPrimary: true, pointerId: 1, clientX: from[0], clientY: from[1] }) })
  if (to[0] !== from[0] || to[1] !== from[1]) {
    act(() => { fireEvent.pointerMove(el, { clientX: to[0], clientY: to[1], buttons: 2, pointerId: 1 }) })
  }
  act(() => { fireEvent.pointerUp(el, { button: 2, isPrimary: true, pointerId: 1, clientX: to[0], clientY: to[1] }) })
}

describe('AssemblyViewport right-click menu', () => {
  it('opens the clicked part menu on a stationary right release and selects it', () => {
    const { container } = render(<AssemblyViewport />)
    rightClick(container.firstChild as Element)

    const store = useAssemblyStore.getState()
    expect(store.contextMenu).toEqual({
      position: [32, 32],
      subject: { kind: 'part', handle: 'p1' },
    })
    expect(store.subject).toEqual({ kind: 'part', handle: 'p1' })
  })

  it('opens nothing for a right drag, which orbits the camera', () => {
    const { container } = render(<AssemblyViewport />)
    rightClick(container.firstChild as Element, [32, 32], [52, 32])
    expect(useAssemblyStore.getState().contextMenu).toBeNull()
    expect(useAssemblyStore.getState().subject).toBeNull()
  })

  it('opens the viewport board on empty space without changing the selection', () => {
    pipeline.resolveAllSync.mockImplementation(() => [])
    useAssemblyStore.getState().selectPart('p1')
    const { container } = render(<AssemblyViewport />)
    rightClick(container.firstChild as Element)
    const store = useAssemblyStore.getState()
    expect(store.contextMenu).toEqual({ position: [32, 32], subject: { kind: 'viewport' } })
    expect(store.subject).toEqual({ kind: 'part', handle: 'p1' })
  })

  it('opens nothing when a gizmo handle is on top', () => {
    pipeline.resolveAllSync.mockImplementation(() => (
      [{ layer: GIZMO_HANDLE_LAYER_NAME, entityKey: 'gizmo:translate:x' }] as unknown[]
    ))
    const { container } = render(<AssemblyViewport />)
    rightClick(container.firstChild as Element)
    expect(useAssemblyStore.getState().contextMenu).toBeNull()
  })

  it('opens nothing while a mate chip is armed', () => {
    useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' })
    const { container } = render(<AssemblyViewport />)
    rightClick(container.firstChild as Element)
    expect(useAssemblyStore.getState().contextMenu).toBeNull()
  })
})
