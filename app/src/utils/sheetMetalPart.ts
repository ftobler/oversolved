// The one "this part is sheet metal" fact and the lock the sheet-metal tools
// that need a body report. It reads the authored feature list rather than the
// solve, so the toolbar and the command list can answer before a rebuild.
import type { PartFeature } from '@/types/cad'
import { gate, type ToolGate } from '@/utils/toolGate'

/** The feature kinds that belong to the sheet-metal workflow. */
export const SHEET_FEATURE_KINDS: ReadonlySet<string> = new Set([
  'sheet_metal_start', 'sheet_edge_flange', 'sheet_bend', 'sheet_metal_end',
])

/** The lock reason every sheet-metal-body tool shares, so the toolbar tooltip
 *  and the command's `enabled` verdict read the same words. */
export const NEEDS_SHEET_METAL = 'needs a sheet metal part'

/** The feature row shape the authored sheet-metal scan reads. */
export type SheetFeatureLike = Pick<PartFeature, 'kind' | 'suppressed'> & {
  id?: string
  sheet_metal_end?: { start?: unknown }
}

function endStartOf(feature: SheetFeatureLike): string | null {
  const raw = feature.sheet_metal_end?.start
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null
  return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
}

/** The authored tracking state of the part's sheet. */
export type SheetMetalState = 'none' | 'tracked' | 'ended'

/** Resolve the authored sheet workflow: a live Convert starts tracking, an End
 *  that names it (or the only live one) ends it, and a later Convert starts a
 *  fresh sheet. Suppressed rows do nothing; an ambiguous or stale End is
 *  refused by the leaf and leaves the current state alone. The scan is not
 *  filtered by the rollback bar: the authored identity stays readable while
 *  the bar is parked before it. */
export function sheetMetalState(features: readonly SheetFeatureLike[]): SheetMetalState {
  const live: (string | null)[] = []
  let ended = false
  for (const f of features) {
    if (f.suppressed === true) continue
    if (f.kind === 'sheet_metal_start') {
      live.push(typeof f.id === 'string' && f.id !== '' ? f.id : null)
      ended = false
    } else if (f.kind === 'sheet_metal_end') {
      const start = endStartOf(f)
      if (start !== null) {
        const at = live.findIndex((id) => id === start)
        if (at >= 0) live.splice(at, 1)
      } else if (live.length === 1) {
        live.length = 0
      }
      if (live.length === 0) ended = true
    }
  }
  if (live.length > 0) return 'tracked'
  return ended ? 'ended' : 'none'
}

/** Whether the authored part still tracks a sheet. Read from the feature list
 *  rather than the solve so the toolbar does not wait for a rebuild. */
export function hasSheetMetal(features: readonly SheetFeatureLike[]): boolean {
  return sheetMetalState(features) === 'tracked'
}

/** Whether an End closed the last live Convert and no later Convert reopened
 *  the sheet: the part is an ordinary solid now, not a sheet to flatten. */
export function isEndedSheetMetal(features: readonly SheetFeatureLike[]): boolean {
  return sheetMetalState(features) === 'ended'
}

/** Whether an unsuppressed Convert row exists at all, regardless of an End
 *  that later closed it: an End editor (or the Convert that backs it) is still
 *  anchored to the authored sheet feature. */
function hasAuthoredConvert(features: readonly Pick<PartFeature, 'kind' | 'suppressed'>[]): boolean {
  return features.some(f => f.kind === 'sheet_metal_start' && f.suppressed !== true)
}

/** The verdict every sheet-metal tool that needs a body reads: true on a sheet
 *  part, otherwise the reason the button shows and the command reports. */
export function sheetMetalGate(features: readonly SheetFeatureLike[]): ToolGate {
  return gate(hasSheetMetal(features), NEEDS_SHEET_METAL)
}

/** The open edit a loss of sheet identity must close. A sheet feature edit
 *  cannot outlive the Convert that made the part sheet metal; any other edit,
 *  and a part that still has an authored Convert, keep it. Null means nothing
 *  to close. */
export function sheetEditToClose(
  editingFeatureId: string | null,
  features: readonly Pick<PartFeature, 'id' | 'kind' | 'suppressed'>[],
): string | null {
  if (editingFeatureId === null || hasAuthoredConvert(features)) return null
  const open = features.find(f => f.id === editingFeatureId)
  return open !== undefined && SHEET_FEATURE_KINDS.has(open.kind) ? editingFeatureId : null
}
