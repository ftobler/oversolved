// The snap helper's unit table: for every kind it can place from, the snapped
// pose drives that kind's residual to (numerically) zero, computed with the
// formulas mate_residuals.rs pushes. A roll-free kind must not gain a twist
// about the mover's own axis, so a hinge or a slide keeps the roll it had.
// The residual mirror here is deliberately independent of mateSnap.ts: a table
// checked with the helper's own algebra would prove nothing.

import { describe, expect, it } from 'vitest'
import type { MateKind, MateOffset, Transform3D } from '@/types/cad'
import type { AnchorPose } from '@/kernel/partBundle'
import { cross, dot, normalize } from '@/utils/gizmoMath'
import { mateOffsetVector } from '@/utils/mateKinds'
import { rollAboutAxisDeg } from '@/utils/mateOrientation'
import { nearestQuarterTurnDeg, snapPoseForMate, type MateMover, type MateSnapParams } from '@/utils/mateSnap'
import {
  makeTransform, quatFromAxisAngle, quatMultiply, quatNormalize, rotateVector, transformQuat,
  transformTranslation, type Quat, type Vec3,
} from '@/utils/transform3d'

const DEG = Math.PI / 180

const LOCAL_A: AnchorPose = { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], x_axis: [0, 1, 0] }
const LOCAL_B: AnchorPose = { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], x_axis: [0, 1, 0] }

/** A posed anchor: the anchor table holds LOCAL anchors carried into the part's
 *  world pose, the rule solveAssembly publishes. */
function posed(pose: Transform3D, local: AnchorPose): AnchorPose {
  const q = transformQuat(pose)
  const p = rotateVector(q, local.point as Vec3)
  const t = transformTranslation(pose)
  return {
    kind: local.kind,
    point: [p[0] + t[0], p[1] + t[1], p[2] + t[2]],
    axis: rotateVector(q, local.axis),
    ...(local.x_axis !== undefined && { x_axis: rotateVector(q, local.x_axis) }),
  }
}

const POSE_A = makeTransform([3, -2, 5], quatFromAxisAngle([0, 1, 0], 15 * DEG))
const POSE_B = makeTransform(
  [20, -7, 3],
  quatMultiply(quatFromAxisAngle([1, 0, 0], 25 * DEG), quatFromAxisAngle([0, 0, 1], 40 * DEG)),
)

const A0 = posed(POSE_A, LOCAL_A)
const B0 = posed(POSE_B, LOCAL_B)

function unit(v: Vec3): Vec3 {
  return normalize(v) ?? [0, 0, 1]
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
}

function norm(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}

function wrapPi(rad: number): number {
  return Math.atan2(Math.sin(rad), Math.cos(rad))
}

/** A's local anchor axis, the frame `mate.offset` is authored in. */
function axisALocal(poseOfA: Transform3D, poseA: AnchorPose): Vec3 {
  const q = transformQuat(poseOfA)
  return rotateVector([-q[0], -q[1], -q[2], q[3]], poseA.axis)
}

/** The mate-side offset in world space, exactly as solveAssembly encodes it. */
function offsetWorld(params: MateSnapParams, poseOfA: Transform3D, poseA: AnchorPose): Vec3 {
  return rotateVector(transformQuat(poseOfA), mateOffsetVector(params.offset, axisALocal(poseOfA, poseA)))
}

function axialOffset(params: MateSnapParams, poseOfA: Transform3D, poseA: AnchorPose): number {
  const local = mateOffsetVector(params.offset, axisALocal(poseOfA, poseA))
  const axis = axisALocal(poseOfA, poseA)
  const n = norm(axis)
  return n < 1e-10 ? 0 : dot(local, axis) / n
}

/** The residual rows mate_residuals.rs pushes for one kind, at world anchors. */
function residuals(
  kind: MateKind,
  params: MateSnapParams,
  poseA: AnchorPose,
  poseB: AnchorPose,
  poseOfA: Transform3D,
): number[] {
  const s = params.flip === true ? -1 : 1
  const pa = poseA.point as Vec3
  const pb = poseB.point as Vec3
  const a = unit(poseA.axis)
  const b = unit(poseB.axis)
  const axisDiff = norm(sub(a, scale(b, s)))
  const off = offsetWorld(params, poseOfA, poseA)
  const axialW = scale(a, axialOffset(params, poseOfA, poseA))
  const target = (params.angle ?? 0) * DEG
  const roll = (xa: Vec3 | undefined, xb: Vec3 | undefined, axis: Vec3): number => (
    xa && xb ? rollAboutAxisDeg(xa, xb, axis) * DEG - target : 0
  )

  switch (kind) {
    case 'fixed':
      return [...sub(add(pa, off), pb), axisDiff, Math.abs(wrapPi(roll(poseA.x_axis, poseB.x_axis, a)))]
    case 'spherical':
      return sub(pa, pb)
    case 'parallel':
      return [axisDiff]
    case 'sliding':
      return [
        axisDiff,
        ...cross(sub(pa, pb), a),
        Math.abs(wrapPi(roll(poseA.x_axis, poseB.x_axis, a))),
      ]
    case 'rotating':
      return [...sub(add(pa, axialW), pb), axisDiff]
    case 'sliding_rotating':
      return [axisDiff, ...cross(sub(pa, pb), a)]
    case 'parallel_plane_distance':
      return [Math.abs(dot(sub(pb, pa), a) - axialOffset(params, poseOfA, poseA)), axisDiff]
    default:
      return []
  }
}

function maxAbs(rows: number[]): number {
  return rows.reduce((m, r) => Math.max(m, Math.abs(r)), 0)
}

/** The short-arc rotation applied by the snap, and its twist about `axis`
 *  (radians, in (-pi, pi]). */
function appliedTwist(before: Transform3D, after: Transform3D, axis: Vec3): number {
  const qb = transformQuat(before)
  const qa = transformQuat(after)
  const inverse: Quat = [-qb[0], -qb[1], -qb[2], qb[3]]
  const q = quatNormalize(quatMultiply(qa, inverse))
  return 2 * Math.atan2(dot([q[0], q[1], q[2]], unit(axis)), q[3])
}

const KINDS: PlaceKind[] = [
  'fixed', 'sliding', 'rotating', 'sliding_rotating', 'spherical', 'parallel', 'parallel_plane_distance',
]

type PlaceKind = Exclude<MateKind, 'tangential' | 'copy_rotation'>

const PARAMS: Record<PlaceKind, MateSnapParams> = {
  fixed: { flip: false, angle: 37, offset: { x: 2, y: -1, z: 3 } },
  sliding: { flip: false, angle: 37 },
  rotating: { flip: true, offset: { x: 0, y: 0, z: 4 } },
  sliding_rotating: { flip: true },
  spherical: {},
  parallel: { flip: true },
  parallel_plane_distance: { flip: false, offset: { x: 0, y: 0, z: 6 } },
}

const ROLL_FREE: ReadonlySet<MateKind> = new Set([
  'rotating', 'sliding_rotating', 'spherical', 'parallel', 'parallel_plane_distance',
])

function snap(mover: MateMover, kind: PlaceKind, params: MateSnapParams = PARAMS[kind]) {
  const next = snapPoseForMate(kind, params, A0, B0, { a: POSE_A, b: POSE_B }, mover)
  const anchor = mover === 'b' ? B0 : A0
  const pose = mover === 'b' ? POSE_B : POSE_A
  const world = posed(next, mover === 'b' ? LOCAL_B : LOCAL_A)
  return { pose, next, anchor, world }
}

describe('snapPoseForMate residual table', () => {
  for (const kind of KINDS) {
    for (const mover of ['a', 'b'] as const) {
      it(`places the ${mover} side for ${kind}`, () => {
        const params = PARAMS[kind]
        const { next, world } = snap(mover, kind)
        const poseA = mover === 'a' ? next : POSE_A
        const anchorsA = mover === 'a' ? world : A0
        const anchorsB = mover === 'b' ? world : B0
        expect(maxAbs(residuals(kind, params, anchorsA, anchorsB, poseA))).toBeLessThan(1e-9)
      })
    }
  }

  it('leaves a roll-free kind with the twist it had about its own axis', () => {
    for (const kind of KINDS.filter(k => ROLL_FREE.has(k))) {
      for (const mover of ['a', 'b'] as const) {
        const { pose, next, anchor } = snap(mover, kind)
        expect(Math.abs(appliedTwist(pose, next, anchor.axis))).toBeLessThan(1e-9)
      }
    }
  })

  it('keeps the solver roll for a roll-free kind whose axes were already aligned', () => {
    // With the axes parallel the snap has no axis rotation to make, so the
    // measured roll is purely the part's own and must survive unchanged.
    const rolled = makeTransform(
      [20, 0, 0],
      quatMultiply(transformQuat(POSE_A), quatFromAxisAngle([0, 0, 1], 40 * DEG)),
    )
    const rolledAnchor = posed(rolled, LOCAL_B)
    for (const kind of ['rotating', 'sliding_rotating', 'parallel_plane_distance'] as PlaceKind[]) {
      const params = { ...PARAMS[kind], flip: false }
      const next = snapPoseForMate(kind, params, A0, rolledAnchor, { a: POSE_A, b: rolled }, 'b')
      const after = posed(next, LOCAL_B)
      expect(rollAboutAxisDeg(A0.x_axis!, after.x_axis!, A0.axis)).toBeCloseTo(
        rollAboutAxisDeg(A0.x_axis!, rolledAnchor.x_axis!, A0.axis), 9,
      )
    }
  })

  it('turns a parallel part about its picked anchor without moving it', () => {
    const next = snapPoseForMate('parallel', { flip: false }, A0, B0, { a: POSE_A, b: POSE_B }, 'b')
    const after = posed(next, LOCAL_B)
    expect(after.point[0]).toBeCloseTo(B0.point[0], 9)
    expect(after.point[1]).toBeCloseTo(B0.point[1], 9)
    expect(after.point[2]).toBeCloseTo(B0.point[2], 9)
    expect(after.axis[0]).toBeCloseTo(A0.axis[0], 9)
    expect(after.axis[2]).toBeCloseTo(A0.axis[2], 9)
  })

  it('leaves the kinds it cannot place from untouched', () => {
    const offset: MateOffset = 1
    for (const kind of ['tangential', 'copy_rotation'] as MateKind[]) {
      const next = snapPoseForMate(kind, { offset }, A0, B0, { a: POSE_A, b: POSE_B }, 'b')
      expect(next).toBe(POSE_B)
    }
  })
})

// ─── The quarter turn a pick infers ───

/** A part turned `roll` degrees about the shared axis of A, on the side `flip`
 *  names, its axis then tilted off A's by `tilt` degrees. The tilt axis is
 *  square to A's axis, so the snap's minimal alignment undoes exactly it. */
function rolledPose(roll: number, flip: boolean, tilt: number): Transform3D {
  const about = (axis: Vec3, deg: number): Quat => quatFromAxisAngle(axis, deg * DEG)
  // A half turn about the frame vector (+Y local) opposes the axes and keeps
  // that vector, so the roll reads the same on either side.
  const side: Quat = flip ? about([0, 1, 0], 180) : [0, 0, 0, 1]
  const local = quatMultiply(about([0.6, 0.8, 0], tilt), quatMultiply(about([0, 0, 1], roll), side))
  return makeTransform([20, -7, 3], quatMultiply(transformQuat(POSE_A), local))
}

/** How far the snap to `angle` rolls the mover once its axes are aligned: the
 *  alignment is the roll-free snap, so what separates the two is the roll. */
function snapRollDeg(b: Transform3D, flip: boolean, angle: number, mover: MateMover): number {
  const anchorB = posed(b, LOCAL_B)
  const poses = { a: POSE_A, b }
  const [aligned, snapped] = (['parallel', 'fixed'] as const).map(kind => (
    transformQuat(snapPoseForMate(kind, { flip, angle }, A0, anchorB, poses, mover))
  ))
  const d = Math.abs(aligned.reduce((sum, c, i) => sum + c * snapped[i], 0))
  return (2 * Math.acos(Math.min(1, d))) / DEG
}

describe('nearestQuarterTurnDeg', () => {
  const EXPECTED: [number, number][] = [[10, 0], [80, 90], [100, 90], [200, 180], [280, 270], [350, 0]]

  for (const flip of [false, true]) {
    for (const tilt of [0, 30]) {
      it(`takes the nearest quarter (flip ${flip}, axes tilted ${tilt})`, () => {
        for (const [roll, quarter] of EXPECTED) {
          const b = rolledPose(roll, flip, tilt)
          expect(nearestQuarterTurnDeg(A0, posed(b, LOCAL_B), flip), `roll ${roll}`).toBe(quarter)
        }
      })
    }
  }

  it('takes the smaller angle exactly between two quarters, whatever the rounding', () => {
    for (const [middle, quarter] of [[45, 0], [135, 90], [225, 180], [315, 0]]) {
      for (const noise of [-5e-7, 0, 5e-7]) {
        const b = rolledPose(middle + noise, false, 0)
        expect(nearestQuarterTurnDeg(A0, posed(b, LOCAL_B), false), `${middle} ${noise}`).toBe(quarter)
      }
    }
    expect(nearestQuarterTurnDeg(A0, posed(rolledPose(45.001, false, 0), LOCAL_B), false)).toBe(90)
  })

  it('measures after the axes are aligned, so a steep tilt cannot shift the quarter', () => {
    for (const [roll, quarter] of [[44, 0], [46, 90], [134, 90], [136, 180]]) {
      const b = rolledPose(roll, false, 70)
      expect(nearestQuarterTurnDeg(A0, posed(b, LOCAL_B), false), `roll ${roll}`).toBe(quarter)
    }
  })

  it('has nothing to measure without a posed frame', () => {
    expect(nearestQuarterTurnDeg(A0, { ...B0, x_axis: undefined }, false)).toBeNull()
  })

  it('needs no more roll than any other quarter, whichever part moves', () => {
    // A seeded LCG: the poses are random but the same on every run.
    let seed = 20261222
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    for (let i = 0; i < 200; i++) {
      const q = quatNormalize([next() - 0.5, next() - 0.5, next() - 0.5, next() - 0.5])
      const b = makeTransform([next() * 50, next() * 50, next() * 50], q)
      const anchorB = posed(b, LOCAL_B)
      const flip = dot(A0.axis, anchorB.axis) < 0
      const picked = nearestQuarterTurnDeg(A0, anchorB, flip)!
      for (const mover of ['a', 'b'] as const) {
        const roll = snapRollDeg(b, flip, picked, mover)
        expect(roll).toBeLessThan(45 + 1e-4)
        for (const other of [0, 90, 180, 270]) {
          expect(roll).toBeLessThan(snapRollDeg(b, flip, other, mover) + 1e-4)
        }
      }
    }
  })
})
