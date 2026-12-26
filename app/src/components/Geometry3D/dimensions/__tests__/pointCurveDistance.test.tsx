import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import type { DimLinearRender, Mutation, PartDoc, SketchFeature } from '@/types/cad'

/**
 * A distance between a point and a round curve goes to the curve's centre,
 * whichever is picked first: the ghost, the dimension the click stores and the
 * solved geometry all read the same number. Real resolver, applier and Rust
 * solver; only the leaf renderer is stubbed, to read the block it is handed.
 */

const spies = vi.hoisted(() => ({ linear: vi.fn() }))
vi.mock('../Linear', () => ({
  LinearDimension: (p: Record<string, unknown>) => { spies.linear(p); return null },
}))

import { DimensionPreview } from '../Preview'
import { setSketchCallback, useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import type { DimensionPick } from '@/registry'
import { applyAddConstraint } from '@/utils/yamlMutations'
import { computeConstraintRender, unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { lowerSketch } from '@/wasm-kernel/lowerSketch'
import { encodeInput, decodeOutput } from '@/wasm-kernel/codec'
import { partDocToSketches } from '@/wasm-kernel/partDocToSketches'

const bytes = loadSolver()

const ENTITIES = [
  { id: 'L', kind: 'line' },
  { id: 'C', kind: 'circle' },
  { id: 'A', kind: 'arc' },
  { id: 'E', kind: 'ellipse' },
  { id: 'P', kind: 'point' },
  { id: 'S', kind: 'spline' },
]
const INITIAL: Record<string, number[]> = {
  L: [0, 0, 10, 0],
  C: [13, 4, 2],
  A: [-5, 5, 2, 0, 90],
  E: [10, -12, 4, 2, 30],
  P: [10, 0],
  S: [0, 8, 1, 9, 2, 9, 3, 8],
}

const LINE_END: DimensionPick = { isVertex: true, target: 'vertex:S1:L:end' }
const FREE_POINT: DimensionPick = { isVertex: true, target: 'vertex:S1:P:xy' }
const ORIGIN: DimensionPick = { isVertex: true, target: '@builtin_origin' }
const curve = (id: string, entityKind: string): DimensionPick =>
  ({ isVertex: false, target: `entity:S1:${id}`, entityKind })
const CIRCLE = curve('C', 'circle')
const ARC = curve('A', 'arc')
const ELLIPSE = curve('E', 'ellipse')
const SPLINE = curve('S', 'spline')

type Insert = Extract<Mutation, { type: 'add_constraint' }>

function sketchDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{
      id: 'S1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: structuredClone(ENTITIES),
      initial: structuredClone(INITIAL),
      // The points stay, so only the curve can answer a new value.
      constraints: [
        { id: 'fixL', kind: 'fixed', target: '$L' },
        { id: 'fixP', kind: 'fixed', target: '$P' },
      ],
    }],
  } as unknown as PartDoc
}

/** The ghost for the picks, then the insert the click authors, if any. */
function place(picks: DimensionPick[], cursor: [number, number]) {
  const sketch = unflattenGeometry(INITIAL, ENTITIES)
  useEditorState.setState({
    activeTool: 'dimension',
    activeFeatureId: 'S1',
    activeOriginLocal: [0, 0],
    dimensionPicks: picks,
    dimensionCursorWorld: cursor,
  })
  render(<DimensionPreview featureId="S1" activeFeatureId="S1" sketch={sketch} />).unmount()
  const ghost = spies.linear.mock.calls.at(-1)?.[0].dim as DimLinearRender | undefined

  const mutations: Mutation[] = []
  setSketchCallback('onMutation', m => { mutations.push(m) })
  setSketchCallback('getSketch', () => sketch)
  useSketchEditorStore.getState().finalizeDimensionPlacement([0, 0])
  return { ghost, insert: mutations.find((m): m is Insert => m.type === 'add_constraint') }
}

/** The solved params once the insert is stored with `value`. */
function solveWith(insert: Insert, value: number) {
  const doc = sketchDoc()
  expect(applyAddConstraint(doc, 'S1', insert.kind, insert.targets, value, insert.pos, insert.sign)).toBeTruthy()
  const { sketches } = partDocToSketches(doc.features)
  expect(sketches[0].droppedConstraints).toEqual([])
  const { input, layout } = lowerSketch(sketches[0].sketch)
  const out = decodeOutput(bytes!(encodeInput(input)))
  const solved = Object.fromEntries(layout.map(l => [l.id, [...out.paramsSolved.slice(l.offset, l.offset + l.size)]]))
  const row = (doc.features![0] as SketchFeature).constraints!.at(-1)!
  return { solved, placed: computeConstraintRender(row, unflattenGeometry(solved, ENTITIES)) as DimLinearRender }
}

beforeEach(() => {
  spies.linear.mockClear()
  useSketchUiStore.setState({ pendingDialog: null })
})

afterEach(() => {
  setSketchCallback('onMutation', null)
  setSketchCallback('getSketch', null)
})

describe.skipIf(!bytes)('a distance between a point and a round curve', () => {
  // Every cursor sits in a diagonal corner of the two points' box, the region
  // of the direct distance.
  const pairs: [string, DimensionPick, DimensionPick, string, [number, number], [number, number], number][] = [
    ['a line end and a circle', LINE_END, CIRCLE, 'C', [10, 0], [30, 20], 5],
    ['a free point and a circle', FREE_POINT, CIRCLE, 'C', [10, 0], [30, 20], 5],
    ['the origin and a circle', ORIGIN, CIRCLE, 'C', [0, 0], [30, 20], Math.hypot(13, 4)],
    ['a line end and an arc', LINE_END, ARC, 'A', [10, 0], [30, 20], Math.hypot(15, 5)],
    ['a free point and an arc', FREE_POINT, ARC, 'A', [10, 0], [30, 20], Math.hypot(15, 5)],
    ['a line end and an ellipse', LINE_END, ELLIPSE, 'E', [10, 0], [30, 20], 12],
  ]
  const cases = pairs.flatMap(([name, point, round, id, from, cursor, distance]) => [
    { name: `${name}, point first`, picks: [point, round], id, from, cursor, distance },
    { name: `${name}, curve first`, picks: [round, point], id, from, cursor, distance },
  ])

  it.each(cases)('$name', ({ picks, id, from, cursor, distance }) => {
    const { ghost, insert } = place(picks, cursor)
    expect(ghost?.dimKind).toBe('point_distance')
    expect(ghost!.value).toBeCloseTo(distance, 9)
    expect(insert?.kind).toBe('point_distance')
    expect(insert!.targets).toContain(`vertex:S1:${id}:center`)
    expect(insert!.value).toBeCloseTo(distance, 9)

    // As placed, nothing moves and the stored dimension is the ghost.
    const kept = solveWith(insert!, insert!.value as number)
    expect(kept.solved[id][0]).toBeCloseTo(INITIAL[id][0], 5)
    expect(kept.solved[id][1]).toBeCloseTo(INITIAL[id][1], 5)
    expect(kept.placed.p1[0]).toBeCloseTo(ghost!.p1[0], 5)
    expect(kept.placed.p2[1]).toBeCloseTo(ghost!.p2[1], 5)

    // A typed value is the distance from the point to the centre.
    const { solved } = solveWith(insert!, distance + 2)
    expect(Math.hypot(solved[id][0] - from[0], solved[id][1] - from[1])).toBeCloseTo(distance + 2, 5)
  })

  it('takes the horizontal distance to the centre above the two points', () => {
    const { ghost, insert } = place([CIRCLE, LINE_END], [11, 20])
    expect(ghost).toMatchObject({ dimKind: 'point_distance_x', value: 3 })
    expect(insert).toMatchObject({ kind: 'point_distance_x', value: 3 })
    expect(solveWith(insert!, 6).solved.C[0]).toBeCloseTo(16, 5)
  })

  // The command authors a row too, from a selection instead of dimension picks.
  const commands = (['point_distance', 'point_distance_x', 'point_distance_y'] as const).flatMap(kind =>
    [CIRCLE, ARC, ELLIPSE].flatMap(round => [
      { kind, round, order: 'point first', picks: [LINE_END, round] },
      { kind, round, order: 'curve first', picks: [round, LINE_END] },
    ]))

  it.each(commands)('apply_$kind, $round.entityKind, $order', ({ kind, round, picks }) => {
    const mutations: Mutation[] = []
    setSketchCallback('onMutation', m => { mutations.push(m) })
    setSketchCallback('getSketch', () => unflattenGeometry(INITIAL, ENTITIES))
    const store = useSketchEditorStore.getState()
    store.setActiveFeatureId('S1')
    store.setEntityKindMap(Object.fromEntries(ENTITIES.map(e => [`entity:S1:${e.id}`, e.kind])))
    store.clearNormalSelection()
    for (const pick of picks) store.toggleNormalSelection(pick.target)
    expect(useSketchEditorStore.getState().applyConstraint(kind)).toBeNull()

    const insert = mutations.find((m): m is Insert => m.type === 'add_constraint')!
    expect(insert.kind).toBe(kind)
    expect(insert.targets).toEqual(picks.map(p => p === round ? `${p.target.replace('entity:', 'vertex:')}:center` : p.target))
    const [x, y] = solveWith(insert, 17).solved[round.target.split(':')[2]]
    const measured = { point_distance: Math.hypot(x - 10, y), point_distance_x: Math.abs(x - 10), point_distance_y: Math.abs(y) }
    expect(measured[kind]).toBeCloseTo(17, 5)
  })

  it('offers nothing between a point and a spline, which has no centre', () => {
    for (const picks of [[LINE_END, SPLINE], [SPLINE, LINE_END]]) {
      expect(place(picks, [30, 20])).toEqual({ ghost: undefined, insert: undefined })
    }
  })
})
