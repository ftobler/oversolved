// The pure sheet-view selection: which bodies render folded and which render
// their flat pattern in place. It lives in the utils leaf with the rest of the
// body selection (`utils/partRender.ts`) so the table is unit tested without the
// viewport; the viewport only draws the items this returns.
//
// The kernel never reads `sheet_view` (spine, K7). The document field is read
// here and in `useFlatMeshes`; everything downstream only sees a swapped
// `PartRenderItem`.

import type { EdgeData } from '@/types/cad'
import type { PartRenderItem } from '@/utils/partRender'
import type { FlatMeshPayload } from '@/kernel/sheet/flatMesh'

export type SheetView = 'folded' | 'flat'

/** The two fields the view reads from the build response's `sheets` map. A body
 *  entry carries its start feature; the start carries the authored `sheet_view`. */
export interface SheetViewEntry {
  start: string
  status: 'tracked' | 'ended_frozen' | 'ended_final'
}

/** The features whose top-level `sheet_view` the selection reads. Kept
 *  structural so a caller can hand in a pruned list (rollback) as-is. */
export interface SheetViewFeature {
  id: string
  kind?: string
  sheet_view?: string
  suppressed?: boolean
}

/** The sheet the bend table card acts on. While a feature editor is open the
 *  card follows only the feature's own sheet (a Convert start); the selection
 *  does not open it, because an armed chip mirrors its held picks into the
 *  selection and the card must not appear under the edit card. With no editor
 *  open the single selected tracked body names the sheet. Several selected
 *  parts or an untracked one is no target rather than a guess.
 */
export function sheetTargetFor(
  sheets: Record<string, SheetViewEntry>,
  editingFeatureId: string | null,
  selectedPart: string | null,
): { partId: string; start: string } | undefined {
  if (editingFeatureId !== null) {
    const open = Object.entries(sheets).find(([, entry]) => entry.start === editingFeatureId)
    return open === undefined ? undefined : { partId: open[0], start: open[1].start }
  }
  if (selectedPart !== null && sheets[selectedPart] !== undefined) {
    return { partId: selectedPart, start: sheets[selectedPart].start }
  }
  return undefined
}

/** The flat-view toggle's target, separate from the bend table card: the sheet
 *  the open feature works on (the Convert start itself, or the tracked body an
 *  edge flange, bend or End acts on), else the tracked body the single
 *  selection names, else the only tracked sheet. Only tracked sheets count, so
 *  an ended or rolled-back body is never a target. The toggle keeps its
 *  selection fallback during an edit even though the card ignores the selection
 *  then. The refusal names the true reason when none of the three picks one.
 */
export const NO_SHEET_TO_TOGGLE = 'no sheet metal here; convert a part first'
export const SEVERAL_SHEETS_TO_TOGGLE = 'several sheets; select the one to toggle'

export interface SheetToggleInput {
  editingFeatureId: string | null
  // The open feature's kind and the body its last build acted on, so an edge
  // flange, bend or End names its own sheet. A Convert names it by start id.
  editingFeatureKind?: string | null
  editingFeaturePartId?: string | null
  selectedPart: string | null
}

export type SheetToggleOutcome =
  | { ok: true; partId: string; start: string }
  | { ok: false; reason: 'no-sheet' | 'several-sheets'; message: string }

const SHEET_PART_FEATURE_KINDS: ReadonlySet<string> = new Set([
  'sheet_edge_flange', 'sheet_bend', 'sheet_metal_end',
])

function trackedSheetTarget(
  sheets: Record<string, SheetViewEntry>,
  partId: string,
): { ok: true; partId: string; start: string } | null {
  const entry = sheets[partId]
  return entry !== undefined && entry.status === 'tracked'
    ? { ok: true, partId, start: entry.start }
    : null
}

export function sheetToggleTarget(
  sheets: Record<string, SheetViewEntry>,
  input: SheetToggleInput,
): SheetToggleOutcome {
  if (input.editingFeatureId !== null) {
    const openStart = Object.entries(sheets)
      .find(([, entry]) => entry.start === input.editingFeatureId && entry.status === 'tracked')
    if (openStart !== undefined) return { ok: true, partId: openStart[0], start: openStart[1].start }
    if (
      input.editingFeatureKind != null
      && SHEET_PART_FEATURE_KINDS.has(input.editingFeatureKind)
      && input.editingFeaturePartId != null
    ) {
      const partTarget = trackedSheetTarget(sheets, input.editingFeaturePartId)
      if (partTarget !== null) return partTarget
    }
  }
  if (input.selectedPart !== null) {
    const selectedTarget = trackedSheetTarget(sheets, input.selectedPart)
    if (selectedTarget !== null) return selectedTarget
  }
  const tracked = Object.entries(sheets).filter(([, entry]) => entry.status === 'tracked')
  if (tracked.length === 1) return { ok: true, partId: tracked[0][0], start: tracked[0][1].start }
  if (tracked.length === 0) {
    return { ok: false, reason: 'no-sheet', message: NO_SHEET_TO_TOGGLE }
  }
  return { ok: false, reason: 'several-sheets', message: SEVERAL_SHEETS_TO_TOGGLE }
}

/**
 * One body's view. A body with no sheet entry (rolled back before the start, a
 * suppressed start, an untracked body) is folded whatever a feature says; only a
 * body the build reported in the `sheets` map can be flat, and then only when
 * its start feature says so. An ended sheet reads its start's view too.
 */
export function sheetViewOf(
  features: readonly SheetViewFeature[],
  partResults: Record<string, object | undefined>,
  sheets: Record<string, SheetViewEntry>,
): Record<string, SheetView> {
  const featuresById = new Map(features.map((feature) => [feature.id, feature]))
  const views: Record<string, SheetView> = {}
  for (const partId of Object.keys(partResults)) {
    const entry = sheets[partId]
    const start = entry === undefined ? undefined : featuresById.get(entry.start)
    views[partId] = start?.kind === 'sheet_metal_start' && start.sheet_view === 'flat'
      ? 'flat'
      : 'folded'
  }
  return views
}

/** The render mesh a flat body draws: the flat triangulation, indexing the
 *  folded body's face order through `triangle_to_face` and carrying the folded
 *  body's queries, so the existing pick path stores the folded face's query. */
function flatMeshOf(item: PartRenderItem, flat: FlatMeshPayload) {
  const folded = item.mesh
  return {
    vertices: flat.positions,
    faces: flat.indices,
    face_data: folded.face_data,
    triangle_to_face: Array.from(flat.triangle_to_face),
    face_queries: folded.face_queries,
    face_uuids: folded.face_uuids,
    face_created_by: folded.face_created_by,
    face_edge_queries: folded.face_edge_queries,
    face_seam_queries: folded.face_seam_queries,
  }
}

/** The folded edge queries, re-indexed through the flat outline's own mapping.
 *  A flat edge with no folded source (`-1`) draws but cannot be picked. */
function flatEdgeQueries(item: PartRenderItem, flat: FlatMeshPayload): string[] {
  const foldedQueries = item.edgeQueries ?? []
  return Array.from(flat.edge_to_index, (index) => (index >= 0 ? foldedQueries[index] ?? '' : ''))
}

function flatEdgeCreatedBy(item: PartRenderItem, flat: FlatMeshPayload): string[] {
  const foldedCreatedBy = item.edgeCreatedBy ?? []
  return Array.from(flat.edge_to_index, (index) => (index >= 0 ? foldedCreatedBy[index] ?? '' : ''))
}

/**
 * Compose the sheet view into the render selection. A part whose view is flat
 * swaps its mesh and outline edges for the flat ones; a part whose flat mesh has
 * not arrived yet keeps its folded item, so a toggle never flickers to an empty
 * viewport. All other fields (visibility, colour, rollback) are the caller's,
 * untouched.
 */
export function partsWithFlatSwap(
  items: readonly PartRenderItem[],
  views: Record<string, SheetView>,
  flatMeshes: Record<string, FlatMeshPayload | undefined>,
): PartRenderItem[] {
  return items.map((item) => {
    const flat = views[item.partId] === 'flat' ? flatMeshes[item.partId] : undefined
    if (flat === undefined) return item
    return {
      ...item,
      mesh: flatMeshOf(item, flat),
      edges: flat.edges as EdgeData[],
      edgeQueries: flatEdgeQueries(item, flat),
      edgeCreatedBy: flatEdgeCreatedBy(item, flat),
      // A flat body has no vertex-pick layer: its outline edges and faces are
      // the picks, and mapping flat vertices back to folded ones buys nothing.
      vertices: [],
      vertexQueries: [],
      hiddenEdges: undefined,
      hiddenVertices: undefined,
      flat,
    }
  })
}
