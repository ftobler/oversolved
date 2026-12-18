import type { PartResult, Feature, PlaneDef, PlaneTransform, Sketch, Entity, LengthUnit } from '@/types/cad'
import { computeVertexBounds } from '@/utils/geometry/vertexBounds'
import { getEntityBounds } from '@/utils/geometry/sketchHelpers'
import { projectWorldToSketch } from '@/utils/geometry/partSnapProjection'
import { MM_PER_LENGTH_UNIT } from '@/utils/lengthUnit'
import { DEFAULT_PLANE_SIZE } from '@/components/Viewport/planeConstants'

// Plane sizing and the active-sketch-plane lookup are pure (geometry and
// feature lists in, a number or query string out). They live in this leaf so
// the sizing tiers stay unit testable if the Viewport Canvas tree is deleted;
// the component that renders the sketch plane is in SketchPlaneDisplay.tsx.

export function calculateMeshExtentFromFlat(vertices: Float32Array): number {
  const bounds = computeVertexBounds(vertices)
  if (!bounds) return 0
  return Math.max(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  )
}

export function calculateMeshExtent(vertices: Float32Array | [number, number, number][]): number {
  const bounds = computeVertexBounds(vertices)
  if (!bounds) return 0
  return Math.max(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  )
}

export function getModelBoundingBoxExtent(parts: Record<string, PartResult> | undefined): number {
  if (!parts) return 0

  let maxExtent = 0
  for (const part of Object.values(parts)) {
    if (part.mesh?.vertices) {
      const e = calculateMeshExtent(part.mesh.vertices)
      if (e > maxExtent) maxExtent = e
    }
  }

  return maxExtent
}

export function getFaceExtent(faceQuery: string, parts: Record<string, PartResult>): number {
  const match = faceQuery.match(/@([^/]+)/)
  if (!match) return 0

  const partId = match[1]
  const part = parts[partId]
  if (!part?.mesh?.vertices) return 0

  return calculateMeshExtent(part.mesh.vertices)
}

export function calculatePlaneSize(
  planeDefinition: PlaneDef | undefined,
  parts: Record<string, PartResult> | undefined,
): number {
  const EXPANSION_FACTOR = 1.1

  if (!planeDefinition || !parts) return DEFAULT_PLANE_SIZE

  // Plane defined on a face (on_face mode)
  if (planeDefinition.mode === 'on_face' && planeDefinition.face) {
    const faceExtent = getFaceExtent(planeDefinition.face, parts)
    if (faceExtent > 0) return faceExtent * EXPANSION_FACTOR
  }

  // Fallback: use model bounding box
  const modelExtent = getModelBoundingBoxExtent(parts)
  if (modelExtent > 0) return modelExtent * EXPANSION_FACTOR

  // Final fallback
  return DEFAULT_PLANE_SIZE
}

// ─── Active sketch plane quad ───

/** An axis-aligned rectangle in a plane quad's own 2D frame. */
export interface PlaneRect { minX: number; maxX: number; minY: number; maxY: number }

// The quad never shrinks below today's square, and grows past it only toward
// where the sketch is, by a margin of 10 % of the sketch's larger side (at
// least 5 mm). Millimetres, so the quad means the same physical size in an
// inch document, whose world units are inches. The user may turn these.
export const SKETCH_PLANE_MIN_SIZE_MM = DEFAULT_PLANE_SIZE
export const SKETCH_PLANE_MARGIN_FRACTION = 0.1
export const SKETCH_PLANE_MARGIN_MIN_MM = 5

/**
 * The bounding box of a sketch's entities in the quad's frame. The sketch's 2D
 * coordinates live in its own frame (`frame`, whose in-plane axes may differ
 * from the plane's), so each entity box corner goes to world through the frame
 * and back into the quad's axes (`quad`, the builtin plane's transform). Null
 * for a sketch with no geometry.
 */
export function sketchBoundsInPlane(
  sketch: Sketch,
  frame: Pick<PlaneTransform, 'rotation' | 'origin'>,
  quad: Pick<PlaneTransform, 'rotation' | 'origin'>,
): PlaneRect | null {
  const r = frame.rotation
  const o = frame.origin
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const entity of Object.values(sketch)) {
    const b = getEntityBounds(entity as Entity)
    for (const [u, v] of [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]]) {
      // Rows of the frame rotation are its axes: world = origin + u x + v y.
      const world: [number, number, number] = [
        o[0] + u * r[0] + v * r[3],
        o[1] + u * r[1] + v * r[4],
        o[2] + u * r[2] + v * r[5],
      ]
      const [x, y] = projectWorldToSketch(world, quad)
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
    }
  }
  return Number.isFinite(minX) ? { minX, maxX, minY, maxY } : null
}

/**
 * The active sketch's quad: the minimum square centred on the plane origin,
 * unioned with the sketch bounds grown by the margin. A union rather than a
 * square grown both ways keeps the label corner put until the sketch reaches
 * past it.
 */
export function sketchPlaneRect(bounds: PlaneRect | null, unit: LengthUnit): PlaneRect {
  const perMm = 1 / MM_PER_LENGTH_UNIT[unit]
  const half = SKETCH_PLANE_MIN_SIZE_MM * perMm / 2
  const rect = { minX: -half, maxX: half, minY: -half, maxY: half }
  if (!bounds) return rect
  const side = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY)
  const margin = Math.max(side * SKETCH_PLANE_MARGIN_FRACTION, SKETCH_PLANE_MARGIN_MIN_MM * perMm)
  return {
    minX: Math.min(rect.minX, bounds.minX - margin),
    maxX: Math.max(rect.maxX, bounds.maxX + margin),
    minY: Math.min(rect.minY, bounds.minY - margin),
    maxY: Math.max(rect.maxY, bounds.maxY + margin),
  }
}

export function getActiveSketchPlane(
  activeFeatureId: string | null | undefined,
  features: Feature[] | undefined,
): string | null {
  if (!activeFeatureId || !features) return null
  const activeFeature = features.find(f => f.id === activeFeatureId)
  if (!activeFeature || activeFeature.kind !== 'sketch') return null
  return activeFeature.plane || null
}
