// The sheet feature policy (spine, "Feature policy"): which feature kinds may
// touch a tracked body, decided by kind and spec alone. The transaction asks
// before any geometry is read, so a refused kind costs a store diff and never a
// recognition.
//
// Every FeatureKind needs a decision here; the test holds the record's keys
// equal to FEATURE_SCHEMA_BY_KIND so a new kind cannot ship without one.

import type { FeatureKind } from '@/types/cad'
import { featureKindWord } from '@/utils/core/displayNames'
import { patternSubject } from '@/utils/core/patternSubject'

type Dict = Record<string, unknown>

/** How the touched tracked body took part, from the transaction's store diff
 *  and the kind's own refs. */
export type SheetRole = 'target' | 'tool' | 'source' | 'copied' | 'vanished'

export type SheetPolicyDecision = 'checked' | 'refused'

export type SheetPolicy =
  | SheetPolicyDecision
  | ((params: Dict, role: SheetRole, featuresById: Record<string, Dict>) => SheetPolicyDecision)

const operationOf = (params: Dict): string =>
  typeof params.operation === 'string' ? params.operation : 'add'

/** A feature-mode pattern or mirror is checked exactly when every source kind
 *  is checked, because it re-solves those sources against the tracked body. */
function sourcesChecked(
  params: Dict,
  _role: SheetRole,
  featuresById: Record<string, Dict>,
): SheetPolicyDecision {
  const raw = params.source_features
  const refs = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []
  if (refs.length === 0) return 'refused'
  for (const ref of refs) {
    if (typeof ref !== 'string') return 'refused'
    const id = ref.startsWith('@') ? ref.slice(1) : ref
    const source = featuresById[id]
    if (source === undefined) return 'refused'
    const kind = source.kind
    if (typeof kind !== 'string') return 'refused'
    const decision = SHEET_POLICY[kind as FeatureKind]
    if (typeof decision === 'function') {
      if (decision(paramsOf(source, kind), 'source', featuresById) === 'refused') return 'refused'
    } else if (decision === 'refused') {
      return 'refused'
    }
  }
  return 'checked'
}

/** The canonical params of a raw feature, under its own kind's key. */
function paramsOf(feature: Dict, kind: string): Dict {
  const sub = feature[kind]
  return typeof sub === 'object' && sub !== null && !Array.isArray(sub) ? (sub as Dict) : feature
}

export const SHEET_POLICY: Record<FeatureKind, SheetPolicy> = {
  // Reference features author no body and never touch one.
  origin: 'checked',
  sketch: 'checked',
  plane: 'checked',
  variable: 'checked',
  helix: 'checked',
  surface_mark: 'checked',
  import_step: 'checked',
  // A cut is a sheet edit the recognizer re-checks; add and new grow material
  // the fixed thickness and the unroll cannot absorb.
  extrude: (params) => (operationOf(params) === 'cut' ? 'checked' : 'refused'),
  revolve: (params) => (operationOf(params) === 'cut' ? 'checked' : 'refused'),
  sweep: (params) => (operationOf(params) === 'cut' ? 'checked' : 'refused'),
  // A wrap leaves the whitelist in v1: its cut cannot be checked radial yet.
  wrap: 'refused',
  hole: 'checked',
  fillet: 'checked',
  chamfer: 'checked',
  linear_pattern: (params, _role, featuresById) =>
    patternSubject(params) === 'feature' ? sourcesChecked(params, 'source', featuresById) : 'refused',
  circular_pattern: (params, _role, featuresById) =>
    patternSubject(params) === 'feature' ? sourcesChecked(params, 'source', featuresById) : 'refused',
  curve_pattern: (params, _role, featuresById) =>
    patternSubject(params) === 'feature' ? sourcesChecked(params, 'source', featuresById) : 'refused',
  instance_pattern: (params, _role, featuresById) =>
    patternSubject(params) === 'feature' ? sourcesChecked(params, 'source', featuresById) : 'refused',
  mirror: (params, _role, featuresById) =>
    params.subject === 'feature' ? sourcesChecked(params, 'source', featuresById) : 'refused',
  transform: (params) => {
    if (params.operation !== 'replace') return 'refused'
    const scale = params.scale
    return typeof scale === 'number' && Math.abs(scale - 1) > 1e-9 ? 'refused' : 'checked'
  },
  boolean: (params, role) => {
    // A tracked body is never a tool: the boolean deletes it. A vanished
    // tracked body under a boolean is exactly that consumed tool.
    if (role === 'tool' || role === 'vanished') return 'refused'
    return params.operation === 'subtract' ? 'checked' : 'refused'
  },
  split: 'refused',
  shell: 'refused',
  move_face: 'refused',
  delete_face: 'refused',
  // Deleting a tracked body is a legitimate end of tracking.
  delete_body: 'checked',
  // A derive copies a live solid and may merge it into a tracked body; the
  // sheet recognizer cannot follow a foreign source's features, so a derive
  // stays out of a tracked body until sheet derives are designed.
  derive_part: 'refused',
  // Convert is the one sheet kind arming the gate before tracking. Its leaf
  // refuses a body that already has a sheet, naming the start that made it;
  // the transaction's own policy has nothing left to add.
  sheet_metal_start: 'checked',
  // A native sheet feature is checked by the recognizer after it fuses its
  // delta. Its own leaf refuses an untracked body (requireTracked), so the
  // transaction has nothing left to decide here.
  sheet_edge_flange: 'checked',
  sheet_bend: 'checked',
  // End removes the sheet from the body, so its leaf runs under the
  // transaction's own handling rather than a recognition re-check.
  sheet_metal_end: 'checked',
}

/** What the feature is trying to do, in the refusal sentence: the operation for
 *  a solid feature, the subject mode for a pattern or mirror, the scale for a
 *  transform. */
export function sheetOperationLabel(kind: string, params: Dict): string {
  if (kind === 'linear_pattern' || kind === 'circular_pattern'
    || kind === 'curve_pattern' || kind === 'instance_pattern') {
    return `${patternSubject(params)} mode`
  }
  if (kind === 'mirror') {
    return typeof params.subject === 'string' ? params.subject : 'body'
  }
  if (kind === 'transform') {
    const scale = params.scale
    const operation = typeof params.operation === 'string' ? params.operation : 'replace'
    return typeof scale === 'number' && Math.abs(scale - 1) > 1e-9
      ? `${operation} with scale ${scale}`
      : operation
  }
  return operationOf(params)
}

const SOLID_OPERATION_KINDS: ReadonlySet<string> = new Set(['extrude', 'revolve', 'sweep', 'wrap', 'boolean'])
const MODE_KINDS: ReadonlySet<string> = new Set([
  'linear_pattern', 'circular_pattern', 'curve_pattern', 'instance_pattern', 'mirror', 'transform',
])

/** The one policy sentence, naming the kind and the fix. */
export function sheetPolicyRefusal(kind: string, params: Dict): string {
  const word = featureKindWord(kind)
  const subject = SOLID_OPERATION_KINDS.has(kind) || MODE_KINDS.has(kind)
    ? `${word} ${sheetOperationLabel(kind, params)}`
    : word
  const sentence = `${subject} is not a sheet operation; end the sheet first`
  return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}
