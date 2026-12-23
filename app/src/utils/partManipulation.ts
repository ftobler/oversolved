// Viewport-free part manipulation for the assembly editor (Stage 6d).
//
// Both manipulation paths (a mouse drag on a part's body, and the select +
// triad gizmo) run through the same session: begin on pointer-down, write the
// user's request into an objective field on every move, fold the live solve's
// solved pose into `current`, and commit `current` on pointer-up. Deltas are
// absolute (measured against the seed, not the previous frame) so a dropped or
// replayed pointermove cannot accumulate drift.
//
// Each path has one writer per field: the body grab writes `dragObjective` (the
// grab point's target), the triad writes `poseObjective` (the requested rigid
// delta), and only `setDragSolvedPose` writes `current`. The render offset and
// the commit read `current`, so a held part never flickers between the cursor
// pose and the pose the mates pin it to.

import type { AssemblyDoc, PartInstance, Transform3D } from '@/types/cad'
import { findInstance, setInstanceTransform } from '@/utils/assemblyMutations'
import { captureGrabPoint, type DragObjective } from '@/kernel/assemblyDrag'
import type { PoseDrag } from '@/kernel/poseDrag'
import type { LiveDrag } from '@/kernel/solveAssembly'
import {
  composeTransforms,
  IDENTITY_TRANSFORM,
  invertTransform,
  relativeTransform,
  rotateTransformAboutPoint,
  rotateVector,
  translateTransform,
  transformTranslation,
  transformsEqual,
  type Vec3,
} from '@/utils/transform3d'

export interface PoseObjective {
  handle: string
  // The requested rigid motion since pointer-down, in world space.
  delta: Transform3D
  // A ring turns the part, an arrow or a plane handle slides it. What the mates
  // must give up first depends on which was asked (kernel/poseDrag.ts).
  kind: PoseDrag['kind']
  // The world point the gesture is about, at pointer-down.
  pivot: Vec3
}

/**
 * Pose width that still reads as "the drag did not move the part". A live solve
 * on a part held by mates can land a few solver-residual steps off its seed
 * (the real fixed mate residual is ~1e-6); matching the 1e-4 acceptance
 * tolerance keeps such a release from dirtying the doc, pushing an undo entry
 * or requesting a restore solve.
 */
export const DRAG_UNMOVED_EPS = 1e-4

export interface ManipulationSession {
  handle: string
  // The instance transform at pointer-down; `current` is measured against it.
  seed: Transform3D
  // The pose the part was DRAWN at on pointer-down: a mate can hold it off its
  // seed. Frozen for the gesture, because the requested motion and its pivot
  // are: a full solve landing mid-drag re-bakes the part, and composing the old
  // request onto that new pose would throw it.
  base: Transform3D
  // The live pose the last solve returned; written only by setDragSolvedPose.
  // The render offset and the commit read this, never the pointer request.
  current: Transform3D
  /**
   * Set for a body grab: the grab point (part-local) and the world point the
   * pointer is pulling it to. The solver brings the grab point to the target
   * subject to the mates, and `current` is then set from the SOLVED pose
   * (setDragSolvedPose), never from the raw cursor.
   */
  dragObjective?: DragObjective
  // Set once a body grab moves its target: a cancel before the first tick still
  // has an in-flight solve whose follower changes must be dropped and restored.
  dragRequested?: boolean
  /**
   * Set for a triad gizmo drag: the rigid motion the pointer has requested
   * since pointer-down. The live solve targets composeTransforms(delta, base),
   * keeping the user's request in its own field so a solve result folded into
   * `current` cannot overwrite it.
   */
  poseObjective?: PoseObjective
  // True once a live solve result has been folded into the session. Cancel
  // uses it to tell a held part (a landed tick that left `current` at the seed)
  // from a drag whose first solve is still in flight.
  tickLanded?: boolean
}

/** An instance carrying the `fixed` flag (the per-instance flag, not the fixed
 *  mate) is the assembly's static reference frame: never manipulable. */
export function isManipulable(inst: PartInstance | undefined): boolean {
  return !!inst && !inst.fixed
}

/**
 * Whether a drag may move the part, by its body or by the triad: a manipulable
 * part the last full solve did not measure as fully held. `freeDof` undefined
 * (no solve yet, a failed or conflicting solve) can move, so a part the user
 * must reseed is never locked for lack of data.
 */
export function canMove(inst: PartInstance | undefined, freeDof: number | undefined): boolean {
  return isManipulable(inst) && freeDof !== 0
}

/** Returns null when the handle is unknown or its instance is fixed. Whether the
 *  mates leave the part any freedom is the store's gate (`canMove`). `drawn` is
 *  the part's on-screen pose; omitted before any solve has posed it. */
export function beginManipulation(
  doc: AssemblyDoc,
  handle: string,
  drawn?: Transform3D,
): ManipulationSession | null {
  const inst = findInstance(doc, handle)
  if (!isManipulable(inst)) return null
  const base = { ...(drawn ?? inst!.transform) }
  return {
    handle,
    seed: { ...inst!.transform },
    base,
    current: { ...inst!.transform },
    poseObjective: { handle, delta: IDENTITY_TRANSFORM, kind: 'slide', pivot: transformTranslation(base) },
  }
}

/**
 * Begin a body grab: a manipulation carrying a drag objective. `drawnWorld` is
 * the part's current on-screen pose (its solved pose plus any settling offset),
 * which is what the grab point must be captured against -- a mate can have pulled
 * the part off its doc seed, and the grab landed on where the part is DRAWN.
 */
export function beginPartManipulation(
  doc: AssemblyDoc,
  handle: string,
  worldGrab: Vec3,
  drawnWorld: Transform3D,
): ManipulationSession | null {
  const session = beginManipulation(doc, handle, drawnWorld)
  if (!session) return null
  // Copy the seeded fields explicitly so the triad's poseObjective does not
  // leak onto a body grab, which is driven by dragObjective instead.
  return {
    handle: session.handle,
    seed: session.seed,
    base: session.base,
    current: session.current,
    dragObjective: { handle, kind: 'grab', localGrab: captureGrabPoint(worldGrab, drawnWorld), target: worldGrab },
  }
}

/**
 * Whether two session values belong to one gesture. Every move replaces the
 * session object but hands on the seed copied at pointer-down, so the seed's
 * identity names the gesture.
 */
export function sameManipulation(a: ManipulationSession | null, b: ManipulationSession | null): boolean {
  return a !== null && b !== null && a.seed === b.seed
}

/** Move where the grab point is being pulled to; the next solve reads this. */
export function setDragTarget(session: ManipulationSession, target: Vec3): ManipulationSession {
  if (!session.dragObjective) return session
  return { ...session, dragObjective: { ...session.dragObjective, target }, dragRequested: true }
}

/**
 * Fold the grab's SOLVED pose into the session so the drawn part and the eventual
 * commit both track the solver, not the cursor. `solvedGrab` is the grabbed
 * part's pose from the drag solve, `drawnBaked` the pose its bodies are still
 * baked at (the drag drops it from the re-baked set). The render offset carries
 * the baked mesh onto the solved pose, so `current` is set to reproduce exactly
 * that through `manipulationDelta`.
 */
export function setDragSolvedPose(
  session: ManipulationSession,
  solvedGrab: Transform3D,
  drawnBaked: Transform3D,
): ManipulationSession {
  const delta = relativeTransform(solvedGrab, drawnBaked)
  return { ...session, current: composeTransforms(delta, session.seed), tickLanded: true }
}

function requestPose(
  session: ManipulationSession,
  kind: PoseObjective['kind'],
  pivot: Vec3,
  asked: Transform3D,
): ManipulationSession {
  const delta = relativeTransform(asked, session.base)
  return { ...session, poseObjective: { handle: session.handle, delta, kind, pivot } }
}

/**
 * `delta` is the world-space translation since pointer-down. `pivot` is the
 * point that is being pulled, which decides how a hinged part swings to follow;
 * like a turn's it defaults to the part's own origin.
 */
export function dragTranslate(session: ManipulationSession, delta: Vec3, pivot?: Vec3): ManipulationSession {
  const p = pivot ?? transformTranslation(session.base)
  return requestPose(session, 'slide', p, translateTransform(session.base, delta))
}

/**
 * `angle` is the total rotation since pointer-down about the world-space `axis`.
 * Without a pivot the part spins about its own origin; the triad always passes
 * its anchor (the part's box centre, assemblyRender's `gizmoFrame`).
 */
export function gizmoRotate(
  session: ManipulationSession,
  axis: Vec3,
  angle: number,
  pivot?: Vec3,
): ManipulationSession {
  const p = pivot ?? transformTranslation(session.base)
  return requestPose(session, 'turn', p, rotateTransformAboutPoint(session.base, axis, angle, p))
}

/**
 * The world target of a triad drag: the requested motion carried onto the pose
 * the part was drawn at on pointer-down. The live solve reads this instead of
 * `current`, so a solve result folded into the session cannot collapse the next
 * request back onto the held pose.
 */
export function triadTargetPose(session: ManipulationSession): Transform3D {
  const delta = session.poseObjective?.delta ?? IDENTITY_TRANSFORM
  return composeTransforms(delta, session.base)
}

/**
 * Where every part stands on screen during the drag. `settled` is every part's
 * settled pose; the grabbed part stands at its live solved pose instead, which
 * the session holds.
 */
function standingPoses(
  session: ManipulationSession,
  settled: Record<string, Transform3D>,
): Record<string, Transform3D> {
  return { ...settled, [session.handle]: livePartPose(session, settled[session.handle]) }
}

/** What a triad drag asks of the next live solve, or undefined for a body grab. */
export function triadPoseDrag(
  session: ManipulationSession,
  settled: Record<string, Transform3D>,
): PoseDrag | undefined {
  if (!session.poseObjective) return undefined
  const { handle, base } = session
  const { kind, pivot } = session.poseObjective
  const inverse = invertTransform(base)
  const local = rotateVector([inverse.qx, inverse.qy, inverse.qz, inverse.qw], pivot)
  return {
    handle,
    kind,
    pivot: [local[0] + inverse.tx, local[1] + inverse.ty, local[2] + inverse.tz],
    target: triadTargetPose(session),
    current: standingPoses(session, settled),
  }
}

/**
 * What the drag in progress asks of the next live solve. A body grab hands over
 * standing poses only once its own first tick has landed: before that they can
 * belong to a document an undo has just replaced, and the commit would bake them.
 */
export function liveDrag(
  session: ManipulationSession,
  settled: Record<string, Transform3D>,
): LiveDrag | undefined {
  return session.dragObjective
    ? { ...session.dragObjective, current: session.tickLanded ? standingPoses(session, settled) : {} }
    : triadPoseDrag(session, settled)
}

/**
 * How far the last solved pose has carried the part from the seed: `current ∘
 * seed⁻¹`. The viewport applies it as a group offset over vertices already
 * baked at the solved pose, which is why it is a delta rather than an absolute
 * transform.
 */
export function manipulationDelta(session: ManipulationSession): Transform3D {
  return relativeTransform(session.current, session.seed)
}

/**
 * Where the grabbed part actually sits on screen: the solved drag delta carried
 * onto the pose its bodies are baked at.
 *
 * The seed is the DOC transform, and a mate can have pulled the part off it, so
 * `session.current` (delta over the seed) is NOT the drawn pose. Committing
 * `current` used to teleport the part by exactly (solved - seed) on release.
 * The render offset and the commit both read this, so they cannot drift apart
 * again. `solved` falls back to the seed for a part no solve has posed yet.
 */
export function livePartPose(
  session: ManipulationSession,
  solved: Transform3D | undefined,
): Transform3D {
  return composeTransforms(manipulationDelta(session), solved ?? session.seed)
}

/**
 * Where the parts are drawn right now: the baked (last solved) transforms
 * carried by whatever settling offset a committed drag left behind.
 *
 * A drag commit lands in the doc long before the solve that re-meshes the part
 * at its new pose, and until then the bodies are still baked at the old one.
 * Everything that asks "where is this part" between the two -- the next grab's
 * pin, the commit that follows it -- must read this rather than `transforms`,
 * or it composes against a pose the screen abandoned.
 */
export function settledTransforms(
  transforms: Record<string, Transform3D>,
  settling: Record<string, Transform3D>,
): Record<string, Transform3D> {
  const out: Record<string, Transform3D> = { ...transforms }
  for (const [handle, offset] of Object.entries(settling)) {
    out[handle] = composeTransforms(offset, transforms[handle] ?? IDENTITY_TRANSFORM)
  }
  return out
}

/**
 * The rigid delta from the baked pose to the drawn pose for one handle. For the
 * part being manipulated that is the solved drag delta composed over any offset
 * still owed; for every other part it is the settling offset. Identity at rest.
 *
 * The render group and the ID pick buffer both read this, so they cannot
 * describe the parts at different poses.
 */
export function poseOffsetFor(
  handle: string,
  manipulation: ManipulationSession | null,
  settling: Record<string, Transform3D>,
): Transform3D {
  const owed = settling[handle] ?? IDENTITY_TRANSFORM
  return manipulation?.handle === handle
    ? composeTransforms(manipulationDelta(manipulation), owed)
    : owed
}

/**
 * The drawn pose of one handle: the pose its bodies are baked at (`transforms`)
 * carried by the solved drag delta if it is the one being dragged, or by any
 * settling offset a committed drag still owes. The render list and the ID buffer
 * both build from this, so they cannot describe different layouts.
 */
export function drawnPose(
  handle: string,
  manipulation: ManipulationSession | null,
  transforms: Record<string, Transform3D>,
  settling: Record<string, Transform3D>,
): Transform3D {
  const baked = transforms[handle] ?? IDENTITY_TRANSFORM
  return composeTransforms(poseOffsetFor(handle, manipulation, settling), baked)
}

export interface CommitResult {
  doc: AssemblyDoc
  // False when the pointer never left the seed pose: no dirty flag, no re-solve.
  changed: boolean
}

/** `solved` is the grabbed part's pose from the last solve; see [[livePartPose]]. */
export function commitManipulation(
  doc: AssemblyDoc,
  session: ManipulationSession,
  solved?: Transform3D,
): CommitResult {
  if (transformsEqual(session.seed, session.current, DRAG_UNMOVED_EPS)) return { doc, changed: false }
  // A part fixed mid-drag must not land the pose it was dragged to; report
  // no change rather than a phantom re-solve.
  if (!isManipulable(findInstance(doc, session.handle))) return { doc, changed: false }
  return {
    doc: setInstanceTransform(doc, session.handle, livePartPose(session, solved)),
    changed: true,
  }
}
