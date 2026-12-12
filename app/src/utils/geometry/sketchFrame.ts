// PURE LOGIC -- no Three.js, no React refs, no R3F hooks.
// This file must be importable in a plain vitest test without a DOM.
import type { SketchData } from '@/types/cad'
import { builtinPlaneTransform, projectWorldToSketch } from '@/utils/geometry/partSnapProjection'

/** The last frame a sketch (or plane) resolved to, kept beside the solve
 *  results so it outlives a single solve. */
export interface RememberedSketchFrame {
  plane_transform: NonNullable<SketchData['plane_transform']>
  originLocal?: [number, number]
}

/** A sketch frame the viewport can place a group on. */
export interface ResolvedSketchFrame {
  plane_transform: NonNullable<SketchData['plane_transform']>
  originLocal: [number, number]
}

/**
 * The frame a sketch draws on, in this order: this solve's own frame, the last
 * frame the sketch had, the builtin frame its query names, else nothing.
 *
 * There is deliberately no identity fallback. A face or user-plane sketch whose
 * frame cannot be resolved is not drawn at the world origin: drawing it there
 * is the spring-back bug, not a sensible default. An absent query is the
 * documented Front default the kernel also applies, so it resolves to Front.
 *
 * `originLocal` always belongs to the frame it is returned with, so a remembered
 * origin can never be paired with a fresh transform.
 */
export function sketchFrame(
  result: Pick<SketchData, 'plane_transform' | 'originLocal'> | undefined,
  remembered: RememberedSketchFrame | undefined,
  planeQuery: string | undefined,
): ResolvedSketchFrame | undefined {
  if (result?.plane_transform) {
    return {
      plane_transform: result.plane_transform,
      originLocal: result.originLocal ?? projectWorldToSketch([0, 0, 0], result.plane_transform),
    }
  }
  if (remembered?.plane_transform) {
    return {
      plane_transform: remembered.plane_transform,
      originLocal: remembered.originLocal
        ?? projectWorldToSketch([0, 0, 0], remembered.plane_transform),
    }
  }
  const builtin = builtinPlaneTransform(planeQuery || 'builtin_plane_front')
  if (!builtin) return undefined
  return {
    plane_transform: builtin,
    originLocal: projectWorldToSketch([0, 0, 0], builtin),
  }
}
