// The visibility eye is a per-kind decision: only reference geometry owns a
// drawable overlay. A body is shown from the Parts card, and a feature row is
// build history, so every other kind records why it has no eye instead of
// carrying a control that can only dim its own row.
//
// The table is the one predicate the tree and the context menu read; the body
// renderer no longer takes a feature visibility axis at all (`part_style` is the
// body axis). The `Record<FeatureKind, ...>` tether and the coverage test keep a
// new schema kind from arriving without a decision.
import type { FeatureKind } from '@/types/cad'

export interface FeatureVisibilityRule {
  // Whether the tree row offers the eye.
  toggle: boolean
  // Why a kind has no eye. Required when toggle is false, so an exclusion can
  // never be an undocumented table edit.
  reason?: string
}

// A body producer's row is history; the body's own eye lives on the Parts card.
const PART_REASON = 'a body is shown from the Parts card, not its feature row: a feature is build history and owns no overlay'

export const FEATURE_VISIBILITY_BY_KIND = {
  // The origin is the world datum: sketches and mates pin to it, and the
  // viewport guarantees its triad is drawn in every mode on top of everything
  // (OriginMarker). `applySetFeatureVisibility` would technically hide it, and
  // that is exactly why the rule lives here: the tree must not offer a control
  // that breaks the always-drawn datum guarantee, and hiding it would reveal
  // nothing anyway.
  origin: {
    toggle: false,
    reason: 'the origin is the world datum every sketch and mate pins to, and the viewport guarantees its triad is drawn in every mode on top of everything; a tree eye would break that guarantee and hiding it reveals nothing',
  },
  sketch: { toggle: true },
  plane: { toggle: true },
  helix: { toggle: true },
  extrude: { toggle: false, reason: PART_REASON },
  revolve: { toggle: false, reason: PART_REASON },
  sweep: { toggle: false, reason: PART_REASON },
  wrap: { toggle: false, reason: PART_REASON },
  fillet: { toggle: false, reason: PART_REASON },
  chamfer: { toggle: false, reason: PART_REASON },
  shell: { toggle: false, reason: PART_REASON },
  move_face: { toggle: false, reason: PART_REASON },
  delete_face: { toggle: false, reason: PART_REASON },
  boolean: { toggle: false, reason: PART_REASON },
  linear_pattern: { toggle: false, reason: PART_REASON },
  circular_pattern: { toggle: false, reason: PART_REASON },
  curve_pattern: { toggle: false, reason: PART_REASON },
  instance_pattern: { toggle: false, reason: PART_REASON },
  derive_part: { toggle: false, reason: PART_REASON },
  delete_body: { toggle: false, reason: PART_REASON },
  hole: { toggle: false, reason: PART_REASON },
  surface_mark: {
    toggle: false,
    reason: 'a surface mark changes no geometry; its mark shades the faces it names and the body keeps its own eye',
  },
  transform: { toggle: false, reason: PART_REASON },
  mirror: { toggle: false, reason: PART_REASON },
  split: { toggle: false, reason: PART_REASON },
  // An expression is a value, not a shape: its row has no overlay to show.
  variable: {
    toggle: false,
    reason: 'an expression draws no geometry; it is a value the features read, not a shape',
  },
  import_step: { toggle: false, reason: PART_REASON },
  // Convert builds no geometry of its own; the body it tracks stays visible
  // and its own visibility is the body's rule, so a row eye would toggle
  // nothing.
  sheet_metal_start: {
    toggle: false,
    reason: 'Convert only tracks the body it names; the body keeps its own visibility and the row has no geometry to hide',
  },
  sheet_edge_flange: { toggle: false, reason: PART_REASON },
  sheet_bend: { toggle: false, reason: PART_REASON },
  // End removes the sheet state from the body, not its visibility: the body it
  // ends keeps the visibility it had, so a row eye would toggle nothing.
  sheet_metal_end: {
    toggle: false,
    reason: 'End leaves sheet mode only; the body keeps its own visibility and the row has no geometry to hide',
  },
} as const satisfies Record<FeatureKind, FeatureVisibilityRule>

/** Whether a tree row of `kind` offers the visibility toggle. Own-property
 *  lookup, so a stray kind like `constructor` reads as no decision rather than
 *  a prototype member. */
export function hasFeatureVisibilityToggle(kind: string | undefined): boolean {
  if (kind === undefined) return false
  if (!Object.prototype.hasOwnProperty.call(FEATURE_VISIBILITY_BY_KIND, kind)) return false
  return FEATURE_VISIBILITY_BY_KIND[kind as FeatureKind].toggle
}
