import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { build, type BuildDeps, type FeatureResult } from '../../builder'
import { Repository } from '../../query'
import { solveSketch, setSketchSolver, resetSketchSolver } from '../sketch'
import {
  solveVariable,
  variableScopeAt,
  laterVariablesAt,
  nameProblem,
  namedDimensionValuesOf,
} from '../variable'
import { resolveFeatureExpressions } from '../../solverRegistry'
import { resolveSketchConstraintValues } from '../../featureExpressions'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { PartFeature } from '@/types/cad'

const solveBytes = loadSolver()

function deps(): BuildDeps {
  return {
    trySolveFeature: (feature, repo, _partStore, _featuresById, variableContext, laterVariables): FeatureResult => {
      const context = variableContext ?? {}
      if (feature.kind === 'variable') {
        return solveVariable(feature as Parameters<typeof solveVariable>[0], context, laterVariables ?? {})
      }
      if (feature.kind === 'sketch') {
        return solveSketch(feature, repo, {}, {}, undefined, {
          variables: context,
          laterVariables: laterVariables ?? {},
        })
      }
      if (feature.kind === 'extrude') {
        const resolved = resolveFeatureExpressions(feature, context, laterVariables ?? {})
        if ('exception' in resolved) return { status: 'exception', exception: resolved.exception }
        return { status: 'ok', distance: (resolved.feature.extrude as { distance: number }).distance }
      }
      return { status: 'ok' }
    },
    postRegister: () => {},
    initGlobalRepo: () => new Repository(),
    tessellateParts: () => ({}),
  }
}

function measuredSketch(driving: number) {
  return {
    id: 'sk1', kind: 'sketch', label: 'Profile', plane: '@builtin_plane_front',
    entities: [{ id: 'l1', kind: 'line' }],
    initial: { l1: [0, 0, driving, 0] },
    constraints: [
      { id: 'c_start', kind: 'coincident', a: { entity: 'l1', point: 'start' }, b: '@builtin_origin' },
      { id: 'c_h', kind: 'horizontal', target: { entity: 'l1' } },
      { id: 'c_len', kind: 'length', target: { entity: 'l1' }, value: driving, name: 'base_len' },
      { id: 'c_ref', kind: 'length', target: { entity: 'l1' }, value: 1, driven: true, name: 'slot_len' },
    ],
  }
}

function extrudeWith(distance: string | number) {
  return { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance, direction: 'normal' } }
}

describe.skipIf(!solveBytes)('named sketch dimensions in the expression scope', () => {
  beforeAll(() => setSketchSolver(solveBytes))
  afterAll(() => resetSketchSolver())

  it('publishes a driven measurement to a later extrude and follows the sketch edit', () => {
    const first = build(
      { features: [measuredSketch(7), extrudeWith('slot_len / 2')] },
      { prevState: null },
      deps(),
    ).result as Record<string, FeatureResult>
    expect(first.ex1).toMatchObject({ status: 'ok', distance: 3.5 })
    expect((first.sk1.constraints as Record<string, { render: { value: number } }>).c_ref.render.value)
      .toBeCloseTo(7, 6)

    const second = build(
      { features: [measuredSketch(9), extrudeWith('slot_len / 2')] },
      { prevState: null },
      deps(),
    ).result as Record<string, FeatureResult>
    expect(second.ex1).toMatchObject({ status: 'ok', distance: 4.5 })
  })

  it('publishes a driving named dimension value', () => {
    const result = build(
      { features: [measuredSketch(7), extrudeWith('base_len / 2')] },
      { prevState: null },
      deps(),
    ).result as Record<string, FeatureResult>
    expect(result.ex1).toMatchObject({ status: 'ok', distance: 3.5 })
  })

  it('seeds the clean prefix from the restored sketch results', () => {
    const first = build(
      { features: [measuredSketch(7), extrudeWith('slot_len / 2')] },
      { prevState: null },
      deps(),
    )
    const second = build(
      { features: [measuredSketch(7), extrudeWith('slot_len / 2 + 1')] },
      { prevState: first._build_state },
      deps(),
    ).result as Record<string, FeatureResult>
    expect(second.ex1).toMatchObject({ status: 'ok', distance: 4.5 })
  })

  it('publishes nothing for a dropped, culprit or unsatisfied row', () => {
    const conflict = {
      ...measuredSketch(10),
      constraints: [
        { id: 'c_start', kind: 'coincident', a: { entity: 'l1', point: 'start' }, b: '@builtin_origin' },
        { id: 'c_h', kind: 'horizontal', target: { entity: 'l1' } },
        { id: 'c_a', kind: 'length', target: { entity: 'l1' }, value: 10, name: 'slot_len' },
        { id: 'c_b', kind: 'length', target: { entity: 'l1' }, value: 20 },
      ],
    }
    const result = build(
      { features: [conflict, extrudeWith('slot_len')] },
      { prevState: null },
      deps(),
    ).result as Record<string, FeatureResult>
    expect(result.sk1).toMatchObject({ status: 'overconstrained' })
    expect(result.ex1).toMatchObject({ status: 'exception' })
    expect(String(result.ex1.exception)).toContain('slot_len')

    const rowValues = namedDimensionValuesOf(
      {
        kind: 'sketch',
        constraints: [
          { id: 'c_ok', kind: 'length', name: 'ok' },
          { id: 'c_drop', kind: 'length', name: 'drop' },
          { id: 'c_culprit', kind: 'length', name: 'culprit' },
          { id: 'c_miss', kind: 'length', name: 'miss' },
        ],
      },
      {
        status: 'overconstrained',
        constraints: {
          c_ok: { residual: 0, render: { kind: 'dim_linear', value: 7 } },
          c_drop: { residual: 0, render: { kind: 'dim_linear', value: 1 } },
          c_culprit: { residual: 0, culprit: true, render: { kind: 'dim_linear', value: 2 } },
          c_miss: { residual: 0.25, render: { kind: 'dim_linear', value: 3 } },
        },
        dropped_constraints: [{ id: 'c_drop', kind: 'length', reason: 'bad' }],
      },
    )
    expect(rowValues).toEqual({ ok: 7 })
  })

  it('gives the editor scope the solved value below the sketch and a forward reference above it', () => {
    const sketch = measuredSketch(7)
    const solved = solveSketch(sketch, new Repository(), {}, {}, undefined, {
      variables: {}, laterVariables: {},
    })
    const sketchFeature: PartFeature = {
      id: 'sk1', kind: 'sketch',
      constraints: [
        { id: 'c_len', kind: 'length', value: 7, name: 'base_len' },
        { id: 'c_ref', kind: 'length', value: 1, driven: true, name: 'slot_len' },
      ],
    }
    const extrudeFeature: PartFeature = {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 'slot_len / 2', direction: 'normal' },
    }
    const features: PartFeature[] = [sketchFeature, extrudeFeature]

    const below = variableScopeAt(features, 1, { sk1: solved })
    expect(below.base_len).toBeCloseTo(7, 6)
    expect(below.slot_len).toBeCloseTo(7, 6)

    const above = variableScopeAt(features, 0, { sk1: solved })
    expect(above).toEqual({})
    // The sketch's own names are the resolver's to judge, not forward references.
    expect(laterVariablesAt(features, 0, above)).toEqual({})

    // Without solve results the driving name still resolves from its stored
    // value; the driven measurement is absent.
    expect(variableScopeAt(features, 1)).toEqual({ base_len: 7 })

    // An angle stores the number its label shows, flagged or not, so the
    // static fallback publishes that number without solved geometry.
    const angleFeature: PartFeature = {
      id: 'sk2', kind: 'sketch',
      constraints: [{ id: 'c_a', kind: 'angle', value: 120, supplement: true, name: 'wedge' }],
    }
    expect(variableScopeAt([angleFeature], 1)).toEqual({ wedge: 120 })
  })

  it('reads a driving name in its own sketch and refuses the driven one', () => {
    const sketch = {
      ...measuredSketch(7),
      constraints: [
        ...measuredSketch(7).constraints,
        { id: 'c_driving', kind: 'length', target: { entity: 'l1' }, value: 'base_len * 2' },
        { id: 'c_driven', kind: 'length', target: { entity: 'l1' }, value: 'slot_len + 1' },
      ],
    }
    const resolved = resolveSketchConstraintValues(sketch)
    expect(resolved.feature.constraints.find(row => row.id === 'c_driving')?.value).toBe(14)
    expect(resolved.dropped).toEqual([{
      id: 'c_driven', kind: 'length',
      reason: '"slot_len" is a driven dimension; its value is only known after this sketch is solved',
    }])
  })

  it('lets a variable above the sketch keep its name with and without a solve result', () => {
    // Only a hand-edited file holds the same name twice.
    const base = measuredSketch(7)
    const solved = solveSketch(base, new Repository(), {}, {})
    const features = [
      { id: 'v1', kind: 'variable', label: 'base_len', variable: { expression: 3 } },
      { id: 'v2', kind: 'variable', label: 'slot_len', variable: { expression: 4 } },
      base,
    ] as unknown as PartFeature[]
    const outer = { base_len: 3, slot_len: 4 }
    expect(variableScopeAt(features, 3)).toEqual(outer)
    expect(variableScopeAt(features, 3, { sk1: solved })).toEqual(outer)
  })

  it('keeps a driven row whose stored text no longer evaluates', () => {
    const base = measuredSketch(7)
    const sketch = {
      ...base,
      constraints: base.constraints.map(row => row.id === 'c_ref' ? { ...row, value: 'gone*2' } : row),
    }
    const solved = solveSketch(sketch, new Repository(), {}, {})
    expect(solved.dropped_constraints ?? []).toEqual([])
    expect(solved.constraints?.c_ref?.render).toMatchObject({ value: 7 })
  })

  it('publishes a dependent dimension the same with and without a solve result', () => {
    const sketch = {
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
      initial: { l1: [0, 0, 7, 0], l2: [0, 0, 0, 9] },
      constraints: [
        { id: 'c_b', kind: 'length', target: '$l2', value: 'a * 2', name: 'b' },
        { id: 'c_a', kind: 'length', target: '$l1', value: 7, name: 'a' },
      ],
    } as unknown as PartFeature
    const solved = solveSketch(sketch as unknown as Record<string, unknown>, new Repository(), {}, {})
    expect(variableScopeAt([sketch], 1)).toEqual({ a: 7, b: 14 })
    expect(variableScopeAt([sketch], 1, { sk1: solved })).toEqual({ a: 7, b: 14 })
  })

  it('shares one namespace between expressions and named dimensions', () => {
    const features: PartFeature[] = [
      {
        id: 'sk1', kind: 'sketch',
        constraints: [{ id: 'd1', kind: 'length', name: 'slot_len' }],
      },
      { id: 'v1', kind: 'variable', label: 'width', variable: { expression: 3 } },
    ]
    const doc = { features }
    expect(nameProblem(doc, { kind: 'expression', featureId: 'v1' }, 'slot_len'))
      .toBe('A dimension named "slot_len" already exists.')
    expect(nameProblem(doc, { kind: 'dimension', featureId: 'sk1', constraintId: 'd1' }, 'width'))
      .toBe('An expression named "width" already exists.')
    expect(nameProblem(doc, { kind: 'dimension', featureId: 'sk1', constraintId: 'd1' }, 'slot_len'))
      .toBeNull()
    expect(nameProblem(doc, { kind: 'dimension', featureId: 'sk1', constraintId: 'd1' }, 'pi'))
      .toBe('"pi" is a built-in constant and cannot name a dimension.')

    const used: PartFeature[] = [
      {
        id: 'sk1', kind: 'sketch',
        constraints: [{ id: 'd1', kind: 'length', name: 'slot_len' }],
      },
      {
        id: 'ex1', kind: 'extrude', label: 'side',
        extrude: { sketch: ['@sk1'], distance: 'slot_len / 2', direction: 'normal' },
      },
    ]
    expect(nameProblem({ features: used }, { kind: 'dimension', featureId: 'sk1', constraintId: 'd1' }, ''))
      .toBe("The name \"slot_len\" is used by extrude 'side'; remove that reference before clearing it.")

    // A quoted string and a function callee are not variable references.
    const quoted: PartFeature[] = [
      {
        id: 'sk2', kind: 'sketch',
        constraints: [{ id: 'd2', kind: 'length', name: 'slot_len' }],
      },
      {
        id: 'ex2', kind: 'extrude', label: 'side',
        extrude: { sketch: ['@sk2'], distance: "max(1, 2) + 'slot_len'", direction: 'normal' },
      },
    ]
    expect(nameProblem({ features: quoted }, { kind: 'dimension', featureId: 'sk2', constraintId: 'd2' }, ''))
      .toBeNull()

    const called: PartFeature[] = [
      {
        id: 'sk3', kind: 'sketch',
        constraints: [{ id: 'd3', kind: 'length', name: 'slot_len' }],
      },
      {
        id: 'ex3', kind: 'extrude', label: 'side',
        extrude: { sketch: ['@sk3'], distance: 'max(slot_len, 2)', direction: 'normal' },
      },
    ]
    expect(nameProblem({ features: called }, { kind: 'dimension', featureId: 'sk3', constraintId: 'd3' }, ''))
      .toBe("The name \"slot_len\" is used by extrude 'side'; remove that reference before clearing it.")
  })
})
