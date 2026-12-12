// @vitest-environment jsdom
// The reported flow through the real document hook and the dimension editor:
// place a dimension, type a variable, confirm, then edit the variable and see
// the solved length follow. The worker call is faked with the real Rust sketch
// solver, so the stored value (not a frozen number) is what drives the solve.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import type { PartDoc, SketchFeature, VariableFeature } from '@/types/cad'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { usePartDoc } from '@/hooks/usePartDoc'
import { setSketchCallback, clearSketchCallbacks } from '@/stores/sketchEditorCallbacks'
import { openDimensionEditor } from '@/stores/dimensionEditor'
import type { DialogState } from '@/stores/sketchEditorTypes'
import { solveSketch, setSketchSolver } from '@/kernel/features/sketch'
import { solveVariable, laterVariablesAt, variableScopeAt } from '@/kernel/features/variable'
import { initGlobalRepo } from '@/kernel/query'
import { loadSolver } from '@/wasm-kernel/loadSolver'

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

function expressionDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      { id: 'w', kind: 'variable', label: 'width', variable: { expression: 40 } },
      {
        id: 'sk1', kind: 'sketch', label: 'Line', plane: '@builtin_plane_front',
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 10, 0] },
        constraints: [
          { id: 'c_origin', kind: 'coincident', a: { entity: 'l1', point: 'start' }, b: '@builtin_origin' },
          { id: 'c_h', kind: 'horizontal', target: { entity: 'l1' } },
        ],
      },
    ],
  } as unknown as PartDoc
}

/** The worker's solve, computed synchronously with the real kernel and the
 *  builder's variable fold. Only sketch results reach the solve map. */
function workerSolve(payload: { features?: Array<Record<string, unknown>> }): Record<string, unknown> {
  const features = (payload.features ?? []) as unknown as Array<SketchFeature | VariableFeature>
  const result: Record<string, unknown> = {}
  const scope: Record<string, number> = {}
  for (let index = 0; index < features.length; index++) {
    const feature = features[index]
    if (feature.kind === 'variable') {
      const solved = solveVariable(feature, scope)
      if (solved.status === 'ok' && typeof solved.value === 'number') {
        scope[String(feature.label ?? feature.id)] = solved.value
      }
      continue
    }
    if (feature.kind === 'sketch') {
      const variables = variableScopeAt(features, index)
      const laterVariables = laterVariablesAt(features, index, variables)
      result[feature.id] = solveSketch(
        feature as unknown as Record<string, unknown>,
        initGlobalRepo(), {}, {}, undefined, { variables, laterVariables },
      )
    }
  }
  return { solve_ms: 0, result, bodies: {}, _build_state: null }
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
}

function lengthOf(solveResults: Record<string, unknown>): number {
  const solved = (solveResults.sk1 as { solved?: { l1?: { start?: [number, number]; end?: [number, number] } } } | undefined)?.solved
  const line = solved?.l1
  if (!line?.start || !line.end) throw new Error('the sketch has no solved line')
  return Math.hypot(line.end[0] - line.start[0], line.end[1] - line.start[1])
}

describe.skipIf(!solveBytes)('a sketch dimension expression through usePartDoc', () => {
  beforeEach(() => {
    clearSketchCallbacks()
    docRef.current = expressionDoc()
    mockSolveViaWorker.mockReset()
    mockSolveViaWorker.mockImplementation(async (payload) => workerSolve(payload))
    if (solveBytes) setSketchSolver(solveBytes)
  })

  it('follows the variable after the dimension editor stores its name', async () => {
    const { result } = renderHookStrict(() => usePartDoc('u', { solveOnLoad: false }))

    // The placement inserted the measured value before the box opens.
    act(() => {
      result.current.handleMutation({
        type: 'add_constraint', featureId: 'sk1', kind: 'length',
        targets: ['entity:sk1:l1'], value: 10, id: 'c_len',
      })
    })
    await flush()

    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('getDoc', () => docRef.current)
    setSketchCallback('onMutation', (mutation) => result.current.handleMutation(mutation))
    setSketchCallback('openDialog', (state) => { captured.current = state })
    openDimensionEditor({
      featureId: 'sk1', cid: 'c_len', clientPos: [0, 0],
      value: 10, kind: 'length', label: 'Length', quantity: 'length',
    })
    if (captured.current === null) throw new Error('the dialog did not open')
    act(() => captured.current!.onConfirm('width'))
    await flush()

    const styled = (docRef.current!.features![1] as SketchFeature).constraints
      ?.find(c => c.id === 'c_len')
    expect(styled?.value).toBe('width')
    expect(lengthOf(result.current.solveResults)).toBeCloseTo(40, 6)

    act(() => {
      result.current.handleMutation({
        type: 'set_variable_field', featureId: 'w', field: 'expression', value: 60,
      })
    })
    await flush()
    expect(lengthOf(result.current.solveResults)).toBeCloseTo(60, 6)
  }, 60_000)
})
