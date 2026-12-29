// Where a pointer puts a new section view beside the view it cuts, and what the
// sheet shows of a cut line that is not in the document yet.

import type { LineOrientation, ProjectionAngle, Side } from '@/types/generated/drawing'
import type { DrawingSectionLineAt, DrawingSnapSegment } from '@/drawing/engine'
import { MIN_PROJECTED_OFFSET, projectedFromForSheetSide } from '@/session/drawingCommandSpecs'

/** What a section or local cut gesture draws over the sheet, in sheet
 *  millimetres. */
export interface DrawingSectionOverlay {
  // The dashed lines a click would cut along, before the direction is known.
  cross?: DrawingSnapSegment[]
  // The cut line or border as it will be drawn: the engine's own SVG group.
  lineSvg?: string
  // The points the lines hold on to, drawn as filled snap dots.
  marks?: Array<[number, number]>
  // The ends of a selected section's line, drawn as grab circles.
  grips?: Array<[number, number]>
  // Where the new section view goes.
  frame?: { at: [number, number]; size: [number, number] }
  // The section whose stored cut line `lineSvg` stands in for.
  replaces?: string
  // Whether the line belongs to the selection, cannot be stored as it lies, is
  // hovered, or is the dashed aid of a cut with no visible trace.
  tone?: 'picked' | 'refused' | 'hover' | 'dim'
  // The line is a local cut border, drawn at a constant screen width and
  // dashed while it has no trace.
  cutBorder?: boolean
  dashed?: boolean
}

export interface SectionPlacement {
  orientation: LineOrientation
  from: Side
  offset: number
  frame: { at: [number, number]; size: [number, number] }
}

/** How deep the section will be is only known once it is cut; until then its
 *  frame is as deep as a new view's. */
const FRAME_DEPTH_MM = 40

/**
 * The section a pointer position places beside the picture of its parent, or
 * null while the pointer is still inside it. The pointer is beside the edge it
 * is farthest out of, so a long flat view is cut lengthways from anywhere above
 * it; left or right of the picture is a vertical cut.
 */
export function sectionPlacement(
  picture: DrawingSectionLineAt['picture'],
  angle: ProjectionAngle,
  pointer: [number, number],
): SectionPlacement | null {
  const [[minX, minY], [maxX, maxY]] = picture
  const centre: [number, number] = [(minX + maxX) / 2, (minY + maxY) / 2]
  const [dx, dy] = [pointer[0] - centre[0], pointer[1] - centre[1]]
  const [width, height] = [maxX - minX, maxY - minY]
  const outX = Math.abs(dx) - width / 2
  const outY = Math.abs(dy) - height / 2
  if (outX <= 0 && outY <= 0) return null
  const beside = outX >= outY
  const side: Side = beside ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'above' : 'below')
  const offset = Math.max(MIN_PROJECTED_OFFSET, Math.abs(beside ? dx : dy))
  const along = Math.sign(beside ? dx : dy) * offset
  return {
    orientation: beside ? 'vertical' : 'horizontal',
    from: projectedFromForSheetSide(angle, side) as Side,
    offset,
    frame: beside
      ? { at: [centre[0] + along, centre[1]], size: [FRAME_DEPTH_MM, height] }
      : { at: [centre[0], centre[1] + along], size: [width, FRAME_DEPTH_MM] },
  }
}
