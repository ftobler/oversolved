// The numbers behind a sketch's dimension texts. A driving dimension's value
// is known before the solve, so its name may feed any other dimension of the
// same sketch, whatever the order the rows were drawn in. Every reader of a
// dimension text (the solve, the drag, the probe, the pre-solve labels, the
// value dialog, the drive and the scope of later features) comes here, so none
// of them can disagree. Pure: no document hook, no solver.

import { evalExpr, expressionSymbols } from './evalExpr'
import { cannotEvaluate } from '@/utils/core/valueRules'

/** The constraint fields this resolver reads, before the generated part type
 *  is assumed. */
interface DimensionRow {
  id?: unknown
  kind?: unknown
  name?: unknown
  value?: unknown
  driven?: unknown
}

/** The kinds whose name publishes a value. */
export const DIMENSION_KIND_NAMES: ReadonlySet<string> = new Set([
  'length',
  'radius',
  'diameter',
  'point_distance',
  'point_distance_x',
  'point_distance_y',
  'line_distance',
  'angle',
  'radius_difference',
])

export interface SketchDimensions {
  // The number of each row, by row position. Undefined for a row that states
  // no value and for one whose text does not evaluate.
  values: ReadonlyArray<number | undefined>
  // Why a row's text does not evaluate, by row position.
  reasons: ReadonlyArray<string | undefined>
  // The names this sketch's driving dimensions publish.
  own: Record<string, number>
}

function looseRow(row: unknown): DimensionRow {
  return typeof row === 'object' && row !== null ? row : {}
}

function publishedName(row: DimensionRow): string {
  if (typeof row.kind !== 'string' || !DIMENSION_KIND_NAMES.has(row.kind)) return ''
  return typeof row.name === 'string' ? row.name.trim() : ''
}

/**
 * Evaluate every dimension text of one sketch against `outer` (the scope above
 * the sketch) and the sketch's own driving names, in dependency order.
 *
 * An angle's number is the one its label shows; `supplement` is left to the
 * lowering and the render. A name `outer` already holds wins over a row's own
 * name, which only a hand-edited document can produce.
 */
export function resolveSketchDimensions(
  constraints: readonly unknown[],
  outer: Record<string, number> = {},
  laterVariables: Record<string, number> = {},
): SketchDimensions {
  const rows = constraints.map(looseRow)
  const values = new Array<number | undefined>(rows.length).fill(undefined)
  const reasons = new Array<string | undefined>(rows.length).fill(undefined)
  const driving = new Map<string, number>()
  const driven = new Set<string>()
  rows.forEach((row, i) => {
    const name = publishedName(row)
    if (name === '' || Object.hasOwn(outer, name)) return
    if (row.driven === true) driven.add(name)
    else driving.set(name, i)
  })

  // Read from the parsed text, never from a failed evaluation: mathjs reads an
  // unresolved `mm` as a unit and `tau` as a constant.
  const reads = rows.map(row =>
    typeof row.value === 'string' && driving.size + driven.size > 0
      ? expressionSymbols(row.value).filter(name => driving.has(name) || driven.has(name))
      : [])

  // The shortest chain of names from row `start` back to itself, or null.
  const loopThrough = (start: number): string[] | null => {
    const name = publishedName(rows[start])
    if (driving.get(name) !== start) return null
    const chains = [[name]]
    const seen = new Set<string>()
    for (const chain of chains) {
      const at = driving.get(chain[chain.length - 1])
      if (at === undefined) continue
      for (const next of reads[at]) {
        if (next === name) return [...chain, name]
        if (seen.has(next)) continue
        seen.add(next)
        chains.push([...chain, next])
      }
    }
    return null
  }

  const unevaluated: number[] = []
  const settled = new Set<number>()
  const settle = (i: number): void => {
    if (settled.has(i)) return
    settled.add(i)
    const text = rows[i].value
    if (typeof text === 'number') values[i] = text
    if (typeof text !== 'string') return
    const loop = loopThrough(i)
    if (loop !== null) {
      reasons[i] = `"${loop[0]}" depends on itself: ${loop.join(', ')}`
      return
    }
    const scope = { ...outer }
    for (const name of reads[i]) {
      const at = driving.get(name)
      if (at === undefined) {
        reasons[i] = `"${name}" is a driven dimension; its value is only known after this sketch is solved`
        return
      }
      settle(at)
      const value = values[at]
      if (value === undefined) {
        reasons[i] = `"${name}" has no value; correct that dimension first`
        return
      }
      scope[name] = value
    }
    const value = evalExpr(text, scope)
    if (isNaN(value)) unevaluated.push(i)
    else values[i] = value
  }
  rows.forEach((_, i) => settle(i))

  const own: Record<string, number> = {}
  for (const [name, i] of driving) {
    const value = values[i]
    if (value !== undefined && Number.isFinite(value)) own[name] = value
  }
  // Worded last, so the sentence can list every name the sketch does offer.
  for (const i of unevaluated) {
    reasons[i] = cannotEvaluate(String(rows[i].value), outer, laterVariables, own)
  }
  return { values, reasons, own }
}

/**
 * Judge one row's new value before it is written: the resolver over the sketch
 * as it would read with that value in place, so a loop the edit would close is
 * refused in the same words the solve would use. A draft whose `id` is in the
 * sketch replaces that row's value; any other draft is a row being added.
 */
export function draftDimension(
  constraints: readonly unknown[],
  draft: { id?: string; kind?: string; name?: string; driven?: boolean; value: number | string },
  outer: Record<string, number> = {},
  laterVariables: Record<string, number> = {},
): { value: number | undefined; reason: string | null } {
  const found = draft.id === undefined
    ? -1
    : constraints.findIndex(row => looseRow(row).id === draft.id)
  const at = found < 0 ? constraints.length : found
  const rows = [...constraints]
  rows[at] = found < 0 ? draft : { ...looseRow(rows[at]), value: draft.value }
  const { values, reasons } = resolveSketchDimensions(rows, outer, laterVariables)
  return { value: values[at], reason: reasons[at] ?? null }
}
