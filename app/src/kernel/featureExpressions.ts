// Expression-param resolution before leaf dispatch. Split out of
// solverRegistry so a leaf that re-solves an earlier feature (the pattern
// leaf) can resolve that feature's expressions without importing the dispatch
// table that owns it.

import type { DroppedSketchConstraint, FeatureKind, PartFeature } from '@/types/cad'
import { nestedFeatureParams } from './features/shared/featureParams'
import { evalExpr, evalFeatureParams, EXPR_FIELDS_BY_KIND, isExprFieldKind, type ExprFieldKind } from './evalExpr'
import { cannotEvaluate } from '@/utils/core/valueRules'

type FeatureOf<K extends FeatureKind> = Extract<PartFeature, { kind: K }>

/**
 * Where each kind's expression-capable params live. Most kinds nest them under
 * `feature[kind]`; `plane` keeps them in `feature.definition`; `import_step`
 * reads `scale` straight off the feature. An empty string means feature-level.
 * Each value is pinned to a key of that kind's payload, so a mistyped sub-key
 * cannot survive a rename of the def field it names.
 */
type ExprSubKey<K extends ExprFieldKind> = '' | Extract<keyof FeatureOf<K>, string>

export const EXPR_SUBKEY_BY_KIND: { [K in ExprFieldKind]: ExprSubKey<K> } = {
  extrude: 'extrude',
  revolve: 'revolve',
  wrap: 'wrap',
  fillet: 'fillet',
  chamfer: 'chamfer',
  shell: 'shell',
  move_face: 'move_face',
  hole: 'hole',
  linear_pattern: 'linear_pattern',
  circular_pattern: 'circular_pattern',
  curve_pattern: 'curve_pattern',
  derive_part: 'derive_part',
  transform: 'transform',
  plane: 'definition',
  helix: 'helix',
  import_step: '',
  boolean: 'boolean',
  sheet_bend: 'sheet_bend',
  sheet_metal_start: 'sheet_metal_start',
  sheet_edge_flange: 'sheet_edge_flange',
  variable: 'variable',
}

/**
 * Resolve any expression-string params on a feature to numbers before the leaf
 * solver runs. A feature is canonicalized first: every flat param is folded into
 * the sub-dict (flat wins, the same rule the loader migration applies), so the
 * one target evaluated is the sub-dict (the feature itself for `import_step`,
 * whose `scale` is feature-level by design). Returns a shallow copy with the
 * sub-dict cloned and evaluated; the original feature (and the document) keeps
 * its raw expression strings. Plain-number fields are untouched, so legacy docs
 * cost nothing.
 *
 * On a failed evaluation the leaf solver is never reached: an `exception`
 * result is returned carrying the parse message. `context` supplies named
 * variables from the features before this one.
 */
export function resolveFeatureExpressions(
  feature: Record<string, unknown>,
  context: Record<string, number> = {},
  laterVariables: Record<string, number> = {},
): { feature: Record<string, unknown> } | { exception: string } {
  const kind = feature.kind as string | undefined
  if (!kind) return { feature }
  if (!isExprFieldKind(kind)) return { feature }
  const exprFields = EXPR_FIELDS_BY_KIND[kind]

  const { feature: canonical } = nestedFeatureParams(feature)
  const subKey = EXPR_SUBKEY_BY_KIND[kind]
  const copy: Record<string, unknown> = { ...canonical }
  const target: Record<string, unknown> = subKey === ''
    ? copy
    : (copy[subKey] = { ...(copy[subKey] as Record<string, unknown> | undefined) })

  evalFeatureParams(target, exprFields, context, laterVariables)

  const errKey = Object.keys(target).find((k) => k.endsWith('_error'))
  if (errKey) return { exception: String(target[errKey]) }

  return { feature: copy }
}

/** The constraint fields this resolver reads, before the generated part type
 *  is assumed. */
interface ConstraintValueRow {
  id?: unknown
  kind?: unknown
  value?: unknown
  supplement?: unknown
}

/** A sketch's constraint rows with every expression value resolved. */
export interface ResolvedSketchConstraintValues<T extends object> {
  /** The feature copy the solver lowers. A string that evaluates is a number,
   *  and a dimension that cannot evaluate is left out (the document keeps its
   *  row). */
  feature: T
  /** The dimensions the evaluation could not resolve, in drop-record shape, so
   *  the sketch warning and the editor tile read the evaluation message. */
  dropped: DroppedSketchConstraint[]
}

/**
 * Resolve every expression-string constraint value on a sketch feature before
 * the solver lowers it. A plain number passes through, a constant expression
 * becomes its number, and a variable expression evaluates against the same
 * scope the feature fields use. A dimension that cannot evaluate is a failing
 * dimension, not a failing sketch: it is removed from the copy and returned on
 * `dropped` with the message the editor's expression box would give.
 *
 * An angular dimension typed in the supplement quadrant carries `supplement`:
 * the stored text is the displayed value, so the solver's theta is `180 - value`.
 * The original feature always keeps its raw strings.
 */
export function resolveSketchConstraintValues<T extends object>(
  feature: T,
  variables: Record<string, number> = {},
  laterVariables: Record<string, number> = {},
): ResolvedSketchConstraintValues<T> {
  const constraints = (feature as { constraints?: unknown }).constraints
  if (!Array.isArray(constraints)) return { feature, dropped: [] }
  let changed = false
  const dropped: DroppedSketchConstraint[] = []
  const resolved: unknown[] = []
  for (const entry of constraints) {
    if (typeof entry !== 'object' || entry === null) {
      resolved.push(entry)
      continue
    }
    const row = entry as ConstraintValueRow
    const text = typeof row.value === 'string' ? row.value : null
    if (text === null) {
      resolved.push(entry)
      continue
    }
    const value = evalExpr(text, variables)
    if (isNaN(value)) {
      changed = true
      dropped.push({
        id: typeof row.id === 'string' ? row.id : '',
        kind: typeof row.kind === 'string' ? row.kind : 'constraint',
        reason: cannotEvaluate(text, variables, laterVariables),
      })
      continue
    }
    resolved.push({
      ...row,
      value: row.kind === 'angle' && row.supplement === true ? 180 - value : value,
    })
    changed = true
  }
  if (!changed) return { feature, dropped }
  return { feature: { ...feature, constraints: resolved } as T, dropped }
}
