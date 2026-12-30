// Profile-loop assembly and the diagnostics that explain why a boundary did
// not build. Pure, no OCC: mirrors the Python `_extract_profile_loops` and its
// "no closed profile found" companions.

import { TOL_LOOP_CLOSURE, TOL_TOPOLOGY_MERGE } from '../../solverConstants'
import { entityDisplayName, type SketchNamingSource } from '@/utils/core/displayNames'
import {
  ANCHORED_KINDS,
  CENTROID_ARC_SAMPLES,
  PICKED_FILL,
  arcSamplePoints,
  ellipseArcSamplePoints,
  fillGroups,
  loopContainment,
  loopGeometryKey,
  loopOutline,
  loopPts,
  loopsShareBoundary,
  pointInLoop,
  sameLoop,
  splineSamplePoints,
  fitSplineSamplePoints,
  type LoopEdge,
  type LoopOutline,
} from '../../profileLoops'

type Dict = Record<string, unknown>

/** A boundary chain that did not form a clean closed loop, for reporting. */
export type ProfileLoopDiag =
  | { kind: 'unclosed'; startedAt: number[]; used: number; total: number; surface?: number }
  | { kind: 'leftover'; leftover: number; total: number; surface?: number }

/**
 * The endpoint position the area builder already MERGED into each vertex id.
 *
 * The builder closes a face combinatorially at TOL_TOPOLOGY_MERGE, by vertex id,
 * and never measures a gap; this assembler re-derived the same loop metrically
 * at TOL_LOOP_CLOSURE, so a joint in between (a hand-typed coordinate 1e-5 off
 * its arc end, well inside what the document keeps) built an area the profile
 * never got. Using the merged vertex's own position makes the two sides agree
 * by construction: the area the user sees IS the area the kernel builds.
 *
 * Which position a merged vertex keeps follows the same anchored-kind rule as
 * `snapLoopJoints`: an arc/ellipse endpoint (pinned to its curve) wins over a
 * line's, so only a free end moves. A vertex all of whose edges are free keeps
 * the first position registered, matching the builder's own `Verts` pool.
 */
function mergedVertexPositions(
  surfaces: Dict[],
): Map<string, { pos: number[]; anchored: boolean }> {
  const out = new Map<string, { pos: number[]; anchored: boolean }>()
  const consider = (edge: Dict, pKey: string, vKey: string): void => {
    const id = edge[vKey]
    const p = edge[pKey]
    if (typeof id !== 'string' || !Array.isArray(p)) return
    const anchored = ANCHORED_KINDS.has(edge.kind as string)
    const prev = out.get(id)
    if (prev === undefined || (!prev.anchored && anchored)) out.set(id, { pos: p, anchored })
  }
  for (const surface of surfaces) {
    const holes = (surface.holes as Dict[][]) ?? []
    for (const boundary of [(surface.boundary as Dict[]) ?? [], ...holes]) {
      for (const e of boundary) {
        consider(e, 'start', 'start_vertex')
        consider(e, 'end', 'end_vertex')
      }
    }
  }
  return out
}

/** Clone `edge` with its endpoints moved onto the merged vertices it names. */
function onMergedVertices(
  edge: Dict,
  merged: Map<string, { pos: number[]; anchored: boolean }>,
): Dict {
  const startId = edge.start_vertex
  const endId = edge.end_vertex
  const startPos = typeof startId === 'string' ? merged.get(startId) : undefined
  const endPos = typeof endId === 'string' ? merged.get(endId) : undefined
  if (startPos === undefined && endPos === undefined) return edge
  const copy: Dict = { ...edge }
  if (startPos !== undefined) copy.start = [...startPos.pos]
  if (endPos !== undefined) copy.end = [...endPos.pos]
  return copy
}

/**
 * True for an edge the builder's vertex merge collapsed to nothing: one vertex
 * id at both ends and its whole extent within TOL_TOPOLOGY_MERGE of its start.
 *
 * The shared id alone is not enough. A self-closed spline or a full-turn arc
 * also runs from a vertex back to itself with coinciding ends, and it is a
 * whole profile, so the interior samples are what decide. The raw edge is
 * measured, not its merged-vertex copy: after the snap both ends of a
 * same-vertex edge are the same point by construction.
 */
function isMergedFragment(edge: Dict): boolean {
  if (typeof edge.start_vertex !== 'string' || edge.start_vertex !== edge.end_vertex) return false
  const s = edge.start as number[] | undefined | null
  const en = edge.end as number[] | undefined | null
  if (!Array.isArray(s) || !Array.isArray(en)) return false
  const near = (p: number[]): boolean => Math.hypot(p[0] - s[0], p[1] - s[1]) <= TOL_TOPOLOGY_MERGE
  if (!near(en)) return false
  const e = edge as LoopEdge
  const interior = [
    ...arcSamplePoints(e, 3),
    ...ellipseArcSamplePoints(e, 3),
    ...splineSamplePoints(e, 3),
    ...fitSplineSamplePoints(e, 3),
  ]
  return interior.every(near)
}

/**
 * Assemble surface boundaries into ordered closed loops (mirrors
 * `_extract_profile_loops`). Each surface's boundary edges are chained by
 * endpoint proximity (within TOL_LOOP_CLOSURE), reversing edges as needed; a
 * reversed arc swaps its angles and flips `ccw`.
 *
 * Each boundary edge whose endpoints name area-builder vertex ids is chained
 * from the MERGED vertex position, not from its own stored endpoint (see
 * `mergedVertexPositions`): the two sides of a joint the builder already fused
 * are the same point even when their coordinates differ inside
 * TOL_TOPOLOGY_MERGE.
 *
 * The optional `diagnostics` out-param collects every boundary that did NOT
 * form a clean closed loop (an unclosed chain, or leftover edges after the
 * first closure). `builtSurfaces` collects the index of every surface that
 * published a loop, for the "built N of M profile areas" accounting. What is
 * BUILT is unchanged - the same `allLoops` as always - but a caller that wants
 * to name the failure can read these alongside it.
 */
export function extractProfileLoops(
  surfaces: Dict[],
  diagnostics?: ProfileLoopDiag[],
  builtSurfaces?: number[],
): Dict[][] {
  if (!surfaces || surfaces.length === 0) return []
  const TOL = TOL_LOOP_CLOSURE
  const merged = mergedVertexPositions(surfaces)

  const dist2d = (a: number[], b: number[]): number =>
    Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2)

  const allLoops: Dict[][] = []
  // A nested loop is published twice by the sketch area model: as the filled
  // area inside the curve, and as the hole of the area around it (nest_surfaces
  // copies each nested loop into its container's holes). In a profile that
  // boundary is ONE loop. Keeping both reaches OCC as an outer with two
  // coincident hole wires, so a washer comes out as V_outer - 2 * V_inner --
  // negative for a bore wider than the wall. Only a loop another AREA already
  // published is dropped here; an area that repeats a loop in its own data is
  // malformed and validateSketchArea still refuses it.
  const published = new Set<string>()
  const publish = (loop: Dict[], key: string): void => {
    if (published.has(key)) return
    published.add(key)
    allLoops.push(loop)
  }
  for (const [surfaceIndex, surface] of surfaces.entries()) {
    const mine = new Set<string>()
    const publishHere = (loop: Dict[]): void => {
      builtSurfaces?.push(surfaceIndex)
      // loopGeometryKey canonicalizes the collinear pieces, so a boundary
      // published by two areas in different piece counts still reads as the
      // same loop. The loop itself stays as traced: classification needs the
      // pieces, and the solid builder fuses after it has decided the groups.
      const key = loopGeometryKey(loop as LoopEdge[])
      if (mine.has(key)) {
        // A repeat inside this area's own boundary/holes is the gate's to
        // refuse, not the assembler's to silently fold.
        allLoops.push(loop)
        return
      }
      mine.add(key)
      publish(loop, key)
    }
    // Emit the outer boundary and every inner hole as separate loops;
    // classifyLoops re-nests them (outer + holes) for the OCC face.
    const holes = (surface.holes as Dict[][]) ?? []
    for (const boundary of [(surface.boundary as Dict[]) ?? [], ...holes]) {
      if (boundary.length === 0) continue

      // A full ellipse is a single self-closed edge with no shared endpoints: it is
      // its own complete loop. (The endpoint-chaining below needs start/end edges,
      // which a full ellipse lacks; a sliced ellipse arrives as ellipse_arc edges.)
      for (const e of boundary) if (e.kind === 'ellipse') publishHere([e])

      const rawEdges: [number[], number[], Dict][] = []
      for (const e of boundary) {
        if (e.kind === 'ellipse') continue
        const se = onMergedVertices(e, merged)
        const s = se.start as number[] | undefined | null
        const en = se.end as number[] | undefined | null
        if (s === undefined || s === null || en === undefined || en === null) continue
        // A zero-length fragment of a duplicate split (a near-tangent line/arc
        // root a hair inside the arc) bounds nothing, and OCC would build it as
        // a micro sliver beside the real face. Dropping it joins the two
        // neighbours at that vertex; the loop stays closed.
        if (isMergedFragment(e)) continue
        rawEdges.push([s, en, se])
      }
      if (rawEdges.length < 1) continue

      const used = new Set<number>()
      let current = [...rawEdges[0][0]]
      const loop: Dict[] = []
      let closed = false

      for (let _i = 0; _i < rawEdges.length; _i++) {
        let foundNext = false
        for (let i = 0; i < rawEdges.length; i++) {
          if (used.has(i)) continue
          const [s, e, edict] = rawEdges[i]
          const forward = dist2d(current, s) <= TOL
          const reverse = dist2d(current, e) <= TOL
          if (forward || reverse) {
            if (forward) {
              loop.push(edict)
              current = [...e]
            } else {
              const rev: Dict = { ...edict }
              rev.start = [...(edict.end as number[])]
              rev.end = [...(edict.start as number[])]
              // Arc and elliptical-arc carry an angle range + winding that must flip
              // too, else the OCC edge builder rebuilds the wrong (stale) curve.
              if (edict.kind === 'arc' || edict.kind === 'ellipse_arc') {
                rev.angle_start_deg = (edict.angle_end_deg as number) ?? 0
                rev.angle_end_deg = (edict.angle_start_deg as number) ?? 0
                rev.ccw = !((edict.ccw as boolean) ?? true)
              }
              // A fit spline is built from its poles, not from start/end: the
              // chain has to be reversed and its knots reflected (u_max - u) or
              // start pairs with the last pole of a curve still running the old
              // way. Same rule as the Rust `rev` and the sweep spine.
              if (edict.kind === 'fit_spline') {
                const poles = edict.poles as number[][] | undefined
                const knots = edict.knots as number[] | undefined
                if (Array.isArray(poles)) rev.poles = [...poles].reverse().map((p) => [...p])
                if (Array.isArray(knots) && knots.length > 0) {
                  const uMax = knots[knots.length - 1]
                  rev.knots = [...knots].reverse().map((u) => uMax - u)
                }
              }
              loop.push(rev)
              current = [...s]
            }
            used.add(i)
            foundNext = true
            break
          }
        }
        if (!foundNext) {
          // The chain ran out before closing: the remaining edges cannot form
          // this loop. Emitting nothing made the caller report "no closed profile
          // found", which is true but names neither the area nor the gap.
          diagnostics?.push({
            kind: 'unclosed',
            startedAt: rawEdges[0][0],
            used: used.size,
            total: rawEdges.length,
            surface: surfaceIndex,
          })
          break
        }
        if (dist2d([...rawEdges[0][0]], current) <= TOL && loop.length >= 1) {
          closed = true
          publishHere(loop)
          // The chain closed, but any edge left unconsumed is a second defect:
          // it is part of the same boundary and is being silently discarded.
          const leftover = rawEdges.length - used.size
          if (leftover > 0) {
            diagnostics?.push({ kind: 'leftover', leftover, total: rawEdges.length, surface: surfaceIndex })
          }
          break
        }
      }
      // The outer bound is rawEdges.length, so a chain that consumed EVERY edge
      // without closing back to the start never reaches the foundNext=false
      // branch above (it runs out of iterations first). Same failure, one bound
      // later: name it too. The `used === total` test keeps the two from
      // double-reporting (foundNext=false only fires while edges remain).
      if (!closed && loop.length > 0 && rawEdges.length - used.size === 0) {
        diagnostics?.push({
          kind: 'unclosed',
          startedAt: rawEdges[0][0],
          used: used.size,
          total: rawEdges.length,
          surface: surfaceIndex,
        })
      }
    }
  }

  return allLoops
}

/** The loops one profile reference resolved to, and the sketch they lie on. */
export interface ProfileReferenceLoops {
  sketchId: string
  loops: Dict[][]
  // `area` is a viewport-picked filled region. A whole sketch and a picked
  // curve (`entity:`) keep the even/odd curve fill.
  kind?: 'area' | 'curve' | 'sketch'
}

/**
 * Join the loops of several profile references into the one list a feature
 * builds.
 *
 * Picked areas (`?` refs) from more than one sketch that overlap (their filled
 * regions share material, or their borders cross, match or share a segment) are
 * refused by name: unioning them needs a real planar boolean, which this path
 * does not build. Only a pair with a picked area takes this rule; a whole-sketch
 * pair and picked curves stay on the even/odd fill, and a curve crossing or
 * touching another sketch's area is refused while one in its empty bore is not.
 * Picked areas clear of each other, including an area inside another's empty
 * bore, still combine, and one sketch's picked areas keep their border-dropping
 * union.
 *
 * A sketch named once passes through untouched, and references of one sketch
 * keep the existing border-dropping union. A repeat inside ONE reference is
 * malformed and stays, for `sketchLoopsToFace` to refuse.
 */
export function joinProfileReferences(references: ProfileReferenceLoops[]): Dict[][] {
  const asGiven = references.flatMap((r) => r.loops)
  if (references.length <= 1) return asGiven
  const kinds = references.map((r) => r.kind ?? 'sketch')
  const hasArea = kinds.includes('area')
  const uses = new Set(references.map((r) => r.sketchId))
  if (!hasArea || uses.size === 1) return legacyJoinProfileReferences(references)
  if (areaReferencesOverlap(references, kinds)) throw crossSketchOverlapError()
  return legacyJoinProfileReferences(references)
}

/**
 * The original join for one sketch's references (and for whole-sketch/curve
 * profiles): merges a loop a reference carries as a hole and another fills, and
 * drops a loop two references both fill, leaving the rest to even/odd nesting.
 */
function legacyJoinProfileReferences(references: ProfileReferenceLoops[]): Dict[][] {
  const asGiven = references.flatMap((r) => r.loops)
  const uses = new Map<string, number>()
  for (const { sketchId } of references) uses.set(sketchId, (uses.get(sketchId) ?? 0) + 1)
  if (uses.size === references.length) return asGiven

  interface JoinedLoop {
    loop: Dict[]
    sketchId: string
    outline: LoopOutline
    reference: number
    filled: boolean
    hole: boolean
  }
  const all: JoinedLoop[] = []
  references.forEach(({ sketchId, loops }, reference) => {
    const { depth, container } = loopContainment(loops as LoopEdge[][], CENTROID_ARC_SAMPLES)
    const groups = fillGroups(loops as LoopEdge[][], depth, container)
    const filled = new Set(groups.map((g) => g.outer))
    const holes = new Set(groups.flatMap((g) => g.holes))
    loops.forEach((loop, i) => {
      const outline = loopOutline(loop as LoopEdge[])
      const seen = all.find((j) =>
        j.sketchId === sketchId && j.reference !== reference && sameLoop(j.outline, outline))
      if (seen === undefined) {
        all.push({ loop, sketchId, outline, reference, filled: filled.has(i), hole: holes.has(i) })
        return
      }
      seen.filled ||= filled.has(i)
      seen.hole ||= holes.has(i)
    })
  })
  const joined = all.filter((j) => !(j.filled && j.hole))
  if (uses.size > 1) {
    const { container } = loopContainment(joined.map((j) => j.loop as LoopEdge[]), CENTROID_ARC_SAMPLES)
    const overlaps = container.some((c, i) =>
      c >= 0 && joined[c].sketchId !== joined[i].sketchId && joined[c].filled)
    if (overlaps) return asGiven
  }
  // Every area touching a disc may be picked too; the mark keeps the disc from
  // being read as the hole they leave.
  return joined.map((j) => (j.filled && (uses.get(j.sketchId) ?? 0) > 1
    ? j.loop.map((e) => ({ ...e, [PICKED_FILL]: true }))
    : j.loop))
}

type UnionPoint = [number, number]
type UnionBbox = [number, number, number, number]

// Overlap probes sit off the render and area sampling: a small crossing or
// sliver between two conics must still read as overlap, not as disjoint.
const OVERLAP_ARC_SAMPLES = 256

function closedPolygon(loop: LoopEdge[], samples = OVERLAP_ARC_SAMPLES): UnionPoint[] {
  const raw = loopPts(loop, samples) as number[][]
  const out: UnionPoint[] = []
  for (const p of raw) {
    const prev = out[out.length - 1]
    if (prev !== undefined && Math.hypot(p[0] - prev[0], p[1] - prev[1]) <= 1e-12) continue
    out.push([p[0], p[1]])
  }
  if (out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-12) out.pop()
  }
  return out
}

function polygonBbox(poly: UnionPoint[]): UnionBbox {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of poly) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return [minX, minY, maxX, maxY]
}

function bboxesOverlap(a: UnionBbox, b: UnionBbox, tol: number): boolean {
  return a[0] <= b[2] + tol && b[0] <= a[2] + tol && a[1] <= b[3] + tol && b[1] <= a[3] + tol
}

function pointSegmentDistanceSq(p: UnionPoint, a: UnionPoint, b: UnionPoint): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  if (len2 <= 1e-24) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  const qx = a[0] + t * dx
  const qy = a[1] + t * dy
  return (p[0] - qx) ** 2 + (p[1] - qy) ** 2
}

function pointPolygonDistance(p: UnionPoint, poly: UnionPoint[]): number {
  let best = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    best = Math.min(best, pointSegmentDistanceSq(p, a, b))
  }
  return Math.sqrt(best)
}

/** Vertices and edge midpoints of a closed polygon. */
function boundarySamples(poly: UnionPoint[]): UnionPoint[] {
  const out: UnionPoint[] = []
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    out.push(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
  }
  return out
}

function collinearProjectionOverlap(
  a: UnionPoint, b: UnionPoint, c: UnionPoint, d: UnionPoint,
): boolean {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len = Math.hypot(dx, dy)
  if (len <= TOL_LOOP_CLOSURE) return false
  const ux = dx / len
  const uy = dy / len
  const tc = (c[0] - a[0]) * ux + (c[1] - a[1]) * uy
  const td = (d[0] - a[0]) * ux + (d[1] - a[1]) * uy
  const lo = Math.max(0, Math.min(tc, td))
  const hi = Math.min(len, Math.max(tc, td))
  return hi - lo > TOL_LOOP_CLOSURE
}

/**
 * Whether two boundary segments properly cross or lie on top of each other
 * for a positive length. A single shared endpoint is left to the touch and
 * containment checks, so two merely tangent areas are not called overlapping.
 */
function segmentsOverlapOrCross(
  a: UnionPoint, b: UnionPoint, c: UnionPoint, d: UnionPoint,
): boolean {
  const abx = b[0] - a[0]
  const aby = b[1] - a[1]
  const cdx = d[0] - c[0]
  const cdy = d[1] - c[1]
  const lenAB = Math.hypot(abx, aby)
  const lenCD = Math.hypot(cdx, cdy)
  if (lenAB <= TOL_LOOP_CLOSURE || lenCD <= TOL_LOOP_CLOSURE) return false
  const cross = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx
  const o1 = cross(abx, aby, c[0] - a[0], c[1] - a[1])
  const o2 = cross(abx, aby, d[0] - a[0], d[1] - a[1])
  const o3 = cross(cdx, cdy, a[0] - c[0], a[1] - c[1])
  const o4 = cross(cdx, cdy, b[0] - c[0], b[1] - c[1])
  const tol1 = TOL_LOOP_CLOSURE * lenAB
  const tol2 = TOL_LOOP_CLOSURE * lenCD
  const sign = (v: number, tol: number): -1 | 0 | 1 => (v > tol ? 1 : v < -tol ? -1 : 0)
  const s1 = sign(o1, tol1)
  const s2 = sign(o2, tol1)
  const s3 = sign(o3, tol2)
  const s4 = sign(o4, tol2)
  if (s1 !== 0 && s2 !== 0 && s1 !== s2 && s3 !== 0 && s4 !== 0 && s3 !== s4) return true
  if (s1 === 0 && s2 === 0 && collinearProjectionOverlap(a, b, c, d)) return true
  if (s3 === 0 && s4 === 0 && collinearProjectionOverlap(c, d, a, b)) return true
  return false
}

function polygonBoundariesCross(a: UnionPoint[], b: UnionPoint[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i]
    const a1 = a[(i + 1) % a.length]
    for (let j = 0; j < b.length; j++) {
      if (segmentsOverlapOrCross(a0, a1, b[j], b[(j + 1) % b.length])) return true
    }
  }
  return false
}

interface SketchFace {
  outer: LoopEdge[]
  holes: LoopEdge[][]
  outerPoly: UnionPoint[]
  holePolys: UnionPoint[][]
  outerBox: UnionBbox
  holeBoxes: UnionBbox[]
  boundaryPoints: UnionPoint[]
}

function referenceFaces(loops: Dict[][]): SketchFace[] {
  const typed = loops as LoopEdge[][]
  if (typed.length === 0) return []
  const { depth, container } = loopContainment(typed, CENTROID_ARC_SAMPLES)
  return fillGroups(typed, depth, container).map((group) => {
    const outer = typed[group.outer]
    const holes = group.holes.map((i) => typed[i])
    const outerPoly = closedPolygon(outer)
    const holePolys = holes.map((h) => closedPolygon(h))
    return {
      outer,
      holes,
      outerPoly,
      holePolys,
      outerBox: polygonBbox(outerPoly),
      holeBoxes: holePolys.map(polygonBbox),
      boundaryPoints: [outerPoly, ...holePolys].flatMap(boundarySamples),
    }
  })
}

function pointStrictlyInFace(p: UnionPoint, face: SketchFace): boolean {
  if (!pointInLoop(p, face.outer, OVERLAP_ARC_SAMPLES)) return false
  if (pointPolygonDistance(p, face.outerPoly) <= TOL_LOOP_CLOSURE) return false
  for (let i = 0; i < face.holes.length; i++) {
    if (pointInLoop(p, face.holes[i], OVERLAP_ARC_SAMPLES)) return false
    if (pointPolygonDistance(p, face.holePolys[i]) <= TOL_LOOP_CLOSURE) return false
  }
  return true
}

function facesOverlap(a: SketchFace, b: SketchFace): boolean {
  if (!bboxesOverlap(a.outerBox, b.outerBox, TOL_LOOP_CLOSURE)) return false
  const polysA = [a.outerPoly, ...a.holePolys]
  const polysB = [b.outerPoly, ...b.holePolys]
  for (let i = 0; i < polysA.length; i++) {
    const boxA = i === 0 ? a.outerBox : a.holeBoxes[i - 1]
    for (let j = 0; j < polysB.length; j++) {
      const boxB = j === 0 ? b.outerBox : b.holeBoxes[j - 1]
      if (!bboxesOverlap(boxA, boxB, TOL_LOOP_CLOSURE)) continue
      if (polygonBoundariesCross(polysA[i], polysB[j])) return true
    }
  }
  for (const p of a.boundaryPoints) {
    if (pointStrictlyInFace(p, b)) return true
  }
  for (const p of b.boundaryPoints) {
    if (pointStrictlyInFace(p, a)) return true
  }
  return false
}

/**
 * Whether two references from different sketches take part in the picked-area
 * overlap rule. A whole sketch and a picked curve keep the even/odd curve fill,
 * so only a pair with a picked area (`?` ref) can overlap by this rule.
 */
function areaOverlapPair(kinds: readonly string[], i: number, j: number): boolean {
  return kinds[i] === 'area' || kinds[j] === 'area'
}

/**
 * Whether a participating pair of references overlaps: filled regions share
 * material, their borders cross or share a segment, or an outline matches.
 * Areas lying wholly in another's empty bore do not overlap; matching outlines
 * do, because the union there needs a real planar boolean.
 */
function areaReferencesOverlap(
  references: ProfileReferenceLoops[],
  kinds: readonly string[],
): boolean {
  const faces = references.map((r) => referenceFaces(r.loops))
  const outlines = references.map((r) =>
    r.loops.map((loop) => loopOutline(loop as LoopEdge[])))
  for (let i = 0; i < references.length; i++) {
    for (let j = i + 1; j < references.length; j++) {
      if (references[i].sketchId === references[j].sketchId) continue
      if (!areaOverlapPair(kinds, i, j)) continue
      if (outlines[i].some((a) => outlines[j].some((b) => sameLoop(a, b)))) return true
      const loopsI = references[i].loops as LoopEdge[][]
      const loopsJ = references[j].loops as LoopEdge[][]
      if (loopsI.some((a) => loopsJ.some((b) => loopsShareBoundary(a, b)))) return true
      for (const a of faces[i]) {
        for (const b of faces[j]) {
          if (facesOverlap(a, b)) return true
        }
      }
    }
  }
  return false
}

function crossSketchOverlapError(): Error {
  return new Error(
    'the profile picks sketch areas from different sketches that overlap; ' +
      'unioning overlapping picked areas is not supported, build them in separate features',
  )
}

/**
 * The stamped reason of every area in `surfaces` that will not build.
 *
 * This is what makes the `buildable`/`reason` stamp reach a human. The gate runs
 * in the solver worker and marks the area in the viewport, but the moment the
 * user actually needs the sentence is when they picked that area as a profile
 * and the feature refused: "no closed profile found" answers what happened and
 * not why. Reusing the existing red-feature message costs one line at each leaf
 * and needs no new UI surface.
 */
export function unbuildableAreaReasons(surfaces: Dict[]): string[] {
  const out: string[] = []
  for (const surface of surfaces) {
    if (surface.buildable !== false) continue
    const reason = typeof surface.reason === 'string' ? surface.reason : 'no reason recorded'
    if (!out.includes(reason)) out.push(reason)
  }
  return out
}

/**
 * Turn `extractProfileLoops`'s loop-chain diagnostics into the same kind of
 * sentences `unbuildableAreaReasons` produces, so a caller that collects one
 * list for its "no closed profile found" message can fold both in.
 */
export function loopDiagReasons(diags: ProfileLoopDiag[]): string[] {
  const out: string[] = []
  for (const d of diags) {
    if (d.kind === 'unclosed') {
      out.push(
        `a sketch-area boundary chain is unclosed (${d.used} of ${d.total} edges ` +
        'connected before the chain ran out)',
      )
    } else {
      out.push(
        `a sketch-area boundary left ${d.leftover} of ${d.total} edge(s) unused ` +
        'after its first closed loop',
      )
    }
  }
  return out
}

/** How a profile reference's area set fared, for the partial-profile report. */
export interface ProfileAreaReport {
  // Areas in the referenced set that produced at least one loop.
  built: number
  // Areas the reference names: every area of a whole sketch, or picked ones.
  total: number
  // One sentence per distinct failure, empty when the whole set built.
  reasons: string[]
}

/**
 * The "built N of M profile areas" accounting for one profile reference.
 *
 * `surfaces` must be the REFERENCED set, not the sketch: a whole-sketch ref
 * names every area, an area pick names only the picked ones. An area the user
 * deliberately did not pick is not unbuildable and must not be reported as
 * such, or a broken area elsewhere in the sketch would turn an unrelated
 * extrude partial.
 *
 * `builtSurfaces` is `extractProfileLoops`'s index list (one entry per
 * published loop). A documented diagnostic is a failure even when the boundary
 * still published a loop: its leftover edges were dropped from the profile.
 */
export function profileAreaReport(
  surfaces: Dict[],
  builtSurfaces: number[] | undefined,
  diags: ProfileLoopDiag[],
): ProfileAreaReport {
  const total = surfaces.length
  const builtSet = new Set(builtSurfaces ?? [])
  const failed = new Set<number>()
  if (builtSurfaces === undefined) {
    surfaces.forEach((surface, i) => {
      if (surface.buildable === false) failed.add(i)
    })
  } else {
    surfaces.forEach((_, i) => {
      if (!builtSet.has(i)) failed.add(i)
    })
  }
  for (const d of diags) {
    if (typeof d.surface === 'number' && d.surface >= 0 && d.surface < total) failed.add(d.surface)
  }
  const reasons: string[] = []
  for (const i of [...failed].sort((a, b) => a - b)) {
    const reason = surfaces[i].buildable === false ? surfaces[i].reason : undefined
    if (typeof reason === 'string' && !reasons.includes(reason)) reasons.push(reason)
  }
  for (const reason of loopDiagReasons(diags)) {
    if (!reasons.includes(reason)) reasons.push(reason)
  }
  return { built: total - failed.size, total, reasons }
}

/**
 * Why a sketch with curves has no closed area at all: the nearest pair of free
 * endpoints and how far apart they sit.
 *
 * The area builder merges endpoints only within TOL_TOPOLOGY_MERGE, so two ends
 * a hand-typed coordinate apart (an arc end computed to four digits) never
 * join and the sketch yields no area. The bare "no closed profile found" gives
 * no hint where; this names the gap.
 *
 * `unmet` is the topology's `unmet_contacts` list: a declared contact the
 * builder refused to weld because its realised gap exceeded the sketch's
 * verdict width. When one of those sits on the open ends, the authored
 * constraint id is named, which is the sentence the user can act on ("the
 * coincident I made is not actually met").
 *
 * `unclear` is the topology's `unclear_areas` list: places where a closed
 * outline still lost its area because curves ran too close to tell which area
 * lay between them. Those have no open ends, so the hint names the curves
 * there instead (by kind and per-kind ordinal, never the raw id).
 *
 * Returns null when every endpoint pairs up, there are fewer than two free
 * ends, and no area is unclear.
 */
export function openJointHint(
  edges: Dict[],
  unmet: Dict[] = [],
  unclear: Dict[] = [],
  sketch?: SketchNamingSource,
): string | null {
  const f = (p: number[]): string => `(${+p[0].toFixed(6)}, ${+p[1].toFixed(6)})`
  const list = (names: string[]): string =>
    names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  const reasons: string[] = []
  for (const u of unclear) {
    const ids = Array.isArray(u.entities) ? (u.entities as unknown[]).filter((x): x is string => typeof x === 'string') : []
    if (ids.length === 0) continue
    const names = ids.map((id) => entityDisplayName(sketch, id) ?? 'a curve')
    const at = Array.isArray(u.at) ? (u.at as number[]) : null
    const where = at && typeof at[0] === 'number' && typeof at[1] === 'number' ? ` near ${f(at)}` : ''
    const subject = list(names)
    reasons.push(
      names.length === 1
        ? `${subject} crosses itself${where}, so the area there could not be told apart`
        : `${subject} run too close together${where} to tell which area lies between them`,
    )
  }
  const ends: number[][] = []
  for (const e of edges) {
    const s = e.start as number[] | undefined
    const t = e.end as number[] | undefined
    if (!s || !t) continue
    ends.push(s, t)
  }
  const free = ends.filter((p, i) =>
    !ends.some((q, j) => j !== i && Math.hypot(p[0] - q[0], p[1] - q[1]) <= TOL_TOPOLOGY_MERGE))
  let best: { gap: number; a: number[]; b: number[] } | null = null
  for (let i = 0; i < free.length; i++) {
    for (let j = i + 1; j < free.length; j++) {
      const gap = Math.hypot(free[i][0] - free[j][0], free[i][1] - free[j][1])
      if (best === null || gap < best.gap) best = { gap, a: free[i], b: free[j] }
    }
  }
  if (best !== null) {
    let hint =
      `the sketch has no closed area; its nearest open ends ${f(best.a)} and ${f(best.b)} ` +
      `are ${+best.gap.toPrecision(3)} apart and join only within ${TOL_TOPOLOGY_MERGE}`
    const near = (p: unknown, q: number[]): boolean =>
      Array.isArray(p) && Math.hypot(p[0] - q[0], p[1] - q[1]) <= TOL_TOPOLOGY_MERGE
    for (const c of unmet) {
      if (near(c.a, best.a) || near(c.a, best.b) || near(c.b, best.a) || near(c.b, best.b)) {
        const gap = typeof c.gap === 'number' ? +c.gap.toPrecision(3) : '?'
        hint += `; declared contact ${String(c.id)} is not met: gap ${gap}`
        break
      }
    }
    reasons.push(hint)
  }
  return reasons.length ? reasons.join('; ') : null
}
