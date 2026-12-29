// The lit cut edges once more, above everything else a view draws. In a local cut
// the far edge of a wall lies on the same place and is drawn later, so the colour
// on the cut edge itself would stay hidden under it.

import { useLayoutEffect, useMemo, useRef } from 'react'
import type { DrawingEngineGroup } from '@/drawing/engine'

interface RaisedCutEdgesProps {
  // What is lit, of any kind: hovered or held by a tool.
  picks: readonly (string | null)[]
  groups: readonly DrawingEngineGroup[]
  paperHeight: number
}

export function RaisedCutEdges({ picks, groups, paperHeight }: RaisedCutEdgesProps) {
  const layerRef = useRef<SVGGElement>(null)
  const key = JSON.stringify([...new Set(picks.filter(pick => pick?.startsWith('s:')))])
  const lit = useMemo(() => new Set(JSON.parse(key) as string[]), [key])
  // Copies of what is drawn. They keep their pick, so the same rule colours them.
  useLayoutEffect(() => {
    const layer = layerRef.current
    const drawn = lit.size === 0 ? [] : layer?.ownerSVGElement?.querySelectorAll('[data-group-id] [data-pick^="s:"]') ?? []
    layer?.replaceChildren(...[...drawn]
      .filter(element => lit.has(element.getAttribute('data-pick') ?? ''))
      .map(element => element.cloneNode(true)))
  }, [lit, groups])
  return (
    <g
      ref={layerRef}
      className="drawing-visible drawing-raised"
      transform={`translate(0 ${paperHeight}) scale(1 -1)`}
      pointerEvents="none"
      aria-hidden="true"
    />
  )
}
