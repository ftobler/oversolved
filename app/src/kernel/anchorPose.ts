// The one place an anchor is carried from its part frame into a pose.
//
// The solve ships every part's anchors in the part frame (`localAnchors`), never
// posed. Each reader poses them at the pose it means: the assembly editor at the
// drawn pose (the same table its meshes and ID buffer ride), the headless drive
// at the solved transforms, a seed capture at the authored seeds. One function
// for all of them is what keeps a ball, a capture and a reply from disagreeing
// about where an anchor is.
//
// Pure: no store, no worker state.

import type { Anchor, AnchorPose } from './partBundle'
import type { Transform3D } from '../types/cad'
import { canonicalPerp } from '../utils/mateOrientation'
import { rotateVector, transformQuat } from '../utils/transform3d'

/** Part handle -> anchor id -> pose; part-local or posed by context. */
export type AnchorPoseTable = Record<string, Record<string, AnchorPose>>

/** A bundle anchor in its part frame, carrying its canonical roll frame. The
 *  roll frame is derived from the LOCAL axis and then rotated with the rest, the
 *  rule the solver measures roll by, so it must be fixed here rather than
 *  re-derived from a posed axis. */
export function localAnchorPose(anchor: Anchor): AnchorPose {
  return {
    kind: anchor.kind,
    point: anchor.point,
    axis: anchor.axis,
    x_axis: canonicalPerp(anchor.axis),
  }
}

/** One part-local anchor carried into `t`: the point takes the rotation and the
 *  translation, the two directions only the rotation. */
export function poseAnchor(local: AnchorPose, t: Transform3D): AnchorPose {
  const quat = transformQuat(t)
  const p = rotateVector(quat, local.point)
  return {
    kind: local.kind,
    point: [p[0] + t.tx, p[1] + t.ty, p[2] + t.tz],
    axis: rotateVector(quat, local.axis),
    ...(local.x_axis !== undefined && { x_axis: rotateVector(quat, local.x_axis) }),
  }
}

/** A bundle anchor straight into a pose (a seed capture, a pattern stamp). */
export function posedAnchor(anchor: Anchor, t: Transform3D): AnchorPose {
  return poseAnchor(localAnchorPose(anchor), t)
}

function samePose(a: Transform3D, b: Transform3D): boolean {
  return a.tx === b.tx && a.ty === b.ty && a.tz === b.tz
    && a.qx === b.qx && a.qy === b.qy && a.qz === b.qz && a.qw === b.qw
}

// Per part row, the last pose it was carried to. A drag frame builds a fresh
// pose table every tick, but only the moving part's pose differs, so every other
// row hands back the posed row it already had instead of re-posing ~54 anchors
// per part. One entry per row: readers posing the same row at different poses
// overwrite each other, which costs a re-pose and nothing else.
const posedRows = new WeakMap<Record<string, AnchorPose>, { pose: Transform3D; posed: Record<string, AnchorPose> }>()

function poseRow(row: Record<string, AnchorPose>, t: Transform3D): Record<string, AnchorPose> {
  const cached = posedRows.get(row)
  if (cached && samePose(cached.pose, t)) return cached.posed
  const posed: Record<string, AnchorPose> = {}
  for (const [id, a] of Object.entries(row)) posed[id] = poseAnchor(a, t)
  posedRows.set(row, { pose: t, posed })
  return posed
}

/**
 * Every part-local row carried into its handle's pose. A handle with no pose
 * passes through unchanged: that is the assembly's own frame, whose built-in
 * anchors are already world space, and a pose table always names every solved
 * part.
 */
export function poseAnchorTable(
  local: Readonly<AnchorPoseTable>,
  poses: Readonly<Record<string, Transform3D>>,
): AnchorPoseTable {
  const out: AnchorPoseTable = {}
  for (const [handle, row] of Object.entries(local)) {
    const t = poses[handle]
    out[handle] = t ? poseRow(row, t) : row
  }
  return out
}

/** A solve reply's anchors at its solved transforms: what the headless drive
 *  reports and measures against. */
export function solvedAnchors(reply: {
  localAnchors: Readonly<AnchorPoseTable>
  transforms: Readonly<Record<string, Transform3D>>
}): AnchorPoseTable {
  return poseAnchorTable(reply.localAnchors, reply.transforms)
}
