// @vitest-environment jsdom
/**
 * The exit hold has to end when nothing will ever resolve it.
 *
 * Two reachable paths clear the pick boundary and request no solve: a dead
 * undo/redo move that still committed the open edit session, and a refused
 * mutation after the add path closed the editor (`closeOpenEditorForAdd`).
 * Both must release the held pair to a full world on the same part objects;
 * a real pending exit solve must keep holding until it applies.
 *
 * Mounts the real `usePartDoc` (and therefore the real `useSolver`) over the
 * real session and mocked worker, so the world transition is the product's,
 * not a stub's.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'

const { mockSolveViaWorker } = vi.hoisted(() => ({ mockSolveViaWorker: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))
vi.mock('@/hooks/useDocumentState', async () => {
  const { documentStateMock } = await import('./usePartDoc.undoHarness')
  return documentStateMock()
})

import { usePartDoc } from '@/hooks/usePartDoc'
import { useEditorState } from '@/hooks/useEditorState'
import { DEFAULT_PART_EDITOR_DATA, usePartEditorStore } from '@/stores/partEditorStore'
import type { PartDoc, PartResult, Mutation } from '@/types/cad'
import { docRef, renameTo, resetHarness } from './usePartDoc.undoHarness'

function part(id: string, rev: string): PartResult {
  return { id, created_by: 'extrude-1', modified_by: [], mesh_rev: rev } as unknown as PartResult
}

function editableDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      { id: 'sk1', kind: 'sketch' },
      { id: 'extrude-1', kind: 'extrude', label: 'first' },
    ],
  } as unknown as PartDoc
}

/** The edit-time pair: the stack up to the edited feature, plus the pick layer. */
const TRUNCATED = { body_ex1: part('body_ex1', 'n:1') }
const PICK = { body_ex1: part('body_ex1', 'n:0') }
const EDIT_REPLY = { solve_ms: 0, result: {}, bodies: TRUNCATED, pick_bodies: PICK, _build_state: null }

function setup() {
  const { result } = renderHookStrict(() => usePartDoc('u', { solveOnLoad: false }))
  return result
}

/** Park the editor store where enterEditFeature leaves it and let its solve
 *  land, so the world holds the editing pair. Returns the published record so a
 *  release can be checked for keeping the very same parts. */
async function holdAnEditWorld(
  result: ReturnType<typeof setup>,
): Promise<Record<string, PartResult>> {
  act(() => {
    useEditorState.setState({
      editingFeatureId: 'extrude-1',
      rollbackPosition: 2,
      pickBoundary: 1,
    })
  })
  await act(async () => { await result.current.requestSolve() })
  expect(usePartEditorStore.getState().worldStatus).toBe('editing')
  expect(usePartEditorStore.getState().parts.body_ex1).toBe(TRUNCATED.body_ex1)
  return usePartEditorStore.getState().parts
}

/** The add path closing an editor: commit the session, then reset the editor
 *  FSM with no re-solve (the add's own funnel owns it). */
function closeEditorWithoutSolve(result: ReturnType<typeof setup>): void {
  act(() => {
    result.current.commitEditSession()
    useEditorState.getState().setEditingFeatureId(null)
    useEditorState.getState().setPickBoundary(null)
    useEditorState.getState().setRollbackPosition(docRef.current.rollback ?? null)
  })
  expect(usePartEditorStore.getState().worldStatus).toBe('settling')
}

describe('usePartDoc exit hold release', () => {
  beforeEach(() => {
    resetHarness()
    docRef.current = editableDoc()
    usePartEditorStore.setState(DEFAULT_PART_EDITOR_DATA)
    useEditorState.setState({ editingFeatureId: null, rollbackPosition: null, pickBoundary: null })
    mockSolveViaWorker.mockReset()
    mockSolveViaWorker.mockResolvedValue({ ...EDIT_REPLY })
  })

  it('a dead redo that commits the open session releases the hold', async () => {
    const result = setup()
    act(() => { result.current.handleMutation(renameTo('a')) })
    await act(async () => { await result.current.session.idle() })
    act(() => { result.current.handleUndo() })
    await act(async () => { await result.current.session.idle() })
    expect(result.current.redoStack).toHaveLength(1)

    await holdAnEditWorld(result)
    act(() => { result.current.startEditSession(true) })
    act(() => { result.current.handleMutation(renameTo('in-edit')) })
    await act(async () => { await result.current.session.idle() })
    expect(usePartEditorStore.getState().worldStatus).toBe('editing')
    // The in-session solve re-stated the pair; hold the record the release must
    // keep, taken after that last apply.
    const worldBeforeRedo = usePartEditorStore.getState().parts

    mockSolveViaWorker.mockClear()
    act(() => { result.current.handleRedo() })

    // The commit cleared the redo branch, so the move is dead: no solve follows.
    expect(result.current.redoStack).toHaveLength(0)
    expect(mockSolveViaWorker).not.toHaveBeenCalled()
    expect(useEditorState.getState().pickBoundary).toBeNull()
    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(usePartEditorStore.getState().parts).toBe(worldBeforeRedo)
  })

  it('a failed mutation after the add path closed the editor releases the hold', async () => {
    const result = setup()
    const heldParts = await holdAnEditWorld(result)
    act(() => { result.current.startEditSession(true) })
    closeEditorWithoutSolve(result)

    // A freeze naming no projection in the sketch is an applier refusal: the
    // funnel returns before any solve is requested.
    mockSolveViaWorker.mockClear()
    const outcomes: Array<ReturnType<typeof result.current.handleMutation>> = []
    act(() => {
      outcomes.push(result.current.handleMutation({
        type: 'freeze_projection', featureId: 'sk1', target: 'no-such-pick',
      }))
    })

    expect(outcomes[0]).toMatchObject({ ok: false })
    expect(mockSolveViaWorker).not.toHaveBeenCalled()
    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(usePartEditorStore.getState().parts).toBe(heldParts)
  })

  it('a refused creator (a no-op apply) after the close releases the hold too', async () => {
    const result = setup()
    const heldParts = await holdAnEditWorld(result)
    act(() => { result.current.startEditSession(true) })
    closeEditorWithoutSolve(result)

    // A zero-length line is a creator the applier refuses: an ok result that
    // changed nothing, so it requests no solve either.
    mockSolveViaWorker.mockClear()
    const outcomes: Array<ReturnType<typeof result.current.handleMutation>> = []
    act(() => {
      outcomes.push(result.current.handleMutation({
        type: 'add_entity', featureId: 'sk1', kind: 'line', params: [1, 1, 1, 1],
      } as Mutation))
    })

    expect(outcomes[0]).toMatchObject({ ok: true, noOp: true })
    expect(mockSolveViaWorker).not.toHaveBeenCalled()
    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(usePartEditorStore.getState().parts).toBe(heldParts)
  })

  it('a refused mutation while the exit solve is pending still holds', async () => {
    const result = setup()
    const heldParts = await holdAnEditWorld(result)

    // The real exit: close the editor and request the exit solve, kept pending.
    act(() => {
      useEditorState.getState().setEditingFeatureId(null)
      useEditorState.getState().setPickBoundary(null)
      useEditorState.getState().setRollbackPosition(null)
    })
    let releaseExit!: (value: unknown) => void
    mockSolveViaWorker.mockReturnValueOnce(new Promise(resolve => { releaseExit = resolve }))
    let exitPending: Promise<unknown> | null = null
    act(() => { exitPending = result.current.requestSolve() })
    expect(usePartEditorStore.getState().worldStatus).toBe('settling')

    act(() => {
      result.current.handleMutation({
        type: 'add_entity', featureId: 'sk1', kind: 'line', params: [1, 1, 1, 1],
      } as Mutation)
    })
    // The exit request owns the transition: the refusal must not release it.
    expect(usePartEditorStore.getState().worldStatus).toBe('settling')
    expect(usePartEditorStore.getState().parts).toBe(heldParts)

    const FINAL = { body_ex1: part('body_ex1', 'n:2') }
    await act(async () => {
      releaseExit({ solve_ms: 0, result: {}, bodies: FINAL, _build_state: null })
      await exitPending
    })
    expect(usePartEditorStore.getState().worldStatus).toBe('full')
    expect(usePartEditorStore.getState().parts).toBe(FINAL)
  })
})
