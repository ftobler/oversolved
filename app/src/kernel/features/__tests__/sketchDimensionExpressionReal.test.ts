// @vitest-environment node
//
// A sketch dimension stores the expression the user typed and the solve reads
// it against the variable scope. The reported bug: a variable accepted by the
// value box was frozen to its number at confirm time, so editing the variable
// never moved the sketch. These pin the stored text and the re-solve, plus the
// drag parity and the failing-dimension drop path, on the real Rust solver.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { DimAngleRender, PartDoc, SketchFeature } from '@/types/cad'
import { displayedDimensionValue } from '@/utils/geometry/dimensionMeasure'
import { solveSketch, setSketchSolver, resetSketchSolver, prepareDragContext, probeRedundantConstraintDetail } from '../sketch'
import { resolveSketchConstraintValues } from '../../featureExpressions'
import { laterVariablesAt, variableScopeAt } from '../variable'
import { applySetVariableField } from '@/utils/yamlMutations'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo } from '@/kernel/query'

const solveBytes = loadSolver()

function variable(id: string, label: string, expression: number | string) {
  return { id, kind: 'variable', label, variable: { expression } }
}

/** A line pinned at the origin and horizontal, driven by one length value. */
function lineSketch(value: number | string, id = 'sk1'): SketchFeature {
  return {
    id, kind: 'sketch', label: 'Line', plane: '@builtin_plane_front',
    entities: [{ id: 'l1', kind: 'line' }],
    initial: { l1: [0, 0, 10, 0] },
    constraints: [
      { id: 'c_origin', kind: 'coincident', a: { entity: 'l1', point: 'start' }, b: '@builtin_origin' },
      { id: 'c_h', kind: 'horizontal', target: { entity: 'l1' } },
      { id: 'c_len', kind: 'length', target: { entity: 'l1' }, value },
    ],
  } as unknown as SketchFeature
}

/** Two lines from the origin along x and y; the height is twice the width and
 *  comes before the row that names it. */
function cornerSketch(width: number): SketchFeature {
  return {
    id: 'sk1', kind: 'sketch', label: 'Corner', plane: '@builtin_plane_front',
    entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
    initial: { l1: [0, 0, 8, 0], l2: [0, 0, 0, 9] },
    constraints: [
      { id: 'c_o1', kind: 'coincident', a: '$l1start', b: '@builtin_origin' },
      { id: 'c_o2', kind: 'coincident', a: '$l2start', b: '@builtin_origin' },
      { id: 'c_h', kind: 'horizontal', target: '$l1' },
      { id: 'c_v', kind: 'vertical', target: '$l2' },
      { id: 'c_height', kind: 'length', target: '$l2', value: 'a*2' },
      { id: 'c_width', kind: 'length', target: '$l1', value: width, name: 'a' },
    ],
  } as unknown as SketchFeature
}

function solveAt(doc: PartDoc, index = 1) {
  const features = doc.features ?? []
  const variables = variableScopeAt(features, index)
  const laterVariables = laterVariablesAt(features, index, variables)
  const sketch = features[index] as SketchFeature
  return {
    out: solveSketch(
      sketch as unknown as Record<string, unknown>,
      initGlobalRepo(), {}, {}, undefined, { variables, laterVariables },
    ),
    variables,
    laterVariables,
  }
}

function lineLength(params: number[]): number {
  return Math.hypot(params[2] - params[0], params[3] - params[1])
}

function lineAngle(a: number[], b: number[]): number {
  const ax = a[2] - a[0]
  const ay = a[3] - a[1]
  const bx = b[2] - b[0]
  const by = b[3] - b[1]
  return Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by) * 180 / Math.PI
}

function angleSketch(value: string | number, supplement?: true): SketchFeature {
  return {
    id: 'sk1', kind: 'sketch', label: 'Angle', plane: '@builtin_plane_front',
    entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
    initial: { l1: [0, 0, 10, 0], l2: [0, 0, 10, 3] },
    constraints: [
      { id: 'c_start', kind: 'coincident', a: { entity: 'l1', point: 'start' }, b: { entity: 'l2', point: 'start' } },
      { id: 'c_h', kind: 'horizontal', target: { entity: 'l1' } },
      { id: 'c_a', kind: 'angle', a: { entity: 'l1' }, b: { entity: 'l2' }, value, ...(supplement && { supplement }) },
    ],
  } as unknown as SketchFeature
}

describe.skipIf(!solveBytes)('sketch dimension expressions (real Rust solver)', () => {
  beforeAll(() => setSketchSolver(solveBytes))
  afterAll(() => resetSketchSolver())

  it('solves a stored expression against a variable and follows its edit', () => {
    const doc = {
      version: 1, kind: 'part',
      features: [variable('w', 'width', 40), lineSketch('width/2')],
    } as unknown as PartDoc
    const first = solveAt(doc)
    expect(first.out.status).toBe('fully_constrained')
    expect(lineLength(first.out.geometry!.l1)).toBeCloseTo(20, 6)

    applySetVariableField(doc, 'w', 'expression', 60)
    const second = solveAt(doc)
    expect(second.out.status).toBe('fully_constrained')
    expect(lineLength(second.out.geometry!.l1)).toBeCloseTo(30, 6)
  })

  it('names a variable defined below the sketch and keeps the rest of the sketch solving', () => {
    const doc = {
      version: 1, kind: 'part',
      features: [lineSketch('width/2'), variable('w', 'width', 40)],
    } as unknown as PartDoc
    const { out } = solveAt(doc, 0)
    const dropped = out.dropped_constraints?.find(row => row.id === 'c_len')
    expect(dropped?.reason).toContain('defined below this feature')
    expect(out.geometry?.l1).toBeDefined()
  })

  it('drives one dimension from another of the same sketch, cold and in a drag', () => {
    const doc = (a: number) => ({
      version: 1, kind: 'part', features: [cornerSketch(a)],
    }) as unknown as PartDoc
    for (const [a, height] of [[10, 20], [15, 30]] as const) {
      const { out } = solveAt(doc(a), 0)
      expect(out.status).toBe('fully_constrained')
      expect(out.dropped_constraints ?? []).toEqual([])
      expect(lineLength(out.geometry!.l1)).toBeCloseTo(a, 6)
      expect(lineLength(out.geometry!.l2)).toBeCloseTo(height, 6)
    }
    const ctx = prepareDragContext(cornerSketch(15), 'l2', 'end')
    const lowered = ctx!.input.constraints.map(c => c.value).filter(v => v !== undefined && v !== 0)
    expect(lowered).toEqual([30, 15])
  })

  it('the redundancy probe accepts a row that reads another dimension', () => {
    const detail = probeRedundantConstraintDetail(cornerSketch(10), 'c_height')
    expect(detail).toEqual({ redundant: false, satisfied: true, conflict: false })
  })

  it('puts a deleted variable on dropped_constraints with the evaluation message', () => {
    const doc = {
      version: 1, kind: 'part',
      features: [lineSketch('width/2')],
    } as unknown as PartDoc
    const { out } = solveAt(doc, 0)
    const dropped = out.dropped_constraints?.find(row => row.id === 'c_len')
    expect(dropped?.reason).toContain('unknown name "width"')
    expect(out.geometry?.l1).toBeDefined()
  })

  it('lowers the same resolved value in the drag context and the hard solve', () => {
    const doc = {
      version: 1, kind: 'part',
      features: [variable('w', 'width', 40), lineSketch('width/2')],
    } as unknown as PartDoc
    const { variables, laterVariables } = solveAt(doc)
    const sketch = doc.features![1] as SketchFeature
    const resolved = resolveSketchConstraintValues(
      sketch as unknown as Record<string, unknown>, variables, laterVariables,
    ) as unknown as { feature: SketchFeature }
    const resolvedValue = resolved.feature.constraints?.find(c => c.id === 'c_len')?.value
    expect(resolvedValue).toBe(20)

    const ctx = prepareDragContext(
      sketch, 'l1', 'end', [0, 0], undefined, undefined, undefined,
      { variables, laterVariables },
    )
    expect(ctx).not.toBeNull()
    const dragged = ctx!.input.constraints.find(c => c.value !== undefined)?.value
    expect(dragged).toBeCloseTo(20, 6)
    const { out } = solveAt(doc)
    expect(lineLength(out.geometry!.l1)).toBeCloseTo(dragged!, 6)
  })

  it('the redundancy probe reads the expression against the same scope', () => {
    const detail = probeRedundantConstraintDetail(
      lineSketch('width/2'), 'c_len', undefined, undefined, { variables: { width: 40 } },
    )
    expect(detail).not.toBeNull()
    expect(detail!.satisfied).toBe(true)
    expect(detail!.conflict).toBe(false)
  })

  it('resolves an angle to the number its label shows and keeps the wedge flag', () => {
    // The lowering, not the resolver, reads theta: the resolved copy also feeds
    // the render, which needs the flag to draw the authored wedge.
    const resolved = resolveSketchConstraintValues({
      constraints: [
        { id: 'a', kind: 'angle', a: '$l1', b: '$l2', value: 'width', supplement: true },
        { id: 'm', kind: 'length', target: '$l1', value: '20' },
      ],
    }, { width: 40 })
    const rows = (resolved.feature as unknown as {
      constraints: Array<{ id: string; value: number; supplement?: true }>
    }).constraints
    expect(rows.find(row => row.id === 'a')?.value).toBe(40)
    expect(rows.find(row => row.id === 'a')?.supplement).toBe(true)
    expect(rows.find(row => row.id === 'm')?.value).toBe(20)
  })

  it('solves a supplement-flagged numeric angle as 180 - value', () => {
    const out = solveSketch(
      angleSketch(40, true) as unknown as Record<string, unknown>,
      initGlobalRepo(), {}, {}, undefined,
      { variables: {}, laterVariables: {} },
    )
    expect(lineAngle(out.geometry!.l1, out.geometry!.l2)).toBeCloseTo(140, 4)
    // The render carries theta and the flag, so the label shows the 40 stored.
    const render = out.constraints?.c_a?.render as DimAngleRender | undefined
    expect(render?.value).toBeCloseTo(140, 4)
    expect(render?.supplement).toBe(true)
    expect(displayedDimensionValue(render!)).toBeCloseTo(40, 4)
  })

  it('solves an angle expression end to end', () => {
    const out = solveSketch(
      angleSketch('width') as unknown as Record<string, unknown>,
      initGlobalRepo(), {}, {}, undefined,
      { variables: { width: 40 }, laterVariables: {} },
    )
    expect(lineAngle(out.geometry!.l1, out.geometry!.l2)).toBeCloseTo(40, 4)
  })

  it('solves a supplement-quadrant angle expression as 180 - value', () => {
    const out = solveSketch(
      angleSketch('40', true) as unknown as Record<string, unknown>,
      initGlobalRepo(), {}, {}, undefined,
      { variables: {}, laterVariables: {} },
    )
    expect(lineAngle(out.geometry!.l1, out.geometry!.l2)).toBeCloseTo(140, 4)
  })
})
