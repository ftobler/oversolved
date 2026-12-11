// Structural validation of a raw JSON selector, run at the MCP argument
// boundary before the engine sees it. Unknown keys fail loud by name so a typo
// (`parallelish`) is rejected rather than silently matching everything, which
// is the same contract the tool schemas keep for top-level fields.

import type { CenterAxisTest, CenterPointTest, CenterTest, Predicate, RadiusTest, SelectKind, Selector, SheetRole, Vec3 } from './types'
import type { EdgeKind } from '@/types/cad'
import { SelectorError } from './errors'
import { suggestTypeName, typeVocabulary } from './geometry'

// Every predicate key the grammar admits. `and`/`or`/`not` compose; the rest
// are leaves. Kept as data so the unknown-key rejection and the schema agree.
export const PREDICATE_KEYS = [
  'and', 'or', 'not', 'parallel', 'perpendicular', 'type', 'extreme', 'within', 'center', 'on_face', 'created_by',
  'radius', 'convexity', 'seam', 'sheet',
] as const

// The sheet role tables' full closed vocabulary, faces and edges together. A
// role outside it is refused by name (an `a_skin` on an edge selector simply
// matches nothing, which is a different, honest answer).
export const SHEET_ROLES: readonly SheetRole[] = [
  'a_skin', 'b_skin', 'side', 'hole_wall', 'form',
  'outline_a', 'outline_b', 'tangent', 'thickness', 'hole_a', 'hole_b',
]

// The four classes BRepOffset_Analyse reports. A closed enum, not a free
// string: a typo must be refused by name, especially under a `not` where it
// would otherwise match everything.
const CONVEXITY_VALUES: readonly EdgeKind[] = ['convex', 'concave', 'tangent', 'other']

const SELECTOR_KEYS = ['from', 'kind', 'where']

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function asObject(v: unknown, path: string): Record<string, unknown> {
  if (!isObject(v)) throw new SelectorError(`${path} must be an object`)
  return v
}

function rejectUnknown(record: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new SelectorError(`${path} has unknown key "${key}"`)
  }
}

function vec3(v: unknown, path: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(n => typeof n === 'number' && Number.isFinite(n))) {
    throw new SelectorError(`${path} must be three finite numbers`)
  }
  // A zero axis is degenerate: the dot product with every direction is zero, so
  // a perpendicular test would match everything. Refuse it at the boundary.
  if (v[0] === 0 && v[1] === 0 && v[2] === 0) {
    throw new SelectorError(`${path} must be a non-zero axis`)
  }
  return [v[0], v[1], v[2]]
}

/** A world point, unlike `vec3`, may be the origin: a point match at zero is
 *  meaningful, so the zero-axis refusal does not apply. */
function point3(v: unknown, path: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(n => typeof n === 'number' && Number.isFinite(n))) {
    throw new SelectorError(`${path} must be three finite numbers`)
  }
  return [v[0], v[1], v[2]]
}

function centerTest(v: unknown, path: string): CenterTest {
  const record = asObject(v, path)
  // Two shapes share the `center` key: a 3D point distance (point/radius) and
  // a world-axis range on the representative point (axis/min/max/at). Branch
  // on which marker is present; a record carrying neither or both is refused.
  const hasPoint = record.point !== undefined
  const hasAxis = record.axis !== undefined
  if (hasPoint && hasAxis) {
    throw new SelectorError(`${path} must carry either point/radius or axis/min/max/at, not both`)
  }
  if (hasPoint) {
    rejectUnknown(record, ['point', 'radius'], path)
    const out: CenterPointTest = { point: point3(record.point, `${path}.point`) }
    if (record.radius !== undefined) {
      const radius = record.radius
      if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0) {
        throw new SelectorError(`${path}.radius must be a non-negative finite number`)
      }
      out.radius = radius
    }
    return out
  }
  if (hasAxis) {
    rejectUnknown(record, ['axis', 'min', 'max', 'at'], path)
    const axis = record.axis
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
      throw new SelectorError(`${path}.axis must be "x", "y" or "z"`)
    }
    const out: CenterAxisTest = { axis }
    let hasRange = false
    if (record.at !== undefined) {
      const at = record.at
      if (typeof at !== 'number' || !Number.isFinite(at)) {
        throw new SelectorError(`${path}.at must be a finite number`)
      }
      out.at = at
      hasRange = true
    }
    for (const key of ['min', 'max'] as const) {
      if (record[key] === undefined) continue
      const n = record[key]
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        throw new SelectorError(`${path}.${key} must be a finite number`)
      }
      out[key] = n
      hasRange = true
    }
    if (record.at !== undefined && (record.min !== undefined || record.max !== undefined)) {
      throw new SelectorError(`${path} must not combine "at" with "min"/"max"`)
    }
    if (!hasRange) {
      throw new SelectorError(`${path} needs at least one of min/max/at`)
    }
    if (out.min !== undefined && out.max !== undefined && out.min > out.max) {
      throw new SelectorError(`${path}.min (${out.min}) must not exceed max (${out.max})`)
    }
    return out
  }
  // Neither marker. Decide which form the author intended from the remaining
  // keys: range keys imply the axis form, radius implies the point form.
  const axisForm = record.min !== undefined || record.max !== undefined || record.at !== undefined
  if (axisForm) {
    throw new SelectorError(`${path}.axis is required`)
  }
  throw new SelectorError(`${path}.point is required`)
}

function radiusTest(v: unknown, path: string): RadiusTest {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const record = asObject(v, path)
  rejectUnknown(record, ['eq', 'min', 'max'], path)
  const out: { eq?: number; min?: number; max?: number } = {}
  for (const key of ['eq', 'min', 'max'] as const) {
    if (record[key] === undefined) continue
    const n = record[key]
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new SelectorError(`${path}.${key} must be a finite number`)
    out[key] = n
  }
  if (Object.keys(out).length === 0) throw new SelectorError(`${path} needs at least one of eq/min/max`)
  return out
}

// The three world axes an author may name as one letter instead of spelling the
// vector. Kept as sugar only: the stored selector always carries a vector.
const AXIS_SUGAR: Readonly<Record<string, Vec3>> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
}

/** An extreme axis: the sugar letter or three finite non-zero numbers. The
 *  failure repeats the whole clause, so a caller sees the shape it must fix
 *  rather than a bare "axis must be three finite numbers". */
function extremeAxis(value: unknown, path: string, clause: unknown): Vec3 {
  if (typeof value === 'string') {
    const sugar = AXIS_SUGAR[value.trim().toLowerCase()]
    if (sugar !== undefined) return sugar
  }
  if (Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n))
    && !(value[0] === 0 && value[1] === 0 && value[2] === 0)) {
    return [value[0], value[1], value[2]]
  }
  throw new SelectorError(
    `${path} {"extreme":${JSON.stringify(clause)}} needs a non-zero axis: "x" | "y" | "z" or three finite numbers`,
  )
}

function predicate(raw: unknown, path: string): Predicate {
  const record = asObject(raw, path)
  const keys = Object.keys(record).filter(k => record[k] !== undefined)
  if (keys.length !== 1) {
    // A side-by-side pair is the natural mistake; name the composition key
    // instead of leaving the author to guess how to combine two tests.
    const hint = keys.length > 1
      ? '; wrap several keys in "and", e.g. {"and":[{"type":"line"},{"parallel":[0,1,0]}]}'
      : ''
    throw new SelectorError(
      `${path} must carry exactly one predicate key (${PREDICATE_KEYS.join(', ')})${hint}`,
    )
  }
  const key = keys[0]
  if (!(PREDICATE_KEYS as readonly string[]).includes(key)) {
    throw new SelectorError(`${path} has unknown predicate "${key}"`)
  }
  const value = record[key]
  switch (key) {
    case 'and':
    case 'or': {
      if (!Array.isArray(value) || value.length === 0) throw new SelectorError(`${path}.${key} must be a non-empty array`)
      return { [key]: value.map((child, i) => predicate(child, `${path}.${key}[${i}]`)) } as Predicate
    }
    case 'not':
      return { not: predicate(value, `${path}.not`) }
    case 'parallel':
      return { parallel: vec3(value, `${path}.parallel`) }
    case 'perpendicular':
      return { perpendicular: vec3(value, `${path}.perpendicular`) }
    case 'type':
      if (typeof value !== 'string' || value.length === 0) throw new SelectorError(`${path}.type must be a non-empty string`)
      return { type: value }
    case 'extreme': {
      const spec = asObject(value, `${path}.extreme`)
      rejectUnknown(spec, ['axis', 'side'], `${path}.extreme`)
      const side = spec.side
      if (side !== 'min' && side !== 'max') throw new SelectorError(`${path}.extreme.side must be "min" or "max"`)
      const clause = { axis: spec.axis, side: spec.side }
      return { extreme: { axis: extremeAxis(spec.axis, `${path}.extreme`, clause), side } }
    }
    case 'within': {
      const spec = asObject(value, `${path}.within`)
      rejectUnknown(spec, ['axis', 'min', 'max'], `${path}.within`)
      const axis = spec.axis
      if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
        throw new SelectorError(`${path}.within.axis must be "x", "y" or "z"`)
      }
      const out: { axis: 'x' | 'y' | 'z'; min?: number; max?: number } = { axis }
      for (const key of ['min', 'max'] as const) {
        if (spec[key] === undefined) continue
        const n = spec[key]
        if (typeof n !== 'number' || !Number.isFinite(n)) {
          throw new SelectorError(`${path}.within.${key} must be a finite number`)
        }
        out[key] = n
      }
      if (out.min === undefined && out.max === undefined) {
        throw new SelectorError(`${path}.within needs at least one of min/max`)
      }
      if (out.min !== undefined && out.max !== undefined && out.min > out.max) {
        throw new SelectorError(`${path}.within.min (${out.min}) must not exceed max (${out.max})`)
      }
      return { within: out }
    }
    case 'on_face':
      return { on_face: selector(value, `${path}.on_face`) }
    case 'center':
      return { center: centerTest(value, `${path}.center`) }
    case 'created_by':
      if (typeof value !== 'string' || value.length === 0) throw new SelectorError(`${path}.created_by must be a non-empty string`)
      return { created_by: value }
    case 'radius':
      return { radius: radiusTest(value, `${path}.radius`) }
    case 'convexity':
      if (typeof value !== 'string' || !(CONVEXITY_VALUES as readonly string[]).includes(value)) {
        throw new SelectorError(
          `${path}.convexity must be "convex", "concave", "tangent" or "other"`,
        )
      }
      return { convexity: value as EdgeKind }
    case 'seam':
      // Strict boolean: a truthy string or number is refused rather than
      // coerced, the same contract the other leaves keep for their types.
      if (typeof value !== 'boolean') throw new SelectorError(`${path}.seam must be true or false`)
      return { seam: value }
    case 'sheet': {
      const spec = asObject(value, `${path}.sheet`)
      rejectUnknown(spec, ['role', 'panel', 'bend'], `${path}.sheet`)
      if (typeof spec.role !== 'string' || !(SHEET_ROLES as readonly string[]).includes(spec.role)) {
        throw new SelectorError(`${path}.sheet.role must be one of ${SHEET_ROLES.join(', ')}`)
      }
      for (const key of ['panel', 'bend'] as const) {
        if (spec[key] === undefined) continue
        if (typeof spec[key] !== 'string' || spec[key] === '') {
          throw new SelectorError(`${path}.sheet.${key} must be a non-empty query string`)
        }
      }
      return {
        sheet: {
          role: spec.role as SheetRole,
          ...(spec.panel !== undefined && { panel: spec.panel as string }),
          ...(spec.bend !== undefined && { bend: spec.bend as string }),
        },
      }
    }
    default:
      // Unreachable: the key check above gates this.
      throw new SelectorError(`${path} has unknown predicate "${key}"`)
  }
}

/** Refuse a `type` name outside the kind's vocabulary. Left to the engine, such
 *  a clause matches nothing; under a `not` it would silently match everything.
 *  The message names the vocabulary and the likely spelling. */
function validateTypeNames(p: Predicate, kind: SelectKind, path: string): void {
  if ('type' in p) {
    const valid = typeVocabulary(kind)
    if (valid.includes(p.type)) return
    const suggestion = suggestTypeName(p.type, kind)
    const noun = kind === 'edge' ? 'edge kind' : kind === 'face' ? 'face surface type' : 'vertex type'
    throw new SelectorError(
      `${path}.type "${p.type}" is not a valid ${noun}`
      + `${suggestion === null ? '' : `; did you mean "${suggestion}"?`}; valid: ${valid.join(', ')}`,
    )
  }
  if ('and' in p) {
    for (const child of p.and) validateTypeNames(child, kind, path)
    return
  }
  if ('or' in p) {
    for (const child of p.or) validateTypeNames(child, kind, path)
    return
  }
  if ('not' in p) validateTypeNames(p.not, kind, path)
}

/** Validate a selector expression, naming the offending field. */
export function selector(raw: unknown, path = 'selector'): Selector {
  const record = asObject(raw, path)
  rejectUnknown(record, SELECTOR_KEYS, path)
  const kind = record.kind
  if (kind !== 'edge' && kind !== 'face' && kind !== 'vertex') {
    throw new SelectorError(`${path}.kind must be "edge", "face" or "vertex"`)
  }
  if (record.from !== undefined && (typeof record.from !== 'string' || record.from.length === 0)) {
    throw new SelectorError(`${path}.from must be a non-empty string`)
  }
  const where = record.where === undefined ? undefined : predicate(record.where, `${path}.where`)
  if (where !== undefined) validateTypeNames(where, kind, `${path}.where`)
  return {
    ...(record.from !== undefined && { from: record.from as string }),
    kind,
    ...(where !== undefined && { where }),
  }
}
