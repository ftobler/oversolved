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
// The document is the sound stand-in the kernel suite of the same name authors
// too: the report's own document (bugreports/20261213_1722_revolve_fails_while_succeeding.md)
// no longer builds its fuse, so this box plus an overlapping boss keeps the
// premise the chain is about, a pre-edit body that carries fused material.
// Editing the boss from `add` to `new` splits its material into part 2, and the
// world after the exit must hold part 1 re-meshed, not the fused pre-edit body
// that hides the new part.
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

const oc = await loadOcc()
const solveBytes = loadSolver()

const EDITED = 'ex2'
const NEW_PART = 'body_' + EDITED
const BASE_Z = 10
const BOSS_TOP_Z = 16
// The edited feature's index in the document, and its index among the
// document's features the way the solver sees them (no builtin rows are
// authored, so the two agree).
const FULL_INDEX = 3
const PICK_BOUNDARY = 3

type Feature = Record<string, unknown>

/** A fully constrained rectangle on the front plane, bottom start pinned to
 *  (x, y) against `@builtin_origin`. */
function rectSketch(sketchId: string, x: number, y: number, w: number, h: number): Feature {
  const x1 = x + w
  const y1 = y + h
  return {
    id: sketchId, kind: 'sketch', label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
    ],
    initial: {
      bottom: [x, y, x1, y], right: [x1, y, x1, y1],
      top: [x1, y1, x, y1], left: [x, y1, x, y],
    },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
      { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
      { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length', target: { entity: 'left' }, value: h },
      { id: 'c11', kind: 'point_distance_x', a: { entity: 'bottom', point: 'start' }, b: '@builtin_origin', value: x, sign: -1 },
      { id: 'c12', kind: 'point_distance_y', a: { entity: 'bottom', point: 'start' }, b: '@builtin_origin', value: y, sign: -1 },
    ],
  }
}

const extrude = (id: string, sketchId: string, distance: number, operation: string): Feature => ({
  id, kind: 'extrude', label: 'Extrude',
  extrude: { sketch: '$' + sketchId, distance, direction: 'normal', operation },
})

function makeDoc(): PartDoc {
  return {
    kind: 'part',
    features: [
      rectSketch('sk1', 0, 0, 20, 20),
      rectSketch('sk2', 5, 5, 10, 10),
      extrude('ex1', 'sk1', BASE_Z, 'new'),
      extrude(EDITED, 'sk2', BOSS_TOP_Z, 'add'),
    ],
  } as unknown as PartDoc
}

function withExtrudeOperation(doc: PartDoc, operation: string): PartDoc {
  return {
    ...doc,
    features: (doc.features ?? []).map((f) => (f.id === EDITED && f.kind === 'extrude'
      ? { ...f, extrude: { ...(f.extrude as object), operation } }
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
    // This suite proves reuse across the editor chain, so it opts the dev
    // solve's parity oracle on (the editor leaves it off by default).
    vi.stubEnv('VITE_VERIFY_MESH_REUSE', '1')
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
    vi.unstubAllEnvs()
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('the exit after add -> new hands the world a fresh part 1 mesh', async () => {
    editorState.setState({ editingFeatureId: null, pickBoundary: null, rollbackPosition: null })
    const loaded = makeDoc()
    const docRef = { current: loaded }
    const { result } = renderHook(() => useSolver(undefined, {}, docRef, () => undefined))

    // Load: the saved document, the boss merged into part 1.
    await act(async () => { await result.current.reSolve(loaded) })
    expect(result.current.solveError).toBeNull()
    expect(Object.keys(result.current.bodies)).toEqual(['body_ex1'])
    expect(zMax(result.current.bodies.body_ex1)).toBeCloseTo(BOSS_TOP_Z, 2)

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
    const split = withExtrudeOperation(loaded, 'new')
    await act(async () => { await result.current.reSolve(split) })
    expect(result.current.pickStateReady).toBe(true)
    expect(zMax(result.current.pickBodies.body_ex1)).toBeCloseTo(BASE_Z, 2)

    // Accept: the exit clears both and solves the full stack.
    act(() => {
      editorState.setState({ editingFeatureId: null, pickBoundary: null, rollbackPosition: null })
    })
    await act(async () => { await result.current.reSolve(split) })
    expect(result.current.solveError).toBeNull()
    expect(result.current.pickStateReady).toBe(false)
    // Part 2 exists, and part 1 no longer contains the boss.
    expect(Object.keys(result.current.bodies).sort()).toEqual(['body_ex1', NEW_PART])
    expect(zMax(result.current.bodies.body_ex1)).toBeCloseTo(BASE_Z, 2)
    expect(zMax(result.current.bodies[NEW_PART])).toBeCloseTo(BOSS_TOP_Z, 2)
  }, 180_000)
})
