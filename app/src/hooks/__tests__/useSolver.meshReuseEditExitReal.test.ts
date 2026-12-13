// @vitest-environment node
//
// The whole solve chain one session sees, through `useSolver`: load solve,
// edit-entry solve (rollback at the edited feature plus its pick boundary), the
// keystroke solve inside the editor, and the exit solve that clears both. The
// scheduler is the production headless entry (`solveLocally`), so the
// BuildState hand-off is the worker's own.
//
// Nature of the environment: the real OCC artifact only loads in the node
// project (the jsdom project resolves its `occt.js` import as a browser module),
// so the DOM `renderHook` needs is installed by hand below.
//
// Regression for bugreports/20261213_1722_revolve_fails_while_succeeding.md:
// editing the report's last revolve from `add` to `new` splits its material
// into part 2, and the world after the exit must hold part 1 re-meshed, not the
// fused pre-edit body that hides the new part.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
// jsdom ships no types and the project does not depend on @types/jsdom: this
// test is the only DOM consumer outside the jsdom vitest project.
// @ts-expect-error -- untyped jsdom import
import { JSDOM } from 'jsdom'
import type { PartDoc, PartResult } from '@/types/cad'

// The DOM `renderHook` renders into, installed before anything touches React.
const dom = new JSDOM('<!doctype html><html><body></body></html>')
const globals = globalThis as unknown as Record<string, unknown>
globals.window = dom.window
globals.document = dom.window.document
Object.defineProperty(globals, 'navigator', { value: dom.window.navigator, configurable: true })

const { solveViaWorkerMock } = vi.hoisted(() => ({ solveViaWorkerMock: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: solveViaWorkerMock,
  cancelSolver: vi.fn(),
}))

const { renderHook, act } = await import('@testing-library/react')
const { useSolver } = await import('@/hooks/useSolver')
const { editorState } = await import('@/stores/editorState')
const { loadOcc } = await import('@/kernel/occ/loadOcc')
const { solveLocally, setSolveLocalsForTest } = await import('@/kernel/solveLocally')
const { setSketchSolver, resetSketchSolver } = await import('@/kernel/features/sketch')
const { loadSolver } = await import('@/wasm-kernel/loadSolver')
const { default: reported } = await import('@/kernel/__tests__/__fixtures__/revolveSplitEditDoc.json')

const oc = await loadOcc()
const solveBytes = loadSolver()

const EDITED = 'KHkeUPuFJXmUr2p0MdjBdSs8'
const FULL_INDEX = 14  // the edited feature's index in the document, builtins included
const PICK_BOUNDARY = 10  // its index among the document's non-builtin features

function makeDoc(): PartDoc {
  return structuredClone(reported) as unknown as PartDoc
}

function withRevolveOperation(doc: PartDoc, operation: string): PartDoc {
  return {
    ...doc,
    features: (doc.features ?? []).map((f) => (f.id === EDITED && f.kind === 'revolve'
      ? { ...f, revolve: { ...(f.revolve as object), operation } }
      : f)),
  } as PartDoc
}

type Mesh = { vertices: number[][] }

function zMax(part: PartResult | undefined): number {
  const mesh = (part as unknown as { mesh?: Mesh } | undefined)?.mesh
  let hi = -Infinity
  for (const v of mesh?.vertices ?? []) hi = Math.max(hi, v[2])
  return Math.round(hi * 1000) / 1000
}

describe.skipIf(!oc || !solveBytes)('useSolver mesh reuse across an edit exit (real OCC + Rust solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSolveLocalsForTest(async () => oc)
    // The worker: the payload and the options `reSolve` hands the WorkerActor,
    // forwarded to the production headless solve, which keeps the last state.
    solveViaWorkerMock.mockImplementation(async (
      payload: Record<string, unknown>,
      opts?: {
        pickBoundary?: number | null; rollbackPosition?: number | null
        bypassCache?: boolean; validate?: boolean; verifyMeshReuse?: boolean
      },
    ) => solveLocally(payload, {
      pickBoundary: opts?.pickBoundary ?? null,
      rollbackPosition: opts?.rollbackPosition ?? null,
      bypassCache: opts?.bypassCache,
      validate: opts?.validate,
      verifyMeshReuse: opts?.verifyMeshReuse,
    }))
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('the exit after add -> new hands the world a fresh part 1 mesh', async () => {
    editorState.setState({ editingFeatureId: null, pickBoundary: null, rollbackPosition: null })
    const loaded = makeDoc()
    const docRef = { current: loaded }
    const { result } = renderHook(() => useSolver(undefined, {}, docRef, () => undefined))

    // Load: the saved document, the revolve merged into part 1.
    await act(async () => { await result.current.reSolve(loaded) })
    expect(result.current.solveError).toBeNull()
    expect(zMax(result.current.bodies.body_ex1)).toBeCloseTo(5.658, 2)

    // Enter the editor: the build at the edit pin with the pick boundary.
    act(() => {
      editorState.setState({
        editingFeatureId: EDITED,
        pickBoundary: PICK_BOUNDARY,
        rollbackPosition: FULL_INDEX + 1,
      })
    })
    await act(async () => { await result.current.reSolve(loaded) })
    expect(result.current.pickStateReady).toBe(true)

    // Set Operation to New: a solve inside the editor, at the same pin.
    const split = withRevolveOperation(loaded, 'new')
    await act(async () => { await result.current.reSolve(split) })
    expect(result.current.pickStateReady).toBe(true)
    expect(zMax(result.current.pickBodies.body_ex1)).toBeCloseTo(3.06, 2)

    // Accept: the exit clears both and solves the full stack.
    act(() => {
      editorState.setState({ editingFeatureId: null, pickBoundary: null, rollbackPosition: null })
    })
    await act(async () => { await result.current.reSolve(split) })
    expect(result.current.pickStateReady).toBe(false)
    // Part 2 exists, and part 1 no longer contains the quarter cylinder.
    expect(Object.keys(result.current.bodies).sort())
      .toEqual(['body_KHkeUPuFJXmUr2p0MdjBdSs8', 'body_ex1'])
    expect(zMax(result.current.bodies.body_ex1)).toBeCloseTo(3.06, 2)
  }, 180_000)
})
