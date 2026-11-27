// The trim_entity authoring sugar and its step note.
//
// An external step may say "remove the piece under this point":
// `{ type: 'trim_entity', featureId, entityId, at: [x, y] }`. The drive expands
// it into the stored `from`/`to` form before the mutation reaches the boundary
// check, as selectors expand into picks: the cut query (WASM) runs here, on the
// settled sketch, and the document, undo and replay only ever see the explicit
// cuts. The bracket is `bracketTrimCuts`, the same rule the trim tool's hover
// uses, so a step and a click on the same point store the same mutation.

import type { PartDoc, Point, Sketch, SketchFeature, TrimCut } from '@/types/cad'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { PIECE_PICK_TOL } from '@/utils/geometry/sketchPieces'
import { bracketTrimCuts, planTrimEntity } from '@/utils/yamlMutations/sketchTrim'
import { entityCuts, sketchCutsAvailable } from '@/wasm-kernel/sketchCuts'

/** The solve facts the solved sketch is rebuilt from: what a sketch feature's
 *  kernel result carries (the headless reply keeps the raw result). */
interface SketchSolveFacts {
  geometry?: Record<string, number[]>
  projection_members?: Record<string, { entities: Array<{ id: string; kind: string }> }>
  resolved_kinds?: Record<string, string>
}

/** The solved sketch the cut query reads: the document rows plus the face
 *  projection's derived members, at the solve's geometry when there is one
 *  (else the stored `initial`, which the write-back keeps at the last solve). */
export function solvedSketchOf(feature: SketchFeature, facts: SketchSolveFacts | null | undefined): Sketch {
  const derived = Object.values(facts?.projection_members ?? {})
    .flatMap(report => report.entities.map(e => ({ id: e.id, kind: e.kind })))
  const entities = [...(feature.entities ?? []), ...derived]
    .map(e => ({ ...e, kind: facts?.resolved_kinds?.[e.id] ?? e.kind }))
  return unflattenGeometry({ ...(feature.initial ?? {}), ...(facts?.geometry ?? {}) }, entities)
}

/** A script step as it arrives: untyped JSON whose trim fields are read. */
type RawTrimStep = {
  type?: unknown
  featureId?: unknown
  entityId?: unknown
  at?: unknown
  from?: unknown
  to?: unknown
  [field: string]: unknown
}

export type TrimSugarResult =
  | { ok: true; mutation: unknown }
  | { ok: false; code: 'invalid-mutation' | 'unknown-target' | 'kernel-unavailable'; message: string }

/** Expand a `trim_entity` step that names `at` into its stored form; every
 *  other step passes through unchanged. */
export function expandTrimSugar(
  raw: unknown,
  doc: PartDoc | null,
  solveFacts: (featureId: string) => SketchSolveFacts | null | undefined,
): TrimSugarResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: true, mutation: raw }
  const step = raw as RawTrimStep
  if (step.type !== 'trim_entity' || !('at' in step)) return { ok: true, mutation: raw }
  const fail = (message: string, code: 'invalid-mutation' | 'unknown-target' = 'invalid-mutation'): TrimSugarResult =>
    ({ ok: false, code, message: `trim_entity: ${message}` })
  if ('from' in step || 'to' in step) return fail('send either `at` or `from`/`to`, not both')
  const at = step.at
  if (!Array.isArray(at) || at.length !== 2 || !at.every(v => typeof v === 'number' && Number.isFinite(v))) {
    return fail(`at must be 2 finite numbers [x, y], got ${JSON.stringify(at)}`)
  }
  if (typeof step.featureId !== 'string' || typeof step.entityId !== 'string') {
    return fail('the `at` form needs a featureId and an entityId')
  }
  const feature = doc?.features?.find(f => f.id === step.featureId)
  if (feature === undefined || feature.kind !== 'sketch') return fail('names no sketch feature in this document', 'unknown-target')
  const entity = (feature.entities ?? []).find(e => e.id === step.entityId)
  if (entity === undefined) {
    return fail(`entity "${step.entityId}" names no entity in sketch "${feature.id}"`, 'unknown-target')
  }
  if (!sketchCutsAvailable()) {
    return {
      ok: false,
      code: 'kernel-unavailable',
      message: 'trim_entity: the cut query is not loaded yet (the sketch WASM package is still loading, or was never built)',
    }
  }
  let cuts
  try {
    cuts = entityCuts(solvedSketchOf(feature, solveFacts(feature.id)), entity.id)
  } catch (e) {
    return { ok: false, code: 'kernel-unavailable', message: `trim_entity: the cut query failed: ${e instanceof Error ? e.message : String(e)}` }
  }
  const params = feature.initial?.[entity.id] ?? []
  const bracket = bracketTrimCuts(entity.kind, params, cuts, at as Point, PIECE_PICK_TOL)
  if ('reason' in bracket) return fail(bracket.reason)
  const stored: RawTrimStep = { ...step, from: bracket.from, to: bracket.to }
  delete stored.at
  return { ok: true, mutation: stored }
}

/**
 * The step note for an applied trim: every constraint the step removed, by id,
 * and any new end left free at a spline's own crossing. A trim never removes a
 * constraint silently. `before` is the document the step was applied to.
 */
export function trimStepNote(mutation: unknown, before: PartDoc | null, after: PartDoc | null): string | null {
  if (mutation === null || typeof mutation !== 'object') return null
  const m = mutation as { type?: unknown; featureId?: unknown; entityId?: unknown; from?: unknown; to?: unknown }
  if (m.type !== 'trim_entity' || typeof m.featureId !== 'string' || typeof m.entityId !== 'string') return null
  const sketchOf = (doc: PartDoc | null) => {
    const f = doc?.features?.find(candidate => candidate.id === m.featureId)
    return f?.kind === 'sketch' ? f : undefined
  }
  const was = sketchOf(before)
  const now = sketchOf(after)
  if (was === undefined || now === undefined) return null
  const kept = new Set((now.constraints ?? []).map(c => c.id))
  const removed = (was.constraints ?? []).map(c => c.id).filter(id => !kept.has(id))
  const parts: string[] = []
  if (removed.length > 0) {
    parts.push(`trim removed ${removed.length} constraint${removed.length === 1 ? '' : 's'}: ${removed.join(', ')}.`)
  }
  const plan = planTrimEntity(was, m.entityId, (m.from ?? null) as TrimCut | null, (m.to ?? null) as TrimCut | null)
  if (!('reason' in plan) && plan.kind === 'pieces' && plan.freeEnds > 0) {
    parts.push('The end at the spline\'s own crossing has no locus to constrain to and is left free.')
  }
  return parts.length > 0 ? parts.join(' ') : null
}
