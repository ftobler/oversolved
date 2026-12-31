// Bug/feature: a stationary right release in the assembly viewport opens the
// clicked part's menu, the same items the tree's tridot shows. A right drag is
// the camera orbit and must open nothing. The decision itself is unit-tested in
// utils/assemblyRightClick; this proves the wrapper wires it to the store.
//
// The scene furniture is mocked away, as in the neighbouring viewport tests.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, fireEvent, act, screen } from '@testing-library/react'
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
  Canvas: ({ children, onCreated, onPointerMissed }: {
    children: unknown
    onCreated?: (s: unknown) => void
    onPointerMissed?: () => void
  }) => {
    useEffect(() => { onCreated?.({ gl: fakeGl, scene: { traverse: () => {} } }) }, [onCreated])
    return (
      <>
        {/* The empty-canvas click: R3F calls onPointerMissed for it. */}
        <button data-testid="canvas-miss" onClick={() => onPointerMissed?.()} />
        {children as React.ReactNode}
      </>
    )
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
import { readRowSelection } from '@/utils/assemblySelection'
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

// A stationary left click on empty canvas: the press and release the click
// tracker judges, then the missed-click hook R3F calls for it.
function leftClick(el: Element) {
  act(() => { fireEvent.pointerDown(el, { button: 0, isPrimary: true, pointerId: 1, clientX: 32, clientY: 32 }) })
  act(() => { fireEvent.pointerUp(el, { button: 0, isPrimary: true, pointerId: 1, clientX: 32, clientY: 32 }) })
  act(() => { fireEvent.click(screen.getByTestId('canvas-miss')) })
}

// Seed a document with the given part handles, as a multi-instance assembly.
function seedInstances(handles: readonly string[]) {
  const instances = handles.map(handle => ({
    handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM },
  }))
  useAssemblyStore.getState().setSnapshot({
    ...DEFAULT_ASSEMBLY_EDITOR_DATA,
    doc: {
      kind: 'assembly' as const,
      features: instances.map((instance, index) => ({
        id: `f${index}`,
        kind: 'part_instance' as const,
        instance,
      })),
    },
    instances,
  })
}

function resolvePart(handle: string) {
  pipeline.resolveAllSync.mockImplementation(() => (
    [{ layer: FACE_LAYER_NAME, entityKey: assemblyEntityKey(handle, 0, 'face', 2) }] as unknown[]
  ))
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
    expect(store.subject).toEqual({ kind: 'part', handle: 'p1', from: 'viewport' })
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
    expect(store.subject).toEqual({ kind: 'part', handle: 'p1', from: 'tree' })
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

  // A range survives a right-click on a part inside it, so the menu's Hide/Show
  // writes the batch; a part outside it collapses the range to that part.
  it('keeps the row range and the primary when the clicked part is inside it', () => {
    seedInstances(['p1', 'p2'])
    resolvePart('p2')
    useAssemblyStore.getState().selectPart('p2')
    useAssemblyStore.getState().selectPartRange(['p1', 'p2'], [])
    const { container } = render(<AssemblyViewport />)
    rightClick(container.firstChild as Element)

    const store = useAssemblyStore.getState()
    expect(store.contextMenu?.subject).toEqual({ kind: 'part', handle: 'p2' })
    expect(store.subject).toEqual({ kind: 'part', handle: 'p2', from: 'tree' })
    expect(readRowSelection(store.rowSelection, 'part')).toEqual(new Set(['p1', 'p2']))
  })

  it('collapses the row range to the clicked part when it is outside it', () => {
    seedInstances(['p1', 'p2', 'p3'])
    resolvePart('p3')
    useAssemblyStore.getState().selectPart('p2')
    useAssemblyStore.getState().selectPartRange(['p1', 'p2'], [])
    const { container } = render(<AssemblyViewport />)
    rightClick(container.firstChild as Element)

    const store = useAssemblyStore.getState()
    expect(store.contextMenu?.subject).toEqual({ kind: 'part', handle: 'p3' })
    expect(store.subject).toEqual({ kind: 'part', handle: 'p3', from: 'viewport' })
    expect(readRowSelection(store.rowSelection, 'part')).toEqual(new Set(['p3']))
  })

  // A click on empty canvas is an explicit deselect: both the primary subject and
  // the tree's row selection go, so no row stays highlighted behind it.
  it('an empty-space click clears the subject and the row selection', () => {
    seedInstances(['p1', 'p2'])
    useAssemblyStore.getState().selectPart('p2')
    useAssemblyStore.getState().selectPartRange(['p1', 'p2'], [])
    const { container } = render(<AssemblyViewport />)
    leftClick(container.firstChild as Element)

    const store = useAssemblyStore.getState()
    expect(store.subject).toBeNull()
    expect(store.rowSelection).toBeNull()
  })
})
