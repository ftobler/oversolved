// The live bridge's step classifier: the server pre-scan and the browser
// guardedStep share this one rule. The live browser session has no files map
// and no headless solve state for selector resolution, so a live script may
// carry mutation steps only. Command steps, edit steps, browser-unsupported
// fields and malformed shapes are refused by name with the step index before
// any step applies.

import { isJsonObject as isObject, type JsonObject } from '@/drive/jsonObject'

export type LiveStepMutation = JsonObject & { type: string }

export type LiveStepClassification =
  | { ok: true; mutation: LiveStepMutation; continueOnError: boolean }
  | {
      ok: false
      code: string
      message: string
      id: string
      kind: 'command' | 'mutation' | 'edit'
    }

const FORBIDDEN_FIELDS = new Set(['file', 'file_id', 'fileId', 'selector'])

// Fields live nowhere in the browser path, so they are refused wherever they
// appear inside the step object. A short walk is enough: scripts are plain
// JSON shapes.
function forbiddenField(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = forbiddenField(entry)
      if (found !== null) return found
    }
    return null
  }
  if (!isObject(value)) return null
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.has(key)) return key
    const found = forbiddenField(entry)
    if (found !== null) return found
  }
  return null
}

function stepKind(step: unknown): 'command' | 'mutation' | 'edit' {
  if (isObject(step)) {
    if ('command' in step) return 'command'
    if ('edit' in step) return 'edit'
  }
  return 'mutation'
}

function stepId(step: unknown): string {
  if (isObject(step)) {
    if (typeof step.command === 'string') return step.command
    if (step.edit === 'open') return 'open_edit'
    if (step.edit === 'close') return 'close_edit'
    const mutation = step.mutation
    if (isObject(mutation) && typeof mutation.type === 'string') return mutation.type
  }
  return 'invalid-step'
}

function refusal(
  step: unknown,
  code: string,
  message: string,
): LiveStepClassification {
  return { ok: false, code, message, id: stepId(step), kind: stepKind(step) }
}

export function classifyLiveStep(step: unknown, index: number): LiveStepClassification {
  if (!isObject(step)) {
    return refusal(step, 'invalid-step', `step ${index} must be an object`)
  }
  if ('command' in step) {
    return refusal(
      step,
      'command-step',
      `step ${index} is a command step; live_run accepts mutation steps only`,
    )
  }
  if ('edit' in step) {
    return refusal(
      step,
      'edit-step',
      `step ${index} is an edit step; live_run accepts mutation steps only`,
    )
  }
  const forbidden = forbiddenField(step)
  if (forbidden !== null) {
    const reason = forbidden === 'selector'
      ? 'selector steps need headless solve state the browser path does not have'
      : `field "${forbidden}" needs a headless files map the browser path does not have`
    return refusal(step, 'unsupported-field', `step ${index} is refused: ${reason}`)
  }
  if (!('mutation' in step) || !isObject(step.mutation)) {
    return refusal(step, 'invalid-mutation', `step ${index} needs a mutation object`)
  }
  const mutation = step.mutation
  if (typeof mutation.type !== 'string' || mutation.type.length === 0) {
    return refusal(step, 'invalid-mutation', `step ${index} mutation needs a type string`)
  }
  const typedMutation: LiveStepMutation = { ...mutation, type: mutation.type }
  return {
    ok: true,
    mutation: typedMutation,
    continueOnError: step.continueOnError === true,
  }
}

/** Pre-scan every step in order; the first refusal names its index. */
export function preScanLiveSteps(steps: readonly unknown[]): LiveStepClassification[] {
  const out: LiveStepClassification[] = []
  for (let index = 0; index < steps.length; index++) {
    const classified = classifyLiveStep(steps[index], index)
    out.push(classified)
    if (!classified.ok) return out
  }
  return out
}
