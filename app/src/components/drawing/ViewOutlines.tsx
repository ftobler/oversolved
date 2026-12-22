import { useLayoutEffect, useRef, useState } from 'react'
import type { DrawingEngineGroup } from '@/drawing/engine'
import { viewGroupBounds, type SheetBounds } from './sheetBounds'

/** How far a view's outline stands off its geometry, in sheet millimetres, so
 *  it scales with zoom like the paper. */
export const VIEW_OUTLINE_MARGIN_MM = 5

type ViewOutline = SheetBounds & { id: string }

function sameOutlines(a: readonly ViewOutline[], b: readonly ViewOutline[]): boolean {
  return a.length === b.length && a.every((outline, index) => {
    const other = b[index]!
    return outline.id === other.id
      && outline.minX === other.minX && outline.minY === other.minY
      && outline.maxX === other.maxX && outline.maxY === other.maxY
  })
}

/**
 * Thin boxes around whole views: solid around the hovered one, dashed around
 * the family a view drag belongs to. They live in the canvas overlay, so no
 * export ever contains them. The boxes are measured from the rendered groups,
 * so `groups` is a dependency: a drag preview re-renders a moved view and its
 * box follows in the same paint.
 */
export function ViewOutlines({ ids, dashed, groups, paperHeight }: {
  ids: readonly string[]
  dashed: boolean
  groups: readonly DrawingEngineGroup[]
  paperHeight: number
}) {
  const layerRef = useRef<SVGGElement>(null)
  const [outlines, setOutlines] = useState<readonly ViewOutline[]>([])
  useLayoutEffect(() => {
    const svg = layerRef.current?.ownerSVGElement
    const next: ViewOutline[] = []
    for (const id of svg ? ids : []) {
      const bounds = viewGroupBounds(svg!, id, paperHeight)
      if (bounds) next.push({ id, ...bounds })
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the boxes are DOM layout, readable only once the groups are committed
    setOutlines(previous => sameOutlines(previous, next) ? previous : next)
  }, [ids, groups, paperHeight])

  return (
    <g ref={layerRef} className="drawing-view-outlines">
      {outlines.map(({ id, minX, minY, maxX, maxY }) => (
        <rect
          key={id}
          className="drawing-view-outline"
          data-view={id}
          x={minX - VIEW_OUTLINE_MARGIN_MM}
          y={paperHeight - maxY - VIEW_OUTLINE_MARGIN_MM}
          width={maxX - minX + 2 * VIEW_OUTLINE_MARGIN_MM}
          height={maxY - minY + 2 * VIEW_OUTLINE_MARGIN_MM}
          fill="none"
          strokeWidth={1}
          strokeDasharray={dashed ? '4 3' : undefined}
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
      ))}
    </g>
  )
}
