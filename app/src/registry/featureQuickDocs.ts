// The one quick-doc text for every feature and editor: the edit card's About
// panel and the /docs Features page both read it. Plain strings instead of
// markup so either surface can render the same content without a shared parser.

export type QuickDocCategory = 'part' | 'assembly' | 'drawing'

export interface FeatureQuickDoc {
  // The human kind name, read as "About <label>".
  label: string
  category: QuickDocCategory
  summary: string
  steps: readonly string[]
  notes?: readonly string[]
}

export const QUICK_DOCS: Record<string, FeatureQuickDoc> = {
  wrap: {
    label: 'wrap',
    category: 'part',
    summary: 'Wraps a sketch footprint around a cylinder, cone, sphere or torus, raised or sunk by the height.',
    steps: [
      'Sketch the footprint on a plane tangent to the target.',
      'Project a circular edge of the target as a point (its centre is on the axis) and dimension the footprint to it.',
      'Pick the profile, then the cylinder, cone, sphere or torus face.',
      'Set the height and choose Add, Cut or New.',
    ],
    notes: [
      'Wraps about the face\'s axis (a sphere: its centre); lengths hold at the footprint\'s centre.',
      'The height raises an add or sinks a cut.',
      'The chip accepts sketch areas only; a picked part face or edge cannot be a profile here.',
    ],
  },
  mirror: {
    label: 'mirror',
    category: 'part',
    summary: 'Mirrors a whole part or earlier features across a plane, keeping or merging the reflection.',
    steps: [
      'Choose Subject: Part mirrors a whole part, Feature mirrors earlier features.',
      'For Part, pick the part and the mirror plane; for Feature, pick one or more source features, the target part and the mirror plane.',
      'Leave Keep Original or Merge on to keep the source body or fuse the reflection.',
    ],
    notes: [
      'Reflected in feature-log order; a feature source keeps its own copy.',
      'A feature mirror reapplies each source\'s own add or cut reflected inside the target part.',
      'Source features are picked from the tree or from a face they made; chip order is presentation only.',
      'Keep Original and Merge apply to a part mirror only.',
    ],
  },
  linear_pattern: {
    label: 'linear pattern',
    category: 'part',
    summary: 'Repeats a part or earlier features in one or two directions.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Choose Direction type, pick the direction, then set Count and Pitch (or the directive length or manual step).',
      'Optionally enable Centered, Invert, a second direction or Skip.',
    ],
    notes: [
      'Repeated in feature-log order; the earliest source heads the seed slot.',
      'Count includes the source\'s own slot: 2 makes one copy, 1 keeps only the original.',
      'Direction + Distance uses Pitch; Directive length uses the picked straight edge, cylinder or cone length; Manual uses Step X/Y/Z.',
      'Centered generates the reverse side too, so Count 2 makes three instances.',
      'Skip takes integers such as 2, 5 or -1, or a grid cell like 2:-1; instance 0 is the source and cannot be skipped.',
    ],
  },
  circular_pattern: {
    label: 'circular pattern',
    category: 'part',
    summary: 'Repeats a part or earlier features around an axis.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Pick the axis (an edge, face or plane), set Count and Angle.',
      'Choose Equal spacing, Invert axis, Centered or Skip as needed.',
    ],
    notes: [
      'Equal spacing treats Angle as the full sweep; with it off, Angle is the step between neighbours.',
      'Centered places copies on both sides of the seed.',
      'Sources repeat in feature-log order and the earliest heads the seed slot.',
      'Skip takes signed instance indices such as 2, 5 or 2:-1; the seed cannot be skipped.',
    ],
  },
  curve_pattern: {
    label: 'curve pattern',
    category: 'part',
    summary: 'Repeats a part or earlier features along a curve path.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Pick the path curves, set Count and choose Equal spacing or Distance.',
      'Choose Orientation: Tangential to curve, Normal to (pick a plane, flat face or straight edge) or Fixed.',
    ],
    notes: [
      'Equal spacing splits the path length: the last instance lands on an open path\'s end, while a closed path splits by Count. Distance is the arc length between neighbours.',
      'Tangential to curve follows a rotation-minimizing frame, so sign-changing curvature does not flip the copies.',
      'Fixed translates the copies without turning them.',
      'A path has a start, not a middle, so there is no Centered option.',
      'Skip takes signed instance indices or column:row entries; the seed cannot be skipped.',
    ],
  },
  instance_pattern: {
    label: 'instance pattern',
    category: 'part',
    summary: 'Places copies of a part or earlier features at picked target points, turning each copy onto its target normal.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Pick Points: one or more targets, where a sketch means every non-construction point in it.',
      'Pick a Reference point unless the source sketch holds exactly one point.',
      'Choose Orientation Normal or Fixed, optionally Flip normal, and fill Skip.',
    ],
    notes: [
      'Each copy is the source moved so the reference point lands on a target; there is no centroid default.',
      'Targets may be a sketch, sketch points, vertices, faces, edges or planes.',
      'A reference is needed unless the source sketch holds exactly one point; without it the first target with a normal is the source normal.',
      'Normal turns each copy onto its target\'s normal; Fixed translates only. Flip normal reverses the target normal.',
      'Pick points; the source goes on every one. Skip removes chosen copies with signed indices such as 2, 5 or -1, or a grid cell such as 2:-1.',
    ],
  },
  sheet_edge_flange: {
    label: 'edge flange',
    category: 'part',
    summary: 'Adds a flange along picked outline edges of a sheet-metal panel.',
    steps: [
      'Pick one or more outline edges of a panel, on either skin.',
      'Set the length, angle, direction, radius, K-factor and position.',
      'Choose how Length from measures the flange: Outer, Inner or Tangent.',
    ],
    notes: [
      'Pick outline edges of a panel, on either skin. A bend line or a thickness edge is refused with the nearest outline edge offered.',
      'Outer and inner use the virtual sharp up to 90 degrees; above 90 they measure to the outer or inner skin tangent. Tangent measures from the tangent at any angle.',
      'Up is A inner and Down is A outer.',
      'Radius and K-factor left empty use the deduced values.',
    ],
  },
}

export function quickDocFor(kind: string): FeatureQuickDoc | undefined {
  return Object.prototype.hasOwnProperty.call(QUICK_DOCS, kind) ? QUICK_DOCS[kind] : undefined
}

export const QUICK_DOC_GROUPS: readonly { id: QuickDocCategory; label: string }[] = [
  { id: 'part', label: 'Part features' },
  { id: 'assembly', label: 'Assembly' },
  { id: 'drawing', label: 'Drawing' },
]
