/**
 * Local cuts, in the OCC Worker: inside a border drawn on the view, the
 * material down to a depth is removed, and the rest of the view stays as it is.
 *
 * The tool is a prism over the border from the depth plane toward the viewer.
 * Its base leaves the cut faces a section leaves, read by the same code; its
 * walls are where the border crosses material, and what they draw is the thin
 * break line. Several cuts of a view run one after another, each on what the
 * one before it left, and everything is read from the last shape: a later cut
 * may take part of an earlier cut face away.
 *
 * A local cut keeps the part's own identity where a section does not need to:
 * the lines outside the border carry dimensions. So the body's tables stay the
 * source body's, and only the way from the HLR's numbering into them is new
 * (`DrawnShape`). An edge the border trims is one row with its full geometry,
 * drawn in pieces.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import { booleanWithDiff, exploreSolids } from '../occ/booleans'
import { prismWithBase, type HalfSpaceBox } from '../occ/halfSpace'
import { SubShapeIndexMap } from '../occ/subshapeIdentity'
import { copyShape } from '../occ/transforms'
import { canonicalEdges, canonicalFaces, canonicalIndex, canonicalVertices } from '../occ/partNames'
import { edgeToGeom, makeBezierEdge, makeFaceFromWire, makeLineEdge, makeWire, shapeBndBox } from '../occ/primitives'
import { swallowUnlessTrap } from '../errors'
import type { EdgeData } from '../../types/cad'
import type { KernelPrecision } from '../precision'
import type { BorderPiece, LocalCutFrame, ViewFrame, Vec3 } from './types'
import type { BodySourceTable, DrawnShape, InnerEdge } from './sourceTables'
import {
  BORDER,
  TOUCH,
  emptyTable,
  explore,
  frameAxes,
  readCapFaces,
  reachPastPlane,
  type SectionCut,
  type SectionPart,
  type ViewAxes,
} from './sectionCut'
import type { DvpRegionLoop } from './dvpCodec'
import { sectionEndCuts, waveHeight } from './sectionEnds'

/** What a face of a cut body is: a face of the source body, by its canonical
 *  index, or what one of the cuts left. */
type FaceTag = SourceTag | CapTag | WallTag

interface SourceTag {
  kind: 'source'
  face: number
}

interface CapTag {
  kind: 'cap'
  cut: number
}

interface WallTag {
  kind: 'wall'
  cut: number
}

interface CutState {
  shape: OccShape
  // Aligned with `canonicalFaces(shape)`.
  tags: FaceTag[]
}

type Rect2 = [number, number, number, number]

function depthOf(cut: LocalCutFrame): number {
  return cut.origin[0] * cut.normal[0] + cut.origin[1] * cut.normal[1] + cut.origin[2] * cut.normal[2]
}

/** The border's bounding rectangle: a Bezier piece lies within its poles. */
function borderBox(cut: LocalCutFrame): Rect2 {
  const points = cut.boundary.flat()
  const xs = points.map(point => point[0])
  const ys = points.map(point => point[1])
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

/**
 * How far a sampled line of a cut view may leave its curve, in model units. The
 * border is drawn by the HLR's samples and hatched by the region's own, so both
 * have to be on the curve as closely as an enlarged view shows them: a hundredth
 * of a millimetre, whatever the part's unit, and less on a tiny border.
 */
function borderTolerance(cuts: readonly LocalCutFrame[], unitScale: number): number {
  const sizes = cuts.map(borderBox).map(([x0, y0, x1, y1]) => Math.min(x1 - x0, y1 - y0))
  return Math.min(0.01 / unitScale, Math.min(...sizes) / 2000)
}

/** The same for whatever breaks lines in a view: the borders of its local cuts,
 *  or the wavy ends of a section, which are as fine as their wave is on paper.
 *  Undefined for a view without break lines. */
export function breakTolerance(frame: ViewFrame, unitScale: number): number | undefined {
  const ends = frame.section?.ends
  if (ends !== undefined) return Math.min(0.01 / unitScale, waveHeight(ends, unitScale) / 200)
  return frame.cuts?.length ? borderTolerance(frame.cuts, unitScale) : undefined
}

/** The body's bounding rectangle in the view, off its bounding box. */
function pictureBox(oc: OccModule, scope: DisposeScope, solid: OccShape, axes: ViewAxes): Rect2 {
  const { min, max } = shapeBndBox(oc, scope, solid)
  const span = (axis: Vec3): [number, number] => {
    let low = 0
    let high = 0
    for (let i = 0; i < 3; i++) {
      low += Math.min(min[i] * axis[i], max[i] * axis[i])
      high += Math.max(min[i] * axis[i], max[i] * axis[i])
    }
    return [low, high]
  }
  const [x0, x1] = span(axes.x)
  const [y0, y1] = span(axes.y)
  return [x0, y0, x1, y1]
}

/** Where a cubic piece changes its bend, in order, its ends left out. The
 *  condition B' x B'' = 0 is a quadratic, solved outright: a regular wave has
 *  its root exactly in the middle, where looking for a change of sign misses it. */
function inflections([p0, p1, p2, p3]: BorderPiece): number[] {
  // B(t) = a t^3 + b t^2 + c t + p0
  const [a, b, c] = [
    [0, 1].map(i => p3[i] - 3 * p2[i] + 3 * p1[i] - p0[i]),
    [0, 1].map(i => 3 * (p2[i] - 2 * p1[i] + p0[i])),
    [0, 1].map(i => 3 * (p1[i] - p0[i])),
  ]
  const cross = (u: number[], v: number[]) => u[0] * v[1] - u[1] * v[0]
  const [k2, k1, k0] = [3 * cross(a, b), 3 * cross(a, c), cross(b, c)]
  const root = Math.sqrt(k1 * k1 - 4 * k2 * k0)
  // The form that stays exact when the quadratic term fades out. A straight
  // piece or one without an inflection gives no number and falls through.
  const q = -(k1 + (k1 < 0 ? -root : root)) / 2
  const margin = 1e-3
  return [q / k2, k0 / q].filter(t => t > margin && t < 1 - margin).sort((s, t) => s - t)
}

/** A Bezier piece cut in two at `t`. */
function splitAt(piece: BorderPiece, t: number): [BorderPiece, BorderPiece] {
  const first = [piece[0]]
  const second = [piece[piece.length - 1]]
  let poles = piece
  while (poles.length > 1) {
    const from = poles
    poles = from.slice(1).map(([x, y], i) => [
      from[i][0] + t * (x - from[i][0]),
      from[i][1] + t * (y - from[i][1]),
    ] as const)
    first.push(poles[0])
    second.unshift(poles[poles.length - 1])
  }
  return [first, second]
}

/** A piece as stretches that bend one way only. The line removal samples a curve
 *  by the distance of its middle from its chord, and the middle of an S lies on
 *  it: whole, the piece would print as a straight line beside its hatching. */
function bends(piece: BorderPiece): BorderPiece[] {
  if (piece.length !== 4) return [piece]
  const out: BorderPiece[] = []
  let rest = piece
  let done = 0
  for (const t of inflections(piece)) {
    if (t === done) continue
    const [head, tail] = splitAt(rest, (t - done) / (1 - done))
    out.push(head)
    rest = tail
    done = t
  }
  return [...out, rest]
}

/** The tool: the border on the depth plane, extruded past the body. */
function borderPrism(
  oc: OccModule,
  scope: DisposeScope,
  cut: LocalCutFrame,
  axes: ViewAxes,
  length: number,
): HalfSpaceBox {
  const depth = depthOf(cut)
  const lift = ([x, y]: readonly [number, number]): Vec3 => [
    axes.x[0] * x + axes.y[0] * y + cut.normal[0] * depth,
    axes.x[1] * x + axes.y[1] * y + cut.normal[1] * depth,
    axes.x[2] * x + axes.y[2] * y + cut.normal[2] * depth,
  ]
  // One edge per stretch: a border that is one closed curve gives a wall that
  // closes on itself, and the boolean refuses a round face touching it.
  const edges = cut.boundary.flatMap(bends).map(piece => scope.track(
    piece.length === 2
      ? makeLineEdge(oc, scope, lift(piece[0]), lift(piece[1]))
      : makeBezierEdge(oc, scope, piece.map(lift)),
  ))
  const wire = scope.track(makeWire(oc, scope, edges, { requireClosed: true }))
  const profile = scope.track(makeFaceFromWire(oc, scope, wire))
  return prismWithBase(oc, scope, profile, cut.normal, length)
}

/** How far a body reaches past a cut's depth, or null when there is nothing of it
 *  for the cut to take. */
function reachInto(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  cut: LocalCutFrame,
  axes: ViewAxes,
  uncut: boolean,
): number | null {
  const { near, far } = reachPastPlane(oc, scope, shape, cut)
  if (far <= TOUCH) return null
  // Material under the depth plane is never taken, so the cut passes through a
  // listed body that has some.
  if (uncut && near < -TOUCH) return null
  const border = borderBox(cut)
  const picture = pictureBox(oc, scope, shape, axes)
  const beside = border[0] >= picture[2] || border[2] <= picture[0]
    || border[1] >= picture[3] || border[3] <= picture[1]
  return beside ? null : far
}

/** Whether a cut would take all of a body it is told to leave whole. Asked of a
 *  copy, because a boolean that fails can spoil its operand for the next one;
 *  without an answer the body stays. */
function takesAll(
  oc: OccModule,
  scope: DisposeScope,
  body: OccShape,
  cut: LocalCutFrame,
  axes: ViewAxes,
  precision: KernelPrecision | null,
  far: number,
): boolean {
  try {
    const tool = borderPrism(oc, scope, cut, axes, 2 * far + 1)
    const operand = scope.track(copyShape(oc, scope, body))
    const result = booleanWithDiff(oc, scope, operand, tool.shape, 'cut', { unifyFaces: false, precision })
    return exploreSolids(oc, scope, scope.track(result.shape)).length === 0
  } catch (e) {
    swallowUnlessTrap(e)
    return false
  }
}

/** Make one cut in a body that reaches `far` past its depth. The same state back
 *  means the cut takes nothing, null that nothing is left. */
function cutOnce(
  oc: OccModule,
  scope: DisposeScope,
  state: CutState,
  cut: LocalCutFrame,
  index: number,
  axes: ViewAxes,
  precision: KernelPrecision | null,
  far: number,
): CutState | null {
  const tool = borderPrism(oc, scope, cut, axes, 2 * far + 1)
  const result = booleanWithDiff(oc, scope, state.shape, tool.shape, 'cut', { unifyFaces: false, precision })
  const shape = scope.track(result.shape)
  const solids = exploreSolids(oc, scope, shape)
  if (solids.length === 0) return null
  if (
    !result.faceOrigin.some(origin => origin.fromTool)
    && solids.length === exploreSolids(oc, scope, state.shape).length
  ) return state

  const before = canonicalIndex(canonicalFaces(oc, scope, state.shape))
  const origins = new SubShapeIndexMap()
  result.faceOrigin.forEach((origin, at) => origins.set(origin.output, at))
  const base = tool.base as OccSubShape
  const tags = canonicalFaces(oc, scope, shape).map((face): FaceTag => {
    const origin = result.faceOrigin[origins.get(face)]
    if (origin === undefined) throw new Error('local cut: a face of the result has no origin')
    if (origin.fromTool) return { kind: origin.source.IsSame(base) ? 'cap' : 'wall', cut: index }
    const tag = state.tags[before.get(origin.source)]
    if (tag === undefined) throw new Error('local cut: a face of the result comes from no known face')
    return tag
  })
  return { shape, tags }
}

// ─── Names ───

/** Points along an edge, ends included. */
function pointsAlong(ed: EdgeData): Vec3[] {
  if (ed.kind === 'line') return [ed.start, ed.end]
  if (ed.kind === 'spline') return ed.points
  const { center: c, axis: n, x_axis: x } = ed
  const y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]]
  const [a, b] = ed.kind === 'ellipse' ? [ed.a, ed.b] : [ed.radius, ed.radius]
  const steps = 32
  return Array.from({ length: steps + 1 }, (_, i): Vec3 => {
    const t = ed.angle_start + ((ed.angle_end - ed.angle_start) * i) / steps
    const [p, q] = [a * Math.cos(t), b * Math.sin(t)]
    return [c[0] + p * x[0] + q * y[0], c[1] + p * x[1] + q * y[1], c[2] + p * x[2] + q * y[2]]
  })
}

function distanceTo(points: readonly Vec3[], to: Vec3): number {
  let best = Infinity
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]]
    const along = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const length2 = along[0] ** 2 + along[1] ** 2 + along[2] ** 2
    const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, (
      (to[0] - a[0]) * along[0] + (to[1] - a[1]) * along[1] + (to[2] - a[2]) * along[2]
    ) / length2))
    best = Math.min(best, Math.hypot(...[0, 1, 2].map(k => a[k] + t * along[k] - to[k])))
  }
  return best
}

function middleOf(ed: EdgeData): Vec3 {
  const points = pointsAlong(ed)
  const half = (points.length - 1) / 2
  const [a, b] = [points[Math.floor(half)], points[Math.ceil(half)]]
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

/** The faces around every edge of a shape, by canonical indices. */
function facesAround(oc: OccModule, scope: DisposeScope, shape: OccShape): { edges: OccSubShape[]; around: number[][] } {
  const edges = canonicalEdges(oc, scope, shape)
  const index = canonicalIndex(edges)
  const around: number[][] = edges.map(() => [])
  canonicalFaces(oc, scope, shape).forEach((face, at) => {
    for (const edge of explore(oc, scope, face, oc.TopAbs_ShapeEnum.TopAbs_EDGE)) {
      const faces = around[index.get(edge as OccSubShape)]
      if (faces !== undefined && !faces.includes(at)) faces.push(at)
    }
  })
  return { edges, around }
}

/**
 * How the cut body's edges and faces go back to the source body. An edge is the
 * source edge between the same two source faces, by identity where the boolean
 * left it alone; where two faces meet in several edges the piece is on the one
 * it lies on. That last step only tells siblings apart, it never finds a name.
 * An edge inside one face is a piece of its seam or a split the boolean made,
 * and only the piece's own place in the view says whether it is outline.
 */
function drawnShape(
  oc: OccModule,
  scope: DisposeScope,
  state: CutState,
  solid: OccShape,
  original: BodySourceTable,
  cuts: readonly LocalCutFrame[],
): { drawn: DrawnShape; edges: OccSubShape[]; around: number[][] } {
  const source = facesAround(oc, scope, solid)
  const sourceIndex = canonicalIndex(source.edges)
  const siblings = new Map<string, number[]>()
  const key = (faces: readonly number[]) => [...faces].sort((a, b) => a - b).join(' ')
  source.around.forEach((faces, canon) => {
    const row = original.edgeByCanon[canon]
    if (row < 0) return
    const at = key(faces)
    siblings.set(at, [...(siblings.get(at) ?? []), row])
  })

  const { edges, around } = facesAround(oc, scope, state.shape)
  const edgeByCanon = new Int32Array(edges.length).fill(-1)
  const breakEdges = new Set<number>()
  const cutEdges = new Set<number>()
  const innerEdges = new Map<number, InnerEdge>()
  const lostEdges = new Set<number>()
  edges.forEach((edge, canon) => {
    const tags = around[canon].map(face => state.tags[face])
    const wall = tags.find((tag): tag is WallTag => tag.kind === 'wall')
    if (wall !== undefined) {
      const sides = tags.filter(tag => tag !== wall)
      // The foot of a wall stands right behind its rim and repeats it, and a
      // corner between two walls is seen as a point.
      const foot = sides.some(tag => tag.kind === 'cap' && depthOf(cuts[tag.cut]) === depthOf(cuts[wall.cut]))
      if (foot || sides.every(tag => tag.kind === 'wall')) cutEdges.add(canon)
      else breakEdges.add(canon)
      return
    }
    // The outline of a cut face is drawn by its region.
    if (tags.some(tag => tag.kind === 'cap')) {
      cutEdges.add(canon)
      return
    }
    const same = sourceIndex.get(edge)
    if (same >= 0) {
      edgeByCanon[canon] = original.edgeByCanon[same]
      return
    }
    // A pole or an apex is a point and draws nothing.
    if (oc.BRep_Tool.Degenerated?.(edge)) return
    // Two pieces of one source face are that face once.
    const between = [...new Set(tags.map(tag => (tag as SourceTag).face))]
    if (between.length === 1) {
      innerEdges.set(canon, { face: between[0], geom: edgeToGeom(oc, scope, edge).ed })
      return
    }
    const rows = siblings.get(key(between)) ?? []
    if (rows.length === 0) {
      lostEdges.add(canon)
      return
    }
    if (rows.length === 1) {
      edgeByCanon[canon] = rows[0]
      return
    }
    const middle = middleOf(edgeToGeom(oc, scope, edge).ed)
    const away = rows.map(row => distanceTo(pointsAlong(original.edges[row]), middle))
    edgeByCanon[canon] = rows[away.indexOf(Math.min(...away))]
  })

  const faceByCanon = new Int32Array(state.tags.length).fill(-1)
  const wallFaces = new Set<number>()
  state.tags.forEach((tag, canon) => {
    if (tag.kind === 'source') faceByCanon[canon] = original.faceByCanon[tag.face]
    else if (tag.kind === 'wall') wallFaces.add(canon)
  })
  return {
    drawn: { edgeByCanon, faceByCanon, breakEdges, cutEdges, innerEdges, lostEdges, wallFaces },
    edges,
    around,
  }
}

/** Whether each row still has something of it left. */
function goneRows(count: number, kept: Int32Array): Set<number> {
  const left = new Set(kept)
  return new Set(Array.from({ length: count }, (_, row) => row).filter(row => !left.has(row)))
}

function goneVertices(oc: OccModule, scope: DisposeScope, solid: OccShape, cutShape: OccShape): Set<number> {
  const left = canonicalIndex(canonicalVertices(oc, scope, cutShape))
  return new Set(canonicalVertices(oc, scope, solid).flatMap((vertex, row) => (left.get(vertex) < 0 ? [row] : [])))
}

/** The cut faces as regions, those of one depth read together: two cuts may
 *  open one area between them. */
function regionsOf(
  oc: OccModule,
  scope: DisposeScope,
  state: CutState,
  around: readonly (readonly number[])[],
  edges: readonly OccSubShape[],
  cuts: readonly LocalCutFrame[],
  axes: ViewAxes,
): DvpRegionLoop[][] {
  const faces = canonicalFaces(oc, scope, state.shape)
  const edgeFaces = new SubShapeIndexMap()
  edges.forEach((edge, canon) => {
    const tags = around[canon].map(face => state.tags[face])
    if (!tags.some(tag => tag.kind === 'cap')) return
    const side = tags.find(tag => tag.kind !== 'cap')
    if (side !== undefined) edgeFaces.set(edge, side.kind === 'source' ? side.face : BORDER)
  })
  const byDepth = new Map<number, OccSubShape[]>()
  state.tags.forEach((tag, canon) => {
    if (tag.kind !== 'cap') return
    const depth = depthOf(cuts[tag.cut])
    byDepth.set(depth, [...(byDepth.get(depth) ?? []), faces[canon]])
  })
  return [...byDepth.values()].flatMap(caps => readCapFaces(oc, scope, caps, edgeFaces, axes))
}

type PartCut =
  | { kind: 'removed' | 'whole' | 'failed' }
  | { kind: 'cut'; shape: OccShape; table: BodySourceTable; loops: DvpRegionLoop[][] }

/** Make a view's cuts in one body. One the kernel cannot cut stays whole, also
 *  when an earlier cut of the view worked: a part that is cut in some places and
 *  not in others would lie. */
function cutPart(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  original: BodySourceTable,
  precision: KernelPrecision | null,
  cuts: readonly LocalCutFrame[],
  axes: ViewAxes,
): PartCut {
  const path = original.instancePath ?? original.bodyId
  // A boolean that fails can leave its operand in a state the HLR dies of, and
  // the job's other views draw the same body. So a copy is cut, whose canonical
  // order is the body's, and the tables fit both.
  let copy: CutState | null = null
  let state: CutState | null = null
  try {
    for (const [index, cut] of cuts.entries()) {
      const uncut = cut.uncut?.includes(path) ?? false
      const now: OccShape = state?.shape ?? solid
      const far = reachInto(oc, scope, now, cut, axes, uncut)
      if (far === null) continue
      if (uncut) {
        if (takesAll(oc, scope, now, cut, axes, precision, far)) return { kind: 'removed' }
        continue
      }
      if (state === null) {
        const shape = scope.track(copyShape(oc, scope, solid))
        const tags = canonicalFaces(oc, scope, shape).map((_, face): FaceTag => ({ kind: 'source', face }))
        state = copy = { shape, tags }
      }
      state = cutOnce(oc, scope, state, cut, index, axes, precision, far)
      if (state === null) return { kind: 'removed' }
    }
    if (state === null || copy === null || state === copy) return { kind: 'whole' }
    const { drawn, edges, around } = drawnShape(oc, scope, state, copy.shape, original, cuts)
    return {
      kind: 'cut',
      shape: state.shape,
      table: {
        ...original,
        hiddenVertices: new Set([...original.hiddenVertices, ...goneVertices(oc, scope, copy.shape, state.shape)]),
        goneEdges: goneRows(original.edges.length, drawn.edgeByCanon),
        goneFaces: goneRows(original.faceQueries.length, drawn.faceByCanon),
        drawn,
      },
      loops: regionsOf(oc, scope, state, around, edges, cuts, axes),
    }
  } catch (e) {
    swallowUnlessTrap(e)
    return { kind: 'failed' }
  }
}

/** The cuts of a view in one part. Those of a section with ends are made to the
 *  part's size, so a small part of a large assembly gets a small tool. */
function cutsOf(
  oc: OccModule,
  scope: DisposeScope,
  frame: ViewFrame,
  solid: OccShape,
  axes: ViewAxes,
  unitScale: number,
): readonly LocalCutFrame[] {
  const { section } = frame
  if (section?.ends === undefined) return frame.cuts ?? []
  const reach = { picture: pictureBox(oc, scope, solid, axes), ...reachPastPlane(oc, scope, solid, section) }
  return sectionEndCuts(section, section.ends, reach, unitScale)
}

/** Make a view's local cuts, or a section with ends, in every body. A body the
 *  kernel cannot cut is drawn whole and named in `failed`. */
export function cutLocally(
  oc: OccModule,
  scope: DisposeScope,
  originals: readonly BodySourceTable[],
  solids: readonly OccShape[],
  frame: ViewFrame,
  parts: readonly SectionPart[],
  unitScale: number,
): SectionCut {
  const axes = frameAxes(frame)
  const out: SectionCut = { shapes: [], shapeParts: [], tables: [], regions: [], requiredFaces: [], failed: [] }
  originals.forEach((original, body) => {
    const cuts = cutsOf(oc, scope, frame, solids[body], axes, unitScale)
    const cut = cutPart(oc, scope, solids[body], original, parts[body]?.precision ?? null, cuts, axes)
    const required = new Set<number>()
    out.requiredFaces.push(required)
    if (cut.kind === 'removed') {
      out.tables.push(emptyTable(original))
      return
    }
    out.shapeParts.push(body)
    if (cut.kind !== 'cut') {
      out.tables.push(original)
      out.shapes.push(solids[body])
      if (cut.kind === 'failed') out.failed.push(body)
      return
    }
    out.tables.push(cut.table)
    out.shapes.push(cut.shape)
    for (const loops of cut.loops) {
      out.regions.push({ body, loops })
      for (const { face } of loops.flatMap(loop => loop.curves)) {
        const render = face === null ? -1 : original.faceByCanon[face]
        if (render >= 0) required.add(render)
      }
    }
  })
  return out
}
