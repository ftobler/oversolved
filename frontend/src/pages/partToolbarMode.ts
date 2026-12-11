// The part editor toolbar's tabs and the rules that pick one.
//
// The mode is derived, never stored and copied around by the callers of
// `setEditingFeatureId`: every path that opens or closes an edit (enter, add,
// plane-on-face, undo teardown) would otherwise need its own mode write, and
// one of them would drift. This module is the one place that reads those facts.
import type { PartFeature } from '@/types/cad'
import { SHEET_FEATURE_KINDS, hasSheetMetal } from '@/utils/sheetMetalPart'

// Sketch and Feature are the general tabs; Sheet metal gathers the sheet tools
// so the Feature tab stays uncluttered.
export type PartToolbarMode = 'sketch' | 'feature' | 'sheet'

/** The tab of the edit that is actually open, or null when none is.
 *
 *  Also null for the one render after an add, when `editingFeatureId` is
 *  already set but `features` does not carry the new row yet; the evaluated
 *  tab stands in for that frame and nothing is visible at frame rate. */
export function openEditMode(feature: Pick<PartFeature, 'kind'> | undefined): PartToolbarMode | null {
  if (!feature) return null
  if (feature.kind === 'sketch') return 'sketch'
  if (SHEET_FEATURE_KINDS.has(feature.kind)) return 'sheet'
  return 'feature'
}

/** The automatic tab: the open edit first (a sketch edit wins over everything,
 *  including a sheet part), then the part's sheet identity, then Feature. */
export function evaluatedToolbarMode(
  edited: Pick<PartFeature, 'kind'> | undefined,
  features: readonly Pick<PartFeature, 'kind' | 'suppressed'>[],
): PartToolbarMode {
  const open = openEditMode(edited)
  if (open === 'sketch') return 'sketch'
  if (open === 'sheet' || hasSheetMetal(features)) return 'sheet'
  return 'feature'
}
