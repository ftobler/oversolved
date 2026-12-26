// Which redundant constraints something still depends on. Redundant means the
// equations of a row are implied by the others, but some rows are also read by
// another row, which changes meaning or disappears without them, and the area
// builder reads the tangents and coincidents of the profile. The twin is part-core
// `mutations/sketch/dependencies.rs`; the two must agree.
//
// The menu asks on every open, so the cost matters: every ref is resolved once,
// and a candidate only looks at the few rows that can read a row of its kind.

import type { PartConstraint, SketchFeature } from '@/types/cad'
import { resolveVertexRef, type VertexRefPoint } from '@/types/vertexRef'

const CURVE_KINDS: ReadonlySet<string> = new Set(['line', 'arc', 'circle', 'ellipse', 'spline', 'fit_spline'])

/** One constraint with its two operands resolved. */
interface Row {
  source: PartConstraint
  a: VertexRefPoint | null
  b: VertexRefPoint | null
}

/** Something at the far side of a joining row, and which row joins it. */
type Links = Map<string, Array<{ to: string; row: number }>>

/** A distance measured between an arc's centre and its end. */
interface ArcDistance {
  row: number
  from: string
  to: string
  reads: string
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const held = map.get(key)
  if (held === undefined) map.set(key, [value])
  else held.push(value)
}

/** The sketch origin, a point no entity has. */
const ORIGIN = '@builtin_origin'

const isEnd = (point: string | undefined): boolean => point === 'start' || point === 'end'

/** The same number, or a text whose number is not known here. */
function mayBeSameLength(a: unknown, b: unknown, factor: number): boolean {
  if (typeof a !== 'number' || typeof b !== 'number') return true
  const [x, y] = [Math.abs(a), Math.abs(b) * factor]
  return Math.abs(x - y) <= 1e-6 * Math.max(x, y)
}

class SketchReads {
  private readonly rows: Row[]
  private readonly alive: boolean[]
  private readonly ids: ReadonlySet<string>
  private readonly kinds = new Map<string, string>()
  private readonly construction = new Set<string>()
  // Host id to the docks on it.
  private readonly docks = new Map<string, number[]>()
  // Curve pair to its tangents, and to the coincidents that name a contact.
  private readonly tangents = new Map<string, number[]>()
  private readonly contacts = new Map<string, Array<{ row: number; at: string }>>()
  private readonly joined: Links = new Map()
  private readonly concentric: Links = new Map()
  // The points the area builder is told are one, the points that are held
  // together in any way (the origin included), and the points on each curve.
  private readonly welded: Links = new Map()
  private readonly held: Links = new Map()
  private readonly onCurve = new Map<string, Array<{ row: number; point: string }>>()
  // Arc to the rows that state its radius.
  private readonly radii = new Map<string, number[]>()
  private readonly arcDistances: ArcDistance[] = []

  constructor(feature: SketchFeature) {
    for (const entity of feature.entities ?? []) {
      this.kinds.set(entity.id, entity.kind)
      if (entity.construction === true) this.construction.add(entity.id)
    }
    for (const constraint of feature.constraints ?? []) {
      for (const [token, member] of Object.entries(constraint.members ?? {})) {
        this.kinds.set(member, constraint.cast?.[token]?.kind ?? '')
        if (constraint.construction === true) this.construction.add(member)
      }
    }
    this.ids = new Set(this.kinds.keys())
    // A driven row never reaches the solver, so it neither reads nor is read.
    this.rows = (feature.constraints ?? []).filter(row => row.driven !== true).map(source => {
      const [a, b] = source.line !== undefined && source.arc !== undefined
        ? [source.line, source.arc]
        : [source.a, source.b]
      return { source, a: resolveVertexRef(this.ids, a), b: resolveVertexRef(this.ids, b) }
    })
    this.alive = this.rows.map(() => true)
    this.rows.forEach((row, index) => this.index(row, index))
    this.rows.forEach(({ source, a, b }, row) => {
      if (source.kind !== 'point_distance_x' && source.kind !== 'point_distance_y') return
      if (a === null || b === null) return
      const distance = { row, from: this.pointKey(a), to: this.pointKey(b), reads: '' }
      distance.reads = this.measuredArcs(distance, -1)
      // Without a row less can be reached, never more: a distance that finds no
      // arc now never will.
      if (distance.reads !== '') this.arcDistances.push(distance)
    })
  }

  private index({ source, a, b }: Row, row: number): void {
    if (source.kind === 'dock' && source.host !== undefined) pushTo(this.docks, source.host, row)
    if (source.kind === 'radius' || source.kind === 'diameter') {
      const target = resolveVertexRef(this.ids, source.target)
      if (target !== null) pushTo(this.radii, target.entity, row)
    }
    const link = (links: Links, from: string, to: string) => {
      pushTo(links, from, { to, row })
      pushTo(links, to, { to: from, row })
    }
    if (isCoincident(source)) {
      const [from, to] = this.heldPoints(source, a, b)
      if (from !== null && to !== null) {
        link(this.held, from, to)
        if (this.isProfileEnd(from) && this.isProfileEnd(to)) link(this.welded, from, to)
      } else {
        const [point, curve] = from !== null ? [from, b] : [to, a]
        if (point !== null && this.isProfile(curve)) pushTo(this.onCurve, curve!.entity, { row, point })
      }
    }
    if (a === null || b === null) return
    if (source.kind === 'tangent') pushTo(this.tangents, pairKey(a, b), row)
    if (source.kind === 'concentric') link(this.concentric, a.entity, b.entity)
    if (!isCoincident(source)) return
    const usable = [a, b].every(side => side.point === undefined || isEnd(side.point))
    if (usable && (isEnd(a.point) || isEnd(b.point))) {
      const [first, second] = a.entity <= b.entity ? [a, b] : [b, a]
      pushTo(this.contacts, pairKey(a, b), { row, at: `${first.point ?? ''}|${second.point ?? ''}` })
    }
    if (this.isPoint(a) && this.isPoint(b)) link(this.joined, this.pointKey(a), this.pointKey(b))
  }

  private isPoint(ref: VertexRefPoint): boolean {
    return ref.point !== undefined || this.kinds.get(ref.entity) === 'point'
  }

  // One key per point the solver treats as one: a bare circle is its centre, a
  // bare line or arc its start.
  private pointKey(ref: VertexRefPoint): string {
    const kind = this.kinds.get(ref.entity)
    if (kind === 'point') return `${ref.entity} `
    if (kind === 'circle') return `${ref.entity} center`
    return `${ref.entity} ${ref.point ?? 'start'}`
  }

  // The point each side of a coincident names; null for a whole curve.
  private heldPoints(source: PartConstraint, a: VertexRefPoint | null, b: VertexRefPoint | null): Array<string | null> {
    return ([[source.a, a], [source.b, b]] as const).map(([ref, side]) => {
      if (ref === ORIGIN) return ORIGIN
      return side !== null && this.isPoint(side) ? this.pointKey(side) : null
    })
  }

  // Whether a ref names a whole curve that can bound an area.
  private isProfile(side: VertexRefPoint | null): boolean {
    if (side === null || side.point !== undefined || this.construction.has(side.entity)) return false
    const kind = this.kinds.get(side.entity) ?? ''
    // The kind of a face member that was never cast is not known here.
    return kind === '' || CURVE_KINDS.has(kind)
  }

  private isProfileEnd(key: string): boolean {
    const [entity, point] = key.split(' ')
    return isEnd(point) && this.isProfile({ entity })
  }

  // Everything the remaining rows but `without` link to `start`.
  private reach(start: string, links: Links, without: number): Set<string> {
    const seen = new Set([start])
    for (const at of seen) {
      for (const { to, row } of links.get(at) ?? []) {
        if (row !== without && this.alive[row]) seen.add(to)
      }
    }
    return seen
  }

  // The arcs whose centre and end a distance measures between, each with
  // whether the arc's own radius states the same length. The solver finds the
  // arc through the joined points and holds its angle when the lengths agree.
  private measuredArcs(distance: ArcDistance, without: number): string {
    const from = this.reach(distance.from, this.joined, without)
    const to = this.reach(distance.to, this.joined, without)
    const found = new Set<string>()
    for (const [ends, centres] of [[from, to], [to, from]]) {
      for (const key of ends) {
        const [arc, point] = key.split(' ')
        if (!isEnd(point) || this.kinds.get(arc) !== 'arc') continue
        const shared = this.reach(arc, this.concentric, without)
        if (![...shared].some(id => centres.has(`${id} center`))) continue
        const stated = (this.radii.get(arc) ?? []).some(row => row !== without && this.alive[row]
          && mayBeSameLength(
            this.rows[distance.row].source.value,
            this.rows[row].source.value,
            this.rows[row].source.kind === 'radius' ? 1 : 0.5,
          ))
        found.add(`${arc} ${stated}`)
      }
    }
    return [...found].sort().join('|')
  }

  // Whether the area builder takes a tangent as a declared contact. The solve
  // only meets a tangency approximately, so without the row the two curves may
  // cross twice or miss, and the areas they bound change.
  private boundsAreas({ a, b }: Row): boolean {
    return this.isProfile(a) && this.isProfile(b)
  }

  // Whether a coincident holds the corner of an area shut. It is redundant when
  // dimensions put the two ends together as well, but those are rounded numbers
  // and may leave a gap wider than the area builder closes.
  private closesCorner({ source, a, b }: Row, index: number): boolean {
    const [from, to] = this.heldPoints(source, a, b)
    if (from !== null && to !== null) {
      if (this.isProfileEnd(from) && this.isProfileEnd(to)) return !this.reach(from, this.welded, index).has(to)
      const near = this.reach(from, this.held, index)
      if (near.has(to)) return false
      return [near, this.reach(to, this.held, index)].every(side => [...side].some(key => this.isProfileEnd(key)))
    }
    const [point, curve] = from !== null ? [from, b] : [to, a]
    if (point === null || !this.isProfile(curve)) return false
    const copies = this.onCurve.get(curve!.entity) ?? []
    if (copies.some(copy => copy.row !== index && this.alive[copy.row] && copy.point === point)) return false
    return [...this.reach(point, this.held, index)].some(key => this.isProfileEnd(key))
  }

  // Whether anything that stays depends on the row at `index`.
  private isRead(index: number): boolean {
    const row = this.rows[index]
    const stays = (other: number) => other !== index && this.alive[other]
    if (this.docks.get(row.source.id)?.some(stays)) return true
    switch (row.source.kind) {
      case 'tangent':
        return this.boundsAreas(row)
          && !this.tangents.get(pairKey(row.a!, row.b!))!.some(copy => stays(copy) && this.boundsAreas(this.rows[copy]))
      case 'coincident':
      case 'colinear':
        return this.isTangentContact(row, index) || this.closesCorner(row, index) || this.isReadByDistance(index)
      case 'concentric':
      case 'radius':
      case 'diameter':
        return this.isReadByDistance(index)
      default:
        return false
    }
  }

  // Whether a tangent touches where this coincident says. The solver writes a
  // tangent for the contact the first coincident of both curves names; without
  // one a spline tangent is not used at all, and the others fall back to a form
  // that is singular at the contact.
  private isTangentContact({ a, b }: Row, index: number): boolean {
    if (a === null || b === null) return false
    const pair = pairKey(a, b)
    if (!this.tangents.get(pair)?.some(tangent => this.alive[tangent])) return false
    const [first, second] = (this.contacts.get(pair) ?? []).filter(contact => this.alive[contact.row])
    return first?.row === index && first.at !== second?.at
  }

  private isReadByDistance(index: number): boolean {
    return this.arcDistances.some(distance => this.alive[distance.row]
      && this.measuredArcs(distance, index) !== distance.reads)
  }

  removable(candidates: ReadonlySet<string>, firstOnly: boolean): Set<string> {
    const removed = new Set<string>()
    // The last candidate is tried first, so of two equal rows the earlier one
    // stays. The rounds repeat because a row that goes frees the ones it read.
    let left = this.rows.flatMap((row, index) => (candidates.has(row.source.id) ? [index] : [])).reverse()
    for (let before = -1; before !== left.length;) {
      before = left.length
      left = left.filter(index => {
        if ((firstOnly && removed.size > 0) || this.isRead(index)) return true
        this.alive[index] = false
        removed.add(this.rows[index].source.id)
        return false
      })
      if (firstOnly) break
    }
    return removed
  }
}

function pairKey(a: VertexRefPoint, b: VertexRefPoint): string {
  return a.entity <= b.entity ? `${a.entity} ${b.entity}` : `${b.entity} ${a.entity}`
}

/** A colinear row reaches the solver as a coincident. */
const isCoincident = (row: PartConstraint): boolean => row.kind === 'coincident' || row.kind === 'colinear'

/** The `candidates` that can go without changing what stays. */
export function removableRows(feature: SketchFeature, candidates: ReadonlySet<string>): Set<string> {
  return new SketchReads(feature).removable(candidates, false)
}

/** Whether any of the `candidates` can go: `removableRows`, up to the first. */
export function hasRemovableRow(feature: SketchFeature, candidates: ReadonlySet<string>): boolean {
  return new SketchReads(feature).removable(candidates, true).size > 0
}
