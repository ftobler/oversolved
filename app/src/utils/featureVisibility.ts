// Which sketch-class features the part editor draws.
//
// Only reference geometry (a sketch, a helix, a plane) and the origin read
// `visible`; on every other kind the flag is inert, because a body is hidden
// through `part_style` and a feature row is build history.
//
// A sketch a solid feature consumes is hidden: once the body exists its profile
// wires are clutter inside it. The hide is DERIVED from consumption here, never
// written into the document. It used to be a flag the profile pick wrote, and a
// document whose consumer arrived any other way (saved while auto-hide was off,
// 2026-06-13 to 2026-08-29, imported, hand-edited) kept drawing its sketch next
// to the body. Deriving it also means a sketch no feature consumes any more
// (profile un-picked, consumer deleted) comes back on its own.
//
// A helix is sketch-class reference geometry: a helix picked as a sweep path is
// consumed and hidden exactly like a sketch path, and drawn while its consumer's
// editor is open so the path stays pickable.
//
// The auto-hide is a one-shot per sketch-class feature: when the user shows a
// consumed one the show stamps `auto_hidden` (yamlMutations/featureAdmin), and from
// then on the `visible` flag alone decides, however many features consume it.
//
// Pure on purpose: the viewport only reads the resulting id set, so the rule is
// tested without mounting it.

import type { PartFeature } from '@/types/cad'
import { allConsumedSketchIds, consumedSketchIds } from '@/utils/query/consumedSketches'
import { isSketchClassFeature } from '@/utils/sketchClass'

/**
 * Whether `feature` is one of the reference planes the bulk plane toggle works
 * on. It lives here so the toggle, the first-sketch hide, and the plane-pick
 * display rule all read one target set. A builtin id counts even if a document
 * mistyped its kind: the id is what the viewport draws a reference plane for.
 * The origin is not a plane and stays out.
 */
export function isPlaneVisibilityTarget(feature: PartFeature): boolean {
  if (feature.id === 'Origin') return false
  if (feature.kind === 'plane') return true
  return feature.id === 'Top' || feature.id === 'Front' || feature.id === 'Right'
}

/**
 * Whether `feature` owns a drawable overlay, which is what the `visible` flag
 * still means. Reference geometry does (a sketch, a helix, a plane), and the
 * origin keeps it because View options owns that row. Every other kind is build
 * history: a legacy `visible: false` left on it is inert, so no stale flag can
 * dictate a display state the UI cannot undo. The tree's suppressed-row eye
 * reads this same rule, so the render set and the row cannot disagree.
 */
export function ownsVisibilityOverlay(feature: PartFeature): boolean {
  return isSketchClassFeature(feature) || isPlaneVisibilityTarget(feature) || feature.kind === 'origin'
}

/** Whether the document itself shows `feature`, before any editor override. */
function shownInDoc(feature: PartFeature, consumed: ReadonlySet<string>): boolean {
  // Suppression is a hard skip, not a hide: the solver never produced this
  // feature's geometry, so there is nothing to draw even if the eye is on.
  if (feature.suppressed === true) return false
  // Only an overlay owner reads the flag. A feature with no overlay is always
  // "shown" here, which keeps a stale solid flag out of the render list and the
  // tree's dimming.
  if (!ownsVisibilityOverlay(feature)) return true
  if (feature.visible === false) return false
  // Consumed, and the user has not shown it since: the auto-hide applies. Only
  // a sketch-class feature carries the one-shot flag; for anything else it can
  // never be spent.
  const autoHiddenSpent = isSketchClassFeature(feature) && feature.auto_hidden === true
  return !(consumed.has(feature.id) && !autoHiddenSpent)
}

/**
 * The ids the document shows, with no editor open. The bulk sketch/plane
 * toggle asks here too, so "is anything visible" means what the user sees.
 */
export function docVisibleFeatureIds(features: PartFeature[]): Set<string> {
  const consumed = allConsumedSketchIds(features)
  return new Set(features.filter(f => shownInDoc(f, consumed)).map(f => f.id))
}

export interface EditVisibility {
  // The feature whose editor is open, if any.
  editingFeatureId?: string | null
  // Ids the open edit forces on screen (the sketch being edited).
  forcedVisible?: Iterable<string>
  // A sketch's plane pick field is armed. The first sketch hides the reference
  // planes by a document write, but picking a plane for a later sketch (or a
  // re-pick) needs them drawn: a hidden plane has no geometry to click. Derived
  // here, never written, so the field closing puts them straight back.
  planePickArmed?: boolean
}

/** The hidden built-in planes the selection keeps on screen while selected.
 *
 * Display only: the document flag and `visibleFeatureIds` stay untouched, so
 * the tree eye, Hide/Show and the context menu keep reading the plane as
 * hidden. Only Front, Top and Right are covered; the Origin is not a plane and
 * a suppressed feature is never drawn. `selectedIds` are the selection ids the
 * viewport uses (`@builtin_plane_front` and so on), whether they came from
 * `normalSelection` or the open feature's edit references. */
export function hiddenSelectedBuiltinPlanes(
  features: readonly PartFeature[],
  selectedIds: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>()
  for (const [id, selectionId] of [
    ['Front', '@builtin_plane_front'],
    ['Top', '@builtin_plane_top'],
    ['Right', '@builtin_plane_right'],
  ] as const) {
    const feature = features.find(f => f.id === id)
    if (!feature || feature.suppressed === true) continue
    if (feature.visible !== false) continue
    if (selectedIds.has(selectionId)) out.add(id)
  }
  return out
}

/**
 * The ids the part editor draws. On top of the document rule, an open editor
 * keeps its own geometry on screen: the sketch being edited, and the
 * sketch-class features the open consumer picks its profile or path from. The
 * latter is a deliberate choice: while an extrude's editor is open its profile
 * sketch stays drawn so the next profile pick from the same sketch is still
 * possible and the picked region stays visible as the selection; while a
 * sweep's editor is open its helix path stays pickable the same way. It is
 * hidden again the moment the editor closes, whether by OK or Cancel.
 */
export function visibleFeatureIds(features: PartFeature[], edit: EditVisibility = {}): Set<string> {
  const out = docVisibleFeatureIds(features)
  if (edit.planePickArmed) {
    for (const feature of features) {
      if (isPlaneVisibilityTarget(feature)) out.add(feature.id)
    }
  }
  for (const id of edit.forcedVisible ?? []) out.add(id)
  const edited = edit.editingFeatureId ? features.find(f => f.id === edit.editingFeatureId) : undefined
  if (edited) for (const id of consumedSketchIds(edited, features)) out.add(id)
  // No override may resurrect a suppressed feature. Filter once at the end so
  // forced visibility, a consumer's profile sketch and the armed plane pick all
  // meet the same rule, and every downstream reader of this set (render, picks,
  // snapping) sees it.
  for (const feature of features) {
    if (feature.suppressed === true) out.delete(feature.id)
  }
  return out
}
