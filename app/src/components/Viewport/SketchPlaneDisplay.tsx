import { PlaneLabel, PlaneSurface } from '@/components/Viewport/PlaneVisual'
import { builtinPlaneRotation } from '@/components/Viewport/planeConstants'
import type { PlaneRect } from '@/components/Viewport/viewportPlaneSizing'

// The active sketch's plane quad. A leaf component (no Viewport barrel, no
// Canvas) so it renders and tests without the rest of the viewport tree.

export interface SketchPlaneDisplayProps {
  planeQuery: string
  // In the plane's own 2D frame; `sketchPlaneRect` sizes it to the sketch.
  rect: PlaneRect
  sketchLabel?: string
}

export function SketchPlaneDisplay({ planeQuery, rect, sketchLabel }: SketchPlaneDisplayProps) {
  const rotation = builtinPlaneRotation(planeQuery)
  if (!rotation) return null

  // The surface draws centred, so a rect grown to one side moves its centre.
  const centre: [number, number, number] = [(rect.minX + rect.maxX) / 2, (rect.minY + rect.maxY) / 2, 0]
  return (
    <group rotation={rotation}>
      <group position={centre}>
        <PlaneSurface
          size={rect.maxX - rect.minX}
          height={rect.maxY - rect.minY}
          state="sketch"
        />
      </group>
      {sketchLabel && (
        <PlaneLabel x={rect.minX} y={rect.maxY}>
          {sketchLabel}
        </PlaneLabel>
      )}
    </group>
  )
}
