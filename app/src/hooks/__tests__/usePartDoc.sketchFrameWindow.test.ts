// @vitest-environment jsdom
/**
 * The spring-back regression, driven through the real doc hook and session.
 *
 * A face sketch has solved once, so its frame is known. A content-removing edit
 * prunes the solve result synchronously, before the re-solve lands. In that
 * window the viewport must still place the sketch on its face frame: the frame
 * Geometry3D would receive is the face's, not Front, and originLocal is the
 * solved one. The solve is held with a pending worker promise, so the assertion
 * is made exactly in the pruned window.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { usePartDoc } from '@/hooks/usePartDoc'
import { useSolverStore } from '@/stores/solverStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { editorState } from '@/stores/editorState'
import { sketchFrame } from '@/utils/geometry/sketchFrame'
import type { PartDoc, Mutation, PlaneTransform } from '@/types/cad'

const { mockSolveViaWorker } = vi.hoisted(() => ({ mockSolveViaWorker: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))

const docRef: { current: PartDoc | null } = { current: null }

vi.mock('@/hooks/useDocumentState', () => ({
  useDocumentState: () => ({
    doc: docRef.current,
    setDoc: (d: PartDoc) => { docRef.current = d },
    docRef,
    docName: 'test',
    setDocName: vi.fn(),
    loading: false,
    error: null,
    setError: vi.fn(),
    saveDoc: vi.fn(),
    renameDoc: vi.fn(),
    cloneDoc: vi.fn(),
  }),
  BUILTIN_FEATURE_DEFAULTS: [],
  BUILTIN_FEATURE_IDS: new Set<string>(),
}))

const FACE_QUERY = '?1;@sketch0abc:flatface'
const FACE: PlaneTransform = {
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  origin: [3, 0, 10],
}
const ORIGIN_LOCAL: [number, number] = [3, -2]

function makeDoc(withProjection: boolean): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      {
        id: 'sk1',
        kind: 'sketch',
        plane: FACE_QUERY,
        entities: [
          { id: 'l1', kind: 'line' },
          { id: 'l2', kind: 'line' },
        ],
        constraints: withProjection
          ? [{ id: 'p_l2', kind: 'projection', target: '$l2', source: '?edge;line' }]
          : [],
        initial: { l1: [0, 0, 10, 0], l2: [0, 5, 10, 5] },
      },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 5 } },
    ],
  } as unknown as PartDoc
}

function frameResponse() {
  return {
    solve_ms: 0,
    result: {
      sk1: {
        status: 'ok',
        geometry: { l1: [0, 0, 10, 0], l2: [0, 5, 10, 5] },
        plane_transform: FACE,
        originLocal: ORIGIN_LOCAL,
      },
    },
    bodies: {},
    _build_state: null,
  }
}

const flush = async () => { await act(async () => {}) }

/** Mount the editor on a face-sketch doc, apply one framed solve, then hold the
 *  next solve so a mutation's pruned window can be read. */
async function setupWithHeldSolve(withProjection = false) {
  docRef.current = makeDoc(withProjection)
  mockSolveViaWorker
    .mockResolvedValueOnce(frameResponse())
    .mockImplementationOnce(() => new Promise(() => {}))

  const { result } = renderHookStrict(() => usePartDoc('u', { solveOnLoad: false }))
  await act(async () => { await result.current.requestSolve() })
  await flush()
  expect(result.current.sketchFrames.sk1).toEqual({
    plane_transform: FACE,
    originLocal: ORIGIN_LOCAL,
    plane: FACE_QUERY,
  })
  return { result }
}

const CASES: Array<{ name: string; withProjection: boolean; mutation: Mutation }> = [
  {
    name: 'deleting a line',
    withProjection: false,
    mutation: { type: 'delete', targets: ['entity:sk1:l2'] } as Mutation,
  },
  {
    name: 'freezing a projection',
    withProjection: true,
    mutation: { type: 'freeze_projection', featureId: 'sk1', target: 'l2' } as Mutation,
  },
  {
    name: 'toggling suppression',
    withProjection: false,
    mutation: { type: 'set_feature_suppression', featureId: 'sk1', suppressed: true } as Mutation,
  },
]

describe('a face sketch keeps its frame through the pruned window', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSolveViaWorker.mockReset()
    useUnsavedChangesStore.getState().setDirty(false)
    editorState.getState().resetEditorState()
    useSolverStore.setState({ isSolving: false, onCancelSolve: null })
  })

  it.each(CASES)('$name', async ({ withProjection, mutation }) => {
    const { result } = await setupWithHeldSolve(withProjection)

    act(() => { result.current.handleMutation(mutation) })

    // The session pruned the result synchronously; the held solve has not landed.
    expect(result.current.solveResults.sk1).toBeUndefined()
    expect(result.current.sketchFrames.sk1).toEqual({
      plane_transform: FACE,
      originLocal: ORIGIN_LOCAL,
      plane: FACE_QUERY,
    })

    // What the viewport would place the sketch on: the face frame, not Front.
    const frame = sketchFrame(
      result.current.solveResults.sk1,
      result.current.sketchFrames.sk1,
      FACE_QUERY,
    )
    expect(frame).toEqual({ plane_transform: FACE, originLocal: ORIGIN_LOCAL })
    expect(frame?.plane_transform.origin).not.toEqual([0, 0, 0])
  })
})
