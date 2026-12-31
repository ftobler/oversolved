// While a mate's editor is open, the viewport must keep BOTH references visible
// in every mode: their full B-rep entities in the selected colour and an orb at
// each solved anchor. Aiming must not hide them (the old highlight gate did), and
// a re-aim of the armed slot must move them in the same store update that writes
// the document. Display only: no raycast, no pick ids.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, fireEvent, act } from '@testing-library/react'
import { FACE_LAYER_NAME } from '@/picking'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'

const KEY_A = 'p1|0|face|0'
const KEY_B = 'p2|0|face|0'
const KEY_C = 'p1|0|face|1'
const REF_A = { part: 'p1', anchor: 'a1' }
const REF_B = { part: 'p2', anchor: 'b1' }
const REF_C = { part: 'p1', anchor: 'a3' }

const { pipeline, fakeGl } = vi.hoisted(() => {
  const canvas = {
    width: 64,
    height: 64,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 64, bottom: 64, width: 64, height: 64, toJSON() { return {} } }),
  }
  return {
    pipeline: {
      resolveAllSync: vi.fn(() => [] as unknown[]),
      isDirty: vi.fn(() => false),
      isDisposed: () => false,
    },
    fakeGl: { domElement: canvas },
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
  default: function IdPickingDriverStub({ onReady }: { onReady?: (p: unknown) => void }) {
    useEffect(() => { onReady?.(pipeline) }, [onReady])
    return null
  },
}))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({
  default: ({ gizmos }: { gizmos: { key: string; aimed: boolean; slot?: string }[] }) => (
    <div
      data-testid="anchor-orbs"
      data-keys={gizmos.map(g => g.key).join(',')}
      data-aimed={gizmos.map(g => String(g.aimed)).join(',')}
      data-slots={gizmos.map(g => g.slot ?? '').join(',')}
    />
  ),
}))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({
  default: ({ hovered, selection, mateHighlighted, mateRefsA, mateRefsB }: {
    hovered: string | null
    selection: ReadonlySet<string>
    mateHighlighted?: ReadonlySet<string>
    mateRefsA?: ReadonlySet<string>
    mateRefsB?: ReadonlySet<string>
  }) => (
    <div
      data-testid="brep-highlight"
      data-hovered={hovered ?? ''}
      data-selected={[...selection].join(',')}
      data-mate-highlighted={[...(mateHighlighted ?? [])].join(',')}
      data-mate-refs-a={[...(mateRefsA ?? [])].join(',')}
      data-mate-refs-b={[...(mateRefsB ?? [])].join(',')}
    />
  ),
}))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

import AssemblyViewport from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA, setAssemblyCallbacks } from '@/stores/assemblyStore'
import { appendMate, findMate, mateFeatures } from '@/utils/assemblyMutations'
import type { AssemblyDoc } from '@/types/cad'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('')

const ENTITY_MATE_REFS = {
  [KEY_A]: [REF_A],
  [KEY_B]: [REF_B],
  [KEY_C]: [REF_C],
}

const ANCHORS = {
  p1: {
    a1: { kind: 'plane' as const, point: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number] },
    a3: { kind: 'plane' as const, point: [3, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number] },
  },
  p2: {
    b1: { kind: 'plane' as const, point: [1, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number] },
  },
}

function pairDoc(): AssemblyDoc {
  return appendMate({ kind: 'assembly', features: [] }, 'spherical', 'm1', {
    ref_a: REF_A,
    ref_b: REF_B,
  })
}

/** Stands in for the AssemblyEditor: applies the mutation and re-syncs the store. */
function mutateDoc(_label: string, mutation: AssemblyMutationWire): boolean {
  const store = useAssemblyStore.getState()
  const doc = applyAssemblyWire(store.doc!, mutation)
  store.setSnapshot({ ...store, doc, mates: mateFeatures(doc) })
  return true
}

function load(doc: AssemblyDoc): void {
  const store = useAssemblyStore.getState()
  store.setSnapshot({
    ...store,
    doc,
    mates: mateFeatures(doc),
    entityMateRefs: ENTITY_MATE_REFS,
    localAnchors: ANCHORS,
    anchorDescriptors: {},
  })
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  pipeline.resolveAllSync.mockReset()
  pipeline.resolveAllSync.mockImplementation(() => [])
  pipeline.isDirty.mockReset()
  pipeline.isDirty.mockImplementation(() => false)

  const store = useAssemblyStore.getState()
  store.setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  store.setActiveMateField(null)
  store.clearHover()
  store.setHoveredEntity(null)
  store.clearSelection()
  store.selectMate(null)
  load(pairDoc())
  // The editor's real open path: select the mate, open it, arm ref_a.
  useAssemblyStore.getState().selectMate('m1')
  useAssemblyStore.getState().openMateEditor('m1')
  useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' })
  setAssemblyCallbacks({ mutateDoc, mutateDocSession: mutateDoc, requestSolve: () => {} })
})

function move(container: HTMLElement) {
  const root = container.firstElementChild as HTMLElement
  act(() => { fireEvent.pointerMove(root, { clientX: 32, clientY: 32, buttons: 0 }) })
}

function hits(hitList: { layer: string; entityKey: string }[]) {
  pipeline.resolveAllSync.mockImplementation(() => hitList)
}

function highlight(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[data-testid="brep-highlight"]')
}

function orbs(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[data-testid="anchor-orbs"]')
}

function orbKeys(container: HTMLElement): string {
  return orbs(container)?.dataset.keys ?? ''
}

describe('AssemblyViewport persistent mate references', () => {
  it('draws both refs with a chip armed and nothing hovered', () => {
    const { container } = render(<AssemblyViewport />)
    expect(orbKeys(container)).toBe('p1|a1,p2|b1')
    expect(orbs(container)?.dataset.slots).toBe('a,b')
    expect(highlight(container)?.dataset.mateRefsA).toBe(KEY_A)
    expect(highlight(container)?.dataset.mateRefsB).toBe(KEY_B)
    // The committed refs wear the editor colours only; the hover-colour mate
    // set is suppressed while the editor is open.
    expect(highlight(container)?.dataset.mateHighlighted).toBe('')
  })

  it('keeps both refs when the other slot is armed', () => {
    const { container } = render(<AssemblyViewport />)
    act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' }) })
    expect(orbKeys(container)).toBe('p1|a1,p2|b1')
    expect(highlight(container)?.dataset.mateRefsA).toBe(KEY_A)
    expect(highlight(container)?.dataset.mateRefsB).toBe(KEY_B)
  })

  it('keeps both refs with no chip armed, editor still open', () => {
    const { container } = render(<AssemblyViewport />)
    act(() => { useAssemblyStore.getState().setActiveMateField(null) })
    expect(orbKeys(container)).toBe('p1|a1,p2|b1')
    expect(highlight(container)?.dataset.mateRefsA).toBe(KEY_A)
    expect(highlight(container)?.dataset.mateRefsB).toBe(KEY_B)
  })

  it('closes the layer with the editor', () => {
    const { container } = render(<AssemblyViewport />)
    expect(orbKeys(container)).not.toBe('')
    act(() => { useAssemblyStore.getState().closeEditor() })
    expect(orbKeys(container)).toBe('')
    expect(highlight(container)?.dataset.mateRefsA).toBe('')
    expect(highlight(container)?.dataset.mateRefsB).toBe('')
  })

  it('restores the tree-selected hover colour when the editor closes', () => {
    const { container } = render(<AssemblyViewport />)
    // The selected mate is the edited mate: the hover-colour copy is suppressed.
    expect(highlight(container)?.dataset.mateHighlighted).toBe('')

    act(() => { useAssemblyStore.getState().closeEditor() })

    expect(highlight(container)?.dataset.mateRefsA).toBe('')
    expect(highlight(container)?.dataset.mateRefsB).toBe('')
    expect(highlight(container)?.dataset.mateHighlighted).toBe(`${KEY_A},${KEY_B}`)
  })

  it('keeps the hover colour for a different selected mate while another is edited', () => {
    const { container } = render(<AssemblyViewport />)
    act(() => {
      const store = useAssemblyStore.getState()
      const doc = appendMate(store.doc!, 'spherical', 'm2', { ref_a: REF_A, ref_b: REF_B })
      store.setSnapshot({ ...store, doc, mates: mateFeatures(doc) })
      // Selecting another row leaves m1's editor open, so the two layers must
      // coexist: m1 in the editor colours, m2 in the tree's hover colour.
      store.selectMate('m2')
    })

    expect(highlight(container)?.dataset.mateRefsA).toBe(KEY_A)
    expect(highlight(container)?.dataset.mateRefsB).toBe(KEY_B)
    expect(highlight(container)?.dataset.mateHighlighted).toBe(`${KEY_A},${KEY_B}`)
  })

  it('moves the re-aimed slot orb in the same store update', () => {
    const { container } = render(<AssemblyViewport />)
    expect(orbKeys(container)).toBe('p1|a1,p2|b1')

    act(() => { useAssemblyStore.getState().pickFromHitsOrCycle([{ entityKey: KEY_C }]) })

    const doc = useAssemblyStore.getState().doc
    if (!doc) throw new Error('the store lost its document')
    expect(findMate(doc, 'm1')?.ref_a).toEqual(REF_C)
    expect(orbKeys(container)).toBe('p1|a3,p2|b1')
    expect(orbs(container)?.dataset.slots).toBe('a,b')
    expect(highlight(container)?.dataset.mateRefsA).toBe(KEY_C)
    expect(highlight(container)?.dataset.mateRefsB).toBe(KEY_B)
  })

  it('draws a stale ref neither as an orb nor as an entity highlight', () => {
    const { container } = render(<AssemblyViewport />)
    act(() => {
      mutateDoc('Pick mate reference', {
        type: 'set_mate_ref', id: 'm1', field: 'ref_b', ref: { part: 'p2', anchor: 'gone' },
      })
    })
    expect(orbKeys(container)).toBe('p1|a1')
    expect(highlight(container)?.dataset.mateRefsA).toBe(KEY_A)
    expect(highlight(container)?.dataset.mateRefsB).toBe('')
  })

  it('dedupes an orb the cursor also resolves and keeps its committed dot', () => {
    hits([{ layer: FACE_LAYER_NAME, entityKey: KEY_A }])
    const { container } = render(<AssemblyViewport />)
    move(container)

    expect(useAssemblyStore.getState().hoveredEntity).toBe(KEY_A)
    expect(orbKeys(container)).toBe('p1|a1,p2|b1')
    expect(orbs(container)?.dataset.aimed).toBe('true,true')
    expect(orbs(container)?.dataset.slots).toBe('a,b')
  })

  it('tags a hover candidate with the armed slot B so its dot shows the B colour', () => {
    hits([{ layer: FACE_LAYER_NAME, entityKey: KEY_C }])
    act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' }) })
    const { container } = render(<AssemblyViewport />)
    move(container)
    expect(orbKeys(container)).toBe('p1|a1,p2|b1,p1|a3')
    expect(orbs(container)?.dataset.slots).toBe('a,b,b')
  })

  it('drops the hover candidate and returns to the committed orbs on disarm', () => {
    // KEY_C names an anchor neither committed slot holds, so its orb can only
    // come from the armed hover. Disarming must drop it, not leave it behind.
    hits([{ layer: FACE_LAYER_NAME, entityKey: KEY_C }])
    const { container } = render(<AssemblyViewport />)
    move(container)
    expect(orbKeys(container)).toBe('p1|a1,p2|b1,p1|a3')

    act(() => { useAssemblyStore.getState().setActiveMateField(null) })

    expect(useAssemblyStore.getState().activeMateField).toBeNull()
    expect(orbKeys(container)).toBe('p1|a1,p2|b1')
    expect(orbs(container)?.dataset.aimed).toBe('true,true')
  })
})
