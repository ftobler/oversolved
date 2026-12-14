// The page glue between a scaled sketch and the viewport: resolve the sketch's
// frame the way every camera move does, lift the sketch-local centre into world
// coordinates, and let the camera follow the document's scale. A missing
// feature or frame, or no viewport, is an intentional no-op.
import type { PartDoc, SketchData } from '@/types/cad'
import { sketchFrame, type RememberedSketchFrame } from '@/utils/geometry/sketchFrame'
import { projectSketchToWorld } from '@/utils/geometry/partSnapProjection'

/** The one viewport ability this glue needs; the real ViewportHandle also has
 *  it, so the page passes its ref straight in. */
export interface SketchScaleViewport {
  scaleCameraAbout: (factor: number, centre: [number, number, number]) => void
}

/** Follow a sketch scaled by `factor` about a sketch-local `centreLocal`: the
 *  camera scales about the same world point, so the drawing keeps its screen
 *  position while the numbers change. */
export function followSketchScale(
  viewport: SketchScaleViewport | null | undefined,
  doc: PartDoc | null | undefined,
  solveResults: Record<string, SketchData> | undefined,
  sketchFrames: Record<string, RememberedSketchFrame> | undefined,
  featureId: string,
  factor: number,
  centreLocal: [number, number],
): void {
  const feature = doc?.features?.find(candidate => candidate.id === featureId)
  if (feature?.kind !== 'sketch') return
  const frame = sketchFrame(
    solveResults?.[featureId],
    sketchFrames?.[featureId],
    feature.plane,
    feature.edit_frame,
    true,
  )
  if (!frame) return
  viewport?.scaleCameraAbout(factor, projectSketchToWorld(centreLocal, frame.plane_transform))
}
