// @vitest-environment node
//
// Pappus guard tests for revolve: a planar profile's exact volume of revolution
// is V = angle * A * d. Legal profiles pass at their Pappus volumes; a revolve
// tool with a face missing is refused before applyPartOperation, with the
// degenerate-surface sentence when the profile touches the axis and the general
// mismatch sentence otherwise. A full turn and a symmetric revolve both pass.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { volumeOf } from '../../occ/booleans'
import { faceArea, faceCentroid } from '../../occ/primitives'
import { revolveFace, revolveProfileWithLineage, sketchLoopsToFace } from '../../occ/prismLineage'
import type { Vec3 } from '../../occ/primitives'
import { profileTouchesRevolveAxis } from '../../occ/revolveAxisSnap'
import {
  revolveResultProblem, snapRevolveAxisToProfile, type RevolveProfileMeasure,
} from '../revolve'
import type { OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'
import type { LoopEdge } from '../../profileLoops'
import type { PlaneLike } from '../shared/planes'

const oc = await loadOcc()
const solveBytes = loadSolver()

const PLANE: PlaneLike = {
  origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
}
const AXIS_ORIGIN = [0, 0, 0]
const AXIS_DIRECTION = [1, 0, 0]

function line(a: number[], b: number[]): LoopEdge {
  return { kind: 'line', start: a, end: b } as unknown as LoopEdge
}

function polygon(points: number[][]): LoopEdge[] {
  return points.map((p, i) => line(p, points[(i + 1) % points.length]))
}

function measureProfile(
  scope: DisposeScope,
  loops: LoopEdge[][],
  axisOrigin: number[] = AXIS_ORIGIN,
  axisDirection: number[] = AXIS_DIRECTION,
): RevolveProfileMeasure {
  const face = scope.track(sketchLoopsToFace(oc!, scope, loops, PLANE))
  return {
    area: faceArea(oc!, scope, face),
    centroid: faceCentroid(oc!, scope, face),
    touchesAxis: profileTouchesRevolveAxis(
      oc!, scope, { kind: 'loops', loops, plane: PLANE }, axisOrigin, axisDirection,
    ),
  }
}

function facesOf(scope: DisposeScope, shape: OccShape): OccShape[] {
  const E = oc!.TopAbs_ShapeEnum
  const out: OccShape[] = []
  const exp = scope.track(new oc!.TopExp_Explorer_2(shape, E.TopAbs_FACE, E.TopAbs_SHAPE))
  for (; exp.More(); exp.Next()) {
    const raw = scope.track(exp.Current())
    out.push(scope.track(oc!.TopoDS.Face_1(raw)))
  }
  return out
}

/** A synthetic unsound tool: the revolve solid as an open shell with one face
 *  omitted, so its closed-volume read is zero. */
function shellWithoutOneFace(scope: DisposeScope, solid: OccShape): OccShape {
  const faces = facesOf(scope, solid)
  expect(faces.length).toBeGreaterThan(1)
  const shell = scope.track(new oc!.TopoDS_Shell())
  const builder = scope.track(new oc!.BRep_Builder())
  builder.MakeShell(shell)
  for (const face of faces.slice(1)) builder.Add(shell, face)
  return shell
}

function rectSketch(sketchId: string, w: number, h: number, offsetX: number) {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [offsetX, 0, offsetX + w, 0],
      right: [offsetX + w, 0, offsetX + w, h],
      top: [offsetX + w, h, offsetX, h],
      left: [offsetX, h, offsetX, 0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

function axisSketch() {
  return {
    id: 'skax', kind: 'sketch' as const, label: 'Axis', plane: '@builtin_plane_front',
    entities: [{ id: 'ax', kind: 'line' as const }],
    initial: { ax: [0, 0, 0, 1] },
    constraints: [],
  }
}

describe.skipIf(!oc || !solveBytes)('Pappus guard on revolve (real OCC)', () => {
  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  it('passes a rectangle off the axis at its Pappus volume', () => {
    const scope = new DisposeScope()
    try {
      const loops: LoopEdge[][] = [polygon([[0, 1], [2, 1], [2, 3], [0, 3]])]
      const lineage = revolveProfileWithLineage(
        oc!, scope, loops, PLANE, [0, 0, 0], [1, 0, 0], 90, 'skRect', 'revRect',
      )
      const solid = scope.track(lineage.solid)
      const expected = (Math.PI / 2) * 4 * 2
      expect(volumeOf(oc!, scope, solid)).toBeCloseTo(expected, 5)
      expect(revolveResultProblem(
        oc!, scope, solid, 90, AXIS_ORIGIN, AXIS_DIRECTION,
        "profile area sketch 'Rectangle'", [measureProfile(scope, loops)],
      )).toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('passes an L shape off the axis at its Pappus volume', () => {
    const scope = new DisposeScope()
    try {
      const loops: LoopEdge[][] = [polygon([
        [0, 1], [2, 1], [2, 2], [1, 2], [1, 3], [0, 3],
      ])]
      const lineage = revolveProfileWithLineage(
        oc!, scope, loops, PLANE, [0, 0, 0], [1, 0, 0], 90, 'skL', 'revL',
      )
      const solid = scope.track(lineage.solid)
      const expected = (Math.PI / 2) * 5.5
      expect(volumeOf(oc!, scope, solid)).toBeCloseTo(expected, 5)
      expect(revolveResultProblem(
        oc!, scope, solid, 90, AXIS_ORIGIN, AXIS_DIRECTION,
        "profile area sketch 'Rectangle'", [measureProfile(scope, loops)],
      )).toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('passes a disc off the axis (a torus) at its Pappus volume', () => {
    const scope = new DisposeScope()
    try {
      const loops: LoopEdge[][] = [[{
        kind: 'arc', center: [0, 2], radius: 1,
        start: [1, 2], end: [1, 2],
        angle_start_deg: 0, angle_end_deg: 360, ccw: true,
      } as unknown as LoopEdge]]
      const profileFace = scope.track(sketchLoopsToFace(oc!, scope, loops, PLANE))
      const solid = scope.track(revolveFace(
        oc!, scope, profileFace, [0, 0, 0] as Vec3, [1, 0, 0] as Vec3, 360,
      ))
      const expected = 2 * Math.PI * Math.PI * 2
      expect(volumeOf(oc!, scope, solid)).toBeCloseTo(expected, 5)
      const measure: RevolveProfileMeasure = {
        area: faceArea(oc!, scope, profileFace),
        centroid: faceCentroid(oc!, scope, profileFace),
        touchesAxis: profileTouchesRevolveAxis(
          oc!, scope, { kind: 'loops', loops, plane: PLANE }, AXIS_ORIGIN, AXIS_DIRECTION,
        ),
      }
      expect(revolveResultProblem(
        oc!, scope, solid, 360, AXIS_ORIGIN, AXIS_DIRECTION,
        "profile area sketch 'Disc'", [measure],
      )).toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('passes a spline profile revolve read with the freeform rule', () => {
    const scope = new DisposeScope()
    try {
      const loops: LoopEdge[][] = [[
        {
          kind: 'spline', start: [0, 1], c1: [1, 2.5], c2: [2, 2.5], end: [3, 1],
        } as unknown as LoopEdge,
        {
          kind: 'spline', start: [3, 1], c1: [2, 0.5], c2: [1, 0.5], end: [0, 1],
        } as unknown as LoopEdge,
      ]]
      const profileFace = scope.track(sketchLoopsToFace(oc!, scope, loops, PLANE))
      const solid = scope.track(revolveFace(
        oc!, scope, profileFace, [0, 0, 0] as Vec3, [1, 0, 0] as Vec3, 90,
      ))
      const measure: RevolveProfileMeasure = {
        area: faceArea(oc!, scope, profileFace),
        centroid: faceCentroid(oc!, scope, profileFace),
        touchesAxis: profileTouchesRevolveAxis(
          oc!, scope, { kind: 'loops', loops, plane: PLANE }, AXIS_ORIGIN, AXIS_DIRECTION,
        ),
      }
      expect(revolveResultProblem(
        oc!, scope, solid, 90, AXIS_ORIGIN, AXIS_DIRECTION,
        "profile area sketch 'Spline'", [measure],
      )).toBeNull()
    } finally {
      scope.dispose()
    }
  })

  it('snaps a collinear profile line and a near-tangent arc axis', () => {
    const scope = new DisposeScope()
    try {
      const lineLoops: LoopEdge[][] = [[line([0, 0], [3, 0])]]
      const [lineOrigin, lineDir] = snapRevolveAxisToProfile(
        oc!, scope, { kind: 'loops', loops: lineLoops, plane: PLANE },
        [0, 1e-8, 0], [1, 0, 0],
      )
      expect(lineOrigin[1]).toBeCloseTo(0, 12)
      expect(lineDir[0]).toBeCloseTo(1, 12)
      expect(lineDir[1]).toBeCloseTo(0, 12)

      const delta = 1e-13
      const arcLoops: LoopEdge[][] = [[{
        kind: 'arc', center: [2.5, 0.5 + delta], radius: 0.5,
        start: [2.5, delta], end: [3, 0.5 + delta],
        angle_start_deg: 270, angle_end_deg: 360, ccw: true,
      } as unknown as LoopEdge]]
      const [arcOrigin, arcDir] = snapRevolveAxisToProfile(
        oc!, scope, { kind: 'loops', loops: arcLoops, plane: PLANE },
        [0, 0, 0], [1, 0, 0],
      )
      expect(arcOrigin[1]).toBeCloseTo(delta, 15)
      expect(arcOrigin[2]).toBeCloseTo(0, 12)
      expect(arcDir[1]).toBeCloseTo(0, 12)

      const [zeroOrigin, zeroDir] = snapRevolveAxisToProfile(
        oc!, scope, { kind: 'loops', loops: lineLoops, plane: PLANE },
        [1, 2, 3], [0, 0, 0],
      )
      expect(zeroOrigin).toEqual([1, 2, 3])
      expect(zeroDir).toEqual([0, 0, 0])
    } finally {
      scope.dispose()
    }
  })

  it('refuses an unsound on-axis revolve tool with the degenerate-surface sentence', () => {
    const scope = new DisposeScope()
    try {
      const loops: LoopEdge[][] = [polygon([[0, 0], [2, 0], [2, 1], [0, 1]])]
      const lineage = revolveProfileWithLineage(
        oc!, scope, loops, PLANE, [0, 0, 0], [1, 0, 0], 90, 'skHorn', 'revHorn',
      )
      const solid = scope.track(lineage.solid)
      const broken = shellWithoutOneFace(scope, solid)
      const problem = revolveResultProblem(
        oc!, scope, broken, 90, AXIS_ORIGIN, AXIS_DIRECTION,
        "profile area sketch 'Horn'", [measureProfile(scope, loops)],
      )
      expect(problem).toBe(
        "revolve: profile area sketch 'Horn': the profile touches the axis along a curve; " +
        'the revolved surface degenerates there and the build was refused',
      )
    } finally {
      scope.dispose()
    }
  })

  it('refuses an unsound off-axis revolve tool with the general mismatch sentence', () => {
    const scope = new DisposeScope()
    try {
      const loops: LoopEdge[][] = [polygon([[0, 1], [2, 1], [2, 2], [0, 2]])]
      const lineage = revolveProfileWithLineage(
        oc!, scope, loops, PLANE, [0, 0, 0], [1, 0, 0], 90, 'skOff', 'revOff',
      )
      const solid = scope.track(lineage.solid)
      const broken = shellWithoutOneFace(scope, solid)
      const problem = revolveResultProblem(
        oc!, scope, broken, 90, AXIS_ORIGIN, AXIS_DIRECTION,
        "profile area sketch 'Off'", [measureProfile(scope, loops)],
      )
      expect(problem).toBe(
        "revolve: profile area sketch 'Off': the result volume does not match the volume " +
        'of revolution of the profile; the build was refused',
      )
    } finally {
      scope.dispose()
    }
  })

  it('passes a 360 degree and a symmetric revolve through the build', { timeout: 120_000 }, () => {
    const h = new SharedHarness(oc!)
    const features = (angle: number, direction?: string) => {
      const rev: Record<string, unknown> = { sketch: ['$sk1'], angle, axis: '@skax/ax', operation: 'new' }
      if (direction) rev.direction = direction
      return {
        version: 1, kind: 'part',
        features: [
          axisSketch(),
          rectSketch('sk1', 2, 2, 1),
          { id: 'rev1', kind: 'revolve', label: 'Revolve', revolve: rev },
        ],
      }
    }
    const full = h.run(features(360))
    expect(full.result.rev1).toMatchObject({ status: 'ok' })
    const symmetric = h.run(features(90, 'symmetric'))
    expect(symmetric.result.rev1).toMatchObject({ status: 'ok' })

    const volumeAt = (r: ReturnType<SharedHarness['run']>): number => {
      const store = r._build_state!.checkpoints.rev1.body_store_snapshot as Record<string, PartSolid>
      const scope = new DisposeScope()
      try {
        return volumeOf(oc!, scope, h.table.get<OccShape>(store.body_rev1.shape!))
      } finally {
        scope.dispose()
      }
    }
    expect(volumeAt(full)).toBeCloseTo(2 * Math.PI * 4 * 2, 4)
    expect(volumeAt(symmetric)).toBeCloseTo((Math.PI / 2) * 4 * 2, 4)
  })
})
