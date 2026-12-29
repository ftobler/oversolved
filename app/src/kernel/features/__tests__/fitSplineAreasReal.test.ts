// @vitest-environment node
//
// Areas bounded by different fit splines over the same two end points, through
// the real area builder and kernel. The profile assembler took the second area
// for a repeat of the first and dropped it, so a whole-sketch extrude built one
// of the two with status ok.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/booleans'
import type { OccShape } from '../../occ/occTypes'
import { oc, solveBytes, extrudeTestHarness } from '../extrudeRealSupport'

type Dict = Record<string, unknown>

/**
 * A sketch of two-point fit splines from (0, 0) to (10, 0), one per height. The
 * handles sit at thirds of the chord, so each curve is one cubic,
 * y = 3 h t (1 - t) over x = 10 t, and encloses exactly 5 h with the chord.
 */
function fans(heights: Record<string, number>): Dict {
  const ids = Object.keys(heights)
  return {
    id: 'sk', kind: 'sketch', plane: '@builtin_plane_top',
    initial: Object.fromEntries(ids.map((e) =>
      [e, [0, 0, 10, 0, 10 / 3, heights[e], 20 / 3, heights[e]]])),
    entities: ids.map((e) => ({ id: e, kind: 'fit_spline', handles: 'both' })),
    constraints: ids.map((e) => ({ id: 'f' + e, kind: 'fixed', target: { entity: e } })),
  }
}

describe.skipIf(!oc || !solveBytes)('areas between fit splines (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = extrudeTestHarness()

  it('extrudes both areas of a whole sketch', () => {
    const extrude = {
      id: 'ex', kind: 'extrude',
      extrude: { sketch: ['@sk'], distance: 2, direction: 'normal', operation: 'new' },
    }
    const result = h.run({ features: [fans({ low: -4, mid: 1, high: 4 }), extrude] })
    const res = h.res(result, 'ex')
    expect(res.status, String(res.exception)).toBe('ok')
    const store = result._build_state!.checkpoints.ex.body_store_snapshot
    expect(Object.keys(store)).toEqual(['body_ex'])
    const scope = new DisposeScope()
    try {
      const shape = h.table.get<OccShape>(store.body_ex.shape!)
      expect(scope.track(new oc!.BRepCheck_Analyzer(shape, true, false, false)).IsValid_2()).toBe(true)
      // (4 + 4) * 5 = 40 of area, 25 below the middle curve and 15 above it.
      expect(volumeOf(oc!, scope, shape)).toBeCloseTo(80, 4)
    } finally {
      scope.dispose()
    }
  })
})
