// PURE LOGIC -- no three.js, no React, no store.
//
// Canonical sketch point selection: a click or hover resolves the point group
// behind co-located sketch vertex marks, not whichever member id happened to
// win the pixel.
import { SKETCH_VERTEX_LAYER_NAME } from './layerNames'
import type { IdRegistry } from './IdRegistry'
import type { ResolvedHit } from './IdResolver'

/** The feature an entity key belongs to: `vertex:<feature>:...`, or a
 *  `dock:<feature>:...` / `isect:<feature>:...` inferred handle. */
export function sketchFeatureIdOfKey(entityKey: string): string | null {
  if (entityKey.startsWith('vertex:')) {
    const parts = entityKey.split(':')
    return parts.length >= 3 ? parts[1] : null
  }
  if (entityKey.startsWith('dock:') || entityKey.startsWith('isect:')) {
    const parts = entityKey.split(':')
    return parts.length >= 2 ? parts[1] : null
  }
  return null
}

export interface SketchPointPick {
  top: ResolvedHit
  /** The group anchor: the first member in resolver order, preferred to the
   *  active sketch while a sketch edit is open. */
  anchorId: string
  /** The id to toggle when selecting: an already-selected member if there is
   *  one, so clicking a selected alias removes the whole point. */
  toggleId: string
  memberIds: string[]
  members: ResolvedHit[]
}

/**
 * Collapse the ordered all-hits result of one pixel to the sketch point group
 * under it, or return null when the top hit is not a sketch vertex (other
 * layers keep their ladder precedence unchanged).
 */
export function pickSketchPointGroup(
  hits: readonly ResolvedHit[],
  normalSelection: ReadonlySet<string>,
  activeFeatureId: string | null | undefined,
): SketchPointPick | null {
  if (hits.length === 0) return null
  const top = hits[0]
  if (top.layer !== SKETCH_VERTEX_LAYER_NAME) return null
  const sketchHits = hits.filter(h => h.layer === SKETCH_VERTEX_LAYER_NAME)
  if (sketchHits.length === 0) return null
  const active = activeFeatureId !== null && activeFeatureId !== undefined && activeFeatureId !== ''
    ? sketchHits.filter(h => sketchFeatureIdOfKey(h.entityKey) === activeFeatureId)
    : []
  const members = active.length > 0 ? active : sketchHits
  const anchorId = members[0].entityKey
  const selected = members.find(h => normalSelection.has(h.entityKey))
  const memberIds = members.map(h => h.entityKey)
  return {
    top,
    anchorId,
    toggleId: selected?.entityKey ?? anchorId,
    memberIds,
    members,
  }
}

/** Expand a resolved sketch vertex mark into every co-located sketch vertex
 *  mark the registry holds, in registration order (the anchor first). Non
 *  sketch-vertex hits pass through unchanged. */
export function expandSketchVertexHit(
  registry: IdRegistry,
  top: ResolvedHit,
  allowedLayers?: ReadonlySet<string>,
): ResolvedHit[] {
  if (top.layer !== SKETCH_VERTEX_LAYER_NAME) return [top]
  const ids = registry.coincidentMarkIds(top.id)
  if (ids.length <= 1) return [top]
  const out: ResolvedHit[] = []
  for (const id of ids) {
    const rec = registry.lookup(id)
    if (!rec || rec.layer !== SKETCH_VERTEX_LAYER_NAME) continue
    if (allowedLayers && !allowedLayers.has(rec.layer)) continue
    out.push({
      id,
      layer: rec.layer,
      entityKey: rec.entityKey,
      pickKey: rec.pickKey,
      distancePx: top.distancePx,
    })
  }
  return out.length > 0 ? out : [top]
}
