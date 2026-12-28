// The assembly's answer to a move of the workspace revision, with the workspace
// read and the solve both answered by the test: what a comparison does while a
// solve runs, during a drag, and when the workspace moves again under it. The
// whole route over real IndexedDB is AssemblyEditor.tabReturn.test.tsx.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { AssemblyDoc } from '@/types/cad'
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
import { useAssemblyWorkspaceFollow } from '@/hooks/useAssemblyWorkspaceFollow'
import { useAssemblyStore, setAssemblyCallbacks, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { partBundleKey } from '@/workspace/contentHash'
import type { WorkspaceSession } from '@/workspace/session'
import { bumpWorkspaceStoreRevision } from '@/workspace/storeEvents'

const doc: AssemblyDoc = {
  kind: 'assembly',
  features: ['p1', 'p2'].map((handle, i) => ({
    id: `f${i}`, kind: 'part_instance' as const,
    instance: { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } },
  })),
}

let content = 'a'
let listEntries: ReturnType<typeof vi.fn>
let refreshPartList: ReturnType<typeof vi.fn<(isCancelled: () => boolean) => void>>
let pending: (() => void)[] = []

const rows = () => ['p1', 'p2'].map(handle => ({
  id: `doc-${handle}`, kind: 'document', docKind: 'part', name: handle,
  contentHash: handle === 'p2' ? content : 'same',
}))
const store = () => useAssemblyStore.getState()
const solveCount = () => h.solveAssemblyViaWorker.mock.calls.length
const solvedContent = (call: number) => h.solveAssemblyViaWorker.mock.calls[call][2]['doc-p2']
const isLive = (call: number) => h.solveAssemblyViaWorker.mock.calls[call][4]
const answer = (index: number) => act(async () => { pending[index]() })
const changeElsewhere = (next: string) => act(async () => {
  content = next
  bumpWorkspaceStoreRevision('foreign')
})

function mount() {
  const view = renderHook(() => {
    const solve = useAssemblySolve('asm-1', doc)
    useAssemblyWorkspaceFollow(refreshPartList, solve.referencesChanged)
    return solve
  })
  setAssemblyCallbacks({
    mutateDoc: () => true,
    mutateDocSession: () => true,
    requestSolve: view.result.current.requestSolve,
  })
  return view
}

async function mountSolved() {
  const view = mount()
  await act(async () => { view.result.current.requestSolve() })
  await answer(0)
  return view
}

beforeEach(() => {
  content = 'a'
  pending = []
  refreshPartList = vi.fn()
  listEntries = vi.fn(async () => rows())
  h.solveAssemblyViaWorker.mockReset()
  h.solveAssemblyViaWorker.mockImplementation(() => new Promise(resolve => {
    pending.push(() => resolve({
      id: 1, kind: 'solveAssembly', ok: true,
      payload: {
        transforms: { p1: { ...IDENTITY_TRANSFORM }, p2: { ...IDENTITY_TRANSFORM } },
        bodies: { p1: [], p2: [] },
      },
    }))
  }))
  useWorkspaceSessionStore.setState({
    session: {
      workspace: 'ws',
      listEntries,
      readEntry: vi.fn(async (id: string) => ({ id, kind: 'document', name: id, text: 'kind: part\nfeatures: []\n' })),
    } as unknown as WorkspaceSession,
  })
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
  useWorkspaceSessionStore.setState({ session: null })
})

describe('useAssemblyWorkspaceFollow', () => {
  it('leaves the first solve to the page: a move before it asks for none', async () => {
    mount()
    await changeElsewhere('b')
    expect(solveCount()).toBe(0)
    expect(refreshPartList).toHaveBeenCalledTimes(1)
  })

  it('solves the new content over a solve that is still running on the old one', async () => {
    const { result } = mount()
    await act(async () => { result.current.requestSolve() })
    await changeElsewhere('b')
    expect(solveCount()).toBe(1)

    await answer(0)
    expect(solveCount()).toBe(2)
    expect(solvedContent(1)).toBe(partBundleKey('b', []))
    await answer(1)
    expect(solveCount()).toBe(2)
  })

  it('asks for nothing when a running solve already read the change', async () => {
    const { result } = mount()
    await act(async () => { result.current.requestSolve() })
    await act(async () => { bumpWorkspaceStoreRevision('foreign') })
    await answer(0)
    expect(solveCount()).toBe(1)
  })

  it('keeps a drag on the parts it started with and solves once it ends', async () => {
    await mountSolved()
    await act(async () => { expect(store().beginPartDrag('p1', [0, 0, 0])).toBe(true) })
    await act(async () => { store().setDragTarget([5, 0, 0]) })
    await changeElsewhere('b')
    for (let i = 1; i < solveCount(); i++) await answer(i)
    await act(async () => { store().setDragTarget([6, 0, 0]) })
    await answer(solveCount() - 1)

    const ticks = solveCount()
    for (let i = 1; i < ticks; i++) {
      expect(isLive(i)).toBe(true)
      expect(solvedContent(i)).toBe(partBundleKey('a', []))
    }

    await act(async () => { store().cancelPartManipulation() })
    expect(solveCount()).toBe(ticks + 1)
    expect(isLive(ticks)).toBe(false)
    expect(solvedContent(ticks)).toBe(partBundleKey('b', []))
  })

  it('asks once for two moves in a row, by the newer content', async () => {
    await mountSolved()
    const lists: (() => void)[] = []
    listEntries.mockImplementation(() => {
      const read = rows()
      return new Promise(resolve => { lists.push(() => resolve(read)) })
    })
    await changeElsewhere('b')
    await changeElsewhere('a')
    expect(lists).toHaveLength(1)
    await act(async () => { lists[0]() })
    await act(async () => { lists[1]() })
    expect(solveCount()).toBe(1)
  })

  it('does not lose a change when the read after it fails', async () => {
    await mountSolved()
    let release!: () => void
    listEntries.mockImplementationOnce(() => {
      const read = rows()
      return new Promise(resolve => { release = () => resolve(read) })
    })
    listEntries.mockRejectedValueOnce(new Error('blocked'))
    await changeElsewhere('b')
    await changeElsewhere('b')
    await act(async () => { release() })
    expect(solveCount()).toBe(2)
  })

  it('solves for nothing when the workspace cannot be read', async () => {
    await mountSolved()
    listEntries.mockRejectedValueOnce(new Error('blocked'))
    await changeElsewhere('b')
    expect(solveCount()).toBe(1)
  })

  it('solves on the next readable move when the last solve could not read', async () => {
    listEntries.mockRejectedValueOnce(new Error('blocked'))
    await mountSolved()
    await changeElsewhere('a')
    expect(solveCount()).toBe(2)
  })

  // A worker that died showed nothing for the content it was asked to build, so
  // the content on screen is unknown again. The store has to move for a retry: a
  // part that crashes the worker every time must not be solved in a loop.
  const lost: [string, () => Promise<unknown>][] = [
    ['a crashed anchor solver', () => Promise.reject(new Error('anchor solver worker crashed'))],
    ['the backoff after a crash', () => Promise.reject(new Error('anchor solver worker crashed (backoff)'))],
    ['a timeout', () => Promise.reject(new Error('anchor solver timed out'))],
    ['a part whose build crashed its worker', async () => ({
      id: 1, kind: 'solveAssembly', ok: true,
      payload: {
        transforms: {}, bodies: {},
        status: {
          verdict: 'satisfied', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {},
          parts: { p2: { failed: true, error: 'solver worker crashed' } },
        },
      },
    })],
  ]
  it.each(lost)('solves again after %s, once per store move', async (_what, lose) => {
    await mountSolved()
    h.solveAssemblyViaWorker.mockImplementation(lose)
    await changeElsewhere('b')
    expect(solveCount()).toBe(2)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(solveCount()).toBe(2)

    await act(async () => { bumpWorkspaceStoreRevision() })
    expect(solveCount()).toBe(3)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(solveCount()).toBe(3)
  })

  it('does not bring back a solve the user cancelled', async () => {
    await mountSolved()
    h.solveAssemblyViaWorker.mockRejectedValue(new Error('assembly solve cancelled'))
    await changeElsewhere('b')
    expect(solveCount()).toBe(2)
    await act(async () => { bumpWorkspaceStoreRevision() })
    expect(solveCount()).toBe(2)
  })

  it('drops a comparison the editor was closed over', async () => {
    const { unmount } = await mountSolved()
    const asked = vi.fn()
    setAssemblyCallbacks({ mutateDoc: () => true, mutateDocSession: () => true, requestSolve: asked })
    let release!: () => void
    listEntries.mockImplementationOnce(() => {
      const read = rows().map(row => ({ ...row, contentHash: 'b' }))
      return new Promise(resolve => { release = () => resolve(read) })
    })
    await changeElsewhere('b')
    unmount()
    await act(async () => { release() })
    expect(asked).not.toHaveBeenCalled()
    expect(refreshPartList.mock.calls[0][0]()).toBe(true)
  })
})
