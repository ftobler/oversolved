// The under-picked boolean message: what the user must still pick, in the
// words its editor uses. All three operations show the same Target and Tools
// fields, so the stored target/tools keys never reach the message.

import type { BooleanFeatureDef } from '@/types/cad'

/**
 * What a boolean still needs from the user, in the words its editor uses, or
 * null when the picks are complete. An absent operation is the stored default,
 * union; an unknown one still gets its pick check first and then its own
 * refusal from the kernel.
 */
export function booleanPickProblem(
  operation: string | undefined,
  target: string | undefined,
  tools: string[] | undefined,
): string | null {
  if (operation === 'subtract') {
    if (target === undefined || target === '') return 'boolean: pick the target part to subtract from'
    if (tools === undefined || tools.length === 0) return 'boolean: pick at least one tool part to subtract'
    return null
  }
  if (operation === 'intersect') {
    if (target === undefined || target === '') return 'boolean: pick the target part to intersect'
    if (tools === undefined || tools.length === 0) return 'boolean: pick at least one tool part to intersect with'
    return null
  }
  if (target === undefined || target === '') return 'boolean: pick the target part to join'
  if (tools === undefined || tools.length === 0) return 'boolean: pick at least one tool part to join'
  return null
}

/** Whether a boolean holds no pick at all: a blank target and no tool entry.
 *  That unstarted feature reports `needs_pick`; any partial pick (a target
 *  with no tools, or a tool with no target) stays a real build problem. */
export function booleanHasNoPicks(
  target: string | undefined,
  tools: Array<BooleanFeatureDef['tools'][number]> | undefined,
): boolean {
  if (typeof target === 'string' && target !== '') return false
  return tools === undefined || !tools.some(tool => typeof tool === 'string' && tool !== '')
}
