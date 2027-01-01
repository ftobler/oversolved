// @vitest-environment node
//
// Real-OCC pins for exact B-rep face bounds: plane cylinder/cone wire union,
// sphere/torus interior stationary candidates, degenerated edges, inner hole
// wires, spline edge bounds (success and depth-cap failure), unmodelled
// surfaces having no bounds, and an independent helix oracle for the adaptive
// spline bounds. Skips when OCC is absent, like every *Real suite.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { booleanWithHistoryMany } from '../booleans'
import {
  edgeToGeom,
  makeBezierEdge,
  makeBoxAt,
  makeCircleEdge,
  makeCone,
  makeCylinder,
  makeFaceFromWire,
  makeLineEdge,
  makePrism,
  makeWire,
  readSolidEdges,
  type Vec3,
} from '../primitives'
import { readShapeFaces, type RawFaceGeom } from '../tessellation'
import { edgeBoundsExact } from '../faceBoundsExact'
import { noProgress } from '../defaultArgs'
import { buildCurveEdge } from '../helixEdge'
import { helixFrame, resolveHelixParams, helixPoint, endParam, type HelixReference } from '../../features/helixMath'
import { adaptiveCurveBounds, SPLINE_BOUNDS_TOL, type Bounds3 } from '../curveBounds'
import { fullTorus, partialTorus } from './axialFixtures'
import { selectByPredicate, SelectorError } from '@/kernel/select'
import { bboxOf } from '@/kernel/select/geometry'
import type { EdgeData, HelixFeatureDef, PartResult } from '@/types/cad'
import type { OccModule, OccShape } from '../occTypes'

const oc = await loadOcc()

function rawFaces(
  occ: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  deflection = 0.5,
): RawFaceGeom[] {
  return readShapeFaces(occ, scope, shape, deflection, 0.5)
}

function facesOfType(faces: RawFaceGeom[], type: string): RawFaceGeom[] {
  return faces.filter((f) => f.surfaceType === type)
}

function expectBounds(
  bounds: Bounds3 | undefined | null,
  min: readonly number[],
  max: readonly number[],
  tol = 1e-5,
): void {
  expect(bounds, 'bounds present').toBeDefined()
  if (!bounds) return
  for (let i = 0; i < 3; i++) {
    expect(Math.abs(bounds.min[i] - min[i]), `min[${i}]`).toBeLessThanOrEqual(tol)
    expect(Math.abs(bounds.max[i] - max[i]), `max[${i}]`).toBeLessThanOrEqual(tol)
  }
}

function degeneratedEdgeCount(oc: OccModule, scope: DisposeScope, shape: OccShape): number {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(shape, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  let count = 0
  for (; exp.More(); exp.Next()) {
    const edge = scope.track(oc.TopoDS.Edge_1(exp.Current())) as OccShape
    if (oc.BRep_Tool.Degenerated?.(edge)) count++
  }
  return count
}

function tiltedCutter(oc: OccModule, scope: DisposeScope, cutZ: number, slope: number): OccShape {
  // The cutter lies below z = cutZ + slope*y, leaving the sphere cap above it.
  const L = 30
  const x = -L
  const pts: Vec3[] = [
    [x, -L, -50],
    [x, L, -50],
    [x, L, cutZ + slope * L],
    [x, -L, cutZ - slope * L],
  ]
  const edges = pts.map((p, i) => scope.track(makeLineEdge(oc, scope, p, pts[(i + 1) % pts.length])))
  const wire = scope.track(makeWire(oc, scope, edges, { requireClosed: true }))
  const face = scope.track(makeFaceFromWire(oc, scope, wire))
  return scope.track(makePrism(oc, scope, face, [1, 0, 0], 2 * L))
}

function xCutter(oc: OccModule, scope: DisposeScope, cutX: number, keepRight: boolean): OccShape {
  const L = 30
  const y = -L
  const x0 = keepRight ? cutX : -L
  const x1 = keepRight ? L : cutX
  const pts: Vec3[] = [[x0, y, -L], [x1, y, -L], [x1, y, L], [x0, y, L]]
  const edges = pts.map((p, i) => scope.track(makeLineEdge(oc, scope, p, pts[(i + 1) % pts.length])))
  const wire = scope.track(makeWire(oc, scope, edges, { requireClosed: true }))
  const face = scope.track(makeFaceFromWire(oc, scope, wire))
  return scope.track(makePrism(oc, scope, face, [0, 1, 0], 2 * L))
}

function splineProfilePrism(
  oc: OccModule,
  scope: DisposeScope,
  poles: Vec3[],
  height: number,
): OccShape {
  const spline = scope.track(makeBezierEdge(oc, scope, poles))
  const start = poles[0]
  const end = poles[poles.length - 1]
  const line = scope.track(makeLineEdge(oc, scope, end, start))
  const wire = scope.track(makeWire(oc, scope, [spline, line], { requireClosed: true }))
  const face = scope.track(makeFaceFromWire(oc, scope, wire))
  return scope.track(makePrism(oc, scope, face, [0, 0, 1], height))
}

function loftedCircles(oc: OccModule, scope: DisposeScope): OccShape {
  const base = scope.track(makeCircleEdge(oc, scope, [0, 0, 0], [0, 0, 1], [1, 0, 0], 5))
  const top = scope.track(makeCircleEdge(oc, scope, [2, 0, 5], [0, 0, 1], [1, 0, 0], 4))
  const baseWire = scope.track(makeWire(oc, scope, [base], { requireClosed: true }))
  const topWire = scope.track(makeWire(oc, scope, [top], { requireClosed: true }))
  const builder = scope.track(new oc.BRepOffsetAPI_ThruSections(true, false, 1e-6))
  builder.CheckCompatibility(true)
  builder.AddWire(scope.track(oc.TopoDS.Wire_1(baseWire)))
  builder.AddWire(scope.track(oc.TopoDS.Wire_1(topWire)))
  builder.Build(noProgress(oc))
  if (!builder.IsDone()) throw new Error('loft fixture failed to build')
  return scope.track(builder.Shape())
}

describe.skipIf(!oc)('exact face bounds (real OCC)', () => {
  it('a plane face bounds its wire exactly', () => {
    const scope = new DisposeScope()
    try {
      const box = scope.track(makeBoxAt(oc!, scope, [1, 2, 3], 10, 20, 5))
      const faces = rawFaces(oc!, scope, box)
      const top = faces.find((f) => f.surfaceType === 'flatface' && f.normal[2] > 0.9)!
      expect(top).toBeDefined()
      expectBounds(top.bounds, [1, 2, 8], [11, 22, 8], 1e-9)
    } finally {
      scope.dispose()
    }
  })

  it('a full sphere includes both poles and reads both degenerated edges', () => {
    const scope = new DisposeScope()
    try {
      const sphere = scope.track(new oc!.BRepPrimAPI_MakeSphere_5(
        scope.track(new oc!.gp_Pnt_3(2, -3, 4)), 5,
      ).Shape())
      expect(degeneratedEdgeCount(oc!, scope, sphere)).toBeGreaterThanOrEqual(2)
      const faces = rawFaces(oc!, scope, sphere)
      const sphereFace = facesOfType(faces, 'sphereface')[0]
      expect(sphereFace).toBeDefined()
      expectBounds(sphereFace.bounds, [-3, -8, -1], [7, 2, 9], 1e-6)
    } finally {
      scope.dispose()
    }
  })

  it('a sphere cap cut by a tilted plane includes the pole inside the wire circle', () => {
    const scope = new DisposeScope()
    try {
      const sphere = scope.track(new oc!.BRepPrimAPI_MakeSphere_5(
        scope.track(new oc!.gp_Pnt_3(0, 0, 0)), 10,
      ).Shape())
      const cutter = tiltedCutter(oc!, scope, 6, 0.3)
      const cap = scope.track(booleanWithHistoryMany(oc!, scope, sphere, [cutter], 'cut').shape)
      const faces = rawFaces(oc!, scope, cap)
      const capFace = facesOfType(faces, 'sphereface')[0]
      expect(capFace).toBeDefined()
      // The +Z pole (z = 10) is an interior point of the cap; the cut circle's
      // rim sits well below it.
      expect(capFace.bounds).toBeDefined()
      expect(capFace.bounds!.max[2]).toBeCloseTo(10, 5)
      expect(degeneratedEdgeCount(oc!, scope, cap)).toBeGreaterThanOrEqual(1)
    } finally {
      scope.dispose()
    }
  })

  it('a partial torus includes the interior tube extremes and exact rim', () => {
    const scope = new DisposeScope()
    try {
      const major = 10
      const minor = 3
      const shape = partialTorus(oc!, scope, major, minor)
      const faces = rawFaces(oc!, scope, shape)
      const torusFace = facesOfType(faces, 'torusface')[0]
      expect(torusFace).toBeDefined()
      const rim = major + minor / Math.SQRT2
      expectBounds(torusFace.bounds, [-rim, -rim, -minor], [rim, rim, minor], 1e-5)
    } finally {
      scope.dispose()
    }
  })

  it('a diagonal-wire torus keeps interior extrema the wire does not reach', () => {
    const scope = new DisposeScope()
    try {
      const torus = fullTorus(oc!, scope, 10, 3)
      // Cut away x >= 8: one face whose boundary wire is diagonal in (u, v).
      // Its interior still contains x = -13 and y = +-13.
      const cutter = xCutter(oc!, scope, 8, true)
      const cut = scope.track(booleanWithHistoryMany(oc!, scope, torus, [cutter], 'cut').shape)
      const faces = rawFaces(oc!, scope, cut)
      const torusFace = facesOfType(faces, 'torusface')[0]
      expect(torusFace).toBeDefined()
      expectBounds(torusFace.bounds, [-13, -13, -3], [8, 13, 3], 1e-5)
    } finally {
      scope.dispose()
    }
  })

  it('a cone frustum bounds its lateral face from the two rim circles', () => {
    const scope = new DisposeScope()
    try {
      const cone = scope.track(makeCone(oc!, scope, [0, 0, 0], [0, 0, 1], 5, 2, 6))
      const faces = rawFaces(oc!, scope, cone)
      const coneFace = facesOfType(faces, 'coneface')[0]
      expect(coneFace).toBeDefined()
      expectBounds(coneFace.bounds, [-5, -5, 0], [5, 5, 6], 1e-6)
    } finally {
      scope.dispose()
    }
  })

  it('a face with a hole wire keeps the outer wire bounds', () => {
    const scope = new DisposeScope()
    try {
      const box = scope.track(makeBoxAt(oc!, scope, [0, 0, 0], 20, 20, 10))
      const bore = scope.track(makeCylinder(oc!, scope, [10, 10, -1], [0, 0, 1], 4, 12))
      const plate = scope.track(booleanWithHistoryMany(oc!, scope, box, [bore], 'cut').shape)
      const faces = rawFaces(oc!, scope, plate)
      const top = faces.find((f) => f.surfaceType === 'flatface' && f.normal[2] > 0.9)!
      expect(top).toBeDefined()
      expectBounds(top.bounds, [0, 0, 10], [20, 20, 10], 1e-6)
    } finally {
      scope.dispose()
    }
  })

  it('a planar spline-wire face gets spline bounds; an unmodelled surface gets none', () => {
    const scope = new DisposeScope()
    try {
      const poles: Vec3[] = [[0, 0, 0], [2, 4, 0], [8, 4, 0], [10, 0, 0]]
      const shape = splineProfilePrism(oc!, scope, poles, 5)
      const faces = rawFaces(oc!, scope, shape)
      const bottom = faces.find((f) => f.surfaceType === 'flatface' && f.centroid[2] < 1)!
      expect(bottom).toBeDefined()
      // The cubic Bezier reaches y = 3 at t = 0.5; bounds are padded by the
      // spline tolerance on each side.
      expectBounds(bottom.bounds, [0, 0, 0], [10, 3, 0], 3 * SPLINE_BOUNDS_TOL)
      // The extrusion side is an unmodelled surface ('face'): no bounds.
      const side = faces.find((f) => f.surfaceType === 'face')
      expect(side).toBeDefined()
      expect(side!.bounds).toBeUndefined()
    } finally {
      scope.dispose()
    }
  })

  it('a BSpline surface face gets no bounds while its planar caps do', () => {
    const scope = new DisposeScope()
    try {
      const shape = loftedCircles(oc!, scope)
      const faces = rawFaces(oc!, scope, shape)
      const bspline = faces.filter((f) => f.surfaceType === 'face')
      expect(bspline.length).toBeGreaterThan(0)
      for (const face of bspline) expect(face.bounds).toBeUndefined()
      const caps = faces.filter((f) => f.surfaceType === 'flatface')
      expect(caps.length).toBeGreaterThan(0)
      for (const face of caps) expect(face.bounds).toBeDefined()
    } finally {
      scope.dispose()
    }
  })

  it('a spline edge that exhausts the depth cap leaves the face without bounds', () => {
    const scope = new DisposeScope()
    try {
      // A million-unit cubic Bezier needs more than depth 16 to reach the
      // absolute 1e-6 tolerance, so the face's flat faces lose their bounds.
      const poles: Vec3[] = [[0, 0, 0], [3e5, 6e5, 0], [7e5, 6e5, 0], [1e6, 0, 0]]
      const shape = splineProfilePrism(oc!, scope, poles, 1)
      const faces = rawFaces(oc!, scope, shape, 1e4)
      // The two caps are the faces carrying the spline edge; the flat side
      // face from the closing line still gets its line-wire bounds.
      const caps = faces.filter((f) => f.surfaceType === 'flatface' && Math.abs(f.normal[2]) > 0.9)
      expect(caps).toHaveLength(2)
      for (const face of caps) expect(face.bounds).toBeUndefined()
    } finally {
      scope.dispose()
    }
  })

  it('the helix oracle agrees with the adaptive bounds within tol', () => {
    const scope = new DisposeScope()
    try {
      const ref: HelixReference = {
        kind: 'cylinderface', axis: [0, 0, 1], origin: [0, 0, 0], radius: 10, extent: 100,
      }
      const def: HelixFeatureDef = {
        mode: 'pitch_turns', pitch: 3, turns: 2, hand: 'right', direction: 'normal',
        start_angle: 0, offset: 0,
      }
      const desc = helixFrame(ref, resolveHelixParams(def, ref), def)
      const edge = buildCurveEdge(oc!, scope, desc)
      const ad = scope.track(new oc!.BRepAdaptor_Curve_2(edge))
      const u0 = ad.FirstParameter()
      const u1 = ad.LastParameter()
      const bounds = adaptiveCurveBounds(ad, u0, u1)
      expect(bounds).not.toBeNull()
      if (!bounds) return

      // Dense uniform sampling of the exact helix parameters is independent of
      // the adaptive subdivision tree.
      const samples = 20001
      const end = endParam(desc)
      const min: Vec3 = [Infinity, Infinity, Infinity]
      const max: Vec3 = [-Infinity, -Infinity, -Infinity]
      for (let i = 0; i <= samples; i++) {
        const p = helixPoint(desc, (end * i) / samples)
        for (let k = 0; k < 3; k++) {
          if (p[k] < min[k]) min[k] = p[k]
          if (p[k] > max[k]) max[k] = p[k]
        }
      }
      for (let k = 0; k < 3; k++) {
        expect(bounds.min[k]).toBeLessThanOrEqual(min[k] + SPLINE_BOUNDS_TOL)
        expect(bounds.max[k]).toBeGreaterThanOrEqual(max[k] - SPLINE_BOUNDS_TOL)
        expect(Math.abs(bounds.min[k] - min[k])).toBeLessThan(2e-5)
        expect(Math.abs(bounds.max[k] - max[k])).toBeLessThan(2e-5)
      }
      // Every dense adaptor sample sits inside the published box.
      for (let i = 0; i <= 4000; i++) {
        const pnt = ad.Value(u0 + ((u1 - u0) * i) / 4000)
        const p: Vec3 = [pnt.X(), pnt.Y(), pnt.Z()]
        pnt.delete()
        for (let k = 0; k < 3; k++) {
          expect(p[k]).toBeGreaterThanOrEqual(bounds.min[k] - 1e-9)
          expect(p[k]).toBeLessThanOrEqual(bounds.max[k] + 1e-9)
        }
      }
    } finally {
      scope.dispose()
    }
  })

  it('depth-cap exhaustion on an edge omits bounds, refuses within, keeps direction', () => {
    const scope = new DisposeScope()
    try {
      const edge = scope.track(makeBezierEdge(oc!, scope, [[0, 0, 0], [3, 4, 0], [6, 4, 0], [10, 0, 0]]))
      const { ed } = edgeToGeom(oc!, scope, edge, { tolerance: 1e-12, maxDepth: 0 })
      expect(ed.kind).toBe('spline')
      if (ed.kind !== 'spline') return
      expect(ed.bounds).toBeUndefined()
      expect(ed.midpoint).toBeDefined()
      expect(ed.midTangent).toBeDefined()
      const part: PartResult = {
        id: 'body_spline',
        created_by: 'ex1',
        modified_by: [],
        edges: [ed],
        edge_queries: ['q_spline'],
        mesh: { vertices: [], faces: [] },
      }
      expect(bboxOf({
        part, partId: 'body_spline', kind: 'edge', index: 0, query: 'q_spline',
      })).toBeNull()
      expect(() => selectByPredicate(
        { kind: 'edge', where: { within: { axis: 'x', min: -100, max: 100 } } },
        { body_spline: part },
      )).toThrow(SelectorError)
      const tangent = ed.midTangent!
      const selected = selectByPredicate(
        { kind: 'edge', where: { parallel: tangent } },
        { body_spline: part },
      )
      expect(selected.queries).toEqual(['q_spline'])
    } finally {
      scope.dispose()
    }
  })

  it('reversed-parameter spline spans orient the midTangent from start to end', () => {
    const point = (x: number) => ({ X: () => x, Y: () => 0, Z: () => 0, delete: () => {} })
    class FakeAdaptor {
      GetType() { return { value: 99 } }
      FirstParameter() { return 1 }
      LastParameter() { return 0 }
      Value(u: number) { return point(u) }
      delete() {}
    }
    const fakeOc = {
      BRepAdaptor_Curve_2: FakeAdaptor,
      GeomAbs_CurveType: {
        GeomAbs_Line: { value: 0 },
        GeomAbs_Circle: { value: 1 },
        GeomAbs_Ellipse: { value: 2 },
      },
    } as unknown as OccModule
    const scope = new DisposeScope()
    try {
      const { ed } = edgeToGeom(fakeOc, scope, { delete: () => {} } as OccShape)
      expect(ed.kind).toBe('spline')
      if (ed.kind !== 'spline') return
      expect(ed.midTangent).toBeDefined()
      expect(ed.midTangent![0]).toBeCloseTo(-1, 12)
      expect(ed.midTangent![1]).toBeCloseTo(0, 12)
      expect(ed.midTangent![2]).toBeCloseTo(0, 12)
      expect(ed.midpoint![0]).toBeCloseTo(0.5, 12)
      expect(ed.points[0][0]).toBeCloseTo(1, 12)
      expect(ed.points[ed.points.length - 1][0]).toBeCloseTo(0, 12)
      expect(ed.bounds).toBeDefined()
      expect(ed.bounds!.min[0]).toBeLessThanOrEqual(0)
      expect(ed.bounds!.max[0]).toBeGreaterThanOrEqual(1)
    } finally {
      scope.dispose()
    }
  })

  it('readSolidEdges publishes bounds and midTangent on real spline edges', () => {
    const scope = new DisposeScope()
    try {
      const shape = splineProfilePrism(oc!, scope, [[0, 0, 0], [2, 4, 0], [8, 4, 0], [10, 0, 0]], 5)
      const rows = readSolidEdges(oc!, scope, shape)
      const spline = rows.map((r) => r.ed).find((e): e is Extract<EdgeData, { kind: 'spline' }> => e.kind === 'spline')
      expect(spline).toBeDefined()
      expect(spline!.midpoint).toBeDefined()
      expect(spline!.midTangent).toBeDefined()
      expect(spline!.bounds).toBeDefined()
      const len = Math.hypot(...spline!.midTangent!)
      expect(len).toBeCloseTo(1, 9)
      expect(spline!.bounds!.max[0]).toBeCloseTo(10, 5)
    } finally {
      scope.dispose()
    }
  })
})

describe('edgeBoundsExact near-zero circle span', () => {
  it('treats a zero-span circle wire as a full turn', () => {
    const xyz = (x: number, y: number, z: number) => ({
      X: () => x, Y: () => y, Z: () => z, delete: () => {},
    })
    class FakeCircleAdaptor {
      GetType() { return { value: 1 } }
      FirstParameter() { return 0.5 }
      LastParameter() { return 0.5 }
      Circle() {
        return {
          Location: () => xyz(1, 2, 3),
          Radius: () => 5,
          Axis: () => ({ Direction: () => xyz(0, 0, 1), delete: () => {} }),
          XAxis: () => ({ Direction: () => xyz(1, 0, 0), delete: () => {} }),
          delete: () => {},
        }
      }
      delete() {}
    }
    const fakeOc = {
      BRep_Tool: { Degenerated: () => false },
      BRepAdaptor_Curve_2: FakeCircleAdaptor,
      GeomAbs_CurveType: {
        GeomAbs_Line: { value: 0 },
        GeomAbs_Circle: { value: 1 },
        GeomAbs_Ellipse: { value: 2 },
      },
    } as unknown as OccModule
    const scope = new DisposeScope()
    try {
      const bounds = edgeBoundsExact(fakeOc, scope, { delete: () => {} } as OccShape, null)
      expect(bounds).toEqual({ min: [-4, -3, 3], max: [6, 7, 3] })
    } finally {
      scope.dispose()
    }
  })
})
