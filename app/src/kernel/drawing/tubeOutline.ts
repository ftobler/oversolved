/**
 * Which parts of a torus seam are seen, where the seam is the outline.
 *
 * In some views a torus has a seam for its outline. The exact line removal then
 * draws no outline there, and calls the whole seam visible or hidden after one
 * place on it: it does not see the torus cover its own seam. For the seam round
 * the tube of a full ring that is half wrong either way, the outer half is seen
 * and the inner half lies behind the front of the ring.
 *
 * So the seam is cut into pieces here, and each is asked for itself. A piece ends
 * where the surface turns from bulging toward the line of sight to hollow, or
 * where a line of the view crosses it, since only behind such a line can
 * something begin to cover it. Between two ends the answer cannot change, and
 * one ray to the viewer from the middle gives it.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { HlrRaw } from '../occ/hlr'
import type { OccModule, OccShape, OccShapeIntersector } from '../occ/occTypes'
import { shapeBndBox, type ShapeBndBox, type SurfaceFrame } from '../occ/primitives'
import { OCC_CONFUSION } from '../solverConstants'
import { cross, dot, scale } from '../../utils/vec3'
import type { EdgeData, EdgeDataCircleArc } from '../../types/cad'
import type { FaceFact } from '../occ/faceFacts'
import { frameAxes } from './sectionCut'
import { canonicalArcParams } from './canonicalArc'
import { edgeOnSilhouette } from './silhouetteGeometry'
import type { BodySourceTable } from './sourceTables'
import { HLR_SEWN, HLR_VISIBLE, type Vec3, type ViewFrame } from './types'

/** A torus seam that is the face's outline in a view, in its pieces. */
export interface TubeSeam {
  // Its canonical edge index in the drawn shape, as the HLR numbers a source.
  source: number
  // Canonical index of the face in the body's `faceFacts`.
  face: number
  pieces: OutlinePiece[]
}

/** A stretch of the seam with one answer, as a line or a circle arc of the view. */
export interface OutlinePiece {
  visible: boolean
  curve: 0 | 1
  params: number[]
}

/** The torus surface frame when the face fact carries everything the seam
 *  split needs; null skips this seam's special handling instead of throwing. */
function tubeSurface(fact: FaceFact | undefined): (SurfaceFrame & { radius: number; minor_radius: number }) | null {
  if (fact?.surfaceType !== 'torusface') return null
  const surface = fact.surfaceFrame
  if (surface === null) return null
  const { radius, minor_radius } = surface
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) return null
  if (typeof minor_radius !== 'number' || !Number.isFinite(minor_radius) || minor_radius <= 0) return null
  if (!surface.axis.every(Number.isFinite) || !surface.origin.every(Number.isFinite)) return null
  if (Math.hypot(surface.axis[0], surface.axis[1], surface.axis[2]) <= 0) return null
  return surface as SurfaceFrame & { radius: number; minor_radius: number }
}

/** Every torus seam of a body that is the outline in this view. Asked of the body
 *  and not of the HLR's segments: a seam whose ends fall on one point of the view
 *  comes back with no segment at all. */
function outlineSeams(table: BodySourceTable, frame: ViewFrame): { source: number; face: number; geom: EdgeDataCircleArc }[] {
  const seams: { source: number; faces: readonly number[]; geom: EdgeData }[] = []
  ;(table.drawn ?? table).edgeByCanon.forEach((edge, source) => {
    // A section can trim a seam, which then is in no list and still the only edge
    // with one face, or cut its face in two, which leaves it in the list.
    const faces = edge < 0 ? [] : table.edgeFaces[edge] ?? []
    if (faces.length === 1 || table.hiddenEdges.has(edge)) seams.push({ source, faces, geom: table.edges[edge] })
  })
  table.drawn?.innerEdges.forEach(({ face, geom }, source) => seams.push({ source, faces: [face], geom }))
  return seams.flatMap(({ source, faces, geom }) => {
    if (geom.kind !== 'circle' && geom.kind !== 'arc') return []
    const face = faces.find((canon) => {
      const fact = table.faceFacts[canon]
      return tubeSurface(fact) !== null && fact !== undefined && edgeOnSilhouette(geom, fact, frame)
    })
    return face === undefined ? [] : [{ source, face, geom }]
  })
}

type Point = [number, number]

const TURN = 2 * Math.PI
// Two ends closer than this are one: a line that touches the seam where the
// surface turns must not leave a sliver there.
const SAME_ANGLE = 1e-6
// A ray along the outline would graze the torus. It starts beside the surface by
// this part of the tube radius.
const BESIDE = 1e-4
const CONIC_STEPS = 64
// A line may end right on the seam, at a corner of what covers it.
const SLACK = 1e-9

/** `a`, moved `k` times along `b`. */
function moved(a: Vec3, b: Vec3, k: number): Vec3 {
  return [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]]
}

function unit(a: Vec3): Vec3 {
  return scale(a, 1 / Math.hypot(...a))
}

/** What a seam lies on in the view: a circle, or a line where it is seen from
 *  the side. */
interface Carrier {
  // How far a point is off it, with a sign for the side.
  side: (point: Point) => number
  // Where along a straight piece, from 0 to 1, it is met.
  alongLine: (from: Point, to: Point) => number[]
}

function circleCarrier([cx, cy]: Point, r: number): Carrier {
  return {
    side: ([x, y]) => Math.hypot(x - cx, y - cy) - r,
    alongLine: ([x0, y0], [x1, y1]) => {
      const [dx, dy, ex, ey] = [x1 - x0, y1 - y0, x0 - cx, y0 - cy]
      const a = dx * dx + dy * dy
      const b = ex * dx + ey * dy
      const root = Math.sqrt(b * b - a * (ex * ex + ey * ey - r * r))
      // A line that passes the circle gives no number and falls through.
      return [(-b - root) / a, (-b + root) / a]
    },
  }
}

function lineCarrier([px, py]: Point, [ex, ey]: Point): Carrier {
  const side = ([x, y]: Point) => (x - px) * ey - (y - py) * ex
  return {
    side,
    alongLine: (from, to) => {
      const [a, b] = [side(from), side(to)]
      // One that runs along it can only begin or end to cover it.
      return Math.abs(a) < SLACK && Math.abs(b) < SLACK ? [0, 1] : [a / (a - b)]
    },
  }
}

/** Where a round piece of the view meets a carrier: a change of side between two
 *  samples, closed in on. */
function conicOn(at: (t: number) => Point, from: number, to: number, { side }: Carrier): Point[] {
  const found: Point[] = []
  let [low, before] = [from, side(at(from))]
  for (let i = 1; i <= CONIC_STEPS; i++) {
    const high = from + ((to - from) * i) / CONIC_STEPS
    const after = side(at(high))
    if (before * after <= 0) {
      let [a, b] = [low, high]
      for (let k = 0; k < 40; k++) {
        const middle = (a + b) / 2
        if (before * side(at(middle)) <= 0) b = middle
        else a = middle
      }
      found.push(at(b))
    }
    ;[low, before] = [high, after]
  }
  return found
}

/** Where a segment of the view meets a carrier. */
function segmentOn(curve: number, p: Float64Array, carrier: Carrier): Point[] {
  if (curve === 0 || curve === 3) {
    const points: Point[] = curve === 0
      ? [[p[0], p[1]], [p[2], p[3]]]
      : Array.from({ length: p[0] }, (_, i): Point => [p[1 + 2 * i], p[2 + 2 * i]])
    return points.slice(1).flatMap((to, i) => {
      const from = points[i]
      return carrier.alongLine(from, to)
        .filter(s => s >= -SLACK && s <= 1 + SLACK)
        .map((s): Point => [from[0] + s * (to[0] - from[0]), from[1] + s * (to[1] - from[1])])
    })
  }
  const [a, b, turn, from, to] = curve === 1 ? [p[2], p[2], 0, p[3], p[4]] : [p[2], p[3], p[4], p[5], p[6]]
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
  return conicOn((t) => {
    const [x, y] = [a * Math.cos(t), b * Math.sin(t)]
    return [p[0] + x * cos - y * sin, p[1] + x * sin + y * cos]
  }, from, to, carrier)
}

/** Whether a ray meets a box, so that a shape beside it is never searched. */
function meetsBox(from: Vec3, along: Vec3, { min, max }: ShapeBndBox): boolean {
  let [near, far] = [0, Infinity]
  for (let i = 0; i < 3; i++) {
    // Along an axis the ray does not travel in, it is inside for good or never.
    if (along[i] === 0) {
      if (from[i] < min[i] || from[i] > max[i]) return false
      continue
    }
    const [a, b] = [(min[i] - from[i]) / along[i], (max[i] - from[i]) / along[i]]
    near = Math.max(near, Math.min(a, b))
    far = Math.min(far, Math.max(a, b))
  }
  return near <= far
}

/** Asks whether anything of the shapes stands between a point and the viewer.
 *  A shape is prepared when the first ray comes near it. */
function coverTest(
  oc: OccModule,
  scope: DisposeScope,
  shapes: readonly OccShape[],
  toViewer: Vec3,
): (from: Vec3, clear: number) => boolean {
  const direction = scope.track(new oc.gp_Dir_5(...toViewer))
  const boxes = shapes.map(shape => shapeBndBox(oc, scope, shape))
  const prepared = new Map<number, OccShapeIntersector>()
  return (from, clear) => {
    const line = scope.track(new oc.gp_Lin_3(scope.track(new oc.gp_Pnt_3(...from)), direction))
    return shapes.some((shape, index) => {
      if (!meetsBox(from, toViewer, boxes[index])) return false
      let search = prepared.get(index)
      if (search === undefined) {
        search = scope.track(new oc.IntCurvesFace_ShapeIntersector())
        search.Load(shape, OCC_CONFUSION)
        prepared.set(index, search)
      }
      // What the start only touches, a face the seam lies in, covers nothing.
      search.Perform_1(line, clear, 1e9)
      return search.IsDone() && search.NbPnt() > 0
    })
  }
}

/**
 * The torus seams that are outline in one view, by body row. `shapes` is what the
 * view shows, and `raw` its HLR result with a body row as each segment's shape:
 * its lines are where something may begin to cover a seam.
 */
export function tubeOutline(
  oc: OccModule,
  scope: DisposeScope,
  tables: readonly BodySourceTable[],
  shapes: readonly OccShape[],
  raw: HlrRaw,
  frame: ViewFrame,
): TubeSeam[][] {
  const found = tables.map(table => outlineSeams(table, frame))
  // Most views have none, and then nothing here costs anything.
  if (found.every(seams => seams.length === 0)) return found.map(() => [])
  const axes = frameAxes(frame)
  const toViewer = scale(frame.dir, -1)
  const flat = (v: Vec3): Point => [dot(v, axes.x), dot(v, axes.y)]
  const covered = coverTest(oc, scope, shapes, toViewer)

  /** Where the drawn lines cross what a seam lies on. A line hidden itself has
   *  its cover before and after it; only a seam may be called hidden wrongly. */
  const crossings = (body: number, source: number, carrier: Carrier): Point[] => {
    const out: Point[] = []
    for (let i = 0; i < raw.segClass.length; i++) {
      if ((raw.segClass[i] & (HLR_VISIBLE | HLR_SEWN)) === 0) continue
      if (raw.segShape[i] === body && raw.segSourceKind[i] === 0 && raw.segSource[i] === source) continue
      out.push(...segmentOn(raw.segCurve[i], raw.params.subarray(raw.segParamStart[i], raw.segParamStart[i + 1]), carrier))
    }
    return out
  }

  const split = (body: number, source: number, geom: EdgeDataCircleArc, fact: FaceFact): OutlinePiece[] => {
    const surface = tubeSurface(fact)
    if (surface === null) return []
    const axis = unit(surface.axis)
    const [x, normal] = [unit(geom.x_axis), unit(geom.axis)]
    const y = cross(normal, x)
    const r = geom.radius
    const outward = (t: number) => moved(scale(x, Math.cos(t)), y, Math.sin(t))
    const pointAt = (t: number) => moved(geom.center, outward(t), r)
    const angleOf = (v: Vec3) => Math.atan2(dot(v, y), dot(v, x))
    const [cx, cy] = flat(moved(geom.center, frame.origin, -1))

    const first = geom.angle_start
    let sweep = geom.angle_end - first
    if (sweep <= 0) sweep += TURN
    const ends = [first, first + sweep]
    const cutAt = (angle: number) => {
      const t = angle - TURN * Math.floor((angle - first) / TURN)
      if (t < first + sweep && ends.every(end => Math.abs(end - t) > SAME_ANGLE)) ends.push(t)
    }

    // A seam round the tube or round the axis. The one round the axis is seen
    // along it as a circle, or from the side as a line, there and back.
    const roundTube = Math.abs(dot(normal, axis)) < 0.5
    const fromSide = Math.abs(dot(normal, toViewer)) < 0.5
    const across = cross(normal, toViewer)
    const folds = fromSide ? [angleOf(across), angleOf(scale(across, -1))] : []
    folds.forEach(cutAt)
    // Only the seam round the tube turns hollow, at its two ends along the axis.
    if (roundTube) [axis, scale(axis, -1)].forEach(way => cutAt(angleOf(way)))
    const carrier = fromSide ? lineCarrier([cx, cy], flat(across)) : circleCarrier([cx, cy], r)
    for (const [px, py] of crossings(body, source, carrier)) {
      const place = moved(scale(axes.x, px - cx), axes.y, py - cy)
      if (!fromSide) {
        cutAt(angleOf(place))
        continue
      }
      const reach = Math.acos(dot(place, across) / r)
      // A line that crosses beside the seam gives no angle.
      if (!Number.isNaN(reach)) [reach, -reach].forEach(turn => cutAt(folds[0] + turn))
    }
    ends.sort((a, b) => a - b)

    const beside = surface.minor_radius * BESIDE
    /** The side the line of sight leaves the surface on. Where that is the
     *  material, as on the hollow half of a ring, the ray meets it from inside. */
    const clearSide = (t: number): Vec3 => {
      const offset = moved(pointAt(t), surface.origin, -1)
      const along = dot(offset, axis)
      if (fromSide) return scale(axis, Math.sign(along))
      const away = unit(moved(offset, axis, -along))
      return roundTube
        ? scale(outward(t), dot(outward(t), away) > 0 ? 1 : -1)
        : scale(away, r > surface.radius ? 1 : -1)
    }
    const isVisible = (t: number) => !covered(moved(pointAt(t), clearSide(t), beside), beside)

    const isFold = (t: number) => folds.some(fold => Math.cos(t - fold) > 1 - SAME_ANGLE ** 2)
    const pieces: { visible: boolean; from: number; to: number }[] = []
    for (let i = 1; i < ends.length; i++) {
      const visible = isVisible((ends[i - 1] + ends[i]) / 2)
      const last = pieces[pieces.length - 1]
      if (last?.visible === visible && !isFold(ends[i - 1])) last.to = ends[i]
      else pieces.push({ visible, from: ends[i - 1], to: ends[i] })
    }
    // A full circle has no real end where its angle starts.
    const closed = sweep > TURN - SAME_ANGLE
    if (closed && pieces.length > 1 && pieces[0].visible === pieces[pieces.length - 1].visible && !isFold(first)) {
      pieces[0].from = pieces.pop()!.from - TURN
    }
    if (fromSide) {
      const end = (t: number) => flat(moved(pointAt(t), frame.origin, -1))
      return pieces.map(({ visible, from, to }) => ({ visible, curve: 0, params: [...end(from), ...end(to)] }))
    }
    // The seam's own angle and the view's run together or against each other.
    const zero = Math.atan2(dot(x, axes.y), dot(x, axes.x))
    const sense = dot(normal, toViewer) > 0 ? 1 : -1
    return pieces.map(({ visible, from, to }) => ({
      visible,
      curve: 1,
      params: canonicalArcParams(1, [cx, cy, r, zero + sense * from, zero + sense * to]),
    }))
  }
  return found.map((seams, body) => seams.map(({ source, face, geom }) => (
    { source, face, pieces: split(body, source, geom, tables[body].faceFacts[face]) }
  )))
}
