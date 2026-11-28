// The authoring-time snap: when a pick completes a mate's reference pair, the
// picked part (or the other one, when the picked part is fixed) moves to the
// pose the mate at its CURRENT params asks for. The editor no longer freezes the
// on-screen angle/offset into the mate (that is the drive's opt-in capture), so
// without this a free pair would be split between the two parts by the solver's
// seed anchor and neither would visibly land on the other. The mate's params are
// the target: an absent angle/offset means 0, so a fresh weld snaps the anchors
// together.
//
// Pure: world-space anchor poses plus both parts' transforms in, a snapped
// transform out. Viewport-free and store-free, so the pose maths is unit-tested
// per kind (utils/__tests__/mateSnap.test.ts). The residual formulas it targets
// are mate_residuals.rs's; assemblySeed.ts places a body with the same closed
// forms, but that runs before the solve on a seed vector and this runs against
// the solved anchor table the editor authored from.

import type { MateKind, MateOffset, Transform3D } from '@/types/cad'
import type { AnchorPose } from '@/kernel/partBundle'
import { dot } from '@/utils/gizmoMath'
import { mateCapturesAngle, mateOffsetVector, mateReadsAxis } from '@/utils/mateKinds'
import { rollAboutAxisDeg } from '@/utils/mateOrientation'
import {
  makeTransform, quatBetweenDirections, quatFromAxisAngle, quatMultiply, quatNormalize,
  rotateVector, transformQuat, transformTranslation,
  type Quat, type Vec3,
} from '@/utils/transform3d'

/** The authored params the snap targets. A subset of MateFeatureDef so a caller
 *  can pass the mate def straight through. */
export interface MateSnapParams {
  flip?: boolean
  offset?: MateOffset
  angle?: number
}

/** Which of the mate's two references names the part this call moves. */
export type MateMover = 'a' | 'b'

/** The current world transform of each side's part. Both are needed even when
 *  one side moves: `offset` lives in A's LOCAL frame, so rotating it needs A's
 *  own pose, not the mover's. The assembly frame's pose is the identity. */
export interface MateSnapPoses {
  a: Transform3D
  b: Transform3D
}

const DEG = Math.PI / 180

function unit(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2])
  if (n === 0 || !Number.isFinite(n)) return [0, 0, 1]
  return [v[0] / n, v[1] / n, v[2] / n]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
}

function invertQuat(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]]
}

/** Wrap a degree delta into (-180, 180] so the roll step takes the near way. */
function wrapDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0
  const wrapped = ((deg % 360) + 360) % 360
  return wrapped > 180 ? wrapped - 360 : wrapped
}

/** `mate.offset` in A's LOCAL frame, the frame the solver reads it in. The
 *  scalar authoring form expands against A's local anchor axis. */
function offsetLocal(poseA: AnchorPose, poses: MateSnapPoses, params: MateSnapParams): Vec3 {
  const axisALocal = rotateVector(invertQuat(transformQuat(poses.a)), poseA.axis)
  return mateOffsetVector(params.offset, axisALocal)
}

/** The axial part of the local offset, as a local vector along A's anchor axis
 *  (mate.rs `axial_offset_vector`); rotating it to the world is the caller's
 *  job. Tangential and parallel_plane_distance read only the scalar. */
function axialLocal(offset: Vec3, poseA: AnchorPose, poses: MateSnapPoses): Vec3 {
  const axisALocal = rotateVector(invertQuat(transformQuat(poses.a)), poseA.axis)
  const n = Math.hypot(axisALocal[0], axisALocal[1], axisALocal[2])
  if (n < 1e-10) return [0, 0, 0]
  const s = dot(offset, axisALocal) / (n * n)
  return scale(axisALocal, s)
}

/** The scalar baked offset along A's axis, for the one-distance kinds. */
function axialScalar(offset: Vec3, poseA: AnchorPose, poses: MateSnapPoses): number {
  const axisALocal = rotateVector(invertQuat(transformQuat(poses.a)), poseA.axis)
  const n = Math.hypot(axisALocal[0], axisALocal[1], axisALocal[2])
  return n < 1e-10 ? 0 : dot(offset, axisALocal) / n
}

/** The orientation the snapped part should hold: the minimal rotation onto the
 *  other anchor's axis (respecting `flip`), then, for the kinds that read an
 *  absolute roll target, the twist to the mate's `angle` about the shared axis.
 *  A pair whose anchor carries no posed canonical frame skips the roll step
 *  rather than inventing one, exactly like the capture does. */
function snappedQuat(
  kind: MateKind,
  params: MateSnapParams,
  poseA: AnchorPose,
  poseB: AnchorPose,
  mover: MateMover,
  current: Quat,
): Quat {
  if (!mateReadsAxis(kind)) return current
  const s = params.flip === true ? -1 : 1
  const aAxis = unit(poseA.axis)
  const bAxis = unit(poseB.axis)
  // The residual is `a_w - s * b_w`; the mover's axis is driven onto the other
  // side's target, whichever side moves.
  const [from, to] = mover === 'b' ? [bAxis, scale(aAxis, s)] : [aAxis, scale(bAxis, s)]
  let q = quatNormalize(quatMultiply(quatBetweenDirections(from, to), current))

  if (!mateCapturesAngle(kind) || poseA.x_axis === undefined || poseB.x_axis === undefined) return q

  // The rotation the alignment just applied, as a world delta: the solver's
  // perps are rigid to each part, so the moving side's world frame must be
  // carried through the delta rather than through the absolute orientation.
  const aligned: Quat = quatNormalize(quatMultiply(q, invertQuat(current)))
  // A's axis is the roll measurement's reference. It only moves when A is the
  // mover; an alignment delta applied to B leaves it alone.
  const axis = mover === 'b' ? aAxis : rotateVector(aligned, aAxis)
  const xa = mover === 'b' ? poseA.x_axis : rotateVector(aligned, poseA.x_axis)
  const xb = mover === 'b' ? rotateVector(aligned, poseB.x_axis) : poseB.x_axis
  const target = typeof params.angle === 'number' ? params.angle : 0
  const roll = rollAboutAxisDeg(xa, xb, axis)
  // `abs_roll_residual` measures xa -> xb about A's (unit) axis. Moving B by +d
  // about that axis raises the roll by d; moving A by +d lowers it by d because
  // xa is the frame that turned behind the measurement.
  const delta = wrapDeg(mover === 'b' ? target - roll : roll - target)
  q = quatNormalize(quatMultiply(quatFromAxisAngle(axis, delta * DEG), q))
  return q
}

/** The world point the mover's anchor should land on, or undefined to keep the
 *  anchor where it already is (the parallel family: turn in place). */
function snappedAnchorPoint(
  kind: MateKind,
  params: MateSnapParams,
  poseA: AnchorPose,
  poseB: AnchorPose,
  poses: MateSnapPoses,
  mover: MateMover,
  quat: Quat,
): Vec3 | undefined {
  const aAxis = unit(poseA.axis)
  const aNewAxis = mover === 'b' ? aAxis : scale(unit(poseB.axis), params.flip === true ? -1 : 1)
  const aPoint = poseA.point as Vec3
  const bPoint = poseB.point as Vec3
  const localOffset = offsetLocal(poseA, poses, params)

  switch (kind) {
    case 'fixed': {
      // p_a + R_a * offset = p_b. The offset rotates with A, so moving B uses
      // A's current pose and moving A uses A's new one.
      if (mover === 'b') return add(aPoint, rotateVector(transformQuat(poses.a), localOffset))
      return sub(bPoint, rotateVector(quat, localOffset))
    }
    case 'rotating': {
      const axial = axialLocal(localOffset, poseA, poses)
      if (mover === 'b') return add(aPoint, rotateVector(transformQuat(poses.a), axial))
      return sub(bPoint, rotateVector(quat, axial))
    }
    case 'spherical':
      return mover === 'b' ? aPoint : bPoint
    case 'sliding':
    case 'sliding_rotating': {
      // Perp displacement cross: the anchors sit on one line along the shared
      // axis, so only the component across the axis is corrected.
      if (mover === 'b') {
        const gap = sub(aPoint, bPoint)
        return add(bPoint, sub(gap, scale(aAxis, dot(gap, aAxis))))
      }
      const gap = sub(bPoint, aPoint)
      return add(aPoint, sub(gap, scale(aNewAxis, dot(gap, aNewAxis))))
    }
    case 'parallel_plane_distance': {
      const separation = axialScalar(localOffset, poseA, poses)
      if (mover === 'b') {
        const current = dot(sub(bPoint, aPoint), aAxis)
        return add(bPoint, scale(aAxis, separation - current))
      }
      const current = dot(sub(bPoint, aPoint), aNewAxis)
      return add(aPoint, scale(aNewAxis, current - separation))
    }
    default:
      return undefined
  }
}

/** The mover's transform with `quat` and its anchor moved to `target` (or kept
 *  where it is when undefined). The anchor is carried through the mover's OWN
 *  local frame, so a pure rotation turns the part about the picked anchor rather
 *  than about the world origin. */
function posedWithAnchor(
  moverPose: Transform3D,
  anchor: AnchorPose,
  quat: Quat,
  target: Vec3 | undefined,
): Transform3D {
  const world = anchor.point as Vec3
  const local = rotateVector(invertQuat(transformQuat(moverPose)), sub(world, transformTranslation(moverPose)))
  const anchorTarget = target ?? world
  return makeTransform(sub(anchorTarget, rotateVector(quat, local)), quat)
}

/**
 * The pose the mover should take for this mate at its current params.
 *
 * `poseA`/`poseB` are the solved WORLD anchors the pick aimed at; `poses` are
 * the two parts' current transforms; `mover` says which reference names the one
 * this call moves. Kinds that read no geometry the snap can place from
 * (`tangential`, `copy_rotation`) come back unchanged: their residual is
 * surface-pair dependent, so the ordinary solve is left to settle them.
 */
export function snapPoseForMate(
  kind: MateKind,
  params: MateSnapParams,
  poseA: AnchorPose,
  poseB: AnchorPose,
  poses: MateSnapPoses,
  mover: MateMover = 'b',
): Transform3D {
  const moverPose = mover === 'b' ? poses.b : poses.a
  if (kind === 'tangential' || kind === 'copy_rotation') return moverPose
  const anchor = mover === 'b' ? poseB : poseA
  const quat = snappedQuat(kind, params, poseA, poseB, mover, transformQuat(moverPose))
  // A kind with no point relationship (parallel) still turns about its picked
  // anchor: target undefined keeps the world anchor where it was.
  const target = snappedAnchorPoint(kind, params, poseA, poseB, poses, mover, quat)
  return posedWithAnchor(moverPose, anchor, quat, target)
}
