/**
 * The browser half of the empty projection removal: usePartDoc with the real
 * session and useSolver, the worker mocked by a solver that reads the document
 * it is given. Pins when the write-back may remove a row, that undo neither
 * records nor fights it, and what the user is told.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { usePartDoc } from '@/hooks/usePartDoc'
import { useSolverStore } from '@/stores/solverStore'
import { editorState } from '@/stores/editorState'
import { applySolveToDoc } from '@/drive/solveWriteBack'
import { CommandJournal, journalSink } from '@/drive/journal'
import type { Mutation, PartDoc, SketchFeature } from '@/types/cad'

const { mockSolveViaWorker } = vi.hoisted(() => ({ mockSolveViaWorker: vi.fn() }))
vi.mock('@/kernel/worker/solverClient', () => ({ solveViaWorker: mockSolveViaWorker, cancelSolver: vi.fn() }))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))

const docRef: { current: PartDoc | null } = { current: null }
vi.mock('@/hooks/useDocumentState', () => ({
  useDocumentState: () => ({
    doc: docRef.current,
    setDoc: (d: PartDoc) => { docRef.current = d },
    docRef, docName: 'test', setDocName: vi.fn(), loading: false, error: null,
    setError: vi.fn(), saveDoc: vi.fn(), renameDoc: vi.fn(), cloneDoc: vi.fn(),
  }),
  BUILTIN_FEATURE_DEFAULTS: [],
  BUILTIN_FEATURE_IDS: new Set<string>(),
}))

function makeDoc(): PartDoc {
  return {
    version: 1, kind: 'part',
    features: [{
      id: 'sk1', kind: 'sketch', label: 'first',
      entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
      initial: { l1: [0, 0, 1, 0] },
      constraints: [
        { id: 'p1', kind: 'projection', target: '$l2', source: '@sk_gone/l9' },
        { id: 'c1', kind: 'coincident', a: '$l1end', b: '$l2start' },
      ],
    }],
  } as unknown as PartDoc
}

// The empty list follows the solved document, as the kernel's does, so a loop
// between the removal and its follow-up solve would show as extra calls.
function solveOf(payload: PartDoc): Record<string, unknown> {
  const sketch = payload.features!.find(f => f.id === 'sk1') as SketchFeature
  const empty = (sketch.constraints ?? []).some(c => c.id === 'p1') ? ['p1'] : []
  return {
    solve_ms: 0,
    result: {
      sk1: {
        status: 'underconstrained', geometry: { l1: [0, 0, 1, 0] }, entity_moved: [],
        ...(empty.length > 0 && {
          projection_errors: empty, projection_unpositioned: empty, projection_empty: empty, projection_dormant: empty,
        }),
      },
    },
    bodies: {}, _build_state: null,
  }
}

const sketch = () => docRef.current!.features![0] as SketchFeature
const constraintIds = () => (sketch().constraints ?? []).map(c => c.id)
const rename = (label: string) => ({ type: 'rename_feature', featureId: 'sk1', label }) as Mutation
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

function mount(journal?: CommandJournal) {
  const notice = vi.fn()
  const { result } = renderHookStrict(() => usePartDoc('u', {
    solveOnLoad: false, onProjectionsRemoved: notice, ...(journal && { journal: journalSink(journal) }),
  }))
  return { result, notice }
}

describe('the browser write-back and an empty projection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    editorState.getState().resetEditorState()
    useSolverStore.setState({ isSolving: false, onCancelSolve: null })
    docRef.current = makeDoc()
    mockSolveViaWorker.mockImplementation(async (payload: PartDoc) => solveOf(payload))
  })

  it('removes it after one solve, says so once, and solves the shorter document', async () => {
    const { result, notice } = mount()
    act(() => { result.current.handleMutation(rename('edited')) })
    await flush()
    expect(constraintIds()).toEqual([])
    expect(sketch().entities!.map(e => e.id)).toEqual(['l1'])
    expect(sketch().initial).toEqual({ l1: [0, 0, 1, 0] })
    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith('Removed Projection 1: its source is gone and it had no geometry.')
    expect(mockSolveViaWorker).toHaveBeenCalledTimes(2)
    expect(result.current.solveResults.sk1.projection_errors).toBeUndefined()
    expect(result.current.solving).toBe(false)
    // Only the rename is on the undo stack.
    expect(result.current.undoStack).toHaveLength(1)
  })

  it('undo of the edit before it works and settles again without a loop', async () => {
    const { result } = mount()
    act(() => { result.current.handleMutation(rename('edited')) })
    await flush()
    act(() => { result.current.handleUndo() })
    await flush()
    expect(sketch().label).toBe('first')
    expect(constraintIds()).toEqual([])
    expect(result.current.undoStack).toHaveLength(0)
    expect(mockSolveViaWorker).toHaveBeenCalledTimes(4)
    act(() => { result.current.handleRedo() })
    await flush()
    expect(sketch().label).toBe('edited')
    expect(constraintIds()).toEqual([])
  })

  it('leaves it alone on a drag solve and on a rolled-back solve', async () => {
    const { result, notice } = mount()
    act(() => {
      result.current.handleMutation({
        type: 'move_vertex', featureId: 'sk1', entityId: 'l1', vertexKey: 'start', to: [0, 1],
      } as Mutation)
    })
    await flush()
    expect(mockSolveViaWorker).toHaveBeenCalledTimes(1)
    expect(constraintIds()).toEqual(['p1', 'c1'])

    const solveAt = async (state: { rollbackPosition: number; editingFeatureId?: string | null }) => {
      act(() => { editorState.setState(current => ({ ...current, ...state })) })
      await act(async () => { await result.current.requestSolve() })
      await flush()
    }
    docRef.current!.features!.push({ id: 'v1', kind: 'variable', label: 'a', variable: { expression: '1' } } as never)
    await solveAt({ rollbackPosition: 1 })
    expect(constraintIds()).toEqual(['p1', 'c1'])
    await solveAt({ rollbackPosition: 2, editingFeatureId: 'sk1' })
    expect(constraintIds()).toEqual(['p1', 'c1'])
    expect(notice).not.toHaveBeenCalled()
    // The bar parked behind the last feature rolls nothing back.
    await solveAt({ rollbackPosition: 2, editingFeatureId: null })
    expect(notice).toHaveBeenCalledTimes(1)
  })

  it('leaves it alone when the document moved while the solve ran', async () => {
    const { result, notice } = mount()
    let release: (() => void) | null = null
    mockSolveViaWorker.mockImplementationOnce((payload: PartDoc) => new Promise(resolve => {
      release = () => resolve(solveOf(payload))
    }))
    act(() => { result.current.handleMutation(rename('one')) })
    await flush()
    // Only the first solve reports an empty row. The second one reports none, so
    // a removal could only come from the answer that is out of date.
    mockSolveViaWorker.mockImplementation(async () => ({
      solve_ms: 0, result: { sk1: { status: 'ok', geometry: { l1: [0, 0, 1, 0], l2: [1, 0, 2, 0] } } },
      bodies: {}, _build_state: null,
    }))
    act(() => { result.current.handleMutation(rename('two')) })
    await flush()
    await act(async () => { release!() })
    await flush()
    expect(constraintIds()).toEqual(['p1', 'c1'])
    expect(notice).not.toHaveBeenCalled()
  })

  it('leaves it alone while a transaction is open at the request', async () => {
    const { result, notice } = mount()
    act(() => { result.current.startEditSession(false) })
    await act(async () => { await result.current.requestSolve() })
    await flush()
    expect(mockSolveViaWorker).toHaveBeenCalled()
    expect(constraintIds()).toEqual(['p1', 'c1'])
    // The next solve at rest takes it.
    act(() => { result.current.cancelEditSession() })
    await act(async () => { await result.current.requestSolve() })
    await flush()
    expect(constraintIds()).toEqual([])
    expect(notice).toHaveBeenCalledTimes(1)
  })

  it('leaves it alone when a transaction opens before the answer lands', async () => {
    const { result, notice } = mount()
    let release: (() => void) | null = null
    mockSolveViaWorker.mockImplementationOnce((payload: PartDoc) => new Promise(resolve => {
      release = () => resolve(solveOf(payload))
    }))
    act(() => { void result.current.requestSolve() })
    await flush()
    act(() => { result.current.startEditSession(false) })
    expect(result.current.session.transactions()).toHaveLength(1)
    // Still the one solve that was requested at rest.
    expect(mockSolveViaWorker).toHaveBeenCalledTimes(1)
    await act(async () => { release!() })
    expect(constraintIds()).toEqual(['p1', 'c1'])
    expect(notice).not.toHaveBeenCalled()
  })

  it('stores the sketch around a row that is held back', async () => {
    docRef.current!.features!.push(
      { id: 'v1', kind: 'variable', label: 'twice', variable: { expression: 'width * 2' } } as never)
    sketch().constraints!.push({ id: 'd1', kind: 'length', target: '$l2', value: 5, name: 'width' } as never)
    const moved = (payload: PartDoc) => {
      const answer = solveOf(payload)
      Object.assign((answer.result as Record<string, object>).sk1, {
        geometry: { l1: [0, 0, 7, 0] }, entity_moved: ['l1'],
      })
      return answer
    }
    mockSolveViaWorker.mockImplementation(async (payload: PartDoc) => moved(payload))
    const { result, notice } = mount()
    act(() => { result.current.handleMutation(rename('edited')) })
    const edited = structuredClone(docRef.current!)
    await flush()
    expect(constraintIds()).toEqual(['p1', 'c1', 'd1'])
    expect(sketch().initial).toEqual({ l1: [0, 0, 7, 0] })
    expect(notice).not.toHaveBeenCalled()
    expect(applySolveToDoc(edited, moved(edited), null, 'remove').doc).toEqual(docRef.current)
    expect(applySolveToDoc(edited, moved(edited), null, 'hold').doc).toEqual(docRef.current)
  })

  it('writes the document the headless write-back writes, and journals it', async () => {
    const journal = new CommandJournal(200, () => 0, () => 7)
    const { result } = mount(journal)
    act(() => { result.current.handleMutation(rename('edited')) })
    const edited = structuredClone(docRef.current!)
    await flush()
    const headless = applySolveToDoc(edited, solveOf(edited), null, 'remove')
    expect(docRef.current).toEqual(headless.doc)

    const repro = journal.repro()!
    expect(repro.journal.map(entry => (entry.payload as Mutation).type))
      .toEqual(['rename_feature', 'remove_dangling_content'])
    expect(repro.journal[1].docHashBefore).toBe(repro.journal[0].docHashAfter)
  })
})
