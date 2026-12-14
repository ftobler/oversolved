// Which things a Hide/Show right-click acts on, resolved from the selection.
//
// The rule is the one the freeze-projection items already follow: when the
// right-clicked item is part of the selection the verb acts on the whole
// selection, otherwise on the clicked item alone. A bare viewport right-click
// (no pick under the pointer) has no item of its own, so it acts on the
// selection.
//
// Every selected id maps to the one thing that carries a visibility flag: a
// part for a body, face, edge or vertex pick (and for the parts a body-producing
// row made), or the reference feature itself for a row with an eye (a sketch, a
// plane, a helix). Anything else (a sketch entity, a constraint, a body the
// solve no longer has) contributes nothing.
//
// The result is already narrowed to the targets that differ from the state the
// clicked item asks for. A mixed selection therefore ends uniform in one
// command, and the item's count is the number of writes, not the number of ids.

import type { PartFeature, PartResult } from '@/types/cad'
import { hasFeatureVisibilityToggle } from '@/components/layout/featureVisibilityKinds'
import {
  contextTargetIds, featureOfSelectionId, partIdsOfSelectionId,
} from '@/pages/selectionTargets'

export interface VisibilityTargets {
  // Part ids to write, deduplicated, in selection order.
  parts: string[]
  // Reference-feature ids to write, deduplicated, in selection order.
  features: string[]
  // Whether the clicked item itself is visible. The menu word follows it: Hide
  // when it shows, Show when it is hidden, and the command sets that one state.
  clickedVisible: boolean
}

export interface VisibilityTargetsInput {
  // The current normal selection.
  selection: ReadonlySet<string>
  // The item the right-click names, as a selection id (`@feat`, `@body_...`,
  // `?query`, `face:...`), or null for a bare viewport right-click.
  clickedSelectionId: string | null
  features: readonly PartFeature[]
  // The solved parts: the only proof a part id names something drawable.
  parts: Record<string, PartResult> | null | undefined
  // The drawn reference-feature set (a suppressed row reads its stored flag
  // instead, exactly as the tree eye does).
  visibleFeatures: ReadonlySet<string>
  // Part visibility as the list reads it: undefined means nothing is hidden.
  visibleParts: ReadonlySet<string> | undefined
}

function partShown(partId: string, visibleParts: ReadonlySet<string> | undefined): boolean {
  return visibleParts === undefined || visibleParts.has(partId)
}

// A suppressed feature is absent from the drawn set by rule, so its eye reads
// the stored flag: it is the state that takes effect again once unsuppressed.
function featureShown(feature: PartFeature, visibleFeatures: ReadonlySet<string>): boolean {
  return feature.suppressed === true ? feature.visible !== false : visibleFeatures.has(feature.id)
}

export function resolveVisibilityTargets(input: VisibilityTargetsInput): VisibilityTargets {
  const clicked = input.clickedSelectionId
  // A clicked item outside the selection does not act on the selection, which
  // is the usual desktop rule; a bare right-click has no item to exclude.
  const candidates = contextTargetIds(input.selection, clicked)

  const partIds: string[] = []
  const featureIds: string[] = []
  for (const id of candidates) {
    const feature = featureOfSelectionId(id, input.features)
    if (feature && hasFeatureVisibilityToggle(feature.kind)) {
      if (!featureIds.includes(feature.id)) featureIds.push(feature.id)
      continue
    }
    for (const partId of partIdsOfSelectionId(id, input.features, input.parts)) {
      if (!partIds.includes(partId)) partIds.push(partId)
    }
  }

  // The verb follows the clicked item. Empty space is never hidden, so a bare
  // right-click reads Hide.
  let clickedVisible = true
  if (clicked !== null) {
    const feature = featureOfSelectionId(clicked, input.features)
    if (feature && hasFeatureVisibilityToggle(feature.kind)) {
      clickedVisible = featureShown(feature, input.visibleFeatures)
    } else {
      const [partId] = partIdsOfSelectionId(clicked, input.features, input.parts)
      if (partId !== undefined) clickedVisible = partShown(partId, input.visibleParts)
    }
  }
  const wantVisible = !clickedVisible

  return {
    parts: partIds.filter(partId => partShown(partId, input.visibleParts) !== wantVisible),
    features: featureIds.filter((featureId) => {
      const feature = featureOfSelectionId(`@${featureId}`, input.features)
      return feature !== undefined && featureShown(feature, input.visibleFeatures) !== wantVisible
    }),
    clickedVisible,
  }
}
