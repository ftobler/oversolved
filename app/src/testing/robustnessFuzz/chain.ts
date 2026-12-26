// The real-kernel chain runner for robustness-fuzz. It replays a generated
// recipe step by step through the same leaf solvers the builder dispatches to
// (features/boolean.ts, filletChamfer.ts, hole.ts, pattern.ts, transformMirror.ts)
// against a real OccModule, and after every built step asserts the feature
// contract: the step built or refused with a message (a throw is classified the
// way builder.ts classifies it, never allowed to abort the run), the handle
// table holds exactly one live handle per body, every body is one valid solid
// with a finite positive volume, and a cut never adds volume while a join never
// removes it.
//
// A violation is reported, never thrown, so the minimiser can replay partial
// recipes and a refused step stops the chain instead of being an invariant
// failure: the store may be half-modified after a throw, and the builder's
// checkpoint restore is what production replays from there.

import { DisposeScope, withTransientScope } from '@/kernel/occ/disposeScope'
import { CountingScope } from '@/kernel/occ/countingScope'
import { HandleTable, type OccHandle } from '@/kernel/occ/handleTable'
import type { OccModule, OccShape } from '@/kernel/occ/occTypes'
import { makeBoxAt, makeCylinder, edgeToGeom, shapeBndBox, readSolidVertices, type Vec3 } from '@/kernel/occ/primitives'
import { volumeOf, countSolids, countSubShapes, exploreSolids } from '@/kernel/occ/booleans'
import { transformCopy, makeTranslationTrsf, makeScaleTrsf } from '@/kernel/occ/transforms'
import { extrudeProfileWithLineage, revolveProfileWithLineage, sketchLoopsToFace, revolveFace } from '@/kernel/occ/prismLineage'
import { solidToEdges, readShapeFaceMetadata, partFrame } from '@/kernel/occ/tessellation'
import { registerSplitParts } from '@/kernel/features/partSplit'
import { solveBoolean } from '@/kernel/features/boolean'
import { solveExtrude } from '@/kernel/features/extrude'
import { solveFillet, solveChamfer, resolveFilletEdges } from '@/kernel/features/filletChamfer'
import { solveHole } from '@/kernel/features/hole'
import { solveLinearPattern } from '@/kernel/features/linearPattern'
import { solveCircularPattern } from '@/kernel/features/circularPattern'
import { solveCurvePattern } from '@/kernel/features/curvePattern'
import { solveInstancePattern } from '@/kernel/features/instancePattern'
import { solveMirror } from '@/kernel/features/transformMirror'
import { solveShell } from '@/kernel/features/shell'
import { solveMoveFace } from '@/kernel/features/moveFace'
import { solveHelix } from '@/kernel/features/helix'
import { solveSplit } from '@/kernel/features/splitByPlane'
import { solveSheetMetalStart } from '@/kernel/features/sheetMetalStart'
import { solveSheetEdgeFlange } from '@/kernel/features/sheetEdgeFlange'
import { solveLeafWithSheets } from '@/kernel/sheet/sheetTransaction'
import { extractOccErrorMessage } from '@/kernel/errors'
import { noProgress } from '@/kernel/occ/defaultArgs'
import { threadEntry } from '@/kernel/threadTable'
import { constructionUuidToken, makeAncestryQuery, type Repository } from '@/kernel/query'
import type { PartSolid } from '@/kernel/types3d'
import type { LoopEdge } from '@/kernel/profileLoops'
import type { PlaneLike } from '@/kernel/features/shared/planes'
import { FUZZ_GRID_MM, PRIMARY_PART, EDGE_PICK_WINDOW, perturbStart, type Recipe, type RecipeStep, type AxisName } from './recipe'

type Dict = Record<string, unknown>

const PLANE_XY: PlaneLike = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] }
const PLANE_XZ: PlaneLike = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 0, 1], normal: [0, 1, 0] }

/** Where a split step leaves the other half it minted, for a following
 *  merge-target array: the runner reads the actual sibling id instead of
 *  assuming `<target>_1`, which an earlier disjoint resplit may already own. */
const SPLIT_SIBLING_KEY = '_fuzz_split_sibling'

// The table entry a drawn designation names, as the document stores it. A
// designation the table lost is a generator bug, so it throws rather than
// silently dropping the thread.
function threadSpec(designation: string): { designation: string; nominal: number; pitch: number } {
  const entry = threadEntry(designation)
  if (entry === null) throw new Error(`fuzz: '${designation}' is not in the thread table`)
  return { designation: entry.designation, nominal: entry.nominal, pitch: entry.pitch }
}

function axisVec(axis: AxisName): Vec3 {
  return axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

function norm(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2])
  if (len < 1e-12) throw new Error('degenerate direction vector')
  return [a[0] / len, a[1] / len, a[2] / len]
}

/** A unit vector perpendicular to `n`, deterministic for a given normal. */
function perpendicular(n: Vec3): Vec3 {
  const seed: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  return norm(cross(n, seed))
}

// ─── a repo for the queries the recipe authors itself ───

/**
 * The runner's Repository stand-in: the leaf solvers resolve their picks
 * through `query()` and read seeded payloads through `elements`, exactly as the
 * real Repository serves them. The recipe registers only synthetic pick
 * queries (its own direction, axis and plane picks) here; body and edge picks
 * resolve against the actual solved geometry, never through this map.
 */
class ChainRepo {
  readonly elements = new Map<string, unknown>()
  private readonly resolvers = new Map<string, () => unknown>()

  register(elementId: string, obj: unknown): void {
    this.elements.set(elementId, obj)
  }

  registerQuery(query: string, resolve: () => unknown): void {
    this.resolvers.set(query, resolve)
  }

  query(query: string): unknown {
    return this.resolvers.get(query)?.() ?? null
  }

  queryPlane(query: string): unknown {
    return this.query(query)
  }

  // Body picks are drawn off the live body, so none names a renamed cap.
  liveCapQuery(query: string): string {
    return query
  }

  setFeatureOrder(): void {}
  gc(): void {}
}

// ─── profiles and primitives the recipe names ───
//
// Every extrude and revolve profile loop carries a sketch entity id, exactly
// like a production profile loop: the lineage walk (entityForEdges) matches
// edges back to their entities by id, and a body whose profile edges carry
// none mints no construction UUIDs, which makes every later edge pick
// unresolvable. The ids are stable strings, not drawn, so the naming the fuzz
// exercises is a pure function of the seed like the rest of the recipe. The
// sphere build below is the exception: it never goes through a lineage
// producer and is only ever a boolean tool, never a pick target.

/** A rounded rectangle boundary (four lines closed by four corner arcs). */
function roundedRectLoop(dx: number, dy: number, r: number): LoopEdge[] {
  return [
    { id: 'e1', kind: 'line', start: [r, 0], end: [dx - r, 0] },
    { id: 'e2', kind: 'arc', center: [dx - r, r], radius: r, angle_start_deg: 270, angle_end_deg: 360, ccw: true, start: [dx - r, 0], end: [dx, r] },
    { id: 'e3', kind: 'line', start: [dx, r], end: [dx, dy - r] },
    { id: 'e4', kind: 'arc', center: [dx - r, dy - r], radius: r, angle_start_deg: 0, angle_end_deg: 90, ccw: true, start: [dx, dy - r], end: [dx - r, dy] },
    { id: 'e5', kind: 'line', start: [dx - r, dy], end: [r, dy] },
    { id: 'e6', kind: 'arc', center: [r, dy - r], radius: r, angle_start_deg: 90, angle_end_deg: 180, ccw: true, start: [r, dy], end: [0, dy - r] },
    { id: 'e7', kind: 'line', start: [0, dy - r], end: [0, r] },
    { id: 'e8', kind: 'arc', center: [r, r], radius: r, angle_start_deg: 180, angle_end_deg: 270, ccw: true, start: [0, r], end: [r, 0] },
  ]
}

/** A full circle boundary as one self-closed edge, with its sketch entity id. */
function circleLoop(cx: number, cy: number, radius: number, id: string): LoopEdge[] {
  return [{
    id, kind: 'arc', center: [cx, cy], radius,
    angle_start_deg: 0, angle_end_deg: 360, ccw: true,
    start: [cx + radius, cy], end: [cx + radius, cy],
  }]
}

/** A rectangular ring's cross-section in the sketch's uv space. */
function rectLoop(u0: number, u1: number, v0: number, v1: number): LoopEdge[] {
  return [
    { id: 'e1', kind: 'line', start: [u0, v0], end: [u1, v0] },
    { id: 'e2', kind: 'line', start: [u1, v0], end: [u1, v1] },
    { id: 'e3', kind: 'line', start: [u1, v1], end: [u0, v1] },
    { id: 'e4', kind: 'line', start: [u0, v1], end: [u0, v0] },
  ]
}

/**
 * A sphere of radius `radius` centred at `center`, as a full revolve of a
 * semicircular profile about its own diameter. OCC.js exposes no
 * BRepPrimAPI_MakeSphere binding in this build, so this is the primitive.
 * Start/size axis conventions: the profile lies in XZ and revolves about +z.
 * The returned shape is UNTRACKED: the caller owns it.
 */
export function makeSphereAt(oc: OccModule, scope: DisposeScope, center: Vec3, radius: number): OccShape {
  const loop: LoopEdge[] = [
    { kind: 'arc', center: [0, 0], radius, angle_start_deg: 90, angle_end_deg: 270, ccw: true, start: [0, radius], end: [0, -radius] },
    { kind: 'line', start: [0, -radius], end: [0, radius] },
  ]
  const face = scope.track(sketchLoopsToFace(oc, scope, [loop], PLANE_XZ))
  const raw = scope.track(revolveFace(oc, scope, face, [0, 0, 0], [0, 0, 1], 360))
  return transformCopy(oc, scope, raw, makeTranslationTrsf(oc, scope, center[0], center[1], center[2]))
}

// ─── run outcome shapes ───

export interface ChainViolation {
  // The step index the violation was observed at.
  step: number
  message: string
}

export interface StepReport {
  step: number
  kind: RecipeStep['kind']
  status: 'built' | 'refused' | 'skipped'
  // The classified refusal or skip message when status is not 'built'.
  error?: string
  // The CountingScope's per-step disposal traffic; a built step that tracked
  // nothing is a regression of the tracking convention, which the suite
  // asserts (see loweringDisposalReal for the same idiom).
  trackCount: number
  releaseCount: number
  peakLive: number
  // How many bodies the step reports as its result, when it reports any. A
  // split can report several for a one-sided keep (a disconnected kept side),
  // which the split invariants and their pinned cases assert on.
  bodies?: number
}

export interface RefusalRecord {
  step: number
  message: string
}

/**
 * One resolved pick the chain made, recorded so the persistence check can
 * re-resolve the same query after an upstream dimension change. `query` is the
 * exact string the UI would store for the pick, `elementKind` the element's
 * geometry class at pick time (edge: line/circle/arc/ellipse/spline; face:
 * the surface type).
 */
export interface PickRecord {
  step: number
  kind: 'edge' | 'face'
  body: string
  query: string
  elementKind: string
}

export interface StalePick {
  step: number
  message: string
}

export interface ChainRun {
  violations: ChainViolation[]
  reports: StepReport[]
  refusals: RefusalRecord[]
  picks: PickRecord[]
  // Picks re-resolved under `overridePicks` that no longer resolve.
  stalePicks: StalePick[]
  // False when a refusal or a stale pick cut the chain short.
  completed: boolean
}

export interface ChainRunOptions {
  // Test seam: inject a violation the moment this step builds, so the minimiser
  // and its write-out can be pinned without waiting for a real kernel bug.
  faultAtId?: string
  // Persistent-naming replay: every pick step resolves THIS query instead of
  // drawing one from the body, so a rebuild under a changed upstream dimension
  // exercises the recorded reference exactly as production would.
  overridePicks?: ReadonlyMap<number, PickRecord>
  // Called with the step about to run. The watchdog child (chainTimeout.ts)
  // reports these over IPC so a SIGKILLed run names the step that hung instead
  // of just timing out.
  onStep?: (step: number, kind: RecipeStep['kind']) => void
}

// A recorded pick that no longer resolves (or resolves to another element
// class) on the current body. Distinct from a feature refusal: the step itself
// is fine, its stored reference is stale.
class StalePickError extends Error {}

// The step's drawn input is outside the kernel's contract (a zero-measure
// tangency), so the runner does not feed it to a fuse. The store is left
// unchanged and the chain continues; the skip is reported, never silent.
class SkipStepError extends Error {}

interface LiveChain {
  table: HandleTable
  partStore: Record<string, PartSolid>
  run: ChainRun
}

// ─── the runner ───

function shapedPartCount(partStore: Record<string, PartSolid>): number {
  return Object.values(partStore).filter((part) => part.shape !== null).length
}

function readVolumes(oc: OccModule, scope: DisposeScope, table: HandleTable, partStore: Record<string, PartSolid>): Map<string, number> {
  const out = new Map<string, number>()
  for (const [id, body] of Object.entries(partStore)) {
    if (body.shape === null) continue
    out.set(id, volumeOf(oc, scope, table.get<OccShape>(body.shape)))
  }
  return out
}

function partMetaOpts(part: PartSolid): Dict {
  return {
    createdBy: part.created_by,
    partId: part.id,
    faceAncestry: part.face_ancestry ?? null,
    faceUuids: part.face_uuids ?? null,
    edgeAncestry: part.edge_ancestry ?? null,
    // Without the edge UUIDs the display queries come back tie-tagged and
    // uuid-less, and the leaf resolver (built from the production query stream
    // that always carries them) cannot match any of them; solveLocally and the
    // shared harness pass the same pair.
    edgeUuids: part.edge_uuids ?? null,
    faceNames: part,
    profileQueries: part.profile_queries,
    modifiedBy: part.modified_by,
  }
}

/** The store's invariant sweep after one built step, as the plan's checks. */
function checkStore(oc: OccModule, scope: DisposeScope, table: HandleTable, partStore: Record<string, PartSolid>, step: number, violations: ChainViolation[]): void {
  const push = (message: string): void => { violations.push({ step, message }) }
  for (const [id, body] of Object.entries(partStore)) {
    if (body.shape === null) {
      push(`body ${id} has no shape`)
      continue
    }
    const shape = table.get<OccShape>(body.shape)
    try {
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true, false, false))
      if (!analyzer.IsValid_2()) push(`body ${id} is not a valid solid (BRepCheck_Analyzer)`)
    } catch (e) {
      push(`BRepCheck_Analyzer threw for body ${id}: ${extractOccErrorMessage(oc, e)}`)
    }
    try {
      const solids = countSolids(oc, scope, shape)
      if (solids !== 1) push(`body ${id} holds ${solids} solids; one Body must be one solid`)
    } catch (e) {
      push(`solid count threw for body ${id}: ${extractOccErrorMessage(oc, e)}`)
    }
    try {
      const volume = volumeOf(oc, scope, shape)
      if (!Number.isFinite(volume)) push(`body ${id} has a non-finite volume`)
      else if (volume <= 0) push(`body ${id} has volume ${volume}`)
    } catch (e) {
      push(`volume read threw for body ${id}: ${extractOccErrorMessage(oc, e)}`)
    }
  }

  const shaped = shapedPartCount(partStore)
  if (shaped === 0) push('the step consumed every body in the store')
  const live = table.liveCount()
  if (live !== shaped) push(`handle table holds ${live} handles for ${shaped} bodies`)
  for (const info of table.liveHandles()) {
    if (info.refcount !== 1) push(`handle ${info.handle} has refcount ${info.refcount}; a shape carried more than one claim`)
  }
}

/**
 * The plan's monotonicity checks: a join never removes material from the body
 * it edits, a cut never adds any. Measured on the volumes of the bodies the
 * operation reports as its result, against the target's volume before the
 * step. Not a store total: the tool body is a separate store entry that
 * overlaps the target, so summing the store counts their intersection twice,
 * and a resplit can re-seat the target's id on a different sibling, so a
 * per-id reading is wrong for splits too.
 */
function checkMonotonic(step: RecipeStep, targetBefore: number | undefined, editedVolumes: number[], stepIndex: number, violations: ChainViolation[]): void {
  const joinLike =
    (step.kind === 'boolean' && step.operation === 'union')
    || step.kind === 'linear-array'
    || step.kind === 'circular-array'
    || step.kind === 'curve-array'
    || step.kind === 'instance-array'
    || (step.kind === 'mirror' && step.keepOriginal && step.merge)
  // Shell is drawn inward only, so like a cut it never adds material.
  const cutLike = (step.kind === 'boolean' && step.operation === 'subtract') || step.kind === 'hole' || step.kind === 'shell'
    || step.kind === 'feature-mirror'
  if (!joinLike && !cutLike) return
  if (targetBefore === undefined) {
    violations.push({ step: stepIndex, message: `the ${step.kind} step ran with no target volume to compare against` })
    return
  }
  const after = editedVolumes.reduce((sum, volume) => sum + volume, 0)
  const tol = 1e-6 * Math.max(1, Math.abs(targetBefore))
  if (joinLike && after < targetBefore - tol) {
    violations.push({ step: stepIndex, message: `join removed volume from its target: ${targetBefore} -> ${after}` })
  }
  if (cutLike && after > targetBefore + tol) {
    violations.push({ step: stepIndex, message: `cut added volume to its target: ${targetBefore} -> ${after}` })
  }
}

// A split may legitimately refuse: the plane can miss the body or leave a side
// empty once an earlier step moved the material. A half cut whose boolean fails
// the soundness gate is the same class of authoring refusal: the kernel completed
// it and the result cannot be shipped, so the step builds no body. Any other
// message is a finding. The text is the one `features/splitByPlane.ts` throws
// (and the soundness sentence `occ/booleans.ts` throws through its halves), so a
// rewording there must land here too. The old 'unsound result' wording survives
// only on `BooleanSoundnessError.detail`, which a caller can still surface.
export function isExpectedSplitRefusal(message: string): boolean {
  return /does not cross|nothing of part|unsound result|the result is not a valid solid/.test(message)
}

/**
 * The split's invariants. A one-sided split keeps strictly less material than
 * the body had and still some; its kept side can disconnect into several bodies
 * (the two arms of a U split above its base), so every reported body must sit on
 * the kept side rather than exactly one existing. Keep both adds up to exactly
 * the body it cut (1e-6 rel) and leaves at least two bodies. A keep-both half is
 * classified by where its material sits relative to the plane, never by its id:
 * the geometric sibling order can put a second above-half arm on a `_1` id too,
 * and reading that as the below half would fail a correct split. No UUID may be
 * claimed by two live faces -- the rule the merged transfer exists for.
 */
function checkSplit(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  targetBefore: number | undefined,
  outcome: StepOutcome,
  step: Extract<RecipeStep, { kind: 'split' }>,
  stepIndex: number,
  violations: ChainViolation[],
): void {
  const push = (message: string): void => { violations.push({ step: stepIndex, message }) }
  if (targetBefore === undefined || outcome.splitPlane === undefined) {
    push('the split step ran with no target volume to compare against')
    return
  }
  const ids = outcome.editedIds ?? []
  const volumes = ids.map((id) => {
    const part = partStore[id]
    return part === undefined || part.shape === null ? 0 : volumeOf(oc, scope, table.get<OccShape>(part.shape as OccHandle))
  })
  const sum = volumes.reduce((total, volume) => total + volume, 0)
  const tol = 1e-6 * Math.max(1, Math.abs(targetBefore))
  if (step.keep === 'both') {
    if (ids.length < 2) push(`split keep both produced ${ids.length} body(ies)`)
    if (Math.abs(sum - targetBefore) > tol) push(`split keep both halves add up to ${sum}, the body was ${targetBefore}`)
  } else {
    // A kept side that disconnected reports every piece, so the count floor is
    // one, not exactly one.
    if (ids.length < 1) push(`split keep ${step.keep} produced no body`)
    if (!(sum > 0)) push(`split keep ${step.keep} kept volume ${sum}`)
    else if (sum >= targetBefore - 1e-9 * Math.max(1, Math.abs(targetBefore))) {
      push(`split keep ${step.keep} kept the whole body (${sum} of ${targetBefore})`)
    }
  }
  const { axis, offset, span } = outcome.splitPlane
  const index = axis === 'x' ? 0 : axis === 'y' ? 1 : 2
  const sideTol = 1e-6 * span
  for (const id of ids) {
    const part = partStore[id]
    if (part === undefined || part.shape === null) continue
    // Vertices, not the shape's bbox: a cut can leave a face with a large
    // tolerance, and BRepBndLib.Add inflates the box by it (seed 14 grew by
    // 2.56 mm). The cut is planar, so the kept side's extreme along its normal
    // is on the cap's vertices. A vertex-less solid falls back to the bbox.
    const solid = exploreSolids(oc, scope, table.get<OccShape>(part.shape as OccHandle))[0]
    const verts = readSolidVertices(oc, scope, solid)
    const box = shapeBndBox(oc, scope, solid)
    const lo = verts.length > 0 ? Math.min(...verts.map((v) => v[index])) : box.min[index]
    const hi = verts.length > 0 ? Math.max(...verts.map((v) => v[index])) : box.max[index]
    // The plane cut the body in two, so each result body lies wholly on one
    // side: its extreme nearest the plane must not cross it. That is also the
    // only side label that stays right when a half disconnects.
    const atOrAbove = lo >= offset - sideTol
    const atOrBelow = hi <= offset + sideTol
    const side = atOrAbove && !atOrBelow ? 'above' : atOrBelow && !atOrAbove ? 'below' : null
    if (side === null) {
      push(`split body ${id} spans the plane (extreme ${lo}..${hi}, plane at ${offset})`)
      continue
    }
    if (step.keep !== 'both' && side !== step.keep) {
      push(
        `split keep ${step.keep} left body ${id} on the ${side} side of the plane ` +
        `(plane at ${offset}, extreme ${lo}..${hi})`,
      )
    }
  }
  const seen = new Set<string>()
  for (const [id, body] of Object.entries(partStore)) {
    for (const uuid of body.face_uuids ?? []) {
      if (uuid === null) continue
      if (seen.has(uuid)) push(`UUID ${uuid} is claimed by two live faces (again on ${id})`)
      else seen.add(uuid)
    }
  }
}

function requirePart(partStore: Record<string, PartSolid>, id: string): PartSolid {
  const part = partStore[id]
  if (part === undefined || part.shape === null) throw new Error(`body '${id}' is not in the store`)
  return part
}

/** Register the recipe's start body, with the construction names its producer minted. */
function applyStart(oc: OccModule, scope: DisposeScope, table: HandleTable, partStore: Record<string, PartSolid>, step: Extract<RecipeStep, { kind: 'start' }>): void {
  const template = { id: PRIMARY_PART, createdBy: step.id, sketchId: 'sk_seed', profileQueries: [] as string[] }
  if (step.shape === 'box') {
    const solid = scope.track(makeBoxAt(oc, scope, [0, 0, 0], step.size[0], step.size[1], step.size[2]))
    registerSplitParts(oc, scope, table, partStore, solid, template)
    return
  }
  if (step.shape === 'arc-profile') {
    const loops = [roundedRectLoop(step.size[0], step.size[1], step.arcRadius)]
    const lineage = extrudeProfileWithLineage(oc, scope, loops, PLANE_XY, [0, 0, 1], step.size[2], 'sk_seed', step.id)
    scope.track(lineage.solid)
    registerSplitParts(oc, scope, table, partStore, lineage.solid, { ...template, ...lineage })
    return
  }
  if (step.shape === 'ring') {
    // A nested-loop profile: the outer circle with the bore as its hole, the
    // washer the extruded-profile path is built around. The two entity ids ride
    // the loops so the lineage walk names the walls as a real sketch does.
    const [outerD, innerD, height] = step.size
    const loops = [circleLoop(0, 0, outerD / 2, 'o1'), circleLoop(0, 0, innerD / 2, 'i1')]
    const lineage = extrudeProfileWithLineage(oc, scope, loops, PLANE_XY, [0, 0, 1], height, 'sk_seed', step.id)
    scope.track(lineage.solid)
    registerSplitParts(oc, scope, table, partStore, lineage.solid, { ...template, ...lineage })
    return
  }
  const loops = [rectLoop(step.size[0], step.size[0] + step.size[1], 0, step.size[2])]
  const lineage = revolveProfileWithLineage(oc, scope, loops, PLANE_XZ, [0, 0, 0], [0, 0, 1], step.angleDeg, 'sk_seed', step.id)
  scope.track(lineage.solid)
  registerSplitParts(oc, scope, table, partStore, lineage.solid, { ...template, ...lineage })
}

function toolBboxSize(step: Extract<RecipeStep, { kind: 'boolean' }>): Vec3 {
  if (step.tool === 'box') return step.size
  if (step.tool === 'cylinder') return [step.size[0], step.size[0], step.size[2]]
  return [step.size[0], step.size[0], step.size[0]]
}

/**
 * The world corner the tool is built from: the tool's bbox anchored to the
 * target's bbox (`min`/`max`) or centred on it, then nudged by the drawn grid
 * offset. Anchoring to the bbox is what makes flush, coincident faces common;
 * the offset is what makes the tool cross an edge, a corner or a face.
 */
function toolCorner(step: Extract<RecipeStep, { kind: 'boolean' }>, center: Vec3, half: Vec3): Vec3 {
  const size = toolBboxSize(step)
  const anchor: Vec3 = step.anchor === 'center'
    ? [center[0] - size[0] / 2, center[1] - size[1] / 2, center[2] - size[2] / 2]
    : step.anchor === 'min'
      ? [center[0] - half[0], center[1] - half[1], center[2] - half[2]]
      : [center[0] + half[0] - size[0], center[1] + half[1] - size[1], center[2] + half[2] - size[2]]
  return add(anchor, scale(step.offset as Vec3, FUZZ_GRID_MM))
}

// How far the near-contact probe dilates the union tool, in mm. One micron:
// two grid-snapped placements are either exactly touching or at least a
// rounding error apart, and OCC's own intersection confusion band is orders
// below this.
const CONTACT_EPS_MM = 1e-3

type UnionContact = 'overlap' | 'face' | 'tangent' | 'disjoint' | 'unknown'

/**
 * Classify a union tool's contact with the target before feeding it to the
 * fuse. OCC's fuse WELDS solids that touch in a zero-measure set (an edge, a
 * vertex, or a contact inside the intersection's tolerance band) and can hand
 * back a non-manifold, BRepCheck-invalid solid while the kernel reports ok: the
 * leaf's connectivity walk only decides whether the pick joins the base
 * (features/boolean.ts), not whether the weld is sound, and a face-flush
 * contact is valid. So: a positive-volume overlap and a face-flush contact go
 * to the real fuse, where the leaf's own solid-count check decides whether the
 * fold counted (a face contact it cannot weld comes back as the skip-and-warn
 * shape asserted below); a contact that only appears once the tool is dilated by
 * a micron is 'tangent' and is skipped; a genuinely disjoint pick is 'disjoint'
 * and the leaf skips it with its own warning, leaving the tool body in the
 * store (applyStep asserts that shape). A probe that cannot run is 'unknown':
 * the fuse proceeds and surfaces its own outcome rather than the harness
 * hiding it.
 */
export function classifyUnionContact(oc: OccModule, scope: DisposeScope, target: OccShape, tool: OccShape): UnionContact {
  const E = oc.TopAbs_ShapeEnum
  const common = (a: OccShape, b: OccShape): OccShape | null => {
    const algo = scope.track(new oc.BRepAlgoAPI_Common_1())
    const args = scope.track(new oc.TopTools_ListOfShape_1())
    args.Append_1(a)
    const tools = scope.track(new oc.TopTools_ListOfShape_1())
    tools.Append_1(b)
    algo.SetArguments(args)
    algo.SetTools(tools)
    algo.SetToFillHistory(false)
    algo.Build(noProgress(oc))
    if (!algo.IsDone()) return null
    return scope.track(algo.Shape())
  }
  try {
    const overlap = common(target, tool)
    if (overlap === null) return 'unknown'
    if (countSolids(oc, scope, overlap) > 0) return 'overlap'
    if (countSubShapes(oc, scope, overlap, E.TopAbs_FACE) > 0) return 'face'
    // No overlap, no shared face: check whether the tool is within the epsilon
    // band of the target by probing a micron-dilated copy.
    const { center, half } = partFrame(oc, scope, tool)
    const minHalf = Math.min(...half.filter((h) => h > 1e-9))
    if (!Number.isFinite(minHalf) || minHalf <= 0) return 'unknown'
    const enlarged = scope.track(transformCopy(oc, scope, tool, makeScaleTrsf(oc, scope, center, 1 + CONTACT_EPS_MM / minHalf)))
    const near = common(target, enlarged)
    if (near === null) return 'unknown'
    return countSolids(oc, scope, near) > 0 ? 'tangent' : 'disjoint'
  } catch {
    return 'unknown'
  }
}

/** Build and register one boolean tool body from the recipe's placement. */
function applyTool(oc: OccModule, scope: DisposeScope, table: HandleTable, partStore: Record<string, PartSolid>, step: Extract<RecipeStep, { kind: 'boolean' }>): string {
  const target = requirePart(partStore, step.target)
  const targetShape = table.get<OccShape>(target.shape as OccHandle)
  const { center, half } = partFrame(oc, scope, targetShape)
  const corner = toolCorner(step, center, half)
  const size = toolBboxSize(step)
  let solid: OccShape
  if (step.tool === 'box') {
    solid = makeBoxAt(oc, scope, corner, size[0], size[1], size[2])
  } else if (step.tool === 'cylinder') {
    const r = step.size[0] / 2
    solid = makeCylinder(oc, scope, [corner[0] + r, corner[1] + r, corner[2]], [0, 0, 1], r, step.size[2])
  } else {
    const r = step.size[0] / 2
    solid = makeSphereAt(oc, scope, [corner[0] + r, corner[1] + r, corner[2] + r], r)
  }
  scope.track(solid)
  registerSplitParts(oc, scope, table, partStore, solid, { id: step.toolPart, createdBy: step.toolId, profileQueries: [] })
  return step.toolPart
}

/**
 * Resolve one edge pick off the body's display-sorted edge list.
 *
 * On an unnamed body (the synthetic box start carries no lineage) colliding
 * display queries get a positional tie tag (emitWithTiesTagged) that the
 * leaf's edge index does not mint, so a drawn pick can be one the leaf cannot
 * resolve; the step then refuses and the sweep's refusal cap keeps the class
 * visible without failing on it. Production's own unnamed bodies (imports)
 * meet the same seam through the pick repository, not this runner.
 */
function pickEdge(oc: OccModule, table: HandleTable, part: PartSolid, edgeIndex: number): { query: string; kind: string } {
  const result = solidToEdges(oc, table, part.shape as OccHandle, partMetaOpts(part))
  if (result.edges.length === 0) throw new Error(`body '${part.id}' has no edges to pick`)
  const window = Math.min(result.edges.length, EDGE_PICK_WINDOW)
  const at = edgeIndex % window
  const query = result.edge_queries[at]
  if (!query) throw new Error(`edge ${at} of body '${part.id}' has no query`)
  return { query, kind: result.edges[at].kind }
}

/**
 * Resolve a persisted edge pick against the live body, the same
 * resolveFilletEdges path the fillet leaf uses. Throws StalePickError when the
 * query matches nothing or now names another curve class.
 */
function resolveRecordedEdge(oc: OccModule, scope: DisposeScope, table: HandleTable, part: PartSolid, pick: PickRecord): { query: string; kind: string } {
  const edges = resolveFilletEdges(oc, scope, table, part, [pick.query], null)
  if (edges.length === 0) throw new StalePickError(`edge query ${pick.query} no longer resolves`)
  for (const edge of edges) {
    const kind = edgeToGeom(oc, scope, edge).ed.kind
    if (kind !== pick.elementKind) {
      throw new StalePickError(`edge query ${pick.query} resolved to a ${kind}, picked as ${pick.elementKind}`)
    }
  }
  return { query: pick.query, kind: pick.elementKind }
}

/**
 * Resolve a persisted face pick against the live body with the same tier the
 * production repository resolves first: the construction UUID alone. The rest
 * of the stored query (`@createdBy@body@cls_*`) is weaker-tier context the
 * repository only consults once the UUID is dead, so matching the full token
 * here would flag a reference red that production still resolves (the fuzz
 * found exactly that: a face kept its UUID across an upstream dimension change
 * but its classifier set lost a token). A live UUID that now names another
 * surface class is the type-change failure the check wants, and a dead UUID is
 * a red pick. Unnamed faces carry no UUID and have no persistent reference, so
 * the drawn pick stands in.
 */
function resolveRecordedFace(oc: OccModule, scope: DisposeScope, shape: OccShape, part: PartSolid, faceIndex: number, pick: PickRecord): AnyFace {
  const token = /@u\|([^@&|:]+)/.exec(pick.query)
  const faces = facesOf(oc, scope, shape, part)
  if (token === null) return pickFace(faces, faceIndex)
  const uuid = token[1]
  const at = faces.findIndex((face) => face.query.includes(`@u|${uuid}`))
  if (at < 0) {
    throw new StalePickError(
      `face query ${pick.query} no longer resolves among the body's ${faces.length} faces ` +
      `(${faces.filter((f) => f.surfaceType === 'flatface').length} planar)`,
    )
  }
  if (faces[at].surfaceType !== pick.elementKind) {
    throw new StalePickError(`face query ${pick.query} resolved to a ${faces[at].surfaceType}, picked as ${pick.elementKind}`)
  }
  return faces[at]
}

interface AnyFace {
  centroid: Vec3
  normal: Vec3
  query: string
  surfaceType: string
  // The analytic surface frame the mesh read from OCC, where the surface has
  // one. A hand-registered face payload needs it exactly as a builder payload
  // carries it: a curved face's axis and origin live only there.
  frame?: { origin: Vec3, axis: Vec3, radius?: number, semi_angle?: number, minor_radius?: number }
}

/** The body's faces in display order, the pool face picks are drawn from and resolved against. */
function facesOf(oc: OccModule, scope: DisposeScope, shape: OccShape, part: PartSolid): AnyFace[] {
  const meta = readShapeFaceMetadata(oc, scope, shape, partMetaOpts(part))
  return meta.face_data.map((datum, index) => ({
    centroid: datum.centroid as Vec3,
    normal: datum.normal as Vec3,
    query: meta.face_queries[index],
    surfaceType: datum.surface_type,
    frame: datum.surface_frame as AnyFace['frame'],
  }))
}

/** A drawn face pick lands on a planar face, where holes and mirror planes live. */
function pickFace(faces: AnyFace[], faceIndex: number): AnyFace {
  const planar = faces.filter((face) => face.surfaceType === 'flatface')
  if (planar.length === 0) throw new Error('the body has no planar face to pick')
  return planar[faceIndex % Math.min(planar.length, 4)]
}

// The bodies an operation reports as its result, for the monotonic check.
interface StepOutcome {
  editedIds?: string[]
  // A split's plane and the target's span along its normal, so the side
  // invariant knows where the cut was and how much tolerance the bbox read has.
  splitPlane?: { axis: AxisName; offset: number; span: number }
  // The part a merge-target array actually fused into, when the step names it
  // relative to a preceding split. The monotonic check compares that body's
  // volume, not the consumed source's.
  mergeTargetId?: string
  // A shape the harness expected the step to take and the kernel did not. The
  // runner turns it into a violation; applyStep has no report list of its own.
  violation?: string
}

// The record fields the transaction's copy restores. `shape` is a handle number
// and stays stable across a rollback; a new handle would be a leak, not a
// restore.
const FINGERPRINT_FIELDS = [
  'created_by', 'modified_by', 'shape', 'sketch_id', 'brep_diff', 'profile_queries',
  'split_from', 'face_uuids', 'edge_uuids', 'face_ancestry', 'edge_ancestry',
  'face_cap_ancestry', 'face_owner', 'edge_owner', 'imported', 'import_color',
  'precision', 'sheet',
] as const

/** Store fingerprint across a refusal, so the tail can prove the transaction
 *  put every record back (the sheet is plain data and part of the compare). */
function storeFingerprint(store: Record<string, PartSolid>): string {
  return JSON.stringify(Object.keys(store).sort().map((id) => {
    const part = store[id]
    return [id, ...FINGERPRINT_FIELDS.map((field) => part[field])]
  }))
}

/** The sheet tail: Convert, a through cut the recognizer must accept, then an
 *  add the policy must refuse. Each leaf runs through `solveLeafWithSheets`,
 *  the same gate production uses.
 *
 *  A rip after a `closed_loop` refusal is not a chain step: the generator's
 *  bodies are open extrusions, never a closed bend loop, so there is nothing to
 *  refuse. The tray and tube rip paths run in `ripCutReal` instead; a chain step
 *  belongs with the recipe kind that authors a bent body (a future edge flange
 *  or an imported box). */
function applySheetStep(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  repo: ChainRepo,
  step: Extract<RecipeStep, { kind: 'sheet-start' | 'sheet-flange' | 'sheet-cut' | 'sheet-add' }>,
  stepIndex: number,
  picks: PickRecord[],
): StepOutcome {
  const part = requirePart(partStore, step.target)
  const shape = table.get<OccShape>(part.shape as OccHandle)
  const tx = <R extends Dict>(feature: Dict, leaf: () => R): R => solveLeafWithSheets({
    oc, scope, table, store: partStore,
    featureId: String(feature.id),
    kind: String(feature.kind),
    params: (feature[String(feature.kind)] ?? feature) as Dict,
    featuresById: {},
  }, leaf)

  if (step.kind === 'sheet-flange') {
    const sheet = part.sheet
    const outline = (sheet?.roles.edge_roles ?? []).filter(
      (row) => row.edge !== null && (row.role === 'outline_a' || row.role === 'outline_b'),
    )
    const edge = outline.length === 0 ? undefined : outline[step.edge % outline.length]
    if (sheet === undefined || edge?.edge === null || edge?.edge === undefined) {
      throw new SkipStepError('no tracked sheet outline edge to flange; skipped')
    }
    const feature: Dict = {
      id: step.id, kind: 'sheet_edge_flange',
      sheet_edge_flange: {
        edges: [makeAncestryQuery([constructionUuidToken(edge.edge)], 'straightedge')],
        length: FUZZ_GRID_MM * 2,
        length_ref: 'outer',
        angle: 90,
        direction: 'up',
      },
    }
    const result = tx(feature, () => solveSheetEdgeFlange(
      oc, scope, table, feature, repo as unknown as Repository, partStore, {},
    ))
    return { editedIds: result.body_ids as string[] | undefined }
  }

  const face = pickFace(facesOf(oc, scope, shape, part), step.face)
  if (face.query) picks.push({ step: stepIndex, kind: 'face', body: step.target, query: face.query, elementKind: face.surfaceType })

  if (step.kind === 'sheet-start') {
    const feature: Dict = {
      id: step.id, kind: 'sheet_metal_start',
      // A flange needs a radius; the seed's default is what the form would
      // show when the user leaves Convert's radius empty. K is left out so the
      // chain exercises Convert's default K-factor.
      sheet_metal_start: {
        fixed_face: face.query, default_radius: FUZZ_GRID_MM,
      },
    }
    const result = tx(feature, () => solveSheetMetalStart(
      oc, scope, table, feature, repo as unknown as Repository, partStore, {},
    ))
    return { editedIds: (result.body_ids as string[] | undefined) ?? [step.target] }
  }

  const sketchId = `sk_${step.id}`
  const xAxis = perpendicular(face.normal)
  const yAxis = cross(face.normal, xAxis)
  repo.register('_pt_' + sketchId, { origin: face.centroid, x_axis: xAxis, y_axis: yAxis, normal: face.normal })
  repo.register('_topo_' + sketchId, { surfaces: [{ boundary: rectLoop(-0.5, 0.5, -0.5, 0.5) }] })
  const bbox = shapeBndBox(oc, scope, shape)
  const span = Math.max(bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1], bbox.max[2] - bbox.min[2])
  // A cut drills past the far side; an add grows a small boss off the face. The
  // add is refused by policy after the leaf fuses it, which the transaction
  // rolls back.
  const feature: Dict = {
    id: step.id, kind: 'extrude',
    extrude: {
      sketch: '@' + sketchId,
      distance: step.kind === 'sheet-cut' ? span * 2 + FUZZ_GRID_MM * 2 : FUZZ_GRID_MM,
      direction: step.kind === 'sheet-cut' ? 'reverse' : 'normal',
      operation: step.kind === 'sheet-cut' ? 'cut' : 'add',
    },
  }
  const result = tx(feature, () => solveExtrude(oc, scope, table, feature, repo as unknown as Repository, partStore))
  return { editedIds: result.body_ids }
}

/** One step against the live store. Throws on any feature refusal. */
function applyStep(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  repo: ChainRepo,
  step: RecipeStep,
  stepIndex: number,
  picks: PickRecord[],
  overridePicks: ReadonlyMap<number, PickRecord> | undefined,
): StepOutcome {
  const repoForLeaves = repo as unknown as Repository
  const expected = overridePicks?.get(stepIndex)
  if (step.kind === 'start') {
    applyStart(oc, scope, table, partStore, step)
    return {}
  }
  if (step.kind === 'sheet-start' || step.kind === 'sheet-flange'
    || step.kind === 'sheet-cut' || step.kind === 'sheet-add') {
    return applySheetStep(oc, scope, table, partStore, repo, step, stepIndex, picks)
  }
  if (step.kind === 'boolean') {
    const toolPart = applyTool(oc, scope, table, partStore, step)
    let unionContact: UnionContact | null = null
    if (step.operation === 'union') {
      const target = requirePart(partStore, step.target)
      const tool = requirePart(partStore, toolPart)
      unionContact = classifyUnionContact(oc, scope, table.get<OccShape>(target.shape as OccHandle), table.get<OccShape>(tool.shape as OccHandle))
      if (unionContact === 'tangent') {
        // Drop the tool we just minted; the store is exactly as before.
        table.releaseFor(tool.shape as OccHandle, step.toolId)
        delete partStore[toolPart]
        throw new SkipStepError('union tool only touches the target in a zero-measure set; skipped (an OCC weld of that tangency is non-manifold)')
      }
    }
    const result = solveBoolean(oc, scope, table, {
      id: step.id,
      boolean: { operation: step.operation, target: step.target, tools: [toolPart] },
    }, repoForLeaves, partStore)
    const warnings = result.solver_warning ?? ''
    // A union tool the leaf refused has one skip-and-warn shape, whichever
    // refusal it is: a pick that touches nothing (the walk's own skip) or one
    // that touches but does not merge with the result (the fold's solid-count
    // check). The tool body survives under its own id and the target keeps its
    // id and its material.
    const noMergeSkipped = warnings.includes('does not merge with it; skipped')
    const toolKept = partStore[toolPart] !== undefined
    const targetKept = result.body_ids.length === 1 && result.body_ids[0] === step.target
    const skipShape = toolKept && targetKept
    const skipViolation = (kind: string): StepOutcome => ({
      editedIds: result.body_ids,
      violation: `a ${kind} union pick did not take the skip-and-warn shape ` +
        `(warning: ${result.solver_warning ?? 'none'}, tool body kept: ${toolKept}, ` +
        `result bodies: ${result.body_ids.join(',') || 'none'})`,
    })
    if (unionContact === 'disjoint') {
      // The leaf treats a union pick that touches nothing as a miss: it warns,
      // keeps the tool body and leaves the target alone. Assert that shape so a
      // regression back to fusing disjoint material cannot pass as a quiet store
      // change.
      if (!warnings.includes('does not intersect the target; skipped') || !skipShape) {
        return skipViolation('disjoint')
      }
    } else if (unionContact === 'face' || unionContact === 'overlap') {
      // A contact the probe called a real merge either fuses into one body or is
      // refused by the leaf's own solid-count check. Silently consuming the tool
      // and leaving two lumps was the union-touch bug; neither outcome may pass
      // without saying which one it is.
      const merged = targetKept && !toolKept
      if (!merged && !(noMergeSkipped && skipShape)) return skipViolation('touching')
    }
    return { editedIds: result.body_ids }
  }
  if (step.kind === 'fillet' || step.kind === 'chamfer') {
    const part = requirePart(partStore, step.target)
    const { query, kind } = expected !== undefined && expected.kind === 'edge'
      ? resolveRecordedEdge(oc, scope, table, part, expected)
      : pickEdge(oc, table, part, step.edge)
    picks.push({ step: stepIndex, kind: 'edge', body: step.target, query, elementKind: kind })
    if (step.kind === 'fillet') {
      solveFillet(oc, scope, table, {
        id: step.id,
        fillet: { source_body: step.target, edges: [query], radius: step.radius },
      }, repoForLeaves, partStore)
    } else {
      solveChamfer(oc, scope, table, {
        id: step.id,
        chamfer: {
          source_body: step.target, edges: [query], distance: step.distance,
          kind: step.chamferKind, reverse: step.reverse,
          ...(step.chamferKind === 'two_distance' ? { distance2: step.distance2 } : {}),
        },
      }, repoForLeaves, partStore)
    }
    return {}
  }
  if (step.kind === 'hole') {
    const part = requirePart(partStore, step.target)
    const face = expected !== undefined && expected.kind === 'face'
      ? resolveRecordedFace(oc, scope, table.get<OccShape>(part.shape as OccHandle), part, step.face, expected)
      : pickFace(facesOf(oc, scope, table.get<OccShape>(part.shape as OccHandle), part), step.face)
    if (face.query) picks.push({ step: stepIndex, kind: 'face', body: step.target, query: face.query, elementKind: face.surfaceType })
    const xAxis = perpendicular(face.normal)
    const yAxis = cross(face.normal, xAxis)
    const sketchId = `sk_${step.id}`
    repo.register('_pt_' + sketchId, { origin: face.centroid, x_axis: xAxis, y_axis: yAxis, normal: face.normal })
    repo.register(`${sketchId}/p1/xy`, { external_xy: [0, 0] })
    const result = solveHole(oc, scope, table, {
      id: step.id,
      hole: {
        sketch: '@' + sketchId,
        diameter: step.diameter,
        depth_mode: step.depthMode,
        depth: step.depth,
        // The face's own normal points out of the body; drilling inward needs
        // the reversed axis or the blind cutter starts outside and removes nothing.
        direction: 'reverse',
        target: step.target,
        ...(step.thread !== null ? { thread: threadSpec(step.thread) } : {}),
        ...(step.threadDepth != null ? { thread_depth: step.threadDepth } : {}),
      },
    }, repoForLeaves, partStore, { [sketchId]: { entities: [{ id: 'p1', kind: 'point' }] } })
    return { editedIds: result.body_ids }
  }
  if (step.kind === 'linear-array') {
    const query = `@fuzz/axis/${step.id}`
    repo.registerQuery(query, () => ({ start: [0, 0, 0], end: axisVec(step.axis) }))
    // The merge-target tail names the sibling the step's own split minted, not a
    // guessed `_1` id (an earlier disjoint resplit can own that one).
    let mergeTarget: string | undefined
    if (step.mergeTargetFromSplit === true) {
      const recorded = repo.elements.get(SPLIT_SIBLING_KEY) as { id?: unknown } | undefined
      if (typeof recorded?.id !== 'string') {
        throw new Error(`${step.id}: the merge target needs the sibling a preceding split minted`)
      }
      mergeTarget = recorded.id
    }
    const result = solveLinearPattern(oc, scope, table, {
      id: step.id,
      linear_pattern: {
        subject: 'body', source_body: step.target, count: step.count, pitch: step.pitch,
        operation: 'add', direction_query: query,
        ...(mergeTarget !== undefined ? { target_body: mergeTarget } : {}),
        ...(step.centered === true ? { centered: true } : {}),
        ...(step.skip !== undefined ? { skip: step.skip } : {}),
      },
    } as Dict, repoForLeaves, partStore)
    return { editedIds: result.body_ids, ...(mergeTarget !== undefined ? { mergeTargetId: mergeTarget } : {}) }
  }
  if (step.kind === 'circular-array') {
    const part = requirePart(partStore, step.target)
    const { center } = partFrame(oc, scope, table.get<OccShape>(part.shape as OccHandle))
    const dir = axisVec(step.axis)
    const query = `@fuzz/axis/${step.id}`
    repo.registerQuery(query, () => ({ start: center, end: add(center, dir) }))
    // The old step_angle was a step, so a drawn one is the increment form; an
    // absent one was the evenly spaced full turn. The draws and their chains are
    // unchanged.
    const stepped = step.stepDeg !== undefined && step.stepDeg !== null
    const result = solveCircularPattern(oc, scope, table, {
      id: step.id,
      circular_pattern: {
        subject: 'body', source_body: step.target, count: step.count,
        ...(stepped ? { angle: step.stepDeg as number, equal_spacing: false } : {}),
        operation: 'add', axis: query,
      },
    } as Dict, repoForLeaves, partStore)
    return { editedIds: result.body_ids }
  }
  if (step.kind === 'curve-array') {
    // The path is a straight line on the world XY plane, registered the way the
    // builder registers a solved sketch: plane frame plus topo edges, in sketch
    // 2D coordinates.
    const pathSketch = `sk_${step.id}`
    repo.register('_pt_' + pathSketch, PLANE_XY)
    repo.register('_topo_' + pathSketch, {
      edges: [{ entity_id: 'path', edge_index: 0, kind: 'line', start: [0, 0], end: [step.length, 0] }],
    })
    const result = solveCurvePattern(oc, scope, table, {
      id: step.id,
      curve_pattern: {
        subject: 'body', source_body: step.target, operation: 'add', count: step.count,
        path: ['@' + pathSketch],
        ...(step.spacing === 'distance' ? { spacing: 'distance', distance: step.distance } : {}),
        ...(step.orientation === 'fixed' ? { orientation: 'fixed' } : {}),
      },
    } as Dict, repoForLeaves, partStore)
    return { editedIds: result.body_ids }
  }
  if (step.kind === 'instance-array') {
    // The target list is a sketch of points on the world XY plane, registered
    // the way a solved sketch is: the plane frame plus the solved parameters.
    // The first point is the explicit reference, so every copy is a pure
    // translation (the same law the fixed orientation follows); there is no
    // centroid default to lean on.
    const sketchId = `sk_${step.id}`
    repo.register('_pt_' + sketchId, PLANE_XY)
    const entities = step.points.map((_, i) => ({ id: `p${i}`, kind: 'point' }))
    const initial = Object.fromEntries(step.points.map(([x, y], i) => [`p${i}`, [x, y]]))
    const result = solveInstancePattern(oc, scope, table, {
      id: step.id,
      instance_pattern: {
        subject: 'body', source_body: step.target, operation: 'add',
        targets: ['@' + sketchId], reference: `entity:${sketchId}:p0`, orientation: 'fixed',
      },
    } as Dict, repoForLeaves, partStore, {
      [sketchId]: { id: sketchId, kind: 'sketch', entities, initial, constraints: [] },
    })
    return { editedIds: result.body_ids }
  }
  if (step.kind === 'move-face') {
    const part = requirePart(partStore, step.target)
    const face = expected !== undefined && expected.kind === 'face'
      ? resolveRecordedFace(oc, scope, table.get<OccShape>(part.shape as OccHandle), part, step.face, expected)
      : pickFace(facesOf(oc, scope, table.get<OccShape>(part.shape as OccHandle), part), step.face)
    if (face.query) picks.push({ step: stepIndex, kind: 'face', body: step.target, query: face.query, elementKind: face.surfaceType })
    const result = solveMoveFace(oc, scope, table, {
      id: step.id,
      move_face: { faces: [face.query], distance: step.distance },
    }, repoForLeaves, partStore)
    return { editedIds: result.body_ids }
  }
  if (step.kind === 'shell') {
    const part = requirePart(partStore, step.target)
    const face = expected !== undefined && expected.kind === 'face'
      ? resolveRecordedFace(oc, scope, table.get<OccShape>(part.shape as OccHandle), part, step.face, expected)
      : pickFace(facesOf(oc, scope, table.get<OccShape>(part.shape as OccHandle), part), step.face)
    if (face.query) picks.push({ step: stepIndex, kind: 'face', body: step.target, query: face.query, elementKind: face.surfaceType })
    const result = solveShell(oc, scope, table, {
      id: step.id,
      shell: { faces: [face.query], thickness: step.thickness, direction: 'inward' },
    }, repoForLeaves, partStore)
    return { editedIds: result.body_ids }
  }
  if (step.kind === 'helix') {
    // A reference curve on a picked cylinder face of the running body: it
    // changes no body, only registers the `_curve_<id>` descriptor and its
    // axis/endpoints. The reference resolves through the same repo the leaves
    // use, so a degenerate body (no cylinder face) refuses by name.
    const part = requirePart(partStore, step.target)
    const faces = facesOf(oc, scope, table.get<OccShape>(part.shape as OccHandle), part)
    const cylinders = faces.filter((f) => f.surfaceType === 'cylinderface')
    if (cylinders.length === 0) throw new Error('the body has no cylinder face to carry a helix')
    const face = cylinders[step.face % cylinders.length]
    const query = `@fuzz/helix/${step.id}`
    repo.registerQuery(query, () => ({
      type: 'cylinderface', body_id: part.id, face_index: faces.indexOf(face),
      axis: face.normal, centroid: face.centroid,
      ...(face.frame ? { surface_frame: face.frame } : {}),
    }))
    solveHelix(oc, scope, table, {
      id: step.id,
      helix: {
        reference: query, radius_mode: 'derived', mode: 'pitch_turns',
        pitch: step.pitch, turns: step.turns, hand: 'right', direction: 'normal',
        start_angle: 0, offset: 0,
      },
    }, repoForLeaves, partStore)
    return {}
  }
  if (step.kind === 'split') {
    // The plane crosses the body by construction: it is normal to the drawn
    // axis at a drawn fraction of the body's own bbox along it, grid-snapped so
    // the chain reads like an authored document.
    const part = requirePart(partStore, step.target)
    const bbox = shapeBndBox(oc, scope, table.get<OccShape>(part.shape as OccHandle))
    const axis = axisVec(step.axis)
    const index = step.axis === 'x' ? 0 : step.axis === 'y' ? 1 : 2
    const raw = bbox.min[index] + step.fraction * (bbox.max[index] - bbox.min[index])
    const offset = Math.round(raw / FUZZ_GRID_MM) * FUZZ_GRID_MM
    const planeQuery = `@fuzz/plane/${step.id}`
    repo.registerQuery(planeQuery, () => ({ type: 'plane', origin: scale(axis, offset), normal: axis }))
    const result = solveSplit(oc, scope, table, {
      id: step.id,
      split: { bodies: [step.target], plane: planeQuery, keep: step.keep },
    }, repoForLeaves, partStore)
    // The other half this split minted, for a following merge-target array. The
    // `_1` id is not assumed: an earlier disjoint resplit can already own it.
    const sibling = (result.body_ids ?? []).find((id) => id !== step.target)
    if (sibling !== undefined) repo.register(SPLIT_SIBLING_KEY, { id: sibling })
    return {
      editedIds: result.body_ids,
      splitPlane: { axis: step.axis, offset, span: Math.max(1e-9, bbox.max[index] - bbox.min[index]) },
    }
  }
  if (step.kind === 'feature-mirror') {
    // The source is a synthetic blind cut on a picked planar face, run for
    // real so the mirror re-solves the same feature spec the document would
    // hold. Its sketch lives only in the chain's repo, exactly like the split
    // plane.
    const part = requirePart(partStore, step.target)
    const shape = table.get<OccShape>(part.shape as OccHandle)
    const face = expected !== undefined && expected.kind === 'face'
      ? resolveRecordedFace(oc, scope, shape, part, step.face, expected)
      : pickFace(facesOf(oc, scope, shape, part), step.face)
    if (face.query) picks.push({ step: stepIndex, kind: 'face', body: step.target, query: face.query, elementKind: face.surfaceType })
    const xAxis = perpendicular(face.normal)
    const yAxis = cross(face.normal, xAxis)
    const sketchId = `sk_${step.id}`
    repo.register('_pt_' + sketchId, { origin: face.centroid, x_axis: xAxis, y_axis: yAxis, normal: face.normal })
    // A 1 mm square centred on the face centroid: inside any usable planar
    // face, and asymmetric only about planes that happen to cross the centroid.
    repo.register('_topo_' + sketchId, {
      surfaces: [{ boundary: rectLoop(-0.5, 0.5, -0.5, 0.5) }],
    })
    const sourceId = `ex_${step.id}`
    const sourceFeature: Dict = {
      id: sourceId,
      kind: 'extrude',
      extrude: {
        sketch: '@' + sketchId,
        distance: step.depth,
        // The picked face's normal points out of the body; drilling inward
        // needs the reversed axis or the tool starts outside and removes nothing.
        direction: 'reverse',
        operation: 'cut',
      },
    }
    const source = solveExtrude(oc, scope, table, sourceFeature, repoForLeaves, partStore)
    if (source.status !== 'ok') {
      throw new Error(`feature mirror source: ${String(source.exception ?? source.status)}`)
    }
    const bbox = shapeBndBox(oc, scope, table.get<OccShape>(requirePart(partStore, step.target).shape as OccHandle))
    const axis = axisVec(step.plane)
    const index = step.plane === 'x' ? 0 : step.plane === 'y' ? 1 : 2
    const centre = (bbox.min[index] + bbox.max[index]) / 2
    const planeQuery = `@fuzz/plane/${step.id}`
    repo.registerQuery(planeQuery, () => ({ type: 'plane', origin: scale(axis, centre), normal: axis }))
    const result = solveMirror(oc, scope, table, {
      id: step.id,
      mirror: {
        subject: 'feature',
        source_features: ['@' + sourceId],
        target_body: step.target,
        plane: planeQuery,
      },
    }, repoForLeaves, partStore, { [sourceId]: sourceFeature })
    return { editedIds: result.body_ids }
  }
  // mirror
  const part = requirePart(partStore, step.target)
  let planeQuery: string
  if (step.plane === 'face') {
    const face = expected !== undefined && expected.kind === 'face'
      ? resolveRecordedFace(oc, scope, table.get<OccShape>(part.shape as OccHandle), part, step.face, expected)
      : pickFace(facesOf(oc, scope, table.get<OccShape>(part.shape as OccHandle), part), step.face)
    if (face.query) picks.push({ step: stepIndex, kind: 'face', body: step.target, query: face.query, elementKind: face.surfaceType })
    planeQuery = `@fuzz/plane/${step.id}`
    repo.registerQuery(planeQuery, () => ({ type: 'flatface', origin: face.centroid, normal: face.normal }))
  } else {
    planeQuery = `@fuzz/plane/${step.id}`
    repo.registerQuery(planeQuery, () => ({ type: 'flatface', origin: [0, 0, 0], normal: axisVec(step.plane as AxisName) }))
  }
  const result = solveMirror(oc, scope, table, {
    id: step.id,
    mirror: { body: step.target, plane: planeQuery, keep_original: step.keepOriginal, merge: step.merge },
  }, repoForLeaves, partStore)
  return { editedIds: result.body_ids }
}

/** Execute a recipe, holding all live resources; the caller disposes `table`. */
function executeChain(oc: OccModule, recipe: Recipe, options: ChainRunOptions): LiveChain {
  const table = new HandleTable()
  const partStore: Record<string, PartSolid> = {}
  const repo = new ChainRepo()
  const run: ChainRun = { violations: [], reports: [], refusals: [], picks: [], stalePicks: [], completed: true }

  try {
    for (let i = 0; i < recipe.steps.length; i++) {
      const step = recipe.steps[i]
      options.onStep?.(i, step.kind)
      const before = withTransientScope((s) => readVolumes(oc, s, table, partStore))
      const sheetBefore = step.kind === 'sheet-add' || step.kind === 'sheet-flange'
        ? storeFingerprint(partStore)
        : null
      const scope = new CountingScope()
      let report: StepReport
      try {
        const outcome = applyStep(oc, scope, table, partStore, repo, step, i, run.picks, options.overridePicks)
        if (outcome.violation !== undefined) {
          run.violations.push({ step: i, message: outcome.violation })
        }
        report = {
          step: i, kind: step.kind, status: 'built',
          trackCount: scope.trackCount, releaseCount: scope.releaseCount, peakLive: scope.peakLive,
          ...(outcome.editedIds !== undefined ? { bodies: outcome.editedIds.length } : {}),
        }
        if (options.faultAtId === step.id) {
          run.violations.push({ step: i, message: `injected fault at ${step.id}` })
        }
        checkStore(oc, scope, table, partStore, i, run.violations)
        if (step.kind === 'split') {
          checkSplit(oc, scope, table, partStore, before.get(step.target), outcome, step, i, run.violations)
        }
        const editedVolumes = (outcome.editedIds ?? []).map((id) => {
          const edited = partStore[id]
          return edited === undefined || edited.shape === null ? 0 : volumeOf(oc, scope, table.get<OccShape>(edited.shape))
        })
        // A merge-target array joins into the target, so the target is the body
        // whose volume must not shrink; without one the source is.
        const monotonicBase = outcome.mergeTargetId !== undefined
          ? before.get(outcome.mergeTargetId)
          : step.kind === 'start' ? undefined : before.get(step.target)
        checkMonotonic(step, monotonicBase, editedVolumes, i, run.violations)
      } catch (e) {
        const message = extractOccErrorMessage(oc, e)
        if (e instanceof StalePickError) {
          run.stalePicks.push({ step: i, message })
          report = {
            step: i, kind: step.kind, status: 'refused', error: message,
            trackCount: scope.trackCount, releaseCount: scope.releaseCount, peakLive: scope.peakLive,
          }
          run.completed = false
        } else if (e instanceof SkipStepError) {
          report = {
            step: i, kind: step.kind, status: 'skipped', error: message,
            trackCount: scope.trackCount, releaseCount: scope.releaseCount, peakLive: scope.peakLive,
          }
        } else if (step.kind === 'sheet-add' || step.kind === 'sheet-flange') {
          // The sheet policy refused the add, or the recognizer refused a
          // flange on a body it cannot classify: both expected, and the
          // transaction owes the pre-step store back exactly.
          if (sheetBefore !== null && storeFingerprint(partStore) !== sheetBefore) {
            run.violations.push({ step: i, message: `a refused ${step.kind} left the store modified` })
          }
          report = {
            step: i, kind: step.kind, status: 'refused', error: message,
            trackCount: scope.trackCount, releaseCount: scope.releaseCount, peakLive: scope.peakLive,
          }
        } else {
          run.refusals.push({ step: i, message: message || '(empty error message)' })
          if (!message) run.violations.push({ step: i, message: 'a refusal carried no message' })
          // A split may only refuse for an authoring reason or a soundness
          // refusal; anything else is a finding, never a quiet pass.
          if (step.kind === 'split' && message && !isExpectedSplitRefusal(message)) {
            run.violations.push({ step: i, message: `split refused with an unexpected message: ${message}` })
          }
          report = {
            step: i, kind: step.kind, status: 'refused', error: message,
            trackCount: scope.trackCount, releaseCount: scope.releaseCount, peakLive: scope.peakLive,
          }
          run.completed = false
        }
      } finally {
        scope.dispose()
      }
      run.reports.push(report)
      if (!run.completed) break
    }
  } catch (e) {
    // executeChain must not throw: anything that gets here is a harness bug or
    // an assertion helper crash, and is reported rather than lost.
    run.violations.push({ step: run.reports.length, message: `the runner itself threw: ${extractOccErrorMessage(oc, e)}` })
    run.completed = false
  }
  return { table, partStore, run }
}

/** Replay a recipe and return its violations, refusals and reports. */
export function runChain(oc: OccModule, recipe: Recipe, options: ChainRunOptions = {}): ChainRun {
  const live = executeChain(oc, recipe, options)
  try {
    return live.run
  } finally {
    live.table.disposeAll()
  }
}

// ─── persistent naming ───

/**
 * Replay the same recipe under a perturbed upstream dimension, but let every
 * modifier step resolve the pick recorded on the unperturbed run instead of a
 * freshly drawn one. A recorded pick that no longer resolves, or that now names
 * another element class, is the persistent-naming failure the plan wants
 * caught: the dimension moved and the stored reference went red.
 *
 * `reportUnreached` additionally reports picks the perturbed chain never
 * reached because an earlier *pick* went stale. The caller sets it for base
 * runs that completed, where a reference that cannot even be tested because a
 * sibling reference died is not a green reference; on a base run that already
 * refused, the refusal is the reported finding and only resolution failures at
 * reached steps are new information.
 *
 * A feature that refuses on geometry after its own pick resolved is not a
 * naming failure: the reference was tested, and the picks after it are
 * untested because the perturbed body could not build, which the sweep already
 * counts as a refusal. Reporting those as stale picks conflated the two, and
 * made the result depend on an OCC validity knife edge (the same body can
 * build or refuse with the same input but a different allocation layout). Only
 * a stale pick at an earlier step is a reason to call later picks unreached.
 */
export function runPersistenceCheck(
  oc: OccModule,
  recipe: Recipe,
  picks: readonly PickRecord[],
  options: {
    reportUnreached?: boolean
    // The perturbed replay is a second full chain, so the watchdog child
    // reports its steps too (phase `persistence`): a hang there must name the
    // step, and each report re-arms the liveness window.
    onStep?: (step: number, kind: RecipeStep['kind']) => void
  } = {},
): StalePick[] {
  if (picks.length === 0) return []
  const overrides = new Map<number, PickRecord>()
  for (const pick of picks) overrides.set(pick.step, pick)
  const live = executeChain(oc, perturbStart(recipe), {
    overridePicks: overrides,
    onStep: options.onStep,
  })
  try {
    const stale = [...live.run.stalePicks]
    const reportUnreached = options.reportUnreached ?? false
    // A generic feature refusal (a fillet radius pre-check, a fuse soundness
    // gate, an invalid shell) leaves later picks untested because the perturbed
    // body could not build, not because a reference went dead. Only when the
    // chain stopped on a stale pick does an unreached later pick add naming
    // information; otherwise it is the geometry outcome in disguise.
    const stoppedOnStalePick = stale.length > 0
    const reached = new Set(live.run.reports.filter((report) => report.status !== 'refused').map((report) => report.step))
    for (const pick of picks) {
      // A step that already reported its stale pick above needs no second
      // entry: the resolution failure is the finding, and the refusal is its
      // consequence, not a separate one.
      if (reportUnreached && stoppedOnStalePick && !reached.has(pick.step) && !stale.some((s) => s.step === pick.step)) {
        stale.push({ step: pick.step, message: 'the perturbed chain did not reach the pick step (a stale pick stopped the chain earlier)' })
      }
    }
    return stale
  } finally {
    live.table.disposeAll()
  }
}
