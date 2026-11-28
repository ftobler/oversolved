// The extend_entity authoring sugar and its step note.
//
// An external step may say "grow this end to its first boundary":
// `{ type: 'extend_entity', featureId, entityId, end }`. The drive expands it
// into the stored `{to, by}` form before the mutation reaches the boundary
// check, as selectors expand into picks: the extension query (WASM) runs here,
// on the settled sketch, and the document, undo and replay only ever see the
// explicit boundary. The end rule is the extend tool's over the same query, so
// a step and a click on the same end store the same mutation.

import type { PartDoc, SketchFeature } from '@/types/cad'
import { extendKindProblem } from '@/utils/yamlMutations/sketchExtend'
import { extensionHit, sketchCutsAvailable, type CurveEnd } from '@/wasm-kernel/sketchCuts'
import { solvedSketchOf } from './trimSugar'

/** The solve facts the solved sketch is rebuilt from: what a sketch feature's
 *  kernel result carries (the headless reply keeps the raw result). */
interface SketchSolveFacts {
  geometry?: Record<string, number[]>
  projection_members?: Record<string, { entities: Array<{ id: string; kind: string }> }>
  resolved_kinds?: Record<string, string>
}

/** A script step as it arrives: untyped JSON whose extend fields are read. */
type RawExtendStep = {
  type?: unknown
  featureId?: unknown
  entityId?: unknown
  end?: unknown
  to?: unknown
  by?: unknown
  [field: string]: unknown
}

export type ExtendSugarResult =
  | { ok: true; mutation: unknown }
  | { ok: false; code: 'invalid-mutation' | 'unknown-target' | 'kernel-unavailable'; message: string }

const isEnd = (value: unknown): value is CurveEnd => value === 'start' || value === 'end'

/** Expand an `extend_entity` step that names only an end into its stored form;
 *  every other step, and the stored form itself, passes through unchanged. */
export function expandExtendSugar(
  raw: unknown,
  doc: PartDoc | null,
  solveFacts: (featureId: string) => SketchSolveFacts | null | undefined,
): ExtendSugarResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: true, mutation: raw }
  const step = raw as RawExtendStep
  if (step.type !== 'extend_entity') return { ok: true, mutation: raw }
  const fail = (message: string, code: 'invalid-mutation' | 'unknown-target' = 'invalid-mutation'): ExtendSugarResult =>
    ({ ok: false, code, message: `extend_entity: ${message}` })
  if (!isEnd(step.end)) return fail(`end must be "start" or "end", got ${JSON.stringify(step.end)}`)
  const hasTo = 'to' in step
  const hasBy = 'by' in step
  if (hasTo !== hasBy) {
    return fail('send both `to` and `by`, or neither (the drive runs the extension query)')
  }
  if (hasTo && hasBy) return { ok: true, mutation: raw }
  if (typeof step.featureId !== 'string' || typeof step.entityId !== 'string') {
    return fail('the bare form needs a featureId and an entityId')
  }
  const feature = doc?.features?.find(f => f.id === step.featureId)
  if (feature === undefined || feature.kind !== 'sketch') {
    return fail('names no sketch feature in this document', 'unknown-target')
  }
  const entity = (feature.entities ?? []).find(e => e.id === step.entityId)
  if (entity === undefined) {
    return fail(`entity "${step.entityId}" names no entity in sketch "${feature.id}"`, 'unknown-target')
  }
  const kindProblem = extendKindProblem(entity.kind, feature.initial?.[entity.id] ?? [])
  if (kindProblem !== null) return fail(kindProblem)
  if (!sketchCutsAvailable()) {
    return {
      ok: false,
      code: 'kernel-unavailable',
      message: 'extend_entity: the extension query is not loaded yet (the sketch WASM package is still loading, or was never built)',
    }
  }
  let hit
  try {
    hit = extensionHit(solvedSketchOf(feature, solveFacts(feature.id)), entity.id, step.end)
  } catch (e) {
    return { ok: false, code: 'kernel-unavailable', message: `extend_entity: the extension query failed: ${e instanceof Error ? e.message : String(e)}` }
  }
  if (hit === null) return fail('no boundary along the extension')
  const stored: RawExtendStep = { ...step, to: hit.at, by: hit.by }
  return { ok: true, mutation: stored }
}

/**
 * The step note for an applied extend: every constraint the step removed, by
 * id. An extend never removes a constraint silently. `before` is the document
 * the step was applied to.
 */
export function extendStepNote(mutation: unknown, before: PartDoc | null, after: PartDoc | null): string | null {
  if (mutation === null || typeof mutation !== 'object') return null
  const m = mutation as { type?: unknown; featureId?: unknown; entityId?: unknown }
  if (m.type !== 'extend_entity' || typeof m.featureId !== 'string' || typeof m.entityId !== 'string') return null
  const sketchOf = (doc: PartDoc | null) => {
    const f = doc?.features?.find(candidate => candidate.id === m.featureId)
    return f?.kind === 'sketch' ? (f as SketchFeature) : undefined
  }
  const was = sketchOf(before)
  const now = sketchOf(after)
  if (was === undefined || now === undefined) return null
  const kept = new Set((now.constraints ?? []).map(c => c.id))
  const removed = (was.constraints ?? []).map(c => c.id).filter(id => !kept.has(id))
  if (removed.length === 0) return null
  return `extend removed ${removed.length} constraint${removed.length === 1 ? '' : 's'}: ${removed.join(', ')}.`
}
