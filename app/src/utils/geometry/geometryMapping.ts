import type {
  Sketch, Constraints, Point,
  PartEntityDef, SketchFeature, PartConstraint, ConstraintRender, LinearAxis,
  LineSegment, Circle, Arc, PointEntity, Ellipse, Spline, FitSpline, Entity,
} from '@/types/cad'
import { getDefaultParams } from '@/registry'
import { getEntityKind } from '@/types/cad'
import { segmentsAreParallel } from '@/utils/geometry/segmentGeometry'
// Import from ellipseAxis directly (not the sketchHelpers re-export): sketchHelpers
// pulls in Three.js, and this module sits in the headless closure of the sketch
// editor store, which must stay Three-free.
import { ellipseAxisPoints } from '@/utils/geometry/ellipseAxis'
import { lineRimGap, rimGap, type Rim, type RimGap } from '@/utils/geometry/rimDistance'
import { resolveVertexRef } from '@/types/vertexRef'
import { fitPointIndex } from '@/types/vertexKeys'
import { dimensionValueFromRender } from '@/utils/geometry/dimensionMeasure'
import { evalExpr } from '@/kernel/evalExpr'
import { resolveSketchDimensions } from '@/kernel/sketchDimensions'

type ResolvedRef = { entity: string; point?: string } | null | undefined

/** The origin query is not a sketch entity: the solver lowers it to the
 *  sketch-local document origin, and the renderer resolves it the same way
 *  through `ConstraintRenderContext` rather than adding a fake map entry. */
const ORIGIN_REF = '@builtin_origin'

/** Optional render inputs that live outside the sketch map. `originLocal` is
 *  the document origin (0,0,0) in this sketch's local 2D frame; it defaults to
 *  [0,0], which is exact for the builtin planes. */
export interface ConstraintRenderContext {
  originLocal?: Point
  /** The names above the sketch, which `deriveConstraints` reads for the
   *  dimension texts it draws before a solve has landed. */
  variables?: Record<string, number>
}

interface ResolvedConstraint {
  id: string
  kind: string
  value?: number
  target?: ResolvedRef
  a?: ResolvedRef
  b?: ResolvedRef
  line?: ResolvedRef
  arc?: ResolvedRef
  point?: ResolvedRef
  point_a?: ResolvedRef
  point_b?: ResolvedRef
  pos?: [number, number]
  linear_axis?: LinearAxis
}

/** Convert flat array format (from the document's initial map or solver output) to UI
 *  Sketch format. Ensures all entities are present in result, defaulting to zero-params
 *  if missing. */
export function unflattenGeometry(
  flat: Record<string, number[]> | undefined,
  entities: PartEntityDef[] | undefined
): Sketch {
  if (!entities) return {}
  const result: Sketch = {}
  const data = flat || {}

  for (const entityDef of entities) {
    const { id } = entityDef
    const kind = entityDef.kind
    const construction = entityDef.construction === true
    const params = data[id] || getDefaultParams(kind)

    if (kind === 'line') {
      result[id] = {
        start: [params[0] || 0, params[1] || 0],
        end: [params[2] || 0, params[3] || 0],
        ...(construction && { construction: true }),
      } as LineSegment
    } else if (kind === 'circle') {
      result[id] = {
        center: [params[0] || 0, params[1] || 0],
        radius: params[2] || 0,
        ...(construction && { construction: true }),
      } as Circle
    } else if (kind === 'arc') {
      const cx = params[0] || 0, cy = params[1] || 0, r = params[2] || 0, a0 = params[3] || 0, a1 = params[4] || 0
      result[id] = {
        center: [cx, cy],
        radius: r,
        angle_start: a0,
        angle_end: a1,
        start: [cx + r * Math.cos((a0 * Math.PI) / 180), cy + r * Math.sin((a0 * Math.PI) / 180)],
        end: [cx + r * Math.cos((a1 * Math.PI) / 180), cy + r * Math.sin((a1 * Math.PI) / 180)],
        ...(construction && { construction: true }),
      } as Arc
    } else if (kind === 'ellipse') {
      result[id] = {
        center: [params[0] || 0, params[1] || 0],
        a: params[2] || 0,
        b: params[3] || 0,
        theta: params[4] || 0,
        ...(construction && { construction: true }),
      } as Ellipse
    } else if (kind === 'spline') {
      result[id] = {
        p1: [params[0] || 0, params[1] || 0],
        p2: [params[2] || 0, params[3] || 0],
        p3: [params[4] || 0, params[5] || 0],
        p4: [params[6] || 0, params[7] || 0],
        ...(construction && { construction: true }),
      } as Spline
    } else if (kind === 'fit_spline') {
      // The flat block is the fit points then the optional handles (D2), the
      // same order the document and the solver use; `handles` says how many.
      const handleCount = entityDef.handles === 'both' ? 2 : entityDef.handles === 'start' || entityDef.handles === 'end' ? 1 : 0
      const n = Math.max(0, (params.length - 2 * handleCount) / 2)
      const points: Point[] = []
      for (let i = 0; i < n; i++) points.push([params[2 * i] || 0, params[2 * i + 1] || 0])
      let next = 2 * n
      const fit: FitSpline = { points }
      if (entityDef.handles === 'start' || entityDef.handles === 'both') {
        fit.handleStart = [params[next] || 0, params[next + 1] || 0]
        next += 2
      }
      if (entityDef.handles === 'end' || entityDef.handles === 'both') {
        fit.handleEnd = [params[next] || 0, params[next + 1] || 0]
      }
      result[id] = {
        ...fit,
        ...(construction && { construction: true }),
      } as FitSpline
    } else if (kind === 'point') {
      result[id] = {
        x: params[0] || 0,
        y: params[1] || 0,
        ...(construction && { construction: true }),
      } as PointEntity
    }
  }
  return result
}

/** Resolve a query string (e.g. "$line1" or "$arc1start") to an {entity, point?} ref.
 *  Thin wrapper over the shared vertex-ref reader; types/vertexRef owns the
 *  full-id-first + longest-eid tie-break. Dict refs are passed through by the
 *  callers' `normalize`, so only the string form reaches here. */
function resolveQueryRef(q: string | undefined, knownIds: ReadonlySet<string>): { entity: string; point?: string } | null {
  if (typeof q !== 'string') return null
  return resolveVertexRef(knownIds, q)
}

export function geomPoint(sketch: Sketch, ref: { entity: string; point?: string }): [number, number] | null {
  const entity = sketch[ref.entity]
  if (!entity) return null
  const pt = ref.point || 'start'

  const kind = getEntityKind(entity)
  if (kind === 'arc') {
    const arc = entity as Arc
    if (pt === 'center') return [...arc.center] as [number, number]
    return pt !== 'end' ? arc.start : arc.end
  } else if (kind === 'line') {
    const line = entity as LineSegment
    return pt === 'end' ? line.end : line.start
  } else if (kind === 'circle') {
    return (entity as Circle).center
  } else if (kind === 'ellipse') {
    const el = entity as Ellipse
    if (pt === 'major1' || pt === 'major2' || pt === 'minor1' || pt === 'minor2') {
      return ellipseAxisPoints(el.center[0], el.center[1], el.a, el.b, el.theta)[pt]
    }
    return [...el.center] as [number, number]
  } else if (kind === 'spline') {
    const sp = entity as Spline
    if (pt === 'end') return [...sp.p4] as [number, number]
    if (pt === 'c1') return [...sp.p2] as [number, number]
    if (pt === 'c2') return [...sp.p3] as [number, number]
    return [...sp.p1] as [number, number]
  } else if (kind === 'fit_spline') {
    const fs = entity as FitSpline
    const last = fs.points[fs.points.length - 1]
    if (pt === 'end') return [...last] as [number, number]
    if (pt === 'c1') return [...(fs.handleStart ?? fs.points[0])] as [number, number]
    if (pt === 'c2') return [...(fs.handleEnd ?? last)] as [number, number]
    const k = fitPointIndex(pt ?? '')
    if (k !== null && k < fs.points.length) return [...fs.points[k]] as [number, number]
    return [...fs.points[0]] as [number, number]
  } else {
    const p = entity as PointEntity
    return [p.x, p.y]
  }
}

// Resolve a constraint ref to {entity, point?}. The origin is kept as a ref so
// the dimension branches can place it; every other string goes through the
// shared vertex-ref reader, which only knows sketch map ids.
function normalizeRef(q: string | undefined, knownIds: ReadonlySet<string>): ResolvedRef {
  if (typeof q !== 'string') return q
  if (q === ORIGIN_REF) return { entity: ORIGIN_REF }
  return resolveQueryRef(q, knownIds)
}

// The single point reader for a constraint operand: the context origin for
// `@builtin_origin`, the sketch map otherwise. A dimension against the origin
// is drawn against this point exactly like one against a sketch entity.
function operandPoint(sketch: Sketch, ref: ResolvedRef, ctx: ConstraintRenderContext): Point | null {
  if (!ref) return null
  if (ref.entity === ORIGIN_REF) return ctx.originLocal ? [...ctx.originLocal] : [0, 0]
  return geomPoint(sketch, ref)
}

/** The rim a distance operand names: a whole circle or arc (null for anything
 *  else). Its centre is a point operand, named by its `center` vertex. */
function wholeRim(sketch: Sketch, ref: ResolvedRef): Rim | null {
  const entity = ref && !ref.point ? sketch[ref.entity] : undefined
  if (!entity) return null
  const kind = getEntityKind(entity)
  if (kind !== 'circle' && kind !== 'arc') return null
  const { center, radius } = entity as Circle | Arc
  return { at: center, radius }
}

/** The gap a `point_distance` with a whole circle or arc measures, or null when
 *  both operands are points (or one does not resolve). */
function pairRimGap(sketch: Sketch, a: ResolvedRef, b: ResolvedRef, ctx: ConstraintRenderContext): RimGap | null {
  const [rimA, rimB] = [wholeRim(sketch, a), wholeRim(sketch, b)]
  if (!rimA && !rimB) return null
  const asRim = (ref: ResolvedRef): Rim | null => {
    const at = operandPoint(sketch, ref, ctx)
    return at && { at, radius: 0 }
  }
  const [first, second] = [rimA ?? asRim(a), rimB ?? asRim(b)]
  return first && second && rimGap(first, second)
}

/**
 * How a `point_distance` or a line-first `line_distance` that names a whole
 * circle or arc measures its rim on the current geometry, or null when it names
 * none. The placement rules and the stored side read it; the render draws it.
 */
export function constraintRimGap(
  constraint: PartConstraint,
  sketch: Sketch,
  ctx: ConstraintRenderContext = {},
): RimGap | null {
  const knownIds = new Set(Object.keys(sketch))
  const [a, b] = [normalizeRef(constraint.a, knownIds), normalizeRef(constraint.b, knownIds)]
  if (constraint.kind === 'point_distance') return pairRimGap(sketch, a, b, ctx)
  if (constraint.kind !== 'line_distance') return null
  const line = a && !a.point ? sketch[a.entity] : undefined
  const rim = wholeRim(sketch, b)
  if (!rim || !line || getEntityKind(line) !== 'line') return null
  const { start, end } = line as LineSegment
  return lineRimGap(start, end, rim)
}

// Sketch entity ids for a render's `entity`/`entities`: the origin is not a map
// member, so pick, hover and selection must key on the real operand instead.
function entityIds(...refs: ResolvedRef[]): string[] {
  return refs.map(r => r?.entity).filter((e): e is string => !!e && e !== ORIGIN_REF)
}

/** A dimension's operands in the two hover forms the highlight readers key on:
 *  a whole-entity operand (a line, a circle) as its entity id, a point operand
 *  (an endpoint, a centre) as `entity:vertexKey`. A point operand lights its
 *  vertex dot only, never the line that owns it. The origin is not a map
 *  member and is dropped, as `entityIds` drops it. */
function operandMembers(...refs: ResolvedRef[]): { entities: string[]; points: string[] } {
  const entities: string[] = []
  const points: string[] = []
  for (const ref of refs) {
    if (!ref?.entity || ref.entity === ORIGIN_REF) continue
    const member = ref.point ? `${ref.entity}:${ref.point}` : ref.entity
    const list = ref.point ? points : entities
    if (!list.includes(member)) list.push(member)
  }
  return { entities, points }
}

/** The vertex key of an entity kind's first point, the point a group's
 *  translation is measured from. `undefined` lets `geomPoint` use the kind's
 *  default (a line's start, a point's xy). */
function groupAnchorPointKey(kind: string): string | undefined {
  return kind === 'circle' || kind === 'arc' || kind === 'ellipse' ? 'center' : undefined
}

// Public entry point. Delegates to the per-kind core renderer, then guarantees
// a selectable glyph: when the core can't build a specific render (an unknown
// or hand-edited shape, e.g. a parallel between two circles) we anchor a generic
// `symbol_unknown` tile at the first resolvable operand so the constraint stays
// visible and deletable rather than silently vanishing from the canvas.
export function computeConstraintRender(
  constraint: PartConstraint,
  sketch: Sketch,
  ctx: ConstraintRenderContext = {},
): ConstraintRender {
  const render = computeConstraintRenderCore(constraint, sketch, ctx)
  if (render.kind === 'unknown') return fallbackConstraintGlyph(constraint, sketch)
  // A driven dimension's stored value is only a seed. Its published number is
  // the measurement of the solved geometry the render was built from, using the
  // same rule as computeNaturalDimensionValue (the dialog's pre-fill).
  if (constraint.driven === true && 'value' in render) {
    const measured = dimensionValueFromRender(render)
    if (measured !== null) return { ...render, value: measured }
  }
  return render
}

// Anchor a fallback glyph at the first operand that resolves to a point. Returns
// `unknown` only when nothing resolves (e.g. every referenced entity is gone),
// in which case there is genuinely nowhere to put a tile.
function fallbackConstraintGlyph(constraint: PartConstraint, sketch: Sketch): ConstraintRender {
  const knownIds = new Set(Object.keys(sketch))
  const normalize = (q: string | undefined): ResolvedRef => normalizeRef(q, knownIds)
  const refs = [
    constraint.a, constraint.b, constraint.target,
    constraint.line, constraint.arc, constraint.point,
    constraint.point_a, constraint.point_b,
  ].map(normalize).filter((r): r is { entity: string; point?: string } => !!r)
  const entities = [...new Set(entityIds(...refs))]
  for (const ref of refs) {
    const at = geomPoint(sketch, ref)
    if (at) return { kind: 'symbol_unknown', at, entity: ref.entity, entities }
  }
  return { kind: 'unknown' }
}

// point_distance_x and point_distance_y are the same dimension transposed across
// the two axes; build the shared render and pick the per-axis fields by isX.
function pointDistanceAxisRender(
  dimKind: 'point_distance_x' | 'point_distance_y',
  resolved: ResolvedConstraint,
  sketch: Sketch,
  ctx: ConstraintRenderContext,
): ConstraintRender {
  if (!resolved.a || !resolved.b) return { kind: 'unknown' }
  // The origin is not a map member, so the pick entity is the sketch operand.
  const eid = entityIds(resolved.a, resolved.b)[0]
  if (!eid) return { kind: 'unknown' }
  const pa = operandPoint(sketch, resolved.a, ctx)
  const pb = operandPoint(sketch, resolved.b, ctx)
  if (!pa || !pb) return { kind: 'unknown' }
  const isX = dimKind === 'point_distance_x'
  const mid = isX ? (pa[1] + pb[1]) / 2 : (pa[0] + pb[0]) / 2
  return {
    kind: 'dim_linear',
    dimKind,
    p1: isX ? [pa[0], mid] : [mid, pa[1]],
    p2: isX ? [pb[0], mid] : [mid, pb[1]],
    value: resolved.value || 0,
    normal: isX ? [0, 1] : [1, 0],
    entity: eid,
    ...operandMembers(resolved.a, resolved.b),
    ext1_line: isX ? [pa[0] - 100, pa[1], pa[0] + 100, pa[1]] : [pa[0], pa[1] - 100, pa[0], pa[1] + 100],
    ext2_line: isX ? [pb[0] - 100, pb[1], pb[0] + 100, pb[1]] : [pb[0], pb[1] - 100, pb[0], pb[1] + 100],
    ...(resolved.pos && { pos: resolved.pos }),
  }
}

/** A constraint's rendered number: a stored number or a constant expression.
 *  `deriveConstraints` resolves any text that names something before it gets
 *  here. What still cannot evaluate renders 0 rather than NaN; the solve owns
 *  the real value and its dropped list. */
function renderValue(constraint: PartConstraint): number | undefined {
  const raw = constraint.value
  const value = typeof raw === 'string' ? evalExpr(raw) : raw
  if (value === undefined) return undefined
  if (!Number.isFinite(value)) return 0
  // An angle stores the number its label shows; the render carries theta (what
  // the lines pin) plus the flag, so a supplement-wedge label converts here.
  return constraint.kind === 'angle' && constraint.supplement === true ? 180 - value : value
}

function computeConstraintRenderCore(
  constraint: PartConstraint,
  sketch: Sketch,
  ctx: ConstraintRenderContext,
): ConstraintRender {
  // Normalize refs: convert query strings to {entity, point?} objects.
  const knownIds = new Set(Object.keys(sketch))
  const normalize = (q: string | undefined): ResolvedRef => normalizeRef(q, knownIds)
  const resolved: ResolvedConstraint = {
    ...constraint,
    value: renderValue(constraint),
    target:  normalize(constraint.target),
    a:       normalize(constraint.a),
    b:       normalize(constraint.b),
    line:    normalize(constraint.line),
    arc:     normalize(constraint.arc),
    point:   normalize(constraint.point),
    point_a: normalize(constraint.point_a),
    point_b: normalize(constraint.point_b),
  }
  const kind = resolved.kind

  // A group is one tile for the whole set, at the anchor point, and hovering it
  // highlights every member: a whole member's entity, or the held point's
  // marker for a point member. The anchor is the first member ref, the same one
  // the solver measures the group's translation from.
  if (kind === 'group') {
    const rawRefs = Array.isArray(constraint.refs) ? constraint.refs : []
    const whole: string[] = []
    const points: string[] = []
    const seen = new Set<string>()
    let anchor: ResolvedRef = null
    for (const raw of rawRefs) {
      const ref = typeof raw === 'string' ? normalize(raw) : raw as ResolvedRef
      const eid = ref?.entity
      if (!eid || eid === ORIGIN_REF) continue
      const member = ref?.point ? `${eid}:${ref.point}` : eid
      if (seen.has(member)) continue
      seen.add(member)
      if (ref?.point) points.push(member)
      else whole.push(member)
      anchor ??= ref
    }
    const anchorId = anchor?.entity
    const anchorEntity = anchorId ? sketch[anchorId] : undefined
    if (!anchorId || !anchorEntity) return { kind: 'unknown' }
    // geomPoint's whole-entity fallback is the start point, but a whole-entity
    // group anchor is the entity's first point as the solver names it: a
    // circle, arc or ellipse is anchored at its centre. A point-member anchor
    // names its own point.
    const key = anchor?.point ?? groupAnchorPointKey(getEntityKind(anchorEntity))
    const at = geomPoint(sketch, { entity: anchorId, point: key })
    if (!at) return { kind: 'unknown' }
    // The split is the count the tile names: a member id carrying `:` is a
    // point, and an entity id that happens to contain `:` must not be miscounted.
    return { kind: 'symbol_group', at, entity: anchorId, entities: whole, points }
  }

  // horizontal/vertical share the same anchoring; only the glyph differs.
  if (kind === 'horizontal' || kind === 'vertical') {
    const sym = kind === 'horizontal' ? 'symbol_h' : 'symbol_v'
    if (resolved.a && resolved.b) {
      const pa = geomPoint(sketch, resolved.a)
      const pb = geomPoint(sketch, resolved.b)
      if (!pa || !pb) return { kind: 'unknown' }
      const at: Point = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2]
      return { kind: sym, at, entity: resolved.a.entity, entities: entityIds(resolved.a, resolved.b) }
    }
    const eid = resolved.target?.entity
    if (!eid) return { kind: 'unknown' }
    const e = sketch[eid] as LineSegment | Arc
    if (!e || !('start' in e) || !('end' in e)) return { kind: 'unknown' }
    const at: Point = [(e.start[0] + e.end[0]) / 2, (e.start[1] + e.end[1]) / 2]
    return { kind: sym, at, entity: eid }
  }

  if (kind === 'length') {
    const eid = resolved.target?.entity
    if (!eid) return { kind: 'unknown' }
    const e = sketch[eid] as LineSegment | Arc
    if (!e || !('start' in e) || !('end' in e)) return { kind: 'unknown' }
    const dx = e.end[0] - e.start[0]
    const dy = e.end[1] - e.start[1]
    const n = Math.hypot(dx, dy)
    const normal: Point = n > 0 ? [-dy / n, dx / n] : [0, 1]
    return {
      kind: 'dim_linear',
      p1: e.start,
      p2: e.end,
      value: resolved.value || 0,
      normal,
      entity: eid,
      entities: [eid],
      points: [],
      ...(resolved.pos && { pos: resolved.pos }),
    }
  }

  if (kind === 'radius') {
    const eid = resolved.target?.entity
    if (!eid) return { kind: 'unknown' }
    const e = sketch[eid] as Circle | Arc
    // A projected target can resolve to another kind while the row stays in the
    // document (the solve drops and names it): only a centre and a radius can
    // anchor the glyph, so any other kind is the unknown tile, not a crash.
    if (!e || !('center' in e) || !('radius' in e)) return { kind: 'unknown' }
    const center = e.center
    const edge = 'start' in e ? e.start : [e.center[0] + e.radius, e.center[1]] as Point
    return {
      kind: 'dim_radius',
      p1: center,
      p2: edge,
      value: resolved.value || 0,
      entity: eid,
      entities: [eid],
      points: [],
      ...(resolved.pos && { pos: resolved.pos }),
    }
  }

  if (kind === 'diameter') {
    const eid = resolved.target?.entity
    if (!eid) return { kind: 'unknown' }
    const e = sketch[eid] as Circle | Arc
    // Same kind-change tolerance as `radius`: an ellipse or a line has no single
    // radius to draw the diameter across.
    if (!e || !('center' in e) || !('radius' in e)) return { kind: 'unknown' }
    const cx = e.center[0], cy = e.center[1], r = e.radius
    // A diameter placed beside the circle's box is drawn as a linear dimension
    // between the two extremes on that axis, with extension lines from the
    // circle; the label then drags like any linear one, outside included. The
    // anchor stays the centre, so `pos` means the same in both styles.
    if (resolved.linear_axis === 'x' || resolved.linear_axis === 'y') {
      const isX = resolved.linear_axis === 'x'
      return {
        kind: 'dim_linear',
        dimKind: 'diameter',
        p1: isX ? [cx - r, cy] : [cx, cy - r],
        p2: isX ? [cx + r, cy] : [cx, cy + r],
        normal: isX ? [0, 1] : [1, 0],
        value: resolved.value || 0,
        entity: eid,
        entities: [eid],
        points: [],
        ...(resolved.pos && { pos: resolved.pos }),
      }
    }
    return {
      kind: 'dim_diameter',
      p1: [cx - r, cy] as [number, number],
      p2: [cx + r, cy] as [number, number],
      value: resolved.value || 0,
      entity: eid,
      entities: [eid],
      points: [],
      ...(resolved.pos && { pos: resolved.pos }),
    }
  }

  if (kind === 'coincident') {
    // Anchor at whichever operand resolves to a sketch point. A coincident pinning
    // a local point to the document origin (or any builtin/cross-sketch ref) leaves
    // one slot unresolvable in this sketch; the other operand still gives a valid
    // glyph position, so it renders as a coincident rather than the generic unknown
    // tile. See bugreports/strange_residual_constraint_20260622_200230.md.
    const entities = entityIds(resolved.a, resolved.b, resolved.target)
    for (const ref of [resolved.a, resolved.b, resolved.target]) {
      if (!ref) continue
      const pt = geomPoint(sketch, ref)
      if (pt) return { kind: 'symbol_coincident', at: pt, entity: ref.entity, entities }
    }
    return { kind: 'unknown' }
  }

  if (kind === 'normal') {
    const eid = resolved.a?.entity
    const eid2 = resolved.b?.entity
    if (!eid) return { kind: 'unknown' }
    const ea = sketch[eid] as Arc | LineSegment
    const eb = eid2 ? sketch[eid2] as Arc | LineSegment : undefined
    const entities = entityIds(resolved.a, resolved.b)
    // geomPoint resolves the anchor for both arcs and circles: it returns an
    // arc's start/end (honoring the resolved center key) and a circle's center.
    // The old Arc cast read `.start` off a circle, which is undefined and dropped
    // the glyph into the AABB-corner fallback.
    if (eb && resolved.b && 'center' in eb) {
      const pt = geomPoint(sketch, resolved.b)
      if (pt) return { kind: 'symbol_normal', at: pt, entity: eid2!, entities }
    }
    if (ea && resolved.a && 'center' in ea) {
      const pt = geomPoint(sketch, resolved.a)
      if (pt) return { kind: 'symbol_normal', at: pt, entity: eid, entities }
    }
    if (!ea || !('end' in ea)) return { kind: 'unknown' }
    return { kind: 'symbol_normal', at: (ea as LineSegment).end, entity: eid, entities }
  }

  if (kind === 'parallel') {
    const eid = resolved.a?.entity
    if (!eid) return { kind: 'unknown' }
    const ea = sketch[eid] as LineSegment | Arc
    if (!ea || !('start' in ea) || !('end' in ea)) return { kind: 'unknown' }
    const at: Point = [(ea.start[0] + ea.end[0]) / 2, (ea.start[1] + ea.end[1]) / 2]
    return { kind: 'symbol_parallel', at, entity: eid, entities: entityIds(resolved.a, resolved.b) }
  }

  if (kind === 'angle') {
    const eid = resolved.a?.entity
    const eid2 = resolved.b?.entity
    if (!eid || !eid2) return { kind: 'unknown' }
    const ea = sketch[eid] as LineSegment | Arc
    const eb = sketch[eid2] as LineSegment | Arc
    if (!ea || !eb || !('start' in ea) || !('end' in ea) || !('start' in eb) || !('end' in eb)) return { kind: 'unknown' }
    // Parallel lines have no meaningful angle vertex (intersection at infinity).
    // Render as a perpendicular linear distance so the dim is visually correct,
    // matching the Dimension-tool preview's resolution for the parallel case.
    const dax = ea.end[0] - ea.start[0]
    const day = ea.end[1] - ea.start[1]
    const na = Math.hypot(dax, day)
    if (segmentsAreParallel(ea.start, ea.end, eb.start, eb.end)) {
      const normal: Point = [dax / na, day / na]
      const perpDir: [number, number] = [-day / na, dax / na]
      const pb: Point = eb.start
      const t = (pb[0] - ea.start[0]) * perpDir[0] + (pb[1] - ea.start[1]) * perpDir[1]
      const foot: Point = [pb[0] - t * perpDir[0], pb[1] - t * perpDir[1]]
      return {
        kind: 'dim_linear',
        p1: foot,
        p2: pb,
        // Use the geometric perpendicular distance rather than the constraint's
        // angle value -- the angle is 0/180 by parallelism and would render as
        // a misleading "0" between visibly separated lines.
        value: Math.abs(t),
        normal,
        entity: eid,
        ...operandMembers(resolved.a, resolved.b),
        ...(resolved.pos && { pos: resolved.pos }),
      }
    }
    return {
      kind: 'dim_angle',
      p1: ea.start,
      p2: ea.end,
      p3: eb.start,
      p4: eb.end,
      value: resolved.value || 0,
      entity: eid,
      ...operandMembers(resolved.a, resolved.b),
      ...(resolved.pos && { pos: resolved.pos }),
      ...(constraint.supplement === true && { supplement: true as const }),
    }
  }

  if (kind === 'equal_length') {
    const eid = resolved.a?.entity
    const eid2 = resolved.b?.entity
    if (!eid || !eid2 || !resolved.a) return { kind: 'unknown' }
    const ea = sketch[eid] as LineSegment | Arc | Circle
    if (!ea) return { kind: 'unknown' }
    // Lines anchor the glyph at the segment midpoint; circles/arcs (equal-radius)
    // anchor at their representative point (center) via geomPoint.
    const at: Point | null = 'start' in ea && 'end' in ea
      ? [(ea.start[0] + ea.end[0]) / 2, (ea.start[1] + ea.end[1]) / 2]
      : geomPoint(sketch, resolved.a)
    if (!at) return { kind: 'unknown' }
    return {
      kind: 'symbol_equal',
      at,
      entity: eid,
      entities: entityIds(resolved.a, resolved.b),
    }
  }

  if (kind === 'point_distance') {
    if (!resolved.a || !resolved.b) return { kind: 'unknown' }
    // The origin is not a map member, so the pick entity is the sketch operand.
    const eid = entityIds(resolved.a, resolved.b)[0]
    if (!eid) return { kind: 'unknown' }
    const rims = pairRimGap(sketch, resolved.a, resolved.b, ctx)
    const pa = rims?.p1 ?? operandPoint(sketch, resolved.a, ctx)
    const pb = rims?.p2 ?? operandPoint(sketch, resolved.b, ctx)
    if (!pa || !pb) return { kind: 'unknown' }
    const dx = pb[0] - pa[0]
    const dy = pb[1] - pa[1]
    const n = Math.hypot(dx, dy)
    const normal: Point = rims ? [-rims.along[1], rims.along[0]] : n > 0 ? [-dy / n, dx / n] : [0, 1]
    return {
      kind: 'dim_linear',
      dimKind: 'point_distance',
      p1: pa,
      p2: pb,
      value: resolved.value || 0,
      normal,
      entity: eid,
      ...operandMembers(resolved.a, resolved.b),
      ...(resolved.pos && { pos: resolved.pos }),
    }
  }

  if (kind === 'point_distance_x' || kind === 'point_distance_y') {
    return pointDistanceAxisRender(kind, resolved, sketch, ctx)
  }

  if (kind === 'line_distance') {
    // The measured line is the operand that names a whole line, `a` first: a
    // stored point-first row draws like the line-first form. A ref to a point of
    // a line is the point side, so a row without a whole line has nothing to
    // measure from; the solve drops it and it keeps only its glyph.
    const wholeLine = (ref: ResolvedRef): LineSegment | null => {
      const entity = ref && !ref.point ? sketch[ref.entity] : undefined
      return entity && getEntityKind(entity) === 'line' ? entity as LineSegment : null
    }
    const aIsLine = wholeLine(resolved.a) !== null
    const lineRef = aIsLine ? resolved.a : resolved.b
    const otherRef = aIsLine ? resolved.b : resolved.a
    const ea = wholeLine(lineRef)
    if (!ea || !lineRef || !otherRef) return { kind: 'unknown' }
    const eid = lineRef.entity
    const rim = wholeRim(sketch, otherRef)
    const pb = rim ? lineRimGap(ea.start, ea.end, rim).p2 : operandPoint(sketch, otherRef, ctx)
    if (!pb) return { kind: 'unknown' }
    const dx = ea.end[0] - ea.start[0]
    const dy = ea.end[1] - ea.start[1]
    const n = Math.hypot(dx, dy)
    // normal must be along the line direction (perpendicular to the measurement) so that
    // dragging the label slides the dimension line sideways, not along the measurement axis.
    const normal: Point = n > 0 ? [dx / n, dy / n] : [0, 1]
    const perpDir: [number, number] = n > 0 ? [-dy / n, dx / n] : [1, 0]
    const t = (pb[0] - ea.start[0]) * perpDir[0] + (pb[1] - ea.start[1]) * perpDir[1]
    const foot: Point = [pb[0] - t * perpDir[0], pb[1] - t * perpDir[1]]
    // Extension-line evaluation segments so LinearDimension can decide
    // whether to draw each extension line and where it touches the entity. Only
    // a whole line has one on the far side: a point of a line is measured at
    // that point, so its extension line starts there.
    const ext1Line: [number, number, number, number] = [ea.start[0], ea.start[1], ea.end[0], ea.end[1]]
    const eb = wholeLine(otherRef)
    const ext2Line: [number, number, number, number] | undefined = eb
      ? [eb.start[0], eb.start[1], eb.end[0], eb.end[1]]
      : undefined
    return {
      kind: 'dim_linear',
      dimKind: 'line_distance',
      p1: foot,
      p2: pb,
      value: resolved.value || 0,
      normal,
      entity: eid,
      ...operandMembers(lineRef, otherRef),
      ext1_line: ext1Line,
      ...(ext2Line && { ext2_line: ext2Line }),
      ...(resolved.pos && { pos: resolved.pos }),
    }
  }

  if (kind === 'radius_difference') {
    const eid = resolved.a?.entity
    const eid2 = resolved.b?.entity
    if (!eid || !eid2) return { kind: 'unknown' }
    const ea = sketch[eid] as Circle | Arc
    const eb = sketch[eid2] as Circle | Arc
    if (!ea || !eb || !('radius' in ea) || !('radius' in eb) || !('center' in ea)) return { kind: 'unknown' }
    // Draw the radial gap along a fixed direction (+x) so p1/p2 sit on the inner
    // and outer circle; the dim length then equals |rA - rB|. The label is moved
    // by `pos`; `normal` is perpendicular to the measurement so dragging slides
    // the dimension line sideways (matching the other linear dims).
    const [cx, cy] = ea.center
    const rInner = Math.min(ea.radius, eb.radius)
    const rOuter = Math.max(ea.radius, eb.radius)
    return {
      kind: 'dim_linear',
      dimKind: 'radius_difference',
      p1: [cx + rInner, cy],
      p2: [cx + rOuter, cy],
      value: resolved.value ?? Math.abs(ea.radius - eb.radius),
      normal: [0, 1],
      entity: eid,
      ...operandMembers(resolved.a, resolved.b),
      ...(resolved.pos && { pos: resolved.pos }),
    }
  }

  if (kind === 'midpoint') {
    const line = resolved.line
    // The two-point form (`point` midway between `point_a` and `point_b`, what
    // the center rectangle authors on its diagonal) has no line to anchor on.
    // Without this branch it fell through to the generic `symbol_unknown`
    // glyph, which read as a stray constraint nobody asked for.
    if (!line && resolved.point_a && resolved.point_b && resolved.point) {
      const pa = operandPoint(sketch, resolved.point_a, ctx)
      const pb = operandPoint(sketch, resolved.point_b, ctx)
      if (!pa || !pb) return { kind: 'unknown' }
      const entities = [...new Set(entityIds(resolved.point, resolved.point_a, resolved.point_b))]
      return {
        kind: 'symbol_midpoint',
        at: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2],
        entity: entities[0],
        entities,
      }
    }
    if (!line) return { kind: 'unknown' }
    const eid = line.entity
    if (!eid) return { kind: 'unknown' }
    const e = sketch[eid] as LineSegment | Arc
    if (!e || !('start' in e) || !('end' in e)) return { kind: 'unknown' }
    const at: Point = [(e.start[0] + e.end[0]) / 2, (e.start[1] + e.end[1]) / 2]
    return {
      kind: 'symbol_midpoint',
      at,
      entity: eid,
      entities: [eid, resolved.point?.entity].filter(Boolean) as string[],
    }
  }

  if (kind === 'concentric') {
    const eid = resolved.a?.entity
    if (!eid) return { kind: 'unknown' }
    const e = sketch[eid] as Circle | Arc | PointEntity
    if (!e) return { kind: 'unknown' }
    const center = 'center' in e ? e.center : [e.x, e.y] as Point
    return { kind: 'symbol_concentric', at: center, entity: eid, entities: entityIds(resolved.a, resolved.b) }
  }

  if (kind === 'fixed') {
    const eid = resolved.target?.entity
    if (!eid || !resolved.target) return { kind: 'unknown' }
    const at = geomPoint(sketch, resolved.target)
    if (!at) return { kind: 'unknown' }
    return {
      kind: 'symbol_fixed',
      at,
      entity: eid,
      ...(resolved.target?.point != null && { point: resolved.target.point }),
    }
  }

  if (kind === 'projection') {
    const eid = resolved.target?.entity
    if (!eid) return { kind: 'unknown' }
    const e = sketch[eid] as Entity | undefined
    if (!e) return { kind: 'unknown' }
    let at: Point
    if ('center' in e) at = (e as { center: [number, number] }).center
    else if ('start' in e && 'end' in e) {
      const le = e as LineSegment
      at = [(le.start[0] + le.end[0]) / 2, (le.start[1] + le.end[1]) / 2]
    } else if ('p1' in e) at = (e as Spline).p1
    else at = [(e as PointEntity).x, (e as PointEntity).y]
    return { kind: 'symbol_projection', at, entity: eid }
  }

  if (kind === 'tangent') {
    // supports both line/arc keys and a/b keys
    const bEid = resolved.b?.entity
    const bGeom = bEid ? sketch[bEid] : undefined
    const arc = resolved.arc ?? (bGeom && 'center' in bGeom ? resolved.b : resolved.a)
    if (!arc) return { kind: 'unknown' }
    const arcEid = arc.entity
    if (!arcEid) return { kind: 'unknown' }
    const arcGeom = sketch[arcEid] as Arc | Circle
    if (!arcGeom) return { kind: 'unknown' }
    const lineEid = resolved.line?.entity ?? (arcEid === resolved.a?.entity ? resolved.b?.entity : resolved.a?.entity)
    let pt: [number, number]
    if ('start' in arcGeom) {
      // arc: use the pinned endpoint
      pt = arc.point !== 'end' ? arcGeom.start : arcGeom.end
    } else if ('center' in arcGeom && lineEid) {
      // circle + line: tangent point is foot of perpendicular from center to line
      const lineGeom = sketch[lineEid] as LineSegment | undefined
      if (lineGeom && 'start' in lineGeom && 'end' in lineGeom) {
        const [cx, cy] = arcGeom.center
        const [x0, y0] = lineGeom.start
        const [x1, y1] = lineGeom.end
        const dx = x1 - x0
        const dy = y1 - y0
        const len2 = dx * dx + dy * dy
        if (len2 > 1e-12) {
          const t = Math.max(0, Math.min(1, ((cx - x0) * dx + (cy - y0) * dy) / len2))
          pt = [x0 + t * dx, y0 + t * dy]
        } else {
          pt = [x0, y0]
        }
      } else {
        pt = arcGeom.center
      }
    } else {
      pt = arcGeom.center
    }
    // The line side can name the origin in an old two-slot spelling; it is not
    // an entity, so keep it out of the selectable set.
    const lineRef: ResolvedRef = lineEid ? { entity: lineEid } : undefined
    return { kind: 'symbol_tangent', at: pt, entity: arcEid, entities: entityIds(lineRef, arc) }
  }

  if (kind === 'colinear') {
    // A colinear through the origin is invalid, but an old document can still
    // carry one. Anchor on the first operand that resolves so the tile shows at
    // the real entity instead of degrading to the generic fallback glyph.
    const candidates = [resolved.a, resolved.target]
      .filter((r): r is { entity: string; point?: string } => !!r)
    const anchor = candidates.find(r => geomPoint(sketch, r) !== null)
    if (!anchor) return { kind: 'unknown' }
    return {
      kind: 'symbol_colinear',
      at: geomPoint(sketch, anchor)!,
      entity: anchor.entity,
      entities: entityIds(resolved.a, resolved.b, resolved.target),
    }
  }

  if (kind === 'ngon') {
    // Sugar regularity constraint over N member lines: anchor the tile at the
    // polygon centroid (mean of the member vertices) so the user sees it exists
    // even though it is expanded away before the solver runs.
    const refs = constraint.refs ?? []
    const pts: Point[] = []
    const entities: string[] = []
    for (const q of refs) {
      const r = resolveQueryRef(q, knownIds)
      if (!r) continue
      entities.push(r.entity)
      const p = geomPoint(sketch, r)
      if (p) pts.push(p)
    }
    if (pts.length === 0) return { kind: 'unknown' }
    const at: Point = [
      pts.reduce((s, p) => s + p[0], 0) / pts.length,
      pts.reduce((s, p) => s + p[1], 0) / pts.length,
    ]
    return { kind: 'symbol_ngon', at, entity: entities[0], entities }
  }

  return { kind: 'unknown' }
}

export function deriveConstraints(
  feature: SketchFeature,
  sketch: Sketch,
  ctx: ConstraintRenderContext = {},
): Constraints {
  if (!feature.constraints) return {}
  const result: Constraints = {}
  const { values } = resolveSketchDimensions(feature.constraints, ctx.variables)
  feature.constraints.forEach((c, i) => {
    const drawn = typeof c.value === 'string' ? { ...c, value: values[i] ?? NaN } : c
    const render = computeConstraintRender(drawn, sketch, ctx)
    if (render.kind === 'unknown') return
    result[c.id] = {
      render,
      residual: 0,
      ...(c.driven === true ? { driven: true } : {}),
    }
  })
  return result
}
