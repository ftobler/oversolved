import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'

const { mockSolveLocally } = vi.hoisted(() => ({
  mockSolveLocally: vi.fn(),
}))

const { mockUnflattenGeometry } = vi.hoisted(() => ({
  mockUnflattenGeometry: vi.fn().mockReturnValue({}),
}))

vi.mock('@/kernel/worker/solverClient', () => ({ solveViaWorker: mockSolveLocally, cancelSolver: vi.fn() }))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: mockUnflattenGeometry }))

import { pickPartColor, reconcilePartStyle, useSolver } from '@/hooks/useSolver'
import { PART_COLOR_PALETTE } from '@/utils/core/partColors'
import { useSolverStore } from '@/stores/solverStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import type { WorkspaceSession } from '@/workspace/session'
import type { PartDoc, PartResult } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'
import { editorState } from '@/stores/editorState'
import type { PartFeature } from '@/types/cad'

function makeDoc(overrides?: Partial<PartDoc>): PartDoc {
  return { version: 1, kind: 'part', features: [], ...overrides }
}

// A doc with one (ported) feature, so reSolve routes through the local kernel
// instead of the empty-doc early return.
function solvableDoc(overrides?: Partial<PartDoc>): PartDoc {
  return makeDoc({ features: [{ id: 'feat1', kind: 'sketch', entities: [] }], ...overrides })
}

function makePart(id: string, overrides?: Partial<PartResult>): PartResult {
  return { id, created_by: `feature_${id}`, modified_by: [], ...overrides }
}

describe('pickPartColor', () => {
  it('cycles through palette colors', () => {
    const colors = new Set<string>()
    for (let i = 1; i <= PART_COLOR_PALETTE.length; i++) {
      colors.add(pickPartColor(i))
    }
    expect(colors.size).toBe(PART_COLOR_PALETTE.length)
  })

  it('wraps around after palette length', () => {
    expect(pickPartColor(1)).toBe(pickPartColor(PART_COLOR_PALETTE.length + 1))
  })

  it('returns consistent color for same part number', () => {
    expect(pickPartColor(5)).toBe(pickPartColor(5))
  })
})

describe('reconcilePartStyle', () => {
  it('assigns names and colors to new bodies', () => {
    const doc = makeDoc()
    const parts = { a: makePart('a'), b: makePart('b') }
    reconcilePartStyle(doc, parts)
    expect(doc.part_style?.a?.name).toBe('part 1')
    expect(doc.part_style?.a?.color).toBe(PART_COLOR_PALETTE[0])
    expect(doc.part_style?.b?.name).toBe('part 2')
    expect(doc.part_style?.b?.color).toBe(PART_COLOR_PALETTE[1])
  })

  it('preserves existing body names and colors', () => {
    const doc = makeDoc({ part_style: { a: { name: 'custom', color: '#FF0000' } } })
    const parts = { a: makePart('a'), b: makePart('b') }
    reconcilePartStyle(doc, parts)
    expect(doc.part_style?.a?.name).toBe('custom')
    expect(doc.part_style?.a?.color).toBe('#FF0000')
    expect(doc.part_style?.b?.name).toBe('part 1')
  })

  it('does not normalize existing entry colors (solve path is pure)', () => {
    // Normalizing would rewrite an authored color on every solve, invisible to
    // undo. The reconcile only adds entries for bodies it has never seen.
    const doc = makeDoc({ part_style: { a: { name: 'part 1', color: '#abcabc' } } })
    const parts = { a: makePart('a') }
    reconcilePartStyle(doc, parts)
    expect(doc.part_style?.a?.color).toBe('#abcabc')
  })

  it('leaves invalid hex colors as-is', () => {
    const doc = makeDoc({ part_style: { a: { name: 'part 1', color: '#ZZZZZZ' } } })
    const parts = { a: makePart('a') }
    reconcilePartStyle(doc, parts)
    expect(doc.part_style?.a?.color).toBe('#ZZZZZZ')
  })

  it('assigns sequential part numbers skipping existing numbers', () => {
    const doc = makeDoc({ part_style: { a: { name: 'part 1', color: PART_COLOR_PALETTE[0] } } })
    const parts = { a: makePart('a'), b: makePart('b'), c: makePart('c') }
    reconcilePartStyle(doc, parts)
    expect(doc.part_style?.b?.name).toBe('part 2')
    expect(doc.part_style?.c?.name).toBe('part 3')
  })

  it('sets created_by field for new bodies', () => {
    const doc = makeDoc()
    const parts = { a: makePart('a', { created_by: 'extrude1' }) }
    reconcilePartStyle(doc, parts)
    expect(doc.part_style?.a?.created_by).toBe('extrude1')
  })

  it('does not mutate style entries for bodies not in the result', () => {
    const doc = makeDoc({ part_style: { old: { name: 'legacy', color: '#FF0000' } } })
    const parts = { a: makePart('a') }
    reconcilePartStyle(doc, parts)
    expect(doc.part_style?.old?.name).toBe('legacy')
    expect(doc.part_style?.old?.color).toBe('#FF0000')
  })

  it('returns early when bodies is undefined', () => {
    const doc = makeDoc()
    reconcilePartStyle(doc, undefined)
    expect(doc.part_style).toBeUndefined()
  })

  it('returns early when bodies is empty object', () => {
    const doc = makeDoc()
    reconcilePartStyle(doc, {})
    expect(doc.part_style).toBeUndefined()
  })

  it('does not mutate the original doc when called on a clone (in-place mutation guard)', () => {
    const original = makeDoc()
    const clone = structuredClone(original)
    const parts = { a: makePart('a', { created_by: 'feat1' }) }
    reconcilePartStyle(clone, parts)
    // Clone gets the style
    expect(clone.part_style?.a?.name).toBe('part 1')
    // Original must remain untouched
    expect(original.part_style).toBeUndefined()
  })

  it('clone-then-reconcile pattern preserves existing styles', () => {
    const original = makeDoc({ part_style: { x: { name: 'custom', color: '#FF0000' } } })
    const clone = structuredClone(original)
    const parts = { x: makePart('x'), y: makePart('y') }
    reconcilePartStyle(clone, parts)
    // Clone has updated style
    expect(clone.part_style?.x?.name).toBe('custom')
    expect(clone.part_style?.y?.name).toBe('part 1')
    // Original untouched
    expect(original.part_style?.x?.name).toBe('custom')
    expect(original.part_style?.y).toBeUndefined()
  })
})

describe('useSolver', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSolveLocally.mockResolvedValue({
      solve_ms: 0,
      result: {},
      bodies: {} as Record<string, PartResult>,
      _build_state: null,
    })
    mockUnflattenGeometry.mockReturnValue({})
    // Reset the store's owned fields between tests so rollback/pickBoundary
    // from a previous test don't leak into the next.
    editorState.getState().resetEditorState()
    // The real solver store holds the cancel callback; clear it so a pending
    // solve from one test cannot be cancelled by the next.
    useSolverStore.setState({ isSolving: false, onCancelSolve: null })
  })

  function setupHook(opts?: { onFirstSolve?: () => void }) {
    const docRef = { current: makeDoc() }
    const setDoc = vi.fn()
    const { result, unmount } = renderHookStrict(() =>
      useSolver('test-uuid', { onFirstSolve: opts?.onFirstSolve }, docRef, setDoc),
    )
    return { result, unmount, docRef, setDoc }
  }

  describe('reSolve', () => {
    it('calls setDoc exactly once per response (no double clone)', async () => {
      const { result, setDoc } = setupHook()
      mockSolveLocally.mockResolvedValue({
        solve_ms: 0,
        result: {},
        bodies: { a: makePart('a') } as Record<string, PartResult>,
        _build_state: null,
      })
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(setDoc).toHaveBeenCalledTimes(1)
    })

    it('reconciles part_style from bodies in the single setDoc call', async () => {
      const { result, setDoc } = setupHook()
      mockSolveLocally.mockResolvedValue({
        solve_ms: 0,
        result: {},
        bodies: { a: makePart('a') } as Record<string, PartResult>,
        _build_state: null,
      })
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      const docArg = setDoc.mock.calls[0][0]
      expect(docArg.part_style?.a?.name).toBe('part 1')
    })

    it('publishes an applied-solve marker that only an applied solve raises', async () => {
      const { result } = setupHook()
      // The mount publication of an untouched document carries the marker at
      // zero: the viewport must not treat "published the initial facts" as
      // "the part has arrived".
      expect(usePartEditorStore.getState().solveApplied).toBe(0)

      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(usePartEditorStore.getState().solveApplied).toBe(1)

      // An empty document's solve applies too: it is what lets the viewport
      // frame the planes instead of holding forever.
      await act(async () => { await result.current.reSolve(makeDoc()) })
      expect(usePartEditorStore.getState().solveApplied).toBe(2)
    })

    it('resets the applied-solve marker when the document changes', async () => {
      const docRef = { current: makeDoc() }
      const setDoc = vi.fn()
      const { result, rerender } = renderHookStrict(
        ({ uuid }: { uuid: string }) => useSolver(uuid, {}, docRef, setDoc),
        { initialProps: { uuid: 'doc-a' } },
      )
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(usePartEditorStore.getState().solveApplied).toBe(1)

      // An unkeyed document swap reuses the hook: the next document's load fit
      // must not inherit the previous document's "solve applied" fact.
      rerender({ uuid: 'doc-b' })
      expect(usePartEditorStore.getState().solveApplied).toBe(0)
    })

    it('sets solving=true then false on success', async () => {
      const { result } = setupHook()
      expect(result.current.solving).toBe(false)
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(result.current.solving).toBe(false)
      expect(result.current.solveError).toBeNull()
    })

    it('clears result/body state for an empty doc without invoking the solver', async () => {
      const { result } = setupHook()
      await act(async () => { await result.current.reSolve(makeDoc()) })
      expect(mockSolveLocally).not.toHaveBeenCalled()
      expect(result.current.bodies).toEqual({})
      expect(result.current.solveError).toBeNull()
    })

    it('invokes the local kernel for a solvable doc', async () => {
      const { result } = setupHook()
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(mockSolveLocally).toHaveBeenCalledTimes(1)
      expect(result.current.solveError).toBeNull()
    })

    it('maps dragAnchor onto a payload-only drag_anchor and leaves the doc untouched', async () => {
      const { result } = setupHook()
      mockSolveLocally.mockResolvedValue({ solve_ms: 0, result: {}, bodies: {}, _build_state: null })
      const doc = solvableDoc()
      await act(async () => {
        await result.current.reSolve(doc, { dragAnchor: { featureId: 'feat1', entityId: 'l1' } })
      })
      const payload = mockSolveLocally.mock.calls[0][0] as { features: Array<{ id: string; drag_anchor?: string }> }
      expect(payload.features[0].drag_anchor).toBe('l1')
      // The anchor is a transient hint: it never reaches the caller's doc.
      expect((doc.features![0] as { drag_anchor?: string }).drag_anchor).toBeUndefined()
    })

    it('discards a stale local result when a newer solve has started', async () => {
      const { result, setDoc } = setupHook()
      let resolveSlow: (v: unknown) => void
      const slow = new Promise<unknown>(r => { resolveSlow = r })
      // First call: slow (in flight). Second call: resolves immediately.
      mockSolveLocally
        .mockReturnValueOnce(slow)
        .mockResolvedValueOnce({ solve_ms: 0, result: {}, bodies: {}, _build_state: null })
      let p1: Promise<void>, p2: Promise<void>
      act(() => { p1 = result.current.reSolve(solvableDoc()) })
      await act(async () => { p2 = result.current.reSolve(solvableDoc()); await p2 })
      // Now release the first (stale) solve; its result must be dropped.
      await act(async () => { resolveSlow!({ solve_ms: 0, result: {}, bodies: {}, _build_state: null }); await p1 })
      expect(mockSolveLocally).toHaveBeenCalledTimes(2)
      // Only the winning (second) solve applied the doc.
      expect(setDoc).toHaveBeenCalledTimes(1)
    })

    it('sets solveError when the local solver throws', async () => {
      const { result } = setupHook()
      mockSolveLocally.mockRejectedValue(new Error('kernel boom'))
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(result.current.solveError).toBe('Error: kernel boom')
    })

    it('suppresses solveError for a cancelled solve', async () => {
      const { result } = setupHook()
      mockSolveLocally.mockRejectedValue(new Error('solve cancelled'))
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(result.current.solveError).toBeNull()
    })

    it('reports a solver worker timeout with the feature it stuck in', async () => {
      // A timeout is a real failure of this document (bug-fuse-hang): the user
      // should see where the solve stuck, unlike a cancel they asked for.
      const { result } = setupHook()
      mockSolveLocally.mockRejectedValue(new Error('solve timed out after 30 s in feature ex2'))
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(result.current.solveError).toBe('Error: solve timed out after 30 s in feature ex2')
    })

    it('other error messages still set solveError', async () => {
      const { result } = setupHook()
      mockSolveLocally.mockRejectedValue(new Error('unexpected failure'))
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(result.current.solveError).toBe('Error: unexpected failure')
    })

    it('sets solveError when the local solver is unavailable (returns null)', async () => {
      const { result } = setupHook()
      mockSolveLocally.mockResolvedValue(null)
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      expect(result.current.solveError).toContain('Local solver unavailable')
    })

    it('sets solveError for a doc with an unported feature kind', async () => {
      const { result } = setupHook()
      // A kind the union cannot name: exactly the hand-edited-doc case the gate exists for.
      const doc = makeDoc({ features: [{ id: 'x1', kind: 'future_feature' } as unknown as PartFeature] })
      await act(async () => { await result.current.reSolve(doc) })
      expect(mockSolveLocally).not.toHaveBeenCalled()
      expect(result.current.solveError).toContain('unported feature kinds')
    })

    it('calls onFirstSolve on first successful solve', async () => {
      vi.useFakeTimers()
      const onFirstSolve = vi.fn()
      const { result } = setupHook({ onFirstSolve })
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).toHaveBeenCalledTimes(1)
      vi.useRealTimers()
    })

    it('does not call onFirstSolve on subsequent solves', async () => {
      vi.useFakeTimers()
      const onFirstSolve = vi.fn()
      const { result } = setupHook({ onFirstSolve })
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).toHaveBeenCalledTimes(1)
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).toHaveBeenCalledTimes(1)
      vi.useRealTimers()
    })

    // A mutation's solve suppresses the camera fit, but it has still SERVED the
    // first solve, so the flag has to latch on that path: the only thing
    // suppressed is the fit. Leaving the flag clear there meant the next solve
    // that passed no options -- an undo's -- fired it.
    it('latches the first-solve flag on a suppressed solve without firing the fit', async () => {
      vi.useFakeTimers()
      const onFirstSolve = vi.fn()
      const { result } = setupHook({ onFirstSolve })

      await act(async () => { await result.current.reSolve(solvableDoc(), { _suppressFirstSolve: true }) })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).not.toHaveBeenCalled()

      // The undo's re-solve passes no options, so it is the one that used to
      // jump the camera and drop a stray thumbnail for a keystroke that only
      // moved history.
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    // The repro in full: a large document's load solve takes seconds, an edit
    // lands while it runs and its own solve supersedes the stale load solve
    // before the flag can latch. The undo afterwards walks history, and must
    // not reframe the camera for it.
    it('does not fire onFirstSolve from an undo re-solve after a mutation superseded the load solve', async () => {
      vi.useFakeTimers()
      const onFirstSolve = vi.fn()
      const { result } = setupHook({ onFirstSolve })

      let releaseLoad!: (v: unknown) => void
      mockSolveLocally.mockReturnValueOnce(new Promise<unknown>(r => { releaseLoad = r }))
      const load = result.current.reSolve(solvableDoc())
      // The field edit's solve lands first and supersedes the load solve.
      await act(async () => { await result.current.reSolve(solvableDoc(), { _suppressFirstSolve: true }) })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).not.toHaveBeenCalled()

      await act(async () => { await result.current.reSolve(solvableDoc()) })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).not.toHaveBeenCalled()

      // The stale load solve finally lands: superseded, so it is dropped whole.
      await act(async () => {
        releaseLoad({ solve_ms: 0, result: {}, bodies: {}, _build_state: null })
        await load
      })
      act(() => { vi.advanceTimersByTime(0) })
      expect(onFirstSolve).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('handles rollbackPosition parameter', async () => {
      const { result } = setupHook()
      const doc = makeDoc({
        features: [
          { id: 'feat1', kind: 'sketch' },
          { id: 'feat2', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
        ],
      })
      useEditorState.getState().setRollbackPosition(1)
      await act(async () => { await result.current.reSolve(doc) })
      const payload = mockSolveLocally.mock.calls[0][0]
      expect(payload.rollback_position).toBe(1)
      expect(payload.features).toHaveLength(1)
      expect(payload.features[0].id).toBe('feat1')
    })

    it('a code-tab swap solve reads the re-derived store position, not the stale one', async () => {
      const { result } = setupHook()
      // The swapped-in doc parks the bar at 2 and carries a raw rollback: 5. The
      // swap writes the re-derived position into the store BEFORE reSolve; the
      // solve must read that (2), not the previous document's position (1) and
      // not the doc's own rollback field.
      const doc = makeDoc({
        rollback: 5,
        features: [
          { id: 'f1', kind: 'sketch' },
          { id: 'f2', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
          { id: 'f3', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
        ],
      })
      useEditorState.getState().setRollbackPosition(1)
      useEditorState.getState().setRollbackPosition(2)
      await act(async () => { await result.current.reSolve(doc) })
      const payload = mockSolveLocally.mock.calls[0][0]
      expect(payload.rollback_position).toBe(2)
      expect(payload.features).toHaveLength(2)
      expect(payload.features.map((f: { id: string }) => f.id)).toEqual(['f1', 'f2'])
    })

    // A load/restore solve runs before the page can mirror the loaded bar into
    // the editor store. The doc's parked rollback is authoritative until then;
    // reading only the store would rebuild the rolled-back tail (and hang on a
    // move_face the user had rolled back past).
    it('falls back to the doc rollback when the store has not mirrored it yet', async () => {
      const { result } = setupHook()
      const doc = makeDoc({
        rollback: 1,
        features: [
          { id: 'feat1', kind: 'sketch' },
          { id: 'feat2', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
        ],
      })
      await act(async () => { await result.current.reSolve(doc) })
      const payload = mockSolveLocally.mock.calls[0][0]
      expect(payload.features.map((f: { id: string }) => f.id)).toEqual(['feat1'])
      expect(payload.rollback_position).toBe(1)
      expect(payload.is_preview).toBe(true)
    })

    it('clamps a doc rollback past the end before falling back to it', async () => {
      const { result } = setupHook()
      const doc = makeDoc({
        rollback: 99,
        features: [
          { id: 'feat1', kind: 'sketch' },
          { id: 'feat2', kind: 'sketch' },
        ],
      })
      await act(async () => { await result.current.reSolve(doc) })
      const payload = mockSolveLocally.mock.calls[0][0]
      expect(payload.features.map((f: { id: string }) => f.id)).toEqual(['feat1', 'feat2'])
      expect(payload.rollback_position).toBe(2)
    })

    it('a null store with no doc rollback still means the end of the stack', async () => {
      const { result } = setupHook()
      const doc = makeDoc({
        features: [
          { id: 'feat1', kind: 'sketch' },
          { id: 'feat2', kind: 'sketch' },
        ],
      })
      await act(async () => { await result.current.reSolve(doc) })
      const payload = mockSolveLocally.mock.calls[0][0]
      expect(payload.features).toHaveLength(2)
      expect(payload.rollback_position).toBe(2)
      expect(payload.is_preview).toBe(false)
    })

    it('handles pickBoundary for preview solves', async () => {
      const { result } = setupHook()
      useEditorState.getState().setPickBoundary(5)
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      const payload = mockSolveLocally.mock.calls[0][0]
      expect(payload.is_preview).toBe(true)
      expect(payload.pick_boundary).toBe(5)
    })

    it('filters out builtin features before solve', async () => {
      const { result } = setupHook()
      const doc = makeDoc({
        features: [
          { id: 'Origin', kind: 'origin' },
          { id: 'Front', kind: 'plane' },
          { id: 'feat1', kind: 'sketch' },
        ],
      })
      await act(async () => { await result.current.reSolve(doc) })
      const payload = mockSolveLocally.mock.calls[0][0]
      expect(payload.features).toHaveLength(1)
      expect(payload.features[0].id).toBe('feat1')
    })

    it('passes _validate=true in payload when reSolve is called with validate option', async () => {
      const { result } = setupHook()
      await act(async () => { await result.current.reSolve(solvableDoc(), { validate: true }) })
      const payload = mockSolveLocally.mock.calls[0][0] as Record<string, unknown>
      expect(payload._validate).toBe(true)
    })

    it('does not pass _validate when reSolve is called without the validate option', async () => {
      const { result } = setupHook()
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      const payload = mockSolveLocally.mock.calls[0][0] as Record<string, unknown>
      expect(payload._validate).toBeUndefined()
    })

    it('exposes validation state from the response and is cleared by clearValidation', async () => {
      const { result } = setupHook()
      mockSolveLocally.mockResolvedValueOnce({
        solve_ms: 0, result: {}, bodies: {}, _build_state: null,
        _validation: { level: 2, passed: false, fp_only: true, diffs: {} },
      })
      await act(async () => { await result.current.reSolve(solvableDoc(), { validate: true }) })
      expect(result.current.validation).toEqual({ level: 2, passed: false, fp_only: true, diffs: {} })
      act(() => { result.current.clearValidation() })
      expect(result.current.validation).toBeNull()
    })

    it('sends monotonically increasing request_version on each solve', async () => {
      const { result } = setupHook()
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      await act(async () => { await result.current.reSolve(solvableDoc()) })
      const versions = mockSolveLocally.mock.calls.map(c => (c[0] as Record<string, unknown>).request_version)
      expect(versions).toEqual([1, 2, 3])
    })

    it('sets featureTimings from solve_ms fields', async () => {
      const { result } = setupHook()
      mockSolveLocally.mockResolvedValue({
        solve_ms: 0,
        result: {
          feat1: {
            geometry: { l1: [0, 0, 1, 1] },
            status: 'solved',
            solve_ms: 123,
          },
        },
        bodies: {} as Record<string, PartResult>,
        _build_state: null,
      })
      const doc = makeDoc({
        features: [{ id: 'feat1', kind: 'sketch', entities: [{ id: 'l1', kind: 'line' }] }],
      })
      await act(async () => { await result.current.reSolve(doc) })
      expect(result.current.featureTimings).toEqual({ feat1: 123 })
    })

    it('resolves import bytes through the open workspace session before the flat registry', async () => {
      const resolveFile = vi.fn(async () => new Uint8Array([1, 2, 3]))
      useWorkspaceSessionStore.setState({ session: { workspace: 'ws', resolveFile } as unknown as WorkspaceSession })
      try {
        const { result } = setupHook()
        const doc = makeDoc({ features: [{ id: 'imp1', kind: 'import_step', file_id: 'f1' }] })
        await act(async () => { await result.current.reSolve(doc) })
        expect(resolveFile).toHaveBeenCalledWith('f1')
        const files = mockSolveLocally.mock.calls[0][2] as Record<string, Uint8Array>
        expect(Array.from(files.f1)).toEqual([1, 2, 3])
      } finally {
        useWorkspaceSessionStore.setState({ session: null })
      }
    })
  })

  describe('lifecycle', () => {
    it('reads rollbackPosition from the partEditorStore on each solve', async () => {
      const { result } = setupHook()
      const features = Array.from({ length: 15 }, (_, i) => ({ id: `f${i}`, kind: 'sketch' as const }))
      const doc = makeDoc({ features })
      await act(async () => { await result.current.reSolve(doc) })
      expect(mockSolveLocally.mock.calls[0][0].features).toHaveLength(15)
      useEditorState.getState().setRollbackPosition(10)
      mockSolveLocally.mockClear()
      await act(async () => { await result.current.reSolve(doc) })
      expect(mockSolveLocally.mock.calls[0][0].features).toHaveLength(10)
    })

    it('clears pickBodies on pickBoundary non-null -> null transition (store subscription)', () => {
      const { result } = setupHook()
      // Move pickBoundary to non-null, then back to null. The subscription
      // inside useSolver wipes pickBodies on the falling edge.
      act(() => { useEditorState.getState().setPickBoundary(5) })
      act(() => { useEditorState.getState().setPickBoundary(null) })
      expect(result.current.pickBodies).toEqual({})
    })
  })
})
