// @vitest-environment node
//
// The MCP surface takes a sketch dimension expression too: the reducer stores
// the typed text, the solve resolves it against the variable scope, and a
// malformed expression is a named step refusal rather than a stored row the
// next solve silently drops.
import { describe, it, expect } from 'vitest'
import { runHeadless, emptyDriveDoc } from '../headlessOps'
import type { ScriptStep } from '../scriptRunner'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { nonSketchProblems } from './buildProblems'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

function expressionSteps(value: string): ScriptStep[] {
  return [
    { mutation: { type: 'add_variable', featureId: 'w', label: 'width', expression: 40 } },
    { mutation: { type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' } },
    { mutation: { type: 'add_entity', featureId: 'sk1', kind: 'line', params: [0, 0, 10, 0], entityId: 'l1' } },
    {
      mutation: {
        type: 'add_constraint', featureId: 'sk1', kind: 'coincident',
        targets: ['vertex:sk1:l1:start', '@builtin_origin'],
      },
    },
    { mutation: { type: 'add_constraint', featureId: 'sk1', kind: 'horizontal', targets: ['entity:sk1:l1'] } },
    {
      mutation: {
        type: 'add_constraint', featureId: 'sk1', kind: 'length',
        targets: ['entity:sk1:l1'], value,
      },
    },
  ]
}

describe.skipIf(!ready)('sketch dimension expressions through the drive (real OCC + Rust solver)', () => {
  it('builds and solves the expression to its evaluated length', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: expressionSteps('width/2'),
      featureDeltas: 'all',
    })
    if (!result.ok) console.log(JSON.stringify(result.outcome, null, 2))
    expect(result.ok).toBe(true)
    expect(nonSketchProblems(result.features)).toEqual([])
    const sketch = result.doc?.features?.find(feature => feature.id === 'sk1')
    if (sketch?.kind !== 'sketch') throw new Error('unreachable')
    expect(sketch.constraints?.find(c => c.kind === 'length')?.value).toBe('width/2')
    const line = sketch.initial!.l1
    expect(Math.hypot(line[2] - line[0], line[3] - line[1])).toBeCloseTo(20, 6)
  }, 120_000)

  it('stores a literal-number string as the number it spells', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: expressionSteps('42'),
      featureDeltas: 'all',
    })
    expect(result.ok).toBe(true)
    const sketch = result.doc?.features?.find(feature => feature.id === 'sk1')
    if (sketch?.kind !== 'sketch') throw new Error('unreachable')
    expect(sketch.constraints?.find(c => c.kind === 'length')?.value).toBe(42)
  }, 120_000)

  it('refuses a negative length on add_constraint', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: expressionSteps('-5'),
      featureDeltas: 'all',
    })
    const last = result.outcome.steps.at(-1)
    expect(last?.ok).toBe(false)
    expect(last?.error?.message).toContain('length must be greater than 0')
  }, 120_000)

  it('refuses a malformed expression with the evaluation message', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: expressionSteps('2+/'),
      featureDeltas: 'all',
    })
    const last = result.outcome.steps.at(-1)
    expect(last?.ok).toBe(false)
    expect(last?.error?.message).toContain('cannot evaluate "2+/"')
  }, 120_000)
})
