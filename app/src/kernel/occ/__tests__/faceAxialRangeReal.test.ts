// @vitest-environment node
//
// Real-OCC pins for faceAxialRange: a curved face's axial extent comes from the
// face-restricted adaptor's V range, relative to its surface frame origin. Each
// oracle is computed from the fixture geometry (the cut-plane angle, the cone
// frustum's slant and half-angle, the torus minor radius and V interval), never
// from First/LastVParameter, so the helper cannot pass by echoing itself.
//
// Skips when OCC is absent, like every *Real suite.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import {
  faceAxialRange,
  faceSurfaceFrame,
  faceSurfaceType,
  makeBezierEdge,
  makeBox,
  makeCone,
  makeCylinder,
  makeFaceFromWire,
  makeLineEdge,
  makePrism,
  makeWire,
  type Vec3,
} from '../primitives'
import { booleanWithHistoryMany } from '../booleans'
import { fullTorus, partialTorus, slantedCutCylinder, SLANT_HEIGHT, SLANT_MAX_Z } from './axialFixtures'
import type { OccModule, OccShape } from '../occTypes'

const oc = await loadOcc()

function facesOf(occ: OccModule, scope: DisposeScope, shape: OccShape): OccShape[] {
  const E = occ.TopAbs_ShapeEnum
  const exp = scope.track(new occ.TopExp_Explorer_2(shape, E.TopAbs_FACE, E.TopAbs_SHAPE))
  const out: OccShape[] = []
  for (; exp.More(); exp.Next()) out.push(scope.track(occ.TopoDS.Face_1(exp.Current())))
  return out
}

function soleFaceOfType(occ: OccModule, scope: DisposeScope, shape: OccShape, type: string): OccShape {
  const hits = facesOf(occ, scope, shape).filter((face) => faceSurfaceType(occ, scope, face) === type)
  expect(hits, `faces of type ${type}`).toHaveLength(1)
  return hits[0]
}

function borePlate(occ: OccModule, scope: DisposeScope): OccShape {
  const box = scope.track(makeBox(occ, scope, 20, 20, 10))
  const bore = scope.track(makeCylinder(occ, scope, [10, 10, -1], [0, 0, 1], 4, 12))
  return scope.track(booleanWithHistoryMany(occ, scope, box, [bore], 'cut').shape)
}

describe.skipIf(!oc)('faceAxialRange (real OCC)', () => {
  it('a full cylinder reports its height relative to the frame origin', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      const shape = scope.track(makeCylinder(occ, scope, [1, -2, 3], [0, 0, 1], 4, 10))
      const face = soleFaceOfType(occ, scope, shape, 'cylinderface')
      const frame = faceSurfaceFrame(occ, scope, face)!
      expect(frame.origin[0]).toBeCloseTo(1, 9)
      expect(frame.origin[1]).toBeCloseTo(-2, 9)
      expect(frame.origin[2]).toBeCloseTo(3, 9)
      const range = faceAxialRange(occ, scope, face)
      expect(range).not.toBeNull()
      expect(range!.lo).toBeCloseTo(0, 9)
      expect(range!.hi).toBeCloseTo(10, 9)
      expect(range!.hi - range!.lo).toBeCloseTo(10, 9)
    } finally {
      scope.dispose()
    }
  })

  it('a slanted-cut cylinder reports the cut-plane axial extreme, strictly below the full height', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      const shape = slantedCutCylinder(occ, scope)
      const face = soleFaceOfType(occ, scope, shape, 'cylinderface')
      const range = faceAxialRange(occ, scope, face)!
      // The ellipse rim peaks at y = radius on the cut plane, an interior apex;
      // the face spans the base z = 0 to SLANT_MAX_Z = cutZ + radius * tan(angle).
      expect(range.lo).toBeCloseTo(0, 9)
      expect(range.hi).toBeCloseTo(SLANT_MAX_Z, 9)
      expect(range.hi - range.lo).toBeLessThan(SLANT_HEIGHT)
    } finally {
      scope.dispose()
    }
  })

  it('a narrowing cone frustum reports slant span times cos(semi-angle) and has a negative SemiAngle', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      const radiusBase = 5
      const radiusTop = 2
      const height = 6
      const shape = scope.track(makeCone(occ, scope, [0, 0, 0], [0, 0, 1], radiusBase, radiusTop, height))
      const face = soleFaceOfType(occ, scope, shape, 'coneface')
      // Precondition: this fixture uses OCC's negative-semi-angle cone.
      const raw = scope.track(new occ.BRepAdaptor_Surface_2(face, true))
      const cone = scope.track(raw.Cone())
      expect(cone.SemiAngle()).toBeLessThan(0)
      // Oracle: slant span is sqrt(height^2 + (r1 - r2)^2), its axial projection
      // multiplies by cos(atan((r1 - r2) / height)), which collapses to height.
      const semi = Math.atan((radiusBase - radiusTop) / height)
      const slant = Math.hypot(height, radiusBase - radiusTop)
      const expectedExtent = slant * Math.cos(semi)
      const range = faceAxialRange(occ, scope, face)
      expect(range).not.toBeNull()
      expect(range!.lo).toBeCloseTo(0, 9)
      expect(range!.hi - range!.lo).toBeCloseTo(expectedExtent, 9)
      expect(range!.hi - range!.lo).toBeCloseTo(height, 9)
    } finally {
      scope.dispose()
    }
  })

  it('a partial torus covering both pi/2 and -pi/2 includes the interior sin extrema', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      const major = 10
      const minor = 3
      const shape = partialTorus(occ, scope, major, minor)
      const face = soleFaceOfType(occ, scope, shape, 'torusface')
      const raw = scope.track(new occ.BRepAdaptor_Surface_2(face, true))
      const v0 = raw.FirstVParameter()
      const v1 = raw.LastVParameter()
      // Precondition: a genuinely partial V interval, yet one containing both
      // extrema pi/2 and 3*pi/2 (= -pi/2).
      expect(v1 - v0).toBeLessThan(2 * Math.PI)
      expect(v0).toBeLessThan(Math.PI / 2)
      expect(v1).toBeGreaterThan(3 * Math.PI / 2)
      const range = faceAxialRange(occ, scope, face)
      expect(range).not.toBeNull()
      // Oracle: sin over the interval spans both -1 and +1, so the axial range
      // is [-minor, +minor], not the narrower endpoint sin values.
      expect(range!.lo).toBeCloseTo(-minor, 9)
      expect(range!.hi).toBeCloseTo(minor, 9)
      const endpointLo = Math.min(minor * Math.sin(v0), minor * Math.sin(v1))
      expect(endpointLo).toBeCloseTo(-minor / Math.SQRT2, 9)
    } finally {
      scope.dispose()
    }
  })

  it('a full torus reports [-minor, +minor]', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      const minor = 3
      const shape = fullTorus(occ, scope, 10, minor)
      const face = soleFaceOfType(occ, scope, shape, 'torusface')
      const range = faceAxialRange(occ, scope, face)
      expect(range).not.toBeNull()
      expect(range!.lo).toBeCloseTo(-minor, 9)
      expect(range!.hi).toBeCloseTo(minor, 9)
    } finally {
      scope.dispose()
    }
  })

  it('a REVERSED bore wall reports the same axial range as its frame axis, not negated', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      const shape = borePlate(occ, scope)
      const face = soleFaceOfType(occ, scope, shape, 'cylinderface')
      const oriented = face as OccShape & { Orientation_1(): { value: number } }
      expect(oriented.Orientation_1().value).toBe(occ.TopAbs_Orientation.TopAbs_REVERSED.value)
      const frame = faceSurfaceFrame(occ, scope, face)!
      const range = faceAxialRange(occ, scope, face)
      expect(range).not.toBeNull()
      expect(range!.hi - range!.lo).toBeCloseTo(10, 9)
      const at = (t: number): Vec3 => [
        frame.origin[0] + frame.axis[0] * t,
        frame.origin[1] + frame.axis[1] * t,
        frame.origin[2] + frame.axis[2] * t,
      ]
      // The bore cutter starts at z = -1, so the wall z 0..10 is V 1..11.
      expect(range!.lo).toBeCloseTo(1, 9)
      expect(range!.hi).toBeCloseTo(11, 9)
      expect(at(range!.lo)[2]).toBeCloseTo(0, 9)
      expect(at(range!.hi)[2]).toBeCloseTo(10, 9)
    } finally {
      scope.dispose()
    }
  })

  it('returns null for planes, spheres and non-analytic surfaces', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      const box = scope.track(makeBox(occ, scope, 4, 5, 6))
      const plane = facesOf(occ, scope, box).find((f) => faceSurfaceType(occ, scope, f) === 'flatface')
      expect(plane).toBeDefined()
      expect(faceAxialRange(occ, scope, plane!)).toBeNull()
      const sphere = scope.track(
        new occ.BRepPrimAPI_MakeSphere_5(scope.track(new occ.gp_Pnt_3(0, 0, 0)), 5).Shape(),
      )
      expect(faceAxialRange(occ, scope, soleFaceOfType(occ, scope, sphere, 'sphereface'))).toBeNull()
      const bez = scope.track(makeBezierEdge(occ, scope, [[0, 0, 0], [3, 2, 0], [6, -2, 0], [10, 0, 0]]))
      const line = scope.track(makeLineEdge(occ, scope, [10, 0, 0], [0, 0, 0]))
      const wire = scope.track(makeWire(occ, scope, [bez, line], { requireClosed: true }))
      const profile = scope.track(makeFaceFromWire(occ, scope, wire))
      const prism = scope.track(makePrism(occ, scope, profile, [0, 0, 1], 5))
      const nonAnalytic = facesOf(occ, scope, prism)
        .find((f) => faceSurfaceType(occ, scope, f) === 'face')
      expect(nonAnalytic).toBeDefined()
      expect(faceAxialRange(occ, scope, nonAnalytic!)).toBeNull()
    } finally {
      scope.dispose()
    }
  })
})
