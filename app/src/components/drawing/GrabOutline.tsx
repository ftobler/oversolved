import type { DrawingTextBox } from '@/drawing/engine'
import { GRAB_OUTLINE_PX } from './grab'

/** What an outline goes around: a box, turned about its centre, or one point. */
export type GrabShape = DrawingTextBox | { at: [number, number] }

/**
 * The mark of a thing a drag takes hold of: a thin hollow line around it, as far
 * off and as round in screen pixels at every zoom. Around a point that is a
 * circle. It is canvas overlay, so no export ever contains it.
 */
export function GrabOutline({ of, name, colour, paperHeight, mmPerPx }: {
  of: GrabShape
  // What it surrounds, for the tests: a feature id, `<id>:<point>` or the
  // pick of a mark's label.
  name: string
  colour: string
  paperHeight: number
  mmPerPx: number
}) {
  const { centre: [x, y], size: [width, height], angle } = 'at' in of
    ? { centre: of.at, size: [0, 0], angle: 0 }
    : of
  const reach = GRAB_OUTLINE_PX * mmPerPx
  // The sheet is y-up and the svg y-down, so a turn changes its sign.
  const turn = angle === 0 ? undefined : `rotate(${-angle * 180 / Math.PI} ${x} ${paperHeight - y})`
  return (
    <rect
      className="drawing-grab-outline"
      data-grab={name}
      x={x - width / 2 - reach}
      y={paperHeight - y - height / 2 - reach}
      width={width + 2 * reach}
      height={height + 2 * reach}
      rx={reach}
      transform={turn}
      fill="none"
      stroke={colour}
      strokeWidth={1}
      vectorEffect="non-scaling-stroke"
      pointerEvents="none"
    />
  )
}
