// PURE LOGIC -- no three.js, no React, no GL.
//
// "What would a click here select": the probe's hitTest can only rank the marks
// it publishes, and it is not occlusion aware. This module runs the real
// resolver instead, over every registered ID layer, so its answer is the
// editor's own. The conversion arithmetic (CSS pixels in, device pixels to the
// resolver) lives here rather than in the caller, so the webview and the part
// viewport cannot disagree about it.

import type { ResolvedHit } from './IdResolver'
import { getPixelRatio } from './pickPixelRatio'

/** The ID target's two measurements: CSS pixels and drawing-buffer pixels. */
export interface PickCanvasSize {
  cssWidth: number
  cssHeight: number
  bufferWidth: number
  bufferHeight: number
}

/** One ordered candidate from a real resolve, JSON-safe. */
export interface ProbePickHit {
  id: number
  // The per-primitive pick key the resolver decoded, when the layer mints one.
  pickKey?: string
  entityKey: string
  layer: string
  // Distance from the cursor in the resolver's own DEVICE pixels. Deliberately
  // not converted: the probe's hitTest distance is CSS, and two numbers in one
  // vocabulary with different units is how a caller ends up comparing them.
  distanceDevicePx: number
}

/**
 * The real resolver, bound to one renderer and its allowed layers. Null means
 * the question cannot be asked right now (no live pipeline, a disposed one, or
 * no GL context), which is different from "nothing is there" (`[]`).
 */
export type ProbeResolveAll =
  (devicePoint: { x: number; y: number }) => ReadonlyArray<ResolvedHit> | null

/**
 * Canvas-relative CSS pixels to the ID target's device pixels, at the ratio the
 * pick pipeline itself derives (`getPixelRatio`, which is what sizes its pick
 * window). Both axes use it: the pipeline's window scaling is isotropic, so a
 * fractional DPR cannot make the two axes disagree here and agree there.
 */
export function cssPointToDevicePoint(
  point: { x: number; y: number },
  size: PickCanvasSize,
): { x: number; y: number } {
  const ratio = getPixelRatio(size.bufferWidth, size.cssWidth)
  return { x: point.x * ratio, y: point.y * ratio }
}

/**
 * Every hit a click at the canvas-relative CSS point would resolve, in the
 * resolver's order, or null when there is no resolver to ask.
 */
export function pickAtCssPoint(
  point: { x: number; y: number },
  size: PickCanvasSize,
  resolveAll: ProbeResolveAll,
): ProbePickHit[] | null {
  const hits = resolveAll(cssPointToDevicePoint(point, size))
  if (!hits) return null
  return hits.map(hit => ({
    id: hit.id,
    ...(hit.pickKey !== undefined ? { pickKey: hit.pickKey } : {}),
    entityKey: hit.entityKey,
    layer: hit.layer,
    distanceDevicePx: hit.distancePx,
  }))
}
