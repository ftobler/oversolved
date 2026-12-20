/**
 * Math-expression evaluation for numeric input fields.
 *
 * Users type formulas (`2+2`, `sqrt(16)`, `width*2`) into any numeric field.
 * This module is pure and lives in the kernel so it is reachable from both the
 * UI (live preview while typing) and the solve pipeline (resolving stored
 * expression strings to numbers before leaf-solver dispatch).
 *
 * mathjs `evaluate()` is sandboxed by default: no access to `Function`, `eval`,
 * or prototype chains, so arbitrary expression strings from the document are
 * safe to evaluate.
 */

import { create, all } from 'mathjs'
import type { FunctionNode, MathNode, SymbolNode } from 'mathjs'
import type {
  BooleanFeatureDef, ChamferFeatureDef, CircularPatternDef, CurvePatternDef,
  DerivePartDef, ExtrudeFeatureDef, FilletFeatureDef, HelixFeatureDef, HoleFeatureDef,
  ImportStepFeature, LinearPatternDef, PlaneDef, RevolveFeatureDef, SheetBendFeatureDef,
  SheetEdgeFlangeFeatureDef, SheetMetalStartFeatureDef, ShellFeatureDef, VariableFeatureDef,
  WrapFeatureDef, TransformFeatureDef, MoveFaceFeatureDef,
} from '@/types/cad'

const math = create(all, {})

/** Evaluate a math expression string with an optional variable context.
 *  Returns the numeric result, or NaN on any failure (empty, parse error,
 *  non-finite, non-numeric result, unknown variable). Callers decide how to
 *  surface NaN.
 */
export function evalExpr(expr: string, context: Record<string, number> = {}): number {
  const trimmed = expr.trim()
  if (trimmed === '') return NaN

  // Fast path: a plain number string never needs mathjs.
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return parseFloat(trimmed)
  }

  try {
    const result = math.evaluate(trimmed, context)
    // Reject anything that is not a finite plain number (units, matrices,
    // complex, booleans, Infinity from div-by-zero).
    if (typeof result === 'number' && isFinite(result)) return result
    return NaN
  } catch {
    return NaN
  }
}

/** The payload each expression-capable kind keeps its params in. `import_step`
 *  has no sub-def: its `scale` sits flat on the feature, so the honest entry
 *  there is the feature itself. */
interface ExprPayloads {
  extrude: ExtrudeFeatureDef
  revolve: RevolveFeatureDef
  wrap: WrapFeatureDef
  fillet: FilletFeatureDef
  chamfer: ChamferFeatureDef
  shell: ShellFeatureDef
  move_face: MoveFaceFeatureDef
  hole: HoleFeatureDef
  linear_pattern: LinearPatternDef
  circular_pattern: CircularPatternDef
  curve_pattern: CurvePatternDef
  derive_part: DerivePartDef
  transform: TransformFeatureDef
  plane: PlaneDef
  helix: HelixFeatureDef
  import_step: ImportStepFeature
  boolean: BooleanFeatureDef
  sheet_bend: SheetBendFeatureDef
  sheet_metal_start: SheetMetalStartFeatureDef
  sheet_edge_flange: SheetEdgeFlangeFeatureDef
  variable: VariableFeatureDef
}

export type ExprFieldKind = keyof ExprPayloads

/** Nested payload paths that hold expressions; `rips.gap` is the Convert rip
 *  gap, which sits one object below the kind's sub-dict. */
type ExprNestedPaths = {
  sheet_metal_start: `rips.${keyof NonNullable<SheetMetalStartFeatureDef['rips']> & string}`
}

type ExprFieldPath<K extends ExprFieldKind> =
  | (keyof ExprPayloads[K] & string)
  | (K extends keyof ExprNestedPaths ? ExprNestedPaths[K] : never)

/** Expression-capable fields per feature kind. Only these keys are evaluated
 *  before solver dispatch; everything else passes through untouched. The values
 *  may be plain numbers (legacy docs) or expression strings. The mapped type
 *  pins each field name to a key of that kind's payload, so a renamed or
 *  mistyped def field is a build error instead of that field silently never
 *  being evaluated.
 */
export const EXPR_FIELDS_BY_KIND: { [K in ExprFieldKind]: readonly ExprFieldPath<K>[] } = {
  extrude: ['distance', 'taper', 'twist', 'up_to_offset'],
  revolve: ['angle'],
  wrap: ['height'],
  fillet: ['radius'],
  chamfer: ['distance', 'angle', 'distance2'],
  shell: ['thickness'],
  move_face: ['distance'],
  hole: ['diameter', 'depth', 'cb_diameter', 'cb_depth', 'cs_angle', 'tip_angle', 'thread_depth'],
  linear_pattern: ['count', 'pitch', 'count_2', 'pitch_2', 'direction', 'direction_2'],
  circular_pattern: ['count', 'angle'],
  curve_pattern: ['count', 'distance'],
  derive_part: ['rotation'],
  transform: ['rotation_angle', 'scale'],
  plane: ['offset', 'angle', 'rotation', 'rotation_angle'],
  helix: ['radius', 'pitch', 'turns', 'height', 'helix_angle', 'offset', 'start_angle'],
  import_step: ['scale'],
  boolean: ['clearance'],
  sheet_bend: ['angle', 'radius'],
  sheet_metal_start: ['thickness', 'k_factor', 'default_radius', 'rips.gap'],
  sheet_edge_flange: ['length', 'angle', 'radius', 'start_offset', 'end_offset'],
  variable: ['expression'],
}

/** Whether `kind` is one of the kinds in the expression table. Narrowing a raw
 *  (structurally unknown) kind with this is how the kernel indexes the table
 *  without widening its type. */
export function isExprFieldKind(kind: string): kind is ExprFieldKind {
  return Object.hasOwn(EXPR_FIELDS_BY_KIND, kind)
}

/**
 * The first symbol an expression reads that names a variable defined later in
 * the feature log, with that definition's index. mathjs parses the string, so
 * only real identifiers count: a name inside a string literal or a function
 * call's own name is never mistaken for a variable. Null when the expression
 * has no forward reference (or does not parse at all, which the evaluator
 * reports as its own failure).
 */
export function laterVariableRef(
  expr: string,
  laterVariables: Record<string, number> = {},
): { name: string; index: number } | null {
  if (Object.keys(laterVariables).length === 0) return null
  try {
    const node: MathNode = math.parse(expr)
    let found: { name: string; index: number } | null = null
    node.traverse((child, _path, parent) => {
      if (found !== null || child.type !== 'SymbolNode') return
      // `sqrt(x)` parses as a FunctionNode whose callee is a SymbolNode. That
      // symbol names a function, not a variable, so it must not win the match.
      // A bare `width` is the root SymbolNode and has no parent.
      if (parent !== null && parent.type === 'FunctionNode' && (parent as FunctionNode).fn === child) return
      const name = (child as SymbolNode).name
      if (Object.hasOwn(laterVariables, name)) found = { name, index: laterVariables[name] }
    })
    return found
  } catch {
    return null
  }
}

/** Why an expression did not evaluate to a finite number, in the terms the
 *  editor's refusal sentence needs: a syntax or result-type failure, a symbol
 *  naming a variable defined later, or the first symbol in no scope. */
export type ExprRefusal =
  | { kind: 'syntax' }
  | { kind: 'later'; name: string; index: number }
  | { kind: 'unknown'; name: string }

/**
 * Diagnose a failed expression against `context` (the variables visible here)
 * and `laterVariables` (the ones defined below, by name and index). Null when
 * the expression does evaluate, which is the caller's cue not to refuse.
 *
 * The symbol pass reuses laterVariableRef's rule: mathjs parses the text, and a
 * FunctionNode's own callee names a function, not a variable, so `sqrt(width)`
 * reports `width` only. Object and array literals evaluate to a non-number
 * before any symbol is considered, so `{var}` gets the syntax sentence rather
 * than a misleading "unknown variable var".
 */
export function exprRefusal(
  expr: string,
  context: Record<string, number> = {},
  laterVariables: Record<string, number> = {},
): ExprRefusal | null {
  const trimmed = expr.trim()
  let node: MathNode
  try {
    node = math.parse(trimmed)
  } catch {
    return { kind: 'syntax' }
  }
  if (node.type === 'ObjectNode' || node.type === 'ArrayNode') return { kind: 'syntax' }
  try {
    const result = node.evaluate(context)
    // Units, matrices, complex, booleans and Infinity are all refusals.
    return typeof result === 'number' && isFinite(result) ? null : { kind: 'syntax' }
  } catch {
    // An unknown symbol throws; the symbol pass below names it.
  }
  const unknown: string[] = []
  let laterName: string | null = null
  let laterIndex = -1
  node.traverse((child, _path, parent) => {
    if (child.type !== 'SymbolNode') return
    // A bare `width` is the root SymbolNode and has no parent.
    if (parent !== null && parent.type === 'FunctionNode' && (parent as FunctionNode).fn === child) return
    const name = (child as SymbolNode).name
    if (Object.hasOwn(context, name)) return
    if (Object.hasOwn(laterVariables, name)) {
      if (laterName === null) {
        laterName = name
        laterIndex = laterVariables[name]
      }
      return
    }
    // `pi`, `e`, `i` and the other builtins are mathjs's, not the document's.
    if (Object.hasOwn(math, name)) return
    if (!unknown.includes(name)) unknown.push(name)
  })
  // An unknown name wins over a later one: a typo left in the expression would
  // still fail after the user moved the later variable up, so naming the typo
  // first is the one fix that always helps.
  if (unknown.length > 0) return { kind: 'unknown', name: unknown[0] }
  if (laterName !== null) return { kind: 'later', name: laterName, index: laterIndex }
  // A throw with no unresolved symbol is a runtime failure (a bad function
  // argument, say): the syntax sentence is the honest one.
  return { kind: 'syntax' }
}

/** Read a payload field path; `rips.gap` descends into the nested object. */
function readFieldPath(sub: object, key: string): unknown {
  if (!key.includes('.')) return Reflect.get(sub, key)
  let value: unknown = sub
  for (const part of key.split('.')) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
    value = Reflect.get(value, part)
  }
  return value
}

/** Write a payload field path. Nested containers are cloned on the way down so
 *  resolving a nested expression never mutates the caller's source object. */
function writeFieldPath(sub: object, key: string, value: unknown): void {
  if (!key.includes('.')) {
    Reflect.set(sub, key, value)
    return
  }
  const parts = key.split('.')
  let cur: object = sub
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i]
    const next = Reflect.get(cur, part)
    if (typeof next !== 'object' || next === null || Array.isArray(next)) return
    const clone: object = { ...next }
    Reflect.set(cur, part, clone)
    cur = clone
  }
  Reflect.set(cur, parts[parts.length - 1], value)
}

/** Evaluate the expression-capable fields of a feature's sub-dict in place.
 *  String values are replaced by their evaluated number; plain numbers are left
 *  untouched. A vector field (the manual pattern direction) is evaluated
 *  component by component, so `["w/2", 0, 5]` becomes `[10, 0, 5]`. On a failed
 *  evaluation the original string is kept and a `<key>_error` entry is written
 *  so the solver layer can mark the feature errored. A forward reference gets
 *  the actionable "defined after" sentence instead of the generic "Cannot
 *  evaluate", because `laterVariables` names those variables and their log
 *  indices. A dotted field path (`rips.gap`) is resolved inside a cloned nested
 *  bag so the caller's source object stays untouched.
 */
export function evalFeatureParams(
  sub: Record<string, unknown>,
  exprFields: readonly string[],
  context: Record<string, number> = {},
  laterVariables: Record<string, number> = {},
): void {
  // A component's failure names its slot, so a vector with one bad expression
  // says which one; the scalar sentence stays exactly as it was.
  const componentFailure = (expr: string, slot: string): string => {
    const later = laterVariableRef(expr, laterVariables)
    return later === null
      ? `${slot}: Cannot evaluate "${expr}"`
      : `${slot}: name '${later.name}' is defined after this feature (at index ${later.index}); `
        + 'move it up with reorder_features'
  }
  for (const key of exprFields) {
    const val = readFieldPath(sub, key)
    if (Array.isArray(val)) {
      const out = val.map((component, index) => {
        if (typeof component !== 'string') return component
        const result = evalExpr(component, context)
        if (!isNaN(result)) return result
        sub[`${key}_error`] ??= componentFailure(component, `${key}[${index}]`)
        return component
      })
      writeFieldPath(sub, key, out)
      continue
    }
    if (typeof val !== 'string') continue  // numbers (and absent) pass through
    const result = evalExpr(val, context)
    if (isNaN(result)) {
      const later = laterVariableRef(val, laterVariables)
      sub[`${key}_error`] = later === null
        ? `Cannot evaluate "${val}"`
        : `${key}: name '${later.name}' is defined after this feature (at index ${later.index}); `
          + 'move it up with reorder_features'
      continue
    }
    writeFieldPath(sub, key, result)
  }
}
