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

  it('records nothing when timing is off', () => {
    const base = baseBuild()
    build(
      { features: labelAppendEdit(features(3), 1) },
      { prevState: base._build_state, pickBoundary: 1 },
      deps(),
    )
    expect(stopPhaseTiming().size).toBe(0)
  })
})
