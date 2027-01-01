// solveAssembly orchestrates the mate solve for an assembly: collects bundles
// per part instance (cache hit or cold rebuild via relay), resolves anchor refs,
// encodes a MateInput byte buffer, calls the Rust mate solver WASM, decodes the
// solved transforms, applies them to the body meshes, and returns the result.
//
// This module runs inside the anchor solver worker (Rust-only, no OCC).
// It is a pure async function over typed-array inputs, no React, no DOM.

import { bundleCacheGet, bundleCachePut, bundleCacheTouch } from './bundleCache'
import { anchorByDescriptor, anchorIdFor, anchorKindHasAxis, partViewOfBundle } from './partBundle'
import { localAnchorPose } from './anchorPose'
import type { PartBundle, PartMesh, BundleSheet, BundleThreadFace, Anchor, AnchorPose, EdgeCurve, EntityAnchorIndex, BundleFaceFact } from './partBundle'
import type { Transform3D, MateKind, MateOffset, NumberOrExpr, MateAnchorDescriptor, PartLook } from '../types/cad'
import type { RelayService } from './worker/solverProtocol'
import { ASSEMBLY_BUILTIN_ANCHORS, ASSEMBLY_HANDLE } from '../utils/assemblyBuiltins'
import { canonicalPerp } from '../utils/mateOrientation'
import { mateKindCode, mateOffsetVector, mateParams, mateReadsAxis, unresolvedMateParams } from '../utils/mateKinds'
import { composeTransforms, IDENTITY_TRANSFORM, makeTransform, rotateVector, type Vec3 } from '../utils/transform3d'
import type { AssemblyBundle, AssemblyLeaf } from './assemblyBundle'
import { isDevOrTestBuild } from './isDevBuild'
import { STATUS_NAME } from '@/wasm-kernel/codec'
import { seedAssembly } from './assemblySeed'
import { solveGrabDrag, type GrabDrag } from './assemblyDrag'
import type { SolveFrom } from './dragRows'
import { solvePoseDrag, type PoseDrag } from './poseDrag'
import type { MateSolveBytes } from '@/wasm-kernel/wasmTypes'
import { mateSolveKey } from '../utils/mateSolveKey'

export type { AnchorPose }

// ─── Assembly built-in anchors ───
// The assembly's own coordinate frame, referencable by a mate as ground via
// MateRef.part === ASSEMBLY_HANDLE. The frame is pinned at the world origin and
// is never solved, so geom_hash/created_by are unused here, the poses come
// from the same constant the viewport draws its built-in gizmos from.
export const assemblyAnchors: Record<string, Anchor> = Object.fromEntries(
  Object.entries(ASSEMBLY_BUILTIN_ANCHORS).map(
    ([id, a]) => [id, { ...a, geom_hash: '', created_by: '' }],
  ),
)

// ─── Types ───

export interface MateRefSpec {
  part: string
  anchor: string
  /** The durable geometric identity the anchor id was minted from. Authoring-
   *  only: it never reaches the render path, and a ref without one (a legacy
   *  document, an assembly built-in) resolves exactly as it
   *  did before. See `anchorByDescriptor`. */
  anchor_descriptor?: MateAnchorDescriptor
  /** The anchor on the same part whose axis an axis-reading mate uses instead
   *  of the point anchor's own (a corner picked from a face takes the face
   *  normal). Resolved by the same id/geom-hash/descriptor chain as `anchor`. */
  axis_anchor?: string
  axis_descriptor?: MateAnchorDescriptor
}

/** What a live tick asks of one part: the body grab pulls a point of it, the
 *  triad turns or slides it. A request, never one of the authored mates. */
export type LiveDrag = GrabDrag | PoseDrag

export interface MateSpec {
  id: string
  kind: MateKind | string
  ref_a: MateRefSpec
  ref_b: MateRefSpec
  flip?: boolean
  // Either authoring form; `mateOffsetVector` normalizes it at the wire.
  offset?: MateOffset
  // Authored values, kept in their authored form. Expression binding is not
  // wired yet, so a string is carried through to the solve boundary, which
  // refuses it loud rather than reading it as 0.
  ratio?: NumberOrExpr
  radius?: NumberOrExpr
  angle?: NumberOrExpr
  // One-sided joint ranges; `mateKinds` owns their units and which kinds read
  // them. Authored values, kept in their authored form like the rest.
  limit_min?: NumberOrExpr
  limit_max?: NumberOrExpr
}

export interface MateResult {
  /** The mate content this result was solved for (`mateSolveKey`). Absent on
   *  older replies, which read as matching the current document. */
  solvedKey?: string
  stale?: boolean
  staleRefs?: ('ref_a' | 'ref_b')[]
  error?: string
  /** L2 norm of this mate's weighted residual block at the solved pose, read
   *  straight off the output wire. Absent when no solve ran or the solver
   *  trapped before producing residuals. */
  residual?: number
  /** The bound the joint sits at or past at the solved pose, when it carries
   *  limits. A converged solve resting on a stop has no residual to show, so
   *  this is what names it for the tree, the editor and the drive reply. */
  limit?: 'min' | 'max' | 'both'
}

/** The Rust solver's overall verdict, straight off the wire code. */
export type MateVerdict = typeof MATE_STATUS_NAME[number]

// The mate wire shares the sketch codes 0-2 and adds 3: the residual stayed
// above tolerance but a retry from another seed reached it, so the mates are
// consistent and the first descent merely stalled (mate-solver mate_status).
const MATE_STATUS_NAME = [...STATUS_NAME, 'not_converged'] as const

/** The wording an instance with no solid body carries. Shared by the solve and
 *  the row mark so the tooltip and the status card cannot drift apart. */
export const EMPTY_PART_ERROR = 'The part has no solid body.'

/** The assembly counterpart of a failed feature result: one part bundle that
 *  could not be loaded or built, or one that loaded with nothing in it.
 *  Runtime-only; never written to the document. */
export interface PartSolveResult {
  failed: boolean
  error?: string
  /** The bundle loaded but holds no body: the instance is placed and its part
   *  frame anchors are matable, so this is not a failure, but there is no solid
   *  to draw or pick. The row marks it red all the same (partFailure). */
  empty?: boolean
  /** A sub-assembly whose own solve did not fully converge, or whose composite
   *  still drew geometry but contains an empty instance. Its leaves still enter
   *  at their last solved poses; the row shows the child's verdict. */
  warning?: string
}

/**
 * The `performance.now()` phases of one assembly solve, for the rebuild button's
 * millisecond label and its popover. Runtime-only; never written to the document.
 */
export interface AssemblyTimings {
  /** Per instance handle: the bundle load, whether a cache read or a cold build.
   *  A failed load still records the time it spent failing. */
  parts: Record<string, number>
  /** Handles whose bundle came from the cache in this solve. A cache hit costs
   *  almost nothing, which is why the popover marks it. */
  cached: string[]
  // The mate record build, the WASM solve and the transform readback.
  mates: number
  /** Main-thread rigid sub-assembly resolution. Measured by the hook, which is
   *  the only place that phase runs, and absent when none was resolved. */
  subassemblies?: number
}

/**
 * Everything the solve decided: the overall verdict, the solver diagnostics,
 * the per-mate marks and the per-part bundle marks. One carrier so the UI owns
 * a single object to consult instead of re-deriving failure from partial
 * signals (`stale`, a throw) that drift apart.
 */
export interface AssemblySolveStatus {
  // 'none' means no mates ran (a trivial echo solve), which is not a failure;
  // 'unavailable' and 'failed' are the transport failures that used to live
  // only in solveError.
  verdict: MateVerdict | 'none' | 'unavailable' | 'failed'
  residualNorm: number
  rank: number
  dof: number
  iters: number
  error?: string
  // Per-mate result, keyed by mate feature id.
  mates: Record<string, MateResult>
  // Per-instance bundle failure, keyed by part handle.
  parts: Record<string, PartSolveResult>
  // Per instance handle: how many independent ways the solve measured it can
  // still move (0 fully held or fixed, up to 6), the motions it is carried by
  // included. A handle is absent when nothing was measured (a live tick, a
  // failed or poisoned solve, a bundle that never entered the solver), which
  // readers treat as unknown, never as held. Its own map rather than a field
  // on `parts`, whose entries mean a bundle verdict.
  freeDof?: Record<string, number>
  // The measured phases, so the rebuild button can show what the last solve
  // cost. Optional so test doubles and older worker replies still type.
  timings?: AssemblyTimings
}

export interface AssemblyBuildResponse {
  transforms: Record<string, Transform3D>
  /** Handles whose solved pose moved from the seed they were solved from (the
   *  solver's per-body report, plus a seed `seedAssembly` had to replace). The
   *  bake writes only these back, so an unchanged re-solve cannot churn every
   *  part's document entry. A fixed part is never here. Optional only so test
   *  doubles and older reply shapes can omit it; `solveAssembly` always sets
   *  it. */
  movedParts?: string[]
  bodies: Record<string, MeshPayload[]>
  /** Part handle -> anchor id -> its pose in the PART frame, never posed. Each
   *  reader poses it at the pose it means (kernel/anchorPose.ts): the editor at
   *  the drawn pose, the drive at `transforms` (`solvedAnchors`). Assembly
   *  built-ins are not here: they are static and the main thread folds them in
   *  (utils/anchorGizmos.ts). */
  localAnchors: Record<string, Record<string, AnchorPose>>
  /** Part handle -> anchor id -> the raw descriptor that id was minted from.
   *  Authoring-only: the pose payload deliberately drops geom_hash/created_by,
   *  this one carries them so the main thread can stamp a durable descriptor on
   *  a picked MateRef without touching the render path. */
  anchorDescriptors: Record<string, Record<string, MateAnchorDescriptor>>
  // Part handle -> flat leaf list at world poses. A plain part has one leaf; a
  // sub-assembly has every underlying part, so export and headless replies can
  // name the real documents behind one rigid instance. Optional so test doubles
  // and older reply shapes still type; `solveAssembly` always sets it.
  leaves?: Record<string, AssemblyLeaf[]>
  // The solve verdict plus its per-mate and per-part marks.
  status: AssemblySolveStatus
  // Part handle -> each body's flat payload, aligned with the handle's body
  // order (an entry is absent for a body with no flat). The anchor worker stays
  // OCC-free: this is the 2D flat a flatten request or a display swap needs,
  // already in the assembly's millimetre frame.
  sheets?: Record<string, (BundleSheet | undefined)[]>
}

export interface MeshPayload {
  // The body id inside its leaf document, carried through so flattened output
  // remembers which part of which leaf it came from.
  partId?: string
  vertices: Float32Array
  indices: Uint32Array
  faceIdsPerTriangle: Uint32Array
  edges: EdgeCurve[]  // solved-pose analytic curves; the viewport renders them crisp
  // Each edge's end vertices as indices into the anchor vertex slots, aligned
  // with `edges` (PartMesh.edgeVertices). Indices are rigid-invariant, so a
  // solved pose carries them through untouched. Absent on a cached bundle
  // built before the field existed.
  edgeVertices?: [number, number][]
  // The body's face facts, in the same solved pose as the vertices and edges:
  // the assembly measurement classifies a face pick from these exactly as the
  // part editor classifies `face_data`. Optional for a bundle cached before
  // BUNDLE_SCHEMA 6 (its faces simply read no analytic number).
  faces?: BundleFaceFact[]
  // A sheet body's flat pattern, already in the assembly's millimetre frame.
  // Carried on the solved body so a sub-assembly composite and an instance's
  // flatten request read one payload; the anchor worker never loads OCC.
  sheet?: BundleSheet
  // The body's tapped bore faces, posed like the vertices (centre and axis
  // follow the instance; run length and pitch are rigid-invariant).
  threads?: BundleThreadFace[]
  // The body's sparse display-only seam indices (BodyMesh.hiddenEdges /
  // hiddenVertices), carried through the solve untransformed: they index the
  // curve and anchor-slot arrays, not positions.
  hiddenEdges?: number[]
  hiddenVertices?: number[]
  // The child handle path inside a rigid sub-assembly, carried through so the
  // tree's view filter and leaf highlight can address one leaf of a composite.
  leafPath?: string
  // The body's index in its own leaf part build, the partIndex the measure
  // worker resolves against; absent for a direct part. Innermost for nesting.
  leafBody?: number
  // How the body looks, from its bundle (PartMesh.look).
  look?: PartLook
  // Anchor ids per picked entity. Ids, not geometry, so the solved
  // transform leaves them untouched: the same entity names the same anchor at
  // every pose. Absent for a bundle cached before entityAnchors existed.
  entityAnchors?: EntityAnchorIndex
}

// ─── Anchor kind mapping (TS → Rust u8) ───

const ANCHOR_KIND_TO_U8: Record<string, number> = {
  plane: 0,
  cylinder: 1,
  sphere: 2,
  cone: 3,
  line: 4,
  circle: 5,
  // The solver has no formula of its own for a circle; an ellipse is the same
  // centre plus plane normal, so it travels under the circle's code.
  ellipse: 5,
  point: 6,
  torus: 7,
}

// ─── Mate kind mapping (TS → Rust u8) ───

// The kind-to-code table lives in utils/mateKinds.ts (MATE_KIND_TO_U8), typed as
// `Record<MateKind, number>` so a tenth kind cannot be added without a code.
// `mateKindCode` is imported above and is the only reader.

// ─── Mate wire magic ───

// Input wire magic. The header magic is the version handshake: any change to the
// mate record's shape, field meaning or stride MUST bump this (or MATE_MAGIC_OUT
// for the output layout) in the same commit as the mirror on the Rust side.
// Spelled in little-endian bytes (`MATE_MAGIC.to_le_bytes()` reads "MTS6"); the
// record gained the two limit fields and the output gained the per-mate limit
// flags, and both magics bumped with them. MTR5 adds the per-body `moved` bytes
// between the limit flags and the diagnostics, so the host's bake asks the
// solver which parts it moved instead of applying a float envelope. MTR6 adds
// the per-body `free_dof` bytes after them, the freedom the tree's dot reads.
const MATE_MAGIC = 0x3653_544D  // "MTS6" in LE
const MATE_MAGIC_OUT = 0x3652_544D  // "MTR6" in LE
// The solver's per-body "not measured" byte (mate-solver FREE_DOF_UNKNOWN): a
// live tick, a poisoned or refused solve.
const FREE_DOF_UNKNOWN = 0xFF
const BPB = 7  // params per body (tx,ty,tz,qx,qy,qz,qw) = 7 f64s = 56 bytes

// ─── Quaternion math for transform application ───
//
// Delegates to utils/transform3d.ts rather than carrying a private copy: that
// module already gets this right (makeTransform normalizes, quatToAxisAngle
// normalizes and explains why) and is what the STEP export path already goes
// through. The one place normalization must actually happen is the solve
// boundary below (decodeMateOutput's raw floats -> Transform3D via
// makeTransform); every function here inherits a unit quaternion from that
// single call site and never re-normalizes.

type Pt3 = Vec3

/** Rotate a free vector: a direction takes the rotation but not the translation. */
function rotateVec(v: Pt3, t: Transform3D): Pt3 {
  return rotateVector([t.qx, t.qy, t.qz, t.qw], v)
}

function transformPoint(p: Pt3, t: Transform3D): Pt3 {
  const [rx, ry, rz] = rotateVec(p, t)
  return [rx + t.tx, ry + t.ty, rz + t.tz]
}

/** Quaternion to row-major 3x3 rotation matrix (assumes a unit quaternion). */
function quatToMat3(qx: number, qy: number, qz: number, qw: number): number[] {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz
  const xx = qx * x2, xy = qx * y2, xz = qx * z2
  const yy = qy * y2, yz = qy * z2, zz = qz * z2
  const wx = qw * x2, wy = qw * y2, wz = qw * z2
  return [
    1 - (yy + zz), xy - wz, xz + wy,
    xy + wz, 1 - (xx + zz), yz - wx,
    xz - wy, yz + wx, 1 - (xx + yy),
  ]
}

/**
 * Apply a rigid transform to a flat vertex array. Hoists the rotation matrix
 * once per part instead of running the quaternion sandwich product per
 * vertex: a 100k-vertex part is 100k matrix-vector products instead of
 * 200k+ small-array allocations, on the path a drag pointer-up runs.
 */
function applyTransform(vertices: Float32Array, t: Transform3D): Float32Array {
  const out = new Float32Array(vertices.length)
  const m = quatToMat3(t.qx, t.qy, t.qz, t.qw)
  for (let i = 0; i < vertices.length; i += 3) {
    const vx = vertices[i]
    const vy = vertices[i + 1]
    const vz = vertices[i + 2]
    out[i] = m[0] * vx + m[1] * vy + m[2] * vz + t.tx
    out[i + 1] = m[3] * vx + m[4] * vy + m[5] * vz + t.ty
    out[i + 2] = m[6] * vx + m[7] * vy + m[8] * vz + t.tz
  }
  return out
}

/**
 * Carry a curve into the part's solved pose. Radii and sweep angles are
 * rigid-motion invariant, so only points move and only directions rotate,
 * which is exactly why the curves stay analytic instead of being re-fitted.
 */
function transformEdgeCurve(e: EdgeCurve, t: Transform3D): EdgeCurve {
  return {
    ...e,
    point: transformPoint(e.point, t),
    axis: e.axis ? rotateVec(e.axis, t) : undefined,
    x_axis: e.x_axis ? rotateVec(e.x_axis, t) : undefined,
    endpoints: [transformPoint(e.endpoints[0], t), transformPoint(e.endpoints[1], t)],
    points: e.points?.map(p => transformPoint(p, t)),
  }
}

/**
 * A face fact carried into the solved pose. The centroids and the frame origin
 * are positions; the frame axis and the normal are directions and only rotate.
 * Area, radii and the axial length are rigid invariants and travel untouched,
 * because the pose is a rotation plus a translation (any unit scale was applied
 * to the bundle before the solve).
 */
function transformFaceFact(f: BundleFaceFact, t: Transform3D): BundleFaceFact {
  return {
    ...f,
    centroid: transformPoint(f.centroid, t),
    normal: f.normal ? rotateVec(f.normal, t) : undefined,
    frame: f.frame
      ? { ...f.frame, origin: transformPoint(f.frame.origin, t), axis: rotateVec(f.frame.axis, t) }
      : undefined,
  }
}

// ─── Mate input byte encoding ───

export interface MateWireRecord {
  kindCode: number
  bodyA: number
  bodyB: number
  anchorKindA: number
  anchorKindB: number
  pointA: [number, number, number]
  axisA: [number, number, number]
  pointB: [number, number, number]
  axisB: [number, number, number]
  flip: boolean
  // Offset vector in body A's LOCAL frame; see mate.rs `Mate::offset`.
  offset: Vec3
  ratio: number
  radius: number
  /** Radians. Fixed/Sliding's absolute roll target between the anchors'
   *  canonical frames; see mate_residuals.rs abs_roll_residual. */
  angle: number
  /** One-sided joint limits. Radians on a rotating hinge, wire millimetres on a
   *  sliding joint; a bound is read only when its `*Set` flag is true. */
  limitMin: number
  limitMax: number
  limitMinSet: boolean
  limitMaxSet: boolean
  /** Rotating only: lock the roll to `angle` (flags bit 1). Unset, the hinge
   *  roll stays free; `angle` 0 alone cannot say which. */
  angleSet: boolean
  // The canonical in-plane reference direction of each anchor's LOCAL axis
  // (utils/mateOrientation.ts canonicalPerp). Carried on the wire so the solver
  // measures roll against the exact frame an authored angle is measured
  // against, instead of re-deriving it and risking a branch mismatch.
  perpA: Vec3
  perpB: Vec3
  // Row scale on this mate's residual/Jacobian rows; real mates write 1.
  weight: number
}

function pinnedMaskBytes(nParts: number): number {
  return Math.ceil(nParts / 8)
}

export function encodeMateInput(
  partCount: number,
  params: Float64Array,  // 7 * bodyCount
  fixedMask: Uint8Array,  // ceil(bodyCount/8) bytes
  mates: readonly MateWireRecord[],
): Uint8Array {
  const maskLen = pinnedMaskBytes(partCount)
  // header: magic(4) + n_bodies(4) + n_params(4) + n_mates(4) + n_fixed(4) = 20
  // bodies: n_bodies * 4
  // params: bodyCount * 7 * 8
  // fixedMask: maskLen
  // mates: n_mates * 228
  const headerSize = 20
  const partsSize = partCount * 4
  const paramsSize = params.length * 8
  const maskSize = maskLen
  // 228, not 212: the record gained the two limit f64s. This stride and
  // mate.rs's decode move together or the solver reads the wrong field -- see
  // the shared tests/fixtures/mate_wire.txt that both sides pin against.
  const matesSize = mates.length * 228
  const total = headerSize + partsSize + paramsSize + maskSize + matesSize

  const buf = new ArrayBuffer(total)
  const w = new DataView(buf)
  let pos = 0

  w.setUint32(pos, MATE_MAGIC, true); pos += 4
  w.setUint32(pos, partCount, true); pos += 4
  w.setUint32(pos, params.length, true); pos += 4
  w.setUint32(pos, mates.length, true); pos += 4
  w.setUint32(pos, 0, true); pos += 4  // n_fixed_bodies (informational)

  for (let i = 0; i < partCount; i++) {
    w.setUint32(pos, i, true); pos += 4
  }

  for (let i = 0; i < params.length; i++) {
    w.setFloat64(pos, params[i], true); pos += 8
  }

  for (let i = 0; i < maskLen; i++) {
    w.setUint8(pos, fixedMask[i] || 0); pos += 1
  }

  for (const m of mates) {
    w.setUint8(pos, m.kindCode); pos += 1
    w.setUint32(pos, m.bodyA, true); pos += 4
    w.setUint32(pos, m.bodyB, true); pos += 4
    w.setUint8(pos, m.anchorKindA); pos += 1
    w.setUint8(pos, m.anchorKindB); pos += 1
    w.setFloat64(pos, m.pointA[0], true); pos += 8
    w.setFloat64(pos, m.pointA[1], true); pos += 8
    w.setFloat64(pos, m.pointA[2], true); pos += 8
    w.setFloat64(pos, m.axisA[0], true); pos += 8
    w.setFloat64(pos, m.axisA[1], true); pos += 8
    w.setFloat64(pos, m.axisA[2], true); pos += 8
    w.setFloat64(pos, m.pointB[0], true); pos += 8
    w.setFloat64(pos, m.pointB[1], true); pos += 8
    w.setFloat64(pos, m.pointB[2], true); pos += 8
    w.setFloat64(pos, m.axisB[0], true); pos += 8
    w.setFloat64(pos, m.axisB[1], true); pos += 8
    w.setFloat64(pos, m.axisB[2], true); pos += 8
    const flags = (m.flip ? 1 : 0) | (m.angleSet ? 2 : 0) |
      (m.limitMinSet ? 4 : 0) | (m.limitMaxSet ? 8 : 0)
    w.setUint8(pos, flags); pos += 1
    w.setFloat64(pos, m.offset[0], true); pos += 8
    w.setFloat64(pos, m.offset[1], true); pos += 8
    w.setFloat64(pos, m.offset[2], true); pos += 8
    w.setFloat64(pos, m.ratio, true); pos += 8
    w.setFloat64(pos, m.radius, true); pos += 8
    w.setFloat64(pos, m.angle, true); pos += 8
    w.setFloat64(pos, m.limitMin, true); pos += 8
    w.setFloat64(pos, m.limitMax, true); pos += 8
    w.setFloat64(pos, m.perpA[0], true); pos += 8
    w.setFloat64(pos, m.perpA[1], true); pos += 8
    w.setFloat64(pos, m.perpA[2], true); pos += 8
    w.setFloat64(pos, m.perpB[0], true); pos += 8
    w.setFloat64(pos, m.perpB[1], true); pos += 8
    w.setFloat64(pos, m.perpB[2], true); pos += 8
    w.setFloat64(pos, m.weight, true); pos += 8
  }

  return new Uint8Array(buf)
}

export interface DecodedMateOutput {
  paramsSolved: Float64Array
  overallStatus: number
  mateResiduals: Float64Array
  limitFlags: Uint8Array
  /** One byte per body: 1 when the solve moved that body by more than the
   *  crate's keep rung (`pose_keep_tol` in translation, `POSE_KEEP_ANGLE` in
   *  rotation). A fixed body always reads 0: the solver echoes its seed. */
  moved: Uint8Array
  /** One byte per body: the independent directions it can still move (0..6),
   *  carried motions included; `FREE_DOF_UNKNOWN` when not measured. */
  freeDof: Uint8Array
  residualNorm: number
  rank: number
  dof: number
  iters: number
  ms: number
}

// `expectedParams` (bodyCount * BPB) is the caller's own body count, not
// anything read from the buffer: a WASM-side bug or a stale worker reply
// could return a params array shorter than the bodies the caller is about to
// index into. Without this check a short buffer reads `undefined` past the
// end of the typed array and produces NaN transforms silently instead of an
// error the caller can fall back from (see the seed-echo catch below).
export function decodeMateOutput(buf: Uint8Array, expectedParams: number): DecodedMateOutput {
  const r = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let pos = 0
  if (r.getUint32(pos, true) !== MATE_MAGIC_OUT) throw new Error('bad mate output magic')
  pos += 4
  const nParams = r.getUint32(pos, true); pos += 4
  if (nParams !== expectedParams) {
    throw new Error(`mate output has ${nParams} params, expected ${expectedParams}`)
  }
  const overallStatus = r.getUint8(pos); pos += 1
  const paramsSolved = new Float64Array(nParams)
  for (let i = 0; i < nParams; i++) {
    paramsSolved[i] = r.getFloat64(pos, true); pos += 8
  }
  // Per-mate residual block, aligned one slot per input mate, between the
  // params and the diagnostics. A dropped mate keeps its slot as a non-finite
  // sentinel (see the fold loop below), so the block is never compressed.
  const nMates = r.getUint32(pos, true); pos += 4
  const mateResiduals = new Float64Array(nMates)
  for (let i = 0; i < nMates; i++) {
    mateResiduals[i] = r.getFloat64(pos, true); pos += 8
  }
  // One byte per input mate: which bound the joint sits at or past (mate.rs
  // LIMIT_MIN_HIT / LIMIT_MAX_HIT). Present even when no mate carries limits.
  const limitFlags = new Uint8Array(nMates)
  for (let i = 0; i < nMates; i++) {
    limitFlags[i] = r.getUint8(pos); pos += 1
  }
  // One byte per body: the solver's moved report (since MTR5). nParams / 7 is the
  // body count the params count already fixed, so no separate header count.
  const nParts = nParams / BPB
  const moved = new Uint8Array(nParts)
  for (let i = 0; i < nParts; i++) {
    moved[i] = r.getUint8(pos); pos += 1
  }
  // One byte per body again: its measured freedom (MTR6).
  const freeDof = new Uint8Array(nParts)
  for (let i = 0; i < nParts; i++) {
    freeDof[i] = r.getUint8(pos); pos += 1
  }
  const residualNorm = r.getFloat64(pos, true); pos += 8
  const rank = r.getUint32(pos, true); pos += 4
  const dof = r.getUint32(pos, true); pos += 4
  const iters = r.getUint32(pos, true); pos += 4
  const ms = r.getFloat64(pos, true); pos += 8
  return { paramsSolved, overallStatus, mateResiduals, limitFlags, moved, freeDof, residualNorm, rank, dof, iters, ms }
}

// Codes are indices into MATE_STATUS_NAME. Throwing on an out-of-range code keeps a
// codec skew loud rather than letting an undefined verdict flow into the UI.
function mateVerdict(code: number): MateVerdict {
  const name = MATE_STATUS_NAME[code]
  if (!name) throw new Error(`mate solver returned unknown status code ${code}`)
  return name
}

/** The bound a limit flag byte names, or undefined when the joint is inside its
 *  range. Both bits set is a genuine `both` (only possible with a narrowed or
 *  inverted range), never a codec accident. */
function mateLimit(flags: number): MateResult['limit'] | undefined {
  const min = (flags & 0b01) !== 0
  const max = (flags & 0b10) !== 0
  if (min && max) return 'both'
  if (min) return 'min'
  if (max) return 'max'
  return undefined
}

// ─── Main orchestration ───

// Cache chatter stays dev/test-only: a quota blip (private window, storage
// pressure) is expected noise. A bundle is a derivable artifact, the cold
// rebuild below is the cache-miss path anyway, so an IndexedDB failure must
// degrade to that path, never fail a solve whose relayed build already paid.
const WARN_CACHE_FAILURES = isDevOrTestBuild()

async function cachedOrUndefined<T>(what: string, op: () => Promise<T>): Promise<T | undefined> {
  try {
    return await op()
  } catch (e) {
    if (WARN_CACHE_FAILURES) console.warn(`bundle cache ${what} failed; degrading to a miss`, e)
    return undefined
  }
}

// Best effort like the late-relay salvage path: a failed write costs one cold
// rebuild later, surfacing it as a solve failure would cost the whole solve.
async function putBundleBestEffort(bundle: PartBundle, pinned: ReadonlySet<string>): Promise<void> {
  try {
    await bundleCachePut(bundle, { pinned })
  } catch (e) {
    if (WARN_CACHE_FAILURES) console.warn('bundle cache put failed; continuing uncached', e)
  }
}

async function touchBundlesBestEffort(docIds: Iterable<string>): Promise<void> {
  try {
    await bundleCacheTouch(docIds)
  } catch (e) {
    if (WARN_CACHE_FAILURES) console.warn('bundle cache touch failed; recency may be stale', e)
  }
}

export async function solveAssembly(
  parts: {
    handle: string
    doc_id: string
    part_id?: string
    transform: Transform3D
    fixed?: boolean
    visible?: boolean
    bundle?: PartBundle
  }[],
  hashes: Record<string, string>,
  mates: MateSpec[],
  relay: RelayService,
  solveMateFn: MateSolveBytes | null,
  workingSet?: Iterable<string>,
  // A drag in progress. Its solve starts from the last answer, which only the
  // live entry point can do.
  drag?: LiveDrag,
): Promise<AssemblyBuildResponse> {
  // Pin every document in this solve's closure (and every instance doc) so a
  // put in the middle of the loop can never evict a bundle the same solve has
  // already read or is about to read.
  const pinned = new Set(workingSet ?? Object.keys(hashes))
  for (const part of parts) pinned.add(part.doc_id)
  const cacheHits = new Set<string>()
  const partBundles = new Map<string, { bundle: PartBundle; anchors: Record<string, Anchor> }>()
  const partMeshes = new Map<string, PartMesh[]>()  // keyed by part handle
  // The leaf part each top-level handle stands for, in the sub-assembly's local
  // frame. A plain part is one leaf at identity; a composite arrives with its
  // own list. The solve composes the instance transform onto these at the end.
  const partLeaves = new Map<string, AssemblyLeaf[]>()
  const partResults: Record<string, PartSolveResult> = {}
  const partTimings: Record<string, number> = {}
  const partSheets: Record<string, (BundleSheet | undefined)[]> = {}
  const cachedParts: string[] = []
  // Two instances of one document in one solve share one bundle even when a
  // cache put fails or the content hash is absent; the cache persists across
  // solves, this memo only spans this one.
  const bundleMemo = new Map<string, PartBundle>()
  let handleIndex = 0
  const handleToIndex = new Map<string, number>()

  for (const part of parts) {
    const partStart = performance.now()
    // One bad instance must not blank the whole scene. A bundle that fails to
    // fetch or build is recorded against its handle and the loop moves on; the
    // part keeps its seed placement and only its row reddens.
    try {
      const currentHash = hashes[part.doc_id]
      let bundle: PartBundle | undefined = part.bundle
      let fromCache = false
      const memoKey = `${part.doc_id}\u0000${currentHash ?? ''}`

      if (!bundle) {
        const memoized = bundleMemo.get(memoKey)
        if (memoized !== undefined) {
          bundle = memoized
          fromCache = true
        }
      }
      if (!bundle) {
        // Path 1: cache hit. A missing hash (a store read failure) bypasses the
        // cache entirely rather than falling back to anything: the cold rebuild
        // below is the only safe path when the content identity is unknown, and
        // the build is left uncached (a missing hash cannot key a put).
        bundle = currentHash
          ? await cachedOrUndefined('get', () => bundleCacheGet(part.doc_id, currentHash, { touch: false }))
          : undefined
        // A bundle cached before entityAnchors was introduced carries
        // no per-body entity anchor index; its vertices, edges and face mate refs
        // are all invisible to the assembly pick pass. Treat it as a miss so the
        // rebuild populates entityAnchors. A bundle is a derivable artifact, so
        // a cold rebuild costs one OCC evaluation per stale part.
        const hasEntityAnchors = bundle ? bundle.bodies.every(b => b.entityAnchors) : false
        if (!(bundle && hasEntityAnchors)) {
          // Path 2: cache miss, request part doc, build bundle, cache. Anchor ids
          // are deterministic from the element's geom_hash, so a rebuild mints the
          // same ids a persisted mate ref already names; no remap seed is needed.
          const partDoc = await relay.requestPartDoc(part.doc_id)
          const buildResult = await relay.requestBuildBundle(part.doc_id, currentHash ?? '', partDoc)
          bundle = buildResult as PartBundle
          if (!bundle || !bundle.anchors) {
            throw new Error(`bundle build failed for ${part.doc_id} hash ${currentHash ?? '(none)'}`)
          }

          if (currentHash) await putBundleBestEffort(bundle, pinned)
        } else {
          fromCache = true
          cacheHits.add(part.doc_id)
        }
        bundleMemo.set(memoKey, bundle)
      }

      const view = partViewOfBundle(bundle, part.part_id)
      if (!view.ok) {
        // A missing part or a legacy whole-document multi-part binding fails
        // only this handle: no body index, no mesh, no leaf, no anchors.
        partResults[part.handle] = { failed: true, error: view.error }
        partTimings[part.handle] = performance.now() - partStart
        continue
      }

      partBundles.set(part.handle, { bundle, anchors: view.anchors })
      partMeshes.set(part.handle, view.meshes)
      const compositeLeaves = (bundle as AssemblyBundle).leaves
      partLeaves.set(
        part.handle,
        compositeLeaves
          ?? [{
            doc_id: part.doc_id,
            ...(view.partId !== undefined && { part_id: view.partId }),
            transform: IDENTITY_TRANSFORM,
            visible: true,
          }],
      )
      const warning = (bundle as AssemblyBundle).warning
      if (view.meshes.length === 0) {
        // A part with no solid body still loads: it keeps its body index and its
        // frame anchors stay matable, so only the row's status changes. The
        // bundle carries no per-body solid flag, so "no body" is the test.
        partResults[part.handle] = {
          failed: false,
          empty: true,
          error: EMPTY_PART_ERROR,
          ...(warning !== undefined && { warning }),
        }
      } else if (warning !== undefined) {
        partResults[part.handle] = { failed: false, warning }
      }
      // Only a loaded part takes a solver body index: a failed part occupies
      // none, so handleToIndex stays the single handle-to-body mapping every
      // later pass reads.
      handleToIndex.set(part.handle, handleIndex)
      handleIndex++
      if (fromCache) cachedParts.push(part.handle)
    } catch (e) {
      partResults[part.handle] = {
        failed: true,
        error: e instanceof Error ? e.message : String(e),
      }
    }
    partTimings[part.handle] = performance.now() - partStart
  }
  // Batch all cache-hit recency refreshes into one write transaction, so a
  // 40-part solve touches the working set without 40 readwrite transactions.
  await touchBundlesBestEffort(cacheHits)

  // A drag whose part never loaded has no body to move.
  const dragPart = drag === undefined ? undefined : handleToIndex.get(drag.handle)

  // The assembly frame is a synthetic body pinned at identity, allocated only
  // when a mate references it (MateRef.part === ASSEMBLY_HANDLE) or a drag
  // needs a world to aim in. It grounds
  // mates that fasten a part to the assembly's own origin/planes; its solved
  // transform is discarded (it never moves and has no mesh).
  const usesAssemblyFrame = dragPart !== undefined || mates.some(
    m => m.ref_a.part === ASSEMBLY_HANDLE || m.ref_b.part === ASSEMBLY_HANDLE,
  )
  const assemblyPartIndex = usesAssemblyFrame ? handleIndex : -1
  if (usesAssemblyFrame) {
    handleToIndex.set(ASSEMBLY_HANDLE, handleIndex)
    handleIndex++
  }

  // ─── Resolve mate anchors & build mate records ───

  const matePhaseStart = performance.now()
  const mateResults: Record<string, MateResult> = {}
  const mateRecords: MateWireRecord[] = []
  // Mate ids in wire order, so the solver's per-mate residual block can be
  // folded back onto the right `MateResult`.
  const mateRecordIds: string[] = []
  const partCount = handleIndex  // parts + optional assembly frame

  // Resolve a mate ref to its anchor + solver body index. ASSEMBLY_HANDLE routes
  // to the static assembly-frame anchors; any other handle routes to that part
  // instance's bundle. A missing bundle or missing anchor yields undefined,
  // which the caller flags as a stale ref (fail-safe over fail-wrong).
  const resolveRef = (ref: MateRefSpec): { anchor: Anchor | undefined; partIndex: number } => {
    const partIndex = ref.part === ASSEMBLY_HANDLE
      ? assemblyPartIndex
      : (handleToIndex.get(ref.part) ?? -1)
    if (ref.part === ASSEMBLY_HANDLE) {
      return { anchor: assemblyAnchors[ref.anchor], partIndex }
    }
    return { anchor: resolvePartAnchor(ref.part, ref.anchor, ref.anchor_descriptor), partIndex }
  }

  // One part anchor by its stored identity. Shared by a ref's point anchor and
  // its borrowed axis source, so both survive the same re-keys.
  const resolvePartAnchor = (
    part: string, id: string, descriptor: MateAnchorDescriptor | undefined,
  ): Anchor | undefined => {
    const b = partBundles.get(part)
    let anchor = b?.anchors[id]
    // A ref id that misses the dict may still be a deterministic id from a
    // build that re-keyed it (a migration against an older random-id bundle, a
    // collision-suffixed rebuild). Recompute the deterministic id over the
    // bundle's anchors and re-parent onto the geometrically identical element.
    if (!anchor && b) anchor = anchorByGeomHash(b.anchors, id)
    // The durable fallback: a persisted descriptor re-finds the element after
    // its geom_hash moved, with no cache at all. Skipped for a legacy ref and
    // for a `@u|` identity that no longer exists (fail-safe over fail-wrong).
    if (!anchor && b && descriptor) anchor = anchorByDescriptor(b.anchors, descriptor)
    return anchor
  }

  // The anchor an axis-reading mate sends for a ref: its point anchor with the
  // axis of the borrowed source when the ref names one. `missing` is a named
  // source that no longer resolves, a stale ref like a dead `anchor`. Only part
  // refs borrow: the assembly frame authors its axes.
  const withBorrowedAxis = (
    ref: MateRefSpec, anchor: Anchor,
  ): { anchor: Anchor; missing: boolean } => {
    if (!ref.axis_anchor || ref.part === ASSEMBLY_HANDLE) return { anchor, missing: false }
    const source = resolvePartAnchor(ref.part, ref.axis_anchor, ref.axis_descriptor)
    if (!source) return { anchor, missing: true }
    if (!anchorKindHasAxis(source.kind)) return { anchor, missing: false }
    return { anchor: { ...anchor, axis: source.axis }, missing: false }
  }

  // Belt-and-braces re-parent for a stale anchor id: recompute the
  // deterministic id (anchorIdFor) over the bundle's anchors and match the
  // stale id to the element with the same geometry. Guarded by the tier-1
  // collision rule: if two anchors hash to one id, refuse, so two elements are
  // never re-parented onto one id (a missing id then degrades to stale-red, the
  // existing contract).
  function anchorByGeomHash(bundleAnchors: Record<string, Anchor>, staleId: string): Anchor | undefined {
    let found: Anchor | undefined
    for (const a of Object.values(bundleAnchors)) {
      if (anchorIdFor(a.geom_hash, a.kind) === staleId) {
        if (found) return undefined
        found = a
      }
    }
    return found
  }

  for (const mate of mates) {
    // Stamp every per-mate result (including the early refusals below) with the
    // content it was computed for, so the UI can ignore a verdict whose mate
    // has since changed while the next solve is still deferred.
    const solvedKey = mateSolveKey(mate)
    // A mate needs two different parts. The MateEditor refuses this pick at
    // the click (commitAimToMateField), but a hand-edited YAML can still
    // author it, and if it reaches here unguarded, off_a === off_b makes the
    // Jacobian fillers write both bodies' contributions into the same cell
    // (see mate_residuals.rs) -- LM would descend a fabricated gradient
    // instead of failing loudly. Reject before anchors are even resolved.
    if (mate.ref_a.part === mate.ref_b.part) {
      mateResults[mate.id] = { solvedKey, stale: true, error: 'a mate needs two different parts' }
      continue
    }

    // An expression-valued parameter has no value to solve against until
    // expression binding is wired. Refuse it loud instead of letting
    // `mateOffsetVector`/the angle read coerce it to 0, which solved to a
    // success the document never asked for.
    const unresolved = unresolvedMateParams(mate)
    if (unresolved.length > 0) {
      mateResults[mate.id] = {
        solvedKey,
        stale: true,
        error: 'unresolved mate parameter(s): ' + unresolved.join(', '),
      }
      continue
    }

    const rA = resolveRef(mate.ref_a)
    const rB = resolveRef(mate.ref_b)
    // Only an axis-reading kind borrows. Tangential branches on its anchors'
    // own kinds and axes, and mixing a line kind with a plane's normal there
    // would pick the wrong formula; spherical reads points only. Both ignore
    // `axis_anchor` entirely, so a dead one does not stale them either.
    const borrows = mateReadsAxis(mate.kind as MateKind)
    const borrowA = borrows && rA.anchor ? withBorrowedAxis(mate.ref_a, rA.anchor) : undefined
    const borrowB = borrows && rB.anchor ? withBorrowedAxis(mate.ref_b, rB.anchor) : undefined
    if (borrowA) rA.anchor = borrowA.anchor
    if (borrowB) rB.anchor = borrowB.anchor
    const staleRefs: ('ref_a' | 'ref_b')[] = []
    if (!rA.anchor || borrowA?.missing) staleRefs.push('ref_a')
    if (!rB.anchor || borrowB?.missing) staleRefs.push('ref_b')
    if (staleRefs.length > 0) {
      mateResults[mate.id] = { solvedKey, stale: true, staleRefs }
      continue
    }

    // An unknown mate/anchor kind (a newer-build document, or a typo in a
    // hand-edited YAML) must not silently coerce into `fixed`/`plane` -- that
    // turned a mismatch into a rigid weld or the wrong tangential formula with
    // no sign anything went wrong. Fail the mate loud and red instead.
    const kindCode = mateKindCode(mate.kind)
    if (kindCode === undefined) {
      mateResults[mate.id] = { solvedKey, stale: true, error: `unsupported mate kind '${mate.kind}'` }
      continue
    }
    const anchorKindA = ANCHOR_KIND_TO_U8[rA.anchor!.kind]
    const anchorKindB = ANCHOR_KIND_TO_U8[rB.anchor!.kind]
    if (anchorKindA === undefined || anchorKindB === undefined) {
      const badKind = anchorKindA === undefined ? rA.anchor!.kind : rB.anchor!.kind
      mateResults[mate.id] = { solvedKey, stale: true, error: `unsupported anchor kind '${badKind}'` }
      continue
    }

    // A vertex or sphere anchor's axis is a placeholder, not geometry. An
    // axis-reading mate (fixed/sliding/rotating/sliding_rotating/parallel/
    // parallel_plane_distance/copy_rotation) would weld about that invented
    // direction, so refuse it. Spherical and tangential are exempt: their
    // point-only paths never read the axis, so they stay legal on these
    // anchors. Only PART-bundle anchors can be placeholders: the assembly
    // frame's own origin/planes author their axes deliberately, even though the
    // origin's kind is a point. A ref
    // that borrows a resolved axis source with an axis has one (the anchor
    // above already carries it), so the gate passes on own kind or source.
    const partAnchor = (ref: MateRefSpec) => ref.part !== ASSEMBLY_HANDLE
    const hasAxis = (ref: MateRefSpec, own: Anchor) => anchorKindHasAxis(own.kind) || (
      ref.axis_anchor !== undefined &&
      anchorKindHasAxis(resolvePartAnchor(ref.part, ref.axis_anchor, ref.axis_descriptor)?.kind ?? 'point'))
    const axisMissingA = partAnchor(mate.ref_a) && !hasAxis(mate.ref_a, rA.anchor!)
    const axisMissingB = partAnchor(mate.ref_b) && !hasAxis(mate.ref_b, rB.anchor!)
    if (borrows && (axisMissingA || axisMissingB)) {
      mateResults[mate.id] = {
        solvedKey,
        stale: true,
        error: `a ${mate.kind} mate needs an axis: pick this point from a face or edge so it takes that axis`,
      }
      continue
    }

    // A bare number here is the pre-vector authoring form and expands against
    // A's anchor axis, which is why this cannot happen before the anchors are
    // resolved. mateOffsetVector is the only reader of the legacy shape.
    const offset = mateOffsetVector(mate.offset, rA.anchor!.axis)
    const ratio = typeof mate.ratio === 'number' ? mate.ratio : 1
    const radius = typeof mate.radius === 'number' ? mate.radius : 0
    // angle is authored in degrees in [0, 360) (the mate editor's +/-90 buttons
    // and free-angle box); the Rust side measures roll in radians, the units
    // atan2 returns. No wrap is needed on the way out even though the measured
    // roll lands in (-pi, pi]: abs_roll_residual (mate_residuals.rs) closes with
    // `wrap_to_pi(atan2(sin_r, cos_r) - target)`, so a target and that target
    // plus a full turn give the identical residual. offset is millimetres and
    // passes through unconverted -- do not "fix" this into a degrees-to-radians
    // conversion too.
    const angleDeg = typeof mate.angle === 'number' ? mate.angle : 0
    const angle = angleDeg * (Math.PI / 180)

    // Limits: signed degrees on a hinge (the same frame as `angle`), wire
    // millimetres on a slide. An absent key is an open end, so only an authored
    // number sets its flag; the wire carries 0 for the unused bound. Authored
    // rotating values must already be inside (-180, 180]: folding a lone
    // endpoint changes the constraint (a max of 181 allows every reachable
    // roll, a max of -179 pins a one-degree arc), so an out-of-range value is
    // refused like the loader and the drive refuse it. The v5 migration is the
    // only place that folds, and only a complete pre-v5 pair.
    const readsLimits = mateParams(mate.kind as MateKind).includes('limit_min')
    const limitMinAuthored = readsLimits && typeof mate.limit_min === 'number' ? mate.limit_min : undefined
    const limitMaxAuthored = readsLimits && typeof mate.limit_max === 'number' ? mate.limit_max : undefined
    const angleLimit = mate.kind === 'rotating'
    const signedDegrees = (deg: number | undefined) => !angleLimit || deg === undefined ||
      (deg > -180 && deg <= 180)
    const limitMin = limitMinAuthored === undefined
      ? 0
      : (angleLimit ? limitMinAuthored * (Math.PI / 180) : limitMinAuthored)
    const limitMax = limitMaxAuthored === undefined
      ? 0
      : (angleLimit ? limitMaxAuthored * (Math.PI / 180) : limitMaxAuthored)
    if (!signedDegrees(limitMinAuthored) || !signedDegrees(limitMaxAuthored)) {
      mateResults[mate.id] = {
        solvedKey,
        stale: true,
        error: 'a rotating joint bound must be inside (-180, 180] degrees',
      }
      continue
    }
    if (limitMinAuthored !== undefined && limitMaxAuthored !== undefined && limitMin > limitMax) {
      const hint = angleLimit ? ' (a rotating range must fit inside (-180, 180] degrees)' : ''
      mateResults[mate.id] = {
        solvedKey,
        stale: true,
        error: `limit_min must not exceed limit_max${hint}`,
      }
      continue
    }

    mateRecords.push({
      kindCode,
      bodyA: rA.partIndex,
      bodyB: rB.partIndex,
      anchorKindA,
      anchorKindB,
      pointA: rA.anchor!.point,
      axisA: rA.anchor!.axis,
      pointB: rB.anchor!.point,
      axisB: rB.anchor!.axis,
      flip: !!mate.flip,
      offset,
      ratio,
      radius,
      angle,
      limitMin,
      limitMax,
      limitMinSet: limitMinAuthored !== undefined,
      limitMaxSet: limitMaxAuthored !== undefined,
      angleSet: mate.kind === 'rotating' && typeof mate.angle === 'number',
      perpA: canonicalPerp(rA.anchor!.axis),
      perpB: canonicalPerp(rB.anchor!.axis),
      weight: 1,
    })
    mateRecordIds.push(mate.id)
    mateResults[mate.id] = { solvedKey, stale: false }
  }

  // ─── Call the Rust mate solver ───

  const paramCount = partCount * BPB
  const paramsInitial = new Float64Array(paramCount)
  const fixedMaskLen = pinnedMaskBytes(partCount)
  const fixedMask = new Uint8Array(fixedMaskLen)

  const writePose = (params: Float64Array, part: number, t: Transform3D): void => {
    params.set([t.tx, t.ty, t.tz, t.qx, t.qy, t.qz, t.qw], part * BPB)
  }

  // Read part transforms + fixed mask from parts (not bundles), keyed by the
  // body index the part actually took. A failed part has no index and
  // contributes no solver state; its seed is echoed below.
  for (const part of parts) {
    const pi = handleToIndex.get(part.handle)
    if (pi === undefined) continue
    writePose(paramsInitial, pi, part.transform)
    // An instance carrying the `fixed` flag (PartInstance.fixed, not a fixed
    // mate) is the assembly's static reference frame: pin it out of the moving
    // DOF so mates pull the other parts onto it rather than dragging it off its
    // placed pose.
    if (part.fixed) fixedMask[Math.floor(pi / 8)] |= (1 << (pi % 8))
  }

  // The assembly frame sits at identity and is pinned: its quaternion
  // is the identity (qw = 1; the rest stay zero from Float64Array init) and its
  // fixed-mask bit is set so the solver excludes it from the moving DOF.
  if (usesAssemblyFrame) {
    paramsInitial[assemblyPartIndex * BPB + 6] = 1
    fixedMask[Math.floor(assemblyPartIndex / 8)] |= (1 << (assemblyPartIndex % 8))
  }

  const transforms: Record<string, Transform3D> = {}
  // The handles whose pose the solve moved relative to the seed the DOCUMENT
  // holds. Empty in every branch that echoes the placed transform, because a
  // solve that did not run moved nothing.
  const movedParts: string[] = []
  // Seeds only: the solver starts from the closed-form placement, the document
  // keeps its authored poses. A part is echoed from `part.transform` whenever
  // the solve does not run, so nothing downstream reads the seeded copy.
  const seeded = seedAssembly(paramsInitial, fixedMask, mateRecords)
  const solveFrom = (
    solve: MateSolveBytes, seeds: Float64Array, mask: Uint8Array, records: readonly MateWireRecord[], start?: Float64Array,
  ): DecodedMateOutput =>
    decodeMateOutput(solve(encodeMateInput(partCount, seeds, mask, records), start), paramCount)
  const solveMates = (solve: MateSolveBytes): DecodedMateOutput => {
    if (drag === undefined || dragPart === undefined) return solveFrom(solve, seeded, fixedMask, mateRecords)
    const solveStarted: SolveFrom = (...problem) => solveFrom(solve, ...problem)
    const current = Float64Array.from(seeded)
    for (const [handle, pose] of Object.entries(drag.current)) {
      const part = handleToIndex.get(handle)
      if (part !== undefined) writePose(current, part, pose)
    }
    const request = { part: dragPart, frame: assemblyPartIndex, current }
    return drag.kind === 'grab'
      ? solveGrabDrag(seeded, fixedMask, mateRecords, { ...drag, ...request }, solveStarted)
      : solvePoseDrag(seeded, fixedMask, mateRecords, { ...drag, ...request }, solveStarted)
  }
  let status: AssemblySolveStatus

  if (solveMateFn && (mateRecords.length > 0 || dragPart !== undefined)) {
    try {
      const decoded = solveMates(solveMateFn)

      // Fold the solver's per-mate residual norms onto the mate marks, one per
      // encoded record. A non-finite value is the solver's sentinel for a mate
      // it dropped (a body that left the assembly), so it leaves `residual`
      // unset rather than marking the mate as failed. The limit flags ride the
      // same slots in the same order, so they fold in the same pass.
      for (let i = 0; i < mateRecordIds.length && i < decoded.mateResiduals.length; i++) {
        const residual = decoded.mateResiduals[i]
        const id = mateRecordIds[i]
        const limit = mateLimit(decoded.limitFlags[i] ?? 0)
        mateResults[id] = {
          ...mateResults[id],
          ...(Number.isFinite(residual) && { residual }),
          ...(limit !== undefined && { limit }),
        }
      }

      // The boundary: q is unit by construction (mate_solver composes every
      // pose as exp(w) * q_ref over a normalised reference, so there is no
      // unit-norm residual left to trade a point gap against), which means
      // what this loop reads is already the pose the solver minimised over.
      // makeTransform normalizes anyway, once, because it is one sqrt and
      // every downstream consumer (anchors posed by their readers, transformed meshes,
      // transformed edge curves) then inherits a unit quaternion and never
      // has to think about it again.
      for (const part of parts) {
        const partIndex = handleToIndex.get(part.handle)
        // A failed bundle never entered the solver: keep its placement.
        if (partIndex === undefined) {
          transforms[part.handle] = { ...part.transform }
          continue
        }
        // A `fixed` part is echoed from its SEED, bit-exact, never from the
        // solver's output. That used to be a defence against a soft pin row
        // (grounded bodies are out of the free parameters entirely now, so the
        // solver cannot move them even internally); it stays because it is the
        // contract: bakeSolvedTransforms would write any solver-side error
        // back into the seed and ratchet it solve after solve. Fixed means
        // fixed: position AND orientation.
        if (part.fixed) {
          transforms[part.handle] = { ...part.transform }
          continue
        }
        transforms[part.handle] = makeTransform(
          [
            decoded.paramsSolved[partIndex * BPB + 0],
            decoded.paramsSolved[partIndex * BPB + 1],
            decoded.paramsSolved[partIndex * BPB + 2],
          ],
          [
            decoded.paramsSolved[partIndex * BPB + 3],
            decoded.paramsSolved[partIndex * BPB + 4],
            decoded.paramsSolved[partIndex * BPB + 5],
            decoded.paramsSolved[partIndex * BPB + 6],
          ],
        )
      }
      // Which parts the bake should write. The solver reports moved relative
      // to the seed IT was handed, which is `seeded`: `seedAssembly` may have
      // replaced an authored seed that did not satisfy its placing mate. That
      // replacement is itself a real move of the document, so a body whose
      // seeded bytes differ from the authored ones counts too. Comparing
      // bytes, not an envelope: the two arrays share one origin.
      for (const part of parts) {
        const partIndex = handleToIndex.get(part.handle)
        if (partIndex === undefined || part.fixed) continue
        const seedOffset = partIndex * BPB
        let replaced = false
        for (let k = 0; k < BPB; k++) {
          if (seeded[seedOffset + k] !== paramsInitial[seedOffset + k]) {
            replaced = true
            break
          }
        }
        if (decoded.moved[partIndex] !== 0 || replaced) movedParts.push(part.handle)
      }
      // A `fixed` part is grounded in the solver, so it reads 0 off the wire
      // like any held part; only the not-measured byte is left out.
      const freeDof: Record<string, number> = {}
      for (const part of parts) {
        const partIndex = handleToIndex.get(part.handle)
        if (partIndex === undefined) continue
        const free = decoded.freeDof[partIndex]
        if (free !== undefined && free !== FREE_DOF_UNKNOWN) freeDof[part.handle] = free
      }
      status = {
        verdict: mateVerdict(decoded.overallStatus),
        residualNorm: decoded.residualNorm,
        rank: decoded.rank,
        dof: decoded.dof,
        iters: decoded.iters,
        mates: mateResults,
        parts: partResults,
        freeDof,
      }
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e)
      // Fall back to seed transforms so the scene still draws, but say so. A
      // WASM trap here is a solver bug, not a modelling one, and the guard used
      // to be `if (!mateResults[mate.id])` -- which never fired, because every
      // solvable mate was already recorded above. The failure was invisible.
      for (const part of parts) {
        transforms[part.handle] = { ...part.transform }
      }
      for (const mate of mates) {
        mateResults[mate.id] = {
          ...mateResults[mate.id],
          solvedKey: mateSolveKey(mate),
          stale: true,
          error: errMsg,
        }
      }
      status = {
        verdict: 'failed', residualNorm: 0, rank: 0, dof: 0, iters: 0,
        error: errMsg, mates: mateResults, parts: partResults,
      }
    }
  } else if (!solveMateFn && mateRecords.length > 0) {
    // No solver, but mates exist: warn so the user knows why mates do nothing.
    // The scene still draws at the placed seeds.
    for (const part of parts) {
      transforms[part.handle] = { ...part.transform }
    }
    status = {
      verdict: 'unavailable', residualNorm: 0, rank: 0, dof: 0, iters: 0,
      error: 'Mate solver not available.', mates: mateResults, parts: partResults,
    }
  } else {
    // No solver or no mates: echo the placed transforms
    for (const part of parts) {
      transforms[part.handle] = { ...part.transform }
    }
    // No mate rows means no Jacobian to read, and none is needed: a part no
    // mate holds keeps all six directions unless it is fixed. This is exactly
    // what the solver would report for it.
    const freeDof: Record<string, number> = {}
    for (const part of parts) {
      if (handleToIndex.has(part.handle)) freeDof[part.handle] = part.fixed ? 0 : 6
    }
    status = {
      verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
      mates: mateResults, parts: partResults, freeDof,
    }
  }

  // One place attaches the measured phases, so every verdict branch (solved,
  // failed, unavailable, trivial) carries the same table. The mate phase runs
  // through the branch's readback, so this is the end of its measurement.
  status.timings = {
    parts: partTimings,
    cached: cachedParts,
    mates: performance.now() - matePhaseStart,
  }

  // ─── Apply transforms to body meshes ───

  const transformedParts: Record<string, MeshPayload[]> = {}
  const localAnchors: Record<string, Record<string, AnchorPose>> = {}
  // The authoring-only mirror of `localAnchors`: the same part/anchor keys, but
  // carrying the raw descriptor (geom_hash, created_by, kind and the LOCAL
  // point) a picked MateRef stamps so a later, cache-free resolve can re-find
  // the element. Not on AnchorPose on purpose: the render path must stay blind
  // to the match inputs.
  const anchorDescriptors: Record<string, Record<string, MateAnchorDescriptor>> = {}
  for (const part of parts) {
    const t = transforms[part.handle]
    // The anchors stay in the part frame: the editor draws a part where its
    // drawn pose puts it, which a settling snap or a live drag moves ahead of
    // this solve, so a pose baked here would be stale there.
    const bundleAnchors = partBundles.get(part.handle)?.anchors ?? {}
    const local: Record<string, AnchorPose> = {}
    const descriptors: Record<string, MateAnchorDescriptor> = {}
    for (const [id, a] of Object.entries(bundleAnchors)) {
      local[id] = localAnchorPose(a)
      descriptors[id] = {
        geom_hash: a.geom_hash,
        kind: a.kind,
        created_by: a.created_by,
        // The LOCAL point, not the posed one: the next bundle's anchors are
        // local too, and that is what tier 2 measures the nearest against.
        point: a.point,
      }
    }
    localAnchors[part.handle] = local
    anchorDescriptors[part.handle] = descriptors

    const meshes = partMeshes.get(part.handle)
    if (!meshes) {
      transformedParts[part.handle] = []
      continue
    }
    const transformed: MeshPayload[] = meshes.map((m) => ({
      ...(m.partId !== undefined && m.partId !== '' && { partId: m.partId }),
      vertices: applyTransform(m.mesh.vertices, t),
      indices: m.mesh.indices,
      faceIdsPerTriangle: m.mesh.faceIdsPerTriangle,
      // `?? []`: a bundle cached before edges existed still solves, it just
      // renders without them. Same fail-safe posture as the sampler's chord.
      edges: (m.edges ?? []).map(e => transformEdgeCurve(e, t)),
      edgeVertices: m.edgeVertices,
      faces: (m.faces ?? []).map(f => transformFaceFact(f, t)),
      hiddenEdges: m.hiddenEdges,
      hiddenVertices: m.hiddenVertices,
      leafPath: m.leafPath,
      leafBody: m.leafBody,
      ...(m.look !== undefined && { look: m.look }),
      ...(m.sheet !== undefined && { sheet: m.sheet }),
      // Posed with the mesh; the run's length and pitch are unchanged by a
      // rigid transform.
      ...(m.threads !== undefined && {
        threads: m.threads.map(th => ({
          ...th, center: transformPoint(th.center, t), axis: rotateVec(th.axis, t),
        })),
      }),
      entityAnchors: m.entityAnchors,
    }))
    transformedParts[part.handle] = transformed
    // The array stays aligned with the handle's body order: a part's second
    // body may be the sheet, and the display layer indexes it by that body.
    if (meshes.some((m) => m.sheet !== undefined)) {
      partSheets[part.handle] = meshes.map((m) => m.sheet)
    }
  }

  // The flat leaves behind each top-level handle, at the same world pose the
  // meshes were just baked at. Export and the headless reply name the real part
  // documents here instead of guessing what a rigid composite contains.
  const leaves: Record<string, AssemblyLeaf[]> = {}
  for (const part of parts) {
    const t = transforms[part.handle] ?? part.transform
    const hidden = part.visible === false
    leaves[part.handle] = (partLeaves.get(part.handle) ?? []).map(leaf => ({
      ...leaf,
      transform: composeTransforms(t, leaf.transform),
      visible: leaf.visible && !hidden,
    }))
  }

  return {
    transforms, movedParts, bodies: transformedParts, localAnchors,
    anchorDescriptors, leaves, status,
    ...(Object.keys(partSheets).length > 0 && { sheets: partSheets }),
  }
}
