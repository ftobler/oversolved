// @vitest-environment node
//
// The reported gridfinity and tea_cup failures: a bare builtin name in an
// add_plane definition used to pass the step and throw `plane not found` at the
// solve, and every plane offset from that one cascaded. These run the chain
// through the headless drive, so the boundary and the plane leaf are pinned
// together and a regression cannot hide behind either half.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, seedBuiltins } from '../headlessOps'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { nonSketchProblems } from './buildProblems'
import type { ScriptStep } from '../scriptRunner'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}

const ready = oc && solveBytes

function emptyDoc(): PartDoc {
  return seedBuiltins({ version: 1, kind: 'part', features: [] } as PartDoc)
}

function step(mutation: Record<string, unknown>): ScriptStep {
  return { mutation } as ScriptStep
}

function close(actual: number[] | undefined, expected: number[]): void {
  expect(actual, 'frame vector missing').toBeDefined()
  actual!.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 5))
}

describe.skipIf(!ready)('a bare builtin plane name in the drive (real OCC)', () => {
  it('carries a sketch and an extrude on an offset from bare Right, matching the builtin ref', async () => {
    const run = await runHeadless({
      doc: emptyDoc(),
      steps: [
        step({ type: 'add_sketch', featureId: 'sk1', plane: 'Front' }),
        step({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [20, 20] }),
        step({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 4, operation: 'new' }),
        step({
          type: 'add_plane', featureId: 'pl1', label: 'Bare right',
          definition: { mode: 'offset', plane: 'Right', offset: 21 },
        }),
        step({
          type: 'add_plane', featureId: 'pl2', label: 'Explicit right',
          definition: { mode: 'offset', plane: '@builtin_plane_right', offset: 21 },
        }),
        step({ type: 'add_sketch', featureId: 'sk2', label: 'On plane', plane: '@pl1' }),
        step({ type: 'add_rect', featureId: 'sk2', p0: [-4, -4], p1: [4, 4] }),
        step({ type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk2', distance: 3, operation: 'new' }),
      ],
    })
    expect(run.ok).toBe(true)
    expect(nonSketchProblems(run.features), 'no feature reports an exception').toEqual([])

    const bare = run.frames?.pl1
    const explicit = run.frames?.pl2
    expect(bare, 'the bare-name plane frame is in the reply').toBeDefined()
    expect(explicit, 'the builtin-ref plane frame is in the reply').toBeDefined()
    close(bare!.origin, [21, 0, 0])
    close(bare!.origin, explicit!.origin)
    close(bare!.x_axis, explicit!.x_axis)
    close(bare!.y_axis, explicit!.y_axis)
    close(bare!.normal, explicit!.normal)

    const extrude = run.featureDeltas?.find(row => row.id === 'ex2')
    expect(extrude, 'the boss on the bare-name plane measured').toBeDefined()
    expect(extrude!.volume).toBeGreaterThan(0)
  }, 240_000)

  it('pins an offset from bare Top at 8.5 and builds the extrude on it', async () => {
    const run = await runHeadless({
      doc: emptyDoc(),
      steps: [
        step({
          type: 'add_plane', featureId: 'pl1', label: 'Bare top',
          definition: { mode: 'offset', plane: 'Top', offset: 8.5 },
        }),
        step({ type: 'add_sketch', featureId: 'sk1', plane: '@pl1' }),
        step({ type: 'add_rect', featureId: 'sk1', p0: [-5, -5], p1: [5, 5] }),
        step({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 2, operation: 'new' }),
      ],
    })
    expect(run.ok).toBe(true)
    expect(nonSketchProblems(run.features), 'the tea-cup offset chain solves clean').toEqual([])
    const frame = run.frames?.pl1
    expect(frame, 'the plane frame is in the reply').toBeDefined()
    close(frame!.origin, [0, 8.5, 0])
    close(frame!.normal, [0, 1, 0])
    const extrude = run.featureDeltas?.find(row => row.id === 'ex1')
    expect(extrude, 'the extrude on the bare-name plane measured').toBeDefined()
    expect(extrude!.volume).toBeGreaterThan(0)
  }, 240_000)

  it('revolves about a plane pick, bare name and builtin ref alike', async () => {
    // A plane is an axis: Top is world Y through the origin, so the rectangle
    // x in [10, 20], y in [0, 30] on Front revolves into a tube.
    const run = await runHeadless({
      doc: emptyDoc(),
      steps: [
        step({ type: 'add_sketch', featureId: 'sk1', plane: 'Front' }),
        step({ type: 'add_rect', featureId: 'sk1', p0: [10, 0], p1: [20, 30] }),
        step({ type: 'add_revolve', featureId: 'rev1', sketchQuery: '$sk1', angle: 360, axis: 'Top', operation: 'new' }),
        step({
          type: 'add_revolve', featureId: 'rev2', sketchQuery: '$sk1', angle: 360,
          axis: '@builtin_plane_top', operation: 'new',
        }),
      ],
    })
    expect(run.ok).toBe(true)
    expect(nonSketchProblems(run.features), 'both plane-axis revolves solve clean').toEqual([])
    const expected = Math.PI * (20 * 20 - 10 * 10) * 30
    for (const id of ['rev1', 'rev2']) {
      const delta = run.featureDeltas?.find(row => row.id === id)
      expect(delta, `${id} measured`).toBeDefined()
      // Each revolve adds one tube; `volume` is cumulative, so the step's own
      // contribution is volumeDelta.
      expect(delta!.volumeDelta, id).toBeCloseTo(expected, 3)
    }
  }, 240_000)

  it('refuses the world-axis letter y and names the plane that gives it', async () => {
    const run = await runHeadless({
      doc: emptyDoc(),
      steps: [
        step({ type: 'add_sketch', featureId: 'sk1', plane: 'Front' }),
        step({ type: 'add_revolve', featureId: 'rev1', sketchQuery: '$sk1', angle: 360, axis: 'y' }),
      ],
    })
    expect(run.ok).toBe(false)
    expect(run.outcome.steps[1].error?.message).toContain(
      'on an axis field a plane stands in: Right is X, Top is Y, Front is Z',
    )
  }, 240_000)
})
