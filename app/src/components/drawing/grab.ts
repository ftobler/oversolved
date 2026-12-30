// What a press on the drawing sheet takes hold of, and the two sizes the user
// tunes it by. Both are screen pixels, so they feel the same at every zoom.

import type { DrawingGrabPoint, DrawingGrabShapes, DrawingPickInfo, DrawingTextBox } from '@/drawing/engine'
import type { DrawingSelection } from '@/drawing/selection'

/** How far the outline stands off what it surrounds, and its corner radius. */
export const GRAB_OUTLINE_PX = 5
/** How near a dimension's side, a note's tip or a section line's end the pointer has to be. */
export const GRAB_REACH_PX = 20

/** `label` is the title of a base, section or detail view, `detail_label` the
 *  label beside a detail's circle, `section_label` one at an end of a section
 *  line, `note` a note's or text's words, `side` one end of a dimension and
 *  `tip` a note's leader tip. */
export type GrabKind =
  | 'view' | 'label' | 'dimension' | 'side' | 'note' | 'tip' | 'section_line' | 'detail_circle'
  | 'detail_label' | 'section_label'

/** What a drag from here would move. */
export interface Grab {
  kind: GrabKind
  // The view, dimension, note or text; for a mark, the section or detail it
  // belongs to.
  id: string
  // Which of the feature's grab points, on a side or a tip only.
  point?: number
  // Which end of a section line a label belongs to.
  end?: 'start' | 'end'
}

/** What the engine knows the words or points of a grab by: the feature's id, but
 *  the pick of a mark's label, because the id names the view's title. */
export function shapesKeyOf(grab: Grab): string {
  if (grab.kind === 'detail_label') return `dl:${grab.id}`
  if (grab.kind === 'section_label') return `sl:${grab.id}:${grab.end ?? 'start'}`
  return grab.id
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
 * marks on the sheet and the press both ask this, so they never disagree.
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
    case 'local_cut':
    case 'title':
      return null
    case 'view_label':
      return view(info, 'label')
    case 'section_line':
    case 'detail_circle':
    case 'detail_label':
      return view(info, info.kind)
    case 'section_label':
      return info.view !== undefined && info.end !== undefined
        ? { kind: 'section_label', id: info.view, end: info.end }
        : null
    default:
      return view(info, 'view')
  }
}

export interface GrabMarksInput {
  // What a drag holds, null while none runs.
  held: Grab | null
  // What a press at the resting pointer would take, and where it rests.
  under: Grab | null
  at: [number, number] | null
  mmPerPx: number
  selection: DrawingSelection
  // What a feature answers when picked, null for one that is not a dimension,
  // note or text.
  infoOf: (id: string) => DrawingPickInfo | null
  shapesOf: GrabPress['shapesOf']
}

/**
 * The grabs to outline. A drag shows only what it holds. Otherwise the one
 * selected dimension or note shows all of its own, and the pointer adds the one
 * it is at. A press anywhere on a dimension's lines moves its number, but a box
 * far from the pointer would not say so: only the pointer inside it brings it up.
 */
export function grabMarks(input: GrabMarksInput): Grab[] {
  const { held, under, at, mmPerPx, selection, shapesOf } = input
  if (held !== null) return [held]
  const chosen = selection.length === 1 ? marksOf(input, selection[0]) : []
  if (under === null || chosen.some(mark => mark.id === under.id && mark.point === under.point)) return chosen
  if (under.kind === 'dimension' || under.kind === 'note') {
    const text = shapesOf(under.id)?.text
    if (text === undefined || at === null || !inOutline(text, at, mmPerPx)) return chosen
  }
  return [...chosen, under]
}

/** Everything a drag can take hold of on one dimension or note: what a press on
 *  its words takes, and its points. */
function marksOf({ mmPerPx, infoOf, shapesOf }: GrabMarksInput, id: string): Grab[] {
  const shapes = shapesOf(id)
  if (shapes === null) return []
  const words = grabAt({ at: shapes.text.centre, mmPerPx, info: infoOf(id), selection: [], shapesOf })
  if (words?.kind !== 'dimension' && words?.kind !== 'note') return []
  return [words, ...shapes.points.map((point, index) => pointGrab(id, point, index))]
}

function pointGrab(id: string, { slot }: DrawingGrabPoint, index: number): Grab {
  return { kind: slot === 'tip' ? 'tip' : 'side', id, point: index }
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
    nearest = pointGrab(id, point, index)
  })
  return nearest
}

/** Whether the point lies in the box as `GrabOutline` draws it around words. */
export function inOutline(text: DrawingTextBox, at: readonly [number, number], mmPerPx: number): boolean {
  return holds(text, at, GRAB_OUTLINE_PX * mmPerPx)
}

/** Whether the point lies in the box, or no further than `margin` outside it. */
function holds({ centre, size, angle }: DrawingTextBox, at: readonly [number, number], margin = 0): boolean {
  const [dx, dy] = [at[0] - centre[0], at[1] - centre[1]]
  const along = dx * Math.cos(angle) + dy * Math.sin(angle)
  const across = dy * Math.cos(angle) - dx * Math.sin(angle)
  return Math.abs(along) <= size[0] / 2 + margin && Math.abs(across) <= size[1] / 2 + margin
}
