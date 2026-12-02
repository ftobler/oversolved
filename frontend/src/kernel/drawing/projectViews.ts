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
 * Measured 2026-12-02 on the 30 corpus documents that build a solid (215 faces),
 * front/top/right/iso: exact median 0.78 / 0.79 / 0.90 / 0.38 ms, p95 8.3 /
 * 2.4 / 3.8 / 1.8; poly median 0.17 / 0.15 / 0.15 / 0.16 ms, p95 1.2 / 1.0 /
 * 1.2 / 1.4. Exact refused one document (circular_array_3copies, all four
 * views: "edge 24 of shape 1 maps to no input edge or face"); poly drew it.
 */

import { extractOccErrorMessage, isKernelTrap } from '../errors'
import type { BuildState } from '../types3d'
import { repoFromSnapshot } from '../builderSnapshot'
import { runEphemeralBuild, type EphemeralBuild } from '../solveLocally'
import { projectShapes, type HlrRaw } from '../occ/hlr'
import type { OccShape } from '../occ/occTypes'
import { resolveAnchors } from './resolveAnchors'
import {
  sourceTableForBody,
  type BodySourcePayload,
  type BodySourceTable,
} from './sourceTables'
import { encodeDvp, type DvpBody, type DvpEdge, type DvpFace, type DvpProjection, type DvpSegment, type DvpVertex } from './dvpCodec'
import {
  HLR_OUTLINE,
  HLR_SEWN,
  type ProjectionNote,
  type ProjectViewsResult,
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

interface RawFrame {
  raw: HlrRaw
  approx: boolean
}

/** Run one frame, falling back to poly only on an ordinary error. */
function runFrame(
  built: EphemeralBuild,
  shapes: readonly OccShape[],
  frame: ViewFrame,
  notes: ProjectionNote[],
  index: number,
): RawFrame {
  const opts = { hidden: true, smooth: true, sewn: true, outline: true }
  if (frame.algo === 'poly') {
    return { raw: projectShapes(built.oc, built.scope, shapes, frame, { ...opts, algo: 'poly' }), approx: false }
  }
  try {
    return { raw: projectShapes(built.oc, built.scope, shapes, frame, { ...opts, algo: 'exact' }), approx: false }
  } catch (e) {
    // A trap poisons the module; only an ordinary HLR refusal may fall back.
    if (isKernelTrap(e)) throw e
    const message = extractOccErrorMessage(built.oc, e)
    notes.push({
      frame: index,
      code: 'hidden-approximated',
      message: `view ${index}: exact hidden-line removal failed (${message}); the view is polygonal`,
    })
    return { raw: projectShapes(built.oc, built.scope, shapes, frame, { ...opts, algo: 'poly' }), approx: true }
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
 * Build the DVP tables (one set for every frame) and the per-frame segments.
 * The tables are the same for each view: every non-hidden edge, vertex and
 * analytic face of every body, plus any face that owns an outline in any view.
 */
function projectFrame(
  built: EphemeralBuild,
  tables: readonly BodySourceTable[],
  solids: readonly OccShape[],
  frames: readonly ViewFrame[],
  unitScale: number,
  notes: ProjectionNote[],
): { projections: Uint8Array[]; ms: number } {
  const raws: RawFrame[] = []
  let ms = 0
  frames.forEach((frame, index) => {
    const { raw, approx } = runFrame(built, solids, frame, notes, index)
    raws.push({ raw, approx })
    ms += raw.ms
  })

  // Which faces own an outline in any view: the helper names a silhouette by
  // its face, and a freeform face has to be in the table to be referenced.
  const outlineFaces = tables.map(() => new Set<number>())
  for (const { raw } of raws) {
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
  }

  const bodies: DvpBody[] = []
  const edges: DvpEdge[] = []
  const vertices: DvpVertex[] = []
  const faces: DvpFace[] = []
  const edgeRowByBodyEdge: Int32Array[] = []
  const vertexRowByBodyVertex: Int32Array[] = []
  const faceRowByBodyFace: Int32Array[] = []

  tables.forEach((table, bodyIndex) => {
    bodies.push({ id: table.bodyId, instancePath: null })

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

  const projections = raws.map(({ raw }, frameIndex) => {
    const segments: DvpSegment[] = []
    let droppedSilhouette = 0
    let keptSilhouette = 0
    for (let i = 0; i < raw.segClass.length; i++) {
      const table = tables[raw.segShape[i]]
      if (table === undefined) throw new Error(`HLR: segment ${i} names body ${raw.segShape[i]} outside the built set`)
      const cls = raw.segClass[i]
      const srcKind = raw.segSourceKind[i]
      const source = raw.segSource[i]
      let row: number
      if (srcKind === 0) {
        const edge = table.edgeByCanon[source]
        if (edge === undefined || edge < 0) continue  // a degenerated edge is counted, never emitted
        if (table.hiddenEdges.has(edge)) {
          // R7: a periodic face's seam is display-only in the viewport, and the
          // view must drop it by the same rule. Count a silhouette-class drop:
          // if that was the body's only outline, the view would read empty.
          if ((cls & (HLR_SEWN | HLR_OUTLINE)) !== 0) droppedSilhouette++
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
      if ((cls & (HLR_SEWN | HLR_OUTLINE)) !== 0) keptSilhouette++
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
    // A seam that lands on a silhouette is reported by OCCT as that silhouette,
    // carrying the seam edge's source; R7 then drops it. If no silhouette piece
    // survives, the view lost its outline without saying so: name it rather
    // than draw a picture that is quietly wrong.
    if (droppedSilhouette > 0 && keptSilhouette === 0) {
      notes.push({
        frame: frameIndex,
        code: 'seam-silhouette',
        message: `view ${frameIndex}: the only silhouette is a display-only seam; pick another view frame or name the source face's seam`,
      })
    }

    const projection: DvpProjection = {
      unitToMm: unitScale,
      frame: { origin: frames[frameIndex].origin, dir: frames[frameIndex].dir, x_dir: frames[frameIndex].x_dir },
      bodies,
      edges,
      vertices,
      faces,
      segments,
      hlrMs: raw.ms,
    }
    void raws[frameIndex].approx
    return encodeDvp(projection)
  })

  return { projections, ms }
}

/**
 * Build `spec` once and project `frames` over its solid bodies. `anchors` are
 * resolved against the same build, so a projection and its resolution table
 * always describe one generation. Resolves `null` when OCC is unavailable.
 */
export async function projectViews(
  spec: Record<string, unknown>,
  files: ReadonlyMap<string, Uint8Array> | undefined,
  frames: readonly ViewFrame[],
  anchors: readonly string[],
  unitScale: number,
): Promise<ProjectViewsResult | null> {
  return runEphemeralBuild(spec, files, (built) => {
    const bodyResult = built.response.bodies as Record<string, BodySourcePayload | undefined>
    const tables: BodySourceTable[] = []
    const solids: OccShape[] = []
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
    }

    const notes: ProjectionNote[] = []
    const { projections, ms } = projectFrame(built, tables, solids, frames, unitScale, notes)
    const repo = repoFromSnapshot(finalRepoSnapshot(built.response._build_state))
    const resolutions = resolveAnchors(repo, bodyResult as Record<string, BodySourcePayload>, anchors)
    return { projections, resolutions, notes, ms }
  })
}
