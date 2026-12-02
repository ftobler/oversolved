import { useMemo } from 'react'
import { Line } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import type { PartRenderItem } from '@/utils/partRender'
import {
  COLOR_HINT,
  COLOR_PART_EDGE,
  COLOR_PREVIEW,
  COLOR_PROJECTED,
  RENDER_ORDER_EDITING,
} from '@/components/Geometry3D/constants'
import { crossSegments, dashDotPattern, patternedSegments, type Segment } from './sheetAnnotations'

// Overlay band: the annotations sit on the flat body's top face, so they draw
// through it (no depth fight with a coplanar surface) and above the solid.
const OVERLAY = { depthTest: false, renderOrder: RENDER_ORDER_EDITING, transparent: false } as const

function linePoints(segments: readonly Segment[]): [number, number, number][] {
  const points: [number, number, number][] = []
  for (const [a, b] of segments) {
    points.push([a[0], a[1], a[2]], [b[0], b[1], b[2]])
  }
  return points
}

function outlineHalf(outline: readonly [number, number, number][]): number {
  if (outline.length === 0) return 0.5
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const point of outline) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], point[i])
      max[i] = Math.max(max[i], point[i])
    }
  }
  return Math.max(0.5, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 0.04)
}

/**
 * The flat view's drawn lines: bend-zone edges dashed (two styles for up and
 * down), centre lines dash-dot, form footprints a thin outline with a centre
 * cross. Colour comes from the shared palette, never a literal, so the overlay
 * follows the app's one vocabulary.
 */
export function SheetFlatAnnotations({ items }: { items: readonly PartRenderItem[] }) {
  const { camera } = useThree()
  // World units per pixel, only on the part editor's orthographic camera. A
  // host without one (a perspective test camera) or with no flat body gets no
  // overlay rather than a throw inside the scene graph.
  const zoom = (camera as { isOrthographicCamera?: boolean; zoom?: number }).zoom
  const scale = zoom !== undefined && Number.isFinite(zoom) && zoom !== 0 ? 1 / zoom : 1
  const hasFlat = items.some(item => item.flat !== undefined)

  const drawn = useMemo(() => {
    const scaleNow = Math.max(scale, 1e-6)
    const groups: { key: string; points: [number, number, number][]; color: string; width: number }[] = []
    for (const item of items) {
      const flat = item.flat
      if (flat === undefined) continue
      flat.bendLines.forEach((line, index) => {
        const a = line.a
        const b = line.b
        let pattern: number[]
        let color: string
        let width: number
        if (line.kind === 'centre') {
          pattern = dashDotPattern(10 * scaleNow, 4 * scaleNow, 1.5 * scaleNow)
          color = COLOR_PREVIEW
          width = 1
        } else if (line.direction === 'up') {
          pattern = [8 * scaleNow, 5 * scaleNow]
          color = COLOR_PART_EDGE
          width = 1.5
        } else {
          pattern = [3 * scaleNow, 3 * scaleNow]
          color = COLOR_HINT
          width = 1.5
        }
        groups.push({
          key: `${item.key}:bend:${index}:${line.kind}`,
          points: linePoints(patternedSegments(a, b, pattern)),
          color,
          width,
        })
      })
      flat.formMarkers.forEach((marker, index) => {
        const outline = marker.outline.map(point => [point[0], point[1], point[2]] as [number, number, number])
        groups.push({
          key: `${item.key}:form:${index}:outline`,
          points: outline,
          color: COLOR_PROJECTED,
          width: 1,
        })
        const half = outlineHalf(outline)
        groups.push({
          key: `${item.key}:form:${index}:cross`,
          points: linePoints(crossSegments(marker.centre, half, marker.xAxis, marker.yAxis)),
          color: COLOR_PROJECTED,
          width: 1,
        })
      })
    }
    return groups
  }, [items, scale])

  if (!hasFlat) return null
  return (
    <>
      {drawn.map((group) => group.points.length === 0 ? null : (
        <Line
          key={group.key}
          points={group.points}
          segments
          color={group.color}
          lineWidth={group.width}
          {...OVERLAY}
        />
      ))}
    </>
  )
}
