// @vitest-environment node
//
// The delete-face adapter charges its kernel phases through occ/phaseTimer.ts:
// `defeature.occt` once around rung 1's extension ladder, `defeature.try` for
// each defeaturing `Build` the ladder runs (one per scale tried), and
// `defeature.wedge` for the wedge cross-check of a modifier band. The timer is
// off in production, so the off state must stay a pure pass-through and the on
// state must not change the result.
//
// Real OCC. The band case is the fixture's plane-sphere corner built small (a
// sphere flattened by a cut, then a fillet round the flat face's rim): its pick
// is a non-analytic surface, which is the one shape the cross-check guards. An
// analytic group (a blind hole's wall and floor) takes rung 1 alone and must not
// pay for a wedge. Skips when OCC.js is absent, like every *Real suite.
import { describe, it, expect, afterEach } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { canonicalEdges, canonicalFaces } from '../partNames'
import { faceCentroid, faceSurfaceType, makeBox, makeCylinder } from '../primitives'
import { applyFilletWithDiff } from '../edgeModifier'
import { booleanWithDiff, exploreSolids } from '../booleans'
import { applyDeleteFacesWithLineage, type DefeatureResult } from '../defeature'
import { volumeOf } from '../volume'
import { startPhaseTiming, stopPhaseTiming } from '../phaseTimer'
import type { OccModule, OccShape, OccSubShape } from '../occTypes'

const oc = await loadOcc()
const OCC = oc as OccModule

describe.skipIf(!oc)('delete-face phase timing (real OCC)', () => {
  afterEach(() => {
    stopPhaseTiming()
  })

  /** A sphere cut flat at z = 5, then a fillet round the flat face's rim: the
   *  smallest body whose modifier band is a non-analytic surface. */
  const planeSphereBand = (scope: DisposeScope): { shape: OccShape; picks: OccShape[]; flat: OccShape } => {
    const ball = scope.track(new OCC.BRepPrimAPI_MakeSphere_5(
      scope.track(new OCC.gp_Pnt_3(0, 0, 0)), 10,
    ).Shape())
    const capTool = scope.track(new OCC.BRepPrimAPI_MakeBox_3(
      scope.track(new OCC.gp_Pnt_3(-20, -20, 5)), 40, 40, 40,
    ).Shape())
    const flat = scope.track(booleanWithDiff(OCC, scope, ball, capTool, 'cut').shape)
    const rim = (canonicalEdges(OCC, scope, flat) as OccShape[]).find((edge) => {
      const curve = scope.track(new OCC.BRepAdaptor_Curve_2(edge as OccSubShape))
      if (curve.GetType().value !== OCC.GeomAbs_CurveType.GeomAbs_Circle.value) return false
      const mid = scope.track(curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2))
      return Math.abs(mid.Z() - 5) < 1e-6
    })
    if (!rim) throw new Error('the flat spot has no rim circle')
    const fil = applyFilletWithDiff(OCC, scope, flat, 1.5, [rim])
    expect(fil.success).toBe(true)
    return { shape: scope.track(fil.shape), picks: fil.diff.new_faces as OccShape[], flat }
  }

  /** A box with a blind hole, and the hole's wall and floor as picks: every
   *  pick is analytic, so the group takes rung 1 without a cross-check. */
  const blindHole = (scope: DisposeScope): { shape: OccShape; picks: OccShape[] } => {
    const box = scope.track(makeBox(OCC, scope, 20, 20, 10))
    const hole = scope.track(booleanWithDiff(
      OCC, scope, box, makeCylinder(OCC, scope, [10, 10, 5], [0, 0, 1], 2, 10), 'cut',
    ).shape)
    expect(exploreSolids(OCC, scope, hole)).toHaveLength(1)
    const picks = (canonicalFaces(OCC, scope, hole) as OccShape[]).filter((face) => {
      const type = faceSurfaceType(OCC, scope, face)
      if (type === 'cylinderface') return true
      const c = faceCentroid(OCC, scope, face)
      // The hole's floor, not the box's side faces (which share z = 5).
      return type === 'flatface' && Math.abs(c[2] - 5) < 1e-6 && Math.hypot(c[0] - 10, c[1] - 10) < 1e-6
    })
    return { shape: hole, picks }
  }

  const apply = (scope: DisposeScope, shape: OccShape, picks: OccShape[]): DefeatureResult => {
    const result = applyDeleteFacesWithLineage(OCC, scope, shape, picks)
    // A successful result is detached; the scope owns it from here.
    if (result.applied) scope.track(result.shape)
    return result
  }

  it('charges defeature.occt and the band cross-check defeature.wedge once per call', () => {
    const scope = new DisposeScope()
    try {
      const { shape, picks, flat } = planeSphereBand(scope)
      startPhaseTiming()
      const result = apply(scope, shape, picks)
      const phases = stopPhaseTiming()

      expect(result.applied, result.failedGroups[0]?.reason).toBe(true)
      // One ladder, then exactly one cross-check wedge: the band is rejected or
      // accepted on that one comparison, whichever scale carried it.
      expect(phases.get('defeature.occt')?.calls).toBe(1)
      expect(phases.get('defeature.try')?.calls).toBeGreaterThanOrEqual(1)
      expect(phases.get('defeature.wedge')?.calls).toBe(1)
      expect(volumeOf(OCC, scope, result.shape)).toBeCloseTo(volumeOf(OCC, scope, flat), 2)
    } finally {
      scope.dispose()
    }
  })

  it('charges only defeature.occt for an analytic group (no band cross-check)', () => {
    const scope = new DisposeScope()
    try {
      const { shape, picks } = blindHole(scope)
      expect(picks.length).toBeGreaterThan(1)

      startPhaseTiming()
      const result = apply(scope, shape, picks)
      const phases = stopPhaseTiming()

      expect(result.applied, result.failedGroups[0]?.reason).toBe(true)
      expect(phases.get('defeature.occt')?.calls).toBe(1)
      // The top face closes the hole without growing: the first scale holds.
      expect(phases.get('defeature.try')?.calls).toBe(1)
      expect(phases.get('defeature.wedge')).toBeUndefined()
      // The hole's material comes back: the 20 x 20 x 10 box.
      expect(volumeOf(OCC, scope, result.shape)).toBeCloseTo(4000, 2)
    } finally {
      scope.dispose()
    }
  })

  it('leaves the sink empty when timing is off and produces the same result either way', () => {
    const scan = (timed: boolean): { volume: number; faces: number } => {
      const scope = new DisposeScope()
      try {
        const { shape, picks } = planeSphereBand(scope)
        if (timed) startPhaseTiming()
        const result = apply(scope, shape, picks)
        expect(result.applied, result.failedGroups[0]?.reason).toBe(true)
        return {
          volume: volumeOf(OCC, scope, result.shape),
          faces: (canonicalFaces(OCC, scope, result.shape) as OccShape[]).length,
        }
      } finally {
        scope.dispose()
      }
    }
    const off = scan(false)
    // The off run must not have written anything, and the on run must produce
    // the same shape: instrumentation is not a behaviour change.
    expect(stopPhaseTiming().size).toBe(0)
    const on = scan(true)
    expect(on).toEqual(off)
    expect(stopPhaseTiming().get('defeature.occt')?.calls).toBe(1)
  })
})
