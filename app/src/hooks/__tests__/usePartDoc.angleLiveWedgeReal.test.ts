// @vitest-environment jsdom
// The reported live angle box through the real document hook and the
// dimension editor: on the user's repro square, the 15 degree label is typed
// `2` and then `20`. The 2 degree solve swings line b past the label's
// direction; the second keystroke used to read the label's wedge again against
// that geometry, store theta 160 and leave the sketch overconstrained. The
// wedge is authored now, so 20 means 20. The worker call is faked with the
// real Rust sketch solver.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from '@testing-library/react'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { usePartDoc } from '@/hooks/usePartDoc'
import { setSketchCallback, clearSketchCallbacks } from '@/stores/sketchEditorCallbacks'
import { openDimensionEditor } from '@/stores/dimensionEditor'
import type { DialogState } from '@/stores/sketchEditorTypes'
import { solveSketch, setSketchSolver } from '@/kernel/features/sketch'
import { initGlobalRepo } from '@/kernel/query'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadPartDocText } from '@/persistence/docSchema'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'

const solveBytes = loadSolver()

const { mockSolveViaWorker } = vi.hoisted(() => ({ mockSolveViaWorker: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({ solveViaWorker: mockSolveViaWorker }))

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
  BUILTIN_FEATURE_DEFAULTS: {},
  BUILTIN_FEATURE_IDS: new Set<string>(),
}))

const SKETCH = 'z1zqZDr6Y3eCpPXR2YSsuMtl'
const ANGLE = 'c_angle_7shPRnJa'
const LINE_B = 'xh-RfYmDmY4pVasv'

function reproDoc(): PartDoc {
  const text = readFileSync(join(__dirname, '../../drive/__tests__/fixtures/angle-dim-repro.yaml'), 'utf8')
  const loaded = loadPartDocText(text)
  if (!loaded.ok) throw new Error(`the repro did not load: ${JSON.stringify(loaded.error)}`)
  // The built-in origin and plane rows are the document state's business, which
  // this harness mocks away; the sketch names its plane by builtin ref anyway.
  const doc = loaded.doc as unknown as PartDoc
  return { ...doc, features: doc.features!.filter(f => f.kind === 'sketch') }
}

/** The worker's solve with the real kernel. The repro has no variables. */
function workerSolve(payload: { features?: Array<Record<string, unknown>> }): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const feature of payload.features ?? []) {
    if (feature.kind !== 'sketch') continue
    result[feature.id as string] = solveSketch(feature, initGlobalRepo(), {}, {}, undefined, {})
  }
  return { solve_ms: 0, result, bodies: {}, _build_state: null }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
}

function angleRow(): Record<string, unknown> {
  const sketch = docRef.current!.features!.find(f => f.id === SKETCH) as SketchFeature
  return sketch.constraints!.find(c => c.id === ANGLE) as unknown as Record<string, unknown>
}

interface SolvedSketch {
  status?: string
  solved?: Record<string, { start?: [number, number]; end?: [number, number] }>
}

describe.skipIf(!solveBytes)('the live angle box on the repro square', () => {
  beforeEach(() => {
    clearSketchCallbacks()
    docRef.current = reproDoc()
    mockSolveViaWorker.mockReset()
    mockSolveViaWorker.mockImplementation(async (payload) => workerSolve(payload))
    if (solveBytes) setSketchSolver(solveBytes)
  })

  it('types 2 then 20, solves at 20 degrees and undoes back to 15 in one step', async () => {
    const { result } = renderHookStrict(() => usePartDoc('u', { solveOnLoad: true }))
    await flush()

    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('getDoc', () => docRef.current)
    setSketchCallback('onMutation', (mutation) => result.current.handleMutation(mutation))
    setSketchCallback('openDialog', (state) => { captured.current = state })
    openDimensionEditor({
      featureId: SKETCH, cid: ANGLE, clientPos: [0, 0],
      value: 15, storedValue: 15, kind: 'angle', label: 'Angle', quantity: 'angle',
      // The label double-click's gesture, as useDimInteraction opens it.
      placement: {
        onBeforeWrite: () => result.current.beginPlacement({ adopt: [ANGLE] }),
        onCommit: () => result.current.commitPlacement(),
        onCancel: () => result.current.cancelPlacement(),
      },
    })
    const dialog = captured.current
    if (dialog === null) throw new Error('the dialog did not open')

    act(() => dialog.onPreview!('2'))
    await flush()
    // The live solve baked line b at 2 degrees, past the label's direction.
    const at2 = (result.current.solveResults[SKETCH] as SolvedSketch).solved![LINE_B]
    expect(at2.end![1]).toBeCloseTo(15 - 30 * Math.tan(2 * Math.PI / 180), 4)

    act(() => dialog.onPreview!('20'))
    await flush()
    act(() => dialog.onConfirm('20'))
    await flush()

    expect(angleRow().value).toBe(20)
    expect(angleRow().supplement).toBeUndefined()
    const solved = result.current.solveResults[SKETCH] as SolvedSketch
    expect(solved.status).not.toBe('overconstrained')
    const lineB = solved.solved![LINE_B]
    expect(lineB.end![0]).toBeCloseTo(15, 4)
    expect(lineB.end![1]).toBeCloseTo(15 - 30 * Math.tan(20 * Math.PI / 180), 4)

    act(() => result.current.handleUndo())
    await flush()
    expect(angleRow().value).toBe(15)
  }, 60_000)

  it('keeps the number and the geometry when the label is dropped outside, then stores a typed value as typed', async () => {
    const { result } = renderHookStrict(() => usePartDoc('u', { solveOnLoad: true }))
    await flush()
    // Deep: a document write may patch the row's `pos` array in place.
    const before = structuredClone(angleRow())
    const solved = () => result.current.solveResults[SKETCH] as SolvedSketch
    // The fixture is saved solved, so its stored geometry is the baseline.
    const sketch = docRef.current!.features!.find(f => f.id === SKETCH) as SketchFeature
    const linesBefore = structuredClone(unflattenGeometry(sketch.initial, sketch.entities)) as NonNullable<SolvedSketch['solved']>
    expect(linesBefore[LINE_B].end).toEqual([15, 6.961524])

    // Straight up from the vertex, between line a and line b's back ray.
    act(() => result.current.handleMutation({
      type: 'set_constraint_pos', featureId: SKETCH, constraintId: ANGLE, pos: [0, 10],
    }))
    await flush()
    const dropped = { ...before, pos: [0, 10] }
    expect(angleRow()).toEqual(dropped)
    expect(solved().status).not.toBe('overconstrained')
    for (const [id, line] of Object.entries(linesBefore)) {
      for (const key of ['start', 'end'] as const) {
        const point = line[key]
        if (!point) continue
        // The stored numbers sit on the document grid, so compare a digit coarser.
        expect(solved().solved![id][key]![0]).toBeCloseTo(point[0], 5)
        expect(solved().solved![id][key]![1]).toBeCloseTo(point[1], 5)
      }
    }

    act(() => result.current.handleMutation({
      type: 'set_constraint_value', featureId: SKETCH, constraintId: ANGLE, value: 20,
    }))
    await flush()
    expect(angleRow()).toEqual({ ...dropped, value: 20 })
    expect(solved().status).not.toBe('overconstrained')
    expect(solved().solved![LINE_B].end![1]).toBeCloseTo(15 - 30 * Math.tan(20 * Math.PI / 180), 4)

    act(() => result.current.handleUndo())
    await flush()
    expect(angleRow()).toEqual(dropped)
    act(() => result.current.handleUndo())
    await flush()
    expect(angleRow()).toEqual(before)
  }, 60_000)
})
