// The triad's live solve: bring the grabbed part to a requested pose, subject
// to every mate.
//
// The solver measures a part about its own frame origin, and its seed anchor
// prices a turn by the lever its mates reach from there. A request authored
// about any other point therefore loses: turning a part about its box centre
// from a frame 1000 mm away cost the solver so much rotation that it met only
// the translation half, and the part flew off along the arc it should have
// turned through. So the grabbed part is solved in a frame centred on the pivot
// of the gesture, where a turn is a pure rotation and a slide a pure
// translation, and neither can be bought with the other.
//
// One start pose is not enough either, and which parts it moves matters. A
// request the grabbed part can meet alone must leave the rest standing: turning
// a wheel is not turning the car. One it cannot meet alone takes its companions
// along as one rigid body, or the mates split the difference and pull the part
// off its pivot. And from a request the mates forbid the descent can land on a
// flipped branch, where from the standing poses nothing ever flips. So the solve
// climbs that ladder and stops at the first answer that meets the request.
//
// Pure: no store, no worker, no solver import. The caller hands in the solve.

import { canonicalPerp } from '@/utils/mateOrientation'
import type { Transform3D } from '@/types/cad'
import {
  composeTransforms, invertTransform, makeTransform, relativeTransform, rotateVector,
  transformsEqual, type Quat, type Vec3,
} from '@/utils/transform3d'
import { seedAssembly } from './assemblySeed'
import type { DecodedMateOutput, MateWireRecord } from './solveAssembly'

const BPB = 7

// Wire codes (mate.rs MateKind::to_u8, AnchorKind::to_u8) the request is built from.
const KIND_FIXED = 0
const KIND_SPHERICAL = 1
const KIND_PARALLEL = 2
const KIND_SLIDING = 3
const KIND_ROTATING = 4
const KIND_SLIDING_ROTATING = 5
const KIND_TANGENTIAL = 6
const KIND_COPY_ROTATION = 7
const KIND_PLANE_DISTANCE = 8
const ANCHOR_POINT = 6

/** Mates that weld two parts into one rigid body. */
const WELDS: ReadonlySet<number> = new Set([KIND_FIXED])

/** Mates that hold one part ON another, so carrying one carries the other. A
 *  parallel neighbour is only aligned with it: carried, it would sweep across
 *  the scene for a turn it can answer in place. */
const JOINTS: ReadonlySet<number> = new Set([
  KIND_FIXED, KIND_SPHERICAL, KIND_SLIDING, KIND_ROTATING, KIND_SLIDING_ROTATING, KIND_TANGENTIAL,
  KIND_PLANE_DISTANCE,
])

/**
 * Row scale of the request. The same trade the body grab's DRAG_WEIGHT makes
 * (kernel/assemblyDrag.ts): small enough that a real mate wins wherever the two
 * disagree, large enough that a free direction follows.
 */
const REQUEST_WEIGHT = 1e-3

/** A request met this closely (model units / unit axis) needs no second try. */
const MET = 1e-3

/** Real mates left with a residual up to this read as held. Well above the 2e-6 a request
 *  the mates refuse leaves behind, well below a pose that broke one. */
const HELD = 1e-3

/** A held part this close to its document pose has not moved. */
const KEPT = 1e-6

/** What the triad asks of the live solve. */
export interface PoseDrag {
  handle: string
  /**
   * A ring turns, an arrow or a plane handle slides. A turn asks for an
   * orientation only: the pivot stays put unless a mate carries it, so a hinged
   * part swings about its hinge. A slide asks for the pivot's place too.
   */
  kind: 'turn' | 'slide'
  // The gesture's pivot in the part's own frame.
  pivot: Vec3
  // The requested world pose of the part.
  target: Transform3D
  // Where every part stands now, keyed by handle: the last solved poses.
  current: Record<string, Transform3D>
}

/** `PoseDrag` over part indices, the form the wire works in. */
export interface PoseDragPart extends Pick<PoseDrag, 'kind' | 'pivot' | 'target'> {
  part: number
  // The assembly frame's part: pinned at identity, so it carries world anchors.
  frame: number
  current: Float64Array
}

const isPinned = (mask: Uint8Array, part: number): boolean => ((mask[part >> 3] >> (part & 7)) & 1) === 1

const poseAt = (p: Float64Array, part: number): Transform3D => {
  const o = part * BPB
  return makeTransform([p[o], p[o + 1], p[o + 2]], quatAt(p, o))
}

function setPose(p: Float64Array, part: number, t: Transform3D): void {
  p.set([t.tx, t.ty, t.tz, t.qx, t.qy, t.qz, t.qw], part * BPB)
}

/** The movable parts reached from `part` through mates of `kinds`, itself included. */
function companions(
  part: number, kinds: ReadonlySet<number>, records: readonly MateWireRecord[], mask: Uint8Array, count: number,
): Set<number> {
  const movable = (b: number) => b >= 0 && b < count && !isPinned(mask, b)
  const group = new Set([part])
  // A Set visits what is added to it while it is walked, so this is the closure.
  for (const at of group) {
    for (const m of records) {
      if (!kinds.has(m.kindCode)) continue
      const next = m.bodyA === at ? m.bodyB : m.bodyB === at ? m.bodyA : -1
      if (movable(next)) group.add(next)
    }
  }
  return group
}

const quatAt = (p: Float64Array, o: number): Quat => [p[o + 3], p[o + 4], p[o + 5], p[o + 6]]

/** Move one part's frame origin by `by` (its own axes), leaving it where it is. */
function shiftFrame(params: Float64Array, part: number, by: Vec3): Float64Array {
  const out = Float64Array.from(params)
  const o = part * BPB
  const r = rotateVector(quatAt(params, o), by)
  for (let k = 0; k < 3; k++) out[o + k] += r[k]
  return out
}

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/** The mates with every anchor on `part` re-expressed from the pivot. */
function aboutPivot(records: readonly MateWireRecord[], part: number, pivot: Vec3): MateWireRecord[] {
  return records.map(m => ({
    ...m,
    ...(m.bodyA === part && { pointA: minus(m.pointA, pivot) }),
    ...(m.bodyB === part && { pointB: minus(m.pointB, pivot) }),
  }))
}

const WORLD_AXES: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

/**
 * The request as soft rows from the assembly frame to the grabbed part, in the
 * pivot frame. The orientation is all three axes rather than one axis and a
 * roll: a roll is undefined where the two axes stand square, which left a free
 * part stuck in the wrong pose at a quarter turn.
 */
function requestRecords(drag: PoseDragPart): MateWireRecord[] {
  const { target } = drag
  const arm = rotateVector([target.qx, target.qy, target.qz, target.qw], drag.pivot)
  const pivotTarget: Vec3 = [target.tx + arm[0], target.ty + arm[1], target.tz + arm[2]]
  const inverse = invertTransform(target)
  const q: Quat = [inverse.qx, inverse.qy, inverse.qz, inverse.qw]
  const row = (kindCode: number, worldPoint: Vec3, axis: Vec3): MateWireRecord => {
    const axisB = rotateVector(q, axis)
    return {
      kindCode,
      bodyA: drag.frame, bodyB: drag.part,
      anchorKindA: ANCHOR_POINT, anchorKindB: ANCHOR_POINT,
      pointA: worldPoint, axisA: axis,
      pointB: [0, 0, 0], axisB,
      flip: false, offset: [0, 0, 0], ratio: 1, radius: 0, angle: 0,
      limitMin: 0, limitMax: 0, limitMinSet: false, limitMaxSet: false, angleSet: false,
      perpA: canonicalPerp(axis), perpB: canonicalPerp(axisB),
      weight: REQUEST_WEIGHT,
    }
  }
  const turn = WORLD_AXES.map(axis => row(KIND_PARALLEL, [0, 0, 0], axis))
  return drag.kind === 'turn' ? turn : [...turn, row(KIND_SPHERICAL, pivotTarget, [0, 0, 1])]
}

interface Attempt {
  out: DecodedMateOutput
  // How far the request is missed, in model units and unit axes.
  miss: number
  // The squared residual the real mates are left with: what the solver
  // minimises, so an authored conflict costs every feasible pose the same.
  broken: number
}

/** Whether `a` holds the mates as well as `b` does. A conflict the user
 *  authored breaks them from every start, so it is judged by comparison: what
 *  `a` breaks on top of it counts in full, give or take its convergence. */
const holdsLike = (a: Attempt, b: Attempt): boolean => a.broken <= HELD * HELD + b.broken * 1.001

/** The attempt at the request, or the one from where the part stands. A tie
 *  goes to the latter: at exactly half a turn both branches miss equally. */
function closer(asked: Attempt, standing: Attempt): Attempt {
  if (!holdsLike(asked, standing)) return standing
  if (!holdsLike(standing, asked)) return asked
  return asked.miss < standing.miss - MET ? asked : standing
}

/** The encoded mate solve, from the start pose it is given. */
type SolveFrom = (
  seeds: Float64Array, fixedMask: Uint8Array, records: MateWireRecord[], start: Float64Array,
) => DecodedMateOutput

/**
 * Solve one triad tick. `seeds` are the document's poses, the reference the
 * moved report and the gear mates measure from. The reply reads as if the plain
 * mates had been solved: part-frame poses, one residual per mate.
 */
export function solvePoseDrag(
  seeds: Float64Array,
  fixedMask: Uint8Array,
  records: readonly MateWireRecord[],
  drag: PoseDragPart,
  solve: SolveFrom,
): DecodedMateOutput {
  const { part, pivot, target, current } = drag
  const count = seeds.length / BPB
  const mates = aboutPivot(records, part, pivot)
  const atPivot = (params: Float64Array) => shiftFrame(params, part, pivot)

  const pivotSeeds = atPivot(seeds)

  // Every start moves its group by the one rigid motion the request asks for.
  const motion = relativeTransform(target, poseAt(current, part))
  const carrying = (group: Set<number>): Float64Array => {
    const start = Float64Array.from(current)
    for (const b of group) setPose(start, b, composeTransforms(motion, poseAt(current, b)))
    setPose(start, part, target)
    return atPivot(start)
  }

  const rows = [...mates, ...requestRecords(drag)]
  const withPins = (pins: readonly number[]): Uint8Array => {
    const mask = Uint8Array.from(fixedMask)
    for (const b of pins) mask[b >> 3] |= 1 << (b & 7)
    return mask
  }
  // Solve from `start`, with the parts in `pins` held where it puts them.
  const attempt = (start: Float64Array, pins: readonly number[] = []): Attempt => {
    // The solver echoes a pinned part's seed, so the seed has to be the start.
    const from = Float64Array.from(pivotSeeds)
    for (const b of pins) setPose(from, b, poseAt(start, b))
    const out = solve(from, withPins(pins), rows, start)
    // With its seed replaced the solver cannot tell that a pinned part left the
    // document's pose; the bake must still hear of it.
    for (const b of pins) out.moved[b] = transformsEqual(poseAt(pivotSeeds, b), poseAt(from, b), KEPT) ? 0 : 1
    // A mate the solver could not evaluate has no residual to compare; it is as
    // dead in every attempt.
    const real = [...out.mateResiduals.subarray(0, mates.length)].filter(Number.isFinite)
    return {
      out,
      miss: Math.hypot(...out.mateResiduals.subarray(mates.length)) / REQUEST_WEIGHT,
      broken: real.reduce((sum, r) => sum + r * r, 0),
    }
  }
  let standing: Attempt | undefined
  const stand = () => standing ??= attempt(seedAssembly(atPivot(current), fixedMask, mates))
  // Asked in this order, so the standing solve runs only when a mate is broken.
  const met = (a: Attempt): boolean => a.miss <= MET && (a.broken <= HELD * HELD || holdsLike(a, stand()))

  const pick = (): Attempt => {
    // The part and what is welded to it, everything else held still. A gear has
    // to turn with its partner, so neither of a geared pair is held.
    const welded = companions(part, WELDS, records, fixedMask, count)
    const geared = new Set(records.filter(m => m.kindCode === KIND_COPY_ROTATION).flatMap(m => [m.bodyA, m.bodyB]))
    const others = Array.from({ length: count }, (_, b) => b)
      .filter(b => !isPinned(fixedMask, b) && !welded.has(b) && !geared.has(b))
    if (others.length > 0) {
      const alone = attempt(seedAssembly(carrying(welded), withPins(others), mates), others)
      if (met(alone)) return alone
    }

    // The part with everything jointed to it. Held first at the pose its own
    // mates allow nearest the request: the soft request is outvoted by the seed
    // anchor of a long linkage, which then lags the pointer, though the links
    // could close around the part exactly. Not a gear: held, its seed is where
    // it stands, and its partner would read no turn at all.
    const jointed = companions(part, JOINTS, records, fixedMask, count)
    const carried = seedAssembly(carrying(jointed), fixedMask, mates)
    if (jointed.size > 1 && !geared.has(part)) {
      const held = attempt(carried, [part])
      if (met(held)) return held
    }
    const asked = attempt(carried)
    return met(asked) ? asked : closer(asked, stand())
  }
  const { out } = pick()
  return {
    ...out,
    paramsSolved: shiftFrame(out.paramsSolved, part, [-pivot[0], -pivot[1], -pivot[2]]),
    mateResiduals: out.mateResiduals.slice(0, mates.length),
    limitFlags: out.limitFlags.slice(0, mates.length),
  }
}
