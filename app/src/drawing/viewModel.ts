// Read-only helpers over the drawing snapshot: labels, view order and the
// placement a drag or a projected-view ghost needs. Placement is repeated from
// Rust's layout rule rather than stored (R2), and it is used only for pointer
// maths; the canvas never draws it, and the engine's SVG remains the picture.

import type {
  Anchor,
  DrawingDoc,
  DrawingFeature,
  DrawingMutation,
  ProjectedSide,
  ProjectionAngle,
  NoteDef,
  SheetDef,
  SheetSize,
  Side,
} from '@/types/generated/drawing'

// The drawing-core context's portrait millimetre table. It is repeated here so
// the canvas can size its page without exporting a whole sheet SVG on every
// edit; drawing-core remains the authority for what the sheet draws.
const SHEET_SIZES_MM: ReadonlyArray<[Exclude<SheetSize, { custom: unknown }>, [number, number]]> = [
  ['A0', [841, 1189]],
  ['A1', [594, 841]],
  ['A2', [420, 594]],
  ['A3', [297, 420]],
  ['A4', [210, 297]],
  ['AnsiA', [215.9, 279.4]],
  ['AnsiB', [279.4, 431.8]],
  ['AnsiC', [431.8, 558.8]],
  ['AnsiD', [558.8, 863.6]],
  ['AnsiE', [863.6, 1117.6]],
]

/** The sheet's paper in millimetres, already in its drawn orientation. */
export function paperOf(sheet: SheetDef): [number, number] {
  let portrait: [number, number]
  if (typeof sheet.size === 'string') {
    portrait = SHEET_SIZES_MM.find(([name]) => name === sheet.size)?.[1] ?? [420, 297]
  } else {
    portrait = [sheet.size.custom.width, sheet.size.custom.height]
  }
  return sheet.orientation === 'portrait' ? portrait : [portrait[1], portrait[0]]
}

const SIDE_OPPOSITE: Record<Side, Side> = {
  left: 'right',
  right: 'left',
  above: 'below',
  below: 'above',
}

/** The unit sheet direction of each axis side. A diagonal has none: an
 *  isometric view is placed freely, not along a line from its parent. */
const SIDE_DIRECTION: Record<Side, [number, number]> = {
  right: [1, 0],
  left: [-1, 0],
  above: [0, 1],
  below: [0, -1],
}

/** The unit sheet direction of an axis side, or null for a diagonal. */
export function axisSideDirection(side: ProjectedSide): [number, number] | null {
  return side in SIDE_DIRECTION ? SIDE_DIRECTION[side as Side] : null
}

export function effectiveProjection(doc: DrawingDoc): ProjectionAngle {
  return doc.projection ?? 'first_angle'
}

/** The sheet side a view seen from an axis side appears on: the opposite one
 *  in first angle. */
function sheetSideOfFrom(angle: ProjectionAngle, from: Side): Side {
  return angle === 'third_angle' ? from : SIDE_OPPOSITE[from]
}

/** A projected or section view's centre relative to its parent's. An isometric
 *  view stores it; an aligned view derives it from its offset. Null when the
 *  stored placement is not the one its side takes. */
function shiftFromParent(
  doc: DrawingDoc,
  view: { from: ProjectedSide; offset?: number; shift?: [number, number] },
): [number, number] | null {
  if (axisSideDirection(view.from) === null) return view.shift ?? null
  if (view.offset === undefined) return null
  const [dx, dy] = SIDE_DIRECTION[sheetSideOfFrom(effectiveProjection(doc), view.from as Side)]
  return [dx * view.offset, dy * view.offset]
}

export type DrawingViewFeature = Extract<
  DrawingFeature,
  { kind: 'base_view' | 'projected_view' | 'section_view' | 'detail_view' }
>

export function isView(feature: DrawingFeature): feature is DrawingViewFeature {
  return feature.kind === 'base_view'
    || feature.kind === 'projected_view'
    || feature.kind === 'section_view'
    || feature.kind === 'detail_view'
}

export type LocalCutFeature = Extract<DrawingFeature, { kind: 'local_cut' }>

export function localCutsOf(doc: DrawingDoc): LocalCutFeature[] {
  return doc.features.filter((feature): feature is LocalCutFeature => feature.kind === 'local_cut')
}

/** Whether a section or a local cut can cut this view: a section shows a cut
 *  already, and a detail only repeats its parent. */
export function takesCut(doc: DrawingDoc, viewId: string): boolean {
  const kind = featureById(doc, viewId)?.kind
  return kind === 'base_view' || kind === 'projected_view'
}

export function viewFeatures(doc: DrawingDoc): DrawingViewFeature[] {
  return doc.features.filter(isView)
}

/** A stored reference's bare id; `@` is the document spelling, not identity. */
export function bareRef(id: string): string {
  return id.startsWith('@') ? id.slice(1) : id
}

/** The stored `from` the parent already uses, or null. */
export function takenFrom(doc: DrawingDoc, parentId: string): Set<ProjectedSide> {
  const parent = bareRef(parentId)
  const out = new Set<ProjectedSide>()
  for (const feature of doc.features) {
    if (feature.kind === 'projected_view' && bareRef(feature.projected_view.parent) === parent) {
      out.add(feature.projected_view.from)
    }
  }
  return out
}

/** The human name of every drawing feature kind, keyed by the generated union
 *  so a new kind fails the type check until it is named here. */
export const DRAWING_FEATURE_KIND_NAMES: Record<DrawingFeature['kind'], string> = {
  sheet: 'Sheet',
  base_view: 'Base view',
  projected_view: 'Projected view',
  section_view: 'Section view',
  detail_view: 'Detail view',
  local_cut: 'Local cut',
  note: 'Note',
  text: 'Text',
  dimension: 'Dimension',
  centre_mark: 'Centre mark',
}

export function featureKindName(feature: DrawingFeature): string {
  return DRAWING_FEATURE_KIND_NAMES[feature.kind]
}

/** A feature's display name: its authored label, else its kind and 1-based
 *  ordinal among the same kind, the Rust label rule the tree and dialogs read. */
export function featureLabel(doc: DrawingDoc, feature: DrawingFeature): string {
  if (typeof feature.label === 'string' && feature.label.trim() !== '') return feature.label
  const kind = featureKindName(feature)
  let ordinal = 0
  for (const other of doc.features) {
    if (other.kind !== feature.kind) continue
    ordinal++
    if (other.id === feature.id) break
  }
  return `${kind} ${ordinal}`
}

export function featureById(doc: DrawingDoc, id: string): DrawingFeature | undefined {
  const bare = bareRef(id)
  return doc.features.find(feature => feature.id === bare)
}

export function sheetFeatures(doc: DrawingDoc): Extract<DrawingFeature, { kind: 'sheet' }>[] {
  return doc.features.filter((feature): feature is Extract<DrawingFeature, { kind: 'sheet' }> =>
    feature.kind === 'sheet')
}

/** The active sheet: the requested one when it still exists, else the first. */
export function resolveActiveSheet(
  doc: DrawingDoc,
  activeId: string | null,
): Extract<DrawingFeature, { kind: 'sheet' }> | undefined {
  const sheets = sheetFeatures(doc)
  return sheets.find(sheet => sheet.id === activeId) ?? sheets[0]
}

/** The sheet a view sits on. Base and detail views store it; projected and
 *  section views inherit it through their parent chain. */
export function sheetOfView(doc: DrawingDoc, viewId: string, depth = 0): string | null {
  if (depth > 64) return null
  const feature = featureById(doc, viewId)
  if (!feature) return null
  if (feature.kind === 'base_view') return bareRef(feature.base_view.sheet)
  if (feature.kind === 'detail_view') return bareRef(feature.detail_view.sheet)
  const parent = viewParent(feature)
  return parent === null ? null : sheetOfView(doc, parent, depth + 1)
}

/** The sheet a feature belongs to, for tree selection: a sheet names itself,
 *  a view its sheet, a note or dimension the sheet of its target. */
export function sheetOfFeature(doc: DrawingDoc, featureId: string): string | null {
  const feature = featureById(doc, featureId)
  if (!feature) return null
  switch (feature.kind) {
    case 'sheet': return feature.id
    case 'note':
    case 'text': {
      const target = textItemTarget(feature)
      return textItemOnSheet(feature) ? bareRef(target) : sheetOfView(doc, target)
    }
    case 'dimension': return sheetOfView(doc, dimensionView(feature))
    case 'centre_mark': return sheetOfView(doc, centreMarkView(feature))
    case 'local_cut': return sheetOfView(doc, feature.local_cut.view)
    default: return sheetOfView(doc, feature.id)
  }
}

/** One sheet's render groups: its frame plus each of its views' geometry, notes
 *  and dimensions. Groups of other sheets are dropped so one canvas draws one
 *  page and a pick cannot reach a hidden sheet. */
export function groupsForSheet<T extends { key: string }>(
  doc: DrawingDoc,
  groups: readonly T[],
  sheetId: string | null,
): T[] {
  if (sheetId === null) return []
  const views = new Set(
    viewFeatures(doc)
      .filter(view => sheetOfView(doc, view.id) === sheetId)
      .map(view => view.id),
  )
  return groups.filter(group => {
    if (group.key === `sheet:${sheetId}`) return true
    const prefix = group.key.startsWith('view:')
      ? 'view:'
      : group.key.startsWith('annotations:')
        ? 'annotations:'
        : group.key.startsWith('dimensions:')
          ? 'dimensions:'
          : null
    return prefix !== null && views.has(group.key.slice(prefix.length))
  })
}

export function notesOf(doc: DrawingDoc): Extract<DrawingFeature, { kind: 'note' }>[] {
  return doc.features.filter((feature): feature is Extract<DrawingFeature, { kind: 'note' }> =>
    feature.kind === 'note')
}

export function dimensionsOf(doc: DrawingDoc): Extract<DrawingFeature, { kind: 'dimension' }>[] {
  return doc.features.filter((feature): feature is Extract<DrawingFeature, { kind: 'dimension' }> =>
    feature.kind === 'dimension')
}

/** The view a dimension annotates. */
export function dimensionView(dimension: Extract<DrawingFeature, { kind: 'dimension' }>): string {
  return bareRef(dimension.dimension.view)
}

export function centreMarksOf(doc: DrawingDoc): Extract<DrawingFeature, { kind: 'centre_mark' }>[] {
  return doc.features.filter((feature): feature is Extract<DrawingFeature, { kind: 'centre_mark' }> =>
    feature.kind === 'centre_mark')
}

/** The view a centre mark annotates. */
export function centreMarkView(mark: Extract<DrawingFeature, { kind: 'centre_mark' }>): string {
  return bareRef(mark.centre_mark.view)
}

/** A note or a text: the two kinds that are words placed on a sheet or view. */
export type TextItemFeature = Extract<DrawingFeature, { kind: 'note' | 'text' }>

export function isTextItem(feature: DrawingFeature): feature is TextItemFeature {
  return feature.kind === 'note' || feature.kind === 'text'
}

export function textItemsOf(doc: DrawingDoc): TextItemFeature[] {
  return doc.features.filter(isTextItem)
}

/** The part a note and a text share: the attachment, the place and the words. */
export function textItemDef(item: TextItemFeature): Pick<NoteDef, 'attach' | 'at' | 'text'> {
  return item.kind === 'note' ? item.note : item.text
}

/** The attachment target id (sheet or view) of a note or a text. */
export function textItemTarget(item: TextItemFeature): string {
  const { attach } = textItemDef(item)
  return 'sheet' in attach ? attach.sheet : attach.view
}

export function textItemOnSheet(item: TextItemFeature): boolean {
  return 'sheet' in textItemDef(item).attach
}

/** The mutation that sets a note's or a text's words or place. */
export function setTextItemField(
  item: TextItemFeature,
  change: { field: 'text'; value: string } | { field: 'at'; value: [number, number] },
): DrawingMutation {
  const target = `@${item.id}`
  return item.kind === 'note'
    ? { type: 'set_note_field', target, ...change }
    : { type: 'set_text_field', target, ...change }
}

/** The human label for an anchor target, never the raw minted query. */
export function anchorElementLabel(anchor: Anchor): string {
  const role = anchor.role
  if (typeof role === 'string') {
    switch (role) {
      case 'whole':
      case 'start':
      case 'end':
      case 'mid':
        return 'Edge'
      case 'center':
        return 'Circle'
      case 'vertex':
        return 'Vertex'
      case 'axis':
        return 'Centre line'
      case 'knurl':
        return 'Knurl'
      default:
        return 'Element'
    }
  }
  if ('outline' in role) return 'Outline'
  if ('section_edge' in role) return 'Section edge'
  if ('thread' in role) return 'Thread'
  return 'Element'
}

export function viewParent(feature: DrawingFeature): string | null {
  switch (feature.kind) {
    case 'projected_view': return feature.projected_view.parent
    case 'section_view': return feature.section_view.parent
    case 'detail_view': return feature.detail_view.parent
    default: return null
  }
}

/** The base view a view descends from through projected, section and detail
 *  parents (itself for a base view): the TS twin of Rust `root_base_view`.
 *  Null for a non-view, a dangling parent or a parent cycle. */
export function rootBaseView(
  doc: DrawingDoc,
  viewId: string,
): Extract<DrawingFeature, { kind: 'base_view' }> | null {
  let current = bareRef(viewId)
  const seen = new Set<string>()
  for (;;) {
    if (seen.has(current)) return null
    seen.add(current)
    const feature = featureById(doc, current)
    if (!feature) return null
    if (feature.kind === 'base_view') return feature
    const parent = viewParent(feature)
    if (parent === null) return null
    current = bareRef(parent)
  }
}

export const PROJECTED_VIEW_PICK_PROMPT = 'Click a view to project from'
export const NO_BASE_VIEW_TO_PROJECT = 'this view has no base view to project from'
export const BASE_VIEW_ON_OTHER_SHEET = 'its base view is on another sheet'

/**
 * The base view a Projected View placement starts from when the user picks
 * `viewId` on the sheet `sheetId`: the root base view of whatever was picked,
 * since a projected view only ever projects from a base view. A base view on
 * another sheet is refused, because the new view would land on that sheet and
 * not where the user places it (a detail view can sit on another sheet than
 * its base view).
 */
export function projectionParent(
  doc: DrawingDoc,
  viewId: string,
  sheetId: string | null,
): { ok: true; parent: string } | { ok: false; message: string } {
  const base = rootBaseView(doc, viewId)
  if (base === null) return { ok: false, message: NO_BASE_VIEW_TO_PROJECT }
  if (sheetId !== null && bareRef(base.base_view.sheet) !== sheetId) {
    return { ok: false, message: BASE_VIEW_ON_OTHER_SHEET }
  }
  return { ok: true, parent: base.id }
}

/** The base view whose document a view draws, or a local cut opens. */
export function sourceBaseView(doc: DrawingDoc, id: string): ReturnType<typeof rootBaseView> {
  const feature = featureById(doc, id)
  return rootBaseView(doc, feature?.kind === 'local_cut' ? feature.local_cut.view : id)
}

/** The document a view draws, or a local cut opens. */
export function sourceOfView(doc: DrawingDoc, id: string): string | null {
  return sourceBaseView(doc, id)?.base_view.source.doc_id ?? null
}

/** True when `id` is `ancestor` or one of its projected descendants. */
export function isFeatureOrDescendant(doc: DrawingDoc, id: string, ancestor: string): boolean {
  let current: string | null = bareRef(id)
  const target = bareRef(ancestor)
  for (let depth = 0; depth < 64 && current !== null; depth++) {
    if (current === target) return true
    const feature = featureById(doc, current)
    if (!feature) return false
    const parent = viewParent(feature)
    if (parent === null) return false
    current = bareRef(parent)
  }
  return false
}

/** A view's placement centre in sheet millimetres. A projected view and a
 *  section in line derive from their parent and the effective angle; a base
 *  view, a detail and a section placed freely store it. */
export function viewPlacement(doc: DrawingDoc, viewId: string, depth = 0): [number, number] | null {
  if (depth > 64) return null
  const feature = featureById(doc, viewId)
  if (!feature) return null
  if (feature.kind === 'base_view') return feature.base_view.at
  if (feature.kind === 'detail_view') return feature.detail_view.at
  if (feature.kind === 'section_view' && feature.section_view.at) return feature.section_view.at
  const view = feature.kind === 'projected_view'
    ? feature.projected_view
    : feature.kind === 'section_view' ? feature.section_view : null
  if (view === null) return null
  const parent = viewPlacement(doc, bareRef(view.parent), depth + 1)
  const shift = shiftFromParent(doc, view)
  if (parent === null || shift === null) return null
  return [parent[0] + shift[0], parent[1] + shift[1]]
}


