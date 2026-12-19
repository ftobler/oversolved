/**
 * Project a part into one or more drawing views, in the OCC Worker.
 *
 * The part is built once for every requested frame (`runEphemeralBuild`, the
 * export pattern), so a drawing with four views pays one build and four HLR
 * runs. Each HLR segment maps back through the body's source table to the minted
 * query the rest of the document already uses; a display-only edge (a periodic
 * face's seam, R7) is dropped exactly as the viewport drops it. The result is one
 * `DVP1` buffer per frame plus the built part's anchor resolutions.
 *
 * Algorithm rule (measured by `hlrBenchReal.test.ts`, `HLR_BENCH=1`; numbers in
 * the knowledge base): exact is the default. A view whose exact run throws an
 * ordinary error is re-run polygonal, and the view carries the
 * `hidden-approximated` note; a per-frame `algo: 'poly'` asks for polygonal
 * directly. A kernel trap is never a fallback: the module is dead and recovery
 * is the Worker's crash path. A fallback is never silent, and needs no DVP flag:
 * the note rides beside the cached projection.
 *
 * Measured on occt-8.0.1-r5 (2026-12-02) on the 30 corpus documents that build
 * a solid (215 faces), front/top/right/iso: exact median 0.79 / 0.77 / 0.90 /
 * 0.39 ms, p95 7.96 / 2.93 / 3.88 / 1.69; poly median 0.17 / 0.15 / 0.15 /
 * 0.17 ms, p95 1.17 / 0.94 / 1.14 / 1.25. Exact refused one document
 * (circular_array_3copies, all four views: "edge 24 of shape 1 maps to no input
 * edge or face"); poly drew it.
 */

import { extractOccErrorMessage, isKernelTrap } from '../errors'
import type { BuildState } from '../types3d'
import { repoFromSnapshot } from '../builderSnapshot'
import { placeAssemblyParts, runEphemeralBuild, type EphemeralBuild } from '../solveLocally'
import { projectShapes, type HlrRaw } from '../occ/hlr'
import type { OccShape } from '../occ/occTypes'
import type { KernelPrecision } from '../precision'
import type { EdgeData } from '../../types/cad'
import type { FaceFact } from '../occ/faceFacts'
import { resolveAnchors, resolveAssemblyAnchors, type InstanceQuerySource } from './resolveAnchors'
import {
  sourceTableForBody,
  type BodySourcePayload,
  type BodySourceTable,
} from './sourceTables'
import { cutSection, type SectionCut } from './sectionCut'
import { canonicalArcParams } from './canonicalArc'
import {
  encodeDvp,
  type DvpBody,
  type DvpEdge,
  type DvpFace,
  type DvpProjection,
  type DvpRegion,
  type DvpSegment,
  type DvpThread,
  type DvpVertex,
} from './dvpCodec'
import { collectThreadSites, type ThreadSiteIndex } from '../threadSites'
import { lengthUnitOf, partToAssemblyScale } from '../../utils/lengthUnit'
import type { SketchData } from '../../types/cad'
import { poseSites, threadRowsForTable } from './threadRows'
import {
  HLR_OUTLINE,
  HLR_SEWN,
  HLR_VISIBLE,
  type AssemblyProjectionSource,
  type ProjectionNote,
  type ProjectViewsResult,
  type RequestAnchor,
  type Vec3,
  type ViewFrame,
} from './types'

/** The final checkpoint's repository snapshot, or an empty repo. */
function finalRepoSnapshot(state: BuildState): Record<string, unknown> {
  const order = state.feature_order
  for (let i = order.length - 1; i >= 0; i--) {
    const snapshot = state.checkpoints[order[i]]?.repo_snapshot
    if (snapshot !== undefined && snapshot !== null) return snapshot as Record<string, unknown>
  }
  return {}
}

/** One silhouette-class piece the R7 seam drop considered. */
export interface SilhouettePiece {
  cls: number
  dropped: boolean
}

/** The named reasons a raw HLR segment never reaches the DVP. */
export type DropReason = 'seam' | 'degenerated' | 'section'

/**
 * A frame's per-reason drop tally. Visible and hidden pieces are counted apart
 * because only a lost visible line changes the picture; the class byte rides
 * along so a note can name what was dropped. A visible sewn piece that is not a
 * silhouette is display-only (the viewport drops it too) and is counted apart,
 * so it never raises a lost-line note.
 */
export interface DropTally {
  visible: Record<DropReason, number>
  hidden: Record<DropReason, number>
  displayOnly: number
  // Visible dropped pieces by class byte, for the note's diagnostic detail.
  classes: Map<number, number>
}

export function emptyDropTally(): DropTally {
  return {
    visible: { seam: 0, degenerated: 0, section: 0 },
    hidden: { seam: 0, degenerated: 0, section: 0 },
    displayOnly: 0,
    classes: new Map(),
  }
}

function countDrop(tally: DropTally, reason: DropReason, cls: number): void {
  const visible = (cls & HLR_VISIBLE) !== 0
  const bucket = visible ? tally.visible : tally.hidden
  bucket[reason] += 1
  if (visible) tally.classes.set(cls, (tally.classes.get(cls) ?? 0) + 1)
}

/**
 * The seam-silhouette finding: OCCT reports a silhouette that a periodic face's
 * seam falls on as the seam edge (sewn class, edge source), so R7 drops it. If
 * no VISIBLE outline or sewn piece survives AND the view has no other visible
 * geometry, the view lost its whole picture without saying so. A hidden kept
 * piece cannot vouch for the silhouette; a dropped hidden piece is not a lost
 * visible silhouette; visible sharp edges (a cap circle seen face on) mean the
 * view was never empty.
 */
export function seamSilhouetteNote(
  frame: number,
  pieces: readonly SilhouettePiece[],
  otherVisible: number,
): ProjectionNote | null {
  let droppedVisible = 0
  let keptVisible = 0
  for (const piece of pieces) {
    if ((piece.cls & (HLR_SEWN | HLR_OUTLINE)) === 0) continue
    const visible = (piece.cls & HLR_VISIBLE) !== 0
    if (piece.dropped) {
      if (visible) droppedVisible++
    } else if (visible) {
      keptVisible++
    }
  }
  if (droppedVisible === 0 || keptVisible > 0 || otherVisible > 0) return null
  return {
    frame,
    code: 'seam-silhouette',
    message: `view ${frame}: the only silhouette is a display-only seam; pick another view frame or name the source face's seam`,
  }
}

/**
 * The wider silent-loss finding: a visible piece was dropped even though the
 * view still shows other geometry, so the old seam-only condition stayed quiet.
 * A degenerated edge (a sphere pole) and a section edge are dropped on purpose
 * and never raise this note.
 */
export function linesDroppedNote(frame: number, tally: DropTally): ProjectionNote | null {
  const dropped = tally.visible.seam
  if (dropped === 0) return null
  const classes = [...tally.classes.keys()].sort((a, b) => a - b)
    .map(cls => `0x${cls.toString(16)}`)
    .join(', ')
  const line = dropped === 1 ? 'line' : 'lines'
  return {
    frame,
    code: 'lines-dropped',
    message: `view ${frame}: ${dropped} visible seam ${line} dropped, so the view may be incomplete (class${classes.includes(',') ? 'es' : ''} ${classes})`,
  }
}

/** Keep one note per frame: an earlier note's message leads, so a fallback or a
 *  lost-silhouette fact is never replaced by a later one. */
function addNote(notes: ProjectionNote[], note: ProjectionNote): void {
  const existing = notes.find(other => other.frame === note.frame)
  if (existing === undefined) {
    notes.push(note)
    return
  }
  existing.message = `${existing.message}; ${note.message}`
}

/** Run one frame, falling back to poly only on an ordinary error. */
function runFrame(
  built: EphemeralBuild,
  shapes: readonly OccShape[],
  frame: ViewFrame,
  notes: ProjectionNote[],
  index: number,
): HlrRaw {
  const opts = { hidden: true, smooth: true, sewn: true, outline: true }
  if (frame.algo === 'poly') {
    return projectShapes(built.oc, built.scope, shapes, frame, { ...opts, algo: 'poly' })
  }
  try {
    return projectShapes(built.oc, built.scope, shapes, frame, { ...opts, algo: 'exact' })
  } catch (e) {
    // A trap poisons the module; only an ordinary HLR refusal may fall back.
    if (isKernelTrap(e)) throw e
    const message = extractOccErrorMessage(built.oc, e)
    addNote(notes, {
      frame: index,
      code: 'hidden-approximated',
      message: `view ${index}: exact hidden-line removal failed (${message}); the view is polygonal`,
    })
    return projectShapes(built.oc, built.scope, shapes, frame, { ...opts, algo: 'poly' })
  }
}

/** Reverse map: render face index -> canonical face index. */
function canonByRender(table: BodySourceTable): Int32Array {
  const out = new Int32Array(table.faceByCanon.length).fill(-1)
  table.faceByCanon.forEach((render, canon) => {
    if (render >= 0) out[render] = canon
  })
  return out
}

// ─── The seam-coincident silhouette relabel ───

/** How close a face normal must be to the view plane for the seam to count as
 *  a silhouette. OCC's analytic normals are exact to far below this. */
const SEAM_SILHOUETTE_TOL = 1e-6

function vecSub(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function vecDot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function vecCross(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function vecScale(a: readonly number[], k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k]
}

function vecLength(a: readonly number[]): number {
  return Math.hypot(a[0], a[1], a[2])
}

function vecUnit(a: readonly number[]): Vec3 | null {
  const length = vecLength(a)
  return length <= 0 ? null : vecScale(a, 1 / length)
}

/** The viewer's up axis, matching the helper's `toViewer x xDir`. */
function viewY(frame: ViewFrame): Vec3 {
  return vecCross(vecScale(frame.dir, -1), frame.x_dir)
}

function projectPoint(point: readonly number[], frame: ViewFrame): [number, number] {
  const d = vecSub(point, frame.origin)
  return [vecDot(d, frame.x_dir), vecDot(d, viewY(frame))]
}

/** Up to nine points along a real edge, in model space. */
function edgeSamples(edge: EdgeData): Vec3[] {
  switch (edge.kind) {
    case 'line':
      return [
        edge.start,
        [(edge.start[0] + edge.end[0]) / 2, (edge.start[1] + edge.end[1]) / 2, (edge.start[2] + edge.end[2]) / 2],
        edge.end,
      ]
    case 'circle':
    case 'arc': {
      const axis = vecUnit(edge.axis)
      const x = vecUnit(edge.x_axis)
      if (axis === null || x === null) return []
      const y = vecCross(axis, x)
      let sweep = edge.angle_end - edge.angle_start
      if (sweep <= 0) sweep += Math.PI * 2
      const out: Vec3[] = []
      for (let i = 0; i <= 8; i++) {
        const angle = edge.angle_start + (sweep * i) / 8
        const radial = vecScale(x, Math.cos(angle) * edge.radius)
        const along = vecScale(y, Math.sin(angle) * edge.radius)
        out.push([
          edge.center[0] + radial[0] + along[0],
          edge.center[1] + radial[1] + along[1],
          edge.center[2] + radial[2] + along[2],
        ])
      }
      return out
    }
    case 'ellipse': {
      const axis = vecUnit(edge.axis)
      const x = vecUnit(edge.x_axis)
      if (axis === null || x === null) return []
      const y = vecCross(axis, x)
      let sweep = edge.angle_end - edge.angle_start
      if (sweep <= 0) sweep += Math.PI * 2
      const out: Vec3[] = []
      for (let i = 0; i <= 8; i++) {
        const angle = edge.angle_start + (sweep * i) / 8
        const radial = vecScale(x, Math.cos(angle) * edge.a)
        const along = vecScale(y, Math.sin(angle) * edge.b)
        out.push([
          edge.center[0] + radial[0] + along[0],
          edge.center[1] + radial[1] + along[1],
          edge.center[2] + radial[2] + along[2],
        ])
      }
      return out
    }
    case 'spline':
      return edge.points
  }
}

/**
 * The surface normal at `point`, from the face's analytic facts, or null when
 * the point is on a degenerate offset (a cone apex, a torus axis). A cone's
 * signed slope is read off the sampled points because the stored semi angle is
 * a magnitude: the radius change per unit axial travel recovers the sign.
 */
function surfaceNormalAt(
  fact: FaceFact,
  point: Vec3,
  coneSlope: number,
): Vec3 | null {
  const surface = fact.surfaceFrame
  if (surface === null) return null
  if (fact.surfaceType === 'sphereface') return vecSub(point, surface.origin)
  const axis = vecUnit(surface.axis)
  if (axis === null) return null
  const offset = vecSub(point, surface.origin)
  const axial = vecDot(offset, axis)
  const radial = vecSub(offset, vecScale(axis, axial))
  if (fact.surfaceType === 'cylinderface') {
    return vecLength(radial) <= SEAM_SILHOUETTE_TOL ? null : radial
  }
  if (fact.surfaceType === 'coneface') {
    const radialUnit = vecUnit(radial)
    if (radialUnit === null) return null
    return vecSub(radialUnit, vecScale(axis, coneSlope))
  }
  if (fact.surfaceType === 'torusface') {
    const radialUnit = vecUnit(radial)
    if (radialUnit === null || surface.radius === undefined) return null
    const tubeCentre = [
      surface.origin[0] + radialUnit[0] * surface.radius,
      surface.origin[1] + radialUnit[1] * surface.radius,
      surface.origin[2] + radialUnit[2] * surface.radius,
    ]
    return vecSub(point, tubeCentre)
  }
  return null
}

function coneSlopeOf(fact: FaceFact, samples: readonly Vec3[]): number {
  const surface = fact.surfaceFrame
  if (surface === null || surface.radius === undefined) return 0
  const axis = vecUnit(surface.axis)
  if (axis === null) return 0
  for (const sample of samples) {
    const offset = vecSub(sample, surface.origin)
    const axial = vecDot(offset, axis)
    if (Math.abs(axial) <= SEAM_SILHOUETTE_TOL) continue
    const radial = vecSub(offset, vecScale(axis, axial))
    return (vecLength(radial) - surface.radius) / axial
  }
  return 0
}

/**
 * Whether a sewn seam really lies on its face's silhouette in this view: the
 * face meets the viewer edge-on all along it, so the seam projects onto the
 * outline instead of across the face. A seam seen face-on (a sphere's meridian
 * diameter in an axial view) or one that projects to a point (a cylinder seam
 * down the view axis) is not a silhouette and must stay dropped.
 */
function seamOnSilhouette(edge: EdgeData, fact: FaceFact, frame: ViewFrame): boolean {
  if (fact.surfaceFrame === null) return false
  if (fact.surfaceType !== 'sphereface' && fact.surfaceType !== 'cylinderface'
    && fact.surfaceType !== 'coneface' && fact.surfaceType !== 'torusface') {
    return false
  }
  const samples = edgeSamples(edge)
  if (samples.length === 0) return false
  // A seam that projects to a point or a hair has no outline to restore.
  const projected = samples.map(sample => projectPoint(sample, frame))
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity
  for (const [x, y] of projected) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
  }
  if (maxX - minX <= SEAM_SILHOUETTE_TOL && maxY - minY <= SEAM_SILHOUETTE_TOL) return false
  const coneSlope = fact.surfaceType === 'coneface' ? coneSlopeOf(fact, samples) : 0
  for (const sample of samples) {
    const normal = surfaceNormalAt(fact, sample, coneSlope)
    if (normal === null) return false
    const scale = vecLength(normal)
    if (scale <= 0) return false
    if (Math.abs(vecDot(normal, frame.dir)) > SEAM_SILHOUETTE_TOL * scale) return false
  }
  return true
}

/** How a sewn seam piece relates to its face's outline in this view. */
interface SeamVerdict {
  // The seam is HLR's own visible silhouette (or geometrically lies on the
  // face's edge-on outline), so it must still be drawn.
  silhouette: boolean
  // The face row to relabel the piece to, or -1 when none exists.
  faceRow: number
}

/**
 * Decide what a seam piece is in this view. OCCT reports a face's seam as an
 * edge, so a silhouette that falls on the seam arrives with an edge source; the
 * body's `face_seam_queries` names the face that meets that edge twice. HLR may
 * class the seam as a visible sharp edge rather than sewn or outline, so the
 * geometry decides whether it is a silhouette in this view. The geometric test
 * keeps a seam seen face-on (a sphere's meridian diameter, a cone's or torus's
 * radial line in an axial view) out of the relabel.
 */
function seamVerdict(
  table: BodySourceTable,
  edge: number,
  cls: number,
  frame: ViewFrame,
  faceCanon: Int32Array,
  faceRowByBodyFace: Int32Array,
): SeamVerdict {
  const outlineMarked = (cls & HLR_OUTLINE) !== 0
  const query = table.edgeQueries[edge]
  if (query === '') return { silhouette: true, faceRow: -1 }
  const candidates = table.seamFaces.get(query) ?? []
  // No owning-face list (an older body payload, or a section cut's rebuilt
  // face) cannot prove the seam is display-only, so a visible piece is
  // reported as lost rather than dropped in silence.
  if (candidates.length === 0) return { silhouette: true, faceRow: -1 }
  const geometry = table.edges[edge]
  let fallbackRow = -1
  for (const face of candidates) {
    const row = faceRowByBodyFace[face] ?? -1
    const canon = faceCanon[face] ?? -1
    const fact = canon >= 0 ? table.faceFacts[canon] : undefined
    if (fact === undefined) continue
    const periodic = fact.surfaceType === 'sphereface' || fact.surfaceType === 'cylinderface'
      || fact.surfaceType === 'coneface' || fact.surfaceType === 'torusface'
    if (periodic && fallbackRow < 0 && row >= 0) fallbackRow = row
    if (!seamOnSilhouette(geometry, fact, frame)) continue
    if (row >= 0) return { silhouette: true, faceRow: row }
  }
  if (outlineMarked) return { silhouette: true, faceRow: fallbackRow }
  return { silhouette: false, faceRow: -1 }
}

/**
 * Project every frame from one built source. A normal frame shares the source
 * bodies and their tables; a section frame first cuts each body to its plane
 * (the OCC half-space cut) and encodes against the cut tables and region
 * table, so the section view's HLR sees only the material it keeps.
 */
function projectFrame(
  built: EphemeralBuild,
  tables: readonly BodySourceTable[],
  solids: readonly OccShape[],
  frames: readonly ViewFrame[],
  unitScale: number,
  notes: ProjectionNote[],
  parts: readonly { imported?: boolean; precision?: KernelPrecision | null }[],
  siteSets: readonly (ThreadSiteIndex | null)[],
): { projections: Uint8Array[]; ms: number } {
  let ms = 0
  const projections = frames.map((frame, index) => {
    let frameTables = tables
    let frameShapes = solids
    let extraFaces: Set<number>[] = []
    let regions: DvpRegion[] = []
    if (frame.section !== undefined) {
      const cut: SectionCut = cutSection(built.oc, built.scope, tables, solids, frame, parts)
      frameTables = cut.tables
      frameShapes = cut.shapes
      extraFaces = cut.requiredFaces
      regions = cut.regions
    }
    const raw = runFrame(built, frameShapes, frame, notes, index)
    ms += raw.ms
    return encodeFrame(raw, frameTables, frame, unitScale, extraFaces, regions, notes, index, siteSets)
  })
  return { projections, ms }
}

/**
 * Build one frame's DVP tables and segments. A section frame supplies its own
 * cut shapes and tables, so each frame is encoded on its own: normal views
 * share the original body set, a section view its cut one.
 */
function encodeFrame(
  raw: HlrRaw,
  tables: readonly BodySourceTable[],
  frame: ViewFrame,
  unitScale: number,
  extraFaces: readonly Set<number>[],
  regions: readonly DvpRegion[],
  notes: ProjectionNote[],
  frameIndex: number,
  siteSets: readonly (ThreadSiteIndex | null)[],
): Uint8Array {
  // Which faces own an outline in this view: the helper names a silhouette by
  // its face, and a freeform face has to be in the table to be referenced.
  const outlineFaces = tables.map(() => new Set<number>())
  for (let i = 0; i < raw.segClass.length; i++) {
    if (raw.segSourceKind[i] !== 1) continue
    const table = tables[raw.segShape[i]]
    if (table === undefined) throw new Error(`HLR: segment ${i} names body ${raw.segShape[i]} outside the built set`)
    const face = table.faceByCanon[raw.segSource[i]]
    if (face === undefined || face < 0) {
      throw new Error(`HLR: segment ${i} names canonical face ${raw.segSource[i]} outside body ${table.bodyId}`)
    }
    outlineFaces[table.bodyIndex].add(face)
  }
  extraFaces.forEach((faces, body) => {
    for (const face of faces) outlineFaces[body]?.add(face)
  })

  const bodies: DvpBody[] = []
  const edges: DvpEdge[] = []
  const vertices: DvpVertex[] = []
  const faces: DvpFace[] = []
  const edgeRowByBodyEdge: Int32Array[] = []
  const vertexRowByBodyVertex: Int32Array[] = []
  const faceRowByBodyFace: Int32Array[] = []
  const faceCanonByBody: Int32Array[] = []
  const threads: DvpThread[] = []

  tables.forEach((table, bodyIndex) => {
    bodies.push({ id: table.bodyId, instancePath: table.instancePath })

    const edgeRows = new Int32Array(table.edges.length).fill(-1)
    table.edges.forEach((geom, edgeIndex) => {
      if (table.hiddenEdges.has(edgeIndex)) return
      edgeRows[edgeIndex] = edges.length
      edges.push({ body: bodyIndex, query: table.edgeQueries[edgeIndex], geom })
    })
    edgeRowByBodyEdge.push(edgeRows)

    const vertexRows = new Int32Array(table.vertices.length).fill(-1)
    table.vertices.forEach((point, vertexIndex) => {
      if (table.hiddenVertices.has(vertexIndex)) return
      vertexRows[vertexIndex] = vertices.length
      vertices.push({ body: bodyIndex, query: table.vertexQueries[vertexIndex], point })
    })
    vertexRowByBodyVertex.push(vertexRows)

    const canonOfFace = canonByRender(table)
    const faceRows = new Int32Array(table.faceQueries.length).fill(-1)
    table.faceQueries.forEach((query, faceIndex) => {
      const canon = canonOfFace[faceIndex]
      const fact = canon >= 0 ? table.faceFacts[canon] : undefined
      if (fact === undefined) {
        throw new Error(`projection: body ${table.bodyId} face ${faceIndex} has no canonical fact`)
      }
      const analytic = fact.surfaceType !== 'face'
      if (!analytic && !outlineFaces[bodyIndex].has(faceIndex)) return
      faceRows[faceIndex] = faces.length
      faces.push({
        body: bodyIndex,
        query,
        surface: fact.surfaceType,
        centroid: fact.centroid,
        normal: fact.normal,
        frame: fact.surfaceFrame,
      })
    })
    faceRowByBodyFace.push(faceRows)
    faceCanonByBody.push(canonOfFace)
    threads.push(...threadRowsForTable(table, faceRows, canonOfFace, siteSets[bodyIndex] ?? null))
  })

  const segments: DvpSegment[] = []
  const silhouette: SilhouettePiece[] = []
  const drops = emptyDropTally()
  let otherVisible = 0
  for (let i = 0; i < raw.segClass.length; i++) {
    const table = tables[raw.segShape[i]]
    if (table === undefined) throw new Error(`HLR: segment ${i} names body ${raw.segShape[i]} outside the built set`)
    const cls = raw.segClass[i]
    const srcKind = raw.segSourceKind[i]
    const source = raw.segSource[i]
    const isSilhouetteClass = (cls & (HLR_SEWN | HLR_OUTLINE)) !== 0
    let row: number
    let outKind: 0 | 1 = srcKind === 1 ? 1 : 0
    if (srcKind === 0) {
      const edge = table.edgeByCanon[source]
      if (edge === undefined || edge < 0) {
        // A degenerated edge (a sphere pole) is a point, not a line.
        countDrop(drops, 'degenerated', cls)
        continue
      }
      if (table.edgeQueries[edge].startsWith('section:')) {
        // A cut edge has no authored part identity. The region table draws it
        // with a `SectionEdge` face pick instead, so the HLR edge copy is not
        // emitted at all (no anonymous pick can be stored).
        countDrop(drops, 'section', cls)
        continue
      }
      if (table.hiddenEdges.has(edge)) {
        // R7: a periodic face's seam is display-only in the viewport, and the
        // view must drop it by the same rule. When the seam itself is the
        // VISIBLE silhouette, dropping it deletes real outline; relabel that
        // piece as the owning face's outline instead. The proof is geometric:
        // the face meets the viewer edge-on along the seam, so an axial view (a
        // sphere's meridian diameter, a cone's or torus's radial line) is never
        // relabelled. HLR can report the seam silhouette with a sharp visible
        // class instead of sewn or outline, so the verdict does not depend on
        // the class bits. A hidden seam stays dropped: HLR normally splits a
        // hidden silhouette into its own visible piece, so a lone hidden seam
        // would draw the whole curve dashed over the visible half.
        const visible = (cls & HLR_VISIBLE) !== 0
        const verdict = visible
          ? seamVerdict(table, edge, cls, frame, faceCanonByBody[table.bodyIndex], faceRowByBodyFace[table.bodyIndex])
          : { silhouette: false, faceRow: -1 }
        if (verdict.silhouette && verdict.faceRow >= 0) {
          row = verdict.faceRow
          outKind = 1
        } else {
          // A visible silhouette that could not be relabelled is a real loss;
          // every hidden seam is a display-only drop, counted but silent.
          if (verdict.silhouette || !visible) countDrop(drops, 'seam', cls)
          else drops.displayOnly++
          if (isSilhouetteClass) silhouette.push({ cls, dropped: true })
          continue
        }
      } else {
        row = edgeRowByBodyEdge[table.bodyIndex][edge]
        if (row < 0) throw new Error(`projection: body ${table.bodyId} edge ${edge} has no DVP row`)
      }
    } else if (srcKind === 1) {
      const face = table.faceByCanon[source]
      if (face === undefined || face < 0) {
        throw new Error(`projection: body ${table.bodyId} canonical face ${source} is outside the body`)
      }
      row = faceRowByBodyFace[table.bodyIndex][face]
      if (row < 0) throw new Error(`projection: body ${table.bodyId} outline face ${face} has no DVP row`)
    } else {
      throw new Error(`HLR: segment ${i} has unknown source kind ${srcKind}`)
    }
    if (isSilhouetteClass) silhouette.push({ cls, dropped: false })
    else if ((cls & HLR_VISIBLE) !== 0) otherVisible++
    const start = raw.segParamStart[i]
    const end = raw.segParamStart[i + 1]
    const curve = raw.segCurve[i]
    segments.push({
      cls,
      sourceKind: outKind,
      source: row,
      curve,
      params: canonicalArcParams(curve, Array.from(raw.params.subarray(start, end))),
    })
  }
  const seamNote = seamSilhouetteNote(frameIndex, silhouette, otherVisible)
  if (seamNote !== null) addNote(notes, seamNote)
  else {
    const dropNote = linesDroppedNote(frameIndex, drops)
    if (dropNote !== null) addNote(notes, dropNote)
  }

  // The region table names face rows, so the canonical cut-face index is
  // mapped through the cut table's own render row here.
  const mappedRegions: DvpRegion[] = regions.map((region) => {
    const table = tables[region.body]
    if (table === undefined) throw new Error(`section: region body ${region.body} has no DVP row`)
    return {
      body: region.body,
      loops: region.loops.map((loop) => ({
        outer: loop.outer,
        curves: loop.curves.map((curve) => {
          const face = table.faceByCanon[curve.face]
          if (face === undefined || face < 0) {
            throw new Error(`section: canonical face ${curve.face} is outside body ${table.bodyId}`)
          }
          const row = faceRowByBodyFace[table.bodyIndex][face]
          if (row < 0) throw new Error(`section: cut face ${face} has no DVP row`)
          return { curve: curve.curve, params: curve.params, face: row }
        }),
      })),
    }
  })

  const projection: DvpProjection = {
    unitToMm: unitScale,
    frame: { origin: frame.origin, dir: frame.dir, x_dir: frame.x_dir },
    bodies,
    edges,
    vertices,
    faces,
    segments,
    ...(mappedRegions.length > 0 ? { regions: mappedRegions } : {}),
    ...(threads.length > 0 ? { threads } : {}),
    hlrMs: raw.ms,
  }
  return encodeDvp(projection)
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function length(a: readonly number[]): number {
  return Math.hypot(a[0], a[1], a[2])
}

/**
 * Refuse a frame the helper cannot project meaningfully, before any build runs.
 * The helper forms `gp_Ax2(origin, toViewer, xDir)`: a non-unit direction or a
 * tilted x axis would silently rotate or scale the view, and a non-finite value
 * would surface as an OCC exception much later.
 */
export function validateProjectionRequest(frames: readonly ViewFrame[], unitScale: number): void {
  if (!Number.isFinite(unitScale) || unitScale <= 0) {
    throw new Error(`projection: unitScale must be a positive finite number (got ${unitScale})`)
  }
  frames.forEach((frame, index) => {
    for (const [name, vector] of [['origin', frame.origin], ['dir', frame.dir], ['x_dir', frame.x_dir]] as const) {
      if (!vector.every(Number.isFinite)) {
        throw new Error(`projection: frame ${index} ${name} is not a finite vector`)
      }
    }
    const dirLength = length(frame.dir)
    if (Math.abs(dirLength - 1) > 1e-9) {
      throw new Error(`projection: frame ${index} dir is not unit length (${dirLength})`)
    }
    const xLength = length(frame.x_dir)
    if (Math.abs(xLength - 1) > 1e-9) {
      throw new Error(`projection: frame ${index} x_dir is not unit length (${xLength})`)
    }
    const tilt = dot(frame.dir, frame.x_dir)
    if (Math.abs(tilt) > 1e-9) {
      throw new Error(`projection: frame ${index} x_dir is not perpendicular to dir (dot ${tilt})`)
    }
    if (frame.section !== undefined) {
      const { origin, normal } = frame.section
      if (!origin.every(Number.isFinite)) {
        throw new Error(`projection: frame ${index} section origin is not a finite vector`)
      }
      const normalLength = length(normal)
      if (!normal.every(Number.isFinite) || Math.abs(normalLength - 1) > 1e-9) {
        throw new Error(`projection: frame ${index} section normal is not a unit vector (${normalLength})`)
      }
    }
  })
}

/** Normalise the two anchor spellings the callers use: a bare query (a part
 *  source) or a query with its assembly instance. */
function requestAnchors(anchors: readonly (string | RequestAnchor)[]): RequestAnchor[] {
  return anchors.map(anchor => typeof anchor === 'string' ? { query: anchor } : anchor)
}

/**
 * A built part's tapped bores in its own document units, or null when it has
 * none. Every feature result is read: a pattern's copies carry their own block.
 */
function threadSitesOf(result: Record<string, SketchData>, spec: { length_unit?: unknown }): ThreadSiteIndex | null {
  return collectThreadSites(
    Object.keys(result).map(id => ({ id })),
    result,
    lengthUnitOf(spec.length_unit),
  )
}

/** A part's render payload for one placed body, or a named refusal. */
function placedPayload(
  placed: ReturnType<typeof placeAssemblyParts>[number],
): BodySourcePayload {
  const bodies = placed.response.bodies as Record<string, BodySourcePayload | undefined>
  const payload = bodies[placed.partId]
  if (payload === undefined) {
    throw new Error(`projection: body ${placed.partId} of ${placed.handle} has no render payload, so it cannot be projected with identity`)
  }
  return { ...payload, id: `${placed.handle}/${placed.partId}` }
}

/**
 * Build `spec` once and project `frames` over its solid bodies. `anchors` are
 * resolved against the same build, so a projection and its resolution table
 * always describe one generation. Resolves `null` when OCC is unavailable.
 *
 * `assembly` switches the source: its parts are built and rigidly placed in one
 * shared table (the assembly export's `placeAssemblyParts`), then one HLR pass
 * runs over every placed body so parts hide each other. `unitScale` is 1 for an
 * assembly (the placement already scales each part to millimetres).
 */
export async function projectViews(
  spec: Record<string, unknown>,
  files: ReadonlyMap<string, Uint8Array> | undefined,
  frames: readonly ViewFrame[],
  anchors: readonly (string | RequestAnchor)[],
  unitScale: number,
  assembly?: AssemblyProjectionSource,
): Promise<ProjectViewsResult | null> {
  validateProjectionRequest(frames, unitScale)
  const requested = requestAnchors(anchors)
  if (assembly !== undefined) {
    if (unitScale !== 1) {
      throw new Error(`projection: an assembly source is millimetres (unitScale 1, got ${unitScale})`)
    }
    if (spec !== null && spec !== undefined && (spec.features as unknown[] | undefined)?.length) {
      throw new Error('projection: an assembly source carries its parts, not a spec')
    }
    const scaffold = { id: 'drawing-assembly', features: [] }
    return runEphemeralBuild(scaffold, files, (built) => {
      const placed = placeAssemblyParts(
        built.oc,
        built.scope,
        built.table,
        assembly.parts.map(part => ({ handle: part.path, spec: part.spec, transform: part.transform })),
        files,
      )
      const tables: BodySourceTable[] = []
      const solids: OccShape[] = []
      const parts: { imported?: boolean; precision?: KernelPrecision | null }[] = []
      const sources = new Map<string, InstanceQuerySource>()
      const siteSets: (ThreadSiteIndex | null)[] = []
      const poses = new Map(assembly.parts.map(part => [part.path, part]))
      for (const part of placed) {
        const payload = placedPayload(part)
        const index = tables.length
        const instance = poses.get(part.handle)
        siteSets.push(instance === undefined
          ? null
          : poseSites(
            threadSitesOf(part.response.result as Record<string, SketchData>, instance.spec),
            instance.transform,
            partToAssemblyScale(instance.spec),
          ))
        tables.push(sourceTableForBody(
          built.oc,
          built.scope,
          part.shape,
          payload,
          index,
          { instancePath: part.handle, sourceSolid: part.source },
        ))
        solids.push(part.shape)
        parts.push({})
        const bodies = part.response.bodies as Record<string, BodySourcePayload>
        sources.set(part.handle, {
          repo: repoFromSnapshot(finalRepoSnapshot(part.response._build_state)),
          bodies,
        })
      }
      const notes: ProjectionNote[] = []
      const { projections, ms } = projectFrame(built, tables, solids, frames, unitScale, notes, parts, siteSets)
      const resolutions = resolveAssemblyAnchors(sources, requested)
      return { projections, resolutions, notes, ms }
    })
  }
  return runEphemeralBuild(spec, files, (built) => {
    const bodyResult = built.response.bodies as Record<string, BodySourcePayload | undefined>
    const tables: BodySourceTable[] = []
    const solids: OccShape[] = []
    const parts: { imported?: boolean; precision?: KernelPrecision | null }[] = []
    for (const [bodyId, body] of Object.entries(built.store)) {
      if (body.shape === null) continue
      const part = bodyResult[bodyId]
      if (part === undefined) {
        throw new Error(`projection: body ${bodyId} has no render payload, so it cannot be projected with identity`)
      }
      const solid = built.table.get<OccShape>(body.shape)
      const index = tables.length
      tables.push(sourceTableForBody(built.oc, built.scope, solid, { ...part, id: bodyId }, index))
      solids.push(solid)
      parts.push(part as { imported?: boolean; precision?: KernelPrecision | null })
    }

    const notes: ProjectionNote[] = []
    const sites = threadSitesOf(built.response.result as Record<string, SketchData>, spec)
    const { projections, ms } = projectFrame(built, tables, solids, frames, unitScale, notes, parts, tables.map(() => sites))
    const repo = repoFromSnapshot(finalRepoSnapshot(built.response._build_state))
    const resolutions = resolveAnchors(repo, bodyResult as Record<string, BodySourcePayload>, requested.map(anchor => anchor.query))
    return { projections, resolutions, notes, ms }
  })
}
