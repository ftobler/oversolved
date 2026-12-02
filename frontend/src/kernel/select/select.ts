// The selector engine: evaluate a structured predicate over a solved body set
// and return the query strings a click would have stored. Pure TS over the
// solve result, with no OCC import, so it unit-tests without WASM.
//
// `and` narrows sequentially (CadQuery chaining: "|Z" then ">Z"), so an
// `extreme` clause groups the extremes of whatever the earlier clauses left. An
// empty result is an error whose message carries the nearest-miss count per
// predicate and, for a `type` clause, the values present and the full valid
// vocabulary, so an authoring agent can see which clause killed the match.

import type { PartResult } from '@/types/cad'
import { parseAncestry } from '@/kernel/query'
import { DEFAULT_MEASURE_TOLERANCE, valueWithinTolerance } from '@/kernel/occ/measureTolerance'
import { TOL_SELECT_DIRECTION } from '@/kernel/solverConstants'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { SelectorError } from './errors'
import {
  bboxOf,
  convexityOf,
  cross,
  directionOf,
  dot,
  edgeCandidates,
  faceCandidates,
  geometryOf,
  isSeamEdge,
  normalize,
  pointOf,
  radiusOf,
  suggestTypeName,
  typeOf,
  typeVocabulary,
  vertexCandidates,
  type Candidate,
} from './geometry'
import type { CenterTest, Predicate, RadiusTest, SelectKind, SelectResult, Selector, SheetPredicate, Vec3 } from './types'

// Direction tests compare unit vectors against one angular rung,
// TOL_SELECT_DIRECTION in solverConstants, stated as a sine: parallel when
// |a x axis| is under it, perpendicular when |a . axis| is. Both clauses read
// the same angle now; parallel used to test 1 - 1e-6 against the dot, which
// admits sines to ~1.4e-3, ~1400x looser than the perpendicular clause.

export interface EvalContext {
  parts: Record<string, PartResult>
  from?: string
  // Per tracked body: the sheet role tables the `sheet` predicate reads.
  sheets?: Record<string, SheetResult>
}

function isZero(v: Vec3): boolean {
  return v[0] === 0 && v[1] === 0 && v[2] === 0
}

function crossMagnitude(a: Vec3, b: Vec3): number {
  const c = cross(a, b)
  return Math.hypot(c[0], c[1], c[2])
}

// A zero direction or a zero axis has a zero cross against everything, which
// the `<` test would read as parallel to all: refuse both, as the
// perpendicular clause does.
function isParallel(a: Vec3 | null, axis: Vec3): boolean {
  return a !== null && !isZero(a) && !isZero(axis) && crossMagnitude(a, axis) < TOL_SELECT_DIRECTION
}

function isPerpendicular(a: Vec3 | null, axis: Vec3): boolean {
  // A zero direction or a zero axis has a zero dot against everything, which the
  // `<` test would read as perpendicular to all: refuse both.
  return a !== null && !isZero(a) && !isZero(axis) && Math.abs(dot(a, axis)) < TOL_SELECT_DIRECTION
}

function radiusMatches(value: number | null, test: RadiusTest): boolean {
  if (value === null) return false
  if (typeof test === 'number') return valueWithinTolerance(value, test)
  if (test.eq !== undefined && !valueWithinTolerance(value, test.eq)) return false
  if (test.min !== undefined && value < test.min - DEFAULT_MEASURE_TOLERANCE.abs) return false
  if (test.max !== undefined && value > test.max + DEFAULT_MEASURE_TOLERANCE.abs) return false
  return true
}

/** A position match on the element's centre point. The named radius is an
 *  absolute distance, so only `DEFAULT_MEASURE_TOLERANCE.abs` is added (the
 *  relative term of a measure budget scales with an expected value, and a point
 *  match has none); the default radius is that same floor. The floor is 1e-6,
 *  in the kernel tolerance ladder (OCC_CONFUSION 1e-7 < 1e-6 <=
 *  TOL_TOPOLOGY_MERGE 1e-5), and is the same absolute floor `within` uses. */
function centerMatches(value: Vec3 | null, test: CenterTest): boolean {
  // A mate ref reaches the engine without validateSelector, so a malformed
  // test is a non-match rather than a TypeError on a raw undefined index.
  if (value === null) return false
  // Point-distance form.
  if ('point' in test && Array.isArray(test.point)) {
    const distance = Math.hypot(value[0] - test.point[0], value[1] - test.point[1], value[2] - test.point[2])
    return distance <= (test.radius ?? 0) + DEFAULT_MEASURE_TOLERANCE.abs
  }
  // Axis-range form: one coordinate of the representative point.
  if ('axis' in test && (test.axis === 'x' || test.axis === 'y' || test.axis === 'z')) {
    const axis = test.axis === 'x' ? 0 : test.axis === 'y' ? 1 : 2
    const coord = value[axis]
    const tol = DEFAULT_MEASURE_TOLERANCE.abs
    let min = test.min
    let max = test.max
    if (test.at !== undefined) {
      min = test.at
      max = test.at
    }
    if (min !== undefined && coord < min - tol) return false
    if (max !== undefined && coord > max + tol) return false
    return min !== undefined || max !== undefined
  }
  return false
}

/** Whether an element query's ancestry names `featureId`. The query string is
 *  opaque outside the query engine, so this goes through parseAncestry rather
 *  than any substring test. A non-ancestry or malformed query is a non-match,
 *  never a throw: the query arrays are padded with '' placeholders. */
function createdByMatches(query: string, featureId: string): boolean {
  if (!query.startsWith('?')) return false
  try {
    const [ids] = parseAncestry(query)
    return ids.includes('@' + featureId)
  } catch {
    return false
  }
}

function extremeGroup(spec: { axis: Vec3; side: 'min' | 'max' }, pool: Candidate[]): Candidate[] {
  const axis = normalize(spec.axis)
  const projections = new Map<Candidate, number>()
  for (const c of pool) {
    const point = pointOf(c)
    if (point !== null) projections.set(c, dot(point, axis))
  }
  if (projections.size === 0) return []
  let best = spec.side === 'max' ? -Infinity : Infinity
  for (const v of projections.values()) best = spec.side === 'max' ? Math.max(best, v) : Math.min(best, v)
  // Group on the absolute measure floor, the same one `center` and `within`
  // use. The relative term of a measure budget scales with the projected
  // coordinate itself: the same part translated 1000 along the axis would
  // group points 1e-3 apart while the part at the origin groups at the 1e-6
  // floor, so `extreme` would answer differently for the two copies. A
  // projection has no expected value to scale; only the floor is sound.
  return pool.filter(c => {
    const v = projections.get(c)
    return v !== undefined && Math.abs(v - best) <= DEFAULT_MEASURE_TOLERANCE.abs
  })
}

function withinGroup(spec: { axis: 'x' | 'y' | 'z'; min?: number; max?: number }, pool: Candidate[]): Candidate[] {
  const axis = spec.axis === 'x' ? 0 : spec.axis === 'y' ? 1 : 2
  const tol = DEFAULT_MEASURE_TOLERANCE.abs
  return pool.filter(c => {
    const bounds = bboxOf(c)
    if (bounds === null) return false
    // The WHOLE box must sit in the range: an element crossing a boundary is out,
    // even when its centre or one end is in. The tolerance is the same measure
    // tolerance the radius and extreme tests use, so a value authored as the
    // boundary itself is not lost to f64 noise.
    if (spec.min !== undefined && bounds.min[axis] < spec.min - tol) return false
    if (spec.max !== undefined && bounds.max[axis] > spec.max + tol) return false
    return true
  })
}

function onFace(inner: Selector, pool: Candidate[], ctx: EvalContext): Candidate[] {  if (inner.kind !== 'face') {
    throw new SelectorError('on_face needs a face selector (kind "face")')
  }
  // An inner selector that omits `from` inherits the outer one: "edges bounding
  // this body's faces" is the intended reading when the outer names a body.
  const from = inner.from ?? ctx.from
  const faceSelector: Selector = {
    kind: 'face',
    ...(from !== undefined && { from }),
    ...(inner.where !== undefined && { where: inner.where }),
  }
  const faces = runSelector(faceSelector, ctx.parts, ctx.sheets)
  const boundary = new Set<string>()
  for (const face of faces) {
    const faceEdges = ctx.parts[face.partId]?.mesh?.face_edge_queries?.[face.index]
    if (faceEdges) for (const q of faceEdges) boundary.add(q)
  }
  return pool.filter(c => c.kind === 'edge' && boundary.has(c.query))
}

/** The index of the face a query names on a body, so a `panel`/`bend` filter
 *  can be turned into a UUID. `face:` wrappers unwrap; an unknown query is -1. */
function faceIndexOfQuery(part: PartResult | undefined, query: string): number {
  const queries = part?.mesh?.face_queries ?? []
  const bare = query.startsWith('face:') ? query.slice('face:'.length) : query
  return queries.findIndex((candidate) => candidate === query || candidate === bare)
}

/** The UUID a candidate index names. Candidate indices are the render arrays'
 *  order (the tessellation's face sort and the edge sort), while the sheet
 *  role tables are keyed by the solid's canonical UUIDs; the render results
 *  carry their own UUID array for exactly this mapping. The canonical sheet
 *  list is only a fallback for a result decoded before those arrays existed. */
function candidateUuid(candidate: Candidate, sheet: SheetResult): string | null {
  // A vertex has no sheet role; without this it would read the face UUID list
  // at a vertex index and can accidentally match a panel or bend role.
  if (candidate.kind === 'vertex') return null
  const direct = candidate.kind === 'edge'
    ? candidate.part.edge_uuids?.[candidate.index]
    : candidate.part.mesh?.face_uuids?.[candidate.index]
  if (direct !== undefined) return direct
  const uuids = candidate.kind === 'edge' ? sheet.edge_uuids : sheet.face_uuids
  return uuids[candidate.index] ?? null
}

/** The UUID a face-array index names, in the same render order. */
function faceUuidAt(sheet: SheetResult, part: PartResult | undefined, index: number): string | null {
  if (index < 0) return null
  const direct = part?.mesh?.face_uuids?.[index]
  return direct !== undefined ? direct : (sheet.face_uuids[index] ?? null)
}

/** The sheet role row for one candidate, from its UUID in the tracked body's
 *  role tables. */
function sheetRoleOf(
  candidate: Candidate,
  sheet: SheetResult,
): { role: string; panel: number | null; bend: number | null } | null {
  const uuid = candidateUuid(candidate, sheet)
  if (uuid === null) return null
  if (candidate.kind === 'edge') {
    const row = sheet.roles.edge_roles.find((entry) => entry.edge === uuid)
    return row === undefined ? null : { role: row.role, panel: row.panel, bend: row.bend }
  }
  const row = sheet.roles.face_roles.find((entry) => entry.face === uuid)
  return row === undefined ? null : { role: row.role, panel: row.panel, bend: row.bend }
}

/** The panel index a `panel` filter names: 'fixed', or a face query naming one
 *  of its A faces. Null when the filter matches no panel. */
function panelIndexOf(sheet: SheetResult, value: string, part: PartResult | undefined): number | null {
  const model = sheet.model
  if (model === null) return null
  if (value === 'fixed') return model.fixed_panel
  const at = faceIndexOfQuery(part, value)
  if (at < 0) return null
  const uuid = faceUuidAt(sheet, part, at)
  if (uuid === null) return null
  const index = model.panels.findIndex((panel) => panel.a_faces.includes(uuid))
  return index < 0 ? null : index
}

/** The bend index a `bend` filter names: a face query naming one of its inner or
 *  outer faces. Null when the filter matches no bend. */
function bendIndexOf(sheet: SheetResult, value: string, part: PartResult | undefined): number | null {
  const model = sheet.model
  if (model === null) return null
  const at = faceIndexOfQuery(part, value)
  if (at < 0) return null
  const uuid = faceUuidAt(sheet, part, at)
  if (uuid === null) return null
  const index = model.bends.findIndex(
    (bend) => bend.inner_faces.includes(uuid) || bend.outer_faces.includes(uuid),
  )
  return index < 0 ? null : index
}

function sheetMatches(predicate: SheetPredicate, candidate: Candidate, ctx: EvalContext): boolean {
  const sheet = ctx.sheets?.[candidate.partId]
  // An untracked body is refused by runSelector before any candidate is tested;
  // one met here belongs to a mixed body set, where it simply has no role. An
  // ended-final body has no model until a flat is requested, so it has no role
  // table to match either.
  if (sheet === undefined || sheet.model === null) return false
  const row = sheetRoleOf(candidate, sheet)
  if (row === null || row.role !== predicate.role) return false
  if (predicate.panel !== undefined) {
    const panel = panelIndexOf(sheet, predicate.panel, ctx.parts[candidate.partId])
    if (panel === null || row.panel !== panel) return false
  }
  if (predicate.bend !== undefined) {
    const bend = bendIndexOf(sheet, predicate.bend, ctx.parts[candidate.partId])
    if (bend === null || row.bend !== bend) return false
  }
  return true
}

function evaluate(p: Predicate, pool: Candidate[], ctx: EvalContext): Candidate[] {
  if ('and' in p) {
    let current = pool
    for (const child of p.and) current = evaluate(child, current, ctx)
    return current
  }
  if ('or' in p) {
    const matched = new Set<Candidate>()
    for (const child of p.or) for (const c of evaluate(child, pool, ctx)) matched.add(c)
    return pool.filter(c => matched.has(c))
  }
  if ('not' in p) {
    const rejected = new Set(evaluate(p.not, pool, ctx))
    return pool.filter(c => !rejected.has(c))
  }
  if ('parallel' in p) {
    const axis = normalize(p.parallel)
    return pool.filter(c => isParallel(directionOf(c), axis))
  }
  if ('perpendicular' in p) {
    const axis = normalize(p.perpendicular)
    return pool.filter(c => isPerpendicular(directionOf(c), axis))
  }
  if ('type' in p) return pool.filter(c => typeOf(c) === p.type)
  if ('extreme' in p) return extremeGroup(p.extreme, pool)
  if ('within' in p) return withinGroup(p.within, pool)
  if ('center' in p) return pool.filter(c => centerMatches(pointOf(c), p.center))
  if ('on_face' in p) return onFace(p.on_face, pool, ctx)
  if ('created_by' in p) return pool.filter(c => createdByMatches(c.query, p.created_by))
  if ('convexity' in p) return pool.filter(c => convexityOf(c) === p.convexity)
  // An edge-only leaf: a face or vertex candidate has no seam flag, so it
  // matches neither `true` nor `false` (the `radius`-on-a-vertex rule).
  if ('seam' in p) return pool.filter(c => c.kind === 'edge' && isSeamEdge(c) === p.seam)
  if ('sheet' in p) return pool.filter(c => sheetMatches(p.sheet, c, ctx))
  return pool.filter(c => radiusMatches(radiusOf(c), p.radius))
}

function label(p: Predicate): string {
  if ('parallel' in p) return `parallel [${p.parallel.join(', ')}]`
  if ('perpendicular' in p) return `perpendicular [${p.perpendicular.join(', ')}]`
  if ('type' in p) return `type "${p.type}"`
  // The whole clause, not an abbreviation: an author copies it back to fix it.
  if ('extreme' in p) return `extreme ${JSON.stringify(p.extreme)}`
  if ('within' in p) return `within ${JSON.stringify(p.within)}`
  if ('center' in p) return `center ${JSON.stringify(p.center)}`
  if ('on_face' in p) return `on_face {${p.on_face.kind}}`
  if ('created_by' in p) return `created_by "${p.created_by}"`
  if ('radius' in p) return `radius ${JSON.stringify(p.radius)}`
  if ('convexity' in p) return `convexity "${p.convexity}"`
  if ('seam' in p) return `seam ${p.seam}`
  if ('sheet' in p) return `sheet ${JSON.stringify(p.sheet)}`
  if ('not' in p) return 'not(...)'
  if ('and' in p) return 'and(...)'
  return 'or(...)'
}

/** Per-predicate nearest-miss counts. For a top-level `and` this walks the
 *  clauses in order, each measured against the set the previous clause left;
 *  every other shape reports one count over the incoming pool. The later
 *  clauses are phrased "then ... left M of N" so a count is not read as the
 *  clause's match over the whole pool: `within x min 140 matched 0` read as
 *  independent while that predicate alone matched 30 (kcl enclosure F3). */
function diagnose(p: Predicate, pool: Candidate[], ctx: EvalContext, kind: SelectKind): string[] {
  if ('and' in p) {
    const out: string[] = []
    let current = pool
    p.and.forEach((child, index) => {
      const matched = evaluate(child, current, ctx)
      const lines = describeOne(child, current, matched.length, ctx, kind)
      out.push(...(index === 0 ? lines : lines.map(line => thenLine(line, child, matched.length, current.length))))
      current = matched
    })
    return out
  }
  return describeOne(p, pool, evaluate(p, pool, ctx).length, ctx, kind)
}

/** A later `and` clause's line: what it left of what the earlier ones kept. */
function thenLine(line: string, p: Predicate, matched: number, of: number): string {
  const head = `${label(p)} matched ${matched}`
  // A line the head does not open (never today) keeps its own text whole.
  if (!line.startsWith(head)) return `then ${line}`
  return `then ${label(p)} left ${matched} of ${of}${line.slice(head.length)}`
}

/** A `type` clause that matched nothing also names the values it could have
 *  used: the ones present on the candidates and the full vocabulary for the
 *  kind. An unknown name also gets the closest vocabulary spelling, so one call
 *  fixes a wrong guess instead of a nearest-miss count. */
function typeDetail(p: { type: string }, pool: Candidate[], kind: SelectKind): string {
  const present = [...new Set(pool.map(typeOf).filter((t): t is string => t !== null))].sort()
  const valid = typeVocabulary(kind)
  const noun = kind === 'edge' ? 'edge kinds' : kind === 'face' ? 'face types' : 'vertex types'
  const suggestion = suggestTypeName(p.type, kind)
  const hint = suggestion === null ? '' : `; did you mean "${suggestion}"?`
  return `${label(p)} matched 0${hint}; present ${noun}: ${present.join(', ') || 'none'}; valid ${noun}: ${valid.join(', ')}`
}

function describeOne(p: Predicate, pool: Candidate[], matched: number, ctx: EvalContext, kind: SelectKind): string[] {
  if ('and' in p) return diagnose(p, pool, ctx, kind)
  if ('type' in p && matched === 0) return [typeDetail(p, pool, kind)]
  if ('sheet' in p && matched === 0) {
    // The counts answer "which role did I mean": a typo, a wrong body, or a
    // role this body does not have.
    const counts = new Map<string, number>()
    for (const candidate of pool) {
      const sheet = ctx.sheets?.[candidate.partId]
      if (sheet === undefined) continue
      const row = sheetRoleOf(candidate, sheet)
      if (row === null) continue
      counts.set(row.role, (counts.get(row.role) ?? 0) + 1)
    }
    const present = [...counts.entries()].map(([role, count]) => `${role} ${count}`).join(', ') || 'none'
    return [`${label(p)} matched 0; roles present: ${present}`]
  }
  return [`${label(p)} matched ${matched}`]
}

function emptyError(selector: Selector, pool: Candidate[], ctx: EvalContext): SelectorError {
  const what = selector.kind === 'edge' ? 'edges' : selector.kind === 'face' ? 'faces' : 'vertices'
  const details = selector.where ? diagnose(selector.where, pool, ctx, selector.kind) : ['no candidates']
  const count = `${pool.length} candidate${pool.length === 1 ? '' : 's'}`
  return new SelectorError(`selector matched no ${what} (${count}: ${details.join(', ')})`)
}

function candidatesFor(selector: Selector, parts: Record<string, PartResult>): Candidate[] {
  if (selector.from !== undefined && !(selector.from in parts)) {
    throw new SelectorError(`no body named "${selector.from}"`)
  }
  if (selector.kind === 'edge') return edgeCandidates(parts, selector.from)
  return selector.kind === 'face' ? faceCandidates(parts, selector.from) : vertexCandidates(parts, selector.from)
}

/** Run a selector, throwing SelectorError with diagnostics on an empty match. */
function runSelector(
  selector: Selector,
  parts: Record<string, PartResult>,
  sheets?: Record<string, SheetResult>,
): Candidate[] {
  const ctx: EvalContext = {
    parts,
    ...(selector.from !== undefined && { from: selector.from }),
    ...(sheets !== undefined && { sheets }),
  }
  if (selector.where !== undefined && hasSheetPredicate(selector.where)) {
    // A sheet predicate reads role tables a body only has once Convert tracked
    // it. Say so, and name the two ways forward, rather than matching nothing.
    if (selector.from !== undefined && sheets?.[selector.from] === undefined) {
      throw new SelectorError(`body "${selector.from}" is not a sheet; convert it or use measure flat`)
    }
    if (sheets === undefined || Object.keys(sheets).length === 0) {
      throw new SelectorError('this body is not a sheet; convert it or use measure flat')
    }
  }
  const pool = candidatesFor(selector, parts)
  const out = selector.where ? evaluate(selector.where, pool, ctx) : pool
  if (out.length === 0) throw emptyError(selector, pool, ctx)
  return out
}

function hasSheetPredicate(p: Predicate): boolean {
  if ('sheet' in p) return true
  if ('and' in p) return p.and.some(hasSheetPredicate)
  if ('or' in p) return p.or.some(hasSheetPredicate)
  if ('not' in p) return hasSheetPredicate(p.not)
  if ('on_face' in p) return p.on_face.where !== undefined && hasSheetPredicate(p.on_face.where)
  return false
}

/**
 * Select faces, edges or vertices by predicate over a solved body set. Returns the
 * queries to store plus a per-item geometry summary, in deterministic order
 * (body id sorted, then face/edge/vertex index). Throws SelectorError on an
 * invalid expression or an empty match.
 */
export function selectByPredicate(
  selector: Selector,
  parts: Record<string, PartResult>,
  sheets?: Record<string, SheetResult>,
): SelectResult {
  const candidates = runSelector(selector, parts, sheets)
  const items = candidates.map(c => ({
    query: c.query,
    kind: c.kind,
    part: c.partId,
    index: c.index,
    geometry: geometryOf(c),
  }))
  return { queries: items.map(i => i.query), items }
}
