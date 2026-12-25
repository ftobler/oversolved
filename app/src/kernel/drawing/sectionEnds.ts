/**
 * A section that stops along its line, as local cuts. The first takes what is
 * in front of the section plane, over the whole picture. Then one per end takes
 * everything beyond a wavy wall, down to behind the part. So the wall is drawn
 * the way the border of a local cut is, and one code makes both.
 *
 * Plain data in, no OCC.
 */

import type { BorderPiece, LocalCutFrame, SectionEndsFrame, SectionFrame, Vec3 } from './types'

/** What a part takes up in a section: its rectangle in the view (left, bottom,
 *  right, top) and how far it reaches along the section's normal, from the
 *  section plane. */
export interface PartReach {
  picture: readonly [number, number, number, number]
  near: number
  far: number
}

type Point = readonly [number, number]

/** How high the wave stands, in model units. */
export function waveHeight({ wave }: SectionEndsFrame, unitScale: number): number {
  const out = wave.flat().map(([, swing]) => swing)
  return (Math.max(...out) - Math.min(...out)) / unitScale
}

/** The wave over a stretch, as pieces over (along the wall, out of it) in model
 *  units. Whole periods are counted from the model origin, so a piece of it is
 *  at the same place on the part whatever the stretch. */
function waveOver({ wave }: SectionEndsFrame, from: number, to: number, unitScale: number): BorderPiece[] {
  const first = wave[0][0][0]
  const period = wave[wave.length - 1][3][0] - first
  const out: BorderPiece[] = []
  for (let turn = Math.floor((from * unitScale - first) / period); ; turn++) {
    for (const piece of wave) {
      const [start, a, b, end] = piece.map(([along, swing]): Point => (
        [(along + turn * period) / unitScale, swing / unitScale]
      ))
      if (end[0] <= from) continue
      // A border is closed by its points, so a piece starts on the last one.
      out.push([out[out.length - 1]?.[3] ?? start, a, b, end])
      if (end[0] >= to) return out
    }
  }
}

/** The cuts that make one part of a section with ends. */
export function sectionEndCuts(
  section: SectionFrame,
  ends: SectionEndsFrame,
  { picture: [left, bottom, right, top], near, far }: PartReach,
  unitScale: number,
): LocalCutFrame[] {
  const height = waveHeight(ends, unitScale)
  // Far enough that no straight side of a tool comes near the body.
  const clear = Math.max(right - left, top - bottom, far - near) + 2 * height
  const [low, high] = [[left - clear, bottom - clear], [right + clear, top + clear]] as const
  const corners: Point[] = [low, [high[0], low[1]], high, [low[0], high[1]]]
  const plane: LocalCutFrame = {
    origin: section.origin,
    normal: section.normal,
    boundary: corners.map((corner, i): BorderPiece => [corner, corners[(i + 1) % 4]]),
    ...(section.uncut !== undefined && { uncut: section.uncut }),
  }

  const { axis } = ends
  const wall = 1 - axis
  const depth = near - clear
  // A part left whole ends at the freehand line like any other, so the list is
  // not passed on.
  const behind = section.origin.map((value, i) => value + depth * section.normal[i]) as Vec3
  const beyond = (place: number, side: -1 | 1): LocalCutFrame => {
    const at = (along: number, out: number): Point => (axis === 0 ? [out, along] : [along, out])
    const wavy = waveOver(ends, low[wall], high[wall], unitScale)
      .map((piece): BorderPiece => piece.map(([along, swing]) => at(along, place + swing)))
    const start = wavy[0][0]
    const end = wavy[wavy.length - 1][3]
    const back = side < 0
      ? Math.min(low[axis], place - 2 * height)
      : Math.max(high[axis], place + 2 * height)
    const [farEnd, farStart] = [at(end[wall], back), at(start[wall], back)]
    return {
      origin: behind,
      normal: section.normal,
      boundary: [...wavy, [end, farEnd], [farEnd, farStart], [farStart, start]],
    }
  }
  return [
    plane,
    ...(ends.start === undefined ? [] : [beyond(ends.start, -1)]),
    ...(ends.end === undefined ? [] : [beyond(ends.end, 1)]),
  ]
}
