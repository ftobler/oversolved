/**
 * Which solved elements of a sketch lie on an equal one.
 *
 * Equal means the same kind, the same construction flag and the same shape
 * within `TOL_TOPOLOGY_MERGE`, the distance under which the area builder takes
 * two points for one. A partial overlap, a point on a line's end and a
 * construction line under a profile line are no duplicates. The solve publishes
 * the groups because a face projection's members exist only there; the sketch
 * cleanup decides which element of a group stays.
 */

import { entitySizeProblem } from '@/utils/entitySizeProblems'
import { TOL_TOPOLOGY_MERGE } from '../solverConstants'

/** How far one element is turned against an equal one, in quarter turns: 0 for
 *  the same direction, 2 for the opposite one. 1 and 3 occur between ellipses
 *  of two equal radii only. */
export type QuarterTurns = 0 | 1 | 2 | 3

export interface DuplicateEntity {
  id: string
  // Turned against the first element of its group.
  turn: QuarterTurns
}

export interface SolvedEntity {
  id: string
  kind: string
  params: readonly number[]
  construction?: boolean
  // `fit_spline` only: which end handles the params carry.
  handles?: 'start' | 'end' | 'both'
}

type Point = readonly [number, number]

const TOL = TOL_TOPOLOGY_MERGE
const HALF_TURN = 180


function pointsOf(params: readonly number[]): Point[] {
  const points: Point[] = []
  for (let i = 0; i + 1 < params.length; i += 2) points.push([params[i], params[i + 1]])
  return points
}

function onCircle([cx, cy]: Point, radius: number, degrees: number): Point {
  const angle = degrees * (Math.PI / HALF_TURN)
  return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]
}

/** The points a curve runs through in order, which reversing it reverses. A fit
 *  spline's end handles come first and last, a missing one as null. Null for a
 *  kind that is not described by its points. */
function pathOf({ kind, params, handles }: SolvedEntity): Array<Point | null> | null {
  if (kind === 'line' || kind === 'spline' || kind === 'point') return pointsOf(params)
  if (kind !== 'fit_spline') return null
  const points: Array<Point | null> = pointsOf(params)
  const last = handles === 'end' || handles === 'both' ? points.pop()! : null
  const first = handles === 'start' || handles === 'both' ? points.pop()! : null
  return [first, ...points, last]
}

const isNear = (a: Point, b: Point, tolerance: number) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tolerance

function samePath(a: ReadonlyArray<Point | null>, b: ReadonlyArray<Point | null>, tolerance: number): boolean {
  return a.length === b.length && a.every((point, i) => {
    const other = b[i]
    return point === null || other === null ? point === other : isNear(point, other, tolerance)
  })
}

/** The counter-clockwise span of an arc in degrees, a full turn as 360. */
function arcSpan(start: number, end: number): number {
  const span = (end - start) % 360
  return span > 0 ? span : span + 360
}

/** How `b` is turned against `a` when the two are the same shape, else null.
 *  The construction flag is not looked at here. */
export function duplicateTurn(a: SolvedEntity, b: SolvedEntity, tolerance = TOL): QuarterTurns | null {
  const near = (p: Point, q: Point) => isNear(p, q, tolerance)
  const nearLength = (p: number, q: number) => Math.abs(p - q) <= tolerance
  if (a.kind !== b.kind || a.params.length !== b.params.length) return null
  const [pathA, pathB] = [pathOf(a), pathOf(b)]
  if (pathA !== null && pathB !== null) {
    if (samePath(pathA, pathB, tolerance)) return 0
    return samePath(pathA, pathB.toReversed(), tolerance) ? 2 : null
  }
  const [centre, otherCentre]: Point[] = [[a.params[0], a.params[1]], [b.params[0], b.params[1]]]
  const [radius, otherRadius] = [a.params[2], b.params[2]]
  if (!near(centre, otherCentre)) return null
  if (a.kind === 'circle') return nearLength(radius, otherRadius) ? 0 : null
  if (a.kind === 'arc') {
    const [, , , start, end] = a.params
    const [, , , otherStart, otherEnd] = b.params
    // Both ends can be the same on a sliver and on nearly a full turn.
    const sameSpan = Math.abs(arcSpan(start, end) - arcSpan(otherStart, otherEnd)) < HALF_TURN
    return nearLength(radius, otherRadius) && sameSpan
      && near(onCircle(centre, radius, start), onCircle(otherCentre, otherRadius, otherStart))
      && near(onCircle(centre, radius, end), onCircle(otherCentre, otherRadius, otherEnd)) ? 0 : null
  }
  if (a.kind !== 'ellipse') return null
  const [, , major, minor, theta] = a.params
  const [, , otherMajor, otherMinor, otherTheta] = b.params
  for (const turn of [0, 2, 1, 3] as const) {
    const swapped = turn % 2 === 1
    const angle = theta + 90 * turn
    if (nearLength(swapped ? minor : major, otherMajor) && nearLength(swapped ? major : minor, otherMinor)
      && near(onCircle(centre, otherMajor, angle), onCircle(centre, otherMajor, otherTheta))) return turn
  }
  return null
}

/** A place that is the same for a shape and its reversed copy. */
function anchorOf(entity: SolvedEntity): Point {
  const path = pathOf(entity)?.filter(point => point !== null)
  if (path === undefined) return [entity.params[0], entity.params[1]]
  const [first, last] = [path[0], path[path.length - 1]]
  return [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2]
}

function isDegenerate(entity: SolvedEntity): boolean {
  if (!entity.params.every(Number.isFinite) || entitySizeProblem(entity.kind, entity.params) !== null) return true
  if (entity.kind !== 'fit_spline') return false
  const points = pointsOf(entity.params)
  return points.every(point => isNear(point, points[0], TOL))
}

/** Every pair of equal elements, found through a grid so that a large drawing
 *  does not compare each element with every other. */
function equalPairs(entities: readonly SolvedEntity[]): Array<Array<[number, QuarterTurns]>> {
  // Two anchors one tolerance apart are in the same cell or in neighbours.
  const cell = 2 * TOL
  const cells = new Map<string, number[]>()
  const equal: Array<Array<[number, QuarterTurns]>> = entities.map(() => [])
  entities.forEach((entity, index) => {
    if (isDegenerate(entity)) return
    const sort = `${entity.kind} ${entity.construction === true} ${entity.params.length}`
    const [x, y] = anchorOf(entity).map(value => Math.floor(value / cell))
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        for (const other of cells.get(`${sort} ${i} ${j}`) ?? []) {
          const turn = duplicateTurn(entities[other], entity)
          if (turn === null) continue
          equal[other].push([index, turn])
          equal[index].push([other, ((4 - turn) % 4) as QuarterTurns])
        }
      }
    }
    const key = `${sort} ${x} ${y}`
    const held = cells.get(key)
    if (held === undefined) cells.set(key, [index])
    else held.push(index)
  })
  return equal
}

/**
 * The groups of equal elements, in the order the elements were given.
 *
 * A row of elements each within the tolerance of the next, but not all of each
 * other, is no group: merging it would move something by more than the
 * tolerance, and merging a part of it would leave another pair to find.
 */
export function duplicateEntities(entities: readonly SolvedEntity[]): DuplicateEntity[][] {
  const equal = equalPairs(entities)
  const seen = new Set<number>()
  const groups: DuplicateEntity[][] = []
  entities.forEach((_, first) => {
    if (seen.has(first) || equal[first].length === 0) return
    const turns = new Map<number, QuarterTurns>([[first, 0]])
    // A map takes entries while it is walked, so this reaches the whole chain.
    for (const [index, turn] of turns) {
      seen.add(index)
      for (const [other, step] of equal[index]) {
        if (!turns.has(other)) turns.set(other, ((turn + step) % 4) as QuarterTurns)
      }
    }
    if ([...turns.keys()].some(index => equal[index].length !== turns.size - 1)) return
    groups.push([...turns].sort(([a], [b]) => a - b).map(([index, turn]) => ({ id: entities[index].id, turn })))
  })
  return groups
}
