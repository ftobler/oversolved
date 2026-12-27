import { useLayoutEffect, useRef, useState } from 'react'
import type { DrawingEngineGroup } from '@/drawing/engine'
import { GrabOutline } from './GrabOutline'
import { viewGroupBounds, type SheetBounds } from './sheetBounds'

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
 * The grab outline around whole views. The boxes are measured from the rendered
 * groups, so `groups` is a dependency: a drag preview re-renders a moved view
 * and its outline follows in the same paint.
 */
export function ViewOutlines({ ids, groups, paperHeight, mmPerPx }: {
  ids: readonly string[]
  groups: readonly DrawingEngineGroup[]
  paperHeight: number
  mmPerPx: number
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
    <g ref={layerRef}>
      {outlines.map(({ id, minX, minY, maxX, maxY }) => (
        <GrabOutline
          key={id}
          name={id}
          of={{ centre: [(minX + maxX) / 2, (minY + maxY) / 2], size: [maxX - minX, maxY - minY], angle: 0 }}
          paperHeight={paperHeight}
          mmPerPx={mmPerPx}
        />
      ))}
    </g>
  )
}
