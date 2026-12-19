// @vitest-environment node
//
// The boolean soundness gate's material law on real OCC geometry.
//
// A fuse obeys inclusion and exclusion: V(target + tool) = V(target) +
// V(tool) - V(target and tool), and a cut is V(target - tool) = V(target) -
// V(target and tool). The old bounds only said a fuse is at least its largest
// operand and at most the operand sum, which admits any loss up to the whole
// smaller operand (bugreports/20261213_1722_revolve_fails_while_succeeding.md:
// two touching solids lost 1.48 mm3 and still built ok). The law is tested
// through the real gate (booleanWithDiff) and through its seam that takes a
// result handle, so a stubbed result can be judged without a mocked kernel.
//
// Skips when the OCC build is absent, like the other *Real gates.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { booleanResultProblem, booleanWithDiff, booleanWithDiffMany, volumeOf } from '../booleans'
import { startPhaseTiming, stopPhaseTiming } from '../phaseTimer'
import { makeBoxAt } from '../primitives'
import type { OccShape } from '../occTypes'
import type { Vec3 } from '../primitives'

const oc = await loadOcc()

describe.skipIf(!oc)('the boolean material law (real OCC)', () => {
  const box = (scope: DisposeScope, at: Vec3, dx = 10, dy = 10, dz = 10): OccShape =>
    makeBoxAt(oc!, scope, at, dx, dy, dz)

  it('fuses two disjoint boxes to the exact sum', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [12, 0, 0])
      const result = booleanWithDiff(oc!, scope, target, tool, 'fuse')
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(2000, 6)
    } finally {
      scope.dispose()
    }
  })

  it('fuses two boxes sharing a face to the exact sum', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [10, 0, 0])
      const result = booleanWithDiff(oc!, scope, target, tool, 'fuse')
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(2000, 6)
    } finally {
      scope.dispose()
    }
  })

  it('fuses two overlapping boxes to the sum minus the overlap', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      const result = booleanWithDiff(oc!, scope, target, tool, 'fuse')
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(1500, 6)
    } finally {
      scope.dispose()
    }
  })

  it('fuses one target with two disjoint tools to the exact inclusion-exclusion volume', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const first = box(scope, [10, 0, 0])
      const second = box(scope, [20, 0, 0])
      const result = booleanWithDiffMany(oc!, scope, target, [first, second], 'fuse')
      // The tools share no material, so no higher-order term exists and the
      // two Commons with the target are both zero: the exact law applies.
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(3000, 6)
    } finally {
      scope.dispose()
    }
  })

  it('falls back to the loose bounds when two tools overlap each other', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const first = box(scope, [10, 0, 0])
      // The second tool overlaps the first by 5 x 10 x 10, so inclusion and
      // exclusion needs the higher-order term and the pairwise probe answers
      // "not disjoint". The real union is 2500, far below the invalid exact
      // sum of 3000; the loose bounds accept it, which is the point.
      const second = box(scope, [15, 0, 0])
      const result = booleanWithDiffMany(oc!, scope, target, [first, second], 'fuse')
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(2500, 6)
      // The same result judged with the two tools treated as disjoint (what the
      // exact law would say) is refused: this is the fallback the probe buys.
      const problem = booleanResultProblem(
        oc!, scope, target, [box(scope, [10, 0, 0]), box(scope, [20, 0, 0])], 'fuse', result.shape,
      )
      expect(problem).not.toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('refuses a two-disjoint-tool result 1 percent below the law', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const first = box(scope, [10, 0, 0])
      const second = box(scope, [20, 0, 0])
      // 10 x 10 x 29.7 = 2970, one percent under 3000.
      const stubbed = box(scope, [0, 0, 0], 10, 10, 29.7)
      const problem = booleanResultProblem(oc!, scope, target, [first, second], 'fuse', stubbed)
      expect(problem).not.toBeNull()
      expect(problem).toContain('volume')
    } finally {
      scope.dispose()
    }
  })

  it('refuses a fuse result 1 percent below the law', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      // 10 x 10 x 14.85 = 1485, one percent under 1500.
      const stubbed = box(scope, [0, 0, 0], 10, 10, 14.85)
      const problem = booleanResultProblem(oc!, scope, target, [tool], 'fuse', stubbed)
      expect(problem).not.toBeNull()
      expect(problem).toContain('volume')
    } finally {
      scope.dispose()
    }
  })

  it('refuses a fuse result 1 percent above the law', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      // 10 x 10 x 15.15 = 1515, one percent over 1500.
      const stubbed = box(scope, [0, 0, 0], 10, 10, 15.15)
      const problem = booleanResultProblem(oc!, scope, target, [tool], 'fuse', stubbed)
      expect(problem).not.toBeNull()
      expect(problem).toContain('volume')
    } finally {
      scope.dispose()
    }
  })

  it('accepts a sound fuse and cut on the cheap read without an adaptive re-read', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      startPhaseTiming()
      const fused = booleanWithDiff(oc!, scope, target, tool, 'fuse')
      const fusePhases = stopPhaseTiming()
      expect(volumeOf(oc!, scope, fused.shape)).toBeCloseTo(1500, 6)
      expect(fusePhases.get('sound.read.default')?.calls).toBe(1)
      expect(fusePhases.get('sound.read.adaptive')?.calls ?? 0).toBe(0)

      startPhaseTiming()
      const cut = booleanWithDiff(oc!, scope, target, tool, 'cut')
      const cutPhases = stopPhaseTiming()
      expect(volumeOf(oc!, scope, cut.shape)).toBeCloseTo(500, 6)
      expect(cutPhases.get('sound.read.default')?.calls).toBe(1)
      expect(cutPhases.get('sound.read.adaptive')?.calls ?? 0).toBe(0)
    } finally {
      scope.dispose()
    }
  })

  it('re-reads adaptively in the boundary band and passes a result at 0.95 of the law budget', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      const lawTol = 1e-4 * Math.max(1000, 500, 1)
      const offset = 0.95 * lawTol
      // Volume 1500 - offset, inside the law budget but within the band where
      // the cheap read's error could move the verdict.
      const stubbed = box(scope, [0, 0, 0], 10, 10, (1500 - offset) / 100)
      startPhaseTiming()
      const problem = booleanResultProblem(oc!, scope, target, [tool], 'fuse', stubbed)
      const phases = stopPhaseTiming()
      expect(problem).toBeNull()
      expect(phases.get('sound.read.default')?.calls).toBe(1)
      expect(phases.get('sound.read.adaptive')?.calls).toBe(1)
    } finally {
      scope.dispose()
    }
  })

  it('re-reads adaptively once before refusing a result 1 percent below the law', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      // 10 x 10 x 14.85 = 1485, one percent under 1500.
      const stubbed = box(scope, [0, 0, 0], 10, 10, 14.85)
      startPhaseTiming()
      const problem = booleanResultProblem(oc!, scope, target, [tool], 'fuse', stubbed)
      const phases = stopPhaseTiming()
      expect(problem).not.toBeNull()
      expect(problem).toContain('volume')
      expect(phases.get('sound.read.default')?.calls).toBe(1)
      expect(phases.get('sound.read.adaptive')?.calls).toBe(1)
    } finally {
      scope.dispose()
    }
  })

  it('passes a result within the kernel\'s own boolean tolerance', () => {
    // A sound fuse is not exact to the volume read's last digit: measured on
    // this build, a sound sphere/cylinder fuse is 1.4e-5 of the body off the
    // identity (fuzz seed 1131), so the law's budget is 1e-4, not 1e-6.
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      // 10 x 10 x 14.99985 = 1499.985, 1e-5 below 1500.
      const stubbed = box(scope, [0, 0, 0], 10, 10, 14.99985)
      expect(booleanResultProblem(oc!, scope, target, [tool], 'fuse', stubbed)).toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('refuses a result a tenth of a percent below the law', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      // 10 x 10 x 14.985 = 1498.5, 0.1 percent under 1500.
      const stubbed = box(scope, [0, 0, 0], 10, 10, 14.985)
      expect(booleanResultProblem(oc!, scope, target, [tool], 'fuse', stubbed)).not.toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('passes a cut of a box by an overlapping box', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      const result = booleanWithDiff(oc!, scope, target, tool, 'cut')
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(500, 6)
    } finally {
      scope.dispose()
    }
  })

  it('refuses a cut result that is missing material', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      // The true cut leaves 500; this stub leaves 490.
      const stubbed = box(scope, [0, 0, 0], 7, 7, 10)
      const problem = booleanResultProblem(oc!, scope, target, [tool], 'cut', stubbed)
      expect(problem).not.toBeNull()
      expect(problem).toContain('volume')
    } finally {
      scope.dispose()
    }
  })

  it('passes the real cut result through the same seam', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      const result = booleanWithDiff(oc!, scope, target, tool, 'cut')
      expect(booleanResultProblem(oc!, scope, target, [tool], 'cut', result.shape)).toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('uses a caller-known shared volume instead of a Common in the cheap gate read', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      startPhaseTiming()
      const result = booleanWithDiff(oc!, scope, target, tool, 'cut', { knownShared: [500] })
      const phases = stopPhaseTiming()
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(500, 6)
      expect(phases.get('boolean.common')?.calls ?? 0).toBe(0)
    } finally {
      scope.dispose()
    }
  })

  it('recomputes the shared volume on the retry when the caller-known value was wrong', () => {
    const scope = new DisposeScope()
    try {
      const target = box(scope, [0, 0, 0])
      const tool = box(scope, [5, 0, 0])
      // The true shared volume is 500; half of it makes the cheap gate refuse
      // the sound cut, and the retry must recompute rather than trust it.
      startPhaseTiming()
      const result = booleanWithDiff(oc!, scope, target, tool, 'cut', { knownShared: [250] })
      const phases = stopPhaseTiming()
      expect(volumeOf(oc!, scope, result.shape)).toBeCloseTo(500, 6)
      // One Common from the post-refusal settle probe and one from the retry
      // gate's recomputed shared volume.
      expect(phases.get('boolean.common')?.calls).toBe(2)
    } finally {
      scope.dispose()
    }
  })
})
