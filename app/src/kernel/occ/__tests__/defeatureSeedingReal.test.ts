// @vitest-environment node
//
// Delete-face rung 2 seeds its wedge-face membership test from exact surface
// points: D1 samples on the underlying surface filtered strictly inside the
// trimmed face, then tested against the picked modifier faces at OCC_CONFUSION.
// These real-OCC tests pin the seeding pieces the plan asks for: an exact
// BSpline seed passes both the distance probe and the face classifier at
// OCC_CONFUSION, a fillet wedge piece classifies on the grid while a planar
// chamfer piece takes the analytic fast path, a hole/annulus and a thin
// diagonal triangle still yield strictly interior seeds, and a narrow strip
// just off the BSpline's tangency line does not classify through the old mesh
// slack.
//
// Skips when OCC.js is absent.
import { describe, it, expect } from 'vitest'
import { join } from 'path'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { canonicalFaces, canonicalEdges } from '../partNames'
import {
  makeBox,
  makeBoxAt,
  makeCircleEdge,
  makeFaceFromWire,
  makeLineEdge,
  makeWire,
  type Vec3,
} from '../primitives'
import { applyChamferWithDiff, applyFilletWithDiff } from '../edgeModifier'
import { booleanWithDiff } from '../booleans'
import { neighbourRing } from '../defeature'
import { modifierWedge, onGroupFace } from '../defeatureWedge'
import { faceSurfaceName, sameAnalyticSurface, surfaceSamplePoints } from '../moveFaceSurfaces'
import { noProgress } from '../defaultArgs'
import { OCC_CONFUSION, TOL_SURFACE_IDENTITY } from '../../solverConstants'
import { liveText } from '@/testing/sourceScan'
import type { OccDisposable, OccModule, OccShape } from '../occTypes'

const oc = await loadOcc()

function pcurveEdge(
  occ: OccModule,
  scope: DisposeScope,
  surface: OccDisposable,
  a: [number, number],
  b: [number, number],
): OccShape {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1])
  const p2d = scope.track(new occ.gp_Pnt2d_3(a[0], a[1]))
  const d2d = scope.track(new occ.gp_Dir2d_5((b[0] - a[0]) / len, (b[1] - a[1]) / len))
  const hCurve = scope.track(new occ.Handle_Geom2d_Curve_2(new occ.Geom2d_Line_3(p2d, d2d)))
  const maker = scope.track(new occ.BRepBuilderAPI_MakeEdge_31(hCurve, surface, 0, len))
  const edge = scope.track(maker.Edge())
  occ.BRepLib.BuildCurves3d_1(edge, 1e-7, occ.GeomAbs_Shape.GeomAbs_C1, 14, 24)
  return edge
}

function pcurveWire(
  occ: OccModule,
  scope: DisposeScope,
  surface: OccDisposable,
  pts: [number, number][],
): OccShape {
  const edges = pts.map((p, i) => pcurveEdge(occ, scope, surface, p, pts[(i + 1) % pts.length]))
  return scope.track(makeWire(occ, scope, edges, { requireClosed: true }))
}

function fixedFace(occ: OccModule, scope: DisposeScope, raw: OccShape): OccShape {
  const fixer = scope.track(new occ.ShapeFix_Face_2(raw))
  fixer.FixOrientation_1()
  fixer.Perform(noProgress(occ))
  return scope.track(fixer.Face())
}

/** A planar BSpline surface patch on z spanning the three x lines through y. */
function planarBSplinePatch(
  occ: OccModule,
  scope: DisposeScope,
  xs: [number, number, number],
  y0: number,
  y1: number,
  z: number,
): OccShape {
  const loft = scope.track(new occ.BRepOffsetAPI_ThruSections(false, false, 1e-6))
  for (const x of xs) {
    const wire = scope.track(makeWire(occ, scope, [scope.track(makeLineEdge(occ, scope, [x, y0, z], [x, y1, z]))]))
    loft.AddWire(scope.track(occ.TopoDS.Wire_1(wire)))
  }
  loft.Build(scope.track(new occ.Message_ProgressRange_1()))
  const faces = canonicalFaces(occ, scope, scope.track(loft.Shape())) as OccShape[]
  if (faces.length !== 1) throw new Error(`planar BSpline patch built ${faces.length} faces`)
  return faces[0]
}

/** A BSpline face from a non-ruled loft through three circles (UV domain [0,1]^2). */
function circleLoft(occ: OccModule, scope: DisposeScope): OccShape {
  const loft = scope.track(new occ.BRepOffsetAPI_ThruSections(false, false, 1e-6))
  for (const [z, r] of [[0, 6], [5, 8], [10, 5]] as const) {
    const edge = scope.track(makeCircleEdge(occ, scope, [0, 0, z], [0, 0, 1], [1, 0, 0], r))
    const wire = scope.track(makeWire(occ, scope, [edge]))
    loft.AddWire(scope.track(occ.TopoDS.Wire_1(wire)))
  }
  loft.Build(scope.track(new occ.Message_ProgressRange_1()))
  const faces = canonicalFaces(occ, scope, scope.track(loft.Shape())) as OccShape[]
  if (faces.length !== 1) throw new Error(`circle loft built ${faces.length} faces`)
  return faces[0]
}

function uvRing(
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  frac: number,
): [number, number][] {
  const cu = (u0 + u1) / 2
  const cv = (v0 + v1) / 2
  const hu = ((u1 - u0) * frac) / 2
  const hv = ((v1 - v0) * frac) / 2
  return [[cu - hu, cv - hv], [cu + hu, cv - hv], [cu + hu, cv + hv], [cu - hu, cv + hv]]
}

/** The sphere (R=10) cut flat at z=5, with its rim filleted: the fillet band
 *  is a BSplineSurface and both contacts are tangent. */
function sphereCapFillet(
  occ: OccModule,
  scope: DisposeScope,
  radius = 1.5,
): { part: OccShape; fillet: OccShape } {
  const ball = scope.track(new occ.BRepPrimAPI_MakeSphere_5(scope.track(new occ.gp_Pnt_3(0, 0, 0)), 10).Shape())
  const capTool = scope.track(makeBoxAt(occ, scope, [-20, -20, 5], 40, 40, 40))
  const flat = scope.track(booleanWithDiff(occ, scope, ball, capTool, 'cut').shape)
  const rim = (canonicalEdges(occ, scope, flat) as OccShape[]).find((edge) => {
    const curve = scope.track(new occ.BRepAdaptor_Curve_2(edge))
    if (curve.GetType().value !== occ.GeomAbs_CurveType.GeomAbs_Circle.value) return false
    const mid = scope.track(curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2))
    return Math.abs(mid.Z() - 5) < 1e-6
  })
  if (!rim) throw new Error('the flattened sphere has no rim circle')
  const res = applyFilletWithDiff(occ, scope, flat, radius, [rim])
  if (!res.success) throw new Error('the sphere rim fillet failed')
  const part = scope.track(res.shape)
  const picks = res.diff.new_faces as OccShape[]
  if (picks.length !== 1) throw new Error(`the rim fillet built ${picks.length} faces`)
  return { part, fillet: picks[0] }
}

function distanceToFace(occ: OccModule, scope: DisposeScope, point: Vec3, face: OccShape): number {
  const vertex = scope.track(new occ.BRepBuilderAPI_MakeVertex(scope.track(new occ.gp_Pnt_3(point[0], point[1], point[2]))))
  const probe = scope.track(new occ.BRepExtrema_DistShapeShape_3(
    scope.track(vertex.Vertex()),
    face,
    OCC_CONFUSION,
    occ.Extrema_ExtFlag.Extrema_ExtFlag_MIN,
    occ.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
    noProgress(occ),
  ))
  return probe.IsDone() ? probe.Value() : Infinity
}

describe.skipIf(!oc)('delete-face seeding (real OCC)', () => {
  if (!oc) return
  const occ = oc

  it('an exact BSpline seed passes withinFace and the classifier at OCC_CONFUSION', () => {
    const scope = new DisposeScope()
    try {
      const { fillet } = sphereCapFillet(occ, scope)
      expect(faceSurfaceName(occ, scope, fillet)).toBe('BSplineSurface')
      const samples = surfaceSamplePoints(occ, scope, fillet)
      expect(samples.length).toBeGreaterThan(0)
      for (const { point, uv } of samples) {
        expect(distanceToFace(occ, scope, point, fillet)).toBeLessThanOrEqual(OCC_CONFUSION)
        const pnt2d = scope.track(new occ.gp_Pnt2d_3(uv[0], uv[1]))
        const classifier = scope.track(new occ.BRepClass_FaceClassifier_1())
        classifier.Perform_1(fillet, pnt2d, OCC_CONFUSION, false, 0.1)
        expect(classifier.State().value).toBe(occ.TopAbs_State.TopAbs_IN.value)
      }
    } finally {
      scope.dispose()
    }
  })

  it('a fillet strip wedge piece classifies on the grid, a chamfer plane on the fast path', () => {
    const scope = new DisposeScope()
    try {
      // A convex sphere-cap fillet: the wedge piece on the BSpline band must
      // come back as a piece of the picked modifier face.
      const { part, fillet } = sphereCapFillet(occ, scope)
      const plan = modifierWedge({
        oc: occ,
        scope,
        part,
        groupFaces: [fillet],
        ring: neighbourRing(occ, scope, part, [fillet]),
      })
      const wedgeFaces = canonicalFaces(occ, scope, plan.shape) as OccShape[]
      const pieces = wedgeFaces.filter((f) => faceSurfaceName(occ, scope, f) === 'BSplineSurface')
      expect(pieces.length).toBeGreaterThan(0)
      expect(sameAnalyticSurface(occ, scope, pieces[0], fillet)).toBe(false)
      expect(onGroupFace(occ, scope, pieces[0], [fillet])).toBe(true)
      expect(onGroupFace(occ, scope, fillet, [fillet])).toBe(true)

      // A simple box chamfer is a plane band: the analytic fast path answers
      // without any sampled grid.
      const base = makeBox(occ, scope, 20, 20, 10)
      const vertical = (canonicalEdges(occ, scope, base) as OccShape[]).find((e) => {
        const curve = scope.track(new occ.BRepAdaptor_Curve_2(e))
        if (curve.GetType().value !== occ.GeomAbs_CurveType.GeomAbs_Line.value) return false
        const a = scope.track(curve.Value(curve.FirstParameter()))
        const b = scope.track(curve.Value(curve.LastParameter()))
        return Math.abs(a.X() - b.X()) < 1e-9 && Math.abs(a.Y() - b.Y()) < 1e-9
      })
      if (!vertical) throw new Error('the box has no vertical edge')
      const chamfer = applyChamferWithDiff(occ, scope, base, { kind: 'distance', distance: 2 }, [vertical])
      expect(chamfer.success).toBe(true)
      const chamferFace = (chamfer.diff.new_faces as OccShape[])[0]
      expect(faceSurfaceName(occ, scope, chamferFace)).toBe('Plane')
      expect(sameAnalyticSurface(occ, scope, chamferFace, chamferFace)).toBe(true)
      expect(onGroupFace(occ, scope, chamferFace, [chamferFace])).toBe(true)
    } finally {
      scope.dispose()
    }
  })

  it('a hole/annulus piece classifies with only interior seeds', () => {
    const scope = new DisposeScope()
    try {
      const group = circleLoft(occ, scope)
      const surface = scope.track(occ.BRep_Tool.Surface_2(group))
      const outer = uvRing(0, 1, 0, 1, 0.8)
      const hole = uvRing(0, 1, 0, 1, 0.6)
      const maker = scope.track(new occ.BRepBuilderAPI_MakeFace_21(surface, pcurveWire(occ, scope, surface, outer), true))
      expect(maker.IsDone()).toBe(true)
      maker.Add(pcurveWire(occ, scope, surface, hole))
      const annulus = fixedFace(occ, scope, scope.track(maker.Face()))
      expect(faceSurfaceName(occ, scope, annulus)).toBe('BSplineSurface')
      const samples = surfaceSamplePoints(occ, scope, annulus)
      expect(samples.length).toBeGreaterThan(0)
      for (const { uv } of samples) {
        const insideHole = uv[0] > 0.2 && uv[0] < 0.8 && uv[1] > 0.2 && uv[1] < 0.8
        expect(insideHole).toBe(false)
      }
      expect(onGroupFace(occ, scope, annulus, [group])).toBe(true)
    } finally {
      scope.dispose()
    }
  })

  it('a large planar face with a hole does not alias a seed across a fake period', () => {
    const scope = new DisposeScope()
    try {
      const corners: Vec3[] = [[0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, 0]]
      const outerEdges = corners.map((p, i) =>
        scope.track(makeLineEdge(occ, scope, p, corners[(i + 1) % corners.length])))
      const outer = scope.track(makeWire(occ, scope, outerEdges, { requireClosed: true }))
      const holeEdge = makeCircleEdge(occ, scope, [50, 50, 0], [0, 0, 1], [1, 0, 0], 2)
      const hole = scope.track(makeWire(occ, scope, [holeEdge], { requireClosed: true }))
      const plate = makeFaceFromWire(occ, scope, outer, [hole])
      const samples = surfaceSamplePoints(occ, scope, plate)
      // The 3x3 grid has eight points in material and the centre (50,50) in
      // the hole. A hardcoded 2π U lift would alias it to (43.7,50), outside
      // the small hole, and wrongly return it.
      expect(samples).toHaveLength(8)
      for (const { point } of samples) {
        expect(Math.hypot(point[0] - 50, point[1] - 50)).toBeGreaterThan(2)
      }
    } finally {
      scope.dispose()
    }
  })

  it('a BSpline face trimmed to a thin diagonal triangle seeds on refinement and classifies', () => {
    const scope = new DisposeScope()
    try {
      const group = circleLoft(occ, scope)
      const surface = scope.track(occ.BRep_Tool.Surface_2(group))
      // A triangle occupying 5 percent of its UV bounding square: every coarse
      // grid point falls on the diagonal edge (ON) or outside it.
      const triangle = pcurveWire(occ, scope, surface, [[0.05, 0.05], [0.95, 0.95], [0.85, 0.95]])
      const maker = scope.track(new occ.BRepBuilderAPI_MakeFace_21(surface, triangle, true))
      expect(maker.IsDone()).toBe(true)
      const piece = fixedFace(occ, scope, scope.track(maker.Face()))
      expect(faceSurfaceName(occ, scope, piece)).toBe('BSplineSurface')
      const adaptor = scope.track(new occ.BRepAdaptor_Surface_2(piece, true))
      const u0 = adaptor.FirstUParameter()
      const v0 = adaptor.FirstVParameter()
      const du = adaptor.LastUParameter() - u0
      const dv = adaptor.LastVParameter() - v0
      const stateAt = (uv: [number, number]): number => {
        const pnt2d = scope.track(new occ.gp_Pnt2d_3(uv[0], uv[1]))
        const classifier = scope.track(new occ.BRepClass_FaceClassifier_1())
        classifier.Perform_1(piece, pnt2d, TOL_SURFACE_IDENTITY, false, 0.1)
        return classifier.State().value
      }
      const coarse: [number, number][] = []
      for (let i = 1; i <= 3; i++) {
        for (let j = 1; j <= 3; j++) coarse.push([u0 + (du * i) / 4, v0 + (dv * j) / 4])
      }
      const coarseStates = coarse.map(stateAt)
      // No 3x3 point is strictly IN: the diagonal ones classify ON (the strict
      // filter rejects them) and the rest are outside the triangle.
      expect(coarseStates.filter((s) => s === occ.TopAbs_State.TopAbs_IN.value)).toEqual([])
      expect(coarseStates.some((s) => s === occ.TopAbs_State.TopAbs_ON.value)).toBe(true)
      const samples = surfaceSamplePoints(occ, scope, piece)
      expect(samples.length).toBeGreaterThan(0)
      // Refinement, not a coarse grid point, produced every accepted seed.
      for (const { uv } of samples) {
        expect(stateAt(uv)).toBe(occ.TopAbs_State.TopAbs_IN.value)
        expect(coarse.some(([cu, cv]) =>
          Math.abs(uv[0] - cu) <= TOL_SURFACE_IDENTITY && Math.abs(uv[1] - cv) <= TOL_SURFACE_IDENTITY)).toBe(false)
      }
      expect(onGroupFace(occ, scope, piece, [group])).toBe(true)
    } finally {
      scope.dispose()
    }
  })

  it('a narrow tangency strip just off the BSpline does not classify', () => {
    const scope = new DisposeScope()
    try {
      const { fillet } = sphereCapFillet(occ, scope)
      // The fillet touches the z = 5 plane along the circle of radius
      // sqrt(60); a point on that plane at radial offset dx sits dx^2 / 3 off
      // the fillet (r = 1.5). This narrow planar BSpline strip sits 0.1 to 0.3
      // off the tangency circle: well beyond OCC_CONFUSION, under the old mesh
      // slack.
      const contactRadius = Math.sqrt((10 - 1.5) ** 2 - (5 - 1.5) ** 2)
      const strip = planarBSplinePatch(
        occ,
        scope,
        [contactRadius + 0.1, contactRadius + 0.2, contactRadius + 0.3],
        -0.2,
        0.2,
        5,
      )
      expect(faceSurfaceName(occ, scope, strip)).toBe('BSplineSurface')
      const samples = surfaceSamplePoints(occ, scope, strip)
      expect(samples.length).toBeGreaterThan(0)
      for (const { point } of samples) {
        const d = distanceToFace(occ, scope, point, fillet)
        expect(d).toBeGreaterThan(OCC_CONFUSION)
        expect(d).toBeLessThan(0.05)
      }
      expect(onGroupFace(occ, scope, strip, [fillet])).toBe(false)
    } finally {
      scope.dispose()
    }
  })
})

describe('seeding sources never mesh or triangulate', () => {
  it('bans mesh seeding in moveFaceSurfaces and defeatureWedge', () => {
    const files = [
      join(__dirname, '../moveFaceSurfaces.ts'),
      join(__dirname, '../defeatureWedge.ts'),
    ]
    const banned = ['BRepMesh_IncrementalMesh', 'Triangulation', 'representativePoints', 'MOVE_FACE_MESH_TOL', 'MESH_PURPOSE_NONE']
    for (const file of files) {
      const text = liveText(file)
      for (const token of banned) {
        expect(text.includes(token), `${file} still contains ${token}`).toBe(false)
      }
    }
  })
})
