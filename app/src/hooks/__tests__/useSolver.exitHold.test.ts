// @vitest-environment jsdom
/**
 * The exit hold: while a feature edit closes, the viewport must keep drawing the
 * frame it drew a moment ago (the edit-time preview plus the pick layer) until
 * the exit solve applies. Publishing the truncated edit-time parts as the full
 * model is the flash: a bare extrude for a split second, then the fillet on top.
 *
 * These drive the hook alone, so the hold is a world-state rule, not a viewport
 * detail: editing -> settling on the boundary clear, settling -> full only from
 * an applied solve (or from a failure releasing it), and a re-entered edit wins
 * over the stale exit reply.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const { mockSolveViaWorker } = vi.hoisted(() => ({ mockSolveViaWorker: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))
vi.mock('@/stores/solverStore', () => ({
  useSolverStore: { getState: () => ({ setIsSolving: vi.fn(), setOnCancelSolve: vi.fn(), onCancelSolve: null }) },
}))

import { useSolver } from '@/hooks/useSolver'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { PartDoc, PartResult } from '@/types/cad'

function makeDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      { id: 'sk1', kind: 'sketch', entities: [] },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 10 } },
      { id: 'fil1', kind: 'fillet', edges: [], radius: 1 },
    ],
  } as unknown as PartDoc
}

function part(id: string, rev: string): PartResult {
  return { id, created_by: 'ex1', modified_by: [], mesh_rev: rev } as unknown as PartResult
}

function setupHook() {
  const docRef = { current: makeDoc() }
  const { result } = renderHook(() => useSolver(undefined, {}, docRef, vi.fn()))
  return result
}

/** The editor store as enterEditFeature leaves it for ex1 (the second row). */
function enterEdit(): void {
  useEditorState.setState({
    editingFeatureId: 'ex1',
    rollbackPosition: 2,
    pickBoundary: 1,
  })
}

/** The editor store as _exitEditCleanup / cancelEditFeature leave it. */
function leaveEdit(): void {
  useEditorState.setState({
    editingFeatureId: null,
    rollbackPosition: null,
    pickBoundary: null,
  })
}

/** The edit-time solve reply: the stack up to the edited feature plus the pick
 *  layer the ghost preview subtracts. */
const TRUNCATED = { body_ex1: part('body_ex1', 'n:1') }
const PICK = { body_ex1: part('body_ex1', 'n:0') }

async function editTimeSolve(result: ReturnType<typeof setupHook>): Promise<void> {
  enterEdit()
  mockSolveViaWorker.mockResolvedValueOnce({
    solve_ms: 0, result: {}, bodies: TRUNCATED, pick_bodies: PICK, _build_state: null,
  })
  await act(async () => { await result.current.reSolve(makeDoc()) })
  expect(result.current.pickBodies).toBe(PICK)
}

/** Records every world the solver publishes, so a test can prove the truncated
 *  parts never went out labelled `full`. */
function recordPublishedWorlds() {
  const published: Array<{ status: string; parts: Record<string, PartResult> }> = []
  const unsubscribe = usePartEditorStore.subscribe(state => {
    published.push({ status: state.worldStatus, parts: state.parts })
  })
  return {
    published,
    stop: unsubscribe,
    fullWith: (parts: Record<string, PartResult>) =>
      published.some(entry => entry.status === 'full' && entry.parts === parts),
  }
}

describe('useSolver edit exit hold', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
      editingFeatureId: null,
      rollbackPosition: null,
      pickBoundary: null,
    })
  })

  it('holds the editing pair when the pick boundary clears, and never calls it full', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    const worlds = recordPublishedWorlds()
    act(() => { leaveEdit() })

    expect(usePartEditorStore.getState().worldStatus).toBe('settling')
    // The held frame is the same objects the editing world held: no re-upload,
    // no re-registration, and nothing for a click to resolve against anew.
    expect(result.current.bodies).toBe(TRUNCATED)
    expect(result.current.pickBodies).toBe(PICK)
    expect(worlds.fullWith(TRUNCATED)).toBe(false)
    worlds.stop()
  })

  it('the exit reply replaces the hold with its own full world in one step', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    const worlds = recordPublishedWorlds()
    act(() => { leaveEdit() })
    const FINAL = { body_ex1: part('body_ex1', 'n:2'), body_fil1: part('body_fil1', 'n:3') }
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: FINAL, _build_state: null,
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })

    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(result.current.bodies).toBe(FINAL)
    expect(result.current.pickBodies).toEqual({})
    // The only full publication is the applied solve's own parts; the truncated
    // pair never went out as the model.
    expect(worlds.fullWith(TRUNCATED)).toBe(false)
    expect(worlds.fullWith(FINAL)).toBe(true)
    worlds.stop()
  })

  it('a failed exit solve releases the hold on the held parts and reports the error', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    act(() => { leaveEdit() })
    mockSolveViaWorker.mockRejectedValueOnce(new Error('kernel exploded'))
    await act(async () => { await result.current.reSolve(makeDoc()) })

    // An error must never freeze the viewport: the held frame becomes the model
    // so the user can still work on it.
    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(result.current.bodies).toBe(TRUNCATED)
    expect(result.current.solveError).toContain('kernel exploded')
  })

  it('a missing local kernel releases the hold the same way', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    act(() => { leaveEdit() })
    mockSolveViaWorker.mockResolvedValueOnce(null)
    await act(async () => { await result.current.reSolve(makeDoc()) })

    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(result.current.bodies).toBe(TRUNCATED)
    expect(result.current.solveError).toContain('Local solver unavailable')
  })

  it('an unported feature kind releases the hold and names the kind', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    act(() => { leaveEdit() })
    const unported = {
      ...makeDoc(),
      features: [...(makeDoc().features ?? []), { id: 'o1', kind: 'origin' }],
    } as unknown as PartDoc
    await act(async () => { await result.current.reSolve(unported) })

    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(result.current.bodies).toBe(TRUNCATED)
    expect(result.current.solveError).toContain('origin')
    // The gate is before the worker: no doomed request went out.
    expect(mockSolveViaWorker).toHaveBeenCalledTimes(1)
  })

  it('an empty solve window releases the hold to the empty model', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    act(() => { leaveEdit() })
    await act(async () => {
      await result.current.reSolve({ version: 1, kind: 'part', features: [] } as unknown as PartDoc)
    })

    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(result.current.bodies).toEqual({})
  })

  it('a re-entered edit wins over the stale exit reply', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    act(() => { leaveEdit() })
    let releaseExit!: (value: unknown) => void
    mockSolveViaWorker.mockReturnValueOnce(new Promise(resolve => { releaseExit = resolve }))
    let exitPending!: Promise<void>
    act(() => { exitPending = result.current.reSolve(makeDoc()) as Promise<void> })
    expect(usePartEditorStore.getState().worldStatus).toBe('settling')

    // Re-open the edit before the exit reply lands: the new request id owns the
    // slot, so the exit reply is stale and must not take the world.
    enterEdit()
    let releaseEdit!: (value: unknown) => void
    mockSolveViaWorker.mockReturnValueOnce(new Promise(resolve => { releaseEdit = resolve }))
    let editPending!: Promise<void>
    act(() => { editPending = result.current.reSolve(makeDoc()) as Promise<void> })

    const STALE = { body_stale: part('body_stale', 'n:9') }
    await act(async () => {
      releaseExit({ solve_ms: 0, result: {}, bodies: STALE, _build_state: null })
      await exitPending
    })
    expect(result.current.bodies).toBe(TRUNCATED)
    expect(usePartEditorStore.getState().worldStatus).toBe('settling')

    const REENTERED = { body_ex1: part('body_ex1', 'n:4') }
    const REENTERED_PICK = { body_ex1: part('body_ex1', 'n:3') }
    await act(async () => {
      releaseEdit({ solve_ms: 0, result: {}, bodies: REENTERED, pick_bodies: REENTERED_PICK, _build_state: null })
      await editPending
    })
    expect(usePartEditorStore.getState().worldStatus).toBe('editing')
    expect(result.current.bodies).toBe(REENTERED)
    expect(result.current.pickBodies).toBe(REENTERED_PICK)
  })

  it('holds the preview across a cancel until the restore solve applies', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    // A cancel clears the editor state first, then re-solves the restored
    // snapshot: the same falling edge, so the same hold.
    act(() => { leaveEdit() })
    expect(usePartEditorStore.getState().worldStatus).toBe('settling')

    const RESTORED = { body_ex1: part('body_ex1', 'n:5') }
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: RESTORED, _build_state: null,
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })

    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(result.current.bodies).toBe(RESTORED)
  })

  it('publishes the held pick parts so a click still resolves against them', async () => {
    const result = setupHook()
    await editTimeSolve(result)

    act(() => { leaveEdit() })
    const store = usePartEditorStore.getState()
    expect(store.pickParts.body_ex1).toBe(PICK.body_ex1)
    expect(store.parts).toBe(TRUNCATED)
  })
})
