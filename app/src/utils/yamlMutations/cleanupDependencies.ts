// Which redundant constraints another constraint still depends on. Redundant
// means the equations of a row are implied by the others, but some rows are also
// read by another row, which changes meaning or disappears without them. The
// twin is part-core `mutations/sketch/dependencies.rs`; the two must agree.

import type { PartConstraint, SketchFeature } from '@/types/cad'
import { resolveVertexRef, type VertexRefPoint } from '@/types/vertexRef'

/** What the refs of one sketch resolve against, face members included. */
interface Known {
  ids: ReadonlySet<string>
  kinds: ReadonlyMap<string, string>
}

const isEnd = (point: string | undefined): boolean => point === 'start' || point === 'end'

function operands(row: PartConstraint, known: Known): [VertexRefPoint, VertexRefPoint] | null {
  const pair = row.line !== undefined && row.arc !== undefined ? [row.line, row.arc] : [row.a, row.b]
  const [a, b] = pair.map(ref => resolveVertexRef(known.ids, ref))
  return a && b ? [a, b] : null
}

/** A colinear row reaches the solver as a coincident. */
const isCoincident = (row: PartConstraint): boolean => row.kind === 'coincident' || row.kind === 'colinear'

/** Where the first coincident of both curves says a tangent touches. The solver
 *  writes the tangent for that contact; without one a spline tangent is not used
 *  at all, and the others fall back to a form that is singular at the contact. */
function tangentContact(tangent: PartConstraint, rows: readonly PartConstraint[], known: Known): string {
  const curves = operands(tangent, known)
  if (curves === null) return ''
  for (const row of rows) {
    const sides = isCoincident(row) ? operands(row, known) : null
    if (sides === null) continue
    const [first, second] = sides[0].entity === curves[0].entity ? sides : [sides[1], sides[0]]
    if (first.entity !== curves[0].entity || second.entity !== curves[1].entity) continue
    const oneEnd = isEnd(first.point) || isEnd(second.point)
    const usable = [first, second].every(side => side.point === undefined || isEnd(side.point))
    if (oneEnd && usable) return `${first.point ?? ''}|${second.point ?? ''}`
  }
  return ''
}

/** One key per point the solver treats as one: a bare circle is its centre, a
 *  bare line or arc its start. Null for a whole curve when `strict`. */
function pointKey(ref: VertexRefPoint, known: Known, strict: boolean): string | null {
  const kind = known.kinds.get(ref.entity)
  if (kind === 'point') return `${ref.entity} `
  if (strict && ref.point === undefined) return null
  if (kind === 'circle') return `${ref.entity} center`
  return `${ref.entity} ${ref.point ?? 'start'}`
}

/** Everything reachable from `start` over undirected `edges`, itself included. */
function reach(start: string, edges: ReadonlyArray<[string, string]>): Set<string> {
  const seen = new Set([start])
  for (const at of seen) {
    for (const [a, b] of edges) {
      if (a === at) seen.add(b)
      if (b === at) seen.add(a)
    }
  }
  return seen
}

/** The same number, or a text whose number is not known here. */
function mayBeSameLength(a: unknown, b: unknown, factor: number): boolean {
  if (typeof a !== 'number' || typeof b !== 'number') return true
  const [x, y] = [Math.abs(a), Math.abs(b) * factor]
  return Math.abs(x - y) <= 1e-6 * Math.max(x, y)
}

/** The arcs whose centre and end an axis distance measures between, each with
 *  whether the arc's own radius states the same length. The solver finds the arc
 *  through the joined points and holds the arc's angle when the lengths agree. */
function measuredArcs(distance: PartConstraint, rows: readonly PartConstraint[], known: Known): string {
  const sides = operands(distance, known)
  if (sides === null) return ''
  const joined: Array<[string, string]> = []
  const concentric: Array<[string, string]> = []
  for (const row of rows) {
    const pair = isCoincident(row) || row.kind === 'concentric' ? operands(row, known) : null
    if (pair === null) continue
    if (row.kind === 'concentric') {
      concentric.push([pair[0].entity, pair[1].entity])
      continue
    }
    const [a, b] = pair.map(ref => pointKey(ref, known, true))
    if (a !== null && b !== null) joined.push([a, b])
  }
  const [from, to] = sides.map(ref => reach(pointKey(ref, known, false)!, joined))
  const found: string[] = []
  for (const [arc, kind] of known.kinds) {
    if (kind !== 'arc') continue
    const hasEnd = (side: Set<string>) => side.has(`${arc} start`) || side.has(`${arc} end`)
    const centres = [...reach(arc, concentric)].map(id => `${id} center`)
    const hasCentre = (side: Set<string>) => centres.some(centre => side.has(centre))
    if (!(hasEnd(from) && hasCentre(to)) && !(hasEnd(to) && hasCentre(from))) continue
    const stated = rows.some(row => (row.kind === 'radius' || row.kind === 'diameter')
      && resolveVertexRef(known.ids, row.target)?.entity === arc
      && mayBeSameLength(distance.value, row.value, row.kind === 'radius' ? 1 : 0.5))
    found.push(`${arc} ${stated}`)
  }
  return found.sort().join('|')
}

/** What `row` reads from the other rows; empty for a kind that reads nothing. */
function readsFrom(row: PartConstraint, rows: readonly PartConstraint[], known: Known): string {
  switch (row.kind) {
    case 'dock': return rows.some(host => host.id === row.host) ? 'host' : ''
    case 'tangent': return tangentContact(row, rows, known)
    case 'point_distance_x':
    case 'point_distance_y': return measuredArcs(row, rows, known)
    default: return ''
  }
}

/**
 * The `candidates` that can go without changing what a remaining row reads.
 * `rows` are the constraints that stay unless they are a candidate. The last
 * candidate is tried first, so of two equal rows the earlier one stays, and the
 * rounds repeat because a row that goes frees the ones it read.
 */
export function removableRows(
  feature: SketchFeature,
  rows: readonly PartConstraint[],
  candidates: ReadonlySet<string>,
): Set<string> {
  const kinds = new Map((feature.entities ?? []).map(entity => [entity.id, entity.kind]))
  for (const constraint of feature.constraints ?? []) {
    for (const [token, member] of Object.entries(constraint.members ?? {})) {
      kinds.set(member, constraint.cast?.[token]?.kind ?? '')
    }
  }
  const known: Known = { ids: new Set(kinds.keys()), kinds }
  // A driven row never reaches the solver, so it neither reads nor is read.
  let left = rows.filter(row => row.driven !== true)
  const removed = new Set<string>()
  for (let before = -1; before !== removed.size;) {
    before = removed.size
    for (const candidate of [...left].reverse()) {
      if (!candidates.has(candidate.id)) continue
      const without = left.filter(row => row !== candidate)
      if (without.some(row => readsFrom(row, left, known) !== readsFrom(row, without, known))) continue
      left = without
      removed.add(candidate.id)
    }
  }
  return removed
}
