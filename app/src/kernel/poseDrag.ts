// The triad's live solve: bring the grabbed part to a requested pose, subject
// to every mate.
//
// The solver measures a body about its own frame origin, and its seed anchor
// prices a turn by the lever its mates reach from there. A request authored
// about any other point therefore loses: turning a part about its box centre
// from a frame 1000 mm away cost the solver so much rotation that it met only
// the translation half, and the part flew off along the arc it should have
// turned through. So the grabbed body is solved in a frame centred on the pivot
// of the gesture, where a turn is a pure rotation and a slide a pure
// translation, and neither can be bought with the other.
//
// One start pose is not enough either. From the requested pose a free part is
// already solved and a hinge lands on its nearest angle, but a request the mates
// forbid is far from anything feasible and can land on a flipped branch. From
// where the part stands nothing ever flips, but a mate with a long lever only
// creeps. The solve tries the request first and keeps the closer of the two
// answers that hold the mates.
//
// Pure: no store, no worker, no solver import. The caller hands in the solve.

import { canonicalPerp } from '@/utils/mateOrientation'
import type { Transform3D } from '@/types/cad'
import { invertTransform, rotateVector, type Quat, type Vec3 } from '@/utils/transform3d'
import { seedAssembly } from './assemblySeed'
import type { DecodedMateOutput, MateWireRecord } from './solveAssembly'

const BPB = 7

// Wire codes (mate.rs MateKind::to_u8, AnchorKind::to_u8) the request is built from.
const KIND_SPHERICAL = 1
const KIND_PARALLEL = 2
const ANCHOR_POINT = 6

/**
 * Row scale of the request. The same trade the body grab's DRAG_WEIGHT makes
 * (kernel/assemblyDrag.ts): small enough that a real mate wins wherever the two
 * disagree, large enough that a free direction follows.
 */
const REQUEST_WEIGHT = 1e-3

/** A request met this closely (model units / unit axis) needs no second try. */
const MET = 1e-3

/** A real mate residual up to this reads as held. Well above the 2e-6 a request
 *  the mates refuse leaves behind, well below a pose that broke one. */
const HELD = 1e-3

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

/** `PoseDrag` over body indices, the form the wire works in. */
export interface PoseDragBody extends Pick<PoseDrag, 'kind' | 'pivot' | 'target'> {
  body: number
  // The assembly frame's body: pinned at identity, so it carries world anchors.
  frame: number
  current: Float64Array
}

const quatAt = (p: Float64Array, o: number): Quat => [p[o + 3], p[o + 4], p[o + 5], p[o + 6]]

/** Move one body's frame origin by `by` (its own axes), leaving it where it is. */
function shiftFrame(params: Float64Array, body: number, by: Vec3): Float64Array {
  const out = Float64Array.from(params)
  const o = body * BPB
  const r = rotateVector(quatAt(params, o), by)
  for (let k = 0; k < 3; k++) out[o + k] += r[k]
  return out
}

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/** The mates with every anchor on `body` re-expressed from the pivot. */
function aboutPivot(records: readonly MateWireRecord[], body: number, pivot: Vec3): MateWireRecord[] {
  return records.map(m => ({
    ...m,
    ...(m.bodyA === body && { pointA: minus(m.pointA, pivot) }),
    ...(m.bodyB === body && { pointB: minus(m.pointB, pivot) }),
  }))
}

const WORLD_AXES: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

/**
 * The request as soft rows from the assembly frame to the grabbed body, in the
 * pivot frame. The orientation is all three axes rather than one axis and a
 * roll: a roll is undefined where the two axes stand square, which left a free
 * part stuck in the wrong pose at a quarter turn.
 */
function requestRecords(drag: PoseDragBody, pivotTarget: Vec3): MateWireRecord[] {
  const inverse = invertTransform(drag.target)
  const q: Quat = [inverse.qx, inverse.qy, inverse.qz, inverse.qw]
  const row = (kindCode: number, worldPoint: Vec3, axis: Vec3): MateWireRecord => {
    const axisB = rotateVector(q, axis)
    return {
      kindCode,
      bodyA: drag.frame, bodyB: drag.body,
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
  // The worst residual a real mate is left with.
  broken: number
}

/** Whether `a` holds the mates as well as `b` does. A conflict the user
 *  authored breaks them from every start, so it is judged by comparison. */
const holdsLike = (a: Attempt, b: Attempt): boolean => a.broken <= Math.max(HELD, b.broken * 1.05)

/** The attempt at the request, or the one from where the part stands. A tie
 *  goes to the latter: at exactly half a turn both branches miss equally. */
function closer(asked: Attempt, standing: Attempt): Attempt {
  if (!holdsLike(asked, standing)) return standing
  if (!holdsLike(standing, asked)) return asked
  return asked.miss < standing.miss - MET ? asked : standing
}

/**
 * Solve one triad tick. `seeds` are the document's poses, the reference the
 * moved report and the gear mates measure from; `solve` encodes the mates and
 * runs the descent from the start it is given. The reply reads as if the plain
 * mates had been solved: part-frame poses, one residual per mate.
 */
export function solvePoseDrag(
  seeds: Float64Array,
  fixedMask: Uint8Array,
  records: readonly MateWireRecord[],
  drag: PoseDragBody,
  solve: (seeds: Float64Array, records: MateWireRecord[], start: Float64Array) => DecodedMateOutput,
): DecodedMateOutput {
  const { body, pivot, target } = drag
  const o = body * BPB
  const mates = aboutPivot(records, body, pivot)
  const pivotSeeds = shiftFrame(seeds, body, pivot)

  const standing = shiftFrame(drag.current, body, pivot)
  const asked = Float64Array.from(drag.current)
  asked.set([target.tx, target.ty, target.tz, target.qx, target.qy, target.qz, target.qw], o)
  asked.set(shiftFrame(asked, body, pivot).subarray(o, o + 3), o)

  const rows = [...mates, ...requestRecords(drag, [asked[o], asked[o + 1], asked[o + 2]])]
  const attempt = (start: Float64Array): Attempt => {
    const out = solve(pivotSeeds, rows, seedAssembly(start, fixedMask, mates))
    // A dropped mate reports no finite residual and judges nothing.
    const real = [...out.mateResiduals.subarray(0, mates.length)].filter(Number.isFinite)
    return {
      out,
      miss: Math.hypot(...out.mateResiduals.subarray(mates.length)) / REQUEST_WEIGHT,
      broken: Math.max(0, ...real),
    }
  }

  const first = attempt(asked)
  const met = first.miss <= MET && first.broken <= HELD
  const { out } = met ? first : closer(first, attempt(standing))
  return {
    ...out,
    paramsSolved: shiftFrame(out.paramsSolved, body, [-pivot[0], -pivot[1], -pivot[2]]),
    mateResiduals: out.mateResiduals.slice(0, mates.length),
    limitFlags: out.limitFlags.slice(0, mates.length),
  }
}
