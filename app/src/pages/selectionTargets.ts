// What a row menu's bulk verbs act on, resolved from the selection.
//
// The rule is the one `hide-acts-on-selection` set for Hide/Show: when the
// right-clicked item is part of the selection the verb acts on the whole
// selection, otherwise on that item alone. A bare viewport right-click names no
// item, so it acts on the selection.
//
// Every resolver answers with the row set its verb acts on, narrowed by that
// verb's own skip rule: Hide/Show and Suppress drop targets already in the
// wanted state, Delete counts the writes it will make, Color resolves the parts
// it will write. A verb whose set is empty is greyed in its fixed slot rather
// than dropped. The page resolves these (it owns the stores and the solve) so
// `buildContextMenu` stays store-free, the same split `visibilityTargets` uses.

import type { PartFeature, PartResult } from '@/types/cad'
import { builtinSelectionId } from '@/components/Geometry3D/utils'
import { BUILTIN_FEATURE_DEFAULTS } from '@/utils/builtins'
import { faceSelectionQuery } from '@/utils/query/faceSelection'
import { partIdsOfPick } from '@/utils/query/partIdOfPick'
import { isWholePartSelectionId, stripSelectionWrapper } from '@/utils/query/selectionId'

// The noun a bulk verb's count reads with. A mixed set is "items"; a set of one
// kind says which, because "Suppress 3 features" tells the user more than
// "Suppress 3 items" does.
export type TargetNoun = 'feature' | 'part' | 'item'

// The selection ids one menu verb acts on. A null clicked id is a bare
// viewport right-click, which has no item of its own and acts on the selection.
export function contextTargetIds(
  selection: ReadonlySet<string>,
  clickedSelectionId: string | null,
): string[] {
  return clickedSelectionId === null || selection.has(clickedSelectionId)
    ? [...selection]
    : [clickedSelectionId]
}

// The feature a selection id names. An authored row is named `@<id>`; a built-in
// plane or the origin is named by the fixed query id, which differs from its
// feature id (`@builtin_plane_top` is `Top`). A geometry pick names no feature.
export function featureOfSelectionId(
  selectionId: string,
  features: readonly PartFeature[],
): PartFeature | undefined {
  if (!selectionId.startsWith('@')) return undefined
  const direct = selectionId.slice(1)
  const authored = features.find(feature => feature.id === direct)
  if (authored) return authored
  const builtIn = BUILTIN_FEATURE_DEFAULTS.find(feature => builtinSelectionId(feature.id) === selectionId)
  if (!builtIn) return undefined
  return features.find(feature => feature.id === builtIn.id) ?? builtIn
}

// A pick's part ref. The parts list names a row `body:<id>` while the selection
// stores `@<id>`, and a face or edge pick may carry an owner wrapper; both are
// normalized to the query form the shared resolver understands.
export function partRefOf(selectionId: string): string {
  if (selectionId.startsWith('body:')) return `@${selectionId.slice('body:'.length)}`
  return stripSelectionWrapper(selectionId)
}

// The parts a selection id stands for: a part pick names its part, a feature row
// names the parts it made (a body producer owns no visibility of its own), and
// a sketch or constraint pick names none.
export function partIdsOfSelectionId(
  selectionId: string,
  features: readonly PartFeature[],
  parts: Record<string, PartResult> | null | undefined,
): string[] {
  const feature = featureOfSelectionId(selectionId, features)
  if (feature) return partIdsOfPick(`@${feature.id}`, parts)
  if (selectionId.startsWith('entity:') || selectionId.startsWith('vertex:')
    || selectionId.startsWith('constraint:')) {
    return []
  }
  return partIdsOfPick(partRefOf(selectionId), parts)
}

export interface SuppressionTargets {
  // Authored features to write, deduplicated, in selection order.
  featureIds: string[]
  // The state the clicked row shows. The verb sets the opposite, the same way
  // Hide/Show follows the clicked item.
  clickedSuppressed: boolean
}

export interface SuppressionTargetsInput {
  selection: ReadonlySet<string>
  clickedSelectionId: string | null
  features: readonly PartFeature[]
  builtInIds: ReadonlySet<string>
  // The sketch under edit. Suppressing it would leave its editor pinned to a
  // feature the next build skips, so it is never a target.
  activeSketchFeatureId: string | undefined
}

// Suppress/Unsuppress over the resolved target set. The clicked row still
// decides the verb, so the item stays greyed when that row carries no
// suppression of its own (a built-in, a part, the open sketch), even when the
// rest of the selection would be suppressible.
export function resolveSuppressionTargets(input: SuppressionTargetsInput): SuppressionTargets {
  const clickedFeature = input.clickedSelectionId === null
    ? undefined
    : featureOfSelectionId(input.clickedSelectionId, input.features)
  const manageable = clickedFeature !== undefined
    && !input.builtInIds.has(clickedFeature.id)
    && clickedFeature.id !== input.activeSketchFeatureId
  if (!manageable) return { featureIds: [], clickedSuppressed: false }

  const clickedSuppressed = clickedFeature.suppressed === true
  const featureIds: string[] = []
  for (const id of contextTargetIds(input.selection, input.clickedSelectionId)) {
    const feature = featureOfSelectionId(id, input.features)
    if (!feature || !id.startsWith('@')) continue
    if (input.builtInIds.has(feature.id)) continue
    if (feature.id === input.activeSketchFeatureId) continue
    // Already in the wanted state: a mixed selection ends uniform in one
    // command, and the count is the number of writes.
    if ((feature.suppressed === true) === !clickedSuppressed) continue
    if (!featureIds.includes(feature.id)) featureIds.push(feature.id)
  }
  return { featureIds, clickedSuppressed }
}

export interface ColorTargetsInput {
  selection: ReadonlySet<string>
  clickedSelectionId: string | null
  features: readonly PartFeature[]
  parts: Record<string, PartResult> | null | undefined
}

// The parts the color popover's Apply writes. Any row that resolves to a part
// contributes it, and a row that resolves to none (a plane, a sketch) is
// skipped, so a mixed selection colors the parts in it.
export function resolveColorTargets(input: ColorTargetsInput): string[] {
  const partIds: string[] = []
  for (const id of contextTargetIds(input.selection, input.clickedSelectionId)) {
    for (const partId of partIdsOfSelectionId(id, input.features, input.parts)) {
      if (!partIds.includes(partId)) partIds.push(partId)
    }
  }
  return partIds
}

export interface DeletePlan {
  // Authored features to delete, in target order.
  featureIds: string[]
  // Whole parts to remove with a delete_body, in target order. A part whose
  // creating feature is going in the same press is left out: it vanishes with
  // its generator, so a delete_body for it would name a body the final doc no
  // longer has.
  partIds: string[]
  // The face queries of the press. Every face pick folds into ONE delete-face
  // feature, so this list is one write however many faces it names.
  faceQueries: string[]
}

export interface DeleteTargetsInput {
  selection: ReadonlySet<string>
  clickedSelectionId: string | null
  features: readonly PartFeature[]
  parts: Record<string, PartResult> | null | undefined
}

// The one delete classifier: the menu's count and the page's mutations both
// read this plan, so the label can never promise a different set from the one
// the press removes. `handleDeleteSelectedFeatures` builds its parts, faces and
// feature deletes from these three lists in this order.
export function planDeleteTargets(
  ids: readonly string[],
  features: readonly PartFeature[],
  parts: Record<string, PartResult> | null | undefined,
): DeletePlan {
  const partIds = new Set(Object.keys(parts ?? {}))
  const knownFeatures = new Set(features.map(feature => feature.id))
  const deletingFeatures = new Set(
    ids
      .filter(id => id.startsWith('@') && !id.startsWith('@builtin_') && knownFeatures.has(id.slice(1)))
      .map(id => id.slice(1)),
  )
  const plan: DeletePlan = { featureIds: [], partIds: [], faceQueries: [] }
  for (const id of ids) {
    const faceQuery = faceSelectionQuery(id)
    if (faceQuery !== null) {
      plan.faceQueries.push(faceQuery)
      continue
    }
    if (!id.startsWith('@') || id.startsWith('@builtin_')) continue
    const ref = id.slice(1)
    if (partIds.has(ref) || isWholePartSelectionId(id)) {
      const creator = (parts ?? {})[ref]?.created_by
      if (creator && deletingFeatures.has(creator)) continue
      if (!plan.partIds.includes(ref)) plan.partIds.push(ref)
      continue
    }
    if (knownFeatures.has(ref) && !plan.featureIds.includes(ref)) plan.featureIds.push(ref)
  }
  return plan
}

export interface DeleteTargets {
  // What the Delete handler reads, in selection order. It keeps face picks and
  // sketch entities: the page's one Delete function folds a mixed press into a
  // single group, so dropping them here would silently lose half the press.
  ids: string[]
  // The removals the press will make, shared with the page so the count and the
  // mutations cannot disagree.
  plan: DeletePlan
  // How many writes the press makes, for the label and the greyed slot: one per
  // feature, one per part and one for the whole face group. Built-ins and ids
  // that name nothing (a part-primitive pick, a reference row with no part)
  // skip. This is the mutation count, not the selected-id count.
  removable: number
  // The count's noun, null when nothing is removable.
  noun: TargetNoun | null
}

// Delete over the resolved target set, counted from the shared plan.
export function resolveDeleteTargets(input: DeleteTargetsInput): DeleteTargets {
  const ids = contextTargetIds(input.selection, input.clickedSelectionId)
  const plan = planDeleteTargets(ids, input.features, input.parts)
  const removable = plan.featureIds.length + plan.partIds.length
    + (plan.faceQueries.length > 0 ? 1 : 0)
  const noun: TargetNoun | null = removable === 0
    ? null
    : plan.featureIds.length > 0 && plan.partIds.length === 0 && plan.faceQueries.length === 0
      ? 'feature'
      : plan.partIds.length > 0 && plan.featureIds.length === 0 && plan.faceQueries.length === 0
        ? 'part'
        : 'item'
  return { ids, plan, removable, noun }
}

// The label a counted bulk verb wears: the bare verb for one target, the count
// and its noun for several, the way "Hide 2 items" already reads.
export function countedLabel(verb: string, count: number, noun: TargetNoun): string {
  if (count <= 1) return verb
  return `${verb} ${count} ${noun === 'item' ? 'items' : `${noun}s`}`
}
