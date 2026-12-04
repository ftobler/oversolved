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
import { resolveAnchors, resolveAssemblyAnchors, type InstanceQuerySource } from './resolveAnchors'
import {
  sourceTableForBody,
  type BodySourcePayload,
  type BodySourceTable,
} from './sourceTables'
import { cutSection, type SectionCut } from './sectionCut'
import {
  encodeDvp,
  type DvpBody,
  type DvpEdge,
  type DvpFace,
  type DvpProjection,
  type DvpRegion,
  type DvpSegment,
  type DvpVertex,
} from './dvpCodec'
import {
  HLR_OUTLINE,
  HLR_SEWN,
  HLR_VISIBLE,
  type AssemblyProjectionSource,
  type ProjectionNote,
  type ProjectViewsResult,
  type RequestAnchor,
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
    notes.push({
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
    return encodeFrame(raw, frameTables, frame, unitScale, extraFaces, regions, notes, index)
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
  })

  const segments: DvpSegment[] = []
  const silhouette: SilhouettePiece[] = []
  let otherVisible = 0
  for (let i = 0; i < raw.segClass.length; i++) {
    const table = tables[raw.segShape[i]]
    if (table === undefined) throw new Error(`HLR: segment ${i} names body ${raw.segShape[i]} outside the built set`)
    const cls = raw.segClass[i]
    const srcKind = raw.segSourceKind[i]
    const source = raw.segSource[i]
    const isSilhouetteClass = (cls & (HLR_SEWN | HLR_OUTLINE)) !== 0
    let row: number
    if (srcKind === 0) {
      const edge = table.edgeByCanon[source]
      if (edge === undefined || edge < 0) continue  // a degenerated edge is counted, never emitted
      if (table.edgeQueries[edge].startsWith('section:')) {
        // A cut edge has no authored part identity. The region table draws it
        // with a `SectionEdge` face pick instead, so the HLR edge copy is not
        // emitted at all (no anonymous pick can be stored).
        continue
      }
      if (table.hiddenEdges.has(edge)) {
        // R7: a periodic face's seam is display-only in the viewport, and the
        // view must drop it by the same rule. A silhouette that OCCT reports
        // as this seam edge drops with it, so a side view of a periodic face
        // can lose one of its two lateral silhouettes. Relabelling it as the
        // owning face's outline is backlog work: it first needs a proof that
        // an axial view of the face gains no false radial line.
        if (isSilhouetteClass) silhouette.push({ cls, dropped: true })
        continue
      }
      row = edgeRowByBodyEdge[table.bodyIndex][edge]
      if (row < 0) throw new Error(`projection: body ${table.bodyId} edge ${edge} has no DVP row`)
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
    segments.push({
      cls,
      sourceKind: srcKind === 1 ? 1 : 0,
      source: row,
      curve: raw.segCurve[i],
      params: Array.from(raw.params.subarray(start, end)),
    })
  }
  const seamNote = seamSilhouetteNote(frameIndex, silhouette, otherVisible)
  if (seamNote !== null) notes.push(seamNote)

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
      for (const part of placed) {
        const payload = placedPayload(part)
        const index = tables.length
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
      const { projections, ms } = projectFrame(built, tables, solids, frames, unitScale, notes, parts)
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
    const { projections, ms } = projectFrame(built, tables, solids, frames, unitScale, notes, parts)
    const repo = repoFromSnapshot(finalRepoSnapshot(built.response._build_state))
    const resolutions = resolveAnchors(repo, bodyResult as Record<string, BodySourcePayload>, requested.map(anchor => anchor.query))
    return { projections, resolutions, notes, ms }
  })
}
