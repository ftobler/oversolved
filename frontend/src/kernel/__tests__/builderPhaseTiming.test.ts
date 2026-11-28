// `build()` charges its own phases through occ/phaseTimer.ts: restore, the
// feature loop, registration, checkpoints, the final render, the pick world and
// the post-loop checkpoint pass. The timer is off in production, so the off
// state must stay a pure pass-through; the on state is what the build bench
// reads. Pure: fake deps, no OCC.

import { describe, it, expect, afterEach } from 'vitest'
import { build, type FeatureResult } from '../builder'
import { makeDeps, labelAppendEdit, type BenchFeature } from '../builderTestUtils'
import { barePart } from '../features/shared/partResolution'
import { startPhaseTiming, stopPhaseTiming } from '../occ/phaseTimer'
import type { OccHandle } from '../occ/handleTable'
import type { BuildState } from '../types3d'

const features = (n: number): Array<BenchFeature> =>
  Array.from({ length: n }, (_, i) => ({ id: `f${i}`, kind: 'sketch', label: `Feature ${i}` }))

/** f0 mints one shaped body; the rest leave the store untouched. */
function deps() {
  return makeDeps({
    trySolveFeature: (feature, _repo, partStore): FeatureResult => {
      if (feature.id === 'f0') {
        partStore.body_f0 = { ...barePart('body_f0', 'f0'), shape: 1 as OccHandle }
      }
      return { status: 'ok' }
    },
    copyPartShape: (shape) => shape,
  })
}

function baseBuild() {
  return build({ features: features(3) }, {}, deps())
}

/** The state without the per-feature solve_ms stamps, which differ by nature. */
function withoutSolveTimings(state: BuildState): unknown {
  return {
    ...state,
    checkpoints: Object.fromEntries(Object.entries(state.checkpoints).map(([fid, checkpoint]) => {
      const { solve_ms: _ms, ...result } = checkpoint.result as Record<string, unknown>
      void _ms
      return [fid, { ...checkpoint, result }]
    })),
  }
}

afterEach(() => {
  stopPhaseTiming()
})

describe('build phase timing', () => {
  it('reports every build phase for one edit with a pick boundary', () => {
    const base = baseBuild()
    startPhaseTiming()
    build(
      { features: labelAppendEdit(features(3), 1) },
      { prevState: base._build_state, pickBoundary: 1 },
      deps(),
    )
    const totals = stopPhaseTiming()

    // The edit dirties f1, so two features run, one clean prefix is restored,
    // and the pick boundary reaches back into that prefix.
    expect(totals.get('build.restore.repo')?.calls).toBe(1)
    expect(totals.get('build.restore.copy')?.calls).toBe(1)
    expect(totals.get('build.feature')?.calls).toBe(2)
    expect(totals.get('build.register')?.calls).toBe(2)
    expect(totals.get('build.checkpoint')?.calls).toBe(2)
    expect(totals.get('build.render')?.calls).toBe(1)
    expect(totals.get('build.pick')?.calls).toBe(1)
    expect(totals.get('build.cpRegister')?.calls).toBe(1)
  })

  it('records nothing when timing is off, and builds the same state as when on', () => {
    const base = baseBuild()
    const spec = { features: labelAppendEdit(features(3), 1) }
    const options = { prevState: base._build_state, pickBoundary: 1 }

    startPhaseTiming()
    const timed = build(spec, options, deps())
    const totals = stopPhaseTiming()
    const untimed = build(spec, options, deps())
    // The off run leaves the sink empty; the on run charged the dirty tail.
    expect(stopPhaseTiming().size).toBe(0)
    expect(totals.get('build.feature')?.calls).toBe(2)

    // Only the wall-clock stamps may differ: instrumentation must not change
    // what the build produces.
    expect(withoutSolveTimings(timed._build_state)).toEqual(withoutSolveTimings(untimed._build_state))
  })
})
