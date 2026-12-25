// The drawing editor's selection model and pick-to-feature rule. Pure and
// React free so the click, hover, lasso and tree paths share one rule and can
// be tested without the canvas or the browser DOM.

import type { DrawingDoc, DrawingFeature } from '@/types/generated/drawing'
import type { DrawingPickInfo } from './engine'
import { rangeBetween } from '@/utils/core/rowRange'
import {
  bareRef,
  centreMarkView,
  dimensionView,
  featureById,
  isFeatureOrDescendant,
  isTextItem,
  isView,
  localCutsOf,
  rootBaseView,
  textItemTarget,
  viewFeatures,
  viewParent,
} from './viewModel'

export type DrawingSelection = readonly string[]

/** One selectable feature's sheet-space bounding box (x right, y up, mm). */
export interface SelectBox {
  id: string
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** A sheet-space region: the drawn selection rectangle, edges included. */
export interface SelectRegion {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function replace(target: string | readonly string[] | null): DrawingSelection {
  if (target === null) return []
  const ids = typeof target === 'string' ? [target] : target
  return [...new Set(ids)]
}

export function toggle(selection: DrawingSelection, id: string): DrawingSelection {
  return selection.includes(id)
    ? selection.filter(candidate => candidate !== id)
    : [...selection, id]
}

/**
 * Shift-click range: every feature from the anchor to the target in the tree's
 * drawn order, unioned with the current selection. The span itself is the
 * assembly editor's one range rule.
 */
export function range(
  selection: DrawingSelection,
  order: readonly string[],
  anchor: string | null,
  target: string,
): DrawingSelection {
  const span = rangeBetween(order, anchor ?? target, target)
  if (span.length === 0) return selection
  const chosen = new Set<string>(selection)
  for (const id of span) chosen.add(id)
  const ordered = order.filter(id => chosen.has(id))
  for (const id of selection) {
    if (!ordered.includes(id)) ordered.push(id)
  }
  return ordered
}

export function clear(): DrawingSelection {
  return []
}

/** The ids Rust's `delete_feature` cascade removes for one target: a sheet's
 *  base views and every view whose parent chain reaches them, a view's
 *  descendants, then the notes, texts, dimensions, centre marks and local cuts
 *  attached to that whole set. */
function removalSetFor(doc: DrawingDoc, id: string): Set<string> | null {
  const feature = featureById(doc, id)
  if (!feature) return null
  const removal = new Set<string>([feature.id])
  const addDescendants = (rootId: string) => {
    for (const view of viewFeatures(doc)) {
      if (view.id !== rootId && isFeatureOrDescendant(doc, view.id, rootId)) {
        removal.add(view.id)
      }
    }
  }
  if (feature.kind === 'sheet') {
    for (const candidate of doc.features) {
      if (candidate.kind !== 'base_view' || bareRef(candidate.base_view.sheet) !== feature.id) continue
      removal.add(candidate.id)
      addDescendants(candidate.id)
    }
  } else if (isView(feature)) {
    addDescendants(feature.id)
  }
  for (const candidate of doc.features) {
    if (isTextItem(candidate) && removal.has(bareRef(textItemTarget(candidate)))) {
      removal.add(candidate.id)
    }
  }
  for (const candidate of doc.features) {
    if (candidate.kind === 'dimension' && removal.has(bareRef(dimensionView(candidate)))) {
      removal.add(candidate.id)
    }
  }
  for (const candidate of doc.features) {
    if (candidate.kind === 'centre_mark' && removal.has(bareRef(centreMarkView(candidate)))) {
      removal.add(candidate.id)
    }
  }
  for (const cut of localCutsOf(doc)) {
    if (removal.has(bareRef(cut.local_cut.view))) removal.add(cut.id)
  }
  return removal
}

/**
 * The selected ids that must be named as delete targets: a selected feature
 * already removed by another selected feature's cascade (a view under a
 * selected sheet, a child view, its note or dimension) is dropped so one
 * cascade group never names a target twice.
 */
export function deleteRoots(doc: DrawingDoc, ids: readonly string[]): string[] {
  const unique = [...new Set(ids)]
  const removals = new Map(unique.map(id => [id, removalSetFor(doc, id)]))
  return unique.filter(id => {
    const bare = bareRef(id)
    if (removals.get(id) === null) return false
    for (const other of unique) {
      if (other === id) continue
      if (removals.get(other)?.has(bare)) return false
    }
    return true
  })
}

/** Every feature a delete of `roots` removes, its cascade included. */
export function deleteCascade(doc: DrawingDoc, roots: readonly string[]): Set<string> {
  const removal = new Set<string>()
  for (const id of roots) {
    const set = removalSetFor(doc, id)
    if (set === null) continue
    for (const member of set) removal.add(member)
  }
  return removal
}

/**
 * True when moving `ancestorId` carries `viewId` without its own move_view.
 * Projected and section views derive their placement from the parent chain;
 * a detail view is placed freely, and so is a section pulled out of line, so
 * they break the riding chain.
 */
function viewRidesAncestor(doc: DrawingDoc, viewId: string, ancestorId: string): boolean {
  const ancestor = bareRef(ancestorId)
  let current: string | null = bareRef(viewId)
  if (current === ancestor) return false
  for (let depth = 0; depth < 64; depth++) {
    const feature = featureById(doc, current)
    if (!feature || !isView(feature) || feature.kind === 'detail_view') return false
    if (feature.kind === 'section_view' && feature.section_view.at) return false
    const parent = viewParent(feature)
    if (parent === null) return false
    current = bareRef(parent)
    if (current === ancestor) return true
  }
  return false
}

/** The selected views that need their own move_view; a selected view carried
 *  by another selected view's move (even across an unselected intermediate
 *  projected view) is omitted. */
export function viewMoveRoots(doc: DrawingDoc, ids: readonly string[]): string[] {
  const selectedViews = ids
    .map(id => featureById(doc, id))
    .filter((feature): feature is DrawingFeature => feature !== undefined && isView(feature))
  return selectedViews
    .filter(feature => !selectedViews.some(other =>
      other.id !== feature.id && viewRidesAncestor(doc, feature.id, other.id)))
    .map(feature => feature.id)
}

/** Every view whose sheet placement moves when `roots` move: each root and the
 *  derived descendants that ride it, with freely placed details excluded. */
export function viewsMovedByRoots(doc: DrawingDoc, roots: readonly string[]): ReadonlySet<string> {
  const rootIds = roots.map(bareRef)
  const moved = new Set<string>()
  for (const view of viewFeatures(doc)) {
    if (rootIds.some(root => root === view.id || viewRidesAncestor(doc, view.id, root))) {
      moved.add(view.id)
    }
  }
  return moved
}

/** The views a drag of `viewId` outlines to show their association: the base
 *  view it descends from with everything projected, cut or detailed from it,
 *  plus the other moving roots. Riding is not the question here, so a freely
 *  placed detail view belongs to its family too. */
export function viewDragFamily(doc: DrawingDoc, viewId: string, roots: readonly string[]): string[] {
  const base = rootBaseView(doc, viewId)?.id ?? bareRef(viewId)
  const others = new Set(roots.map(bareRef))
  return viewFeatures(doc)
    .filter(view => others.has(view.id) || isFeatureOrDescendant(doc, view.id, base))
    .map(view => view.id)
}

/** Drop ids a delete or undo removed from the document. */
export function prune(doc: DrawingDoc, selection: DrawingSelection): DrawingSelection {
  const live = new Set(doc.features.map(feature => feature.id))
  const kept = selection.filter(id => live.has(id))
  return kept.length === selection.length ? selection : kept
}

/** A pick on a note's or a text's words, or on a note's leader tip. */
export function isTextPick(info: DrawingPickInfo): boolean {
  return info.kind === 'note' || info.kind === 'text' || info.kind === 'note_tip'
}

/**
 * The feature a pick stands for: a view primitive names its view, a note, text
 * or dimension names itself (a note's leader tip names the note), and the title
 * block names its sheet. Every click, menu and lasso resolves through this;
 * hover lights the picked element itself.
 */
export function targetOfPick(info: DrawingPickInfo | null | undefined): string | null {
  if (!info) return null
  if (isTextPick(info) || info.kind === 'dimension' || info.kind === 'centre_mark' || info.kind === 'title') {
    return info.feature ?? null
  }
  return info.view ?? info.feature ?? null
}

/**
 * Inclusive window select: a feature is selected only when its whole box lies
 * inside the region, boundary touching included. A box crossing the edge or
 * sitting outside is skipped.
 */
export function lassoSelect(
  boxes: readonly SelectBox[],
  region: SelectRegion,
): string[] {
  const minX = Math.min(region.minX, region.maxX)
  const maxX = Math.max(region.minX, region.maxX)
  const minY = Math.min(region.minY, region.maxY)
  const maxY = Math.max(region.minY, region.maxY)
  const picked: string[] = []
  for (const box of boxes) {
    if (
      box.minX >= minX
      && box.maxX <= maxX
      && box.minY >= minY
      && box.maxY <= maxY
    ) {
      picked.push(box.id)
    }
  }
  return picked
}
