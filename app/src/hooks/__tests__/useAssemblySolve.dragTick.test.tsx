// A drag solve that takes longer than the gap between two pointer moves must
// still reach the screen. Each move used to void the solve in flight, so on a
// slow assembly nothing moved until the pointer paused.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { AssemblyDoc, PartInstance } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

const h = vi.hoisted(() => ({ solveAssemblyViaWorker: vi.fn() }))

vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: h.solveAssemblyViaWorker,
  cancelAssemblySolver: vi.fn(),
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
}))
vi.mock('@/kernel/worker/solverClient', () => ({ buildBundleViaWorker: vi.fn() }))

import { useAssemblySolve } from '@/hooks/useAssemblySolve'
import { useAssemblyStore, setAssemblyCallbacks, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'

function instance(handle: string): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } }
}

const doc: AssemblyDoc = {
  kind: 'assembly',
  features: ['p1', 'p2'].map((handle, i) => ({
    id: `f${i}`, kind: 'part_instance' as const, instance: instance(handle),
  })),
}

// p1 is dragged, p2 follows it to the same x.
function response(tx: number) {
  return {
    id: 1,
    kind: 'solveAssembly' as const,
    ok: true as const,
    payload: {
      transforms: { p1: { ...IDENTITY_TRANSFORM, tx }, p2: { ...IDENTITY_TRANSFORM, tx } },
      bodies: { p1: [], p2: [] },
    },
  }
}

// One entry per solve started, answered by the test when it wants to.
let pending: ((tx: number) => void)[] = []

const store = () => useAssemblyStore.getState()
const followerX = () => store().transforms.p2.tx
const answer = (index: number, tx: number) => act(async () => { pending[index](tx) })
const move = (x: number) => act(async () => { store().setDragTarget([x, 0, 0]) })
const grab = () => act(async () => { expect(store().beginPartDrag('p1', [0, 0, 0])).toBe(true) })

function mount() {
  const { result } = renderHook(() => useAssemblySolve('asm-1', doc))
  setAssemblyCallbacks({
    mutateDoc: () => true,
    mutateDocSession: () => true,
    requestSolve: result.current.requestSolve,
  })
  return result
}

describe('useAssemblySolve drag ticks', () => {
  beforeEach(() => {
    pending = []
    h.solveAssemblyViaWorker.mockReset()
    h.solveAssemblyViaWorker.mockImplementation(() => new Promise(resolve => {
      pending.push(tx => resolve(response(tx)))
    }))
    store().setSnapshot({
      ...DEFAULT_ASSEMBLY_EDITOR_DATA,
      doc,
      transforms: { p1: { ...IDENTITY_TRANSFORM }, p2: { ...IDENTITY_TRANSFORM } },
    })
    useAssemblyStore.setState({ manipulation: null, gizmoDrag: null, settlingOffsets: {}, solveStatus: null })
  })
  afterEach(() => {
    setAssemblyCallbacks(null)
    useAssemblyStore.setState({ manipulation: null })
  })

  it('shows a body grab tick although the pointer moved on, then solves the newest target', async () => {
    mount()
    await grab()
    await move(5)
    await move(6)
    await move(7)
    expect(pending).toHaveLength(1)

    await answer(0, 5)
    expect(followerX()).toBe(5)
    expect(store().manipulation?.current.tx).toBe(5)

    // The moves in between collapse into one trailing tick.
    expect(pending).toHaveLength(2)
    expect(h.solveAssemblyViaWorker.mock.calls[1][6]).toMatchObject({ target: [7, 0, 0] })
    await answer(1, 7)
    expect(followerX()).toBe(7)
    expect(pending).toHaveLength(2)
  })

  it('shows a triad tick although the pointer moved on', async () => {
    mount()
    await act(async () => { expect(store().beginPartManipulation('p1')).toBe(true) })
    await act(async () => { store().dragPartTranslate([5, 0, 0]) })
    await act(async () => { store().dragPartTranslate([6, 0, 0]) })
    await answer(0, 5)
    expect(followerX()).toBe(5)
  })

  it('drops a tick whose drag was cancelled', async () => {
    mount()
    await grab()
    await move(5)
    await act(async () => { store().cancelPartManipulation() })
    await answer(0, 5)
    expect(followerX()).toBe(0)
    expect(store().manipulation).toBeNull()
  })

  it('drops a tick whose drag was let go before anything moved', async () => {
    mount()
    await grab()
    await move(5)
    await act(async () => { store().endPartManipulation() })
    await answer(0, 5)
    expect(followerX()).toBe(0)
  })

  it('still runs the full solve that a drag let go at once had voided', async () => {
    const result = mount()
    await act(async () => { result.current.requestSolve() })
    await grab()
    await move(5)
    await answer(0, 9)
    await act(async () => { store().endPartManipulation() })
    await answer(1, 5)
    expect(pending).toHaveLength(3)
    expect(h.solveAssemblyViaWorker.mock.calls[2][4]).toBe(false)
    await answer(2, 9)
    expect(followerX()).toBe(9)
  })

  it('runs a voided full solve after a drag that left the part where it was', async () => {
    const result = mount()
    await act(async () => { result.current.requestSolve() })
    await grab()
    await move(5)
    await answer(0, 9)
    await answer(1, 0)
    await act(async () => { store().endPartManipulation() })
    expect(pending).toHaveLength(3)
    expect(h.solveAssemblyViaWorker.mock.calls[2][4]).toBe(false)
    // A click while it runs must not start it over.
    await grab()
    await act(async () => { store().endPartManipulation() })
    await answer(2, 9)
    expect(followerX()).toBe(9)
    expect(pending).toHaveLength(3)
  })

  it('asks for nothing after a click on a part that is at rest', async () => {
    const result = mount()
    await act(async () => { result.current.requestSolve() })
    await answer(0, 0)
    await grab()
    await act(async () => { store().endPartManipulation() })
    expect(pending).toHaveLength(1)
  })

  it('lets a full solve finish under a click that drags nothing', async () => {
    const result = mount()
    await act(async () => { result.current.requestSolve() })
    await grab()
    await act(async () => { store().endPartManipulation() })
    await answer(0, 9)
    expect(followerX()).toBe(9)
    expect(pending).toHaveLength(1)
  })

  it('hands over standing poses only once a tick of its own has landed', async () => {
    // As after an undo: the scene still shows p2 where the document no longer has it.
    useAssemblyStore.setState({ transforms: { p1: { ...IDENTITY_TRANSFORM }, p2: { ...IDENTITY_TRANSFORM, tx: 77 } } })
    mount()
    await grab()
    await move(5)
    await move(6)
    await answer(0, 5)
    const drags = h.solveAssemblyViaWorker.mock.calls.map(call => call[6])
    expect(drags[0].current).toEqual({})
    expect(drags[1].current.p1.tx).toBe(5)
    expect(drags[1].current.p2.tx).toBe(5)
  })

  it('drops a tick of an earlier drag when the next one is already running', async () => {
    mount()
    await grab()
    await move(5)
    await act(async () => { store().endPartManipulation() })
    await grab()
    await move(2)
    await answer(0, 5)
    expect(followerX()).toBe(0)
    expect(store().manipulation?.tickLanded).toBeUndefined()
    await answer(1, 2)
    expect(followerX()).toBe(2)
  })

  it('drops a full solve that a drag started over', async () => {
    const result = mount()
    await act(async () => { result.current.requestSolve() })
    await grab()
    await move(5)
    await answer(0, 9)
    expect(followerX()).toBe(0)
    await answer(1, 5)
    expect(followerX()).toBe(5)
  })
})
