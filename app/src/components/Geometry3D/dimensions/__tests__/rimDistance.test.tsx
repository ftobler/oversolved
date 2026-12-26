import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import type { DimLinearRender, Mutation, PartDoc, SketchFeature } from '@/types/cad'

/**
 * What is picked is what is measured: a whole circle or arc at its rim, an arc
 * as its full circle, and the centre only where the centre point is picked. The
 * ghost, the dimension the click stores and the solved geometry all read the
 * same number, whichever is picked first. Real resolver, applier and Rust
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
import { NO_RIM_GAP, POINT_AT_CENTER } from '@/utils/geometry/dimensionPlacementRegion'
import { computeConstraintRender, unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { lowerSketch } from '@/wasm-kernel/lowerSketch'
import { encodeInput, decodeOutput } from '@/wasm-kernel/codec'
import { partDocToSketches } from '@/wasm-kernel/partDocToSketches'

const bytes = loadSolver()

const KINDS: Record<string, string> = {
  L: 'line', P: 'point', C: 'circle', A: 'arc', B: 'arc', N: 'circle', Q: 'circle', K: 'circle',
  M: 'circle', I: 'circle', O: 'circle', X: 'circle', T: 'circle', E: 'ellipse', S: 'spline',
}
const ENTITIES = Object.entries(KINDS).map(([id, kind]) => ({ id, kind }))
const INITIAL: Record<string, number[]> = {
  L: [0, 0, 10, 0],
  P: [10, 0],
  C: [13, 4, 2],
  A: [-5, 5, 2, 0, 90],  // turned away from L, P and the origin
  B: [20, 10, 3, 180, 270],  // turned towards P
  N: [10, -1, 4],  // around P
  Q: [5, -6, 2],
  K: [30, 0, 3],
  M: [30, 8, 2],  // beside K
  I: [31, 0, 1],  // inside K
  O: [30, 0, 1.5],  // concentric with K
  X: [33, 0, 2],  // crossing K
  T: [5, 1, 2],  // cut by L
  E: [10, -12, 4, 2, 30],
  S: [0, 8, 1, 9, 2, 9, 3, 8],
}

const vertex = (id: string, key: string): DimensionPick => ({ isVertex: true, target: `vertex:S1:${id}:${key}` })
const whole = (id: string): DimensionPick => ({ isVertex: false, target: `entity:S1:${id}`, entityKind: KINDS[id] })
const ORIGIN: DimensionPick = { isVertex: true, target: '@builtin_origin' }
const LINE_END = vertex('L', 'end')

type Insert = Extract<Mutation, { type: 'add_constraint' }>

function sketchDoc(held: string): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{
      id: 'S1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: structuredClone(ENTITIES),
      initial: structuredClone(INITIAL),
      // One operand stays, so only the other can answer a new value.
      constraints: [{ id: 'held', kind: 'fixed', target: `$${held}` }],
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
  const messages: string[] = []
  setSketchCallback('onMutation', m => { mutations.push(m) })
  setSketchCallback('getSketch', () => sketch)
  setSketchCallback('showMessage', m => { messages.push(m.message) })
  useSketchEditorStore.getState().finalizeDimensionPlacement([0, 0])
  return { ghost, messages, insert: mutations.find((m): m is Insert => m.type === 'add_constraint') }
}

/** The solved params once the insert is stored with `value`. With `resize` the
 *  solve is written back first, as the editor does, and a radius is set then. */
function solveWith(insert: Insert, value: number, held: string, resize?: [string, number]) {
  const doc = sketchDoc(held)
  expect(applyAddConstraint(doc, 'S1', insert.kind, insert.targets, value, insert.pos, insert.sign)).toBeTruthy()
  const row = (doc.features![0] as SketchFeature).constraints!.at(-1)!
  const solve = () => {
    const { sketches } = partDocToSketches(doc.features)
    expect(sketches[0].droppedConstraints).toEqual([])
    const { input, layout } = lowerSketch(sketches[0].sketch)
    const out = decodeOutput(bytes!(encodeInput(input)))
    return Object.fromEntries(layout.map(l => [l.id, [...out.paramsSolved.slice(l.offset, l.offset + l.size)]]))
  }
  let solved = solve()
  if (resize) {
    (doc.features![0] as SketchFeature).initial = solved
    expect(applyAddConstraint(doc, 'S1', 'radius', [`entity:S1:${resize[0]}`], resize[1])).toBeTruthy()
    solved = solve()
  }
  return { solved, placed: computeConstraintRender(row, unflattenGeometry(solved, ENTITIES)) as DimLinearRender }
}

beforeEach(() => {
  spies.linear.mockClear()
  useSketchUiStore.setState({ pendingDialog: null })
})

afterEach(() => {
  setSketchCallback('onMutation', null)
  setSketchCallback('getSketch', null)
  setSketchCallback('showMessage', null)
})

/** The gap as a reader would measure it, from the solved params alone. */
type Measure = (p: Record<string, number[]>) => number
const between = (a: number[], b: number[]) => Math.hypot(b[0] - a[0], b[1] - a[1])

interface Case {
  name: string
  picks: [DimensionPick, DimensionPick]
  kind: 'point_distance' | 'line_distance'
  held: string
  moves: string
  gap: number
  measure: Measure
}
const pairs: Case[] = [
  { name: 'a line end and a circle', picks: [LINE_END, whole('C')], kind: 'point_distance', held: 'L', moves: 'C',
    gap: 3, measure: p => between([10, 0], p.C) - p.C[2] },
  { name: 'a free point and a circle', picks: [vertex('P', 'xy'), whole('C')], kind: 'point_distance', held: 'P', moves: 'C',
    gap: 3, measure: p => between(p.P, p.C) - p.C[2] },
  { name: 'the origin and a circle', picks: [ORIGIN, whole('C')], kind: 'point_distance', held: 'P', moves: 'C',
    gap: Math.hypot(13, 4) - 2, measure: p => between([0, 0], p.C) - p.C[2] },
  { name: 'a point and the back of an arc', picks: [LINE_END, whole('A')], kind: 'point_distance', held: 'L', moves: 'A',
    gap: Math.hypot(15, 5) - 2, measure: p => between([10, 0], p.A) - p.A[2] },
  { name: 'a point and the front of an arc', picks: [LINE_END, whole('B')], kind: 'point_distance', held: 'L', moves: 'B',
    gap: Math.hypot(10, 10) - 3, measure: p => between([10, 0], p.B) - p.B[2] },
  { name: 'a point inside a circle', picks: [LINE_END, whole('N')], kind: 'point_distance', held: 'L', moves: 'N',
    gap: 3, measure: p => p.N[2] - between([10, 0], p.N) },
  { name: 'a center point and a circle', picks: [vertex('K', 'center'), whole('M')], kind: 'point_distance', held: 'K', moves: 'M',
    gap: 6, measure: p => between(p.K, p.M) - p.M[2] },
  { name: 'a line and a circle on its left', picks: [whole('L'), whole('C')], kind: 'line_distance', held: 'L', moves: 'C',
    gap: 2, measure: p => p.C[1] - p.C[2] },
  { name: 'a line and a circle on its right', picks: [whole('L'), whole('Q')], kind: 'line_distance', held: 'L', moves: 'Q',
    gap: 4, measure: p => -p.Q[1] - p.Q[2] },
  { name: 'a line and the back of an arc', picks: [whole('L'), whole('A')], kind: 'line_distance', held: 'L', moves: 'A',
    gap: 3, measure: p => p.A[1] - p.A[2] },
  { name: 'two circles beside each other', picks: [whole('K'), whole('M')], kind: 'point_distance', held: 'K', moves: 'M',
    gap: 3, measure: p => between(p.K, p.M) - p.K[2] - p.M[2] },
  { name: 'a circle and an arc', picks: [whole('K'), whole('B')], kind: 'point_distance', held: 'K', moves: 'B',
    gap: Math.hypot(10, 10) - 6, measure: p => between(p.K, p.B) - p.K[2] - p.B[2] },
  { name: 'a circle inside another', picks: [whole('K'), whole('I')], kind: 'point_distance', held: 'K', moves: 'I',
    gap: 1, measure: p => p.K[2] - p.I[2] - between(p.K, p.I) },
]
const cases = pairs.flatMap(c => [c, { ...c, name: `${c.name}, picked in reverse`, picks: [c.picks[1], c.picks[0]] as Case['picks'] }])

describe.skipIf(!bytes)('a distance to a whole circle or arc', () => {
  it.each(cases)('$name', ({ picks, kind, held, moves, gap, measure }) => {
    // Straight above the pair: the shortest way to a rim leaves the cursor no axis to pick.
    const { ghost, insert } = place(picks, [12, 40])
    expect(ghost?.dimKind).toBe(kind)
    expect(ghost!.value).toBeCloseTo(gap, 9)
    expect(Math.hypot(ghost!.p2[0] - ghost!.p1[0], ghost!.p2[1] - ghost!.p1[1])).toBeCloseTo(gap, 9)
    expect(insert).toMatchObject({ kind, sign: expect.any(Number) as number })
    expect([...insert!.targets].sort()).toEqual(picks.map(p => p.target).sort())
    expect(insert!.value).toBeCloseTo(gap, 9)

    // One end of the drawn gap is on the measured circle, inside an arc's sweep or not.
    const [cx, cy, r] = INITIAL[moves]
    const onRim = [ghost!.p1, ghost!.p2].map(p => Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r))
    expect(Math.min(...onRim)).toBeCloseTo(0, 9)

    // As placed, nothing moves and the stored dimension is the ghost.
    const kept = solveWith(insert!, insert!.value as number, held)
    INITIAL[moves].forEach((v, i) => expect(kept.solved[moves][i]).toBeCloseTo(v, 5))
    for (const end of ['p1', 'p2'] as const) {
      expect(kept.placed[end][0]).toBeCloseTo(ghost![end][0], 5)
      expect(kept.placed[end][1]).toBeCloseTo(ghost![end][1], 5)
    }

    // Moving answers every one of these, so the radius stays. Inside a circle a
    // three times larger gap has no room.
    const inside = insert!.kind === 'point_distance' && insert!.sign === -1
    for (const typed of [gap * 0.6, gap * 1.2, ...(inside ? [] : [gap * 3])]) {
      const { solved, placed } = solveWith(insert!, typed, held)
      expect(measure(solved)).toBeCloseTo(typed, 5)
      expect(solved[moves][2]).toBeCloseTo(r, 9)
      expect(Math.hypot(placed.p2[0] - placed.p1[0], placed.p2[1] - placed.p1[1])).toBeCloseTo(typed, 5)
    }

    // The gap is held, not the centre: another radius moves the curve.
    const resized = solveWith(insert!, gap * 0.6, held, [moves, r * 0.9]).solved
    expect(resized[moves][2]).toBeCloseTo(r * 0.9, 5)
    expect(measure(resized)).toBeCloseTo(gap * 0.6, 5)
  })

  it('takes the difference of the radii where two circles share a center', () => {
    for (const picks of [[whole('K'), whole('O')], [whole('O'), whole('K')]]) {
      const { ghost, insert } = place(picks, [30, 40])
      expect(ghost).toMatchObject({ dimKind: 'radius_difference', value: 1.5 })
      expect(insert).toMatchObject({ kind: 'radius_difference', value: 1.5 })
    }
  })

  it('takes the horizontal distance between two points, a center included', () => {
    const { insert } = place([vertex('C', 'center'), LINE_END], [11, 20])
    expect(insert).toMatchObject({ kind: 'point_distance_x', value: 3 })
    expect(solveWith(insert!, 6, 'L').solved.C[0]).toBeCloseTo(16, 5)
  })

  it.each([
    ['two circles that cross', whole('K'), whole('X'), NO_RIM_GAP],
    ['a line that cuts a circle', whole('L'), whole('T'), NO_RIM_GAP],
    ['a point on the circle', vertex('A', 'start'), whole('A'), NO_RIM_GAP],
    ['the center point of the circle', vertex('C', 'center'), whole('C'), POINT_AT_CENTER],
  ])('says why %s have no gap', (_name, a, b, message) => {
    for (const picks of [[a, b], [b, a]]) {
      expect(place(picks, [30, 20])).toEqual({ ghost: undefined, insert: undefined, messages: [message] })
    }
  })

  it.each(['E', 'S'])('offers nothing for a whole %s', id => {
    for (const other of [LINE_END, whole('L'), whole('C')]) {
      for (const picks of [[other, whole(id)], [whole(id), other]]) {
        expect(place(picks, [30, 20])).toEqual({ ghost: undefined, insert: undefined, messages: [] })
      }
    }
  })
})

describe.skipIf(!bytes)('the distance commands', () => {
  // What the command answers for the picks, and the row it authors.
  function command(kind: string, picks: DimensionPick[]) {
    const mutations: Mutation[] = []
    setSketchCallback('onMutation', m => { mutations.push(m) })
    setSketchCallback('getSketch', () => unflattenGeometry(INITIAL, ENTITIES))
    const store = useSketchEditorStore.getState()
    store.setActiveFeatureId('S1')
    store.setEntityKindMap(Object.fromEntries(ENTITIES.map(e => [`entity:S1:${e.id}`, e.kind])))
    store.clearNormalSelection()
    for (const pick of picks) store.toggleNormalSelection(pick.target)
    const reason = useSketchEditorStore.getState().applyConstraint(kind)
    return { reason, insert: mutations.find((m): m is Insert => m.type === 'add_constraint') }
  }

  it.each(['C', 'A', 'N'])('apply_point_distance measures %s at its rim, on the drawn side', id => {
    for (const picks of [[LINE_END, whole(id)], [whole(id), LINE_END]]) {
      const { reason, insert } = command('point_distance', picks)
      expect(reason).toBeNull()
      expect(insert!.targets).toEqual(picks.map(p => p.target))
      const c = solveWith(insert!, 2, 'L').solved[id]
      expect((id === 'N' ? -1 : 1) * (between([10, 0], c) - c[2])).toBeCloseTo(2, 5)
    }
  })

  it.each([
    ['point_distance_x', 'C', 'A horizontal or vertical distance needs two points; use the center of a circle or arc.'],
    ['point_distance_y', 'A', 'A horizontal or vertical distance needs two points; use the center of a circle or arc.'],
    ['point_distance', 'E', 'A distance cannot be measured to a whole ellipse or spline; use one of its points.'],
    ['line_distance', 'S', 'A distance cannot be measured to a whole ellipse or spline; use one of its points.'],
  ])('apply_%s refuses a whole %s', (kind, id, sentence) => {
    const other = kind === 'line_distance' ? whole('L') : LINE_END
    for (const picks of [[other, whole(id)], [whole(id), other]]) {
      expect(command(kind, picks)).toEqual({ reason: sentence, insert: undefined })
    }
  })
})
