/**
 * Variable feature solver: a named value published into the parametric stack.
 *
 * A `variable` feature has no geometry. Its `label` is the variable name and its
 * `variable.expression` is a math formula that may reference earlier variables.
 * Solving evaluates the expression against the accumulated variable context (the
 * labels + values of all preceding variable features) and returns the numeric
 * `value` so downstream features can reference it by name in their own
 * expression fields.
 *
 * Pure: no OCC, no body store. The builder loop owns the context and threads it
 * in, so this stays trivially unit-testable.
 */

import type { ConstraintRender, PartFeature } from '@/types/cad'
import { displayedDimensionValue } from '@/utils/geometry/dimensionMeasure'
import { featureDisplayName } from '@/utils/core/displayNames'
import { evalExpr, EXPR_FIELDS_BY_KIND, isExprFieldKind, laterVariableRef } from '../evalExpr'
import { EXPR_SUBKEY_BY_KIND } from '../featureExpressions'
import { DIMENSION_KIND_NAMES, resolveSketchDimensions } from '../sketchDimensions'

// mathjs constants that would shadow a builtin if used as a variable name.
const RESERVED = new Set(['pi', 'e', 'i', 'Infinity', 'NaN', 'true', 'false', 'null'])

// The one identifier shape both name checks read: a letter, `_` or `$` start,
// then the same set plus digits.
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/** Replace invalid identifier chars with `_`, prefix leading digits, fallback to `var`.
 *  Shared by `add_variable` (which rewrites a name silently) and the rename
 *  hint (which suggests the same name it would create). */
export function sanitizeIdentifier(s: string): string {
  const cleaned = s.replace(/[^A-Za-z0-9_$]/g, '_')
  // All-underscore (or empty) carries no meaningful name: fall back to `var`.
  if (!/[A-Za-z0-9$]/.test(cleaned)) return 'var'
  if (/^[0-9]/.test(cleaned)) return 'var_' + cleaned
  return cleaned
}

/** True if `name` is a valid JS identifier and not a mathjs reserved constant.
 *  Variable labels become keys in the mathjs evaluate() scope, so they must obey
 *  identifier rules (letter/`_`/`$` start, alphanumeric/`_`/`$` rest). */
export function isValidVariableName(name: string): boolean {
  if (!name) return false
  if (!IDENTIFIER.test(name)) return false
  return !RESERVED.has(name)
}

/** Folds plain spaces into underscores as a variable name is typed. Only the
 *  rename dialog uses this: a script states the name it wants, and the applier
 *  and MCP still refuse a space by name. Other whitespace and punctuation are
 *  left for `variableRenameProblem` to report. */
export function variableNameInput(input: string): string {
  return input.replace(/ /g, '_')
}

/** Which document element a name is being given to. */
export type NameOwner =
  | { kind: 'expression'; featureId: string }
  | { kind: 'dimension'; featureId: string; constraintId: string }

type LooseFeature = { [key: string]: unknown }

function looseFeature(feature: unknown): LooseFeature | null {
  return typeof feature === 'object' && feature !== null ? feature as LooseFeature : null
}

function constraintRowsOf(feature: unknown): LooseFeature[] {
  const bag = looseFeature(feature)
  const rows = bag?.constraints
  if (!Array.isArray(rows)) return []
  return rows.map(looseFeature).filter((row): row is LooseFeature => row !== null)
}

function isIdentifierStartChar(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch)
}

function isIdentifierPartChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch)
}

/** Whether a math expression reads `name` as a variable: whole identifier
 *  tokens outside quoted strings, excluding a function callee and its name. */
function expressionReferencesName(expr: string, name: string): boolean {
  let i = 0
  while (i < expr.length) {
    const ch = expr[i]
    if (ch === '"' || ch === "'") {
      const open = ch
      i++
      while (i < expr.length) {
        if (expr[i] === '\\') {
          i += 2
          continue
        }
        if (expr[i] === open) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (isIdentifierStartChar(ch)) {
      const start = i
      i++
      while (i < expr.length && isIdentifierPartChar(expr[i])) i++
      if (expr.slice(start, i) === name) {
        let after = i
        while (after < expr.length && /\s/.test(expr[after])) after++
        if (expr[after] !== '(') return true
      }
      continue
    }
    i++
  }
  return false
}

function expressionValueReferences(value: unknown, name: string): boolean {
  if (typeof value === 'string') return expressionReferencesName(value, name)
  if (Array.isArray(value)) return value.some(item => expressionValueReferences(item, name))
  return false
}

function fieldValue(bag: LooseFeature, path: string): unknown {
  let value: unknown = bag
  for (const part of path.split('.')) {
    const record = looseFeature(value)
    if (record === null) return undefined
    value = record[part]
  }
  return value
}

function featureReferencesName(
  feature: PartFeature,
  name: string,
  skip: { featureId: string; constraintId: string } | null,
): boolean {
  if (feature.kind === 'sketch') {
    for (const row of constraintRowsOf(feature)) {
      if (skip !== null && feature.id === skip.featureId && row.id === skip.constraintId) continue
      if (expressionValueReferences(row.value, name)) return true
    }
    return false
  }
  if (feature.kind === 'variable') {
    const variable = looseFeature(looseFeature(feature)?.variable)
    return expressionValueReferences(variable?.expression, name)
  }
  if (!isExprFieldKind(feature.kind)) return false
  const fields = EXPR_FIELDS_BY_KIND[feature.kind]
  const subkey = EXPR_SUBKEY_BY_KIND[feature.kind]
  const bag = looseFeature(feature)
  if (bag === null) return false
  if (subkey === '' && fields.some(field => expressionValueReferences(fieldValue(bag, field), name))) return true
  if (subkey !== '') {
    const sub = looseFeature(bag[subkey])
    if (sub !== null && fields.some(field => expressionValueReferences(fieldValue(sub, field), name))) return true
  }
  return fields.some(field => expressionValueReferences(fieldValue(bag, field), name))
}

/** The dimension names `before` has and `after` lost that an expression in
 *  `after` still reads: what a removal would break. */
export function lostNamesStillRead(
  before: { features?: readonly PartFeature[] },
  after: { features?: readonly PartFeature[] },
): string[] {
  const names = (doc: { features?: readonly PartFeature[] }): Set<string> => new Set(
    (doc.features ?? []).flatMap(feature => feature.kind === 'sketch'
      ? (feature.constraints ?? []).flatMap(row => row.name?.trim() ? [row.name.trim()] : [])
      : []),
  )
  const kept = names(after)
  return [...names(before)].filter(name =>
    !kept.has(name) && (after.features ?? []).some(feature => featureReferencesName(feature, name, null)))
}

/** Why `name` cannot be given to `owner`, or null when it can. Expressions and
 *  named dimensions share one namespace: each side collides with the other,
 *  and clearing a dimension name still referenced by an expression is refused
 *  with the referencing feature named. */
export function nameProblem(
  doc: { features?: readonly PartFeature[] } | null | undefined,
  owner: NameOwner,
  name: string,
): string | null {
  const features = doc?.features ?? []
  const trimmed = name.trim()
  if (!trimmed) {
    if (owner.kind === 'expression') return 'An expression needs a name.'
    const target = features.find(feature => feature.id === owner.featureId)
    if (target?.kind !== 'sketch') return null
    const row = target.constraints?.find(constraint => constraint.id === owner.constraintId)
    const old = row?.name?.trim() ?? ''
    if (!old) return null
    const referencing = features.find(feature =>
      featureReferencesName(feature, old, { featureId: owner.featureId, constraintId: owner.constraintId }))
    if (!referencing) return null
    return `The name "${old}" is used by ${featureDisplayName(referencing, features)}; remove that reference before clearing it.`
  }
  if (!IDENTIFIER.test(trimmed)) {
    if (/^[0-9]/.test(trimmed)) {
      return `"${trimmed}" is not a valid name: it must start with a letter or _.`
    }
    return invalidVariableNameProblem(trimmed)
  }
  if (RESERVED.has(trimmed)) {
    return owner.kind === 'dimension'
      ? `"${trimmed}" is a built-in constant and cannot name a dimension.`
      : `"${trimmed}" is a built-in constant and cannot name an expression.`
  }
  const expressionCollision = features.some(feature =>
    feature.kind === 'variable'
    && feature.label === trimmed
    && !(owner.kind === 'expression' && feature.id === owner.featureId))
  if (expressionCollision) return `An expression named "${trimmed}" already exists.`
  const dimensionCollision = features.some(feature => {
    if (feature.kind !== 'sketch') return false
    return (feature.constraints ?? []).some(row =>
      row.name === trimmed
      && !(owner.kind === 'dimension'
        && feature.id === owner.featureId
        && row.id === owner.constraintId))
  })
  if (dimensionCollision) return `A dimension named "${trimmed}" already exists.`
  return null
}

/** Why `name` cannot be variable `featureId`'s new label, or null when it can.
 *  The rename applier, the rename dialog and the MCP reply all read this one
 *  sentence, so the user sees the same words wherever the rename is refused. */
export function variableRenameProblem(
  features: readonly PartFeature[],
  featureId: string,
  name: string,
): string | null {
  return nameProblem({ features }, { kind: 'expression', featureId }, name)
}

function invalidVariableNameProblem(name: string): string {
  return `"${name}" is not a valid name: use letters, digits and _ only `
    + `(a - reads as minus in an expression). Try "${sanitizeIdentifier(name)}".`
}

/** Evaluate a variable feature's expression against the preceding-variable
 *  context. Returns `{ status: 'ok', value, expression }` on success, or
 *  `{ status: 'exception', exception }` for an invalid name, a duplicate name,
 *  a missing/empty expression, or an unevaluable formula. */
export interface VariableSolveInput {
  id?: string
  label?: string
  kind?: unknown
  variable?: { expression?: unknown }
}

export function solveVariable(
  feature: VariableSolveInput,
  context: Record<string, number> = {},
  laterVariables: Record<string, number> = {},
): Record<string, unknown> {
  const varName = String(feature.label ?? feature.id ?? '')

  // Defense in depth: the mutation layer refuses an invalid or colliding rename
  // with a message, but a hand-edited or imported doc can still carry one.
  if (!isValidVariableName(varName)) {
    return { status: 'exception', exception: `Invalid expression name: "${varName}". Must be a valid identifier.` }
  }
  if (varName in context) {
    return { status: 'exception', exception: `Duplicate expression name: "${varName}". Expression names must be unique.` }
  }

  const variable = feature.variable
  const expression = variable?.expression
  // A plain number is a legal expression (stored numerically); coerce for eval.
  const exprStr = typeof expression === 'number' ? String(expression) : expression
  if (typeof exprStr !== 'string' || exprStr.trim() === '') {
    return { status: 'exception', exception: 'Expression is empty' }
  }

  const value = evalExpr(exprStr, context)
  if (isNaN(value)) {
    const later = laterVariableRef(exprStr, laterVariables)
    if (later !== null) {
      return {
        status: 'exception',
        exception:
          `expression: name '${later.name}' is defined after this feature (at index ${later.index}); ` +
          'move it up with reorder_features',
      }
    }
    return { status: 'exception', exception: `Cannot evaluate "${exprStr}"` }
  }
  return { status: 'ok', value, expression: exprStr }
}

/** What a solve result needs to publish a sketch's named dimensions, and to say
 *  which of its projections never had geometry. */
export interface SketchSolveResultLike {
  status?: unknown
  constraints?: unknown
  dropped_constraints?: unknown
  projection_empty?: unknown
}

/** Solve results keyed by feature id, as the editor store publishes them. */
export type SolveResultsByFeature = Readonly<Record<string, SketchSolveResultLike | undefined>>

/** What `namedDimensionValuesOf` reads from a feature row. */
export interface NamedDimensionFeature {
  kind?: unknown
  id?: unknown
  constraints?: unknown
}

/** The named, satisfied dimension values one solved sketch publishes to the
 *  variable scope: a driving row publishes the value it states against `scope`
 *  (the names above the sketch), the same number its own sketch reads, and a
 *  driven row the measurement from solved geometry. A dropped, culprit or
 *  unsatisfied row publishes nothing, and neither does one whose name `scope`
 *  already holds: the outer name wins with a solve result as without one. */
export function namedDimensionValuesOf(
  feature: NamedDimensionFeature,
  result: SketchSolveResultLike | undefined,
  scope: Record<string, number> = {},
): Record<string, number> {
  if (feature.kind !== 'sketch' || result === undefined) return {}
  const solved = looseFeature(result.constraints)
  if (solved === null) return {}
  const dropped = new Set<string>()
  if (Array.isArray(result.dropped_constraints)) {
    for (const entry of result.dropped_constraints) {
      const row = looseFeature(entry)
      if (typeof row?.id === 'string') dropped.add(row.id)
    }
  }
  const rows = constraintRowsOf(feature)
  const { own } = resolveSketchDimensions(rows, scope)
  const out: Record<string, number> = {}
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (name === '' || Object.hasOwn(scope, name)) continue
    const kind = typeof row.kind === 'string' ? row.kind : ''
    if (!DIMENSION_KIND_NAMES.has(kind)) continue
    const id = typeof row.id === 'string' ? row.id : ''
    if (id === '' || dropped.has(id)) continue
    const entry = looseFeature(solved[id])
    if (entry === null || entry.culprit === true) continue
    const residual = entry.residual
    if (typeof residual === 'number' && (!Number.isFinite(residual) || residual !== 0)) continue
    const render = entry.render
    if (looseFeature(render) === null || typeof looseFeature(render)?.kind !== 'string') continue
    // The drawn number stands in only where no stated one exists: two parallel
    // lines draw an angle as a distance, which is not the angle the row states.
    const value = row.driven !== true && Object.hasOwn(own, name)
      ? own[name]
      : displayedDimensionValue(render as ConstraintRender)
    if (value === null || !Number.isFinite(value)) continue
    out[name] = value
  }
  return out
}

/** What the forward-reference scan needs from a log row: the builder hands it
 *  its wider raw-record shape, the editor hands it typed features. */
export interface VariableScopeFeature {
  kind?: unknown
  label?: unknown
  id?: unknown
  constraints?: unknown
}

/** The variable values visible to the feature at `index` in the log (or to a
 *  feature being inserted there): every unsuppressed variable before it,
 *  evaluated in order, plus each named dimension of a preceding sketch (its
 *  driving rows alone while no solve result is supplied).
 *  Pure, no OCC. The editor reads the same scope the builder loop gives the
 *  solve, and both use `solveVariable`, so the two cannot disagree on a failed
 *  or duplicate name. */
export function variableScopeAt(
  features: readonly PartFeature[],
  index: number,
  solveResults?: SolveResultsByFeature,
): Record<string, number> {
  const scope: Record<string, number> = {}
  const end = Math.max(0, Math.min(index, features.length))
  for (let i = 0; i < end; i++) {
    const feature = features[i]
    if (feature.suppressed) continue
    if (feature.kind === 'variable') {
      // The fold is the builder's: solveVariable adds nothing on failure, so a
      // failed variable leaves no name behind for a later one to read.
      const result = solveVariable(feature, scope)
      if (result.status === 'ok' && typeof result.value === 'number') {
        scope[String(feature.label ?? feature.id ?? '')] = result.value
      }
      continue
    }
    if (feature.kind === 'sketch') {
      const result = solveResults?.[feature.id]
      Object.assign(
        scope,
        result !== undefined
          ? namedDimensionValuesOf(feature, result, scope)
          : resolveSketchDimensions(constraintRowsOf(feature), scope).own,
      )
    }
  }
  return scope
}

/** Variables and named dimensions defined after `index`, by name and log
 *  position. The names of a sketch AT `index` are no forward reference: its own
 *  dimensions may read them, and `resolveSketchDimensions` judges that. A name
 *  already in `context` is an earlier definition, never the forward reference an
 *  expression could complain about. Shared with the builder loop. */
export function laterVariablesAt(
  features: readonly VariableScopeFeature[],
  index: number,
  context: Record<string, number> = {},
): Record<string, number> {
  const later: Record<string, number> = {}
  for (let i = Math.max(0, index + 1); i < features.length; i++) {
    const feature = features[i]
    if (feature.kind === 'variable') {
      const name = String(feature.label ?? feature.id ?? '')
      if (name !== '' && !(name in context)) later[name] = i
      continue
    }
    if (feature.kind === 'sketch') {
      for (const row of constraintRowsOf(feature)) {
        const name = typeof row.name === 'string' ? row.name.trim() : ''
        if (name !== '' && !(name in context)) later[name] = i
      }
    }
  }
  return later
}
