import { useMemo } from 'react'
import { Line } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import type { PartRenderItem } from '@/utils/partRender'
import {
  COLOR_PART_EDGE,
  COLOR_PREVIEW,
  COLOR_PROJECTED,
} from '@/components/Geometry3D/constants'
import { crossSegments, dashDotPattern, patternedSegments, type Segment } from './sheetAnnotations'
import type { Vec3 } from '@/kernel/sheet/sheetTypes'

// Normal depth testing: the body's polygonOffset pushes its coplanar caps back
// so each skin shows its own lines and never the other side's through the body.
const LINE_LAYER = { depthTest: true, transparent: false } as const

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

function shiftPoints(
  points: readonly [number, number, number][],
  offset: Vec3,
): [number, number, number][] {
  if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) {
    return points.map((point) => [point[0], point[1], point[2]])
  }
  return points.map((point) => [
    point[0] + offset[0],
    point[1] + offset[1],
    point[2] + offset[2],
  ])
}

interface AnnotationGroup {
  key: string
  points: [number, number, number][]
  color: string
  width: number
}

/**
 * The flat view's drawn lines: bend-zone edges thin solid white, centre lines
 * dash-dot, form footprints a thin outline with a centre cross. Every line is
 * drawn on both skins (the A plane and one thickness along -A), so neither
 * side of the flat body is the preferred one. Up and down are not shown here:
 * a bend's direction is only meaningful relative to a side, so it stays in the
 * payload for the bend table and DXF. Colour comes from the shared palette,
 * never a selection or hover colour.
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
    const groups: AnnotationGroup[] = []
    for (const item of items) {
      const flat = item.flat
      if (flat === undefined) continue
      const skinOffsets: [string, Vec3][] = [
        ['a', [0, 0, 0]],
        ['b', [
          -flat.normal[0] * flat.thickness,
          -flat.normal[1] * flat.thickness,
          -flat.normal[2] * flat.thickness,
        ]],
      ]
      const addOnSkins = (
        key: string,
        points: [number, number, number][],
        color: string,
        width: number,
      ): void => {
        for (const [skin, offset] of skinOffsets) {
          groups.push({ key: `${key}:${skin}`, points: shiftPoints(points, offset), color, width })
        }
      }
      flat.bendLines.forEach((line, index) => {
        const a = line.a
        const b = line.b
        if (line.kind === 'centre') {
          const pattern = dashDotPattern(10 * scaleNow, 4 * scaleNow, 1.5 * scaleNow)
          addOnSkins(
            `${item.key}:bend:${index}:centre`,
            linePoints(patternedSegments(a, b, pattern)),
            COLOR_PREVIEW,
            1,
          )
        } else {
          // Every zone line looks the same whichever way the bend folds; up and
          // down stay in `line.direction` for the table and DXF only.
          addOnSkins(
            `${item.key}:bend:${index}:zone`,
            linePoints([[a, b]]),
            COLOR_PART_EDGE,
            1,
          )
        }
      })
      flat.formMarkers.forEach((marker, index) => {
        const outline = marker.outline.map(point => [point[0], point[1], point[2]] as [number, number, number])
        addOnSkins(`${item.key}:form:${index}:outline`, outline, COLOR_PROJECTED, 1)
        const half = outlineHalf(outline)
        addOnSkins(
          `${item.key}:form:${index}:cross`,
          linePoints(crossSegments(marker.centre, half, marker.xAxis, marker.yAxis)),
          COLOR_PROJECTED,
          1,
        )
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
          {...LINE_LAYER}
        />
      ))}
    </>
  )
}
