// @vitest-environment node
//
// Two branches of one authored constraint set, on the real Rust solver. Four
// lines close a loop, opposite sides are equal, and one short side is normal to
// its neighbour. Equal opposite sides admit a parallelogram (here a rectangle,
// with L2 = -L0) and a crossed antiparallelogram (a bow tie). The two meet only
// where the short sides have length zero.
//
// The report added `parallel(L2, L0)`. On the parallelogram branch that row is
// locally rank-redundant, yet it removes the whole crossed branch: the row is a
// cross product of the two directions, so it vanishes on the rectangle and is
// clearly non-zero on the bow tie. The second fact pins the mechanism: a solve
// seeded toward the twist, with the parallel held, stays on the parallelogram.
//
// Skips when the gitignored pkg-node solver build is absent (run `just wasm`).

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { SketchFeature } from '@/types/cad'
import { initGlobalRepo } from '@/kernel/query'
import { solveSketch, setSketchSolver, resetSketchSolver } from '@/kernel/features/sketch'
import { loadSolver } from '../loadSolver'
import { lowerSketch, type SketchInput } from '../lowerSketch'
import {
  encodeInput, decodeOutput, Role, Sel, Status, Kind, ConstraintKindCode,
  type FlatInput, type FlatConstraint, type SolverOutput,
} from '../codec'

const bytes = loadSolver()

type Dict = Record<string, unknown>

// A 4x3 loop. The crossed seed is the equal-opposite-sides bow tie whose short
// sides are vertical/horizontal and whose long sides almost close on each other.
const LINE_IDS = ['L0', 'L1', 'L2', 'L3'] as const

const RECT_INITIAL: Record<string, number[]> = {
  L0: [0, 0, 4, 0],
  L1: [4, 0, 4, 3],
  L2: [4, 3, 0, 3],
  L3: [0, 3, 0, 0],
}

// L0 = (-1.12, -3.84), L1 = (0, 3), L2 = (4, 0), L3 = (-2.88, 0.84).
// Lengths are 4/3/4/3 and L1 . L2 = 0, so every base row is satisfied while
// L2 is NOT parallel to L0.
const CROSSED_INITIAL: Record<string, number[]> = {
  L0: [0, 0, -1.12, -3.84],
  L1: [-1.12, -3.84, -1.12, -0.84],
  L2: [-1.12, -0.84, 2.88, -0.84],
  L3: [2.88, -0.84, 0, 0],
}

function point(entity: string, which: 'start' | 'end'): Dict {
  return { entity, point: which }
}

/** The base constraint set. The origin coincident plus four corner joins are
 *  the five closing coincidents; the two equalities and the normal are the rest. */
function baseConstraints(includeParallel = false, holdParallel = false, partDocStyle = false): Dict[] {
  const out: Dict[] = [
    {
      id: 'c_origin', kind: 'coincident', a: point('L0', 'start'),
      // The live-doc lowering resolves the origin query, not an external_xy dict.
      b: partDocStyle ? '@builtin_origin' : { external_xy: [0, 0] },
    },
    { id: 'c_j1', kind: 'coincident', a: point('L0', 'end'), b: point('L1', 'start') },
    { id: 'c_j2', kind: 'coincident', a: point('L1', 'end'), b: point('L2', 'start') },
    { id: 'c_j3', kind: 'coincident', a: point('L2', 'end'), b: point('L3', 'start') },
    { id: 'c_j4', kind: 'coincident', a: point('L3', 'end'), b: point('L0', 'start') },
    { id: 'c_eq13', kind: 'equal_length', a: { entity: 'L1' }, b: { entity: 'L3' } },
    { id: 'c_eq02', kind: 'equal_length', a: { entity: 'L2' }, b: { entity: 'L0' } },
    { id: 'c_norm', kind: 'normal', a: { entity: 'L2' }, b: { entity: 'L1' } },
  ]
  if (includeParallel) {
    const parallel: Dict = { id: 'c_par', kind: 'parallel', a: { entity: 'L2' }, b: { entity: 'L0' } }
    if (holdParallel) parallel.hold = true
    out.push(parallel)
  }
  return out
}

function sketchFor(initial: Record<string, number[]>, includeParallel = false, holdParallel = false): SketchInput {
  return {
    id: 'sk',
    plane: '@builtin_plane_front',
    entities: LINE_IDS.map(id => ({ id, kind: 'line' })),
    initial,
    constraints: baseConstraints(includeParallel, holdParallel),
  }
}

function solveFlat(input: FlatInput): SolverOutput {
  return decodeOutput(bytes!(encodeInput(input)))
}

/** Solve the base set from one seed and return the miss per authored id. */
function solveBase(initial: Record<string, number[]>): {
  out: SolverOutput
  missById: Map<string, number>
  params: Record<string, number[]>
} {
  const { input, layout, constraintIds } = lowerSketch(sketchFor(initial))
  const out = solveFlat(input)
  const missById = new Map<string, number>()
  const params: Record<string, number[]> = {}
  for (let i = 0; i < constraintIds.length; i++) {
    const id = constraintIds[i]
    if (id !== null) missById.set(id, out.constraintMiss[i])
  }
  for (const l of layout) params[l.id] = out.paramsSolved.slice(l.offset, l.offset + l.size)
  return { out, missById, params }
}

const direction = (p: number[]): [number, number] => [p[2] - p[0], p[3] - p[1]]
const cross = (a: [number, number], b: [number, number]): number => a[0] * b[1] - a[1] * b[0]

/** Measure the parallel row without letting it drive: pin every param to the
 *  seed shape so the solver can only report the row's residual, not move out of
 *  the branch under test. The missing base rows do not matter to this probe;
 *  the wire's `constraintMiss` is read straight off the solved iterate. */
function parallelMiss(initial: Record<string, number[]>): number {
  const entityCount = LINE_IDS.length
  const params = LINE_IDS.flatMap(id => initial[id])
  const flatEntities = LINE_IDS.map((_, i) => ({
    kind: Kind.Line, flags: 0, offset: i * 4, count: 4,
  }))
  const parallel: FlatConstraint = {
    kind: ConstraintKindCode.parallel,
    refs: [
      { role: Role.a, ref: { kind: 'entity', index: 2, point: Sel.absent } },
      { role: Role.b, ref: { kind: 'entity', index: 0, point: Sel.absent } },
    ],
  }
  const input: FlatInput = {
    entities: flatEntities,
    params,
    paramsReference: [...params],
    pinnedMask: new Array(Math.ceil((entityCount * 4) / 8)).fill(0xff),
    equalityPins: [],
    constraints: [parallel],
    seedQuantum: 0,
    options: { dragMode: false, dragAnchors: [], skipStatusPass: false },
  }
  return solveFlat(input).constraintMiss[0]
}

describe.skipIf(!bytes)('one authored set, two real solution branches', () => {
  it('the rectangle and crossed seeds both satisfy every base constraint', () => {
    const rect = solveBase(RECT_INITIAL)
    const crossed = solveBase(CROSSED_INITIAL)

    // Neither seed is rejected: both are settled solutions of the same rows.
    expect(rect.out.overallStatus).not.toBe(Status.overconstrained)
    expect(crossed.out.overallStatus).not.toBe(Status.overconstrained)
    expect(rect.out.diagnostics.residualNorm).toBeLessThan(1e-6)
    expect(crossed.out.diagnostics.residualNorm).toBeLessThan(1e-6)

    for (const { missById } of [rect, crossed]) {
      // The wire miss is a fraction of sketch scale, so a satisfied row reads
      // at the verdict floor on both branches.
      for (const [id, miss] of missById) {
        expect(miss, `${id} on branch`).toBeLessThan(1e-7)
      }
    }

    // The branches are genuinely different: L2 = -L0 on the rectangle, while
    // the crossed seed keeps a bow-tie L0 direction.
    expect(cross(direction(rect.params.L2), direction(rect.params.L0))).toBeCloseTo(0, 6)
    expect(Math.abs(cross(direction(crossed.params.L2), direction(crossed.params.L0)))).toBeGreaterThan(1)
  })

  it('a parallel row separates the branches by its wire residual', () => {
    const rectMiss = parallelMiss(RECT_INITIAL)
    const crossedMiss = parallelMiss(CROSSED_INITIAL)
    expect(rectMiss).toBeLessThan(1e-7)
    expect(crossedMiss).toBeGreaterThan(1e-3)
  })
})

describe.skipIf(!bytes)('a held parallel keeps a twist seed on the parallelogram branch', () => {
  beforeAll(() => resetSketchSolver())
  afterAll(() => resetSketchSolver())

  it('solves a crossed seed to L2 = -L0 when the authored parallel row is present', () => {
    setSketchSolver(bytes!)
    const feature: SketchFeature = {
      id: 'sk',
      kind: 'sketch',
      plane: '@builtin_plane_front',
      entities: LINE_IDS.map(id => ({ id, kind: 'line' as const })),
      initial: CROSSED_INITIAL,
      constraints: baseConstraints(true, true, true),
    } as unknown as SketchFeature
    const out = solveSketch(
      feature as unknown as Dict,
      initGlobalRepo(),
      {},
    )
    const l0 = out.geometry!.L0
    const l2 = out.geometry!.L2
    expect(out.dropped_constraints ?? []).toEqual([])
    // The authored parallel row, not its hold flag, removes the crossed branch:
    // a twist seed settles on the rectangle, its long sides pointing opposite.
    const d0 = direction(l0)
    const d2 = direction(l2)
    expect(cross(d2, d0)).toBeCloseTo(0, 4)
    expect((d2[0] * d0[0] + d2[1] * d0[1]) / (Math.hypot(...d2) * Math.hypot(...d0))).toBeCloseTo(-1, 4)
  })
})
