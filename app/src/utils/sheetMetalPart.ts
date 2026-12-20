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

/** Whether the part is sheet metal, read from the authored feature list rather
 *  than the solve so the toolbar does not wait for a rebuild.
 *
 *  A suppressed Convert tracks no sheet, so it does not make one. The scan is
 *  not filtered by the rollback bar: the Convert is part of the part's identity
 *  even when the bar is parked before it, and the Sheet tools themselves refuse
 *  when no live sheet exists. */
export function hasSheetMetal(features: readonly Pick<PartFeature, 'kind' | 'suppressed'>[]): boolean {
  return features.some(f => f.kind === 'sheet_metal_start' && f.suppressed !== true)
}

/** The verdict every sheet-metal tool that needs a body reads: true on a sheet
 *  part, otherwise the reason the button shows and the command reports. */
export function sheetMetalGate(features: readonly Pick<PartFeature, 'kind' | 'suppressed'>[]): ToolGate {
  return gate(hasSheetMetal(features), NEEDS_SHEET_METAL)
}

/** The open edit a loss of sheet identity must close. A sheet feature edit
 *  cannot outlive the Convert that made the part sheet metal; any other edit,
 *  and a part that is still sheet metal, keep it. Null means nothing to close. */
export function sheetEditToClose(
  editingFeatureId: string | null,
  features: readonly Pick<PartFeature, 'id' | 'kind' | 'suppressed'>[],
): string | null {
  if (editingFeatureId === null || hasSheetMetal(features)) return null
  const open = features.find(f => f.id === editingFeatureId)
  return open !== undefined && SHEET_FEATURE_KINDS.has(open.kind) ? editingFeatureId : null
}
