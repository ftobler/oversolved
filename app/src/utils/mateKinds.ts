// Stage 8's static knowledge about mates: what kinds exist, what each one is
// called, which numeric parameters it reads, and how a reference reads to a
// human. Pure data + pure functions, so the mate editor renders no field the
// solver would ignore and the tree can label a reference with no store in hand.
//
// The parameter table is the single source of truth for "which inputs does this
// mate show". It is bounded by the wire, not by the schema: `encodeMateInput`
// (kernel/solveAssembly.ts) writes exactly `flip`, `offset` (a 3D vector in
// body A's local frame), `ratio`, `radius`, `angle` and the two joint bounds per
// mate. `angle` belongs to `fixed` and `sliding`: the absolute
// roll between the two anchors' canonical frames (mate_residuals.rs
// abs_roll_residual), a control no other mate kind reads.

import type { MateKind, MateOffset, MateRef, NumberOrExpr } from '@/types/cad'
import {
  ASSEMBLY_HANDLE, ASSEMBLY_ORIGIN_ID, ASSEMBLY_TOP_ID, ASSEMBLY_FRONT_ID, ASSEMBLY_RIGHT_ID,
} from '@/utils/assemblyBuiltins'
import { partFrameAnchorId } from '@/kernel/partBundle'
import { BUILTIN_FEATURE_DEFAULTS } from '@/utils/builtins'
import type { Vec3 } from '@/utils/transform3d'

/** Insert order in the UI: the workhorse first, the rare joints after. */
export const MATE_KINDS: readonly MateKind[] = [
  'fixed',
  'sliding',
  'rotating',
  'sliding_rotating',
  'spherical',
  'parallel',
  'parallel_plane_distance',
  'tangential',
  'copy_rotation',
]

/**
 * The wire code each kind takes (MateKind::from_u8, mate.rs). A `Record<MateKind,
 * number>`, not a loose map, so a tenth kind is a compile error here even before
 * the kernel reads it. `mateKindCode` is the runtime-tolerant reader for a
 * hand-edited document string that is not a kind at all.
 */
export const MATE_KIND_TO_U8: Record<MateKind, number> = {
  fixed: 0,
  spherical: 1,
  parallel: 2,
  sliding: 3,
  rotating: 4,
  sliding_rotating: 5,
  tangential: 6,
  copy_rotation: 7,
  parallel_plane_distance: 8,
}

function isMateKind(kind: string): kind is MateKind {
  return (MATE_KINDS as readonly string[]).includes(kind)
}

/**
 * The Rust kind code for a document `kind`, or undefined when the string is not
 * a member of `MATE_KINDS`. Callers fail the mate loud on undefined rather than
 * coercing to a neighbouring kind, so a reorder between this map and
 * `MateKind::from_u8` is the only way a wrong kind can still solve.
 */
export function mateKindCode(kind: string): number | undefined {
  return isMateKind(kind) ? MATE_KIND_TO_U8[kind] : undefined
}

export const MATE_KIND_LABELS: Record<MateKind, string> = {
  fixed: 'Fixed',
  sliding: 'Sliding',
  rotating: 'Rotating',
  sliding_rotating: 'Sliding + Rotating',
  spherical: 'Spherical',
  parallel: 'Parallel',
  parallel_plane_distance: 'Parallel at distance',
  tangential: 'Tangential',
  copy_rotation: 'Copy rotation',
}

/** The scalar/boolean parameters a mate kind actually consumes in the solve. */
export type MateParam = 'offset' | 'flip' | 'ratio' | 'radius' | 'angle' | 'limit_min' | 'limit_max'

// Which kind reads which parameter, per mate_residuals.rs's residual formulas:
// offset serves Fixed / Rotating / ParallelPlaneDistance / Tangential; ratio is
// CopyRotation's alone; radius is Tangential's mate-side fallback; angle is
// Fixed's and Sliding's absolute roll target, and Rotating's optional one (an
// absent angle leaves the hinge free; a present 0 locks it at 0). Every axis mate reads `flip`
// (which side its signed axis-difference residual welds); an editor pick infers
// `flip` and, for a kind with an authored roll, the nearest quarter turn from the
// on-screen pose (utils/mateCapture.ts), then snaps the picked part to the
// mate's params (utils/mateSnap.ts). The drive's opt-in `capture: true`
// measures the roll/translation too, so a mate holds what it was authored at as
// document data, never as solver seed memory.
// `sliding` does NOT read offset: an offset along a prismatic joint's axis
// would pin its only translational DOF, which is a driven joint (a motor),
// not a mate -- mates constrain, they do not command. Its limits are the one
// way to bound that DOF, because a bound still leaves the joint free inside the
// range.
// `limit_min`/`limit_max` are the one-sided joint ranges: degrees on a rotating
// hinge, millimetres of axial separation on a sliding joint. One bound or both
// may be authored; a missing key is an open end, never a stop at zero.
const MATE_PARAMS: Record<MateKind, readonly MateParam[]> = {
  fixed: ['offset', 'flip', 'angle'],
  sliding: ['flip', 'angle', 'limit_min', 'limit_max'],
  rotating: ['offset', 'flip', 'angle', 'limit_min', 'limit_max'],
  sliding_rotating: ['flip'],
  spherical: [],
  parallel: ['flip'],
  parallel_plane_distance: ['offset', 'flip'],
  tangential: ['offset', 'radius'],
  copy_rotation: ['ratio'],
}

export function mateParams(kind: MateKind): readonly MateParam[] {
  return MATE_PARAMS[kind] ?? []
}

// The offset SIGN convention, per kind (mate_residuals.rs residual formulas):
// - fixed: a full 3D translation in A's local frame; B's anchor lands at A's
//   anchor PLUS the rotated offset (`p_a + R_a * offset - p_b = 0`).
// - rotating: the scalar part along A's axis only; B's anchor lands that far
//   along A's axis from A's anchor (`p_a + offset * a_w - p_b`).
// - parallel_plane_distance: the plane separation along A's normal; positive
//   puts B that distance along A's axis from A (`dot(p_b - p_a, a_w) - offset`).
// - tangential: a clearance added to the contact distance (the surface
//   distance minus the radius term equals the offset), so positive widens the
//   gap between the surfaces.
// `sliding` deliberately reads no offset: an offset along a prismatic joint's
// axis would pin its only translational DOF, which is a motor, not a mate.

/**
 * Whether a mate kind reads an anchor's axis in its residual. Fixed, sliding,
 * rotating, sliding_rotating, parallel, parallel_plane_distance and
 * copy_rotation all weld against `mate.a.axis` / `mate.b.axis` (or the seed
 * axes) unconditionally; spherical is point-only and tangential's axis arms
 * fire only for anchor kinds that carry an axis, with every point/sphere pair
 * falling to its point-only fallback. Refusing the axis readers on an anchor
 * with no meaningful axis is what keeps a vertex-to-vertex `rotating` mate from
 * silently welding a revolute joint about an invented local +Z.
 */
export function mateReadsAxis(kind: MateKind): boolean {
  return kind === 'fixed' || kind === 'sliding' || kind === 'rotating' ||
    kind === 'sliding_rotating' || kind === 'parallel' ||
    kind === 'parallel_plane_distance' || kind === 'copy_rotation'
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/**
 * An offset component present but not a finite number: an expression string, a
 * non-finite value, or a vector with any such present component. An absent
 * component is legal and reads as the solver's own 0.
 */
function offsetUnresolved(offset: MateOffset | undefined): boolean {
  if (offset === undefined) return false
  if (typeof offset === 'number') return !Number.isFinite(offset)
  if (typeof offset === 'string') return true
  for (const v of [offset.x, offset.y, offset.z]) {
    if (v !== undefined && !isFiniteNumber(v)) return true
  }
  return false
}

/**
 * The names of a mate's authored parameters that are present but not a finite
 * number. Expression binding is not wired for mates yet, so an unbound formula
 * has no value to solve against; the solve boundary rejects the mate loud
 * rather than letting it silently read as 0.
 *
 * Walks the same parameter table the editor renders from, so a parameter the
 * wire carries but this check forgets cannot slip through. An unknown kind
 * returns `[]`: the solve's own unsupported-kind guard owns that case.
 */
export function unresolvedMateParams(mate: {
  kind: string
  offset?: MateOffset
  angle?: NumberOrExpr
  radius?: NumberOrExpr
  ratio?: NumberOrExpr
  limit_min?: NumberOrExpr
  limit_max?: NumberOrExpr
}): string[] {
  const kind = mate.kind
  if (!isMateKind(kind)) return []
  const out: string[] = []
  for (const param of mateParams(kind)) {
    if (param === 'offset') {
      if (offsetUnresolved(mate.offset)) out.push('offset')
    } else if (param === 'angle' || param === 'radius' || param === 'ratio' ||
      param === 'limit_min' || param === 'limit_max') {
      const v = mate[param]
      if (v !== undefined && !isFiniteNumber(v)) out.push(param)
    }
  }
  return out
}

/**
 * Whether a kind reduces its offset to a single signed distance along A's anchor
 * axis (`Mate::axial_offset`, mate.rs) rather than reading the whole vector.
 *
 * Tangential's clearance and ParallelPlaneDistance's plane separation are both
 * one distance measured along that axis; the perpendicular part of an offset
 * points along DOF those mates deliberately leave free, so it has nowhere to
 * act. Offering x/y/z for them would promise two components that provably do
 * nothing, which is why the editor keeps them on a single box.
 */
export function mateOffsetIsAxial(kind: MateKind): boolean {
  return kind === 'tangential' || kind === 'parallel_plane_distance' || kind === 'rotating'
}

/**
 * Whether a kind reads an absolute roll target at all. The drive's opt-in
 * capture writes that target into `angle`, and an editor pick writes the nearest
 * quarter turn and rolls the part to it; a rotating hinge reads an angle only as an explicit lock,
 * so capturing it unprompted would pin every hinge at its pick pose.
 */
export function mateCapturesAngle(kind: MateKind): boolean {
  return kind !== 'rotating' && mateParams(kind).includes('angle')
}

/**
 * Whether Flip turns the part about one fixed line (utils/flipAxis.ts). True
 * where the roll is authored: `fixed` and `sliding` always (an absent angle is
 * 0), a `rotating` hinge only while its angle locks it. Where the roll is free
 * the half turn may be about any line square to the axis.
 */
export function mateHasFlipAxis(mate: { kind: MateKind; angle?: NumberOrExpr }): boolean {
  return mateCapturesAngle(mate.kind) || (mate.kind === 'rotating' && typeof mate.angle === 'number')
}

export const MATE_PARAM_LABELS: Record<MateParam, string> = {
  offset: 'Offset',
  flip: 'Flip',
  ratio: 'Ratio',
  radius: 'Radius',
  angle: 'Angle',
  limit_min: 'Min',
  limit_max: 'Max',
}

/**
 * The label a kind's parameter box shows. Limits carry their units in the name
 * because the same two keys mean degrees on a hinge and millimetres on a slide.
 */
export function mateParamLabel(kind: MateKind, param: MateParam): string {
  if (param === 'limit_min' || param === 'limit_max') {
    const what = kind === 'rotating' ? 'angle' : 'distance'
    return `${param === 'limit_min' ? 'Min' : 'Max'} ${what}`
  }
  return MATE_PARAM_LABELS[param]
}

/**
 * A rotating limit endpoint in the solver's signed roll coordinate: degrees in
 * (-180, 180]. This is the migration's fold, not an authoring convenience:
 * folding a LONE endpoint changes the constraint (a max of 181 allows every
 * reachable roll, while -179 pins a one-degree arc), so the editor, the schema,
 * the drive and the solve boundary all refuse an out-of-range endpoint. The v5
 * migration folds a complete pre-v5 pair only, and only when the folded pair
 * stays ordered. The cut is half-open: -180 and +180 are the same point and
 * only +180 is spelled. A range crossing the +/-180 cut folds to `min > max`,
 * which is not representable and is refused rather than silently read as its
 * complement.
 *
 * A non-finite input yields 0 so a malformed value never lands in the document
 * as NaN.
 */
export function normalizeMateLimitDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0
  const wrapped = ((deg % 360) + 360) % 360
  // 180 stays +180 (the closed end of the solver's coordinate); 0 stays plain 0.
  return wrapped > 180 ? wrapped - 360 : wrapped
}

/**
 * Whether a mate's bound is an angle. Rotating limits are degrees; every other
 * bounded kind reads a distance in the document unit's wire millimetres.
 */
export function mateLimitIsAngle(kind: MateKind): boolean {
  return kind === 'rotating'
}

/**
 * `angle` in its authoring form: degrees in [0, 360). Wrapping is lossless, not
 * a silent corruption -- `abs_roll_residual` (mate_residuals.rs) ends in
 * `wrap_to_pi(atan2(sin_r, cos_r) - target)`, so a target and that target plus a
 * full turn produce the identical residual. 270 and -90 name the same physical
 * roll, and the solver cannot tell them apart. An earlier revision rejected
 * anything past +/-180 on the theory that a wrapped value would lock the wrong
 * roll; it locks the same roll, and the rejection only blocked legal poses (at
 * 180, `+90` could do nothing but raise an error). Do not reinstate a range
 * guard here.
 *
 * A non-finite input yields 0 so a half-typed box can never author NaN.
 */
export function normalizeMateAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0
  // The modulo alone leaves -0 for a negative whole turn, and its sign would
  // survive into the YAML; the addition folds that back onto plain 0.
  return ((deg % 360) + 360) % 360
}

/**
 * A mate's `offset` in the one form the wire takes: a 3D vector in body A's
 * LOCAL frame (mate.rs `Mate::offset`).
 *
 * This is the tolerant read for both authoring forms, and the only place that
 * knows about the older one. A bare number is the original scalar offset, a
 * signed distance along A's anchor axis, so it expands to `offset * axisA` --
 * which the solver rotates back to `offset * a_w`, exactly what the scalar
 * residual adds to place B's anchor at A's anchor PLUS the offset. Assembly
 * documents are otherwise user YAML stored verbatim: the one content
 * migration in the stack is the loader's one-time
 * `mate-offset-plus-convention` sign flip (persistence/docSchema.ts), after
 * which both authoring forms keep solving to the same pose.
 *
 * An expression string or non-finite component still yields 0 here for display
 * and back-compat, but the solve only reaches this after
 * `unresolvedMateParams` has refused such a mate, so the zero branch is now only
 * the legitimate absent-component case.
 */
export function mateOffsetVector(offset: MateOffset | undefined, axisA: Vec3): Vec3 {
  if (typeof offset === 'number') {
    const s = component(offset)
    return [s * axisA[0], s * axisA[1], s * axisA[2]]
  }
  if (offset && typeof offset === 'object') {
    return [component(offset.x), component(offset.y), component(offset.z)]
  }
  return [0, 0, 0]
}

/** One authored offset component: a finite number, or 0 for anything else. */
function component(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** A slot no pick has filled yet. Both halves empty; never a partial. */
export const EMPTY_MATE_REF: MateRef = { part: '', anchor: '' }

export function isMateRefEmpty(ref: MateRef | undefined): boolean {
  return !ref || ref.part === '' || ref.anchor === ''
}

// The assembly frame's anchors are static ids, so they name themselves: there
// is no part instance to own them and no hash worth showing the user.
const ASSEMBLY_FRAME_LABELS: Readonly<Record<string, string>> = {
  [ASSEMBLY_ORIGIN_ID]: 'Origin',
  [ASSEMBLY_TOP_ID]: 'Top plane',
  [ASSEMBLY_FRONT_ID]: 'Front plane',
  [ASSEMBLY_RIGHT_ID]: 'Right plane',
}

// A part's own frame is minted as planes at its origin, so the anchor kind alone
// would call the Origin "Face of Part 1". The deterministic id distinguishes a
// built-in datum from a picked face; a child of a sub-assembly carries a leaf
// prefix (`<handle>/<id>`), and its durable descriptor still names the frame.
function partFrameName(ref: MateRef): string | undefined {
  const bare = ref.anchor.slice(ref.anchor.lastIndexOf('/') + 1)
  const hash = ref.anchor_descriptor?.geom_hash
  for (const feature of BUILTIN_FEATURE_DEFAULTS) {
    const id = partFrameAnchorId(feature.id)
    if (id === ref.anchor || id === bare || hash === `part-frame/${feature.id.toLowerCase()}`) {
      return feature.id
    }
  }
  return undefined
}

function frameLabel(name: string): string {
  return name === 'Origin' ? name : `${name} plane`
}

/**
 * How a reference reads in a chip or a tree row. `labelFor` names a part handle
 * (the instance label, which disambiguates two placements of one document);
 * `kindOf` reads the anchor's geometry class from the solve's descriptor or
 * anchor table. Both stay optional so a caller with no solve in hand can still
 * prompt for an empty ref, and no raw `a_<hex>` id ever reaches the string.
 */
export function mateRefLabel(
  ref: MateRef | undefined,
  labelFor?: (handle: string) => string | undefined,
  kindOf?: (ref: MateRef) => string | undefined,
): string {
  if (isMateRefEmpty(ref)) return 'Pick a reference'
  const { part, anchor } = ref!
  if (part === ASSEMBLY_HANDLE) {
    return ASSEMBLY_FRAME_LABELS[anchor] ?? 'Missing reference of Assembly'
  }
  const owner = labelFor?.(part) || part
  const frame = partFrameName(ref!)
  if (frame !== undefined) return `${frameLabel(frame)} of ${owner}`
  switch (kindOf?.(ref!)) {
    case 'plane':
    case 'cylinder':
    case 'cone':
    case 'sphere':
    case 'torus':
      return `Face of ${owner}`
    case 'line':
    case 'circle':
    case 'ellipse':
      return `Edge of ${owner}`
    case 'point':
      return `Vertex of ${owner}`
    default:
      // The anchor id is stale or its kind unknown; keep the reference visible
      // as missing rather than printing the hash a human cannot act on.
      return `Missing reference of ${owner}`
  }
}

/** The one-line summary a tree row shows for a mate. */
export function mateSummary(
  kind: MateKind,
  ref_a: MateRef,
  ref_b: MateRef,
  labelFor?: (handle: string) => string | undefined,
  kindOf?: (ref: MateRef) => string | undefined,
): string {
  return `${MATE_KIND_LABELS[kind] ?? kind}: ${mateRefLabel(ref_a, labelFor, kindOf)} to ${mateRefLabel(ref_b, labelFor, kindOf)}`
}
