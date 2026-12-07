// The row-door rule: whether a feature row in the part tree has a door to its
// context board. Both openers ask it - the tridot button in the action cluster
// (FeatureItemActions.tsx) and the row's own right-click gesture
// (FeatureTree.tsx) - so a row can never show one and refuse the other.
// A built-in row qualifies only for kind `plane`: New Sketch, Normal to and
// Hide all act on the datum planes, and the board greys the verbs a built-in
// cannot take. The Origin row stays doorless for the same reason it has no
// eye: its kind is a datum point, so no slot on any board serves it. The
// id clause is also the guard for a document that mistypes a built-in: an
// origin written as kind `plane` must not bind a sketch to `@builtin_origin`.
// The kind clause does the mirror: a built-in plane mistyped as another kind
// keeps no door, since its board's sketch slots could only grey.
export function hasRowContextDoor(
  featureKind: string | undefined,
  featureId: string,
  isBuiltIn: boolean,
): boolean {
  return featureId !== 'Origin' && (featureKind === 'plane' || !isBuiltIn)
}
