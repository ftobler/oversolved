// A stable stamp of the mate content a solve result was computed for. The
// editor holds the document's latest refs and params while the solve result
// still describes the previous edit, so a result is only current when its
// stamp matches the mate the document holds now.
//
// The key covers the fields encodeMateInput (kernel/solveAssembly.ts) reads
// from a mate: kind, both references and every solve parameter. `label` is
// deliberately absent: renaming a mate changes nothing the solver sees. The
// mateSolveKey test walks MateFeatureDef's keys so a new field cannot be
// forgotten here.

import type { MateFeatureDef, MateOffset, NumberOrExpr } from '@/types/cad'
import { refKey } from '@/utils/anchorCandidates'

export interface MateSolveKeyInput {
  kind: string
  // `refKey` carries a borrowed axis source, which changes what the solve sees.
  ref_a: { part: string; anchor: string; axis_anchor?: string }
  ref_b: { part: string; anchor: string; axis_anchor?: string }
  flip?: boolean
  ratio?: NumberOrExpr
  offset?: MateOffset
  angle?: NumberOrExpr
  radius?: NumberOrExpr
  limit_min?: NumberOrExpr
  limit_max?: NumberOrExpr
}

type SolveField = Exclude<keyof MateFeatureDef, 'label'>

// A Record rather than a bare array so a field added to MateFeatureDef fails
// to type-check until it is either included in the key or named as non-solve.
const SOLVE_FIELDS: Record<SolveField, true> = {
  kind: true,
  ref_a: true,
  ref_b: true,
  flip: true,
  ratio: true,
  offset: true,
  angle: true,
  radius: true,
  limit_min: true,
  limit_max: true,
}

// Canonicalize a parameter value so equivalent authored forms produce one key
// (an offset object's property order is not significant) and absent values stay
// distinct from zero, false and empty strings.
function canonicalValue(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  if (value !== null && typeof value === 'object') {
    const offset = value as { x?: unknown; y?: unknown; z?: unknown }
    return [offset.x, offset.y, offset.z].map(canonicalValue)
  }
  return value
}

export function mateSolveKey(mate: MateSolveKeyInput): string {
  const values: unknown[] = [
    mate.kind,
    refKey(mate.ref_a),
    refKey(mate.ref_b),
  ]
  for (const field of Object.keys(SOLVE_FIELDS) as SolveField[]) {
    if (field === 'kind' || field === 'ref_a' || field === 'ref_b') continue
    values.push(canonicalValue(mate[field]))
  }
  return JSON.stringify(values)
}
