// One hover/click decision for the assembly viewport, and the two framings that
// consume it.
//
// Hover and click used to resolve over different layer sets and each hand-split
// the gizmo handle off the top hit, agreeing only by coincidence (the gizmo
// capture gesture and layer priority). The part editor instead funnels both
// framings through one `computeHighlight`. This module is the assembly's
// equivalent decision half: both callers ask the same function what the pixel
// names, so a gizmo handle can never occlude an entity for one and not the
// other.
//
// Pure: no store, no three.js, no React.

import { FEATURE_HANDLE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME } from '@/picking'

export interface AssemblyHit {
  entityKey: string
  layer: string
}

export interface HitDecision {
  // The triad handle under the cursor, if it is the topmost hit.
  gizmoHandle: string | null
  // The section's arrow or tilt ring under the cursor, if it is the topmost hit.
  // Reported apart from the triad: grabbing it moves the cut, never the part.
  sectionHandle: string | null
  // The B-rep/builtin entity the pixel names, or null when a handle occludes it.
  // Hover and click resolve this identically today; both read it directly rather
  // than through two names, so a future divergence has to be authored here.
  entityKey: string | null
}

/**
 * The ONE decision. Both hover and click ask this, so they cannot disagree. A
 * handle outranks every entity (it is drawn on top), and when it wins the
 * entity key is null: the entity behind the handle must not be selectable even
 * if no gesture claimed the pointer-down.
 */
export function decideAssemblyHit(hits: readonly AssemblyHit[]): HitDecision {
  const first = hits[0]
  const decision: HitDecision = { gizmoHandle: null, sectionHandle: null, entityKey: null }
  if (!first) return decision
  if (first.layer === GIZMO_HANDLE_LAYER_NAME) return { ...decision, gizmoHandle: first.entityKey }
  if (first.layer === FEATURE_HANDLE_LAYER_NAME) return { ...decision, sectionHandle: first.entityKey }
  return { ...decision, entityKey: first.entityKey }
}

/** The hits that name geometry. The anchor resolver and the mate picker only
 *  know entity keys, so a drag affordance must never reach them. */
export function entityHitsOf<T extends AssemblyHit>(hits: readonly T[]): T[] {
  return hits.filter(h => h.layer !== GIZMO_HANDLE_LAYER_NAME && h.layer !== FEATURE_HANDLE_LAYER_NAME)
}

