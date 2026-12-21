// The dimension kind a placement text point or a radial first pick names,
// independent of the editor and the drawing session.

import type { DrawingAnchorShape } from '@/drawing/engine'
import type { AlongInput, DimKind, MeasureSpace } from '@/types/generated/drawing'

/** The radial kind a first pick arms: an arc by radius, a full circle by
 *  diameter (ISO 129-1 drafting convention). A circle seen obliquely is still
 *  a circle in the model and reads its true size, but only in a view that
 *  measures in 3D; a principal view's 2D default refuses it. */
export function radialKindForAnchorShape(
  shape: DrawingAnchorShape | undefined,
  space: MeasureSpace = '2d',
): 'radius' | 'diameter' | null {
  if (shape === 'arc') return 'radius'
  if (shape === 'circle') return 'diameter'
  if (space === '3d') {
    if (shape === 'ellipse_arc') return 'radius'
    if (shape === 'ellipse') return 'diameter'
  }
  return null
}

/** The refusal shown when the user picks an oblique circle or arc for a radial
 *  dimension in a view whose default measures in 2D. */
export function obliqueRadialReject(shape: DrawingAnchorShape | undefined): string | null {
  if (shape !== 'ellipse' && shape !== 'ellipse_arc') return null
  const noun = shape === 'ellipse_arc' ? 'Radius' : 'Diameter'
  return `${noun} needs the circle seen face on in this view`
}

/** A placement's kind, with a linear dimension's model direction. */
export interface PlacementKind {
  kind: DimKind
  along?: AlongInput
}

/** The kind a text point names in sheet terms: a perpendicular drag reads
 *  linear along the view's sheet axis, a diagonal drag reads aligned, the
 *  same rule the sketch dimension tool uses. The engine's `dimensionKindAt`
 *  answers with model axes and is preferred; this is its fallback while a
 *  view has no current projection, which it matches in a principal view. */
export function kindForPlacement(
  a: [number, number] | undefined,
  b: [number, number] | undefined,
  text: [number, number],
): PlacementKind {
  if (a === undefined || b === undefined) return { kind: 'aligned' }
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const midpoint: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const ox = text[0] - midpoint[0]
  const oy = text[1] - midpoint[1]
  if (Math.abs(dx) >= Math.abs(dy)) {
    return Math.abs(oy) >= Math.abs(ox) ? { kind: 'linear', along: 'view_x' } : { kind: 'aligned' }
  }
  return Math.abs(ox) >= Math.abs(oy) ? { kind: 'linear', along: 'view_y' } : { kind: 'aligned' }
}

/** Two placement kinds name the same dimension: an unchanged answer keeps
 *  the open preview. */
export function samePlacementKind(a: PlacementKind, b: PlacementKind): boolean {
  if (a.kind !== b.kind) return false
  if (a.along === undefined || b.along === undefined) return a.along === b.along
  if (typeof a.along === 'string' || typeof b.along === 'string') return a.along === b.along
  return a.along.every((value, axis) => Math.abs(value - (b.along as number[])[axis]) <= 1e-12)
}
