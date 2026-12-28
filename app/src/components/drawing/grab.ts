// What a press on the drawing sheet takes hold of, and the two sizes the user
// tunes it by. Both are screen pixels, so they feel the same at every zoom.

import type { DrawingGrabShapes, DrawingPickInfo, DrawingTextBox } from '@/drawing/engine'
import type { DrawingSelection } from '@/drawing/selection'

/** How far the outline stands off what it surrounds, and its corner radius. */
export const GRAB_OUTLINE_PX = 5
/** How near a dimension's side or a note's tip the pointer has to be. */
export const GRAB_REACH_PX = 20

/** `label` is a base view's name and scale, `note` a note's or text's words,
 *  `side` one end of a dimension and `tip` a note's leader tip. */
export type GrabKind =
  | 'view' | 'label' | 'dimension' | 'side' | 'note' | 'tip' | 'section_line' | 'detail_circle'

/** What a drag from here would move. */
export interface Grab {
  kind: GrabKind
  // The view, dimension, note or text; for a mark, the section or detail it
  // belongs to.
  id: string
  // Which of the feature's grab points, on a side or a tip only.
  point?: number
}

export interface GrabPress {
  // The pointer on the sheet, and the scale the reach is measured at.
  at: [number, number]
  mmPerPx: number
  // What lies under the pointer, null on empty paper.
  info: DrawingPickInfo | null
  selection: DrawingSelection
  shapesOf: (id: string) => DrawingGrabShapes | null
}

/**
 * What a press here would drag, or null when it can only click or lasso. The
 * hover outline and the press both ask this, so they never disagree.
 *
 * Most sides sit on a corner that several dimensions share. The one selected
 * item therefore comes before everything else within reach, and any other item
 * offers its points only while the pointer is on its own lines.
 */
export function grabAt(press: GrabPress): Grab | null {
  const { info, selection } = press
  const chosen = selection.length === 1 ? pointOf(press, selection[0]) : null
  if (chosen !== null) return chosen
  if (info === null) return null
  switch (info.kind) {
    case 'dimension':
      return own(press, 'dimension')
    case 'note':
    case 'text':
      return own(press, 'note')
    case 'centre_mark':
    case 'title':
      return null
    case 'view_label':
      return view(info, 'label')
    case 'section_line':
    case 'detail_circle':
      return view(info, info.kind)
    default:
      return view(info, 'view')
  }
}

/** The feature under the pointer: a point of it in reach, else its words. */
function own(press: GrabPress, kind: 'dimension' | 'note'): Grab | null {
  const id = press.info?.feature
  return id === undefined ? null : pointOf(press, id) ?? { kind, id }
}

function view(info: DrawingPickInfo, kind: GrabKind): Grab | null {
  return info.view === undefined ? null : { kind, id: info.view }
}

/** The feature's nearest point in reach. On its own words the words win, or a
 *  short dimension's number would lie between two sides that take every press. */
function pointOf({ at, mmPerPx, shapesOf }: GrabPress, id: string): Grab | null {
  const shapes = shapesOf(id)
  if (shapes === null || shapes.points.length === 0 || holds(shapes.text, at)) return null
  let nearest: Grab | null = null
  let reach = GRAB_REACH_PX * mmPerPx
  shapes.points.forEach((point, index) => {
    const distance = Math.hypot(point.at[0] - at[0], point.at[1] - at[1])
    if (distance > reach || (nearest !== null && distance === reach)) return
    reach = distance
    nearest = { kind: point.slot === 'tip' ? 'tip' : 'side', id, point: index }
  })
  return nearest
}

function holds({ centre, size, angle }: DrawingTextBox, at: readonly [number, number]): boolean {
  const [dx, dy] = [at[0] - centre[0], at[1] - centre[1]]
  const along = dx * Math.cos(angle) + dy * Math.sin(angle)
  const across = dy * Math.cos(angle) - dx * Math.sin(angle)
  return Math.abs(along) <= size[0] / 2 && Math.abs(across) <= size[1] / 2
}
