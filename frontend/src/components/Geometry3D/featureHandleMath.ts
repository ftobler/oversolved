// PURE LOGIC -- no Three.js, no React. The feature-handle drag mapping:
// project the cursor ray onto the handle's world axis and convert the travel
// to a field value. Kept renderer-free so it unit-tests without a viewport.

import { COLOR_HOVER, COLOR_PREVIEW_EDGE } from '@/utils/core/partColors'

/**
 * Map axis travel (world units from the drag's reference point) to the new
 * field value: value = start + travel / unitScale, clamped to [min, max].
 */
export function handleValueFromTravel(
  startValue: number,
  travelWorld: number,
  unitScale: number,
  min: number,
  max?: number,
): number {
  // A zero unit scale (e.g. a degenerate symmetric extrude of zero width)
  // would make travel unscaled; hold the start value instead of going Infinity.
  if (unitScale === 0) return startValue
  let v = startValue + travelWorld / unitScale
  if (v < min) v = min
  if (max !== undefined && v > max) v = max
  return v
}

/** Commit rounding: two decimals, matching the handle's min step of 0.01. */
export function roundHandleValue(v: number): number {
  return Math.round(v * 100) / 100
}

/**
 * Pure release-decision for the handle drag. The currentValue is already
 * clamped to [min, max] by handleValueFromTravel, so this only decides whether
 * the drag moved the value far enough to round to a distinct commit (sub-
 * centesimal micro-drags are no-ops, so a slip of the finger doesn't fire a
 * rebuild). Returns the value to commit, or null to skip the commit.
 */
export function shouldCommitHandleRelease(
  startValue: number,
  currentValue: number,
): number | null {
  const rounded = roundHandleValue(currentValue)
  return rounded !== roundHandleValue(startValue) ? rounded : null
}

/**
 * World travel of the arrow from the freshly solved grab point along its
 * solved direction, for a drag that has moved `valueDelta` field units since
 * the press. The solved anchor can already sit at the new value (an extrude's
 * end face rides the distance), so the pointer travel measured from the
 * press-time anchor is reduced by however far the anchor itself moved. A fixed
 * anchor (fillet, chamfer) subtracts nothing and the arrow keeps following the
 * pointer. Without a live solve the two anchors are the same and this is the
 * pre-live formula.
 */
export function handleDragTravel(
  solvedAnchor: readonly [number, number, number],
  direction: readonly [number, number, number],
  pressAnchor: readonly [number, number, number],
  valueDelta: number,
  pressUnitScale: number,
): number {
  const anchorAlong =
    (solvedAnchor[0] - pressAnchor[0]) * direction[0]
    + (solvedAnchor[1] - pressAnchor[1]) * direction[1]
    + (solvedAnchor[2] - pressAnchor[2]) * direction[2]
  return valueDelta * pressUnitScale - anchorAlong
}

/**
 * World length of the arrow's tail behind the grab point, so the arrow spans
 * the whole feature: a linear handle's anchor sits `value * unitScale` world
 * units from the feature origin (extrude: profile plane, symmetric extrude:
 * mid-plane via unitScale 0.5, fillet/chamfer: picked edge), so that distance
 * is exactly the tail. Angular handles get no tail: a straight shaft would
 * misrepresent the sweep arc, so they keep the short fixed-size arrow.
 */
export function handleTailLength(
  kind: 'linear' | 'angular',
  value: number,
  unitScale: number,
): number {
  if (kind !== 'linear') return 0
  return Math.max(0, value * unitScale)
}

/**
 * Screen-px offset of the value label's CENTER from the arrow tip, placing
 * the label just past the tip along the arrow's projected screen direction.
 * The support term (halfW*|sx| + halfH*|sy|) pushes the label's own box fully
 * clear of the tip whichever way the arrow points; when the arrow is seen
 * end-on (projected direction ~ zero) the label sits above the tip instead
 * of on top of the cone. Screen y grows downward.
 */
export function labelOffsetPx(
  screenDir: readonly [number, number],
  halfW: number,
  halfH: number,
  gap: number,
): [number, number] {
  const len = Math.hypot(screenDir[0], screenDir[1])
  if (len < 1e-6) return [0, -(gap + halfH)]
  const sx = screenDir[0] / len
  const sy = screenDir[1] / len
  const support = halfW * Math.abs(sx) + halfH * Math.abs(sy)
  return [sx * (gap + support), sy * (gap + support)]
}

/**
 * Arrow (shaft, cone, label) color as the token. At rest the handle wears the
 * same pink as the preview wireframe it drives, so the arrow reads as part of
 * the preview rather than as a selected entity. Hover and drag brighten it to
 * white, the project-wide "you are touching this" signal. ScreenArrow resolves
 * this hex through useMarkColor for its meshes; the HTML value label is not
 * tone mapped, so it takes the hex as-is.
 */
export function handleColor(hovered: boolean, dragging: boolean): string {
  return hovered || dragging ? COLOR_HOVER : COLOR_PREVIEW_EDGE
}
