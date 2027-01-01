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

import { extractOccErrorMessage, isKernelTrap, KernelFault } from '../errors'
import type { BuildState } from '../types3d'
import { repoFromSnapshot } from '../builderSnapshot'
import { placeAssemblyParts, runEphemeralBuild, type EphemeralBuild } from '../solveLocally'
import { projectShapes, type HlrRaw } from '../occ/hlr'
import type { OccShape } from '../occ/occTypes'
import type { DerivedSourceLookup } from '../derivedSourceTypes'
import { resolveAnchors, resolveAssemblyAnchors, type InstanceQuerySource } from './resolveAnchors'
import {
  sourceTableForBody,
  type BodySourcePayload,
  type BodySourceTable,
  type InnerEdge,
} from './sourceTables'
import { drawnOnce } from './breakLines'
import { breakTolerance, cutLocally } from './localCut'
import { depthExtent, type DepthExtent } from './depthExtent'
import { cutSection, type SectionPart } from './sectionCut'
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
import { collectMarkSites, type ThreadSiteIndex } from '../markSites'
import { lengthUnitOf, partToAssemblyScale } from '../../utils/lengthUnit'
import { partDisplayName, storedPartNames } from '../../utils/core/partDisplayName'
import type { SketchData } from '../../types/cad'
import { poseSites, threadRowsForTable } from './threadRows'
import {
  HLR_BREAK,
  HLR_OUTLINE,
  HLR_SEWN,
  HLR_SMOOTH,
  HLR_VISIBLE,
  type AssemblyProjectionSource,
  type ProjectionFrameError,
  type ProjectionNote,
  type ProjectViewsResult,
  type BorderPiece,
  type RequestAnchor,
  type SectionFrame,
  type Vec3,
  type ViewFrame,
} from './types'
import { edgeOnSilhouette } from './silhouetteGeometry'
import { tubeOutline, type TubeSeam } from './tubeOutline'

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
export type DropReason = 'seam' | 'degenerated' | 'section' | 'lost'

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
    visible: { seam: 0, degenerated: 0, section: 0, lost: 0 },
    hidden: { seam: 0, degenerated: 0, section: 0, lost: 0 },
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
  const { seam, lost } = tally.visible
  const dropped = seam + lost
  if (dropped === 0) return null
  const classes = [...tally.classes.keys()].sort((a, b) => a - b)
    .map(cls => `0x${cls.toString(16)}`)
    .join(', ')
  const line = dropped === 1 ? 'line' : 'lines'
  return {
    frame,
    code: 'lines-dropped',
    message: `view ${frame}: ${dropped} visible ${lost === 0 ? 'seam ' : ''}${line} dropped, so the view may be incomplete (class${classes.includes(',') ? 'es' : ''} ${classes})`,
  }
}

/** The bodies a section could not cut, by the names a reader knows them by. */
export function notCutNote(frame: number, names: readonly (string | undefined)[]): ProjectionNote {
  const known = [...new Set(names.map(name => name ?? 'a part'))]
  return { frame, code: 'body-not-cut', message: `${known.join(', ')} could not be cut` }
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
  unitScale: number,
): HlrRaw {
  const chordTol = breakTolerance(frame, unitScale)
  const opts = {
    hidden: true,
    smooth: true,
    sewn: true,
    outline: true,
    ...(chordTol !== undefined && { chordTol }),
  }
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
    // Only a periodic face has a seam; the shared edge-on proof also accepts
    // planes (for tangent joins), which must not adopt a seam here.
    if (!periodic || !edgeOnSilhouette(geometry, fact, frame)) continue
    if (row >= 0) return { silhouette: true, faceRow: row }
  }
  if (outlineMarked) return { silhouette: true, faceRow: fallbackRow }
  return { silhouette: false, faceRow: -1 }
}

// ─── The tangent-edge outline relabel ───

/**
 * Whether a visible pure tangent piece is really the outline in this view.
 * HLR marks the tangent join between a wall and a rounded lip smooth, and when
 * the wall (or the blend) meets the viewer edge-on along that join, the join is
 * the body's outline there: the "tangent edges hidden" option would delete real
 * outline. The proof is the same geometric one as the seam's: one
 * of the edge's own faces is edge-on all along it. The piece keeps its edge row
 * (it is a real edge, unlike a seam); only its class gains the outline bit.
 */
function tangentOnOutline(table: BodySourceTable, edge: number, frame: ViewFrame): boolean {
  for (const canon of table.edgeFaces[edge] ?? []) {
    const fact = table.faceFacts[canon]
    if (fact !== undefined && edgeOnSilhouette(table.edges[edge], fact, frame)) return true
  }
  return false
}

/**
 * Whether a piece inside one face of a locally cut part is that face's outline.
 * A round face is asked about the piece's own place; HLR's word counts only for
 * a freeform one, whose facts prove nothing. A flat face has no outline inside.
 */
function innerOnOutline(table: BodySourceTable, inner: InnerEdge, cls: number, frame: ViewFrame): boolean {
  const fact = table.faceFacts[inner.face]
  if (fact === undefined || fact.surfaceType === 'face') return (cls & HLR_OUTLINE) !== 0
  return fact.surfaceType !== 'flatface' && edgeOnSilhouette(inner.geom, fact, frame)
}

function isPureTangent(cls: number): boolean {
  return (cls & HLR_SMOOTH) !== 0 && (cls & (HLR_SEWN | HLR_OUTLINE)) === 0
}

/**
 * Project every frame from one built source. A normal frame shares the source
 * bodies and their tables; a section frame first cuts each body to its plane
 * (the OCC half-space cut) and encodes against the cut tables and region
 * table, so the section view's HLR sees only the material it keeps. A frame
 * with local cuts does the same inside their borders, and a section with ends
 * is made of such cuts. All have one row per
 * source body, so a site set belongs to the same body in each.
 */
function projectFrame(
  built: EphemeralBuild,
  tables: readonly BodySourceTable[],
  solids: readonly OccShape[],
  frames: readonly ViewFrame[],
  unitScale: number,
  notes: ProjectionNote[],
  parts: readonly SectionPart[],
  siteSets: readonly (ThreadSiteIndex | null)[],
): { projections: (Uint8Array | null)[]; errors: ProjectionFrameError[]; ms: number } {
  let ms = 0
  const projections: (Uint8Array | null)[] = []
  const errors: ProjectionFrameError[] = []
  frames.forEach((frame, index) => {
    const frameNotes: ProjectionNote[] = []
    let frameMs = 0
    try {
      let frameTables = tables
      let frameShapes = solids
      let shapeParts: readonly number[] | null = null
      let extraFaces: Set<number>[] = []
      let regions: DvpRegion[] = []
      let failed: readonly number[] = []
      // The depth extent is measured on the uncut bodies the view shows: a cut
      // must not move the front it is measured from, and a filtered-out body
      // must not either.
      const normal: Vec3 = [-frame.dir[0], -frame.dir[1], -frame.dir[2]]
      const shown = frame.bodies === undefined && frame.instances === undefined
        ? solids
        : solids.filter((_, bodyIndex) => {
          const table = tables[bodyIndex]
          if (table === undefined) return false
          // For an assembly source `table.bodyId` is the compound
          // `<instance path>/<body id>` that `placedPayload` gives each body;
          // `table.instancePath` still matches the bare instance path.
          if (frame.bodies !== undefined && !frame.bodies.includes(table.bodyId)) return false
          if (frame.instances !== undefined && (table.instancePath === null || !frame.instances.includes(table.instancePath))) {
            return false
          }
          return true
        })
      const extent = depthExtent(built.oc, built.scope, shown, normal)
      if (frame.section !== undefined || frame.cuts !== undefined) {
        const cut = frame.section !== undefined && frame.section.ends === undefined
          ? cutSection(built.oc, built.scope, tables, solids, frame, parts)
          : cutLocally(built.oc, built.scope, tables, solids, frame, parts, unitScale)
        frameTables = cut.tables
        frameShapes = cut.shapes
        shapeParts = cut.shapeParts
        extraFaces = cut.requiredFaces
        regions = cut.regions
        failed = cut.failed
      }
      const raw = runFrame(built, frameShapes, frame, frameNotes, index, unitScale)
      frameMs += raw.ms
      if (failed.length > 0) addNote(frameNotes, notCutNote(index, failed.map(body => parts[body]?.name)))
      // HLR numbers the shapes it was given; a cut that removed a body leaves
      // fewer of them than there are body rows.
      const byPart = shapeParts === null
        ? raw
        : { ...raw, segShape: raw.segShape.map(shape => shapeParts[shape] ?? -1) }
      // The polygonal line removal splits a torus seam rightly by itself.
      const tubeSeams = raw.algo === 'exact'
        ? tubeOutline(built.oc, built.scope, frameTables, frameShapes, byPart, frame)
        : frameTables.map(() => [])
      const bytes = encodeFrame(byPart, frameTables, frame, unitScale, extraFaces, regions, frameNotes, index, siteSets, tubeSeams, extent)
      ms += frameMs
      notes.push(...frameNotes)
      projections.push(bytes)
    } catch (e) {
      // A trap poisons the module and a KernelFault already discarded it; both
      // must leave this job so the ephemeral-build retry and worker respawn run.
      if (isKernelTrap(e) || e instanceof KernelFault) throw e
      ms += frameMs
      projections.push(null)
      const message = extractOccErrorMessage(built.oc, e)
      errors.push({
        frame: index,
        code: 'projection-failed',
        message: `view ${index}: ${message}`,
      })
    }
  })
  return { projections, errors, ms }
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
  tubeSeams: readonly (readonly TubeSeam[])[],
  extent: DepthExtent,
): Uint8Array {
  // Which faces own an outline in this view: the helper names a silhouette by
  // its face, and a freeform face has to be in the table to be referenced.
  const outlineFaces = tables.map(() => new Set<number>())
  tables.forEach((table, body) => {
    // An inner edge that is outline is drawn under its face's name.
    for (const { face } of table.drawn?.innerEdges.values() ?? []) outlineFaces[body].add(table.faceByCanon[face])
  })
  for (let i = 0; i < raw.segClass.length; i++) {
    if (raw.segSourceKind[i] !== 1) continue
    const table = tables[raw.segShape[i]]
    if (table === undefined) throw new Error(`HLR: segment ${i} names body ${raw.segShape[i]} outside the built set`)
    if (table.drawn?.wallFaces.has(raw.segSource[i])) continue
    const face = (table.drawn ?? table).faceByCanon[raw.segSource[i]]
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
      if (table.hiddenEdges.has(edgeIndex) || table.goneEdges?.has(edgeIndex)) return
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
      if (table.goneFaces?.has(faceIndex)) return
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
  const breakLines: DvpSegment[] = []
  const silhouette: SilhouettePiece[] = []
  const drops = emptyDropTally()
  let otherVisible = 0
  // The HLR's word on a torus seam that is the outline holds for one place on it.
  // The pieces found for it stand for all the HLR says about that edge.
  const splitSeams = tubeSeams.map(seams => new Set(seams.map(seam => seam.source)))
  tubeSeams.forEach((seams, body) => {
    for (const { face, pieces } of seams) {
      const row = faceRowByBodyFace[body][tables[body].faceByCanon[face]]
      if (row === undefined || row < 0) throw new Error(`projection: body ${tables[body].bodyId} outline face ${face} has no DVP row`)
      for (const { visible, curve, params } of pieces) {
        const cls = visible ? HLR_SEWN | HLR_VISIBLE : HLR_SEWN
        silhouette.push({ cls, dropped: false })
        segments.push({ cls, sourceKind: 1, source: row, curve, params })
      }
    }
  })
  for (let i = 0; i < raw.segClass.length; i++) {
    const table = tables[raw.segShape[i]]
    if (table === undefined) throw new Error(`HLR: segment ${i} names body ${raw.segShape[i]} outside the built set`)
    let cls = raw.segClass[i]
    const srcKind = raw.segSourceKind[i]
    const source = raw.segSource[i]
    if (srcKind === 0 && splitSeams[table.bodyIndex].has(source)) continue
    let isSilhouetteClass = (cls & (HLR_SEWN | HLR_OUTLINE)) !== 0
    let row: number
    let outKind: DvpSegment['sourceKind'] = srcKind === 1 ? 1 : 0
    const onBreak = (srcKind === 0 ? table.drawn?.breakEdges : table.drawn?.wallFaces)?.has(source) === true
    if (onBreak) {
      // The border is a line on the material and no edge behind something.
      if ((cls & HLR_VISIBLE) === 0) continue
      cls = HLR_VISIBLE | HLR_BREAK
      isSilhouetteClass = false
      outKind = 2
      row = table.bodyIndex
    } else if (srcKind === 0 && table.drawn?.innerEdges.has(source)) {
      const inner = table.drawn.innerEdges.get(source)!
      const visible = (cls & HLR_VISIBLE) !== 0
      if (!visible || !innerOnOutline(table, inner, cls, frame)) {
        // As a seam: a hidden piece is dropped and one in the open is no line.
        if (visible) drops.displayOnly++
        else countDrop(drops, 'seam', cls)
        continue
      }
      cls = HLR_VISIBLE | HLR_OUTLINE
      isSilhouetteClass = true
      outKind = 1
      row = faceRowByBodyFace[table.bodyIndex][table.faceByCanon[inner.face]]
      if (row < 0) throw new Error(`projection: body ${table.bodyId} outline face ${inner.face} has no DVP row`)
    } else if (srcKind === 0) {
      if (table.drawn?.lostEdges.has(source)) {
        countDrop(drops, 'lost', cls)
        continue
      }
      if (table.drawn?.cutEdges.has(source)) {
        countDrop(drops, 'section', cls)
        continue
      }
      const edge = (table.drawn ?? table).edgeByCanon[source]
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
        // would draw the whole curve dashed over the visible half. The one it
        // does not split, a torus seam, is in `tubeSeams`.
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
        // A visible tangent join that an edge-on face proves to be outline
        // gains the outline bit, so it stays with tangent edges hidden and
        // draws thick otherwise. A hidden tangent stays dropped, as every one is.
        if ((cls & HLR_VISIBLE) !== 0 && isPureTangent(cls) && tangentOnOutline(table, edge, frame)) {
          cls |= HLR_OUTLINE
          isSilhouetteClass = true
        }
      }
    } else if (srcKind === 1) {
      const face = (table.drawn ?? table).faceByCanon[source]
      if (face === undefined || face < 0) {
        throw new Error(`projection: body ${table.bodyId} canonical face ${source} is outside the body`)
      }
      row = faceRowByBodyFace[table.bodyIndex][face]
      if (row < 0) throw new Error(`projection: body ${table.bodyId} outline face ${face} has no DVP row`)
    } else {
      throw new Error(`HLR: segment ${i} has unknown source kind ${srcKind}`)
    }
    if (isSilhouetteClass) silhouette.push({ cls, dropped: false })
    else if ((cls & HLR_VISIBLE) !== 0 && !onBreak) otherVisible++
    const start = raw.segParamStart[i]
    const end = raw.segParamStart[i + 1]
    const curve = raw.segCurve[i]
    ;(onBreak ? breakLines : segments).push({
      cls,
      sourceKind: outKind,
      source: row,
      curve,
      params: canonicalArcParams(curve, Array.from(raw.params.subarray(start, end))),
    })
  }
  if (breakLines.length > 0) segments.push(...drawnOnce(breakLines, breakTolerance(frame, unitScale) ?? 0))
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
          if (curve.face === null) return curve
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
    depthNear: extent.near,
    depthFar: extent.far,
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
  const samePoint = (a: readonly number[], b: readonly number[]): boolean => {
    const tol = 1e-9 * Math.max(1, Math.abs(a[0]), Math.abs(a[1]), Math.abs(b[0]), Math.abs(b[1]))
    return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol
  }
  const validateEnds = (index: number, ends: NonNullable<SectionFrame['ends']>): void => {
    const { start, end } = ends
    if (![start ?? 0, end ?? 0].every(Number.isFinite)) {
      throw new Error(`projection: frame ${index} has a section end that is not finite`)
    }
    if (ends.axis !== 0 && ends.axis !== 1) {
      throw new Error(`projection: frame ${index} section ends axis must be 0 or 1 (got ${String(ends.axis)})`)
    }
    if (start !== undefined && end !== undefined && start > end) {
      throw new Error(`projection: frame ${index} section ends cross (start ${start} > end ${end})`)
    }
    if (ends.wave.length === 0) {
      throw new Error(`projection: frame ${index} has a section end without a course`)
    }
    ends.wave.forEach((piece, at) => {
      if (!Array.isArray(piece) || piece.length !== 4) {
        throw new Error(`projection: frame ${index} section end wave piece ${at} needs four poles`)
      }
      if (piece.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite))) {
        throw new Error(`projection: frame ${index} section end wave piece ${at} is not finite`)
      }
      for (let pole = 1; pole < piece.length; pole++) {
        if (piece[pole][0] < piece[pole - 1][0]) {
          throw new Error(`projection: frame ${index} section end wave piece ${at} is not ordered along the end`)
        }
      }
      if (!(piece[3][0] > piece[0][0])) {
        throw new Error(`projection: frame ${index} section end wave piece ${at} has no extent`)
      }
      if (at > 0 && !samePoint(ends.wave[at - 1][3], piece[0])) {
        throw new Error(`projection: frame ${index} section end wave piece ${at} does not continue piece ${at - 1}`)
      }
    })
    const first = ends.wave[0][0]
    const last = ends.wave[ends.wave.length - 1][3]
    if (!(last[0] > first[0])) {
      throw new Error(`projection: frame ${index} section end wave must span at least one period`)
    }
    if (!samePoint([first[0], first[1]], [first[0], last[1]])) {
      throw new Error(`projection: frame ${index} section end wave does not close across one period`)
    }
  }
  const validateCutBorder = (index: number, boundary: readonly BorderPiece[]): void => {
    if (boundary.length < 3) {
      throw new Error(`projection: frame ${index} has a local cut whose border has fewer than three edges`)
    }
    if (boundary.some(piece => piece.length !== 2)) {
      throw new Error(`projection: frame ${index} has a local cut whose border is not made of straight edges`)
    }
    boundary.forEach((piece, at) => {
      if (samePoint(piece[0], piece[1])) {
        throw new Error(`projection: frame ${index} local cut border piece ${at} is degenerate`)
      }
      const next = boundary[(at + 1) % boundary.length]
      if (!samePoint(piece[1], next[0])) {
        throw new Error(`projection: frame ${index} local cut border piece ${(at + 1) % boundary.length} does not start where piece ${at} ends`)
      }
    })
  }
  frames.forEach((frame, index) => {
    for (const [name, vector] of [['origin', frame.origin], ['dir', frame.dir], ['x_dir', frame.x_dir]] as const) {
      if (!vector.every(Number.isFinite)) {
        throw new Error(`projection: frame ${index} ${name} is not a finite vector`)
      }
    }
    if (frame.origin.some(value => value !== 0)) {
      throw new Error(`projection: frame ${index} origin must be [0, 0, 0]`)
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
      if (frame.section.ends !== undefined) validateEnds(index, frame.section.ends)
    }
    for (const { origin, normal, boundary } of frame.cuts ?? []) {
      if (frame.section !== undefined) throw new Error(`projection: frame ${index} has a section and local cuts`)
      if (![...origin, ...normal, ...boundary.flat(2)].every(Number.isFinite)) {
        throw new Error(`projection: frame ${index} has a local cut that is not finite`)
      }
      if (Math.abs(dot(normal, frame.dir) + 1) > 1e-9) {
        throw new Error(`projection: frame ${index} has a local cut that does not face the viewer`)
      }
      validateCutBorder(index, boundary)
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
  return collectMarkSites(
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
  // The compound id is what `frame.bodies` filters compare against; the body
  // part is the placed part's own body id inside its document.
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
  derivedSources?: DerivedSourceLookup,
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
        assembly.parts.map(part => ({
          handle: part.path,
          spec: part.spec,
          transform: part.transform,
          ...(part.partId !== undefined && { partId: part.partId }),
        })),
        files,
      )
      const tables: BodySourceTable[] = []
      const solids: OccShape[] = []
      const parts: SectionPart[] = []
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
        parts.push({ name: instance?.label, precision: part.precision ?? null })
        // Only the placed part's own body is addressable on this instance:
        // anchors on a sibling part of the same document must not resolve.
        const allBodies = part.response.bodies as Record<string, BodySourcePayload>
        const placedPart = instance?.partId
        if (placedPart !== undefined && allBodies[placedPart] === undefined) {
          throw new Error(`projection: part ${placedPart} of ${part.handle} is not in its build`)
        }
        const bodies = placedPart === undefined
          ? allBodies
          : { [placedPart]: allBodies[placedPart] } as Record<string, BodySourcePayload>
        sources.set(part.handle, {
          repo: repoFromSnapshot(finalRepoSnapshot(part.response._build_state)),
          bodies,
        })
      }
      const notes: ProjectionNote[] = []
      const { projections, errors, ms } = projectFrame(built, tables, solids, frames, unitScale, notes, parts, siteSets)
      const resolutions = resolveAssemblyAnchors(sources, requested)
      return { projections, resolutions, notes, errors, ms }
    })
  }
  return runEphemeralBuild(spec, files, (built) => {
    const bodyResult = built.response.bodies as Record<string, BodySourcePayload | undefined>
    const tables: BodySourceTable[] = []
    const solids: OccShape[] = []
    const parts: SectionPart[] = []
    const names = storedPartNames(spec)
    const partIds = Object.keys(built.store)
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
      parts.push({
        name: partDisplayName(bodyId, names, partIds),
        precision: body.precision ?? null,
      })
    }

    const notes: ProjectionNote[] = []
    const sites = threadSitesOf(built.response.result as Record<string, SketchData>, spec)
    const { projections, errors, ms } = projectFrame(built, tables, solids, frames, unitScale, notes, parts, tables.map(() => sites))
    const repo = repoFromSnapshot(finalRepoSnapshot(built.response._build_state))
    const resolutions = resolveAnchors(repo, bodyResult as Record<string, BodySourcePayload>, requested.map(anchor => anchor.query))
    return { projections, resolutions, notes, errors, ms }
  }, derivedSources !== undefined ? { derivedSources } : {})
}
