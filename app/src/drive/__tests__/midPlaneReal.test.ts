// @vitest-environment node
//
// The `mid_plane` mode through the headless drive: two offset planes and the
// plane halfway between them, then a `measure` of the frame the reply serves.
// The second ref is `plane2`, and a bad one is refused under that field name
// rather than the generic `plane` wording.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, measureHeadless, seedBuiltins } from '../headlessOps'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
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

function offsetPlane(featureId: string, offset: number): ScriptStep {
  return step({
    type: 'add_plane', featureId, label: featureId,
    definition: { mode: 'offset', plane: '@builtin_plane_front', offset },
  })
}

describe.skipIf(!ready)('mid_plane through the headless drive (real OCC)', () => {
  it('halfways two offset planes and measures its frame', async () => {
    const run = await runHeadless({
      doc: emptyDoc(),
      steps: [
        offsetPlane('plLow', 10),
        offsetPlane('plHigh', 30),
        step({
          type: 'add_plane', featureId: 'plMid', label: 'Mid',
          definition: { mode: 'mid_plane', plane: '@plLow', plane2: '@plHigh' },
        }),
      ],
    })
    expect(run.ok).toBe(true)
    expect(run.outcome.steps[2].ok).toBe(true)

    const measured = await measureHeadless(run.doc!)
    expect(measured, 'the kernel measured the document').not.toBeNull()
    const frame = measured!.frames.plMid
    expect(frame, 'the mid plane frame is in the measure reply').toBeDefined()
    expect(frame!.origin[2]).toBeCloseTo(20, 6)
    frame!.normal.forEach((value, index) => expect(value).toBeCloseTo([0, 0, 1][index], 6))
    frame!.x_axis.forEach((value, index) => expect(value).toBeCloseTo([1, 0, 0][index], 6))
    frame!.y_axis.forEach((value, index) => expect(value).toBeCloseTo([0, 1, 0][index], 6))
  }, 240_000)

  it('refuses a bad second ref by its own field name', async () => {
    const run = await runHeadless({
      doc: emptyDoc(),
      steps: [step({
        type: 'add_plane', featureId: 'plMid',
        definition: { mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@nope' },
      })],
    })
    expect(run.ok).toBe(false)
    expect(run.outcome.steps[0].error?.message).toContain('plane2 "@nope"')
  }, 240_000)

  it('turns the two-plane frame with the shared rotation field', async () => {
    const run = await runHeadless({
      doc: emptyDoc(),
      steps: [
        offsetPlane('plLow', 10),
        offsetPlane('plHigh', 30),
        step({
          type: 'add_plane', featureId: 'plMid', label: 'Mid',
          definition: {
            mode: 'mid_plane', plane: '@plLow', plane2: '@plHigh', rotation: 90,
          },
        }),
      ],
    })
    expect(run.ok).toBe(true)
    const measured = await measureHeadless(run.doc!)
    const frame = measured!.frames.plMid
    expect(frame!.origin[2]).toBeCloseTo(20, 6)
    frame!.x_axis.forEach((value, index) => expect(value).toBeCloseTo([0, 1, 0][index], 6))
  }, 240_000)
})
