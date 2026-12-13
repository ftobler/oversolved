import type { Feature, SketchFeature, PartResult, PartStyleEntry, Constraints, Sketch, SketchData } from '@/types/cad'
import { getPartsToRender } from '@/utils/partRender'
import type { PartRenderItem } from '@/utils/partRender'
import { deriveConstraints, unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { partSnapSketches } from '@/utils/geometry/partSnapProjection'
import { sketchFrame, type RememberedSketchFrame } from '@/utils/geometry/sketchFrame'

// `BodyRenderItem` and `getBodiesToRender` live in the utils leaf so the
// assembly render path can use them without importing the UI tree. They are
// re-exported here so the viewport callers keep their existing import site.
// The layer choice is the same leaf's: the rule is pure and viewport-free.
export { getPartsToRender, partLayerOf } from '@/utils/partRender'
export type { PartRenderItem, PartWorldStatus, PartLayer } from '@/utils/partRender'

/**
 * Computes which bodies should be visible given explicit user overrides.
 *
 * Returns undefined when there are no overrides (show everything).
 * Returns a Set (possibly empty) when at least one body has been explicitly
 * hidden, so that hidden bodies stay hidden instead of snapping back.
 */
export function computeEffectiveVisibleParts(
  parts: Record<string, PartResult> | undefined,
  partStyle: Record<string, PartStyleEntry>,
): Set<string> | undefined {
  const visible = new Set<string>()
  let anyExplicitHide = false
  for (const partId of Object.keys(parts || {})) {
    if (partStyle[partId]?.visible === false) {
      anyExplicitHide = true
      continue
    }
    visible.add(partId)
  }
  return (visible.size > 0 || anyExplicitHide) ? visible : undefined
}

// Returns the subset of sketch features that should be rendered (visible and within rollback range).
// A hidden sketch's EntityLines and VertexDots are not mounted at all, so its
// ID-buffer registration cannot occlude or intercept picks on features behind it.
export function getSketchesToRender(
  features: Feature[] | undefined,
  rollbackPosition: number | undefined,
  visibleFeatures: Set<string> | undefined,
): SketchFeature[] {
  if (!features || features.length === 0) return []
  const limit = rollbackPosition ?? features.length
  return features
    .slice(0, limit)
    .filter((f): f is SketchFeature => f.kind === 'sketch' && (!visibleFeatures || visibleFeatures.has(f.id)))
}

/**
 * Ghost items: the body state from before the edited feature, drawn behind the
 * preview. Rollback is deliberately not applied -- the user picks references off
 * every prior body.
 *
 * A body the edited feature removes (delete_body, or a boolean that swallows its
 * tool) is marked `doomed` rather than hidden. It used to be hidden, but
 * that told the user nothing about WHICH body was leaving, and it dropped the
 * body out of the id buffer (Part3D gates its registrations on `visible`), so
 * the toggle in `add_delete_body_ref` could never fire a second time and the
 * pick could not be undone from the viewport.
 *
 * Visibility here is read from `partStyle` and NOT from the `visibleBodies` set
 * the solid layer uses. That set is derived from the PREVIEW bodies
 * (computeEffectiveVisibleParts in Part.tsx), so a body the edit removes is
 * simply missing from it, exactly like a body the user hid, and it collapses to
 * "show everything" as soon as the preview leaves no body at all. partStyle is
 * the user's axis alone, which is the only one `visible` may express.
 */
export function getGhostPartsToRender(
  pickParts: Record<string, PartResult> | undefined,
  previewParts: Record<string, PartResult> | undefined,
  features: Feature[] | undefined,
  partStyle: Record<string, PartStyleEntry> | undefined,
): PartRenderItem[] {
  const items = getPartsToRender(pickParts, features, undefined, undefined)
  return items.map(item => {
    const visible = item.visible && partStyle?.[item.partId]?.visible !== false
    if (previewParts && !(item.partId in previewParts)) {
      return { ...item, visible, doomed: true }
    }
    return { ...item, visible }
  })
}

/**
 * The geometry a sketch renders: the solve's solved sketch and constraints when
 * a solve has landed, else the authored `initial` geometry unflattened into the
 * UI shape with its constraints derived from the feature. A sketch that has not
 * solved yet therefore still draws, and still shows the constraints the user
 * authored, instead of rendering empty. The fallback derives with the frame's
 * `originLocal` (the solve result's own first, else the remembered frame's), so
 * a face sketch whose result was pruned keeps pinning @builtin_origin to the
 * same point; before the first solve there is none, so it uses the plane-local
 * `[0,0]` default until the solve lands. `variables` is the same earlier-variable
 * scope the builder gives the solve, so a pre-solve dimension expression shows
 * its evaluated value rather than zero.
 */
export function sketchForRender(
  solveResult: SketchData | undefined,
  featureDef: SketchFeature,
  variables: Record<string, number> = {},
  rememberedOriginLocal?: [number, number],
): { sketch: Sketch; constraints: Constraints } {
  const sketch = solveResult?.solved
    ? solveResult.solved
    : unflattenGeometry(featureDef.initial || {}, featureDef.entities)
  const originLocal = solveResult?.originLocal ?? rememberedOriginLocal
  const constraints = solveResult?.constraints
    ? solveResult.constraints
    : deriveConstraints(featureDef, sketch, { originLocal, variables })
  return { sketch, constraints }
}

/**
 * The cross-sketch snap set for the active sketch: other sketches plus the drawn
 * bodies projected onto the active sketch's plane. A body is projected as a
 * synthetic sketch under the `BODY_SNAP_FEAT_PREFIX` sentinel feature id, which
 * is how computeDragMutation tells a body snap from a real sketch constraint.
 *
 * Only drawn bodies contribute: `bodyItems` already applies the rollback bar and
 * the visibility row, so a hidden or not-yet-built body cannot offer a snap
 * target the user cannot see. An absent plane query is the kernel's Front
 * default, so it still projects; only a face or user-plane query with no solve
 * result, no remembered frame and no builtin match has no frame. When there is
 * no frame or no body list there is nothing to project, and the plain
 * other-sketch set is returned by identity so the caller's memo sees no change.
 */
export function snapSketchesFor(
  otherSketches: Record<string, Sketch>,
  activeFeatureId: string | undefined,
  activeResult: SketchData | undefined,
  activeFeature: Feature | undefined,
  partItems: ReadonlyArray<PartRenderItem>,
  rememberedFrame?: RememberedSketchFrame,
): Record<string, Sketch> {
  if (!activeFeatureId) return otherSketches
  // The active sketch's own frame, through the same rule the render path uses:
  // this solve's transform, else the last one it had, else the builtin plane it
  // names (an absent query is Front). A face sketch in its pruned window still
  // projects against its face.
  const planeTransform = sketchFrame(
    activeResult,
    rememberedFrame,
    activeFeature?.kind === 'sketch' ? activeFeature.plane : undefined,
    activeFeature?.kind === 'sketch' ? activeFeature.edit_frame : undefined,
  )?.plane_transform
  if (!planeTransform || partItems.length === 0) return otherSketches

  const partSketchEntries = partSnapSketches(partItems, planeTransform)
  if (Object.keys(partSketchEntries).length === 0) return otherSketches
  return { ...otherSketches, ...partSketchEntries }
}

/** Returns bodies created by features at or after rollbackPosition (the "preview" bodies excluded by getBodiesToRender). */
export function getPreviewParts(
  parts: Record<string, PartResult> | undefined,
  features: Feature[] | undefined,
  rollbackPosition: number | undefined,
  visibleParts: Set<string> | undefined,
): PartRenderItem[] {
  const items: PartRenderItem[] = []
  if (!parts || rollbackPosition === undefined) return items

  // enterEditFeature sets rollbackPosition = idx + 1, so bodies from idx
  // onwards are the preview (the edited feature and everything after it).
  const previewFrom = Math.max(0, rollbackPosition - 1)

  for (const [bodyId, body] of Object.entries(parts)) {
    const createdBy = body.created_by
    const featureId = createdBy || bodyId
    const idx = features?.findIndex(f => f.id === createdBy) ?? -1
    // Unknown creator ids are treated as non-preview so bodies remain visible.
    if (idx >= 0 && idx < previewFrom) continue
    if (!body.mesh) continue

    items.push({
      key: bodyId,
      featureId,
      partId: bodyId,
      mesh: body.mesh,
      edges: body.edges ?? [],
      edgeQueries: body.edge_queries,
      edgeCreatedBy: body.edge_created_by,
      vertices: body.vertices,
      vertexQueries: body.vertex_queries,
      hiddenEdges: body.hidden_edges,
      hiddenVertices: body.hidden_vertices,
      // The body axis alone: a body the user hid through the Parts card stays
      // hidden while its own feature is previewed.
      visible: visibleParts ? visibleParts.has(bodyId) : true,
    })
  }
  return items
}
