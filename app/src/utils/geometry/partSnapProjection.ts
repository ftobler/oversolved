// PURE LOGIC -- no Three.js, no React refs, no R3F hooks.
// This file must be importable in a plain vitest test without a DOM.
import type { PlaneTransform, EdgeData, Sketch } from '@/types/cad'
import type { PartRenderItem } from '@/utils/partRender'
import { stripRefSigil } from '@/utils/refSigil'
import { projectedEdgeFacts } from '@/kernel/features/projectionLowering'

/** Sentinel prefix for body-snap featureIds in synthetic otherSketches entries.
 *  The snap target's `partSource` names the body element; the prefix only keys
 *  the synthetic sketch set. */
export const PART_SNAP_FEAT_PREFIX = '__body__'

/** Project a 3D world point onto the sketch plane, returning 2D local coordinates.
 *  PlaneTransform.rotation stores axes as rows: [x0,x1,x2, y0,y1,y2, n0,n1,n2]. */
export function projectWorldToSketch(
  worldPoint: readonly [number, number, number],
  planeTransform: Pick<PlaneTransform, 'rotation' | 'origin'>,
): [number, number] {
  const r = planeTransform.rotation
  const o = planeTransform.origin
  const dx = worldPoint[0] - o[0]
  const dy = worldPoint[1] - o[1]
  const dz = worldPoint[2] - o[2]
  return [
    dx * r[0] + dy * r[1] + dz * r[2],
    dx * r[3] + dy * r[4] + dz * r[5],
  ]
}

/** The inverse of `projectWorldToSketch`: a sketch-local point lifted onto its
 *  plane in world coordinates. */
export function projectSketchToWorld(
  local: readonly [number, number],
  planeTransform: Pick<PlaneTransform, 'rotation' | 'origin'>,
): [number, number, number] {
  const r = planeTransform.rotation
  const o = planeTransform.origin
  return [
    o[0] + local[0] * r[0] + local[1] * r[3],
    o[1] + local[0] * r[1] + local[1] * r[4],
    o[2] + local[0] * r[2] + local[1] * r[5],
  ]
}

/** World-space normal of a plane transform. Its rotation stores the axes as rows
 *  [x_axis, y_axis, normal], so the last triplet is the normal. */
export function planeTransformNormal(
  planeTransform: Pick<PlaneTransform, 'rotation'>,
): [number, number, number] {
  const r = planeTransform.rotation
  return [r[6], r[7], r[8]]
}

/** Derive a PlaneTransform for a builtin sketch plane when no backend transform is available. */
export function builtinPlaneTransform(plane: string): PlaneTransform | null {
  const p = stripRefSigil(plane, '@')
  if (p === 'builtin_plane_front') {
    return { rotation: [1, 0, 0,  0, 1, 0,  0, 0, 1], origin: [0, 0, 0] }
  }
  if (p === 'builtin_plane_top') {
    // Rx(-π/2): local x→world x, local y→world -z, local z→world y
    return { rotation: [1, 0, 0,  0, 0, -1,  0, 1, 0], origin: [0, 0, 0] }
  }
  if (p === 'builtin_plane_right') {
    // Ry(+π/2): local x→world -z, local y→world y, local z→world x
    return { rotation: [0, 0, -1,  0, 1, 0,  1, 0, 0], origin: [0, 0, 0] }
  }
  return null
}

/** The body element a synthetic snap entry names, so the snap target carries
 *  the query the constraint must project instead of parsing it out of a
 *  synthetic id. `point` is a body vertex, `line` a line edge or a circular
 *  path (the projected entity), `center` a conic edge's centre point. */
export interface PartSnapSource {
  query: string
  role: 'point' | 'line' | 'center'
  kind: string
}

/** The body facts one snap sketch is built from. Queries are index-aligned with
 *  their geometry; a hidden display index is skipped so a vertex or edge the
 *  viewport does not draw cannot answer the cursor. */
export interface PartSnapInput {
  vertices?: [number, number, number][]
  vertexQueries?: readonly string[]
  hiddenVertices?: readonly number[]
  edges?: EdgeData[]
  edgeQueries?: readonly string[]
  hiddenEdges?: readonly number[]
}

function planeFrameOf(planeTransform: Pick<PlaneTransform, 'rotation' | 'origin'>) {
  const r = planeTransform.rotation
  return {
    origin: planeTransform.origin,
    x_axis: [r[0], r[1], r[2]],
    y_axis: [r[3], r[4], r[5]],
  }
}

/** The projected arc of a conic edge parallel to the sketch plane, or null. */
function projectedArcPath(
  edge: EdgeData & { center: [number, number, number]; radius: number; angle_start: number; angle_end: number; axis?: number[]; x_axis?: number[] },
  planeTransform: Pick<PlaneTransform, 'rotation' | 'origin'>,
): {
  center: [number, number]; radius: number; start: [number, number]; end: [number, number]
  angle_start: number; angle_end: number
} | null {
  const [cx, cy] = projectWorldToSketch(edge.center, planeTransform)
  const axis = edge.axis
  const xAxis = edge.x_axis
  if (axis === undefined || xAxis === undefined) {
    return {
      center: [cx, cy], radius: edge.radius,
      start: [cx + edge.radius, cy], end: [cx - edge.radius, cy],
      angle_start: 0, angle_end: 360,
    }
  }
  const yAxis = [
    axis[1] * xAxis[2] - axis[2] * xAxis[1],
    axis[2] * xAxis[0] - axis[0] * xAxis[2],
    axis[0] * xAxis[1] - axis[1] * xAxis[0],
  ]
  const at = (angle: number): [number, number] => {
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    return projectWorldToSketch([
      edge.center[0] + edge.radius * (c * xAxis[0] + s * yAxis[0]),
      edge.center[1] + edge.radius * (c * xAxis[1] + s * yAxis[1]),
      edge.center[2] + edge.radius * (c * xAxis[2] + s * yAxis[2]),
    ], planeTransform)
  }
  const toDeg = (p: [number, number]) => Math.atan2(p[1] - cy, p[0] - cx) * (180 / Math.PI)
  const sa = toDeg(at(edge.angle_start))
  const ea = toDeg(at(edge.angle_end))
  const start = at(edge.angle_start)
  const end = at(edge.angle_end)
  // The lowerer mirrors the sweep for an anti-parallel source axis; the snap
  // arc reads the same winding so the foot is on the drawn edge.
  const r = planeTransform.rotation
  const dot = axis[0] * r[6] + axis[1] * r[7] + axis[2] * r[8]
  return dot <= 0
    ? { center: [cx, cy], radius: edge.radius, start: end, end: start, angle_start: ea, angle_end: sa }
    : { center: [cx, cy], radius: edge.radius, start, end, angle_start: sa, angle_end: ea }
}

/**
 * Build a synthetic 2D Sketch from body vertices and edges projected onto a
 * sketch plane. Each entry carries the body query and its role in
 * `partSource`, so a snap target keeps the identity the projection needs.
 * Line edges become segments; a conic edge parallel to the plane also becomes a
 * circle or arc path (a tilted one only contributes its centre, matching the
 * lowerer's ellipse). Spline ends are dropped: an edge end is already a body
 * vertex, so it was a duplicate candidate.
 */
export function buildPartSnapSketch(
  input: PartSnapInput,
  planeTransform: Pick<PlaneTransform, 'rotation' | 'origin'>,
): Sketch {
  const sketch: Sketch = {}
  const plane = planeFrameOf(planeTransform)
  const queryAt = (queries: readonly string[] | undefined, index: number): string | undefined =>
    queries?.[index]
  const hidden = (indices: readonly number[] | undefined, index: number): boolean =>
    indices?.includes(index) === true
  const source = (query: string | undefined, role: PartSnapSource['role'], kind: string): PartSnapSource | undefined =>
    query === undefined ? undefined : { query, role, kind }
  let vertexIndex = 0
  let lineIndex = 0
  let centreIndex = 0
  let pathIndex = 0

  for (let i = 0; i < (input.vertices?.length ?? 0); i++) {
    if (hidden(input.hiddenVertices, i)) continue
    const [x, y] = projectWorldToSketch(input.vertices![i], planeTransform)
    const partSource = source(queryAt(input.vertexQueries, i), 'point', 'point')
    sketch[`bv${vertexIndex++}`] = { x, y, ...(partSource && { partSource }) } as Sketch[string]
  }

  for (let i = 0; i < (input.edges?.length ?? 0); i++) {
    if (hidden(input.hiddenEdges, i)) continue
    const edge = input.edges![i]
    const query = queryAt(input.edgeQueries, i)
    if (edge.kind === 'line') {
      const start = projectWorldToSketch(edge.start, planeTransform)
      const end = projectWorldToSketch(edge.end, planeTransform)
      const partSource = source(query, 'line', 'line')
      sketch[`be${lineIndex++}`] = { start, end, ...(partSource && { partSource }) } as Sketch[string]
      continue
    }
    if (edge.kind === 'circle' || edge.kind === 'arc' || edge.kind === 'ellipse') {
      const [cx, cy] = projectWorldToSketch(edge.center, planeTransform)
      const facts = projectedEdgeFacts(edge.kind, edge, plane)
      const centreSource = source(query, 'center', facts.kind)
      sketch[`bec${centreIndex++}`] = { x: cx, y: cy, ...(centreSource && { partSource: centreSource }) } as Sketch[string]
      if (facts.kind !== 'circle' && facts.kind !== 'arc') continue
      if (edge.kind === 'circle') {
        const pathSource = source(query, 'line', 'circle')
        sketch[`bcp${pathIndex++}`] = {
          center: [cx, cy], radius: edge.radius, ...(pathSource && { partSource: pathSource }),
        } as Sketch[string]
      } else if (edge.kind === 'arc') {
        const arc = projectedArcPath(edge, planeTransform)
        if (arc === null) continue
        const pathSource = source(query, 'line', 'arc')
        sketch[`bcp${pathIndex++}`] = { ...arc, ...(pathSource && { partSource: pathSource }) } as Sketch[string]
      }
    }
  }

  return sketch
}

/** The slice of a render item body snapping needs: only what is drawn, and the
 *  query each element keeps. */
export type SnapPartItem = Pick<
  PartRenderItem,
  'partId' | 'vertices' | 'vertexQueries' | 'hiddenVertices'
  | 'edges' | 'edgeQueries' | 'hiddenEdges' | 'visible'
>

/**
 * Synthetic snap sketches for every body the normal render list draws, keyed by
 * the sentinel feature id (`__body__<bodyId>`) that computeDragMutation reads.
 * (Ghost mode is the edited feature's preview, not the normal render list: its
 * pick bodies are reference geometry for the edit, not snap targets.)
 *
 * Driven by the render list, not by the raw body map: a body hidden by the
 * visibility row, or one the rollback bar has not reached, is not on screen, so
 * it must not offer a vertex or an edge to snap to. Hidden geometry that still
 * answers the cursor is the same bug as hidden geometry that still picks.
 */
export function partSnapSketches(
  items: ReadonlyArray<SnapPartItem>,
  planeTransform: Pick<PlaneTransform, 'rotation' | 'origin'>,
): Record<string, Sketch> {
  const out: Record<string, Sketch> = {}
  for (const item of items) {
    if (!item.visible) continue
    const snapSketch = buildPartSnapSketch({
      vertices: item.vertices,
      vertexQueries: item.vertexQueries,
      hiddenVertices: item.hiddenVertices,
      edges: item.edges,
      edgeQueries: item.edgeQueries,
      hiddenEdges: item.hiddenEdges,
    }, planeTransform)
    if (Object.keys(snapSketch).length === 0) continue
    out[`${PART_SNAP_FEAT_PREFIX}${item.partId}`] = snapSketch
  }
  return out
}
