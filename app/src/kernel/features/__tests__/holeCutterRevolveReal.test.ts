// @vitest-environment node
//
// The hole cutter is one closed half-profile revolved 360 degrees (except a
// simple hole with no drill point, which stays the plain bore cylinder). These
// real-OCC tests pin the five cut styles' analytic volume, their exact face
// roles (one face per role), BRepCheck validity, and the cylinder seam plane
// matching the old cylinder primitives' gp_Ax2 X direction.
//
// Skips when OCC.js is absent.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { DisposeScope } from '../../occ/disposeScope'
import { buildCutter } from '../hole'
import { makeCylinderWithFaces, type Vec3 } from '../../occ/primitives'
import { volumeOf } from '../../occ/volume'
import type { HoleFaceRole } from '../../constructionName'
import type { OccModule, OccShape, OccSubShape } from '../../occ/occTypes'

const oc = await loadOcc()

const START: Vec3 = [1, -2, 3]
const AXIS: Vec3 = [0.48, 0.6, 0.64]
const RADIUS = 2
const BORE_LENGTH = 10
const CB_RADIUS = 3
const CB_DEPTH = 3
const CONE_HEIGHT = 2
const TIP_HEIGHT = 1.5

function scaled(point: Vec3, s: number): Vec3 {
  return [point[0] + AXIS[0] * s, point[1] + AXIS[1] * s, point[2] + AXIS[2] * s]
}

function exploreFaces(oc2: OccModule, scope: DisposeScope, shape: OccShape): OccSubShape[] {
  const E = oc2.TopAbs_ShapeEnum
  const exp = scope.track(new oc2.TopExp_Explorer_2(shape, E.TopAbs_FACE, E.TopAbs_SHAPE))
  const out: OccSubShape[] = []
  for (; exp.More(); exp.Next()) {
    out.push(scope.track(oc2.TopoDS.Face_1(scope.track(exp.Current()))) as OccSubShape)
  }
  return out
}

/** The unit radial direction of the first vertex of a face's seam edge. */
function seamRadialDirection(
  oc2: OccModule,
  scope: DisposeScope,
  face: OccShape,
  origin: Vec3,
  axis: Vec3,
): Vec3 {
  const E = oc2.TopAbs_ShapeEnum
  const exp = scope.track(new oc2.TopExp_Explorer_2(face, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  let seam: OccShape | null = null
  for (; exp.More(); exp.Next()) {
    const edge = scope.track(oc2.TopoDS.Edge_1(scope.track(exp.Current())))
    if (oc2.BRep_Tool.IsClosed_2(edge, face)) {
      seam = edge
      break
    }
  }
  expect(seam).not.toBeNull()
  const vexp = scope.track(new oc2.TopExp_Explorer_2(seam!, E.TopAbs_VERTEX, E.TopAbs_SHAPE))
  expect(vexp.More()).toBe(true)
  const vertex = scope.track(oc2.TopoDS.Vertex_1(scope.track(vexp.Current())))
  const p = scope.track(oc2.BRep_Tool.Pnt(vertex))
  const dx = p.X() - origin[0]
  const dy = p.Y() - origin[1]
  const dz = p.Z() - origin[2]
  const along = dx * axis[0] + dy * axis[1] + dz * axis[2]
  const rx = dx - along * axis[0]
  const ry = dy - along * axis[1]
  const rz = dz - along * axis[2]
  const len = Math.hypot(rx, ry, rz)
  return [rx / len, ry / len, rz / len]
}

function faceOfRole(roles: ReadonlyArray<[OccSubShape, HoleFaceRole]>, role: HoleFaceRole): OccShape | null {
  const entry = roles.find(([, value]) => value === role)
  return entry ? entry[0] : null
}

function expectedVolume(style: string, tipHeight: number, reach: number): number {
  const bore = Math.PI * RADIUS * RADIUS * BORE_LENGTH
  const tip = tipHeight > 0 ? (Math.PI * RADIUS * RADIUS * tipHeight) / 3 : 0
  if (style === 'counterbore') {
    return bore + tip + Math.PI * (CB_RADIUS * CB_RADIUS - RADIUS * RADIUS) * (reach + CB_DEPTH)
  }
  if (style === 'countersink') {
    const slope = (CB_RADIUS - RADIUS) / CONE_HEIGHT
    const mouth = CB_RADIUS + reach * slope
    const height = CONE_HEIGHT + reach
    const cone = (Math.PI * height / 3) * (mouth * mouth + mouth * RADIUS + RADIUS * RADIUS)
    return bore + tip + cone - Math.PI * RADIUS * RADIUS * height
  }
  return bore + tip
}

interface StyleCase {
  name: string
  style: string
  tipHeight: number
  overhang: number
  airGap: number
  roles: HoleFaceRole[]
}

const CASES: StyleCase[] = [
  { name: 'simple+tip', style: 'simple', tipHeight: TIP_HEIGHT, overhang: 0, airGap: 0,
    roles: ['bore', 'mouth', 'tip'] },
  { name: 'counterbore', style: 'counterbore', tipHeight: 0, overhang: 1, airGap: 0.5,
    roles: ['bore', 'floor', 'mouth', 'step_floor', 'step_wall'] },
  { name: 'counterbore+tip', style: 'counterbore', tipHeight: TIP_HEIGHT, overhang: 0, airGap: 0,
    roles: ['bore', 'mouth', 'step_floor', 'step_wall', 'tip'] },
  { name: 'countersink', style: 'countersink', tipHeight: 0, overhang: 1, airGap: 0.5,
    roles: ['bore', 'floor', 'mouth', 'sink'] },
  { name: 'countersink+tip', style: 'countersink', tipHeight: TIP_HEIGHT, overhang: 0, airGap: 0,
    roles: ['bore', 'mouth', 'sink', 'tip'] },
]

describe.skipIf(!oc)('hole cutter revolve (real OCC)', () => {
  for (const c of CASES) {
    it(`${c.name}: analytic volume, exact face roles, valid solid and matching seam plane`, () => {
      const scope = new DisposeScope()
      try {
        const mouth = scaled(START, c.overhang)
        const cutter = buildCutter(
          oc!, scope, c.style, START, AXIS, mouth, AXIS, c.airGap, c.overhang,
          RADIUS, BORE_LENGTH, CB_RADIUS, CB_DEPTH, CONE_HEIGHT, c.tipHeight,
        )
        const expected = expectedVolume(c.style, c.tipHeight, c.overhang + c.airGap)
        const volume = Math.abs(volumeOf(oc!, scope, cutter.shape))
        expect(Math.abs(volume - expected) / expected).toBeLessThan(1e-9)

        expect(scope.track(new oc!.BRepCheck_Analyzer(cutter.shape, true, false, false)).IsValid_2()).toBe(true)

        const faceList = exploreFaces(oc!, scope, cutter.shape)
        const roles = [...cutter.roles.entries()]
        expect(roles.length).toBe(c.roles.length)
        expect(faceList.length).toBe(c.roles.length)
        const roleNames = roles.map(([, role]) => role).sort()
        expect(roleNames).toEqual([...c.roles].sort())
        const onSolid = faceList.map((face) => cutter.roles.get(face))
        expect(onSolid.filter((role): role is HoleFaceRole => role !== undefined).sort()).toEqual([...c.roles].sort())

        const reference = makeCylinderWithFaces(oc!, scope, START, AXIS, RADIUS, BORE_LENGTH)
        const referenceDir = seamRadialDirection(oc!, scope, reference.faces.lateral, START, AXIS)
        for (const role of ['bore', 'step_wall'] as const) {
          const face = faceOfRole(roles, role)
          if (face === null) continue
          const dir = seamRadialDirection(oc!, scope, face, START, AXIS)
          expect(dir[0]).toBeCloseTo(referenceDir[0], 9)
          expect(dir[1]).toBeCloseTo(referenceDir[1], 9)
          expect(dir[2]).toBeCloseTo(referenceDir[2], 9)
        }
      } finally {
        scope.dispose()
      }
    })
  }
})
