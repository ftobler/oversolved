/**
 * Join the pieces of a cylinder wall that the face merge left apart.
 *
 * A bore through a ring that sits on a curved wall is one cylinder, but
 * UnifySameDomain can leave its two pieces apart where the joint between them is
 * a closed free curve (across a circle or an ellipse it folds them). It reports
 * nothing, so the user sees a bore in two pieces.
 *
 * This pass runs right after the merge. Walls of one cylinder with their
 * material on the same side, each going all the way round, are rebuilt as one
 * face when they share a closed joint: the same cylinder bounded by the edges
 * that are left. The fixer renews those edges to add their curves on the new
 * face; the neighbours take the renewed edges and change in nothing else. A
 * joint made of several edges is left alone: there the pieces' seams
 * disagree, so the two ends have no common line for the new seam.
 */

import type { DisposeScope } from '../disposeScope'
import type { PassOptions, PassResult } from './types'
import type {
  OccAnalyticCylinder,
  OccModule,
  OccOrientableShape,
  OccShape,
  OccSubShape,
} from '../occTypes'
import { sameCylinder, type CylAxis } from '../canonicalSurfaces'
import { noProgress } from '../defaultArgs'
import { SubShapeDedup, SubShapeIndexMap, SubShapeMultiIndex } from '../subshapeIdentity'
import { surfaceAreaOf } from '../volume'
import { swallowUnlessTrap } from '../../errors'
import { edgeVertices, faceEdges, facesOf, isReversed, makeLoop } from './faceBoundary'
import { unchanged } from './pipeline'

// The joined face covers what its pieces covered. The default surface rule is
// within a few 1e-6 on a wall trimmed by a free curve; a face built on the wrong
// side of a loop is off by whole pieces.
const AREA_REL_TOL = 1e-4

interface CylinderFace {
  face: OccSubShape
  cylinder: OccAnalyticCylinder
  axis: CylAxis
  // Whether the face's normal points away from the axis (a shaft, not a bore).
  outward: boolean
}

/** One that goes all the way round, with its boundary taken apart. */
interface Wall extends CylinderFace {
  // The line the face closes on itself along.
  seam: OccSubShape
  // Every other edge.
  boundary: OccSubShape[]
  // Those of them that are a whole end: closed, going round once.
  closedEnds: OccSubShape[]
}

function readCylinder(oc: OccModule, scope: DisposeScope, face: OccSubShape): CylinderFace | null {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, false))
  if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) return null
  const cylinder = scope.track(adaptor.Cylinder())
  const position = scope.track(cylinder.Position())
  const origin = scope.track(position.Location())
  const direction = scope.track(position.Direction())
  return {
    face,
    cylinder,
    axis: {
      d: [direction.X(), direction.Y(), direction.Z()],
      c: [origin.X(), origin.Y(), origin.Z()],
      r: cylinder.Radius(),
    },
    // A mirrored cylinder's frame is left-handed and its natural normal points in.
    outward: position.Direct() !== isReversed(oc, face),
  }
}

/** Two faces that could be pieces of one wall. */
const sameWall = (a: CylinderFace, b: CylinderFace): boolean =>
  a.outward === b.outward && sameCylinder(a.axis, b.axis)

function readWall(
  oc: OccModule,
  scope: DisposeScope,
  from: CylinderFace,
  edgesOf: (face: OccSubShape) => OccSubShape[],
): Wall | null {
  const { face } = from
  const seams: OccSubShape[] = []
  const boundary: OccSubShape[] = []
  for (const edge of edgesOf(face)) {
    if (oc.BRep_Tool.IsClosed_2(edge, face)) seams.push(edge)
    else boundary.push(edge)
  }
  // A face without a seam does not go round, and an opening cuts it in several.
  if (seams.length !== 1) return null
  const seamVertices = edgeVertices(oc, scope, seams[0])
  return {
    ...from,
    seam: seams[0],
    boundary,
    // The seam ends on an end's vertex. A closed edge the seam misses is an
    // opening in the wall, which goes round nothing.
    closedEnds: boundary.filter((edge) => {
      const vertices = edgeVertices(oc, scope, edge)
      return vertices.length === 1 && seamVertices.some((v) => v.IsSame(vertices[0]))
    }),
  }
}

/** Walls that become one face, and the joints that go. */
interface WallGroup {
  walls: Wall[]
  joints: OccSubShape[]
}

function groupWalls(
  oc: OccModule,
  scope: DisposeScope,
  faces: readonly OccSubShape[],
  edgesOf: (face: OccSubShape) => OccSubShape[],
): WallGroup[] {
  const cylinders = faces.flatMap((face) => readCylinder(oc, scope, face) ?? [])
  // Most cylinders of a drilled body are alone on their axis, and taking a
  // boundary apart is the costly part.
  const paired = cylinders.filter((a) => cylinders.some((b) => a !== b && sameWall(a, b)))
  const walls = paired.flatMap((cylinder) => readWall(oc, scope, cylinder, edgesOf) ?? [])
  const wallsAt = new SubShapeMultiIndex<number>()
  walls.forEach((wall, i) => { for (const end of wall.closedEnds) wallsAt.add(end, i) })

  // Read only once a pair is found: most bodies have none.
  let edgeUse: SubShapeMultiIndex<true> | null = null
  const facesOn = (edge: OccSubShape): number => {
    if (edgeUse === null) {
      edgeUse = new SubShapeMultiIndex<true>()
      for (const face of faces) for (const e of edgesOf(face)) edgeUse.add(e, true)
    }
    return edgeUse.get(edge).length
  }

  const groupOf = walls.map((_, i) => i)
  const joints: OccSubShape[][] = walls.map(() => [])
  walls.forEach((wall, i) => {
    for (const end of wall.closedEnds) {
      const [first, other, third] = wallsAt.get(end)
      if (first !== i || other === undefined || third !== undefined) continue
      const partner = walls[other]
      if (!sameWall(wall, partner)) continue
      // An edge where more than two faces meet is a touching contact between two
      // solids, not a joint in one wall.
      if (facesOn(end) !== 2) continue
      joints[i].push(end)
      const [from, to] = [groupOf[other], groupOf[i]]
      groupOf.forEach((group, k) => { if (group === from) groupOf[k] = to })
    }
  })

  const groups = new Map<number, WallGroup>()
  walls.forEach((wall, i) => {
    const group = groups.get(groupOf[i]) ?? { walls: [], joints: [] }
    group.walls.push(wall)
    group.joints.push(...joints[i])
    groups.set(groupOf[i], group)
  })
  return [...groups.values()].filter((group) => group.joints.length > 0)
}

/**
 * `edges` sorted into closed loops by the vertices they share, or null when one
 * does not close or a vertex is met by more than one loop.
 */
function closedLoops(oc: OccModule, scope: DisposeScope, edges: readonly OccSubShape[]): OccSubShape[][] | null {
  const ends = edges.map((edge) => edgeVertices(oc, scope, edge))
  const edgesAt = new SubShapeMultiIndex<number>()
  ends.forEach((vertices, i) => { for (const v of vertices) edgesAt.add(v, i) })
  const used = new Set<number>()
  const loops: OccSubShape[][] = []
  for (let start = 0; start < edges.length; start++) {
    if (used.has(start)) continue
    used.add(start)
    const loop = [edges[start]]
    if (ends[start].length === 1) {
      if (edgesAt.get(ends[start][0]).length !== 1) return null
      loops.push(loop)
      continue
    }
    let at = ends[start][1]
    while (!at.IsSame(ends[start][0])) {
      const here = edgesAt.get(at)
      const next = here.find((i) => !used.has(i))
      if (here.length !== 2 || next === undefined || ends[next].length !== 2) return null
      used.add(next)
      loop.push(edges[next])
      at = ends[next][0].IsSame(at) ? ends[next][1] : ends[next][0]
    }
    if (edgesAt.get(at).length !== 2) return null
    loops.push(loop)
  }
  return loops
}

interface JoinedWall {
  face: OccSubShape
  seam: OccSubShape
  // Each kept edge and the edge the new face has in its place.
  renewed: Array<{ from: OccSubShape; to: OccSubShape }>
}

/** The one face of `group`, or null when it does not come out clean. */
function joinedFace(
  oc: OccModule,
  scope: DisposeScope,
  group: WallGroup,
): JoinedWall | null {
  const [first] = group.walls
  const isJoint = (edge: OccSubShape): boolean => group.joints.some((joint) => joint.IsSame(edge))
  const kept = group.walls.flatMap((wall) => wall.boundary).filter((edge) => !isJoint(edge))
  const loops = closedLoops(oc, scope, kept)
  if (loops === null) return null
  const seamVertices = group.walls.flatMap((wall) => edgeVertices(oc, scope, wall.seam))
  const goesRound = (loop: OccSubShape[]): boolean =>
    loop.some((edge) => edgeVertices(oc, scope, edge).some((v) => seamVertices.some((s) => s.IsSame(v))))
  const ends = loops.filter(goesRound)
  if (ends.length !== 2) return null
  // The two ends first: they bound the wall, the openings are holes in it.
  const wires: OccShape[] = []
  for (const loop of [...ends, ...loops.filter((candidate) => !ends.includes(candidate))]) {
    const wire = makeLoop(oc, scope, loop)
    if (wire === null) return null
    wires.push(scope.track(wire))
  }
  const maker = scope.track(new oc.BRepBuilderAPI_MakeFace_17(first.cylinder, wires[0], true))
  if (!maker.IsDone()) return null
  for (const wire of wires.slice(1)) maker.Add(wire)
  // Gives the shared edges their curves on the new surface and adds the seam.
  const fixer = scope.track(new oc.ShapeFix_Face_2(scope.track(maker.Face())))
  fixer.Perform(noProgress(oc))
  let face = scope.track(oc.TopoDS.Face_1(scope.track(fixer.Face())) as OccSubShape)
  if (isReversed(oc, face) !== isReversed(oc, first.face)) {
    const reversed = (face as OccShape as OccOrientableShape).Reversed()
    face = scope.track(oc.TopoDS.Face_1(scope.track(reversed)) as OccSubShape)
  }

  // The neighbours get one edge for each they had, between the same vertices,
  // and the seam must be the only new one: a split rim would open the shell.
  const context = scope.track(fixer.Context()).get()
  if (context === null) return null
  const renewed = kept.map((from) => ({
    from,
    to: scope.track(oc.TopoDS.Edge_1(scope.track(context.Apply(from, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)))) as OccSubShape,
  }))
  for (const { from, to } of renewed) {
    const vertices = edgeVertices(oc, scope, to)
    if (!edgeVertices(oc, scope, from).every((v) => vertices.some((other) => other.IsSame(v)))) return null
  }
  const edges = faceEdges(oc, scope, face)
  if (!renewed.every(({ to }) => edges.some((edge) => edge.IsSame(to)))) return null
  const added = edges.filter((edge) => !renewed.some(({ to }) => to.IsSame(edge)))
  if (added.length !== 1 || edges.length !== kept.length + 1) return null
  if (!oc.BRep_Tool.IsClosed_2(added[0], face)) return null
  const before = group.walls.reduce((sum, wall) => sum + surfaceAreaOf(oc, scope, wall.face), 0)
  if (!(Math.abs(surfaceAreaOf(oc, scope, face) - before) <= AREA_REL_TOL * before)) return null
  return { face, seam: added[0], renewed }
}

export function joinCylinderWalls(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  // The pass reads no options: a plan without the face merge leaves it out.
  _options: PassOptions = {},
): PassResult {
  const identity = unchanged(shape)
  try {
    const faces = facesOf(oc, scope, shape)
    // Read once per face: a pair needs the edges of the whole body twice.
    const edgeLists = new Map<OccSubShape, OccSubShape[]>()
    const edgesOf = (face: OccSubShape): OccSubShape[] => {
      let edges = edgeLists.get(face)
      if (edges === undefined) edgeLists.set(face, edges = faceEdges(oc, scope, face))
      return edges
    }
    const groups = groupWalls(oc, scope, faces, edgesOf)
    if (groups.length === 0) return identity

    const reshape = scope.track(new oc.BRepTools_ReShape())
    // Several faces become one here, which a one-to-one rebase cannot say. As a
    // history the layer folds their names by the rule of the merge before it.
    const history = scope.track(new oc.BRepTools_History())
    const joined: OccSubShape[] = []
    const folded = new SubShapeDedup()
    const taken = new SubShapeDedup()
    for (const group of groups) {
      try {
        // Two bores that meet share an edge, which only one of them can renew.
        // The other stays in pieces until the next boolean on this body.
        if (group.walls.some((wall) => wall.boundary.some((edge) => taken.has(edge)))) continue
        const result = joinedFace(oc, scope, group)
        if (result === null) continue
        group.walls.forEach((wall, i) => {
          if (i === 0) reshape.Replace(wall.face, result.face)
          else reshape.Remove(wall.face)
          history.AddModified(wall.face, result.face)
          folded.add(wall.face)
          history.AddModified(wall.seam, result.seam)
        })
        for (const { from, to } of result.renewed) {
          taken.add(from)
          if (from.IsSame(to)) continue
          reshape.Replace(from, to)
          history.AddModified(from, to)
        }
        for (const joint of group.joints) history.Remove(joint)
        joined.push(result.face)
      } catch (e) {
        swallowUnlessTrap(e)
        // Best effort per bore: the others still join.
      }
    }
    if (joined.length === 0) return identity

    const result = scope.track(reshape.Apply(shape, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
    // A neighbour with a renewed edge is a new face around it, so it needs its
    // own entry or its name would stay behind on the old one.
    const images = [...joined]
    for (const face of faces) {
      if (folded.has(face) || !edgesOf(face).some((edge) => taken.has(edge))) continue
      const image = scope.track(oc.TopoDS.Face_1(
        scope.track(reshape.Apply(face, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)),
      )) as OccSubShape
      if (image.IsSame(face)) continue
      history.AddModified(face, image)
      images.push(image)
    }
    // The history names the new faces, so the result has to hold those very ones.
    const present = new SubShapeIndexMap()
    facesOf(oc, scope, result).forEach((face, i) => present.set(face, i))
    if (images.some((face) => present.get(face) < 0)) return identity
    return { shape: result, changed: true, rebase: identity.rebase, history }
  } catch (e) {
    swallowUnlessTrap(e)
    // The merged result is a sound solid as it is, with the bore in pieces.
    return identity
  }
}
